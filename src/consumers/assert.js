// Evaluates consumer assertions against an observed response.

import { evaluatePath } from './consumer.js';
import { jsonType } from '../openapi/validator.js';
import { deepEqual } from '../openapi/schema.js';

/**
 * @typedef {import('./consumer.js').Assertion} Assertion
 * @typedef {{ check: string, path: string, ok: boolean, message: string, actual?: any }} AssertionResult
 */

/** Checks that only constrain structure (used for generated variants). */
export const STRUCTURAL = new Set(['exists', 'type', 'notNull', 'oneOf']);

/**
 * @param {Assertion[]} assertions
 * @param {any} body parsed JSON body (undefined when not JSON)
 * @param {{ structuralOnly?: boolean }} [opts]
 * @returns {AssertionResult[]}
 */
export function evaluateAssertions(assertions, body, opts = {}) {
  /** @type {AssertionResult[]} */
  const out = [];
  for (const a of assertions) {
    const { matches, missing } = evaluatePath(a.segs, body);
    const wildcard = a.segs.includes('*');
    const checks = Object.keys(a).filter((k) => !['path', 'segs', 'at'].includes(k));
    for (const check of checks) {
      if (opts.structuralOnly && !STRUCTURAL.has(check)) continue;
      const expected = /** @type {any} */ (a)[check];
      const res = (/** @type {boolean} */ ok, /** @type {string} */ message, /** @type {any} */ actual) => out.push({ check, path: a.path, ok, message, actual });
      if (check === 'exists') {
        const present = matches.length > 0 && (wildcard ? missing.length === 0 : true);
        res(present === expected, expected ? (present ? 'present' : `missing (${missing[0] ?? a.path})`) : present ? 'present but expected absent' : 'absent', undefined);
        continue;
      }
      if (!matches.length) {
        // A wildcard over an empty array is vacuously true; a missing plain path fails.
        if (wildcard && missing.length === 0) res(true, 'no elements to check', undefined);
        else res(false, `missing (${missing[0] ?? a.path})`, undefined);
        continue;
      }
      if (check === 'minItems' || check === 'maxItems') {
        for (const m of matches) {
          const n = Array.isArray(m.value) ? m.value.length : null;
          const ok = n !== null && (check === 'minItems' ? n >= expected : n <= expected);
          res(ok, n === null ? `${m.path} is ${jsonType(m.value)}, not an array` : `${m.path} has ${n} items`, n);
        }
        continue;
      }
      for (const m of matches) {
        const v = m.value;
        switch (check) {
          case 'type': {
            const t = jsonType(v);
            const ok = t === expected || (expected === 'number' && t === 'integer');
            res(ok, ok ? `${m.path} is ${t}` : `${m.path} is ${t}, expected ${expected}`, v);
            break;
          }
          case 'notNull':
            res(v !== null, v === null ? `${m.path} is null` : `${m.path} is not null`, v);
            break;
          case 'equals':
            res(deepEqual(v, expected), `${m.path} = ${short(v)}${deepEqual(v, expected) ? '' : `, expected ${short(expected)}`}`, v);
            break;
          case 'oneOf': {
            const ok = Array.isArray(expected) && expected.some((x) => deepEqual(x, v));
            res(ok, ok ? `${m.path} = ${short(v)}` : `${m.path} = ${short(v)}, expected one of ${short(expected)}`, v);
            break;
          }
          case 'matches': {
            let ok = false;
            try {
              ok = typeof v === 'string' && v.length <= 10000 && new RegExp(expected, 'u').test(v);
            } catch {
              ok = false;
            }
            res(ok, `${m.path} = ${short(v)}${ok ? '' : ` does not match /${expected}/`}`, v);
            break;
          }
          case 'gte':
          case 'lte': {
            const ok = typeof v === 'number' && (check === 'gte' ? v >= expected : v <= expected);
            res(ok, `${m.path} = ${short(v)}${ok ? '' : `, expected ${check === 'gte' ? '>=' : '<='} ${expected}`}`, v);
            break;
          }
          default:
            break;
        }
      }
    }
  }
  return out;
}

/** @param {any} v */
function short(v) {
  const s = JSON.stringify(v);
  return s === undefined ? 'undefined' : s.length > 80 ? s.slice(0, 77) + '...' : s;
}
