import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { parseConsumer, parsePath, evaluatePath, matchOperation } from '../../src/consumers/consumer.js';
import { evaluateAssertions } from '../../src/consumers/assert.js';
import { analyzeConsumers } from '../../src/consumers/impact.js';
import { loadContractFromFiles } from '../../src/openapi/load.js';
import { compareContracts } from '../../src/diff/compare.js';
import { buildModel } from '../../src/openapi/model.js';
import { api } from '../helpers/util.js';

const consumer = (o) => {
  const r = parseConsumer(stringify(o), 'c.yaml');
  if (!r.consumer) throw new Error(JSON.stringify(r.issues));
  return r.consumer;
};

async function impact(a, b, consumers) {
  const oldSet = await loadContractFromFiles({ 'a.yaml': stringify(a) }, 'a.yaml');
  const newSet = await loadContractFromFiles({ 'a.yaml': stringify(b) }, 'a.yaml');
  const { findings, oldModel, newModel } = compareContracts(oldSet, newSet);
  const extra = analyzeConsumers({ oldSet, newSet, oldModel, newModel, consumers, findings });
  return { findings, extra: extra.findings };
}

describe('consumer files', () => {
  test('path expressions', () => {
    assert.deepEqual(parsePath('$.items[*].total.amount'), ['items', '*', 'total', 'amount']);
    assert.deepEqual(parsePath("$['odd key'][0]"), ['odd key', 0]);
    assert.throws(() => parsePath('items.total'));
    const { matches, missing } = evaluatePath(parsePath('$.items[*].id'), { items: [{ id: 1 }, {}] });
    assert.deepEqual(matches.map((m) => m.value), [1]);
    assert.deepEqual(missing, ['$.items[1].id']);
  });

  test('rejects literal credentials but accepts environment references', () => {
    const base = { consumer: 'c', interactions: [{ id: 'x', request: { method: 'GET', path: '/x', headers: { Authorization: 'Bearer abc123' } } }] };
    const bad = parseConsumer(stringify(base), 'c.yaml');
    assert.equal(bad.consumer, null);
    assert.match(bad.issues[0].message, /environment variable/);
    base.interactions[0].request.headers.Authorization = 'Bearer ${env:API_TOKEN}';
    assert.ok(parseConsumer(stringify(base), 'c.yaml').consumer);
  });

  test('reports unknown assertion keys and bad paths with line numbers', () => {
    const r = parseConsumer('consumer: c\ninteractions:\n  - id: x\n    request: {method: GET, path: /x}\n    expect:\n      body:\n        - {path: items, typo: true}\n', 'c.yaml');
    assert.equal(r.consumer, null);
    assert.ok(r.issues.every((i) => i.line === 7));
  });

  test('assertions: wildcard over empty array is vacuous, missing fields fail', () => {
    const a = (o) => ({ ...o, segs: parsePath(o.path) });
    const res = evaluateAssertions([a({ path: '$.items[*].id', type: 'string' }), a({ path: '$.total', type: 'number' }), a({ path: '$.s', oneOf: ['a'] })], { items: [], s: 'b' });
    assert.deepEqual(res.map((r) => r.ok), [true, false, false]);
  });

  test('matches the most specific operation template', async () => {
    const doc = { openapi: '3.1.0', info: { title: 't', version: '1' }, servers: [{ url: 'https://x.test/api' }], paths: { '/o/{id}': { get: { responses: { 200: { description: 'ok' } } } }, '/o/mine': { get: { responses: { 200: { description: 'ok' } } } } } };
    const m = buildModel(await loadContractFromFiles({ 'a.yaml': stringify(doc) }, 'a.yaml'));
    assert.equal(matchOperation(m, 'GET', '/o/mine').op.path, '/o/mine');
    assert.equal(matchOperation(m, 'GET', '/o/42').params.id, '42');
    assert.equal(matchOperation(m, 'GET', '/api/o/42').op.path, '/o/{id}', 'server base path is stripped');
  });
});

describe('consumer impact', () => {
  test('a new required parameter only affects consumers that do not send it', async () => {
    const a = api({ params: [{ name: 'tenant', in: 'query', schema: { type: 'string' } }] });
    const b = api({ params: [{ name: 'tenant', in: 'query', required: true, schema: { type: 'string' } }] });
    const sends = consumer({ consumer: 'sends', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1', query: { tenant: 'a' } } }] });
    const omits = consumer({ consumer: 'omits', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' } }] });
    const { findings, extra } = await impact(a, b, [sends, omits]);
    const f = findings.find((x) => x.rule === 'CL011');
    assert.deepEqual(f.affectedConsumers.map((x) => x.consumer), ['omits']);
    assert.ok(extra.some((x) => x.rule === 'CL100' && x.affectedConsumers[0].consumer === 'omits'));
  });

  test('a removed request enum value only affects consumers that send it', async () => {
    const p = (e) => [{ name: 's', in: 'query', schema: { type: 'string', enum: e } }];
    const c1 = consumer({ consumer: 'old-value', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1', query: { s: 'legacy' } } }] });
    const c2 = consumer({ consumer: 'new-value', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1', query: { s: 'a' } } }] });
    const { findings } = await impact(api({ params: p(['a', 'legacy']) }), api({ params: p(['a']) }), [c1, c2]);
    assert.deepEqual(findings.find((x) => x.rule === 'CL032').affectedConsumers.map((x) => x.consumer), ['old-value']);
  });

  test('response enum warning escalates to breaking for a consumer asserting a closed list', async () => {
    const s = (e) => ({ type: 'object', required: ['st'], properties: { st: { type: 'string', enum: e } } });
    const strict = consumer({ consumer: 'strict', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, expect: { status: 200, body: [{ path: '$.st', oneOf: ['a', 'b'] }] } }] });
    const { findings, extra } = await impact(api({ schema: s(['a', 'b']) }), api({ schema: s(['a', 'b', 'c']) }), [strict]);
    const f = findings.find((x) => x.rule === 'CL042');
    assert.equal(f.severity, 'breaking');
    assert.equal(f.affectedConsumers[0].escalatedTo, 'breaking');
    assert.ok(extra.some((x) => x.rule === 'CL101'));
  });

  test('nullable response field: consumer asserting a type is told the guarantee was lost', async () => {
    const s = (t) => ({ type: 'object', required: ['email'], properties: { email: { type: t } } });
    const c = consumer({ consumer: 'mailer', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, expect: { body: [{ path: '$.email', type: 'string' }] } }] });
    const other = consumer({ consumer: 'ids-only', interactions: [{ id: 'i', request: { method: 'GET', path: '/things/1' }, expect: { body: [{ path: '$', type: 'object' }] } }] });
    const { findings, extra } = await impact(api({ schema: s('string') }), api({ schema: s(['string', 'null']) }), [c, other]);
    const f = findings.find((x) => x.rule === 'CL041');
    assert.deepEqual(f.affectedConsumers.map((x) => x.consumer), ['mailer']);
    const lost = extra.find((x) => x.rule === 'CL101');
    assert.match(lost.message, /is string/);
    assert.equal(lost.after, 'always present, string | null');
  });

  test('an interaction that matches no operation needs review', async () => {
    const c = consumer({ consumer: 'lost', interactions: [{ id: 'i', request: { method: 'GET', path: '/nowhere' } }] });
    const { extra } = await impact(api(), api(), [c]);
    assert.equal(extra[0].rule, 'CL102');
  });
});
