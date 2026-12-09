// Consumer contracts: representative requests and the assertions a consumer
// makes about responses. Stored as YAML or JSON files, one consumer per file.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseText } from '../openapi/load.js';
import { pathKey } from '../openapi/model.js';

/**
 * @typedef {{ path: string, segs: (string|number|'*')[], exists?: boolean, type?: string, equals?: any, oneOf?: any[], notNull?: boolean, matches?: string, minItems?: number, maxItems?: number, gte?: number, lte?: number, at: { file: string, line?: number } }} Assertion
 * @typedef {{
 *   id: string, description?: string,
 *   request: { method: string, path: string, query: Record<string, string|string[]>, headers: Record<string, string>, body?: any, contentType?: string },
 *   expect: { status?: number, contentType?: string, headers: Record<string, { exists?: boolean, equals?: string, matches?: string }>, body: Assertion[] },
 *   generate: { enabled: boolean, vary?: string[], max?: number },
 *   at: { file: string, line?: number }
 * }} Interaction
 * @typedef {{ name: string, version?: string, owner?: string, file: string, interactions: Interaction[] }} Consumer
 * @typedef {{ file: string, line?: number, message: string }} ConsumerIssue
 */

const ASSERT_KEYS = new Set(['path', 'exists', 'type', 'equals', 'oneOf', 'notNull', 'matches', 'minItems', 'maxItems', 'gte', 'lte']);
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY', 'TRACE']);

/**
 * Parse a JSONPath subset: $.a.b, $.a[0], $.a[*].b, $['odd key']
 * @param {string} p
 * @returns {(string|number|'*')[]}
 */
export function parsePath(p) {
  if (typeof p !== 'string' || !p.startsWith('$')) throw new Error(`Path must start with "$": ${p}`);
  /** @type {(string|number|'*')[]} */
  const segs = [];
  let i = 1;
  while (i < p.length) {
    if (p[i] === '.') {
      const m = /^[A-Za-z_$][\w$-]*/.exec(p.slice(i + 1));
      if (!m) throw new Error(`Invalid path near "${p.slice(i)}" in ${p}`);
      segs.push(m[0]);
      i += 1 + m[0].length;
    } else if (p[i] === '[') {
      const close = p.indexOf(']', i);
      if (close === -1) throw new Error(`Unclosed [ in ${p}`);
      const inner = p.slice(i + 1, close).trim();
      if (inner === '*') segs.push('*');
      else if (/^\d+$/.test(inner)) segs.push(Number(inner));
      else if (/^'.*'$|^".*"$/.test(inner)) segs.push(inner.slice(1, -1));
      else throw new Error(`Invalid index "${inner}" in ${p}`);
      i = close + 1;
    } else throw new Error(`Invalid path near "${p.slice(i)}" in ${p}`);
  }
  return segs;
}

/**
 * Evaluate a parsed path. Returns concrete matches and the concrete paths that
 * were missing on the way.
 * @param {(string|number|'*')[]} segs
 * @param {any} root
 */
export function evaluatePath(segs, root) {
  /** @type {{ path: string, value: any }[]} */
  let cur = [{ path: '$', value: root }];
  /** @type {string[]} */
  const missing = [];
  for (const s of segs) {
    /** @type {{ path: string, value: any }[]} */
    const next = [];
    for (const { path: p, value } of cur) {
      if (s === '*') {
        if (Array.isArray(value)) value.forEach((v, i) => next.push({ path: `${p}[${i}]`, value: v }));
        else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) next.push({ path: `${p}.${k}`, value: v });
        else missing.push(`${p}[*]`);
      } else if (typeof s === 'number') {
        if (Array.isArray(value) && s < value.length) next.push({ path: `${p}[${s}]`, value: value[s] });
        else missing.push(`${p}[${s}]`);
      } else if (value && typeof value === 'object' && !Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, s)) {
        next.push({ path: `${p}.${s}`, value: value[s] });
      } else missing.push(`${p}.${s}`);
    }
    cur = next;
  }
  return { matches: cur, missing };
}

/** Convert assertion segments to schema field segments (["items","[]","id"]). */
export function toFieldPath(/** @type {(string|number|'*')[]} */ segs) {
  return segs.map((s) => (s === '*' || typeof s === 'number' ? '[]' : s));
}

/**
 * @param {string} file
 * @returns {Promise<{ consumer: Consumer | null, issues: ConsumerIssue[] }>}
 */
export async function loadConsumerFile(file) {
  const text = await readFile(file, 'utf8');
  return parseConsumer(text, file);
}

/**
 * @param {string} text
 * @param {string} file
 * @returns {{ consumer: Consumer | null, issues: ConsumerIssue[] }}
 */
export function parseConsumer(text, file) {
  const rel = path.relative(process.cwd(), file) || file;
  const parsed = parseText(text, rel);
  /** @type {ConsumerIssue[]} */
  const issues = parsed.issues.map((i) => ({ file: rel, line: i.line, message: i.message }));
  if (parsed.data === undefined) return { consumer: null, issues };
  const d = parsed.data;
  const line = (/** @type {string} */ ptr) => parsed.locs.get(ptr)?.line;
  const bad = (/** @type {string} */ ptr, /** @type {string} */ message) => issues.push({ file: rel, line: line(ptr), message });
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    bad('', 'Consumer file must be an object');
    return { consumer: null, issues };
  }
  if (typeof d.consumer !== 'string' || !d.consumer.trim()) bad('', '"consumer" (name) is required');
  if (!Array.isArray(d.interactions) || d.interactions.length === 0) bad('', '"interactions" must be a non-empty list');
  /** @type {Interaction[]} */
  const interactions = [];
  const ids = new Set();
  (Array.isArray(d.interactions) ? d.interactions : []).forEach((/** @type {any} */ it, /** @type {number} */ i) => {
    const ip = `/interactions/${i}`;
    if (!it || typeof it !== 'object') return bad(ip, 'Interaction must be an object');
    const id = typeof it.id === 'string' ? it.id : `interaction-${i + 1}`;
    if (ids.has(id)) bad(ip, `Duplicate interaction id "${id}"`);
    ids.add(id);
    const rq = it.request;
    if (!rq || typeof rq !== 'object') return bad(ip, `Interaction "${id}" needs a "request"`);
    const method = String(rq.method ?? 'GET').toUpperCase();
    if (!METHODS.has(method)) bad(`${ip}/request/method`, `Unsupported method ${rq.method}`);
    if (typeof rq.path !== 'string' || !rq.path.startsWith('/')) bad(`${ip}/request`, `Interaction "${id}": request.path must start with "/"`);
    const query = {};
    let reqPath = typeof rq.path === 'string' ? rq.path : '/';
    const qAt = reqPath.indexOf('?');
    if (qAt !== -1) {
      for (const [k, v] of new URLSearchParams(reqPath.slice(qAt + 1))) addQuery(query, k, v);
      reqPath = reqPath.slice(0, qAt);
    }
    if (rq.query && typeof rq.query === 'object') {
      for (const [k, v] of Object.entries(rq.query)) {
        if (Array.isArray(v)) v.forEach((x) => addQuery(query, k, String(x)));
        else addQuery(query, k, String(v));
      }
    }
    /** @type {Record<string, string>} */
    const headers = {};
    if (rq.headers && typeof rq.headers === 'object') for (const [k, v] of Object.entries(rq.headers)) headers[k.toLowerCase()] = String(v);
    const ex = it.expect && typeof it.expect === 'object' ? it.expect : {};
    if (ex.status !== undefined && !(Number.isInteger(ex.status) && ex.status >= 100 && ex.status <= 599)) bad(`${ip}/expect/status`, 'expect.status must be an HTTP status code');
    /** @type {Assertion[]} */
    const body = [];
    (Array.isArray(ex.body) ? ex.body : []).forEach((/** @type {any} */ a, /** @type {number} */ j) => {
      const ap = `${ip}/expect/body/${j}`;
      if (!a || typeof a !== 'object') return bad(ap, 'Assertion must be an object');
      for (const k of Object.keys(a)) if (!ASSERT_KEYS.has(k)) bad(ap, `Unknown assertion key "${k}"`);
      let segs;
      try {
        segs = parsePath(a.path);
      } catch (e) {
        return bad(ap, String(/** @type {Error} */ (e).message));
      }
      if (a.type !== undefined && !TYPES.has(a.type)) bad(ap, `Unknown type "${a.type}"`);
      if (a.oneOf !== undefined && !Array.isArray(a.oneOf)) bad(ap, '"oneOf" must be a list');
      if (typeof a.matches === 'string') {
        if (a.matches.length > 500) bad(ap, '"matches" pattern is too long');
        try {
          new RegExp(a.matches, 'u');
        } catch {
          bad(ap, `Invalid regular expression ${a.matches}`);
        }
      }
      const checks = Object.keys(a).filter((k) => k !== 'path');
      if (!checks.length) bad(ap, 'Assertion needs at least one check (exists, type, equals, oneOf, notNull, matches, minItems, maxItems, gte, lte)');
      body.push({ ...a, segs, at: { file: rel, line: line(ap) } });
    });
    /** @type {Interaction['expect']['headers']} */
    const expHeaders = {};
    if (ex.headers && typeof ex.headers === 'object') for (const [k, v] of Object.entries(ex.headers)) expHeaders[k.toLowerCase()] = v && typeof v === 'object' ? v : { equals: String(v) };
    const gen = it.generate;
    interactions.push({
      id,
      description: typeof it.description === 'string' ? it.description : undefined,
      request: { method, path: reqPath, query, headers, body: rq.body, contentType: rq.contentType ?? (rq.body !== undefined ? 'application/json' : undefined) },
      expect: { status: ex.status, contentType: ex.contentType, headers: expHeaders, body },
      generate: { enabled: gen === true || (gen && typeof gen === 'object' && gen.enabled !== false), vary: gen?.vary, max: gen?.max },
      at: { file: rel, line: line(ip) },
    });
    // Never allow literal credentials in consumer files.
    for (const [k, v] of Object.entries(headers)) {
      if (/^(authorization|cookie|x-api-key|proxy-authorization)$/.test(k) && !/^\$\{env:[A-Z0-9_]+\}$/.test(v) && !/^(Bearer|Basic) \$\{env:[A-Z0-9_]+\}$/.test(v)) {
        bad(`${ip}/request/headers`, `Header "${k}" must reference an environment variable (for example "Bearer \${env:API_TOKEN}"), not a literal credential`);
      }
    }
  });
  if (issues.length) return { consumer: null, issues };
  return { consumer: { name: d.consumer, version: d.version !== undefined ? String(d.version) : undefined, owner: d.owner, file: rel, interactions }, issues };
}

/** @param {Record<string, any>} q @param {string} k @param {string} v */
function addQuery(q, k, v) {
  if (q[k] === undefined) q[k] = v;
  else q[k] = /** @type {any[]} */ ([]).concat(q[k], v);
}

/**
 * Find the operation an interaction calls.
 * @param {import('../openapi/model.js').ApiModel} model
 * @param {string} method
 * @param {string} concretePath
 */
export function matchOperation(model, method, concretePath) {
  const candidates = [];
  const bases = model.servers.map(serverBase).filter((b) => b !== '/');
  const pathsToTry = [concretePath];
  for (const b of bases) if (concretePath.startsWith(b + '/')) pathsToTry.push(concretePath.slice(b.length));
  for (const op of model.operations.values()) {
    if (op.method !== method) continue;
    const re = templateRegex(op.path);
    for (const p of pathsToTry) {
      const m = re.exec(p.replace(/\/+$/, '') || '/');
      if (m) {
        const names = [...op.path.matchAll(/\{([^}/]*)\}/g)].map((x) => x[1]);
        /** @type {Record<string, string>} */
        const params = {};
        names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
        candidates.push({ op, params, literal: op.path.replace(/\{[^}]*\}/g, '').length });
      }
    }
  }
  // Prefer the most literal template: /orders/mine beats /orders/{id}
  candidates.sort((a, b) => b.literal - a.literal);
  return candidates[0] ?? null;
}

/** @param {string} template */
function templateRegex(template) {
  const t = template.replace(/\/+$/, '') || '/';
  const src = t
    .split(/(\{[^}/]*\})/)
    .map((part) => (part.startsWith('{') ? '([^/]+)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${src}$`);
}

/** @param {string} url */
export function serverBase(url) {
  try {
    return new URL(url, 'http://placeholder.invalid').pathname.replace(/\/+$/, '') || '/';
  } catch {
    return '/';
  }
}

export { pathKey };
