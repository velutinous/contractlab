// Schema-aware, direction-aware comparison of two OpenAPI contracts.
//
// Direction matters:
//  - request  (consumer writes, provider reads): the NEW schema must accept
//    everything the OLD schema accepted.
//  - response (provider writes, consumer reads): everything the NEW schema
//    allows must already have been allowed by the OLD schema.

import { createHash } from 'node:crypto';
import { buildModel, matchMedia } from '../openapi/model.js';
import { view, deepEqual, describeTypes } from '../openapi/schema.js';
import { rule, SEVERITY_RANK } from './rules.js';

/**
 * @typedef {import('../openapi/model.js').Cursor} Cursor
 * @typedef {import('../openapi/model.js').Operation} Operation
 * @typedef {import('../openapi/load.js').ContractSet} ContractSet
 * @typedef {import('./rules.js').Severity} Severity
 * @typedef {{ file: string, pointer: string, line?: number, col?: number, uri?: string }} Loc
 * @typedef {{
 *   id: string, rule: string, name: string, severity: Severity, title: string, message: string, kind: 'schema'|'consumer'|'runtime',
 *   operation?: string, method?: string, path?: string, direction?: 'request'|'response',
 *   target?: { area: 'parameter'|'body'|'response'|'header'|'operation'|'security'|'server', status?: string, mediaType?: string, param?: string, field: string[] },
 *   field?: string, old?: Loc | null, new?: Loc | null, before?: any, after?: any,
 *   assumptions: string[], migrations: string[], affectedConsumers: any[], evidence?: any, consumerAt?: { file: string, line?: number }, confirms?: string[], observed?: string[]
 * }} Finding
 */

/**
 * Format a field path for people: body.customer.email, items[].id
 * @param {string[]} segs
 */
export function fieldLabel(segs) {
  let out = '';
  for (const s of segs) {
    if (s === '[]') out += '[]';
    else if (s === '{}') out += '.*';
    else out += (out ? '.' : '') + s;
  }
  return out || '(root)';
}

/**
 * @param {ContractSet} oldSet
 * @param {ContractSet} newSet
 * @param {{ severityOverrides?: Record<string, Severity>, ignore?: string[] }} [opts]
 */
export function compareContracts(oldSet, newSet, opts = {}) {
  const oldModel = buildModel(oldSet);
  const newModel = buildModel(newSet);
  /** @type {Finding[]} */
  const findings = [];
  const overrides = opts.severityOverrides ?? {};
  const ignore = new Set(opts.ignore ?? []);
  const seen = new Set();

  /**
   * @param {string} ruleId
   * @param {Partial<Finding> & { message: string, oldAt?: Cursor | null, newAt?: Cursor | null, severity?: Severity, extraAssumptions?: string[] }} f
   */
  const emit = (ruleId, f) => {
    if (ignore.has(ruleId)) return;
    const r = rule(ruleId);
    const target = f.target;
    const field = target ? targetLabel(target) : undefined;
    const idSrc = [ruleId, f.operation ?? '', field ?? '', f.direction ?? '', f.message].join('|');
    const id = createHash('sha256').update(idSrc).digest('hex').slice(0, 12);
    if (seen.has(id)) return;
    seen.add(id);
    const { oldAt, newAt, extraAssumptions, ...rest } = f;
    findings.push({
      id,
      rule: ruleId,
      name: r.name,
      title: r.title,
      kind: 'schema',
      ...rest,
      severity: overrides[ruleId] ?? f.severity ?? r.severity,
      field,
      message: f.message,
      old: oldAt ? oldSet.location(oldAt.file, oldAt.ptr) : null,
      new: newAt ? newSet.location(newAt.file, newAt.ptr) : null,
      assumptions: [...(r.assumptions ?? []), ...(extraAssumptions ?? [])],
      migrations: [...r.migrations],
      affectedConsumers: [],
    });
  };

  const version = { old: oldModel.version, new: newModel.version };

  // Model problems (unresolved refs etc.) become review findings.
  for (const p of oldModel.problems) emit('CL084', { message: `Old contract: ${p.message}`, oldAt: p.at });
  for (const p of newModel.problems) emit('CL084', { message: `New contract: ${p.message}`, newAt: p.at });

  // ---- servers
  const oldBase = basePath(oldModel.servers[0]);
  const newBase = basePath(newModel.servers[0]);
  if (oldModel.servers.length && newModel.servers.length && oldBase !== newBase) {
    emit('CL086', {
      message: `Server base path changed from "${oldBase}" to "${newBase}"`,
      oldAt: { file: oldSet.entry, ptr: '/servers/0/url', value: null },
      newAt: { file: newSet.entry, ptr: '/servers/0/url', value: null },
      target: { area: 'server', field: [] },
      before: oldBase,
      after: newBase,
    });
  }

  // ---- security scheme definitions
  for (const [name, os] of oldModel.schemes) {
    const ns = newModel.schemes.get(name);
    if (!ns) continue; // operations referencing it are handled per operation
    const changes = [];
    if (os.type !== ns.type) changes.push(`type ${os.type} → ${ns.type}`);
    if ((os.scheme ?? '') !== (ns.scheme ?? '')) changes.push(`scheme ${os.scheme ?? '-'} → ${ns.scheme ?? '-'}`);
    if (os.type === 'apiKey' && (os.in !== ns.in || os.paramName !== ns.paramName)) changes.push(`API key ${os.in}:${os.paramName} → ${ns.in}:${ns.paramName}`);
    if (changes.length) {
      emit('CL073', {
        message: `Security scheme "${name}" changed: ${changes.join(', ')}`,
        oldAt: os.at,
        newAt: ns.at,
        target: { area: 'security', field: [name] },
      });
    }
  }

  // ---- operations
  const keys = new Set([...oldModel.operations.keys(), ...newModel.operations.keys()]);
  for (const key of [...keys].sort()) {
    const o = oldModel.operations.get(key);
    const n = newModel.operations.get(key);
    const base = { operation: key, method: (o ?? n)?.method, path: (n ?? o)?.path };
    if (o && !n) {
      emit('CL001', { ...base, message: `${key.replace('{}', '{…}')} was removed${o.deprecated ? ' (it was deprecated)' : ''}`, oldAt: o.at, target: { area: 'operation', field: [] } });
      continue;
    }
    if (!o && n) {
      emit('CL002', { ...base, message: `${n.method} ${n.path} was added`, newAt: n.at, target: { area: 'operation', field: [] } });
      continue;
    }
    if (!o || !n) continue;
    if (o.path !== n.path) {
      emit('CL004', { ...base, message: `Path template changed from ${o.path} to ${n.path} (same URLs)`, oldAt: o.at, newAt: n.at, target: { area: 'operation', field: [] } });
    }
    if (!o.deprecated && n.deprecated) {
      emit('CL003', { ...base, message: `${n.method} ${n.path} is now deprecated`, oldAt: o.at, newAt: n.at, target: { area: 'operation', field: [] } });
    }
    compareOperation(o, n, base);
  }

  /**
   * @param {Operation} o
   * @param {Operation} n
   * @param {{ operation: string, method?: string, path?: string }} base
   */
  function compareOperation(o, n, base) {
    // Parameters
    const pkeys = new Set([...o.params.keys(), ...n.params.keys()]);
    for (const k of pkeys) {
      const op = o.params.get(k);
      const np = n.params.get(k);
      const label = (np ?? op)?.in + ' parameter "' + (np ?? op)?.name + '"';
      const target = { area: /** @type {const} */ ('parameter'), param: k, field: [] };
      if (!op && np) {
        if (np.required) emit('CL010', { ...base, direction: 'request', message: `New required ${label}`, newAt: np.at, target });
        else emit('CL014', { ...base, direction: 'request', message: `New optional ${label}`, newAt: np.at, target });
        continue;
      }
      if (op && !np) {
        if (op.in !== 'path') emit('CL013', { ...base, direction: 'request', message: `${cap(label)} was removed`, oldAt: op.at, target });
        continue;
      }
      if (!op || !np) continue;
      if (!op.required && np.required) emit('CL011', { ...base, direction: 'request', message: `${cap(label)} became required`, oldAt: op.at, newAt: np.at, target });
      if (op.required && !np.required) emit('CL012', { ...base, direction: 'request', message: `${cap(label)} became optional`, oldAt: op.at, newAt: np.at, target });
      const ser = (/** @type {any} */ p) => JSON.stringify([p.style ?? null, p.explode ?? null, p.content ?? null]);
      if (ser(op) !== ser(np)) emit('CL015', { ...base, direction: 'request', message: `Serialization of ${label} changed`, oldAt: op.at, newAt: np.at, target, before: { style: op.style, explode: op.explode }, after: { style: np.style, explode: np.explode } });
      if (op.schema && np.schema) compareSchema(op.schema, np.schema, 'request', [], { ...base, target }, label);
    }

    // Request body
    const ob = o.requestBody;
    const nb = n.requestBody;
    const bodyTarget = (/** @type {string|undefined} */ mt) => ({ area: /** @type {const} */ ('body'), mediaType: mt, field: [] });
    if (nb && nb.required && (!ob || !ob.required)) {
      emit('CL020', { ...base, direction: 'request', message: ob ? 'Request body became required' : 'A required request body was added', oldAt: ob?.at, newAt: nb.at, target: bodyTarget(undefined) });
    }
    if (ob && !nb) emit('CL023', { ...base, direction: 'request', message: 'Request body was removed from the contract', oldAt: ob.at, target: bodyTarget(undefined) });
    if (ob && nb) {
      for (const [mt, om] of ob.content) {
        const nm = matchMedia(nb.content, mt);
        if (!nm) {
          emit('CL021', { ...base, direction: 'request', message: `Request media type ${mt} is no longer accepted`, oldAt: om.at, newAt: nb.at, target: bodyTarget(mt) });
          continue;
        }
        if (om.schema && nm.schema) compareSchema(om.schema, nm.schema, 'request', [], { ...base, target: bodyTarget(mt) }, 'request body');
      }
      for (const [mt, nm] of nb.content) {
        if (!matchMedia(ob.content, mt)) emit('CL022', { ...base, direction: 'request', message: `Request media type ${mt} is now accepted`, newAt: nm.at, target: bodyTarget(mt) });
      }
    }

    // Responses
    for (const [code, or] of o.responses) {
      const nr = n.responses.get(code);
      const success = isSuccess(code);
      const target = { area: /** @type {const} */ ('response'), status: code, field: [] };
      if (!nr) {
        const cover = coveringResponse(n.responses, code);
        const msg = `Response ${code} is no longer documented` + (cover ? ` (only covered by ${cover})` : '');
        if (success) emit('CL060', { ...base, direction: 'response', message: msg, oldAt: or.at, newAt: cover ? n.responses.get(cover)?.at : n.at, target, severity: cover ? 'warning' : undefined });
        else emit('CL061', { ...base, direction: 'response', message: msg, oldAt: or.at, target });
        continue;
      }
      compareResponse(or, nr, base, code);
    }
    for (const [code, nr] of n.responses) {
      if (o.responses.has(code)) continue;
      const target = { area: /** @type {const} */ ('response'), status: code, field: [] };
      if (isSuccess(code)) emit('CL062', { ...base, direction: 'response', message: `New success response ${code}`, newAt: nr.at, target });
      else emit('CL063', { ...base, direction: 'response', message: `New documented response ${code}`, newAt: nr.at, target });
    }

    compareSecurity(o, n, base);
  }

  /**
   * @param {import('../openapi/model.js').Response} or
   * @param {import('../openapi/model.js').Response} nr
   * @param {{ operation: string }} base
   * @param {string} code
   */
  function compareResponse(or, nr, base, code) {
    for (const [mt, om] of or.content) {
      const nm = nr.content.get(mt) ?? matchMedia(nr.content, mt);
      const target = { area: /** @type {const} */ ('response'), status: code, mediaType: mt, field: [] };
      if (!nm) {
        emit('CL064', { ...base, direction: 'response', message: `Response ${code} no longer returns ${mt}`, oldAt: om.at, newAt: nr.at, target });
        continue;
      }
      if (om.schema && nm.schema) compareSchema(om.schema, nm.schema, 'response', [], { ...base, target }, `response ${code}`);
      else if (om.schema && !nm.schema) {
        emit('CL047', { ...base, direction: 'response', message: `Response ${code} ${mt} no longer has a schema`, oldAt: om.at, newAt: nm.at, target });
      }
    }
    for (const [mt, nm] of nr.content) {
      if (!or.content.has(mt) && !matchMedia(or.content, mt)) {
        // A response that used to have no content at all and now has content is additive.
        emit('CL065', { ...base, direction: 'response', message: `Response ${code} may now return ${mt}`, newAt: nm.at, target: { area: 'response', status: code, mediaType: mt, field: [] } });
      }
    }
    for (const [hk, oh] of or.headers) {
      const nh = nr.headers.get(hk);
      const target = { area: /** @type {const} */ ('header'), status: code, param: oh.name, field: [] };
      if (!nh) {
        if (oh.required) emit('CL066', { ...base, direction: 'response', message: `Required response header ${oh.name} (${code}) was removed`, oldAt: oh.at, target });
        else emit('CL067', { ...base, direction: 'response', message: `Response header ${oh.name} (${code}) was removed`, oldAt: oh.at, target });
        continue;
      }
      if (oh.required && !nh.required) emit('CL066', { ...base, direction: 'response', message: `Response header ${oh.name} (${code}) is no longer guaranteed`, oldAt: oh.at, newAt: nh.at, target });
      if (oh.schema && nh.schema) compareSchema(oh.schema, nh.schema, 'response', [], { ...base, target }, `header ${oh.name}`);
    }
  }

  /**
   * @param {Operation} o
   * @param {Operation} n
   * @param {{ operation: string }} base
   */
  function compareSecurity(o, n, base) {
    const target = { area: /** @type {const} */ ('security'), field: [] };
    const anon = (/** @type {import('../openapi/model.js').SecurityAlt[]} */ alts) => alts.length === 0 || alts.some((a) => Object.keys(a.schemes).length === 0);
    const oAnon = anon(o.security.alternatives);
    const nAnon = anon(n.security.alternatives);
    const oldAt = o.security.at ?? o.at;
    const newAt = n.security.at ?? n.at;
    const describe = (/** @type {any[]} */ alts) => alts.map((a) => Object.entries(a.schemes).map(([k, v]) => (v.length ? `${k}[${v.join(',')}]` : k)).join(' + ') || 'anonymous').join(' OR ') || 'anonymous';
    if (oAnon && !nAnon) {
      emit('CL070', { ...base, direction: 'request', message: `Operation now requires authentication (${describe(n.security.alternatives)})`, oldAt, newAt, target, before: 'anonymous allowed', after: describe(n.security.alternatives) });
      return;
    }
    if (!oAnon) {
      for (const oa of o.security.alternatives) {
        const oSchemes = Object.keys(oa.schemes);
        if (oSchemes.length === 0) continue;
        if (nAnon) continue;
        const satisfied = n.security.alternatives.some((na) =>
          Object.entries(na.schemes).every(([s, scopes]) => oSchemes.includes(s) && scopes.every((sc) => oa.schemes[s].includes(sc))),
        );
        if (satisfied) continue;
        const sameSchemes = n.security.alternatives.find((na) => {
          const ks = Object.keys(na.schemes);
          return ks.length && ks.every((s) => oSchemes.includes(s));
        });
        if (sameSchemes) {
          const extra = Object.entries(sameSchemes.schemes).flatMap(([s, sc]) => sc.filter((x) => !(oa.schemes[s] ?? []).includes(x)).map((x) => `${s}:${x}`));
          emit('CL072', { ...base, direction: 'request', message: `Additional scopes required: ${extra.join(', ')}`, oldAt, newAt, target, before: describe([oa]), after: describe([sameSchemes]) });
        } else {
          emit('CL071', { ...base, direction: 'request', message: `Credentials "${describe([oa])}" are no longer accepted (now: ${describe(n.security.alternatives)})`, oldAt, newAt, target, before: describe(o.security.alternatives), after: describe(n.security.alternatives) });
        }
      }
      if (nAnon) {
        emit('CL074', { ...base, direction: 'request', message: 'Operation no longer requires authentication', oldAt, newAt, target });
      } else {
        const added = n.security.alternatives.filter((na) => !o.security.alternatives.some((oa) => deepEqual(oa.schemes, na.schemes)));
        if (added.length) emit('CL074', { ...base, direction: 'request', message: `Additional accepted credentials: ${describe(added)}`, oldAt, newAt, target });
      }
    }
  }

  /**
   * Recursive, direction-aware schema comparison.
   * @param {Cursor} oc
   * @param {Cursor} nc
   * @param {'request'|'response'} dir
   * @param {string[]} fp field path
   * @param {{ operation: string, method?: string, path?: string, target: any }} ctx
   * @param {string} where human label of the root ("response 200")
   * @param {Set<string>} [visited]
   */
  function compareSchema(oc, nc, dir, fp, ctx, where, visited = new Set()) {
    if (fp.length > 40) return;
    const ov = view(oldSet, oc, version.old);
    const nv = view(newSet, nc, version.new);
    const vkey = `${ov.at.file}#${ov.at.ptr}|${nv.at.file}#${nv.at.ptr}|${dir}`;
    if (visited.has(vkey)) return; // recursive schema already being compared
    visited = new Set(visited).add(vkey);

    const fl = fieldLabel(fp);
    const at = fp.length ? `${where} field ${fl}` : where;
    const common = { ...ctx, direction: dir, target: { ...ctx.target, field: [...fp] }, oldAt: ov.at, newAt: nv.at };
    /** Same finding context, but pointing at a specific keyword when present. */
    const kw = (/** @type {string[]} */ ...keys) => {
      const pick = (/** @type {Cursor} */ c) => {
        const v = c.value;
        const k = keys.find((x) => v && typeof v === 'object' && x in v);
        return k ? { ...c, ptr: `${c.ptr}/${k}` } : c;
      };
      return { ...common, oldAt: pick(ov.at), newAt: pick(nv.at) };
    };

    if (ov.error || nv.error) {
      emit('CL084', { ...common, message: `Cannot compare ${at}: ${nv.error ?? ov.error}` });
      return;
    }
    // readOnly properties are not sent by consumers; writeOnly are not returned.
    if (dir === 'request' && ov.readOnly && nv.readOnly) return;
    if (dir === 'response' && ov.writeOnly && nv.writeOnly) return;

    for (const note of nv.notes) if (!ov.notes.includes(note)) emit('CL085', { ...common, message: `${cap(at)}: ${note}` });
    const unsup = [...new Set([...ov.unsupported, ...nv.unsupported])];
    if (unsup.length && !deepEqual(stripDocs(ov.at.value), stripDocs(nv.at.value))) {
      emit('CL083', { ...common, message: `${cap(at)} uses ${unsup.join(', ')}, which ContractLab does not compare, and the schema changed` });
    }

    // ---- types and nullability
    const accepts = (/** @type {Set<string>|null} */ s, /** @type {string} */ t) => !s || s.has(t) || (t === 'integer' && s.has('number'));
    let typesCompatible = true;
    if (dir === 'response') {
      if (nv.types === null && ov.types !== null && ov.types.size > 0) {
        emit('CL040', { ...kw('type'), message: `${cap(at)} is no longer typed (was ${describeTypes(ov)})`, before: describeTypes(ov), after: describeTypes(nv) });
        typesCompatible = false;
      } else if (nv.types) {
        const extra = [...nv.types].filter((t) => !accepts(ov.types, t));
        if (extra.length) {
          emit('CL040', { ...kw('type'), message: `${cap(at)} changed type from ${describeTypes(ov)} to ${describeTypes(nv)}`, before: describeTypes(ov), after: describeTypes(nv) });
          typesCompatible = [...nv.types].some((t) => accepts(ov.types, t));
        } else if (ov.types && [...ov.types].some((t) => !accepts(nv.types, t))) {
          emit('CL049', { ...common, message: `${cap(at)} narrowed from ${describeTypes(ov)} to ${describeTypes(nv)}`, before: describeTypes(ov), after: describeTypes(nv) });
        }
      }
      if (!ov.nullable && nv.nullable && !(ov.types === null && !ov.enum)) {
        emit('CL041', { ...kw('type', 'nullable'), message: `${cap(at)} can now be null`, before: describeTypes(ov), after: describeTypes(nv) });
      } else if (ov.nullable && !nv.nullable) {
        emit('CL049', { ...common, message: `${cap(at)} is no longer nullable`, before: describeTypes(ov), after: describeTypes(nv) });
      }
    } else {
      if (ov.types === null && nv.types !== null) {
        emit('CL030', { ...kw('type'), message: `${cap(at)} now only accepts ${describeTypes(nv)} (accepted any type)`, before: describeTypes(ov), after: describeTypes(nv) });
      } else if (ov.types) {
        const lost = [...ov.types].filter((t) => !accepts(nv.types, t));
        if (lost.length) {
          emit('CL030', { ...kw('type'), message: `${cap(at)} no longer accepts ${lost.join(', ')} (${describeTypes(ov)} → ${describeTypes(nv)})`, before: describeTypes(ov), after: describeTypes(nv) });
          typesCompatible = [...ov.types].some((t) => accepts(nv.types, t));
        } else if (nv.types === null || [...nv.types].some((t) => !accepts(ov.types, t))) {
          emit('CL039', { ...common, message: `${cap(at)} accepts more types (${describeTypes(ov)} → ${describeTypes(nv)})` });
        }
      }
      if (ov.nullable && !nv.nullable && !(nv.types === null && !nv.enum)) emit('CL031', { ...kw('type', 'nullable'), message: `${cap(at)} no longer accepts null` });
      else if (!ov.nullable && nv.nullable) emit('CL039', { ...common, message: `${cap(at)} now accepts null` });
    }

    // ---- enums
    if (dir === 'response') {
      if (ov.enum && !nv.enum) emit('CL042', { ...kw('enum', 'const'), message: `${cap(at)} is no longer limited to ${fmtList(ov.enum)}`, before: ov.enum, after: null });
      else if (ov.enum && nv.enum) {
        const added = nv.enum.filter((x) => !ov.enum?.some((y) => deepEqual(x, y)));
        const removed = ov.enum.filter((x) => !nv.enum?.some((y) => deepEqual(x, y)));
        if (added.length) emit('CL042', { ...kw('enum', 'const'), message: `${cap(at)} may now be ${fmtList(added)}`, before: ov.enum, after: nv.enum });
        if (removed.length) emit('CL049', { ...common, message: `${cap(at)} will no longer be ${fmtList(removed)}`, before: ov.enum, after: nv.enum });
      } else if (!ov.enum && nv.enum) emit('CL049', { ...common, message: `${cap(at)} is now limited to ${fmtList(nv.enum)}`, after: nv.enum });
    } else {
      if (!ov.enum && nv.enum) emit('CL038', { ...kw('enum', 'const'), message: `${cap(at)} now only accepts ${fmtList(nv.enum)}`, after: nv.enum });
      else if (ov.enum && nv.enum) {
        const removed = ov.enum.filter((x) => !nv.enum?.some((y) => deepEqual(x, y)));
        const added = nv.enum.filter((x) => !ov.enum?.some((y) => deepEqual(x, y)));
        if (removed.length) emit('CL032', { ...kw('enum', 'const'), message: `${cap(at)} no longer accepts ${fmtList(removed)}`, before: ov.enum, after: nv.enum });
        if (added.length) emit('CL039', { ...common, message: `${cap(at)} now also accepts ${fmtList(added)}`, before: ov.enum, after: nv.enum });
      } else if (ov.enum && !nv.enum) emit('CL039', { ...common, message: `${cap(at)} is no longer limited to ${fmtList(ov.enum)}` });
    }

    // ---- constraints
    compareConstraints(ov.c, nv.c, dir, common, at);

    if (dir === 'request' && (ov.hasDefault || nv.hasDefault) && !deepEqual(ov.default, nv.default)) {
      emit('CL037', { ...kw('default'), message: `Default of ${at} changed from ${JSON.stringify(ov.default)} to ${JSON.stringify(nv.default)}`, before: ov.default, after: nv.default });
    }

    // ---- composition
    if (ov.oneOf || nv.oneOf || ov.anyOf || nv.anyOf || ov.not || nv.not) {
      const kinds = /** @type {const} */ (['oneOf', 'anyOf']);
      let handled = false;
      for (const k of kinds) {
        const ol = ov[k];
        const nl = nv[k];
        if (ol && nl && ol.length === nl.length) {
          handled = true;
          ol.forEach((oi, i) => compareSchema(oi, nl[i], dir, fp, ctx, `${where} (${k}[${i}])`, visited));
        }
      }
      const sameShape = kinds.every((k) => (ov[k]?.length ?? -1) === (nv[k]?.length ?? -1)) && !!ov.not === !!nv.not;
      if (!sameShape || (ov.not && nv.not && !deepEqual(stripDocs(ov.not.value), stripDocs(nv.not.value)))) {
        const desc = (/** @type {any} */ v) => kinds.filter((k) => v[k]).map((k) => `${k}(${v[k].length})`).concat(v.not ? ['not'] : []).join(', ') || 'plain schema';
        emit('CL080', { ...kw('oneOf', 'anyOf', 'not'), message: `${cap(at)} composition changed: ${desc(ov)} → ${desc(nv)}` });
      }
      void handled;
    }
    if (!deepEqual(ov.discriminator ?? null, nv.discriminator ?? null)) {
      emit('CL082', { ...kw('discriminator'), message: `Discriminator of ${at} changed`, before: ov.discriminator ?? null, after: nv.discriminator ?? null });
    }

    if (!typesCompatible) return; // nested comparison would only add noise

    // ---- objects
    const isObj = (/** @type {any} */ v) => v.properties.size > 0 || v.types?.has('object') || v.required.size > 0;
    if (isObj(ov) || isObj(nv)) {
      const names = [...new Set([...ov.properties.keys(), ...nv.properties.keys(), ...ov.required, ...nv.required])].sort();
      for (const name of names) {
        const op = ov.properties.get(name);
        const np = nv.properties.get(name);
        const oReq = ov.required.has(name);
        const nReq = nv.required.has(name);
        const childFp = [...fp, name];
        const cl = `${where} field ${fieldLabel(childFp)}`;
        const cCommon = { ...ctx, direction: dir, target: { ...ctx.target, field: childFp }, oldAt: op ?? ov.at, newAt: np ?? nv.at };
        const flag = (/** @type {any} */ cur, /** @type {string} */ f) => {
          if (!cur) return false;
          const v = view(cur === op ? oldSet : newSet, cur, cur === op ? version.old : version.new);
          return v[f] === true;
        };
        if (dir === 'request') {
          if (flag(op, 'readOnly') && (np ? flag(np, 'readOnly') : true)) continue;
          if (!op && !np) {
            if (!oReq && nReq) emit('CL033', { ...cCommon, message: `${cap(cl)} is now required` });
            continue;
          }
          if (!op && np) {
            if (flag(np, 'readOnly')) continue;
            if (nReq) emit('CL033', { ...cCommon, message: `New required ${cl}` });
            else emit('CL039', { ...cCommon, message: `New optional ${cl}` });
            continue;
          }
          if (op && !np) {
            if (nv.additionalProperties === false) emit('CL035', { ...cCommon, message: `${cap(cl)} was removed and additional properties are rejected` });
            else emit('CL034', { ...cCommon, message: `${cap(cl)} was removed` });
            continue;
          }
          if (!oReq && nReq) emit('CL033', { ...cCommon, message: `${cap(cl)} is now required` });
          else if (oReq && !nReq) emit('CL039', { ...cCommon, message: `${cap(cl)} is now optional` });
        } else {
          if (flag(op, 'writeOnly') && (np ? flag(np, 'writeOnly') : true)) continue;
          if (!op && !np) {
            if (oReq && !nReq) emit('CL044', { ...cCommon, message: `${cap(cl)} is no longer required` });
            continue;
          }
          if (!op && np) {
            if (flag(np, 'writeOnly')) continue;
            emit('CL046', {
              ...cCommon,
              message: `New ${nReq ? 'required' : 'optional'} ${cl}`,
              severity: ov.additionalProperties === false ? 'warning' : undefined,
              extraAssumptions: ov.additionalProperties === false ? ['The old schema declared additionalProperties: false.'] : [],
            });
            continue;
          }
          if (op && !np) {
            if (oReq) emit('CL043', { ...cCommon, message: `${cap(cl)} was removed` });
            else emit('CL045', { ...cCommon, message: `Optional ${cl} was removed` });
            continue;
          }
          if (oReq && !nReq) emit('CL044', { ...cCommon, message: `${cap(cl)} is no longer required` });
        }
        if (op && np) compareSchema(op, np, dir, childFp, ctx, where, visited);
      }
      // additionalProperties
      const oa = ov.additionalProperties;
      const na = nv.additionalProperties;
      if (dir === 'request' && oa !== false && na === false) {
        emit('CL035', { ...kw('additionalProperties'), message: `${cap(at)} now rejects undeclared properties (additionalProperties: false)` });
      } else if (dir === 'response' && oa === false && na !== false) {
        emit('CL050', { ...kw('additionalProperties'), message: `${cap(at)} may now contain undeclared properties` });
      }
      if (typeof oa === 'object' && typeof na === 'object') compareSchema(oa, na, dir, [...fp, '{}'], ctx, where, visited);
    }

    // ---- arrays
    if (ov.items && nv.items) compareSchema(ov.items, nv.items, dir, [...fp, '[]'], ctx, where, visited);
    else if (ov.items && !nv.items && (nv.types?.has('array') || !nv.types)) {
      if (dir === 'response') emit('CL047', { ...common, message: `Items of ${at} are no longer constrained` });
      else emit('CL039', { ...common, message: `Items of ${at} are no longer constrained` });
    } else if (!ov.items && nv.items && dir === 'request' && ov.types?.has('array')) {
      emit('CL036', { ...common, message: `Items of ${at} are now constrained by a schema` });
    }
  }

  /**
   * @param {Record<string, any>} oc
   * @param {Record<string, any>} nc
   * @param {'request'|'response'} dir
   * @param {any} common
   * @param {string} at
   */
  function compareConstraints(oc, nc, dir, common, at) {
    const tighter = [];
    const looser = [];
    // lower bounds: bigger = tighter
    const lower = (/** @type {Record<string, any>} */ c) => {
      const a = typeof c.minimum === 'number' ? { v: c.minimum, x: false } : null;
      const b = typeof c.exclusiveMinimum === 'number' ? { v: c.exclusiveMinimum, x: true } : null;
      if (a && b) return a.v > b.v ? a : b;
      return a ?? b;
    };
    const upper = (/** @type {Record<string, any>} */ c) => {
      const a = typeof c.maximum === 'number' ? { v: c.maximum, x: false } : null;
      const b = typeof c.exclusiveMaximum === 'number' ? { v: c.exclusiveMaximum, x: true } : null;
      if (a && b) return a.v < b.v ? a : b;
      return a ?? b;
    };
    const fmtB = (/** @type {any} */ b, /** @type {string} */ side) => (b ? `${side}${b.x ? '' : '='} ${b.v}` : 'none');
    const lo = lower(oc), ln = lower(nc), uo = upper(oc), un = upper(nc);
    if (!lo && ln) tighter.push(`minimum ${fmtB(ln, '>')} added`);
    else if (lo && !ln) looser.push(`minimum ${fmtB(lo, '>')} removed`);
    else if (lo && ln && (ln.v > lo.v || (ln.v === lo.v && ln.x && !lo.x))) tighter.push(`minimum ${fmtB(lo, '>')} → ${fmtB(ln, '>')}`);
    else if (lo && ln && (ln.v < lo.v || (ln.v === lo.v && !ln.x && lo.x))) looser.push(`minimum ${fmtB(lo, '>')} → ${fmtB(ln, '>')}`);
    if (!uo && un) tighter.push(`maximum ${fmtB(un, '<')} added`);
    else if (uo && !un) looser.push(`maximum ${fmtB(uo, '<')} removed`);
    else if (uo && un && (un.v < uo.v || (un.v === uo.v && un.x && !uo.x))) tighter.push(`maximum ${fmtB(uo, '<')} → ${fmtB(un, '<')}`);
    else if (uo && un && (un.v > uo.v || (un.v === uo.v && !un.x && uo.x))) looser.push(`maximum ${fmtB(uo, '<')} → ${fmtB(un, '<')}`);

    for (const k of ['minLength', 'minItems', 'minProperties']) {
      const o = oc[k] ?? 0, n = nc[k] ?? 0;
      if (n > o) tighter.push(`${k} ${o} → ${n}`);
      else if (n < o) looser.push(`${k} ${o} → ${n}`);
    }
    for (const k of ['maxLength', 'maxItems', 'maxProperties']) {
      const o = oc[k] ?? Infinity, n = nc[k] ?? Infinity;
      if (n < o) tighter.push(`${k} ${o} → ${n}`);
      else if (n > o) looser.push(`${k} ${o} → ${n === Infinity ? 'none' : n}`);
    }
    if (oc.multipleOf !== nc.multipleOf) {
      const o = oc.multipleOf, n = nc.multipleOf;
      if (n !== undefined && (o === undefined || !isMultiple(n, o))) tighter.push(`multipleOf ${o ?? 'none'} → ${n}`);
      else looser.push(`multipleOf ${o} → ${n ?? 'none'}`);
    }
    if (!oc.uniqueItems && nc.uniqueItems) tighter.push('uniqueItems added');
    else if (oc.uniqueItems && !nc.uniqueItems) looser.push('uniqueItems removed');

    if (oc.pattern !== nc.pattern) {
      if (oc.pattern === undefined) tighter.push(`pattern ${nc.pattern} added`);
      else if (nc.pattern === undefined) looser.push(`pattern ${oc.pattern} removed`);
      else emit('CL081', { ...common, message: `Pattern of ${at} changed from /${oc.pattern}/ to /${nc.pattern}/`, before: oc.pattern, after: nc.pattern });
    }
    if (oc.format !== nc.format) {
      emit('CL048', { ...common, message: `Format of ${at} changed from ${oc.format ?? 'none'} to ${nc.format ?? 'none'}`, before: oc.format ?? null, after: nc.format ?? null });
    }

    if (dir === 'request') {
      if (tighter.length) emit('CL036', { ...common, message: `${cap(at)}: ${tighter.join('; ')}`, before: oc, after: nc });
      if (looser.length) emit('CL039', { ...common, message: `${cap(at)}: ${looser.join('; ')}` });
    } else {
      if (looser.length) emit('CL047', { ...common, message: `${cap(at)}: ${looser.join('; ')}`, before: oc, after: nc });
      if (tighter.length) emit('CL049', { ...common, message: `${cap(at)}: ${tighter.join('; ')}` });
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.operation ?? '').localeCompare(b.operation ?? '') || a.rule.localeCompare(b.rule));
  return { findings, oldModel, newModel };
}

/** @param {any} t */
export function targetLabel(t) {
  const f = t.field?.length ? fieldLabel(t.field) : '';
  switch (t.area) {
    case 'parameter':
      return `${t.param}${f && f !== '(root)' ? '.' + f : ''}`;
    case 'body':
      return `request body${t.mediaType ? ` (${t.mediaType})` : ''}${f ? ' ' + f : ''}`;
    case 'response':
      return `response ${t.status}${t.mediaType ? ` (${t.mediaType})` : ''}${f ? ' ' + f : ''}`;
    case 'header':
      return `response ${t.status} header ${t.param}`;
    case 'security':
      return `security${f ? ' ' + f : ''}`;
    case 'server':
      return 'servers';
    default:
      return 'operation';
  }
}

/** @param {string} code */
function isSuccess(code) {
  return /^2/.test(code);
}

/**
 * @param {Map<string, any>} responses
 * @param {string} code
 */
function coveringResponse(responses, code) {
  const range = `${code[0]}XX`;
  if (responses.has(range)) return range;
  if (responses.has('DEFAULT')) return 'default';
  return undefined;
}

/** @param {string | undefined} url */
function basePath(url) {
  if (!url) return '/';
  try {
    const u = new URL(url, 'http://placeholder.invalid');
    return u.pathname.replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
}

/** @param {string} s */
function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** @param {any[]} xs */
function fmtList(xs) {
  return xs.map((x) => JSON.stringify(x)).join(', ');
}

/** @param {number} a @param {number} b */
function isMultiple(a, b) {
  const r = a / b;
  return Math.abs(r - Math.round(r)) < 1e-9;
}

/** Remove annotation-only keywords before deciding "did the schema change". */
function stripDocs(/** @type {any} */ v) {
  if (Array.isArray(v)) return v.map(stripDocs);
  if (!v || typeof v !== 'object') return v;
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'description' || k === 'title' || k === 'example' || k === 'examples' || k.startsWith('x-')) continue;
    out[k] = stripDocs(x);
  }
  return out;
}

