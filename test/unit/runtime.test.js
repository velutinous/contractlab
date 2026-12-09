import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { checkTargets, executeRun, SafetyError, diffShapes, shapeOf } from '../../src/runtime/execute.js';
import { send, buildRequest, SecretBag } from '../../src/runtime/http.js';
import { parseConsumer } from '../../src/consumers/consumer.js';
import { loadContractFromFiles } from '../../src/openapi/load.js';
import { buildModel } from '../../src/openapi/model.js';
import { generateCases, makeCase } from '../../src/runtime/generate.js';
import { serve, api } from '../helpers/util.js';

const local = (url) => ({ url, environment: 'local' });

describe('target safety checks', () => {
  test('production targets are refused unless explicitly allowed', () => {
    assert.throws(() => checkTargets({ baseline: { url: 'http://a.test', environment: 'production' }, candidate: local('http://b.test') }), SafetyError);
    const t = checkTargets({ baseline: { url: 'http://a.test', environment: 'production', allowUnsafeMethods: true }, candidate: local('http://b.test') }, { allowProduction: true });
    assert.equal(t.production, true);
    assert.equal(t.baseline.allowUnsafeMethods, false, 'unsafe methods are forced off for production');
  });

  test('environment must be declared, URLs must be http(s) without credentials, targets must differ', () => {
    assert.throws(() => checkTargets({ baseline: { url: 'http://a.test' }, candidate: local('http://b.test') }), /environment/);
    assert.throws(() => checkTargets({ baseline: local('file:///etc/passwd'), candidate: local('http://b.test') }), /http or https/);
    assert.throws(() => checkTargets({ baseline: local('http://user:pw@a.test'), candidate: local('http://b.test') }), /credentials/);
    assert.throws(() => checkTargets({ baseline: local('http://a.test'), candidate: local('http://a.test') }), /different/);
    assert.throws(() => checkTargets({ candidate: local('http://a.test') }), /baseline/);
  });
});

describe('controlled HTTP', () => {
  const servers = [];
  after(async () => Promise.all(servers.map((s) => s.close())));

  test('timeout', async () => {
    const s = await serve(() => {}); // never answers
    servers.push(s);
    const r = await send({ url: s.url, method: 'GET', headers: {} }, { timeoutMs: 150, maxBodyBytes: 1000 });
    assert.equal(r.error.code, 'timeout');
  });

  test('body size cap', async () => {
    const s = await serve((req, res) => res.end('x'.repeat(5000)));
    servers.push(s);
    const r = await send({ url: s.url, method: 'GET', headers: {} }, { timeoutMs: 2000, maxBodyBytes: 1000 });
    assert.equal(r.error.code, 'body-too-large');
  });

  test('redirects are not followed', async () => {
    const s = await serve((req, res) => { res.writeHead(302, { location: 'http://169.254.169.254/' }); res.end(); });
    servers.push(s);
    const r = await send({ url: s.url, method: 'GET', headers: {} }, { timeoutMs: 2000, maxBodyBytes: 1000 });
    assert.equal(r.error.code, 'redirect');
  });

  test('connection refused', async () => {
    const r = await send({ url: 'http://127.0.0.1:9', method: 'GET', headers: {} }, { timeoutMs: 2000, maxBodyBytes: 1000 });
    assert.ok(['connection-refused', 'network-error'].includes(r.error.code));
  });

  test('environment references are resolved and missing variables fail before sending', () => {
    const bag = new SecretBag();
    const wr = buildRequest('http://x.test/base', { method: 'GET', path: '/a', query: { k: '${env:K}' }, headers: { authorization: 'Bearer ${env:TOKEN}' } }, {}, bag, { TOKEN: 's3cr3t-value', K: 'kval' });
    assert.equal(wr.url, 'http://x.test/base/a?k=kval');
    assert.equal(wr.headers.authorization, 'Bearer s3cr3t-value');
    assert.equal(bag.scrub('echo s3cr3t-value'), 'echo [redacted]');
    assert.throws(() => buildRequest('http://x.test', { method: 'GET', path: '/a', query: {}, headers: { authorization: 'Bearer ${env:NOPE}' } }, {}, new SecretBag(), {}), /NOPE is not set/);
  });
});

describe('shape comparison', () => {
  test('reports missing fields, type changes and new nulls, not additions', () => {
    const a = shapeOf({ id: 1, user: { email: 'x', name: 'n' }, tags: ['a'] });
    const b = shapeOf({ id: '1', user: { email: null }, tags: ['a'], extra: true });
    const d = diffShapes(a, b);
    assert.deepEqual(d.map((x) => `${x.path}:${x.change}`).sort(), ['$.id:type', '$.user.email:null', '$.user.name:missing']);
  });
});

describe('executeRun', () => {
  const doc = api({
    params: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } }, { name: 'kind', in: 'query', schema: { type: 'string', enum: ['a', 'b'] } }],
    schema: { type: 'object', required: ['n', 'echo'], properties: { n: { type: 'integer' }, echo: { type: 'string' } } },
  });
  const servers = [];
  after(async () => Promise.all(servers.map((s) => s.close())));

  async function ctx(handlerA, handlerB, consumerDoc, gen) {
    const a = await serve(handlerA);
    const b = await serve(handlerB);
    servers.push(a, b);
    const set = await loadContractFromFiles({ 'a.yaml': stringify(doc) }, 'a.yaml');
    const model = buildModel(set);
    const { consumer, issues } = parseConsumer(stringify(consumerDoc), 'c.yaml');
    if (!consumer) throw new Error(JSON.stringify(issues));
    const { cases } = generateCases({ consumers: [consumer], set, model, seed: 3, ...gen });
    return { cases, targets: checkTargets({ baseline: local(a.url), candidate: local(b.url) }), contracts: { baseline: { set, model }, candidate: { set, model } } };
  }

  const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  test('secrets never appear in evidence, even when a service echoes them', async () => {
    const echo = (req, res) => json(res, { n: 1, echo: String(req.headers.authorization) });
    const c = await ctx(echo, echo, { consumer: 'c', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1', headers: { Authorization: 'Bearer ${env:SECRET_TOKEN}' } }, expect: { status: 200 } }] });
    const run = await executeRun({ ...c, env: { SECRET_TOKEN: 'tok_live_ABCDEF123456' } });
    const text = JSON.stringify(run);
    assert.ok(!text.includes('tok_live_ABCDEF123456'));
    assert.ok(text.includes('[redacted]'));
  });

  test('unsafe methods are skipped unless both targets allow them', async () => {
    const ok = (req, res) => json(res, { n: 1, echo: '' });
    const c = await ctx(ok, ok, { consumer: 'c', interactions: [{ id: 'del', request: { method: 'DELETE', path: '/things/1' } }] });
    const run = await executeRun(c);
    assert.equal(run.requests, 0);
    assert.match(run.skipped[0].reason, /not a safe method/);
  });

  test('generated cases never go to production', async () => {
    const ok = (req, res) => json(res, { n: 1, echo: '' });
    const c = await ctx(ok, ok, { consumer: 'c', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, generate: { max: 4 } }] });
    c.targets = checkTargets({ baseline: { ...c.targets.baseline, environment: 'production' }, candidate: c.targets.candidate }, { allowProduction: true });
    const run = await executeRun(c);
    assert.equal(run.cases.length, 1, 'only the recorded request ran');
    assert.ok(run.skipped.every((s) => /never sent to production/.test(s.reason)));
  });

  test('regression is detected and a failing generated case is minimised', async () => {
    const good = (req, res) => json(res, { n: 1, echo: '' });
    // Candidate breaks only when kind=b, whatever the limit.
    const bad = (req, res) => { const u = new URL(req.url, 'http://x'); json(res, { n: u.searchParams.get('kind') === 'b' ? 'oops' : 1, echo: '' }); };
    const c = await ctx(good, bad, { consumer: 'c', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1', query: { limit: 5, kind: 'a' } }, expect: { status: 200, body: [{ path: '$.n', type: 'integer' }] } }] });
    const it = c.cases[0].interactionRef;
    // A two-variation case: only one of the variations matters.
    const combo = makeCase({ name: 'c' }, it, [{ input: 'query.limit', value: 50, label: 'max' }, { input: 'query.kind', value: 'b', label: 'enum b' }], c.cases[0].operation);
    const run = await executeRun({ ...c, cases: [c.cases[0], combo] });
    const r = run.cases.find((x) => x.id === combo.id);
    assert.equal(r.evaluation.regression, true);
    assert.deepEqual(r.minimized.variations.map((v) => v.input), ['query.kind']);
    assert.ok(run.findings.some((f) => f.rule === 'CL200'));
    assert.ok(run.findings.some((f) => f.rule === 'CL201' && f.side === 'candidate'), 'candidate violates its contract');
  });

  test('cancellation stops the run and returns partial results', async () => {
    const slow = (req, res) => setTimeout(() => json(res, { n: 1, echo: '' }), 300);
    const c = await ctx(slow, slow, { consumer: 'c', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, generate: { max: 8 } }] });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const run = await executeRun({ ...c, signal: ac.signal, limits: { concurrency: 1 } });
    assert.equal(run.status, 'cancelled');
    assert.ok(run.skipped.some((s) => /not run \(cancelled\)/.test(s.reason)));
  });

  test('request budget is enforced', async () => {
    const ok = (req, res) => json(res, { n: 1, echo: '' });
    const c = await ctx(ok, ok, { consumer: 'c', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, generate: { max: 8 } }] });
    const run = await executeRun({ ...c, limits: { maxRequests: 4, concurrency: 1 } });
    assert.equal(run.requests, 4);
    assert.ok(run.findings.some((f) => f.rule === 'CL203' && /budget/.test(f.message)));
  });
});
