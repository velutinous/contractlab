// Controlled HTTP execution: timeouts, cancellation, body-size cap, no
// redirects, secrets resolved from the environment and redacted in evidence.

const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$/i;

export class SecretBag {
  constructor() {
    /** @type {Set<string>} */
    this.values = new Set();
  }

  /**
   * Replace ${env:NAME} references. Throws when a variable is missing.
   * @param {string} s
   * @param {NodeJS.ProcessEnv} env
   */
  resolve(s, env) {
    return String(s).replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
      const v = env[name];
      if (v === undefined || v === '') throw new Error(`Environment variable ${name} is not set`);
      if (v.length >= 4) this.values.add(v);
      return v;
    });
  }

  /**
   * Remove every known secret value from a string.
   * @param {string} s
   */
  scrub(s) {
    let out = s;
    for (const v of this.values) out = out.split(v).join('[redacted]');
    return out;
  }
}

/**
 * Redact headers for evidence.
 * @param {Record<string, string>} headers
 * @param {SecretBag} bag
 */
export function redactHeaders(headers, bag) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(headers)) out[k] = SENSITIVE_HEADER.test(k) ? '[redacted]' : bag.scrub(v);
  return out;
}

/**
 * @typedef {{ url: string, method: string, headers: Record<string,string>, body?: string }} WireRequest
 * @typedef {{
 *   ok: boolean, status?: number, headers?: Record<string,string>, bodyText?: string, json?: any, isJson?: boolean,
 *   durationMs: number, error?: { code: string, message: string }, truncated?: boolean
 * }} WireResponse
 */

/**
 * Build the concrete request for a target.
 * @param {string} baseUrl
 * @param {{ method: string, path: string, query: Record<string, string|string[]>, headers: Record<string,string>, body?: any, contentType?: string }} req
 * @param {Record<string,string>} targetHeaders
 * @param {SecretBag} bag
 * @param {NodeJS.ProcessEnv} env
 * @returns {WireRequest}
 */
export function buildRequest(baseUrl, req, targetHeaders, bag, env) {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, '');
  const u = new URL(base.origin + prefix + req.path);
  for (const [k, v] of Object.entries(req.query)) {
    for (const x of Array.isArray(v) ? v : [v]) u.searchParams.append(k, bag.resolve(x, env));
  }
  /** @type {Record<string,string>} */
  const headers = { 'user-agent': 'contractlab', accept: 'application/json, */*;q=0.5' };
  for (const [k, v] of Object.entries(targetHeaders ?? {})) headers[k.toLowerCase()] = bag.resolve(v, env);
  for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = bag.resolve(v, env);
  let body;
  if (req.body !== undefined) {
    const ct = req.contentType ?? 'application/json';
    headers['content-type'] = ct;
    body = typeof req.body === 'string' && !/json/.test(ct) ? req.body : JSON.stringify(req.body);
  }
  return { url: u.toString(), method: req.method, headers, body };
}

/**
 * @param {WireRequest} wr
 * @param {{ signal?: AbortSignal, timeoutMs: number, maxBodyBytes: number }} o
 * @returns {Promise<WireResponse>}
 */
export async function send(wr, o) {
  const started = performance.now();
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const elapsed = () => Math.round(performance.now() - started);
  let res;
  try {
    res = await fetch(wr.url, { method: wr.method, headers: wr.headers, body: wr.body, redirect: 'manual', signal });
  } catch (e) {
    return { ok: false, durationMs: elapsed(), error: classify(e, o, timeout) };
  }
  /** @type {Record<string,string>} */
  const headers = {};
  res.headers.forEach((v, k) => (headers[k] = v));
  if (res.status >= 300 && res.status < 400 && headers.location) {
    try {
      await res.body?.cancel();
    } catch {}
    return { ok: false, status: res.status, headers, durationMs: elapsed(), error: { code: 'redirect', message: `Redirect to ${headers.location} was not followed` } };
  }
  const chunks = [];
  let size = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > o.maxBodyBytes) {
          await reader.cancel();
          return { ok: false, status: res.status, headers, durationMs: elapsed(), truncated: true, error: { code: 'body-too-large', message: `Response body exceeded ${o.maxBodyBytes} bytes` } };
        }
        chunks.push(value);
      }
    }
  } catch (e) {
    return { ok: false, status: res.status, headers, durationMs: elapsed(), error: classify(e, o, timeout) };
  }
  const bodyText = Buffer.concat(chunks).toString('utf8');
  const ct = headers['content-type'] ?? '';
  let json;
  let isJson = false;
  if (/json/i.test(ct) && bodyText.length) {
    try {
      json = JSON.parse(bodyText);
      isJson = true;
    } catch {
      isJson = false;
    }
  }
  return { ok: true, status: res.status, headers, bodyText, json, isJson, durationMs: elapsed() };
}

/**
 * @param {unknown} e
 * @param {{ signal?: AbortSignal, timeoutMs: number }} o
 * @param {AbortSignal} timeout
 */
function classify(e, o, timeout) {
  if (o.signal?.aborted) return { code: 'cancelled', message: 'Run was cancelled' };
  if (timeout.aborted) return { code: 'timeout', message: `No response within ${o.timeoutMs} ms` };
  const err = /** @type {any} */ (e);
  const cause = err?.cause?.code ?? err?.code;
  return { code: cause === 'ECONNREFUSED' ? 'connection-refused' : 'network-error', message: String(err?.cause?.message ?? err?.message ?? e) };
}
