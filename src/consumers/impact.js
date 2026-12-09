// Maps schema findings onto consumer interactions ("who is affected and why")
// and checks consumer requests/assertions statically against both contracts.

import { createHash } from 'node:crypto';
import { matchOperation, toFieldPath } from './consumer.js';
import { matchMedia, isJsonMedia } from '../openapi/model.js';
import { view } from '../openapi/schema.js';
import { validateValue } from '../openapi/validator.js';
import { rule, SEVERITY_RANK } from '../diff/rules.js';
import { fieldLabel } from '../diff/compare.js';

/**
 * @typedef {import('./consumer.js').Consumer} Consumer
 * @typedef {import('./consumer.js').Interaction} Interaction
 * @typedef {import('../diff/compare.js').Finding} Finding
 * @typedef {import('../openapi/model.js').Operation} Operation
 * @typedef {import('../openapi/model.js').ApiModel} ApiModel
 * @typedef {import('../openapi/load.js').ContractSet} ContractSet
 */

/**
 * Coerce a raw string parameter value to the schema's type.
 * @param {string|string[]} raw
 * @param {any} sv schema view
 */
export function coerceParam(raw, sv) {
  const one = (/** @type {string} */ s) => {
    if (sv.types?.has('integer') && /^-?\d+$/.test(s)) return Number(s);
    if (sv.types?.has('number') && s.trim() !== '' && !Number.isNaN(Number(s))) return Number(s);
    if (sv.types?.has('boolean') && (s === 'true' || s === 'false')) return s === 'true';
    return s;
  };
  if (sv.types?.has('array')) return Array.isArray(raw) ? raw.map(one) : String(raw).split(',').map(one);
  return Array.isArray(raw) ? one(raw[0]) : one(raw);
}

/**
 * Check a consumer's concrete request against an operation.
 * @param {ContractSet} set
 * @param {string|null} version
 * @param {Operation} op
 * @param {Interaction} it
 * @param {Record<string,string>} pathParams
 */
export function requestViolations(set, version, op, it, pathParams) {
  /** @type {{ area: 'parameter'|'body', key: string, field: string[], message: string }[]} */
  const out = [];
  for (const p of op.params.values()) {
    let raw;
    if (p.in === 'path') raw = pathParams[p.name];
    else if (p.in === 'query') raw = it.request.query[p.name];
    else if (p.in === 'header') raw = it.request.headers[p.name.toLowerCase()];
    else if (p.in === 'cookie') raw = parseCookies(it.request.headers.cookie ?? '')[p.name];
    if (raw === undefined) {
      if (p.required) out.push({ area: 'parameter', key: p.key, field: [], message: `missing required ${p.in} parameter "${p.name}"` });
      continue;
    }
    if (!p.schema) continue;
    const sv = view(set, p.schema, version);
    const value = coerceParam(raw, sv);
    for (const e of validateValue(set, version, p.schema, value, { direction: 'request', maxErrors: 3 })) {
      out.push({ area: 'parameter', key: p.key, field: [], message: `${p.in} parameter "${p.name}" = ${JSON.stringify(raw)}: ${e.message}` });
    }
  }
  const rb = op.requestBody;
  if (rb) {
    if (it.request.body === undefined) {
      if (rb.required) out.push({ area: 'body', key: 'body', field: [], message: 'missing required request body' });
    } else {
      const mt = it.request.contentType ?? 'application/json';
      const media = matchMedia(rb.content, mt);
      if (!media) out.push({ area: 'body', key: 'body', field: [], message: `request media type ${mt} is not accepted` });
      else if (media.schema && isJsonMedia(mt)) {
        for (const e of validateValue(set, version, media.schema, it.request.body, { direction: 'request', maxErrors: 10 })) {
          out.push({ area: 'body', key: 'body', field: jsonPathToField(e.path), message: `request body ${e.path}: ${e.message}` });
        }
      }
    }
  }
  return out;
}

/** "$.customer.email" / "$.items[3].id" -> ["customer","email"] / ["items","[]","id"] */
function jsonPathToField(/** @type {string} */ p) {
  return p
    .replace(/^\$/, '')
    .split(/\.|(?=\[)/)
    .filter(Boolean)
    .map((s) => (s.startsWith('[') ? '[]' : s.replace(/^"|"$/g, '')));
}

/** @param {string} h */
function parseCookies(h) {
  /** @type {Record<string,string>} */
  const out = {};
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * What does a response schema guarantee about a field path?
 * @param {ContractSet} set
 * @param {string|null} version
 * @param {import('../openapi/model.js').Cursor} root
 * @param {string[]} fp field path with "[]" for array items
 */
export function guarantee(set, version, root, fp) {
  let cur = root;
  let exists = true;
  for (const seg of fp) {
    const v = view(set, cur, version);
    if (v.error) return { declared: false, exists: false, nullable: true, types: null, enum: null, at: cur };
    if (v.nullable) exists = false; // a null parent means the child is absent
    if (seg === '[]') {
      if (!v.items) return { declared: false, exists: false, nullable: true, types: null, enum: null, at: v.at };
      cur = v.items;
      continue;
    }
    const pc = v.properties.get(seg);
    if (!pc) {
      if (typeof v.additionalProperties === 'object') {
        exists = false;
        cur = v.additionalProperties;
        continue;
      }
      return { declared: false, exists: false, nullable: true, types: null, enum: null, at: v.at };
    }
    if (!v.required.has(seg)) exists = false;
    cur = pc;
  }
  const v = view(set, cur, version);
  return { declared: true, exists, nullable: v.nullable || (!v.types && !v.enum), types: v.types, enum: v.enum, at: v.at };
}

/**
 * Which checks of an assertion are guaranteed by a schema?
 * @param {ReturnType<typeof guarantee>} g
 * @param {import('./consumer.js').Assertion} a
 * @returns {Record<string, boolean>}
 */
export function guaranteedChecks(g, a) {
  /** @type {Record<string, boolean>} */
  const out = {};
  if (a.exists === true) out.exists = g.declared && g.exists;
  if (a.notNull === true) out.notNull = g.declared && g.exists && !g.nullable;
  if (a.type !== undefined) {
    const t = a.type;
    const typesOk = !!g.types && g.types.size > 0 && [...g.types].every((x) => x === t || (t === 'number' && x === 'integer'));
    out.type = t === 'null' ? false : g.declared && g.exists && !g.nullable && typesOk;
  }
  if (Array.isArray(a.oneOf)) {
    out.oneOf = g.declared && g.exists && !g.nullable && !!g.enum && g.enum.every((e) => a.oneOf?.some((x) => JSON.stringify(x) === JSON.stringify(e)));
  }
  return out;
}

/**
 * Pick the response schema a consumer interaction reads.
 * @param {Operation} op
 * @param {Interaction} it
 */
export function expectedResponse(op, it) {
  const status = it.expect.status !== undefined ? String(it.expect.status) : [...op.responses.keys()].find((c) => /^2/.test(c));
  if (!status) return null;
  const r = op.responses.get(status) ?? op.responses.get(`${status[0]}XX`) ?? op.responses.get('DEFAULT');
  if (!r) return { status, response: null, media: null };
  const media = matchMedia(r.content, it.expect.contentType ?? 'application/json') ?? [...r.content.values()][0] ?? null;
  return { status, response: r, media };
}

/**
 * @param {{
 *   oldSet: ContractSet, newSet: ContractSet, oldModel: ApiModel, newModel: ApiModel,
 *   consumers: Consumer[], findings: Finding[]
 * }} ctx
 */
export function analyzeConsumers(ctx) {
  const { oldSet, newSet, oldModel, newModel, consumers, findings } = ctx;
  /** @type {Finding[]} */
  const extra = [];
  /** @type {any[]} */
  const interactions = [];
  const byOp = new Map();
  for (const f of findings) {
    if (!f.operation) continue;
    if (!byOp.has(f.operation)) byOp.set(f.operation, []);
    byOp.get(f.operation).push(f);
  }
  /**
   * @param {string} ruleId
   * @param {Partial<Finding> & { message: string }} f
   */
  const emit = (ruleId, f) => {
    const r = rule(ruleId);
    const id = createHash('sha256').update([ruleId, f.operation, f.message].join('|')).digest('hex').slice(0, 12);
    if (extra.some((x) => x.id === id)) return;
    extra.push({
      id,
      rule: ruleId,
      name: r.name,
      title: r.title,
      kind: 'consumer',
      assumptions: [...(r.assumptions ?? [])],
      migrations: [...r.migrations],
      affectedConsumers: [],
      old: null,
      new: null,
      ...f,
      severity: f.severity ?? r.severity,
    });
  };

  for (const c of consumers) {
    for (const it of c.interactions) {
      const who = { consumer: c.name, consumerVersion: c.version, interaction: it.id, file: it.at.file, line: it.at.line };
      const om = matchOperation(oldModel, it.request.method, it.request.path);
      const nm = matchOperation(newModel, it.request.method, it.request.path);
      const opKey = om?.op.key ?? nm?.op.key;
      interactions.push({ ...who, method: it.request.method, path: it.request.path, operation: opKey ?? null });
      if (!om && !nm) {
        emit('CL102', { message: `${c.name} / ${it.id}: ${it.request.method} ${it.request.path} matches no operation`, affectedConsumers: [{ ...who, reason: 'unmatched' }] });
        continue;
      }
      if (!om || !nm) {
        // operation added or removed: CL001 handles removal impact below
      }
      const oldViol = om ? requestViolations(oldSet, oldModel.version, om.op, it, om.params) : [];
      const newViol = nm ? requestViolations(newSet, newModel.version, nm.op, it, nm.params) : [];
      const sends = sentInputs(it);

      // ---- attach this interaction to schema findings for the operation
      for (const f of byOp.get(opKey) ?? []) {
        const reason = affects(f, it, sends, newViol);
        if (!reason) continue;
        /** @type {any} */
        const entry = { ...who, reason };
        if (f.rule === 'CL042') {
          const a = it.expect.body.find((x) => Array.isArray(x.oneOf) && sameField(toFieldPath(x.segs), f.target?.field ?? []));
          if (a) {
            entry.escalatedTo = 'breaking';
            entry.reason = `asserts ${a.path} is one of ${JSON.stringify(a.oneOf)}`;
          }
        }
        f.affectedConsumers.push(entry);
      }

      // ---- static request check (new contract)
      const oldMsgs = new Set(oldViol.map((v) => v.message));
      for (const v of newViol) {
        const wasValid = !oldMsgs.has(v.message);
        emit('CL100', {
          operation: opKey,
          method: it.request.method,
          path: nm?.op.path,
          direction: 'request',
          severity: wasValid ? undefined : 'review',
          message: `${c.name} / ${it.id}: ${v.message}${wasValid ? '' : ' (also invalid against the old contract)'}`,
          target: { area: v.area === 'parameter' ? 'parameter' : 'body', param: v.key, field: v.field },
          new: nm ? newSet.location(nm.op.at.file, nm.op.at.ptr) : null,
          consumerAt: it.at,
          affectedConsumers: [{ ...who, reason: v.message }],
        });
      }

      // ---- static response expectations: guaranteed before, not after?
      if (om && nm) {
        const oe = expectedResponse(om.op, it);
        const ne = expectedResponse(nm.op, it);
        for (const a of it.expect.body) {
          const fp = toFieldPath(a.segs);
          const go = oe?.media?.schema ? guarantee(oldSet, oldModel.version, oe.media.schema, fp) : null;
          const gn = ne?.media?.schema ? guarantee(newSet, newModel.version, ne.media.schema, fp) : null;
          if (!go) continue;
          const co = guaranteedChecks(go, a);
          const cn = gn ? guaranteedChecks(gn, a) : {};
          const lost = Object.keys(co).filter((k) => co[k] && !cn[k]);
          if (!lost.length) continue;
          const statusLabel = ne?.status ?? oe?.status;
          emit('CL101', {
            operation: opKey,
            method: it.request.method,
            path: nm.op.path,
            direction: 'response',
            message: `${c.name} / ${it.id} asserts ${a.path} ${describeAssertion(a, lost)}: guaranteed by the old contract, not by the new one`,
            target: { area: 'response', status: statusLabel, mediaType: ne?.media?.mediaType, field: fp },
            field: `response ${statusLabel} ${fieldLabel(fp)}`,
            old: oldSet.location(go.at.file, go.at.ptr),
            new: gn ? newSet.location(gn.at.file, gn.at.ptr) : null,
            consumerAt: a.at,
            before: describeGuarantee(go),
            after: gn ? describeGuarantee(gn) : 'not declared',
            affectedConsumers: [{ ...who, reason: `assertion ${a.path} (${lost.join(', ')})` }],
          });
        }
      }
    }
  }

  // Escalate enum findings when a consumer asserts a closed list of values.
  for (const f of findings) {
    if (f.affectedConsumers.some((a) => a.escalatedTo === 'breaking') && SEVERITY_RANK[f.severity] < SEVERITY_RANK.breaking) {
      f.severity = 'breaking';
      f.assumptions.push('Escalated: at least one consumer asserts the value is one of a fixed list.');
    }
  }
  return { findings: extra, interactions };
}

/** @param {import('./consumer.js').Assertion} a @param {string[]} lost */
function describeAssertion(a, lost) {
  const parts = [];
  if (lost.includes('exists')) parts.push('exists');
  if (lost.includes('notNull')) parts.push('is not null');
  if (lost.includes('type')) parts.push(`is ${a.type}`);
  if (lost.includes('oneOf')) parts.push(`is one of ${JSON.stringify(a.oneOf)}`);
  return parts.join(' and ');
}

/** @param {ReturnType<typeof guarantee>} g */
function describeGuarantee(g) {
  if (!g.declared) return 'not declared';
  const t = g.types ? [...g.types].join(' | ') : 'any';
  return `${g.exists ? 'always present' : 'may be absent'}, ${t}${g.nullable ? ' | null' : ''}${g.enum ? ` (enum ${JSON.stringify(g.enum)})` : ''}`;
}

/**
 * What does an interaction send? Keys: "query:x", "header:x", "body" and body
 * field paths "body:customer.email".
 * @param {Interaction} it
 */
function sentInputs(it) {
  const s = new Set();
  for (const k of Object.keys(it.request.query)) s.add(`query:${k}`);
  for (const k of Object.keys(it.request.headers)) s.add(`header:${k}`);
  if (it.request.headers.cookie) for (const k of Object.keys(parseCookies(it.request.headers.cookie))) s.add(`cookie:${k}`);
  if (it.request.body !== undefined) {
    s.add('body');
    const walk = (/** @type {any} */ v, /** @type {string[]} */ fp) => {
      if (Array.isArray(v)) v.forEach((x) => walk(x, [...fp, '[]']));
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          s.add(`body:${[...fp, k].join('.')}`);
          walk(x, [...fp, k]);
        }
      }
    };
    walk(it.request.body, []);
  }
  return s;
}

/** @param {string[]} a @param {string[]} b */
function sameField(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
/** @param {string[]} a @param {string[]} b */
function isPrefix(a, b) {
  return a.length <= b.length && a.every((x, i) => x === b[i]);
}

/**
 * Decide whether a finding affects an interaction. Returns a reason or null.
 * @param {Finding} f
 * @param {Interaction} it
 * @param {Set<string>} sends
 * @param {{ area: string, key: string, field: string[], message: string }[]} newViol
 */
function affects(f, it, sends, newViol) {
  const t = f.target;
  if (!t) return null;
  if (f.severity === 'info' && f.rule !== 'CL003') return null;
  switch (t.area) {
    case 'operation':
      if (f.rule === 'CL001') return `calls ${it.request.method} ${it.request.path}`;
      if (f.rule === 'CL003') return 'calls a deprecated operation';
      return null;
    case 'security':
      return `calls ${it.request.method} ${it.request.path}`;
    case 'server':
      return null;
    case 'parameter': {
      const key = t.param ?? '';
      const sent = sends.has(key) || (key.startsWith('path:'));
      if (f.rule === 'CL010' || f.rule === 'CL011') return sent ? null : `does not send ${key}`;
      if (f.rule === 'CL013' || f.rule === 'CL015') return sent ? `sends ${key}` : null;
      const v = newViol.find((x) => x.area === 'parameter' && x.key === key);
      if (v) return v.message;
      return null;
    }
    case 'body': {
      const fieldKey = t.field?.length ? `body:${t.field.filter((x) => x !== '[]').join('.')}` : 'body';
      if (f.rule === 'CL020') return sends.has('body') ? null : 'sends no request body';
      if (f.rule === 'CL021') return sends.has('body') && (it.request.contentType ?? 'application/json').split(';')[0] === t.mediaType ? `sends ${t.mediaType}` : null;
      if (f.rule === 'CL023') return sends.has('body') ? 'sends a request body' : null;
      if (f.rule === 'CL033') return sends.has(fieldKey) ? null : `does not send ${fieldLabel(t.field ?? [])}`;
      if (f.rule === 'CL034' || f.rule === 'CL035') return sends.has(fieldKey) ? `sends ${fieldLabel(t.field ?? [])}` : null;
      const v = newViol.find((x) => x.area === 'body' && isPrefix(t.field ?? [], x.field));
      if (v) return v.message;
      return null;
    }
    case 'response':
    case 'header': {
      const expected = it.expect.status !== undefined ? String(it.expect.status) : null;
      if (f.rule === 'CL060' || f.rule === 'CL061') return expected === t.status ? `expects status ${expected}` : null;
      if (f.rule === 'CL062') return expected && /^2/.test(expected) ? `checks for exactly ${expected}` : null;
      if (expected && t.status && expected !== t.status && !(t.status.endsWith('XX') && t.status[0] === expected[0])) return null;
      if (!expected && t.status && !/^2/.test(t.status)) return null;
      if (t.area === 'header') return it.expect.headers[(t.param ?? '').toLowerCase()] ? `reads header ${t.param}` : null;
      if (f.rule === 'CL064') return 'reads this media type';
      const field = t.field ?? [];
      for (const a of it.expect.body) {
        const af = toFieldPath(a.segs);
        if (isPrefix(field, af)) return `asserts ${a.path}`;
        if (isPrefix(af, field) && a.equals !== undefined) return `asserts ${a.path} (parent of the changed field)`;
      }
      return null;
    }
    default:
      return null;
  }
}
