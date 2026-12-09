// Seeded, bounded test-case generation from consumer interactions.
//
// Strategy: start from the consumer's real request (the "base case"), then vary
// one input at a time to boundary values the contract says are valid
// (one-factor-at-a-time), then fill any remaining budget with seeded random
// combinations of those boundary values. Same seed + same inputs => same cases.

import { createHash } from 'node:crypto';
import { view } from '../openapi/schema.js';
import { matchOperation } from '../consumers/consumer.js';
import { SAFE_METHODS } from '../openapi/model.js';

/**
 * @typedef {import('../consumers/consumer.js').Interaction} Interaction
 * @typedef {import('../consumers/consumer.js').Consumer} Consumer
 * @typedef {{ input: string, value: any, label: string, omit?: boolean }} Variation
 * @typedef {{
 *   id: string, consumer: string, interaction: string, generated: boolean,
 *   request: Interaction['request'], variations: Variation[], interactionRef: Interaction, operation: string | null
 * }} TestCase
 */

/** mulberry32: small, fast, deterministic PRNG. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @template T @param {T[]} xs @param {() => number} rnd */
function shuffle(xs, rnd) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Valid boundary values for a schema view (never invalid ones: these cases
 * must be acceptable to both versions so differences are meaningful).
 * @param {any} v
 * @returns {{ value: any, label: string }[]}
 */
export function boundaryValues(v) {
  /** @type {{ value: any, label: string }[]} */
  const out = [];
  if (v.enum && v.enum.length) {
    for (const e of v.enum.slice(0, 12)) out.push({ value: e, label: `enum ${JSON.stringify(e)}` });
    return out;
  }
  const c = v.c ?? {};
  const t = v.types ? [...v.types][0] : null;
  if (t === 'integer' || t === 'number') {
    const int = t === 'integer';
    let lo = typeof c.minimum === 'number' ? c.minimum : typeof c.exclusiveMinimum === 'number' ? c.exclusiveMinimum + (int ? 1 : 0.001) : null;
    let hi = typeof c.maximum === 'number' ? c.maximum : typeof c.exclusiveMaximum === 'number' ? c.exclusiveMaximum - (int ? 1 : 0.001) : null;
    if (int) {
      if (lo !== null) lo = Math.ceil(lo);
      if (hi !== null) hi = Math.floor(hi);
    }
    if (lo !== null) out.push({ value: lo, label: `minimum ${lo}` });
    if (hi !== null) out.push({ value: hi, label: `maximum ${hi}` });
    if (lo === null && hi === null) {
      out.push({ value: 0, label: 'zero' });
      out.push({ value: int ? 2147483647 : 1e9, label: 'large value' });
    } else if (lo !== null && hi === null) out.push({ value: lo + (int ? 1000 : 1000.5), label: 'above minimum' });
    return out.filter((x) => typeof c.multipleOf !== 'number' || Math.abs(x.value / c.multipleOf - Math.round(x.value / c.multipleOf)) < 1e-9);
  }
  if (t === 'string') {
    const fmt = { date: '2024-02-29', 'date-time': '2024-02-29T23:59:59Z', uuid: '00000000-0000-4000-8000-000000000000', email: 'a@example.test' };
    if (c.format && /** @type {any} */ (fmt)[c.format]) return [{ value: /** @type {any} */ (fmt)[c.format], label: `${c.format} example` }];
    if (c.pattern) return []; // cannot invent values for arbitrary patterns safely
    const min = typeof c.minLength === 'number' ? c.minLength : 0;
    const max = typeof c.maxLength === 'number' ? Math.min(c.maxLength, 1024) : null;
    out.push({ value: 'a'.repeat(Math.max(min, min === 0 ? 0 : min)), label: `shortest (${min} chars)` });
    if (max !== null && max !== min) out.push({ value: 'z'.repeat(max), label: `longest (${max} chars)` });
    if (min <= 5 && (max === null || max >= 5)) out.push({ value: 'ünï©', label: 'non-ASCII' });
    return out;
  }
  if (t === 'boolean') return [{ value: true, label: 'true' }, { value: false, label: 'false' }];
  return out;
}

/**
 * @param {{
 *   consumers: Consumer[], set: import('../openapi/load.js').ContractSet, model: import('../openapi/model.js').ApiModel,
 *   seed: number, maxCasesPerInteraction?: number, maxCases?: number, allowUnsafe?: boolean
 * }} o
 * @returns {{ cases: TestCase[], skipped: { consumer: string, interaction: string, reason: string }[] }}
 */
export function generateCases(o) {
  const perInteraction = o.maxCasesPerInteraction ?? 8;
  const total = o.maxCases ?? 200;
  /** @type {TestCase[]} */
  const cases = [];
  /** @type {{ consumer: string, interaction: string, reason: string }[]} */
  const skipped = [];
  for (const c of o.consumers) {
    for (const it of c.interactions) {
      if (cases.length >= total) {
        skipped.push({ consumer: c.name, interaction: it.id, reason: `case budget (${total}) exhausted` });
        continue;
      }
      const m = matchOperation(o.model, it.request.method, it.request.path);
      cases.push(makeCase(c, it, [], m?.op.key ?? null));
      if (!it.generate.enabled) continue;
      if (!SAFE_METHODS.has(it.request.method) && !o.allowUnsafe) {
        skipped.push({ consumer: c.name, interaction: it.id, reason: `generation skipped for ${it.request.method} (unsafe method; enable generate.unsafe on a non-production target)` });
        continue;
      }
      if (!m) {
        skipped.push({ consumer: c.name, interaction: it.id, reason: 'no matching operation to generate from' });
        continue;
      }
      // Seed per interaction so adding a consumer does not reshuffle others.
      const rnd = prng((o.seed ^ hash32(`${c.name}/${it.id}`)) >>> 0);
      const limit = Math.min(it.generate.max ?? perInteraction, perInteraction);
      const dims = dimensions(o.set, o.model.version, m.op, it);
      /** @type {Variation[][]} */
      const singles = [];
      for (const d of dims) for (const val of d.values) singles.push([{ input: d.input, value: val.value, label: val.label, omit: val.omit }]);
      /** @type {Variation[][]} */
      let chosen = singles.filter((vs) => !isBaseValue(it, vs[0]));
      if (chosen.length > limit) chosen = shuffle(chosen, rnd).slice(0, limit);
      // Remaining budget: seeded random pairs across different inputs.
      let guard = 0;
      while (chosen.length < limit && dims.length >= 2 && guard++ < limit * 10) {
        const [d1, d2] = shuffle(dims, rnd).slice(0, 2);
        const v1 = d1.values[Math.floor(rnd() * d1.values.length)];
        const v2 = d2.values[Math.floor(rnd() * d2.values.length)];
        const combo = [
          { input: d1.input, value: v1.value, label: v1.label, omit: v1.omit },
          { input: d2.input, value: v2.value, label: v2.label, omit: v2.omit },
        ];
        const key = JSON.stringify(combo);
        if (!chosen.some((x) => JSON.stringify(x) === key)) chosen.push(combo);
      }
      for (const vs of chosen) {
        if (cases.length >= total) break;
        cases.push(makeCase(c, it, vs, m.op.key));
      }
    }
  }
  return { cases, skipped };
}

/** @param {string} s */
function hash32(s) {
  return createHash('sha256').update(s).digest().readUInt32LE(0);
}

/** @param {Interaction} it @param {Variation} v */
function isBaseValue(it, v) {
  const [kind, name] = splitInput(v.input);
  if (kind === 'query') return !v.omit && String(it.request.query[name]) === String(v.value);
  if (kind === 'header') return !v.omit && it.request.headers[name] === String(v.value);
  return false;
}

/** @param {string} input */
function splitInput(input) {
  const i = input.indexOf('.');
  return [input.slice(0, i), input.slice(i + 1)];
}

/**
 * Inputs that can be varied for an interaction, with their boundary values.
 * @param {import('../openapi/load.js').ContractSet} set
 * @param {string|null} version
 * @param {import('../openapi/model.js').Operation} op
 * @param {Interaction} it
 */
function dimensions(set, version, op, it) {
  /** @type {{ input: string, values: { value: any, label: string, omit?: boolean }[] }[]} */
  const dims = [];
  const allow = it.generate.vary ? new Set(it.generate.vary) : null;
  for (const p of op.params.values()) {
    if (p.in !== 'query' && p.in !== 'header') continue;
    const input = `${p.in}.${p.in === 'header' ? p.name.toLowerCase() : p.name}`;
    if (allow && !allow.has(input)) continue;
    if (p.in === 'header' && /^(authorization|cookie|x-api-key)$/i.test(p.name)) continue;
    /** @type {{ value: any, label: string, omit?: boolean }[]} */
    const values = p.schema ? boundaryValues(view(set, p.schema, version)) : [];
    if (!p.required) values.push({ value: undefined, label: 'omitted', omit: true });
    if (values.length) dims.push({ input, values });
  }
  // Top-level JSON body properties.
  const media = op.requestBody?.content.get('application/json');
  if (media?.schema && it.request.body && typeof it.request.body === 'object' && !Array.isArray(it.request.body)) {
    const bv = view(set, media.schema, version);
    for (const [name, pc] of bv.properties) {
      const input = `body.${name}`;
      if (allow && !allow.has(input)) continue;
      const pv = view(set, pc, version);
      if (pv.readOnly) continue;
      /** @type {{ value: any, label: string, omit?: boolean }[]} */
      const values = boundaryValues(pv);
      if (pv.nullable) values.push({ value: null, label: 'null' });
      if (!bv.required.has(name)) values.push({ value: undefined, label: 'omitted', omit: true });
      if (values.length) dims.push({ input, values });
    }
  }
  return dims;
}

/**
 * @param {Consumer} c
 * @param {Interaction} it
 * @param {Variation[]} vs
 * @param {string|null} opKey
 * @returns {TestCase}
 */
export function makeCase(c, it, vs, opKey) {
  const request = applyVariations(it.request, vs);
  const id = createHash('sha256').update(JSON.stringify([c.name, it.id, vs])).digest('hex').slice(0, 10);
  return { id, consumer: c.name, interaction: it.id, generated: vs.length > 0, request, variations: vs, interactionRef: it, operation: opKey };
}

/**
 * @param {Interaction['request']} req
 * @param {Variation[]} vs
 */
export function applyVariations(req, vs) {
  const r = { ...req, query: { ...req.query }, headers: { ...req.headers }, body: req.body === undefined ? undefined : structuredClone(req.body) };
  for (const v of vs) {
    const [kind, name] = splitInput(v.input);
    if (kind === 'query') {
      if (v.omit) delete r.query[name];
      else r.query[name] = Array.isArray(v.value) ? v.value.map(String) : String(v.value);
    } else if (kind === 'header') {
      if (v.omit) delete r.headers[name];
      else r.headers[name] = String(v.value);
    } else if (kind === 'body' && r.body && typeof r.body === 'object') {
      if (v.omit) delete r.body[name];
      else r.body[name] = v.value;
    }
  }
  return r;
}
