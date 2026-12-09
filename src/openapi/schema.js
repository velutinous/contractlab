// A normalised "view" of an OpenAPI Schema Object that hides the differences
// between OpenAPI 3.0 (nullable: true) and 3.1/3.2 (type: [x, "null"]) and
// flattens allOf where that is safe. The comparison engine and the runtime
// validator both work on views.

import { deref } from './model.js';
import { join } from '../util/pointer.js';

/**
 * @typedef {import('./model.js').Cursor} Cursor
 * @typedef {import('./load.js').ContractSet} ContractSet
 * @typedef {{
 *   at: Cursor,
 *   types: Set<string> | null,
 *   nullable: boolean,
 *   enum: any[] | null,
 *   properties: Map<string, Cursor>,
 *   propertyOrigin: Map<string, Cursor>,
 *   required: Set<string>,
 *   additionalProperties: boolean | Cursor,
 *   additionalPropertiesExplicit: boolean,
 *   items: Cursor | null,
 *   c: Record<string, any>,
 *   oneOf: Cursor[] | null,
 *   anyOf: Cursor[] | null,
 *   not: Cursor | null,
 *   discriminator: any,
 *   readOnly: boolean,
 *   writeOnly: boolean,
 *   hasDefault: boolean,
 *   default: any,
 *   deprecated: boolean,
 *   unsupported: string[],
 *   notes: string[],
 *   error?: string,
 * }} SchemaView
 */

export const CONSTRAINT_KEYS = [
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minLength', 'maxLength', 'pattern', 'format',
  'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties',
];

const UNSUPPORTED_KEYS = ['if', 'then', 'else', 'patternProperties', 'dependentSchemas', 'dependentRequired', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'prefixItems', 'propertyNames', '$dynamicRef'];

/** @returns {SchemaView} */
function empty(/** @type {Cursor} */ at) {
  return {
    at,
    types: null,
    nullable: false,
    enum: null,
    properties: new Map(),
    propertyOrigin: new Map(),
    required: new Set(),
    additionalProperties: true,
    additionalPropertiesExplicit: false,
    items: null,
    c: {},
    oneOf: null,
    anyOf: null,
    not: null,
    discriminator: undefined,
    readOnly: false,
    writeOnly: false,
    hasDefault: false,
    default: undefined,
    deprecated: false,
    unsupported: [],
    notes: [],
  };
}

/**
 * Build a view for the schema at a cursor.
 * @param {ContractSet} set
 * @param {Cursor} cur
 * @param {string | null} version '3.0' | '3.1' | '3.2'
 * @param {number} [depth]
 * @returns {SchemaView}
 */
export function view(set, cur, version, depth = 0) {
  const r = deref(set, cur);
  if (!r.ok) {
    const v = empty(cur);
    v.error = r.reason;
    return v;
  }
  const at = r.cur;
  const s = at.value;
  const v = empty(at);
  if (s === true || s === undefined || s === null) return v; // accepts anything
  if (s === false) {
    v.types = new Set();
    v.notes.push('Schema is `false` (accepts nothing)');
    return v;
  }
  if (typeof s !== 'object' || Array.isArray(s)) {
    v.error = 'Schema must be an object';
    return v;
  }
  const is30 = version === '3.0';

  // In 3.1+, $ref may have sibling keywords; treat as allOf([ref, siblings]).
  if (r.via.length === 0 && typeof s.$ref === 'string') {
    // unreachable: deref would have followed it
  }

  // Types
  if (typeof s.type === 'string') v.types = new Set([s.type]);
  else if (Array.isArray(s.type)) v.types = new Set(s.type.map(String));
  if (v.types && v.types.has('null')) {
    v.nullable = true;
    v.types.delete('null');
  }
  if (s.nullable === true) {
    if (is30) {
      // 3.0.4: "only takes effect if type is explicitly defined within the same Schema Object"
      if (v.types) v.nullable = true;
      else v.notes.push('`nullable: true` without `type` has no effect in OpenAPI 3.0');
    } else {
      v.notes.push('`nullable` is not a keyword in OpenAPI 3.1+; use `type: [..., "null"]`');
    }
  }
  if (Array.isArray(s.enum)) {
    v.enum = s.enum.filter((x) => x !== null);
    if (s.enum.includes(null)) v.nullable = v.nullable || !is30 || s.nullable === true;
  }
  if ('const' in s) {
    if (s.const === null) {
      v.nullable = true;
      v.enum = [];
    } else v.enum = [s.const];
  }
  if (s.type === 'null') v.types = new Set();

  if (s.properties && typeof s.properties === 'object') {
    for (const name of Object.keys(s.properties)) {
      const pc = { file: at.file, ptr: join(at.ptr, 'properties', name), value: s.properties[name] };
      v.properties.set(name, pc);
      v.propertyOrigin.set(name, pc);
    }
  }
  if (Array.isArray(s.required)) for (const n of s.required) if (typeof n === 'string') v.required.add(n);
  if (s.additionalProperties === false) {
    v.additionalProperties = false;
    v.additionalPropertiesExplicit = true;
  } else if (s.additionalProperties && typeof s.additionalProperties === 'object') {
    v.additionalProperties = { file: at.file, ptr: join(at.ptr, 'additionalProperties'), value: s.additionalProperties };
    v.additionalPropertiesExplicit = true;
  } else if (s.additionalProperties === true) v.additionalPropertiesExplicit = true;
  if (s.items !== undefined && !Array.isArray(s.items)) v.items = { file: at.file, ptr: join(at.ptr, 'items'), value: s.items };

  for (const k of CONSTRAINT_KEYS) if (s[k] !== undefined) v.c[k] = s[k];
  // Normalise 3.0 boolean exclusive bounds to 3.1 numeric form.
  if (typeof s.exclusiveMinimum === 'boolean') {
    delete v.c.exclusiveMinimum;
    if (s.exclusiveMinimum && typeof s.minimum === 'number') {
      v.c.exclusiveMinimum = s.minimum;
      delete v.c.minimum;
    }
  }
  if (typeof s.exclusiveMaximum === 'boolean') {
    delete v.c.exclusiveMaximum;
    if (s.exclusiveMaximum && typeof s.maximum === 'number') {
      v.c.exclusiveMaximum = s.maximum;
      delete v.c.maximum;
    }
  }

  if (Array.isArray(s.oneOf)) v.oneOf = s.oneOf.map((x, i) => ({ file: at.file, ptr: join(at.ptr, 'oneOf', i), value: x }));
  if (Array.isArray(s.anyOf)) v.anyOf = s.anyOf.map((x, i) => ({ file: at.file, ptr: join(at.ptr, 'anyOf', i), value: x }));
  if (s.not !== undefined) v.not = { file: at.file, ptr: join(at.ptr, 'not'), value: s.not };
  v.discriminator = s.discriminator;
  v.readOnly = s.readOnly === true;
  v.writeOnly = s.writeOnly === true;
  if ('default' in s) {
    v.hasDefault = true;
    v.default = s.default;
  }
  v.deprecated = s.deprecated === true;
  for (const k of UNSUPPORTED_KEYS) if (s[k] !== undefined) v.unsupported.push(k);
  if (Array.isArray(s.items)) v.unsupported.push('items (array form)');

  // allOf: flatten into this view when every member is a plain object schema.
  if (Array.isArray(s.allOf) && depth < 16) {
    s.allOf.forEach((/** @type {any} */ member, /** @type {number} */ i) => {
      const mv = view(set, { file: at.file, ptr: join(at.ptr, 'allOf', i), value: member }, version, depth + 1);
      mergeInto(v, mv);
    });
  }
  // nullable in 3.0 applies to explicit types only; a bare $ref sibling is ignored by the spec.
  if (!v.types && v.nullable && is30) v.nullable = false;
  return v;
}

/**
 * Merge an allOf member into a view (intersection semantics).
 * @param {SchemaView} v
 * @param {SchemaView} m
 */
function mergeInto(v, m) {
  if (m.error) v.notes.push(`allOf member could not be resolved: ${m.error}`);
  if (m.types) {
    if (!v.types) v.types = new Set(m.types);
    else {
      const inter = new Set([...v.types].filter((t) => m.types?.has(t) || (t === 'integer' && m.types?.has('number'))));
      if (m.types.has('integer') && v.types.has('number')) inter.add('integer');
      v.types = inter;
      if (inter.size === 0) v.notes.push('allOf members have no type in common (schema accepts nothing)');
    }
  }
  // null must be allowed by every member (an unconstrained member allows it).
  const memberAllowsNull = m.nullable || (!m.types && !m.enum);
  const selfAllowsNull = v.nullable || (!v.types && !v.enum);
  v.nullable = memberAllowsNull && selfAllowsNull && (v.nullable || m.nullable);
  if (m.enum) v.enum = v.enum ? v.enum.filter((x) => m.enum?.some((y) => deepEqual(x, y))) : [...m.enum];
  for (const [k, pc] of m.properties) {
    if (v.properties.has(k)) {
      const existing = v.properties.get(k);
      if (existing && JSON.stringify(existing.value) !== JSON.stringify(pc.value)) {
        v.notes.push(`Property "${k}" is declared in more than one allOf member; the first declaration is compared`);
      }
      continue;
    }
    v.properties.set(k, pc);
    v.propertyOrigin.set(k, pc);
  }
  for (const r of m.required) v.required.add(r);
  if (m.additionalProperties === false) {
    v.additionalProperties = false;
    v.additionalPropertiesExplicit = true;
  }
  if (!v.items && m.items) v.items = m.items;
  for (const [k, val] of Object.entries(m.c)) {
    if (v.c[k] === undefined) v.c[k] = val;
    else if (k === 'minimum' || k === 'minLength' || k === 'minItems' || k === 'exclusiveMinimum' || k === 'minProperties') v.c[k] = Math.max(v.c[k], val);
    else if (k === 'maximum' || k === 'maxLength' || k === 'maxItems' || k === 'exclusiveMaximum' || k === 'maxProperties') v.c[k] = Math.min(v.c[k], val);
  }
  if (m.oneOf) v.oneOf = v.oneOf ?? m.oneOf;
  if (m.anyOf) v.anyOf = v.anyOf ?? m.anyOf;
  v.readOnly = v.readOnly || m.readOnly;
  v.writeOnly = v.writeOnly || m.writeOnly;
  v.unsupported.push(...m.unsupported);
  v.notes.push(...m.notes);
  if (!v.discriminator && m.discriminator) v.discriminator = m.discriminator;
}

/**
 * @param {any} a
 * @param {any} b
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/** Human readable type list, e.g. "string | null". */
export function describeTypes(/** @type {SchemaView} */ v) {
  const parts = v.types ? [...v.types].sort() : ['any'];
  if (v.types && v.types.size === 0 && !v.nullable) return 'never';
  if (v.nullable) parts.push('null');
  return parts.filter((p) => !(p === 'any' && v.nullable && parts.length > 2)).join(' | ');
}
