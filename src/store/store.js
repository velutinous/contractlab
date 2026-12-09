// A small, file-based, content-addressed store for versioned contracts,
// consumer contracts and run reports. Plain files so it can live in a repo or
// a CI cache. Writes are atomic (temp file + rename) and serialised by a lock
// file, so two CI jobs cannot corrupt the index.

import { mkdir, readFile, writeFile, rename, readdir, open, unlink, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { loadContract, loadContractFromFiles } from '../openapi/load.js';
import { validateContract } from '../openapi/validate.js';
import { parseConsumer } from '../consumers/consumer.js';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export class StoreError extends Error {}

/** Compare versions: semver-aware, falls back to string compare. */
export function compareVersions(/** @type {string} */ a, /** @type {string} */ b) {
  const parse = (/** @type {string} */ v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return a.localeCompare(b, undefined, { numeric: true });
  for (let i = 0; i < 3; i++) if (pa.n[i] !== pb.n[i]) return pa.n[i] - pb.n[i];
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  const xa = pa.pre.split('.');
  const xb = pb.pre.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    if (xa[i] === undefined) return -1;
    if (xb[i] === undefined) return 1;
    const na = /^\d+$/.test(xa[i]);
    const nb = /^\d+$/.test(xb[i]);
    if (na && nb && Number(xa[i]) !== Number(xb[i])) return Number(xa[i]) - Number(xb[i]);
    if (na !== nb) return na ? -1 : 1;
    if (xa[i] !== xb[i]) return xa[i] < xb[i] ? -1 : 1;
  }
  return 0;
}

/** @param {string} kind @param {string} v */
function checkName(kind, v) {
  if (!NAME_RE.test(v)) throw new StoreError(`Invalid ${kind} "${v}": use letters, digits, ".", "_" or "-" (max 100)`);
}

export class Store {
  /** @param {string} dir */
  constructor(dir) {
    this.dir = path.resolve(dir);
  }

  /** @param {...string} p */
  p(...p) {
    return path.join(this.dir, ...p);
  }

  async init() {
    await mkdir(this.p('blobs'), { recursive: true });
    await mkdir(this.p('contracts'), { recursive: true });
    await mkdir(this.p('consumers'), { recursive: true });
    await mkdir(this.p('runs'), { recursive: true });
    const marker = this.p('STORE');
    try {
      await stat(marker);
    } catch {
      await this.atomicWrite(marker, 'contractlab-store 1\n');
    }
  }

  /** @param {string} file @param {string} text */
  async atomicWrite(file, text) {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, text, { flag: 'wx' });
    await rename(tmp, file);
  }

  /**
   * Run fn while holding the store lock.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async withLock(fn) {
    await this.init();
    const lock = this.p('LOCK');
    const deadline = Date.now() + 10_000;
    let fh;
    for (let delay = 20; ; delay = Math.min(delay * 2, 500)) {
      try {
        fh = await open(lock, 'wx');
        await fh.writeFile(`${process.pid}\n`);
        break;
      } catch (e) {
        if (/** @type {any} */ (e).code !== 'EEXIST') throw e;
        try {
          const s = await stat(lock);
          if (Date.now() - s.mtimeMs > 60_000) await unlink(lock).catch(() => {}); // stale lock
        } catch {}
        if (Date.now() > deadline) throw new StoreError(`Store is locked (${lock}); remove the file if no other ContractLab process is running`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    try {
      return await fn();
    } finally {
      await fh.close();
      await unlink(lock).catch(() => {});
    }
  }

  /** @param {string} text */
  async putBlob(text) {
    const sha = createHash('sha256').update(text).digest('hex');
    const file = this.p('blobs', sha.slice(0, 2), sha);
    try {
      await stat(file);
    } catch {
      await this.atomicWrite(file, text);
    }
    return sha;
  }

  /** @param {string} sha */
  async getBlob(sha) {
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new StoreError(`Invalid blob id ${sha}`);
    const text = await readFile(this.p('blobs', sha.slice(0, 2), sha), 'utf8');
    const actual = createHash('sha256').update(text).digest('hex');
    if (actual !== sha) throw new StoreError(`Blob ${sha} is corrupt (hash mismatch)`);
    return text;
  }

  /**
   * Store a contract version (the entry file and every file it references).
   * Versions are immutable: re-adding identical content is a no-op, different
   * content under an existing version is refused unless force is set.
   * @param {{ name: string, version?: string, file: string, force?: boolean }} o
   */
  async addContract(o) {
    checkName('contract name', o.name);
    const set = await loadContract(o.file);
    if (!set.root) throw new StoreError(`Cannot read ${o.file}: ${set.issues.map((i) => i.message).join('; ')}`);
    const val = validateContract(set);
    const version = o.version ?? (set.data?.info?.version !== undefined ? String(set.data.info.version) : null);
    if (!version) throw new StoreError('No version given and the contract has no info.version');
    checkName('version', version);
    return this.withLock(async () => {
      /** @type {Record<string, string>} */
      const files = {};
      for (const f of set.files.values()) files[f.rel.split(path.sep).join('/')] = await this.putBlob(f.text);
      const manifestFile = this.p('contracts', o.name, `${version}.json`);
      const manifest = {
        kind: 'contract',
        name: o.name,
        version,
        createdAt: new Date().toISOString(),
        entry: (set.root?.rel ?? '').split(path.sep).join('/'),
        files,
        sha256: set.sha256,
        openapi: set.data?.openapi ?? null,
        title: set.data?.info?.title ?? null,
        valid: val.valid,
        errors: val.issues.filter((i) => i.severity === 'error').length,
        warnings: val.issues.filter((i) => i.severity === 'warning').length,
      };
      try {
        const existing = JSON.parse(await readFile(manifestFile, 'utf8'));
        if (existing.sha256 === manifest.sha256) return { manifest: existing, created: false };
        if (!o.force) throw new StoreError(`${o.name}@${version} already exists with different content; versions are immutable (use a new version, or --force)`);
      } catch (e) {
        if (e instanceof StoreError) throw e;
      }
      await this.atomicWrite(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
      return { manifest, created: true };
    });
  }

  /** @param {string} [name] */
  async listContracts(name) {
    const names = name ? [name] : await readdir(this.p('contracts')).catch(() => []);
    const out = [];
    for (const n of names) {
      for (const f of await readdir(this.p('contracts', n)).catch(() => [])) {
        if (f.endsWith('.json')) out.push(JSON.parse(await readFile(this.p('contracts', n, f), 'utf8')));
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || compareVersions(a.version, b.version));
  }

  /**
   * Resolve "name@version", "name@latest" or "name@previous".
   * @param {string} ref
   */
  async resolveContract(ref) {
    const at = ref.lastIndexOf('@');
    const name = at > 0 ? ref.slice(0, at) : ref;
    const sel = at > 0 ? ref.slice(at + 1) : 'latest';
    checkName('contract name', name);
    const all = await this.listContracts(name);
    if (!all.length) throw new StoreError(`No stored versions of "${name}"`);
    let m;
    if (sel === 'latest') m = all[all.length - 1];
    else if (sel === 'previous') m = all[all.length - 2];
    else m = all.find((x) => x.version === sel);
    if (!m) throw new StoreError(`No stored version "${sel}" of "${name}" (have: ${all.map((x) => x.version).join(', ')})`);
    return m;
  }

  /** Load a stored contract as a ContractSet. @param {any} manifest */
  async materialize(manifest) {
    /** @type {Record<string, string>} */
    const files = {};
    for (const [rel, sha] of Object.entries(manifest.files)) files[rel] = await this.getBlob(/** @type {string} */ (sha));
    const set = await loadContractFromFiles(files, manifest.entry);
    return set;
  }

  /** @param {string} file */
  async addConsumer(file) {
    const text = await readFile(file, 'utf8');
    const { consumer, issues } = parseConsumer(text, file);
    if (!consumer) throw new StoreError(`Invalid consumer file ${file}: ${issues.map((i) => `${i.line ? 'line ' + i.line + ': ' : ''}${i.message}`).join('; ')}`);
    checkName('consumer name', consumer.name);
    return this.withLock(async () => {
      const sha = await this.putBlob(text);
      const version = consumer.version ?? sha.slice(0, 12);
      checkName('version', version);
      const manifest = { kind: 'consumer', name: consumer.name, version, createdAt: new Date().toISOString(), blob: sha, interactions: consumer.interactions.length, source: path.basename(file) };
      const mf = this.p('consumers', consumer.name, `${version}.json`);
      await this.atomicWrite(mf, JSON.stringify(manifest, null, 2) + '\n');
      return manifest;
    });
  }

  async listConsumers() {
    const out = [];
    for (const n of await readdir(this.p('consumers')).catch(() => [])) {
      for (const f of await readdir(this.p('consumers', n)).catch(() => [])) if (f.endsWith('.json')) out.push(JSON.parse(await readFile(this.p('consumers', n, f), 'utf8')));
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || compareVersions(a.version, b.version));
  }

  /** Latest version of every stored consumer, parsed. */
  async latestConsumers() {
    const all = await this.listConsumers();
    /** @type {Map<string, any>} */
    const latest = new Map();
    for (const m of all) latest.set(m.name, m);
    const out = [];
    for (const m of latest.values()) {
      const { consumer } = parseConsumer(await this.getBlob(m.blob), `store:${m.name}@${m.version}`);
      if (consumer) out.push(consumer);
    }
    return out;
  }

  /** @param {any} report */
  async saveRun(report) {
    return this.withLock(async () => {
      const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
      const slim = { ...report, sources: null };
      await this.atomicWrite(this.p('runs', `${id}.json`), JSON.stringify(slim));
      return id;
    });
  }

  async listRuns() {
    const files = (await readdir(this.p('runs')).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
    const out = [];
    for (const f of files) {
      try {
        const r = JSON.parse(await readFile(this.p('runs', f), 'utf8'));
        out.push({ id: f.replace(/\.json$/, ''), generatedAt: r.generatedAt, old: `${r.contracts.old.title ?? ''} ${r.contracts.old.version ?? ''}`.trim(), new: `${r.contracts.new.title ?? ''} ${r.contracts.new.version ?? ''}`.trim(), verdict: r.summary.verdict, breaking: r.summary.breaking });
      } catch {
        out.push({ id: f.replace(/\.json$/, ''), error: 'unreadable' });
      }
    }
    return out;
  }

  /** @param {string} id */
  async getRun(id) {
    if (!/^[\w.-]+$/.test(id)) throw new StoreError(`Invalid run id ${id}`);
    return JSON.parse(await readFile(this.p('runs', `${id}.json`), 'utf8'));
  }
}
