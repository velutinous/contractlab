// Runs consumer and generated cases against two explicitly configured test
// services (baseline = current version, candidate = proposed version) and
// turns observations into runtime findings with evidence.

import { createHash } from 'node:crypto';
import { buildRequest, send, SecretBag, redactHeaders } from './http.js';
import { evaluateAssertions } from '../consumers/assert.js';
import { matchOperation } from '../consumers/consumer.js';
import { SAFE_METHODS, matchMedia, isJsonMedia } from '../openapi/model.js';
import { validateValue, jsonType } from '../openapi/validator.js';
import { rule } from '../diff/rules.js';
import { applyVariations } from './generate.js';

export class SafetyError extends Error {}

export const DEFAULT_LIMITS = {
  timeoutMs: 10_000,
  totalTimeoutMs: 120_000,
  maxRequests: 400,
  concurrency: 4,
  maxBodyBytes: 1024 * 1024,
  maxShrinkRequests: 24,
  delayMs: 0,
};

const ENVIRONMENTS = new Set(['local', 'test', 'staging', 'production']);

/**
 * @typedef {{ name: string, url: string, environment: string, headers?: Record<string,string>, allowUnsafeMethods?: boolean }} Target
 * @typedef {import('./generate.js').TestCase} TestCase
 * @typedef {import('../diff/compare.js').Finding} Finding
 */

/**
 * Validate target configuration and apply the production guard.
 * @param {{ baseline?: any, candidate?: any }} targets
 * @param {{ allowProduction?: boolean }} opts
 * @returns {{ baseline: Target, candidate: Target, production: boolean }}
 */
export function checkTargets(targets, opts = {}) {
  /** @type {any} */
  const out = {};
  for (const name of /** @type {const} */ (['baseline', 'candidate'])) {
    const t = targets?.[name];
    if (!t || typeof t !== 'object') throw new SafetyError(`targets.${name} is required (an explicitly configured test service)`);
    if (typeof t.url !== 'string') throw new SafetyError(`targets.${name}.url is required`);
    let u;
    try {
      u = new URL(t.url);
    } catch {
      throw new SafetyError(`targets.${name}.url is not a valid URL: ${t.url}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SafetyError(`targets.${name}.url must be http or https`);
    if (u.username || u.password) throw new SafetyError(`targets.${name}.url must not contain credentials; use headers with \${env:NAME}`);
    if (!ENVIRONMENTS.has(t.environment)) throw new SafetyError(`targets.${name}.environment must be one of local, test, staging, production (got ${JSON.stringify(t.environment)})`);
    out[name] = { name, url: t.url, environment: t.environment, headers: t.headers ?? {}, allowUnsafeMethods: t.allowUnsafeMethods === true };
  }
  if (out.baseline.url === out.candidate.url) throw new SafetyError('baseline and candidate must be different services');
  const production = out.baseline.environment === 'production' || out.candidate.environment === 'production';
  if (production && !opts.allowProduction) {
    throw new SafetyError('A target is marked environment: production. ContractLab does not send requests to production unless --allow-production is given, and even then only safe-method consumer requests (no generated cases).');
  }
  if (production) {
    out.baseline.allowUnsafeMethods = false;
    out.candidate.allowUnsafeMethods = false;
  }
  return { ...out, production };
}

/**
 * Structural shape of a JSON value: path -> type. Arrays are summarised.
 * @param {any} v
 */
export function shapeOf(v) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const walk = (/** @type {any} */ x, /** @type {string} */ p, /** @type {number} */ d) => {
    let t = jsonType(x);
    if (t === 'integer') t = 'number';
    const prev = out.get(p);
    if (prev && prev !== t) out.set(p, prev.includes(t) ? prev : `${prev}|${t}`);
    else if (!prev) out.set(p, t);
    if (d > 8) return;
    if (Array.isArray(x)) x.slice(0, 20).forEach((y) => walk(y, `${p}[]`, d + 1));
    else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, `${p}.${k}`, d + 1);
  };
  walk(v, '$', 0);
  return out;
}

/**
 * Compare two shapes. Only reports changes that can break readers.
 * @param {Map<string,string>} a baseline
 * @param {Map<string,string>} b candidate
 */
export function diffShapes(a, b) {
  /** @type {{ path: string, change: 'missing'|'type'|'null', before: string, after?: string }[]} */
  const out = [];
  for (const [p, t] of a) {
    const parent = p.replace(/(\.[^.[\]]+|\[\])$/, '');
    if (!b.has(p)) {
      if (p !== '$' && b.has(parent) && /object/.test(b.get(parent) ?? '')) out.push({ path: p, change: 'missing', before: t });
      continue;
    }
    const u = /** @type {string} */ (b.get(p));
    if (u === t) continue;
    const before = new Set(t.split('|'));
    const after = new Set(u.split('|'));
    const added = [...after].filter((x) => !before.has(x));
    if (!added.length) continue;
    if (added.length === 1 && added[0] === 'null') out.push({ path: p, change: 'null', before: t, after: u });
    else out.push({ path: p, change: 'type', before: t, after: u });
  }
  // Report the highest changed path only (a missing object hides its children).
  return out.filter((x) => !out.some((y) => y !== x && y.change === 'missing' && (x.path.startsWith(y.path + '.') || x.path.startsWith(y.path + '['))));
}

/**
 * @param {{
 *   cases: TestCase[], targets: { baseline: Target, candidate: Target, production: boolean },
 *   contracts: { baseline: { set: any, model: any }, candidate: { set: any, model: any } },
 *   limits?: Partial<typeof DEFAULT_LIMITS>, env?: NodeJS.ProcessEnv, signal?: AbortSignal,
 *   onProgress?: (e: { done: number, total: number, caseId: string }) => void,
 *   generatedUnsafe?: boolean,
 * }} o
 */
export async function executeRun(o) {
  const limits = { ...DEFAULT_LIMITS, ...(o.limits ?? {}) };
  const env = o.env ?? process.env;
  const bag = new SecretBag();
  const started = Date.now();
  const deadline = AbortSignal.timeout(limits.totalTimeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
  let requests = 0;
  /** @type {any[]} */
  const results = [];
  /** @type {{ caseId: string, consumer: string, interaction: string, reason: string }[]} */
  const skipped = [];

  // Safety filtering before anything is sent.
  const runnable = [];
  for (const c of o.cases) {
    const unsafe = !SAFE_METHODS.has(c.request.method);
    if (o.targets.production && c.generated) {
      skipped.push({ caseId: c.id, consumer: c.consumer, interaction: c.interaction, reason: 'generated cases are never sent to production' });
      continue;
    }
    if (unsafe && !(o.targets.baseline.allowUnsafeMethods && o.targets.candidate.allowUnsafeMethods)) {
      skipped.push({ caseId: c.id, consumer: c.consumer, interaction: c.interaction, reason: `${c.request.method} is not a safe method; set allowUnsafeMethods: true on both (non-production) targets to send it` });
      continue;
    }
    if (unsafe && c.generated && !o.generatedUnsafe) {
      skipped.push({ caseId: c.id, consumer: c.consumer, interaction: c.interaction, reason: `generated ${c.request.method} cases need generate.unsafe: true` });
      continue;
    }
    runnable.push(c);
  }

  /** @param {any} req @param {Target} t */
  const exchange = async (req, t) => {
    if (requests >= limits.maxRequests) return { request: null, response: { ok: false, durationMs: 0, error: { code: 'request-budget', message: `Request budget of ${limits.maxRequests} reached` } } };
    let wr;
    try {
      wr = buildRequest(t.url, req, t.headers ?? {}, bag, env);
    } catch (e) {
      return { request: null, response: { ok: false, durationMs: 0, error: { code: 'config', message: String(/** @type {Error} */ (e).message) } } };
    }
    requests++;
    if (limits.delayMs) await new Promise((r) => setTimeout(r, limits.delayMs));
    const response = await send(wr, { signal, timeoutMs: limits.timeoutMs, maxBodyBytes: limits.maxBodyBytes });
    return { request: wr, response };
  };

  /** @param {TestCase} c @param {any} req */
  const runPair = async (c, req) => {
    const [b, n] = await Promise.all([exchange(req, o.targets.baseline), exchange(req, o.targets.candidate)]);
    return { baseline: b, candidate: n, evaluation: evaluate(c, b.response, n.response, o.contracts) };
  };

  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < runnable.length && !signal.aborted) {
      const c = runnable[next++];
      const pair = await runPair(c, c.request);
      /** @type {any} */
      const result = { case: c, ...pair, minimized: null };
      // Minimise failing generated cases with more than one variation.
      if (pair.evaluation.regression && c.variations.length > 1) {
        result.minimized = await minimize(c, (req) => runPair(c, req), limits.maxShrinkRequests, signal);
      }
      results.push(result);
      done++;
      o.onProgress?.({ done, total: runnable.length, caseId: c.id });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limits.concurrency, 16)) }, worker));

  const status = o.signal?.aborted ? 'cancelled' : deadline.aborted ? 'timed-out' : 'completed';
  for (const c of runnable.slice(next)) skipped.push({ caseId: c.id, consumer: c.consumer, interaction: c.interaction, reason: `not run (${status})` });
  results.sort((a, b) => runnable.indexOf(a.case) - runnable.indexOf(b.case));

  const findings = toFindings(results, bag);
  return {
    status,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    requests,
    limits,
    targets: { baseline: publicTarget(o.targets.baseline), candidate: publicTarget(o.targets.candidate) },
    cases: results.map((r) => caseEvidence(r, bag)),
    skipped,
    findings,
  };
}

/** @param {Target} t */
function publicTarget(t) {
  return { url: t.url, environment: t.environment, allowUnsafeMethods: !!t.allowUnsafeMethods, headers: Object.keys(t.headers ?? {}) };
}

/**
 * Greedy delta debugging over a case's variations.
 * @param {TestCase} c
 * @param {(req: any) => Promise<any>} run
 * @param {number} budget
 * @param {AbortSignal} signal
 */
async function minimize(c, run, budget, signal) {
  let current = [...c.variations];
  let attempts = 0;
  let improved = true;
  while (improved && current.length > 1 && attempts < budget && !signal.aborted) {
    improved = false;
    for (let i = 0; i < current.length && attempts < budget; i++) {
      const candidate = current.filter((_, j) => j !== i);
      attempts++;
      const r = await run(applyVariations(c.interactionRef.request, candidate));
      if (r.evaluation.regression) {
        current = candidate;
        improved = true;
        break;
      }
    }
  }
  return { variations: current, attempts, request: applyVariations(c.interactionRef.request, current) };
}

/**
 * @param {TestCase} c
 * @param {import('./http.js').WireResponse} b
 * @param {import('./http.js').WireResponse} n
 * @param {any} contracts
 */
function evaluate(c, b, n, contracts) {
  const it = c.interactionRef;
  /** @type {any} */
  const ev = { errors: [], baselineChecks: [], candidateChecks: [], status: null, shape: [], conformance: { baseline: [], candidate: [] }, regression: false };
  if (!b.ok || !n.ok) {
    if (!b.ok) ev.errors.push({ target: 'baseline', ...b.error });
    if (!n.ok) ev.errors.push({ target: 'candidate', ...n.error });
    return ev;
  }
  const checks = (/** @type {import('./http.js').WireResponse} */ r) => {
    const out = [];
    if (!c.generated && it.expect.status !== undefined) out.push({ check: 'status', path: 'status', ok: r.status === it.expect.status, message: `status ${r.status}${r.status === it.expect.status ? '' : `, expected ${it.expect.status}`}` });
    if (!c.generated && it.expect.contentType) {
      const ct = (r.headers?.['content-type'] ?? '').split(';')[0].trim();
      out.push({ check: 'contentType', path: 'content-type', ok: ct === it.expect.contentType, message: `content-type ${ct || '(none)'}` });
    }
    if (!c.generated) {
      for (const [h, exp] of Object.entries(it.expect.headers)) {
        const v = r.headers?.[h];
        let ok = true;
        if (exp.exists !== false && v === undefined) ok = false;
        if (exp.exists === false && v !== undefined) ok = false;
        if (exp.equals !== undefined && v !== exp.equals) ok = false;
        if (exp.matches !== undefined) {
          try {
            ok = ok && typeof v === 'string' && new RegExp(exp.matches, 'u').test(v);
          } catch {
            ok = false;
          }
        }
        out.push({ check: 'header', path: `header ${h}`, ok, message: `header ${h} = ${v === undefined ? '(absent)' : JSON.stringify(v)}` });
      }
    }
    // Generated variants only inherit structural assertions, and only when the
    // response is a success (a variant may legitimately produce an error).
    const applyBody = !c.generated || (r.status ?? 0) < 300;
    if (applyBody) out.push(...evaluateAssertions(it.expect.body, r.isJson ? r.json : undefined, { structuralOnly: c.generated }));
    return out;
  };
  ev.baselineChecks = checks(b);
  ev.candidateChecks = checks(n);
  ev.status = { baseline: b.status, candidate: n.status };
  if (b.isJson && n.isJson && b.status === n.status) ev.shape = diffShapes(shapeOf(b.json), shapeOf(n.json));
  ev.conformance.baseline = conformance(contracts.baseline, c.request, b);
  ev.conformance.candidate = conformance(contracts.candidate, c.request, n);
  const failedC = ev.candidateChecks.filter((/** @type {any} */ x) => !x.ok);
  const regressions = failedC.filter((/** @type {any} */ x) => ev.baselineChecks.some((/** @type {any} */ y) => y.check === x.check && y.path === x.path && y.ok));
  ev.regressions = regressions;
  ev.preexisting = failedC.filter((/** @type {any} */ x) => !regressions.includes(x));
  ev.statusChanged = b.status !== n.status;
  ev.regression = regressions.length > 0 || (c.generated && ev.statusChanged);
  return ev;
}

/**
 * Check an observed response against that service's own contract.
 * @param {{ set: any, model: any }} contract
 * @param {any} req
 * @param {import('./http.js').WireResponse} r
 */
function conformance(contract, req, r) {
  const m = matchOperation(contract.model, req.method, req.path);
  if (!m) return [{ message: `${req.method} ${req.path} is not in this contract` }];
  const code = String(r.status);
  const resp = m.op.responses.get(code) ?? m.op.responses.get(`${code[0]}XX`) ?? m.op.responses.get('DEFAULT');
  if (!resp) return [{ message: `status ${code} is not documented for ${m.op.key}` }];
  const ct = (r.headers?.['content-type'] ?? '').split(';')[0].trim();
  if (!r.bodyText) return [];
  if (resp.content.size === 0) return [];
  const media = matchMedia(resp.content, ct || 'application/json');
  if (!media) return [{ message: `content-type ${ct || '(none)'} is not documented for ${code}` }];
  if (!media.schema || !isJsonMedia(media.mediaType) || !r.isJson) return [];
  return validateValue(contract.set, contract.model.version, media.schema, r.json, { direction: 'response', maxErrors: 10 }).map((e) => ({
    message: `${e.path}: ${e.message}`,
    path: e.path,
    schema: e.schema,
  }));
}

/** @param {any} r @param {SecretBag} bag */
function caseEvidence(r, bag) {
  const c = r.case;
  const side = (/** @type {any} */ x) => ({
    request: x.request ? { method: x.request.method, url: bag.scrub(x.request.url), headers: redactHeaders(x.request.headers, bag), body: x.request.body ? truncate(bag.scrub(x.request.body), 4000) : undefined } : null,
    response: x.response.ok || x.response.status
      ? { status: x.response.status, headers: pickHeaders(x.response.headers ?? {}, bag), body: x.response.bodyText !== undefined ? truncate(bag.scrub(x.response.bodyText), 8000) : undefined, durationMs: x.response.durationMs }
      : null,
    error: x.response.error ?? null,
  });
  return {
    id: c.id,
    consumer: c.consumer,
    interaction: c.interaction,
    operation: c.operation,
    generated: c.generated,
    variations: c.variations.map((/** @type {any} */ v) => ({ input: v.input, label: v.label, value: v.omit ? '(omitted)' : v.value })),
    baseline: side(r.baseline),
    candidate: side(r.candidate),
    evaluation: {
      errors: r.evaluation.errors,
      status: r.evaluation.status,
      baselineChecks: r.evaluation.baselineChecks,
      candidateChecks: r.evaluation.candidateChecks,
      shape: r.evaluation.shape,
      conformance: r.evaluation.conformance,
      regression: r.evaluation.regression,
    },
    minimized: r.minimized ? { variations: r.minimized.variations.map((/** @type {any} */ v) => ({ input: v.input, label: v.label, value: v.omit ? '(omitted)' : v.value })), attempts: r.minimized.attempts } : null,
  };
}

/** @param {Record<string,string>} h @param {SecretBag} bag */
function pickHeaders(h, bag) {
  /** @type {Record<string,string>} */
  const out = {};
  for (const k of ['content-type', 'location', 'www-authenticate', 'content-length']) if (h[k] !== undefined) out[k] = bag.scrub(h[k]);
  return out;
}

/** @param {string} s @param {number} n */
function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + `… [${s.length - n} more characters]` : s;
}

/**
 * @param {any[]} results
 * @param {SecretBag} bag
 * @returns {Finding[]}
 */
function toFindings(results, bag) {
  /** @type {Finding[]} */
  const out = [];
  /** @type {Map<string, any>} */
  const groups = new Map();
  // The same failure seen in several generated variants is one finding with
  // several cases, not N findings.
  const push = (/** @type {string} */ ruleId, /** @type {any} */ f) => {
    const r = rule(ruleId);
    const detail = bag.scrub(f.detail ?? f.message);
    const key = [ruleId, f.side ?? '', f.affectedConsumers[0]?.consumer, f.affectedConsumers[0]?.interaction, detail.replace(/\[\d+\]/g, '[*]')].join('|');
    const g = groups.get(key);
    if (g) {
      g.cases.push(f.caseId);
      if (f.variant) g.variants.push(f.variant);
      return;
    }
    const id = createHash('sha256').update(key).digest('hex').slice(0, 12);
    const { detail: _d, variant, ...rest } = f;
    const finding = { id, rule: ruleId, name: r.name, title: r.title, severity: f.severity ?? r.severity, kind: 'runtime', assumptions: [...(r.assumptions ?? [])], migrations: [...r.migrations], old: null, new: null, ...rest, message: bag.scrub(f.message), cases: [f.caseId], variants: variant ? [variant] : [] };
    groups.set(key, finding);
    out.push(finding);
  };
  for (const r of results) {
    const c = r.case;
    const ev = r.evaluation;
    const who = [{ consumer: c.consumer, interaction: c.interaction, reason: c.generated ? 'generated variant' : 'recorded interaction' }];
    /** @type {any} */
    const base = { operation: c.operation, method: c.request.method, path: c.request.path, caseId: c.id, affectedConsumers: who, direction: 'response' };
    const variant = c.generated ? c.variations.map((/** @type {any} */ v) => `${v.input}=${v.omit ? '(omitted)' : JSON.stringify(v.value)}`).join(', ') : null;
    const label = `${c.consumer} / ${c.interaction}`;
    base.variant = variant;
    for (const e of ev.errors) push('CL203', { ...base, direction: undefined, detail: `${e.target}: ${e.message}`, message: `${label}: ${e.target}: ${e.message}`, evidence: { caseId: c.id } });
    if (ev.errors.length) continue;
    if (ev.regressions.length) {
      push('CL200', {
        ...base,
        detail: ev.regressions.map((/** @type {any} */ x) => `${x.check} ${x.message}`).join('; '),
        message: `${label}: passes against baseline, fails against candidate: ${ev.regressions.map((/** @type {any} */ x) => x.message).join('; ')}`,
        failedChecks: ev.regressions,
        evidence: { caseId: c.id },
        target: { area: 'response', status: String(ev.status?.candidate ?? ''), field: [] },
        fieldPaths: ev.regressions.map((/** @type {any} */ x) => x.path),
      });
    } else if (c.generated && ev.statusChanged) {
      push('CL205', { ...base, detail: `${ev.status.baseline}->${ev.status.candidate}`, message: `${label}: status ${ev.status.baseline} on baseline, ${ev.status.candidate} on candidate`, evidence: { caseId: c.id } });
    }
    if (ev.preexisting.length) push('CL204', { ...base, detail: ev.preexisting.map((/** @type {any} */ x) => x.message).join('; '), message: `${label}: fails on both versions: ${ev.preexisting.map((/** @type {any} */ x) => x.message).join('; ')}`, evidence: { caseId: c.id } });
    if (ev.conformance.candidate.length) push('CL201', { ...base, detail: ev.conformance.candidate.slice(0, 3).map((/** @type {any} */ x) => x.message).join('; '), message: `${label}: candidate response does not match the new contract: ${ev.conformance.candidate.slice(0, 3).map((/** @type {any} */ x) => x.message).join('; ')}`, evidence: { caseId: c.id }, side: 'candidate' });
    if (ev.conformance.baseline.length) push('CL201', { ...base, detail: ev.conformance.baseline.slice(0, 3).map((/** @type {any} */ x) => x.message).join('; '), message: `${label}: baseline response does not match the old contract: ${ev.conformance.baseline.slice(0, 3).map((/** @type {any} */ x) => x.message).join('; ')}`, evidence: { caseId: c.id }, side: 'baseline' });
    if (ev.shape.length) {
      push('CL202', {
        ...base,
        detail: ev.shape.map((/** @type {any} */ s) => `${s.path}:${s.change}`).join(';'),
        message: `${label}: response shape changed: ${ev.shape.slice(0, 5).map((/** @type {any} */ s) => (s.change === 'missing' ? `${s.path} missing` : `${s.path} ${s.before} → ${s.after}`)).join('; ')}`,
        evidence: { caseId: c.id },
        shape: ev.shape,
      });
    }
  }
  return out;
}
