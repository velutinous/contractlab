import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { generateCases, prng, boundaryValues } from '../../src/runtime/generate.js';
import { parseConsumer } from '../../src/consumers/consumer.js';
import { loadContractFromFiles } from '../../src/openapi/load.js';
import { buildModel } from '../../src/openapi/model.js';
import { view } from '../../src/openapi/schema.js';
import { validateValue } from '../../src/openapi/validator.js';
import { coerceParam } from '../../src/consumers/impact.js';
import { api } from '../helpers/util.js';

const params = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
  { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'closed', 'void'] } },
  { name: 'q', in: 'query', schema: { type: 'string', minLength: 2, maxLength: 10 } },
  { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
  { name: 'flag', in: 'query', schema: { type: 'boolean' } },
];

async function setup(gen = { max: 6 }, method = 'GET') {
  const doc = api({ params, method: method.toLowerCase() });
  const set = await loadContractFromFiles({ 'a.yaml': stringify(doc) }, 'a.yaml');
  const model = buildModel(set);
  const { consumer } = parseConsumer(stringify({ consumer: 'c', interactions: [{ id: 'i', request: { method, path: '/things/1', query: { limit: 10 } }, generate: gen }] }), 'c.yaml');
  return { set, model, consumers: [consumer] };
}

test('prng is deterministic per seed', () => {
  const a = prng(42), b = prng(42), c = prng(43);
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [c(), c(), c()]);
});

test('same seed gives the same cases; a different seed gives a different selection', async () => {
  const s = await setup({ max: 6 });
  const one = generateCases({ ...s, seed: 7 }).cases.map((c) => c.id);
  const two = generateCases({ ...s, seed: 7 }).cases.map((c) => c.id);
  const three = generateCases({ ...s, seed: 8 }).cases.map((c) => c.id);
  assert.deepEqual(one, two);
  assert.notDeepEqual(one, three);
  assert.equal(one.length, 7, 'base case + 6 variants');
});

test('every generated value is valid for its parameter schema', async () => {
  const s = await setup({ max: 50 });
  const { cases } = generateCases({ ...s, seed: 1, maxCasesPerInteraction: 50 });
  const op = s.model.operations.get('GET /things/{}');
  assert.ok(cases.length > 10);
  for (const c of cases) {
    for (const v of c.variations) {
      if (v.omit) continue;
      const name = v.input.split('.')[1];
      const p = op.params.get(`query:${name}`);
      const value = coerceParam(String(v.value), view(s.set, p.schema, '3.1'));
      assert.deepEqual(validateValue(s.set, '3.1', p.schema, value, { direction: 'request' }), [], `${v.input}=${v.value}`);
    }
  }
});

test('limits are enforced', async () => {
  const s = await setup({ max: 100 });
  assert.equal(generateCases({ ...s, seed: 1, maxCasesPerInteraction: 3 }).cases.length, 4);
  const capped = generateCases({ ...s, seed: 1, maxCases: 2 });
  assert.equal(capped.cases.length, 2);
});

test('no generation for unsafe methods unless allowed', async () => {
  const s = await setup({ max: 5 }, 'POST');
  const r = generateCases({ ...s, seed: 1 });
  assert.equal(r.cases.length, 1, 'only the recorded request');
  assert.match(r.skipped[0].reason, /unsafe method/);
});

test('boundary values respect multipleOf and exclusive bounds', () => {
  const vals = boundaryValues({ types: new Set(['integer']), c: { exclusiveMinimum: 0, maximum: 100, multipleOf: 5 } });
  for (const v of vals) assert.ok(v.value > 0 && v.value <= 100 && v.value % 5 === 0, JSON.stringify(v));
});
