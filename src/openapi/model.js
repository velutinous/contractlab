// Normalises an OpenAPI 3.x document into an operation model used by the
// comparison engine. Everything keeps a (file, pointer) cursor so findings can
// point at exact source lines.

import { join } from '../util/pointer.js';

export const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query'];
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'QUERY']);

/**
 * @typedef {{ file: string, ptr: string, value: any }} Cursor
 * @typedef {import('./load.js').ContractSet} ContractSet
 */

/**
 * Follow $ref chains. Returns the final cursor, or an error description.
 * @param {ContractSet} set
 * @param {Cursor} cur
 * @returns {{ ok: true, cur: Cursor, via: Cursor[] } | { ok: false, reason: string, at: Cursor }}
 */
export function deref(set, cur) {
  /** @type {Cursor[]} */
  const via = [];
  const seen = new Set();
  let c = cur;
  while (c.value && typeof c.value === 'object' && typeof c.value.$ref === 'string') {
    const key = c.file + '#' + c.ptr;
    if (seen.has(key) || via.length > 64) return { ok: false, reason: `Circular $ref chain at ${c.value.$ref}`, at: c };
    seen.add(key);
    const r = set.resolveRef(c.file, c.value.$ref);
    if (!r.ok) return { ok: false, reason: r.reason, at: c };
    via.push(c);
    c = { file: r.file.abs, ptr: r.pointer, value: r.value };
  }
  return { ok: true, cur: c, via };
}

/**
 * Detect the OpenAPI major/minor line.
 * @param {any} data
 * @returns {'3.0' | '3.1' | '3.2' | null}
 */
export function oasVersion(data) {
  const v = data && typeof data.openapi === 'string' ? data.openapi : '';
  const m = /^3\.(0|1|2)\.\d+/.exec(v);
  return m ? /** @type {any} */ ('3.' + m[1]) : null;
}

/** Path template -> comparison key: /orders/{id} -> /orders/{} */
export function pathKey(p) {
  return p.replace(/\{[^}/]*\}/g, '{}').replace(/\/+$/, '') || '/';
}

/** Normalise a media type for comparison (drops parameters such as charset). */
export function mediaKey(mt) {
  return String(mt).split(';')[0].trim().toLowerCase();
}

/**
 * @param {string} inLoc
 * @param {string} name
 */
export function paramKey(inLoc, name) {
  return inLoc === 'header' ? `header:${String(name).toLowerCase()}` : `${inLoc}:${name}`;
}

const IGNORED_HEADER_PARAMS = new Set(['accept', 'content-type', 'authorization']);

/**
 * @typedef {{ key: string, name: string, in: string, required: boolean, schema: Cursor | null, style?: string, explode?: boolean, deprecated: boolean, at: Cursor, content?: string[] }} Param
 * @typedef {{ mediaType: string, raw: string, schema: Cursor | null, at: Cursor }} Media
 * @typedef {{ name: string, required: boolean, schema: Cursor | null, at: Cursor }} Header
 * @typedef {{ code: string, at: Cursor, content: Map<string, Media>, headers: Map<string, Header> }} Response
 * @typedef {{ schemes: Record<string, string[]> }} SecurityAlt
 * @typedef {{ alternatives: SecurityAlt[], at: Cursor | null, source: 'operation' | 'global' | 'none' }} Security
 * @typedef {{
 *   key: string, method: string, path: string, at: Cursor, operationId?: string, deprecated: boolean,
 *   params: Map<string, Param>, requestBody: { required: boolean, at: Cursor, content: Map<string, Media> } | null,
 *   responses: Map<string, Response>, security: Security
 * }} Operation
 * @typedef {{ name: string, type: string, scheme?: string, in?: string, paramName?: string, at: Cursor, raw: any }} SecurityScheme
 * @typedef {{ version: '3.0'|'3.1'|'3.2'|null, operations: Map<string, Operation>, schemes: Map<string, SecurityScheme>, servers: string[], problems: {message: string, at: Cursor}[] }} ApiModel
 */

/**
 * @param {ContractSet} set
 * @returns {ApiModel}
 */
export function buildModel(set) {
  const rootFile = set.entry;
  const data = set.data ?? {};
  /** @type {ApiModel} */
  const model = { version: oasVersion(data), operations: new Map(), schemes: new Map(), servers: [], problems: [] };
  /** @param {string} message @param {Cursor} at */
  const problem = (message, at) => model.problems.push({ message, at });

  /** @param {Cursor} c */
  const d = (c) => {
    const r = deref(set, c);
    if (!r.ok) {
      problem(r.reason, r.at);
      return null;
    }
    return r.cur;
  };

  if (Array.isArray(data.servers)) {
    for (const s of data.servers) if (s && typeof s.url === 'string') model.servers.push(s.url);
  }

  // Security schemes
  const comps = data.components && typeof data.components === 'object' ? data.components : {};
  const ss = comps.securitySchemes && typeof comps.securitySchemes === 'object' ? comps.securitySchemes : {};
  for (const [name, raw] of Object.entries(ss)) {
    const c = d({ file: rootFile, ptr: join('/components/securitySchemes', name), value: raw });
    if (!c || !c.value || typeof c.value !== 'object') continue;
    const v = c.value;
    model.schemes.set(name, {
      name,
      type: String(v.type ?? ''),
      scheme: typeof v.scheme === 'string' ? v.scheme.toLowerCase() : undefined,
      in: v.in,
      paramName: v.name,
      at: c,
      raw: v,
    });
  }

  const globalSecurity = Array.isArray(data.security) ? data.security : null;

  const paths = data.paths && typeof data.paths === 'object' ? data.paths : {};
  for (const [p, rawItem] of Object.entries(paths)) {
    const itemCur = d({ file: rootFile, ptr: join('/paths', p), value: rawItem });
    if (!itemCur || !itemCur.value || typeof itemCur.value !== 'object') continue;
    const item = itemCur.value;
    const pathParams = collectParams(itemCur, item.parameters, d, problem, p);

    /** @type {[string, Cursor][]} */
    const ops = [];
    for (const m of METHODS) {
      if (item[m] && typeof item[m] === 'object') ops.push([m.toUpperCase(), { file: itemCur.file, ptr: join(itemCur.ptr, m), value: item[m] }]);
    }
    if (item.additionalOperations && typeof item.additionalOperations === 'object') {
      for (const [m, op] of Object.entries(item.additionalOperations)) {
        if (op && typeof op === 'object') ops.push([m.toUpperCase(), { file: itemCur.file, ptr: join(itemCur.ptr, 'additionalOperations', m), value: op }]);
      }
    }

    for (const [method, opCur0] of ops) {
      const opCur = d(opCur0);
      if (!opCur) continue;
      const op = opCur.value;
      const params = new Map(pathParams);
      for (const [k, v] of collectParams(opCur, op.parameters, d, problem, p)) params.set(k, v);

      /** @type {any} */
      let requestBody = null;
      if (op.requestBody) {
        const rb = d({ file: opCur.file, ptr: join(opCur.ptr, 'requestBody'), value: op.requestBody });
        if (rb && rb.value && typeof rb.value === 'object') {
          requestBody = { required: rb.value.required === true, at: rb, content: collectContent(rb, d) };
        }
      }

      /** @type {Map<string, Response>} */
      const responses = new Map();
      if (op.responses && typeof op.responses === 'object') {
        for (const [code, raw] of Object.entries(op.responses)) {
          if (code.startsWith('x-')) continue;
          const rc = d({ file: opCur.file, ptr: join(opCur.ptr, 'responses', code), value: raw });
          if (!rc || !rc.value || typeof rc.value !== 'object') continue;
          /** @type {Map<string, Header>} */
          const headers = new Map();
          if (rc.value.headers && typeof rc.value.headers === 'object') {
            for (const [hn, hraw] of Object.entries(rc.value.headers)) {
              if (hn.toLowerCase() === 'content-type') continue; // ignored by spec
              const hc = d({ file: rc.file, ptr: join(rc.ptr, 'headers', hn), value: hraw });
              if (!hc || !hc.value) continue;
              headers.set(hn.toLowerCase(), {
                name: hn,
                required: hc.value.required === true,
                schema: hc.value.schema ? { file: hc.file, ptr: join(hc.ptr, 'schema'), value: hc.value.schema } : null,
                at: hc,
              });
            }
          }
          responses.set(code.toUpperCase(), { code: code.toUpperCase(), at: rc, content: collectContent(rc, d), headers });
        }
      }

      /** @type {Security} */
      let security;
      if (Array.isArray(op.security)) {
        security = { alternatives: secAlts(op.security), at: { file: opCur.file, ptr: join(opCur.ptr, 'security'), value: op.security }, source: 'operation' };
      } else if (globalSecurity) {
        security = { alternatives: secAlts(globalSecurity), at: { file: rootFile, ptr: '/security', value: globalSecurity }, source: 'global' };
      } else {
        security = { alternatives: [], at: null, source: 'none' };
      }

      const key = `${method} ${pathKey(p)}`;
      if (model.operations.has(key)) {
        problem(`Two paths resolve to the same operation ${key} (they differ only in path parameter names)`, opCur);
      }
      model.operations.set(key, {
        key,
        method,
        path: p,
        at: opCur,
        operationId: typeof op.operationId === 'string' ? op.operationId : undefined,
        deprecated: op.deprecated === true,
        params,
        requestBody,
        responses,
        security,
      });
    }
  }
  return model;
}

/**
 * @param {any[]} reqs
 * @returns {SecurityAlt[]}
 */
function secAlts(reqs) {
  return reqs
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({ schemes: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : []])) }));
}

/**
 * @param {Cursor} parent
 * @param {any} list
 * @param {(c: Cursor) => Cursor | null} d
 * @param {(m: string, at: Cursor) => void} problem
 * @param {string} [pathTemplate]
 */
function collectParams(parent, list, d, problem, pathTemplate) {
  /** @type {Map<string, Param>} */
  const out = new Map();
  if (!Array.isArray(list)) return out;
  list.forEach((raw, i) => {
    const c = d({ file: parent.file, ptr: join(parent.ptr, 'parameters', i), value: raw });
    if (!c || !c.value || typeof c.value !== 'object') return;
    const p = c.value;
    if (typeof p.name !== 'string' || typeof p.in !== 'string') {
      problem('Parameter needs string "name" and "in"', c);
      return;
    }
    if (p.in === 'header' && IGNORED_HEADER_PARAMS.has(p.name.toLowerCase())) return;
    /** @type {any} */
    let schema = null;
    /** @type {string[] | undefined} */
    let content;
    if (p.schema) schema = { file: c.file, ptr: join(c.ptr, 'schema'), value: p.schema };
    else if (p.content && typeof p.content === 'object') {
      content = Object.keys(p.content);
      const first = content[0];
      if (first && p.content[first]?.schema) schema = { file: c.file, ptr: join(c.ptr, 'content', first, 'schema'), value: p.content[first].schema };
    }
    // Path parameters are matched by their position in the template, so that
    // renaming {id} to {orderId} is not reported as remove + add.
    let key = paramKey(p.in, p.name);
    if (p.in === 'path' && pathTemplate) {
      const names = [...pathTemplate.matchAll(/\{([^}/]*)\}/g)].map((m) => m[1]);
      const idx = names.indexOf(p.name);
      if (idx >= 0) key = `path:#${idx}`;
    }
    out.set(key, {
      key,
      name: p.name,
      in: p.in,
      required: p.in === 'path' ? true : p.required === true,
      schema,
      style: p.style,
      explode: p.explode,
      deprecated: p.deprecated === true,
      at: c,
      content,
    });
  });
  return out;
}

/**
 * @param {Cursor} parent
 * @param {(c: Cursor) => Cursor | null} d
 */
function collectContent(parent, d) {
  /** @type {Map<string, Media>} */
  const out = new Map();
  const content = parent.value.content;
  if (!content || typeof content !== 'object') return out;
  for (const [mt, raw] of Object.entries(content)) {
    const c = d({ file: parent.file, ptr: join(parent.ptr, 'content', mt), value: raw });
    if (!c) continue;
    const v = c.value && typeof c.value === 'object' ? c.value : {};
    out.set(mediaKey(mt), {
      mediaType: mediaKey(mt),
      raw: mt,
      schema: v.schema !== undefined ? { file: c.file, ptr: join(c.ptr, 'schema'), value: v.schema } : null,
      at: c,
    });
  }
  return out;
}

/**
 * Find a media entry for a concrete media type, honouring wildcards like
 * application/* and *\/*. Exact matches win.
 * @param {Map<string, Media>} content
 * @param {string} mt
 */
export function matchMedia(content, mt) {
  const k = mediaKey(mt);
  if (content.has(k)) return content.get(k);
  const [type] = k.split('/');
  return content.get(`${type}/*`) ?? content.get('*/*');
}

/** True for JSON-ish media types (application/json, application/problem+json, ...). */
export function isJsonMedia(mt) {
  const k = mediaKey(mt);
  return k === 'application/json' || /\+json$/.test(k) || k === '*/*' || k === 'application/*';
}
