import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeGraphql, coordinateOf, affects } from '../../src/graphql/compare.js';
import { main } from '../../src/cli.js';
import { RULES } from '../../src/diff/rules.js';
import { renderHtml } from '../../src/report/html.js';
import { renderSarif } from '../../src/report/sarif.js';
import { ROOT } from '../helpers/util.js';

const ex = (/** @type {string} */ f) => path.join(ROOT, 'examples/graphql', f);
const fx = (/** @type {string} */ f) => path.join(ROOT, 'test/fixtures/graphql', f);

async function pair(/** @type {string} */ a, /** @type {string} */ b, /** @type {Record<string,string>} */ ops = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cl-gql-'));
  await writeFile(path.join(dir, 'old.graphql'), a);
  await writeFile(path.join(dir, 'new.graphql'), b);
  await mkdir(path.join(dir, 'ops'));
  for (const [n, t] of Object.entries(ops)) await writeFile(path.join(dir, 'ops', n), t);
  return analyzeGraphql({ old: path.join(dir, 'old.graphql'), new: path.join(dir, 'new.graphql'), operations: Object.keys(ops).length ? [path.join(dir, 'ops')] : [] });
}
const rulesOf = (/** @type {any} */ r) => r.findings.map((/** @type {any} */ f) => `${f.rule}:${f.severity}`).sort();

describe('graphql', () => {
  test('every mapped rule id exists in the catalog', async () => {
    const { GQL_RULES } = await import('../../src/graphql/compare.js');
    for (const id of [...Object.values(GQL_RULES), 'CL330', 'CL340']) assert.ok(RULES.some((r) => r.id === id), id);
  });

  test('additive changes are compatible', async () => {
    const r = await pair('type Query { a: Int }', 'type Query { a: Int\n b: String }\ntype Extra { x: Int }');
    assert.equal(r.summary.verdict, 'compatible');
    assert.deepEqual(rulesOf(r), ['CL330:info', 'CL330:info']);
  });

  test('removed field is breaking and located in the old SDL', async () => {
    const r = await pair('type Query {\n  a: Int\n  b: Int\n}', 'type Query {\n  a: Int\n}');
    const f = r.findings.find((/** @type {any} */ x) => x.rule === 'CL306');
    assert.equal(f.severity, 'breaking');
    assert.equal(f.coordinate, 'Query.b');
    assert.equal(f.old.line, 3);
  });

  test('enum value added is a warning; removed is breaking', async () => {
    const r = await pair('type Query { s: S }\nenum S { A B }', 'type Query { s: S }\nenum S { A C }');
    assert.deepEqual(rulesOf(r), ['CL303:breaking', 'CL320:warning']);
  });

  test('nullability is judged by direction', async () => {
    // Output: non-null -> nullable breaks readers. Input: nullable -> non-null breaks writers.
    const out = await pair('type Query { a: Int! }', 'type Query { a: Int }');
    assert.deepEqual(rulesOf(out), ['CL307:breaking']);
    const outOk = await pair('type Query { a: Int }', 'type Query { a: Int! }');
    assert.equal(outOk.summary.verdict, 'compatible');
    const inp = await pair('type Query { a(x: Int): Int }', 'type Query { a(x: Int!): Int }');
    assert.deepEqual(rulesOf(inp), ['CL310:breaking']);
    const inpOk = await pair('type Query { a(x: Int!): Int }', 'type Query { a(x: Int): Int }');
    assert.equal(inpOk.summary.verdict, 'compatible');
  });

  test('required argument and required input field are breaking', async () => {
    const r = await pair('type Query { a: Int }\ninput I { x: Int }\ntype Mutation { m(i: I): Int }', 'type Query { a(y: Int!): Int }\ninput I { x: Int\n z: Int! }\ntype Mutation { m(i: I): Int }');
    assert.deepEqual(rulesOf(r), ['CL304:breaking', 'CL308:breaking']);
  });

  test('malformed and invalid schemas give verdict invalid with a line', async () => {
    const r = await analyzeGraphql({ old: fx('bad.graphql'), new: ex('orders-v2.graphql') });
    assert.equal(r.summary.verdict, 'invalid');
    assert.match(r.contracts.old.issues[0].message, /Unknown type "Missing"/);
    const r2 = await analyzeGraphql({ old: fx('bad-interface.graphql'), new: ex('orders-v2.graphql') });
    assert.equal(r2.summary.verdict, 'invalid');
    assert.match(r2.contracts.old.issues[0].message, /Node\.id/);
    const r3 = await pair('type Query {', 'type Query { a: Int }');
    assert.equal(r3.summary.verdict, 'invalid');
    assert.equal(r3.contracts.old.issues[0].line, 1);
  });

  test('consumer operations: affected per operation, CL340 when an operation stops validating', async () => {
    const r = await analyzeGraphql({ old: ex('orders-v1.graphql'), new: ex('orders-v2.graphql'), operations: [ex('operations')] });
    assert.equal(r.summary.verdict, 'incompatible');
    const by = (/** @type {string} */ id) => r.findings.find((/** @type {any} */ f) => f.rule === id);
    assert.deepEqual(by('CL306').affectedConsumers.map((/** @type {any} */ a) => `${a.consumer}/${a.interaction}`), ['billing-dashboard/ListOrders']);
    assert.deepEqual(by('CL304').affectedConsumers.map((/** @type {any} */ a) => a.interaction), ['CreateOrder']);
    assert.deepEqual(by('CL320').affectedConsumers.map((/** @type {any} */ a) => a.interaction), ['ListOrders']);
    const c340 = by('CL340');
    assert.equal(c340.severity, 'breaking');
    assert.equal(c340.operation, 'ListOrders');
    assert.equal(c340.consumerAt.line, 8);
    const mobile = r.consumers.find((/** @type {any} */ c) => c.name === 'mobile-app');
    assert.equal(mobile.worst, 'none');
  });

  test('an operation already invalid against the old schema is review, not breaking', async () => {
    const r = await pair('type Query { a: Int }', 'type Query { a: Int\n b: Int }', { 'x.graphql': '{ nope }' });
    const f = r.findings.find((/** @type {any} */ x) => x.rule === 'CL340');
    assert.equal(f.severity, 'review');
  });

  test('coordinateOf and affects', () => {
    assert.equal(coordinateOf('Query.orders(first:) has changed defaultValue from 20 to 50.'), 'Query.orders(first:)');
    assert.equal(coordinateOf('Field Order.customerEmail was removed.'), 'Order.customerEmail');
    assert.equal(coordinateOf('Order was removed.'), 'Order');
    assert.equal(coordinateOf('@auth was removed.'), '@auth');
    assert.ok(affects('ARG_DEFAULT_VALUE_CHANGE', 'Query.orders(first:)', new Set(['Query.orders']), new Set()));
    assert.ok(!affects('FIELD_REMOVED', 'Order.x', new Set(['Order.y']), new Set()));
  });

  test('CLI: exit codes, rule overrides, html and sarif render', async () => {
    let out = '';
    const io = { stdout: (/** @type {string} */ s) => { out += s; }, stderr: () => {}, isTTY: false };
    const args = ['graphql', ex('orders-v1.graphql'), ex('orders-v2.graphql'), '--operations', ex('operations')];
    assert.equal(await main([...args, '--format', 'json'], io), 1);
    const report = JSON.parse(out);
    assert.equal(report.protocol, 'graphql');
    assert.equal(await main([...args, '--fail-on', 'none'], io), 0);
    out = '';
    assert.equal(await main(['graphql', ex('orders-v1.graphql'), ex('orders-v1.graphql'), '--format', 'json'], io), 0);
    out = '';
    await main([...args, '--ignore', 'CL320', '--severity', 'CL325=info', '--format', 'json'], io);
    const r2 = JSON.parse(out);
    assert.ok(!r2.findings.some((/** @type {any} */ f) => f.rule === 'CL320'));
    assert.equal(r2.findings.find((/** @type {any} */ f) => f.rule === 'CL325').severity, 'info');
    assert.equal(await main(['graphql', fx('bad.graphql'), ex('orders-v2.graphql')], io), 2);
    const html = renderHtml(report);
    assert.match(html, /Content-Security-Policy/);
    const sarif = JSON.parse(renderSarif(report));
    assert.ok(sarif.runs[0].results.length >= 5);
  });
});
