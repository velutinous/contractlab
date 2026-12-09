// Validates a JSON value against an OpenAPI schema (via schema views).
// Used for observed responses, consumer requests and generated cases.

import { view, deepEqual } from './schema.js';

/**
 * @typedef {import('./model.js').Cursor} Cursor
 * @typedef {{ path: string, schema: { file: string, pointer: string }, message: string, keyword: string }} ValidationError
 */

const FORMATS = {
  'date-time': (/** @type {string} */ s) => /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)),
  date: (/** @type {string} */ s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)),
  email: (/** @type {string} */ s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s),
  uuid: (/** @type {string} */ s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  uri: (/** @type {string} */ s) => {
    try {
      new URL(s);
      return true;
    } catch {
      return false;
    }
  },
  int32: (/** @type {number} */ n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647,
  int64: (/** @type {number} */ n) => Number.isInteger(n),
};

/** @param {any} v */
export function jsonType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/**
 * @param {import('./load.js').ContractSet} set
 * @param {string|null} version
 * @param {Cursor} cur
 * @param {any} value
 * @param {{ direction?: 'request'|'response', maxErrors?: number }} [opts]
 * @returns {ValidationError[]}
 */
export function validateValue(set, version, cur, value, opts = {}) {
  /** @type {ValidationError[]} */
  const errors = [];
  const max = opts.maxErrors ?? 50;
  const dir = opts.direction ?? 'response';
  const regexCache = new Map();

  /**
   * @param {Cursor} c
   * @param {any} v
   * @param {string} p
   * @param {number} depth
   * @param {ValidationError[]} out
   */
  const check = (c, v, p, depth, out) => {
    if (out.length >= max || depth > 64) return;
    const s = view(set, c, version);
    const loc = { file: set.location(s.at.file, s.at.ptr).file, pointer: s.at.ptr };
    const err = (/** @type {string} */ keyword, /** @type {string} */ message) => out.push({ path: p || '$', schema: loc, message, keyword });
    if (s.error) return err('$ref', s.error);
    if (v === null) {
      if (s.nullable || (!s.types && !s.enum)) return;
      return err('type', `expected ${s.types ? [...s.types].join(' | ') : 'a value'}, got null`);
    }
    const t = jsonType(v);
    if (s.types) {
      const ok = s.types.has(t) || (t === 'integer' && s.types.has('number'));
      if (!ok) return err('type', `expected ${[...s.types].join(' | ')}, got ${t}`);
    }
    if (s.enum && !s.enum.some((e) => deepEqual(e, v))) err('enum', `${JSON.stringify(v)} is not one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}`);
    const c0 = s.c;
    if (typeof v === 'number') {
      if (typeof c0.minimum === 'number' && v < c0.minimum) err('minimum', `${v} < minimum ${c0.minimum}`);
      if (typeof c0.maximum === 'number' && v > c0.maximum) err('maximum', `${v} > maximum ${c0.maximum}`);
      if (typeof c0.exclusiveMinimum === 'number' && v <= c0.exclusiveMinimum) err('exclusiveMinimum', `${v} <= exclusiveMinimum ${c0.exclusiveMinimum}`);
      if (typeof c0.exclusiveMaximum === 'number' && v >= c0.exclusiveMaximum) err('exclusiveMaximum', `${v} >= exclusiveMaximum ${c0.exclusiveMaximum}`);
      if (typeof c0.multipleOf === 'number' && c0.multipleOf > 0) {
        const r = v / c0.multipleOf;
        if (Math.abs(r - Math.round(r)) > 1e-9) err('multipleOf', `${v} is not a multiple of ${c0.multipleOf}`);
      }
      const f = /** @type {any} */ (FORMATS)[c0.format];
      if ((c0.format === 'int32' || c0.format === 'int64') && f && !f(v)) err('format', `${v} is not a valid ${c0.format}`);
    }
    if (typeof v === 'string') {
      const len = [...v].length;
      if (typeof c0.minLength === 'number' && len < c0.minLength) err('minLength', `length ${len} < minLength ${c0.minLength}`);
      if (typeof c0.maxLength === 'number' && len > c0.maxLength) err('maxLength', `length ${len} > maxLength ${c0.maxLength}`);
      if (typeof c0.pattern === 'string') {
        let re = regexCache.get(c0.pattern);
        if (re === undefined) {
          try {
            re = new RegExp(c0.pattern, 'u');
          } catch {
            re = null;
          }
          regexCache.set(c0.pattern, re);
        }
        // Bound the input checked by contract-supplied regexes (ReDoS guard).
        if (re && v.length <= 10000 && !re.test(v)) err('pattern', `does not match /${c0.pattern}/`);
      }
      const f = /** @type {any} */ (FORMATS)[c0.format];
      if (f && c0.format !== 'int32' && c0.format !== 'int64' && !f(v)) err('format', `${JSON.stringify(v.slice(0, 60))} is not a valid ${c0.format}`);
    }
    if (Array.isArray(v)) {
      if (typeof c0.minItems === 'number' && v.length < c0.minItems) err('minItems', `${v.length} items < minItems ${c0.minItems}`);
      if (typeof c0.maxItems === 'number' && v.length > c0.maxItems) err('maxItems', `${v.length} items > maxItems ${c0.maxItems}`);
      if (c0.uniqueItems) {
        const seen = new Set(v.map((x) => JSON.stringify(x)));
        if (seen.size !== v.length) err('uniqueItems', 'items are not unique');
      }
      if (s.items) v.forEach((item, i) => check(/** @type {Cursor} */ (s.items), item, `${p || '$'}[${i}]`, depth + 1, out));
    }
    if (t === 'object') {
      const keys = Object.keys(v);
      for (const name of s.required) {
        if (!Object.prototype.hasOwnProperty.call(v, name)) {
          const pc = s.properties.get(name);
          const pv = pc ? view(set, pc, version) : null;
          if (dir === 'response' && pv?.writeOnly) continue;
          if (dir === 'request' && pv?.readOnly) continue;
          err('required', `missing required property "${name}"`);
        }
      }
      for (const k of keys) {
        const pc = s.properties.get(k);
        const childPath = `${p || '$'}.${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}`;
        if (pc) check(pc, v[k], childPath, depth + 1, out);
        else if (s.additionalProperties === false) err('additionalProperties', `property "${k}" is not allowed`);
        else if (typeof s.additionalProperties === 'object') check(s.additionalProperties, v[k], childPath, depth + 1, out);
      }
      if (typeof c0.minProperties === 'number' && keys.length < c0.minProperties) err('minProperties', `${keys.length} properties < minProperties ${c0.minProperties}`);
      if (typeof c0.maxProperties === 'number' && keys.length > c0.maxProperties) err('maxProperties', `${keys.length} properties > maxProperties ${c0.maxProperties}`);
    }
    if (s.oneOf) {
      const matches = s.oneOf.filter((b) => {
        /** @type {ValidationError[]} */
        const tmp = [];
        check(b, v, p, depth + 1, tmp);
        return tmp.length === 0;
      }).length;
      if (matches !== 1) err('oneOf', `matches ${matches} of ${s.oneOf.length} oneOf variants (expected exactly 1)`);
    }
    if (s.anyOf) {
      const any = s.anyOf.some((b) => {
        /** @type {ValidationError[]} */
        const tmp = [];
        check(b, v, p, depth + 1, tmp);
        return tmp.length === 0;
      });
      if (!any) err('anyOf', `matches none of ${s.anyOf.length} anyOf variants`);
    }
    if (s.not) {
      /** @type {ValidationError[]} */
      const tmp = [];
      check(s.not, v, p, depth + 1, tmp);
      if (tmp.length === 0) err('not', 'matches a schema it must not match');
    }
  };
  check(cur, value, '', 0, errors);
  return errors;
}
