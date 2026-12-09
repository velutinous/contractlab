// Structural validation of OpenAPI 3.0 / 3.1 / 3.2 documents.
// This is not a full meta-schema validation: it checks what the comparison
// engine relies on and the mistakes that make compatibility results wrong.

import { METHODS, deref, oasVersion } from './model.js';
import { join } from '../util/pointer.js';

/**
 * @typedef {import('./load.js').ContractSet} ContractSet
 * @typedef {{ severity: 'error'|'warning', code: string, message: string, file: string, pointer: string, line?: number, col?: number }} Issue
 */

const PARAM_IN = new Set(['query', 'header', 'path', 'cookie', 'querystring']);
const SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const STATUS_RE = /^(default|[1-5]XX|[1-5][0-9]{2})$/i;

/**
 * @param {ContractSet} set
 * @returns {{ valid: boolean, version: string | null, issues: Issue[] }}
 */
export function validateContract(set) {
  /** @type {Issue[]} */
  const issues = [];
  for (const i of set.issues) {
    issues.push({ severity: i.code === 'remote-ref' ? 'warning' : 'error', code: i.code, message: i.message, file: i.file ?? '', pointer: i.pointer ?? '', line: i.line, col: i.col });
  }
  const root = set.root;
  if (!root) return finish(issues, null);
  const data = root.data;
  const file = set.entry;
  /**
   * @param {'error'|'warning'} severity
   * @param {string} code
   * @param {string} message
   * @param {string} f
   * @param {string} ptr
   */
  const add = (severity, code, message, f, ptr) => {
    const loc = set.location(f, ptr);
    issues.push({ severity, code, message, file: loc.file, pointer: ptr || '/', line: loc.line, col: loc.col });
  };

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    add('error', 'not-an-object', 'The document must be a YAML or JSON object', file, '');
    return finish(issues, null);
  }
  if (data.swagger) {
    add('error', 'unsupported-version', `Swagger ${data.swagger} is not supported; convert to OpenAPI 3.x first`, file, '/swagger');
    return finish(issues, null);
  }
  const version = oasVersion(data);
  if (!version) {
    add('error', 'unsupported-version', `"openapi" must be a 3.0.x, 3.1.x or 3.2.x version string (got ${JSON.stringify(data.openapi)})`, file, data.openapi === undefined ? '' : '/openapi');
    return finish(issues, null);
  }
  if (!data.info || typeof data.info !== 'object') add('error', 'missing-info', '"info" object is required', file, '');
  else {
    if (typeof data.info.title !== 'string') add('warning', 'missing-title', '"info.title" should be a string', file, '/info');
    if (typeof data.info.version !== 'string') add('warning', 'missing-version', '"info.version" should be a string (quote numbers like "1.0")', file, '/info');
  }
  if (data.paths === undefined && version === '3.0') add('error', 'missing-paths', '"paths" is required in OpenAPI 3.0', file, '');
  if (data.paths !== undefined && (typeof data.paths !== 'object' || Array.isArray(data.paths))) add('error', 'bad-paths', '"paths" must be an object', file, '/paths');

  const schemes = data.components?.securitySchemes ?? {};
  /** @param {any} reqs @param {string} f @param {string} ptr */
  const checkSecurity = (reqs, f, ptr) => {
    if (!Array.isArray(reqs)) {
      add('error', 'bad-security', '"security" must be an array of requirement objects', f, ptr);
      return;
    }
    reqs.forEach((r, i) => {
      if (!r || typeof r !== 'object') return add('error', 'bad-security', 'Security requirement must be an object', f, join(ptr, i));
      for (const name of Object.keys(r)) {
        if (!Object.prototype.hasOwnProperty.call(schemes, name) && !/^[a-z][a-z0-9+.-]*:/i.test(name)) {
          add('error', 'unknown-security-scheme', `Security scheme "${name}" is not defined in components.securitySchemes`, f, join(ptr, i, name));
        }
      }
    });
  };
  if (data.security !== undefined) checkSecurity(data.security, file, '/security');

  for (const [name, raw] of Object.entries(schemes)) {
    const r = deref(set, { file, ptr: join('/components/securitySchemes', name), value: raw });
    if (!r.ok) continue;
    const s = r.cur.value;
    const ptr = r.cur.ptr;
    if (!s || typeof s !== 'object') continue;
    if (!['apiKey', 'http', 'oauth2', 'openIdConnect', 'mutualTLS'].includes(s.type)) add('error', 'bad-security-scheme', `Security scheme "${name}" has invalid type ${JSON.stringify(s.type)}`, r.cur.file, ptr);
    if (s.type === 'apiKey' && (!s.name || !['query', 'header', 'cookie'].includes(s.in))) add('error', 'bad-security-scheme', `apiKey scheme "${name}" needs "name" and "in" (query, header or cookie)`, r.cur.file, ptr);
    if (s.type === 'http' && typeof s.scheme !== 'string') add('error', 'bad-security-scheme', `http scheme "${name}" needs "scheme"`, r.cur.file, ptr);
  }

  const opIds = new Map();
  const seenSchemas = new Set();
  const paths = data.paths && typeof data.paths === 'object' ? data.paths : {};
  for (const [p, rawItem] of Object.entries(paths)) {
    const itemPtr = join('/paths', p);
    if (p.startsWith('x-')) continue;
    if (!p.startsWith('/')) add('error', 'bad-path', `Path "${p}" must start with "/"`, file, itemPtr);
    const r = deref(set, { file, ptr: itemPtr, value: rawItem });
    if (!r.ok) {
      add('error', 'bad-ref', r.reason, r.at.file, r.at.ptr);
      continue;
    }
    const item = r.cur.value;
    if (!item || typeof item !== 'object') {
      add('error', 'bad-path-item', 'Path item must be an object', file, itemPtr);
      continue;
    }
    const templateNames = [...p.matchAll(/\{([^}/]*)\}/g)].map((m) => m[1]);
    const pathLevel = collectParams(set, r.cur.file, r.cur.ptr, item.parameters, add, seenSchemas, version);
    /** @type {[string, string, any][]} */
    const ops = METHODS.filter((m) => item[m]).map((m) => [m, join(r.cur.ptr, m), item[m]]);
    if (item.query && version !== '3.2') add('warning', 'query-method', 'The "query" operation is only defined in OpenAPI 3.2', r.cur.file, join(r.cur.ptr, 'query'));
    if (item.additionalOperations && typeof item.additionalOperations === 'object') {
      for (const [m, op] of Object.entries(item.additionalOperations)) ops.push([m, join(r.cur.ptr, 'additionalOperations', m), op]);
    }
    for (const [m, opPtr, rawOp] of ops) {
      const or = deref(set, { file: r.cur.file, ptr: opPtr, value: rawOp });
      if (!or.ok) {
        add('error', 'bad-ref', or.reason, or.at.file, or.at.ptr);
        continue;
      }
      const op = or.cur.value;
      const of = or.cur.file;
      const ptr = or.cur.ptr;
      if (!op || typeof op !== 'object') continue;
      if (typeof op.operationId === 'string') {
        if (opIds.has(op.operationId)) add('error', 'duplicate-operation-id', `operationId "${op.operationId}" is also used by ${opIds.get(op.operationId)}`, of, join(ptr, 'operationId'));
        else opIds.set(op.operationId, `${m.toUpperCase()} ${p}`);
      }
      const opLevel = collectParams(set, of, ptr, op.parameters, add, seenSchemas, version);
      const merged = new Map([...pathLevel, ...opLevel]);
      for (const name of templateNames) {
        if (!merged.has(`path:${name}`)) add('error', 'missing-path-parameter', `Path parameter "{${name}}" in ${p} is not declared for ${m.toUpperCase()}`, of, ptr);
      }
      for (const [k, v] of merged) {
        if (k.startsWith('path:') && !templateNames.includes(k.slice(5))) add('error', 'unknown-path-parameter', `Path parameter "${k.slice(5)}" does not appear in the template ${p}`, v.file, v.ptr);
      }
      if (op.requestBody) {
        const rb = deref(set, { file: of, ptr: join(ptr, 'requestBody'), value: op.requestBody });
        if (!rb.ok) add('error', 'bad-ref', rb.reason, rb.at.file, rb.at.ptr);
        else if (!rb.cur.value?.content || typeof rb.cur.value.content !== 'object') add('error', 'missing-content', 'requestBody needs "content"', rb.cur.file, rb.cur.ptr);
        else checkContent(set, rb.cur.file, rb.cur.ptr, rb.cur.value.content, add, seenSchemas, version);
      }
      if (op.responses === undefined) {
        if (version === '3.0') add('error', 'missing-responses', `${m.toUpperCase()} ${p} has no "responses"`, of, ptr);
        else add('warning', 'missing-responses', `${m.toUpperCase()} ${p} documents no responses`, of, ptr);
      } else if (typeof op.responses !== 'object' || Array.isArray(op.responses)) {
        add('error', 'bad-responses', '"responses" must be an object', of, join(ptr, 'responses'));
      } else {
        const codes = Object.keys(op.responses).filter((c) => !c.startsWith('x-'));
        if (!codes.length) add('error', 'empty-responses', `${m.toUpperCase()} ${p} must document at least one response`, of, join(ptr, 'responses'));
        for (const code of codes) {
          const rptr = join(ptr, 'responses', code);
          if (!STATUS_RE.test(code)) add('error', 'bad-status-code', `"${code}" is not a valid response status code`, of, rptr);
          const rr = deref(set, { file: of, ptr: rptr, value: op.responses[code] });
          if (!rr.ok) {
            add('error', 'bad-ref', rr.reason, rr.at.file, rr.at.ptr);
            continue;
          }
          const resp = rr.cur.value;
          if (!resp || typeof resp !== 'object') continue;
          if (typeof resp.description !== 'string' && version === '3.0') add('warning', 'missing-description', `Response ${code} should have a description`, rr.cur.file, rr.cur.ptr);
          if (resp.content) checkContent(set, rr.cur.file, rr.cur.ptr, resp.content, add, seenSchemas, version);
          if (resp.headers && typeof resp.headers === 'object') {
            for (const [hn, h] of Object.entries(resp.headers)) {
              const hr = deref(set, { file: rr.cur.file, ptr: join(rr.cur.ptr, 'headers', hn), value: h });
              if (!hr.ok) add('error', 'bad-ref', hr.reason, hr.at.file, hr.at.ptr);
              else if (hr.cur.value?.schema) checkSchema(set, { file: hr.cur.file, ptr: join(hr.cur.ptr, 'schema'), value: hr.cur.value.schema }, add, seenSchemas, version);
            }
          }
        }
      }
      if (op.security !== undefined) checkSecurity(op.security, of, join(ptr, 'security'));
    }
  }

  // Unreferenced component schemas are still part of the contract.
  const comps = data.components?.schemas;
  if (comps && typeof comps === 'object') {
    for (const [name, s] of Object.entries(comps)) checkSchema(set, { file, ptr: join('/components/schemas', name), value: s }, add, seenSchemas, version);
  }
  return finish(issues, version);
}

/** @param {Issue[]} issues @param {string|null} version */
function finish(issues, version) {
  return { valid: !issues.some((i) => i.severity === 'error'), version, issues };
}

/**
 * @param {ContractSet} set
 * @param {string} file
 * @param {string} parentPtr
 * @param {any} list
 * @param {Function} add
 * @param {Set<string>} seen
 * @param {string} version
 */
function collectParams(set, file, parentPtr, list, add, seen, version) {
  /** @type {Map<string, {file: string, ptr: string}>} */
  const out = new Map();
  if (list === undefined) return out;
  if (!Array.isArray(list)) {
    add('error', 'bad-parameters', '"parameters" must be an array', file, join(parentPtr, 'parameters'));
    return out;
  }
  list.forEach((raw, i) => {
    const r = deref(set, { file, ptr: join(parentPtr, 'parameters', i), value: raw });
    if (!r.ok) return add('error', 'bad-ref', r.reason, r.at.file, r.at.ptr);
    const p = r.cur.value;
    const f = r.cur.file;
    const ptr = r.cur.ptr;
    if (!p || typeof p !== 'object') return add('error', 'bad-parameter', 'Parameter must be an object', f, ptr);
    if (typeof p.name !== 'string') return add('error', 'bad-parameter', 'Parameter needs a "name"', f, ptr);
    if (!PARAM_IN.has(p.in)) return add('error', 'bad-parameter', `Parameter "${p.name}" has invalid "in": ${JSON.stringify(p.in)}`, f, ptr);
    if (p.in === 'querystring' && version !== '3.2') add('warning', 'querystring', '`in: querystring` is only defined in OpenAPI 3.2', f, join(ptr, 'in'));
    if (p.in === 'path' && p.required !== true) add('error', 'path-parameter-not-required', `Path parameter "${p.name}" must have required: true`, f, ptr);
    if (!p.schema && !p.content) add('error', 'parameter-without-schema', `Parameter "${p.name}" needs "schema" or "content"`, f, ptr);
    if (p.schema && p.content) add('error', 'parameter-schema-and-content', `Parameter "${p.name}" must not have both "schema" and "content"`, f, ptr);
    if (p.schema) checkSchema(set, { file: f, ptr: join(ptr, 'schema'), value: p.schema }, add, seen, version);
    const key = `${p.in}:${p.in === 'header' ? p.name.toLowerCase() : p.name}`;
    if (out.has(key)) add('error', 'duplicate-parameter', `Parameter "${p.name}" in ${p.in} is declared twice`, f, ptr);
    out.set(key, { file: f, ptr });
  });
  return out;
}

/**
 * @param {ContractSet} set
 * @param {string} file
 * @param {string} ptr
 * @param {any} content
 * @param {Function} add
 * @param {Set<string>} seen
 * @param {string} version
 */
function checkContent(set, file, ptr, content, add, seen, version) {
  if (!content || typeof content !== 'object') return;
  for (const [mt, m] of Object.entries(content)) {
    const mptr = join(ptr, 'content', mt);
    if (!/^[^/\s]+\/[^/\s]+$/.test(mt.split(';')[0].trim())) add('error', 'bad-media-type', `"${mt}" is not a valid media type`, file, mptr);
    if (m && typeof m === 'object' && m.schema !== undefined) checkSchema(set, { file, ptr: join(mptr, 'schema'), value: m.schema }, add, seen, version);
  }
}

/**
 * @param {ContractSet} set
 * @param {{ file: string, ptr: string, value: any }} cur
 * @param {Function} add
 * @param {Set<string>} seen
 * @param {string} version
 * @param {number} [depth]
 */
function checkSchema(set, cur, add, seen, version, depth = 0) {
  if (depth > 64) return;
  const r = deref(set, cur);
  if (!r.ok) return add('error', 'bad-ref', r.reason, r.at.file, r.at.ptr);
  const { file, ptr, value: s } = r.cur;
  const key = file + '#' + ptr;
  if (seen.has(key)) return;
  seen.add(key);
  if (typeof s === 'boolean') {
    if (version === '3.0') add('error', 'bad-schema', 'Boolean schemas are not allowed in OpenAPI 3.0', file, ptr);
    return;
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return add('error', 'bad-schema', 'Schema must be an object', file, ptr);
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (Array.isArray(s.type) && version === '3.0') add('error', 'bad-schema-type', 'In OpenAPI 3.0 "type" must be a single string; use nullable: true for null', file, join(ptr, 'type'));
    for (const t of types) {
      if (!SCHEMA_TYPES.has(t) || (t === 'null' && version === '3.0')) add('error', 'bad-schema-type', `Invalid schema type ${JSON.stringify(t)}`, file, join(ptr, 'type'));
    }
    if (version === '3.0' && s.type === 'array' && s.items === undefined) add('error', 'array-without-items', 'In OpenAPI 3.0 an array schema must define "items"', file, ptr);
  }
  if (s.nullable !== undefined && version !== '3.0') add('warning', 'nullable-ignored', '"nullable" is not a keyword in OpenAPI 3.1+; it is ignored. Use type: [..., "null"]', file, join(ptr, 'nullable'));
  if (s.nullable === true && version === '3.0' && s.type === undefined) add('warning', 'nullable-without-type', '"nullable: true" has no effect without "type" in OpenAPI 3.0', file, join(ptr, 'nullable'));
  if (s.required !== undefined) {
    if (!Array.isArray(s.required) || s.required.some((x) => typeof x !== 'string')) add('error', 'bad-required', '"required" must be an array of property names', file, join(ptr, 'required'));
    else if (s.properties && typeof s.properties === 'object' && s.additionalProperties === false) {
      for (const n of s.required) if (!(n in s.properties)) add('warning', 'required-not-declared', `Required property "${n}" is not declared and additionalProperties is false`, file, join(ptr, 'required'));
    }
  }
  if (s.enum !== undefined && (!Array.isArray(s.enum) || s.enum.length === 0)) add('error', 'bad-enum', '"enum" must be a non-empty array', file, join(ptr, 'enum'));
  if (typeof s.pattern === 'string') {
    try {
      new RegExp(s.pattern, 'u');
    } catch {
      add('error', 'bad-pattern', `"pattern" is not a valid regular expression: ${s.pattern}`, file, join(ptr, 'pattern'));
    }
  }
  for (const [lo, hi] of [['minimum', 'maximum'], ['minLength', 'maxLength'], ['minItems', 'maxItems']]) {
    if (typeof s[lo] === 'number' && typeof s[hi] === 'number' && s[lo] > s[hi]) add('error', 'impossible-bounds', `${lo} (${s[lo]}) is greater than ${hi} (${s[hi]})`, file, join(ptr, lo));
  }
  if (s.properties !== undefined) {
    if (!s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties)) add('error', 'bad-properties', '"properties" must be an object', file, join(ptr, 'properties'));
    else for (const [n, ps] of Object.entries(s.properties)) checkSchema(set, { file, ptr: join(ptr, 'properties', n), value: ps }, add, seen, version, depth + 1);
  }
  if (s.items && typeof s.items === 'object' && !Array.isArray(s.items)) checkSchema(set, { file, ptr: join(ptr, 'items'), value: s.items }, add, seen, version, depth + 1);
  if (s.additionalProperties && typeof s.additionalProperties === 'object') checkSchema(set, { file, ptr: join(ptr, 'additionalProperties'), value: s.additionalProperties }, add, seen, version, depth + 1);
  for (const k of ['allOf', 'oneOf', 'anyOf']) {
    if (s[k] === undefined) continue;
    if (!Array.isArray(s[k]) || s[k].length === 0) add('error', 'bad-composition', `"${k}" must be a non-empty array`, file, join(ptr, k));
    else s[k].forEach((/** @type {any} */ x, /** @type {number} */ i) => checkSchema(set, { file, ptr: join(ptr, k, i), value: x }, add, seen, version, depth + 1));
  }
  if (s.not !== undefined) checkSchema(set, { file, ptr: join(ptr, 'not'), value: s.not }, add, seen, version, depth + 1);
}
