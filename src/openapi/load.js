// Loads an OpenAPI document (YAML or JSON) plus every local file it references,
// keeping a map from JSON pointer to source line/column so findings can link
// to exact schema locations.
//
// Security model: contract files are untrusted input.
//  - Only relative file references inside the root directory are followed.
//  - Remote ($ref: http...) references are never fetched; they are reported.
//  - YAML alias expansion is capped (billion-laughs protection) and file size
//    and file count are bounded.

import { readFile as fsReadFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseDocument, LineCounter, isMap, isSeq, isScalar, isPair } from 'yaml';
import { join as ptrJoin, get as ptrGet } from '../util/pointer.js';

export const LIMITS = {
  maxFileBytes: 20 * 1024 * 1024,
  maxFiles: 200,
  maxAliasCount: 1000,
};

/**
 * @typedef {{ line: number, col: number }} Pos
 * @typedef {{ code: string, message: string, file?: string, pointer?: string, line?: number, col?: number }} LoadIssue
 */

export class SourceFile {
  /**
   * @param {{ abs: string, rel: string, text: string, data: any, locs: Map<string, Pos> }} o
   */
  constructor(o) {
    this.abs = o.abs;
    this.rel = o.rel;
    this.text = o.text;
    this.data = o.data;
    this.locs = o.locs;
    this.sha256 = createHash('sha256').update(o.text).digest('hex');
  }

  /**
   * Nearest known location for a pointer (walks up to the closest parent).
   * @param {string} ptr
   * @returns {Pos | undefined}
   */
  pos(ptr) {
    let p = ptr;
    for (;;) {
      const hit = this.locs.get(p);
      if (hit) return hit;
      if (p === '') return undefined;
      p = p.slice(0, p.lastIndexOf('/'));
    }
  }
}

export class ContractSet {
  /**
   * @param {string} entryAbs
   * @param {string} rootDir
   */
  constructor(entryAbs, rootDir) {
    this.entry = entryAbs;
    this.rootDir = rootDir;
    /** @type {Map<string, SourceFile>} */
    this.files = new Map();
    /** @type {LoadIssue[]} */
    this.issues = [];
  }

  get root() {
    return this.files.get(this.entry);
  }

  get data() {
    return this.root?.data;
  }

  /** Stable digest of every file in the set. */
  get sha256() {
    const h = createHash('sha256');
    for (const f of [...this.files.values()].sort((a, b) => a.rel.localeCompare(b.rel))) {
      h.update(f.rel + '\0' + f.sha256 + '\0');
    }
    return h.digest('hex');
  }

  /**
   * Resolve a $ref string relative to a file.
   * @param {string} fromAbs
   * @param {string} ref
   * @returns {{ ok: true, file: SourceFile, pointer: string, value: any } | { ok: false, reason: string }}
   */
  resolveRef(fromAbs, ref) {
    const parsed = parseRef(fromAbs, ref, this.rootDir);
    if (!parsed.ok) return parsed;
    const file = this.files.get(parsed.abs);
    if (!file) return { ok: false, reason: `Referenced file not loaded: ${path.relative(this.rootDir, parsed.abs)}` };
    let value;
    try {
      value = ptrGet(file.data, parsed.pointer);
    } catch (e) {
      return { ok: false, reason: `Invalid JSON pointer in $ref '${ref}'` };
    }
    if (value === undefined) return { ok: false, reason: `$ref target not found: ${ref}` };
    return { ok: true, file, pointer: parsed.pointer, value };
  }

  /**
   * @param {string} abs
   * @param {string} pointer
   */
  location(abs, pointer) {
    const f = this.files.get(abs);
    const pos = f?.pos(pointer);
    return { file: f ? f.rel : abs, pointer: pointer || '/', line: pos?.line, col: pos?.col };
  }
}

/**
 * @param {string} fromAbs
 * @param {string} ref
 * @param {string} rootDir
 * @returns {{ ok: true, abs: string, pointer: string } | { ok: false, reason: string, remote?: boolean }}
 */
export function parseRef(fromAbs, ref, rootDir) {
  if (typeof ref !== 'string') return { ok: false, reason: '$ref must be a string' };
  const hashAt = ref.indexOf('#');
  const filePart = hashAt === -1 ? ref : ref.slice(0, hashAt);
  const frag = hashAt === -1 ? '' : ref.slice(hashAt + 1);
  if (/^[a-z][a-z0-9+.-]*:/i.test(filePart)) {
    return { ok: false, reason: `Remote reference not fetched (untrusted): ${ref}`, remote: true };
  }
  if (frag && !frag.startsWith('/')) {
    return { ok: false, reason: `Unsupported $ref fragment (anchors are not supported): ${ref}` };
  }
  let abs = fromAbs;
  if (filePart) {
    abs = path.resolve(path.dirname(fromAbs), decodeURIComponent(filePart));
    const rel = path.relative(rootDir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, reason: `Reference escapes the contract root directory: ${ref}` };
    }
  }
  return { ok: true, abs, pointer: frag };
}

/**
 * Parse YAML/JSON text and build the pointer -> position map.
 * @param {string} text
 * @param {string} rel
 * @returns {{ data: any, locs: Map<string, Pos>, issues: LoadIssue[] }}
 */
export function parseText(text, rel) {
  const lc = new LineCounter();
  /** @type {LoadIssue[]} */
  const issues = [];
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true, prettyErrors: false, strict: true });
  for (const e of doc.errors) {
    const pos = e.pos ? lc.linePos(e.pos[0]) : undefined;
    issues.push({ code: 'parse-error', message: e.message.split('\n')[0], file: rel, line: pos?.line, col: pos?.col });
  }
  if (doc.errors.length) return { data: undefined, locs: new Map(), issues };
  let data;
  try {
    data = doc.toJS({ maxAliasCount: LIMITS.maxAliasCount });
  } catch (e) {
    issues.push({ code: 'parse-error', message: String(/** @type {Error} */ (e).message), file: rel });
    return { data: undefined, locs: new Map(), issues };
  }
  /** @type {Map<string, Pos>} */
  const locs = new Map();
  /** @param {any} node @param {string} ptr */
  const walk = (node, ptr) => {
    if (!node) return;
    if (!locs.has(ptr) && node.range) locs.set(ptr, lc.linePos(node.range[0]));
    if (isMap(node)) {
      for (const item of node.items) {
        if (!isPair(item)) continue;
        const key = isScalar(item.key) ? String(item.key.value) : String(item.key);
        const childPtr = ptrJoin(ptr, key);
        // Point at the key: that is the line a reviewer wants to see.
        const keyNode = /** @type {any} */ (item.key);
        if (keyNode && keyNode.range) locs.set(childPtr, lc.linePos(keyNode.range[0]));
        walk(item.value, childPtr);
      }
    } else if (isSeq(node)) {
      node.items.forEach((child, i) => walk(child, ptrJoin(ptr, i)));
    }
  };
  walk(doc.contents, '');
  return { data, locs, issues };
}

/**
 * Collect every $ref string inside a value.
 * @param {any} value
 * @param {(ref: string, ptr: string) => void} cb
 * @param {string} [ptr]
 */
export function eachRef(value, cb, ptr = '') {
  if (Array.isArray(value)) {
    value.forEach((v, i) => eachRef(v, cb, ptrJoin(ptr, i)));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string') cb(v, ptrJoin(ptr, k));
      else if (k === 'example' || k === 'examples') continue; // examples may legitimately contain "$ref" keys as data
      else eachRef(v, cb, ptrJoin(ptr, k));
    }
  }
}

/**
 * Load a contract and every local file it references.
 * @param {string} entry
 * @param {{ rootDir?: string, readFile?: (abs: string) => Promise<string> }} [opts]
 */
export async function loadContract(entry, opts = {}) {
  const entryAbs = path.resolve(entry);
  const rootDir = path.resolve(opts.rootDir ?? path.dirname(entryAbs));
  const read = opts.readFile ?? (async (/** @type {string} */ abs) => {
    const buf = await fsReadFile(abs);
    if (buf.byteLength > LIMITS.maxFileBytes) throw new Error(`File larger than ${LIMITS.maxFileBytes} bytes`);
    return buf.toString('utf8');
  });
  const set = new ContractSet(entryAbs, rootDir);
  const queue = [entryAbs];
  const seen = new Set(queue);
  while (queue.length) {
    const abs = /** @type {string} */ (queue.shift());
    const rel = path.relative(rootDir, abs) || path.basename(abs);
    if (set.files.size >= LIMITS.maxFiles) {
      set.issues.push({ code: 'too-many-files', message: `More than ${LIMITS.maxFiles} referenced files`, file: rel });
      break;
    }
    let text;
    try {
      text = await read(abs);
    } catch (e) {
      const err = /** @type {NodeJS.ErrnoException} */ (e);
      set.issues.push({ code: 'read-error', message: err.code === 'ENOENT' ? 'File not found' : err.message, file: rel });
      continue;
    }
    if (text.length > LIMITS.maxFileBytes) {
      set.issues.push({ code: 'read-error', message: `File larger than ${LIMITS.maxFileBytes} bytes`, file: rel });
      continue;
    }
    const parsed = parseText(text, rel);
    set.issues.push(...parsed.issues);
    if (parsed.data === undefined && parsed.issues.length) continue;
    const file = new SourceFile({ abs, rel, text, data: parsed.data, locs: parsed.locs });
    set.files.set(abs, file);
    eachRef(parsed.data, (ref, ptr) => {
      const r = parseRef(abs, ref, rootDir);
      if (!r.ok) {
        const pos = file.pos(ptr);
        set.issues.push({ code: r.remote ? 'remote-ref' : 'bad-ref', message: r.reason, file: rel, pointer: ptr, line: pos?.line, col: pos?.col });
        return;
      }
      if (!seen.has(r.abs)) {
        seen.add(r.abs);
        queue.push(r.abs);
      }
    });
  }
  return set;
}

/**
 * Load from in-memory files (used by the contract store and tests).
 * @param {Record<string, string>} files relative path -> text
 * @param {string} entryRel
 */
export async function loadContractFromFiles(files, entryRel) {
  const root = path.resolve('/__contractlab_virtual__');
  const map = new Map(Object.entries(files).map(([rel, text]) => [path.resolve(root, rel), text]));
  return loadContract(path.resolve(root, entryRel), {
    rootDir: root,
    readFile: async (abs) => {
      const t = map.get(abs);
      if (t === undefined) {
        const err = /** @type {NodeJS.ErrnoException} */ (new Error('File not found'));
        err.code = 'ENOENT';
        throw err;
      }
      return t;
    },
  });
}
