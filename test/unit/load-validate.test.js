import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadContract, loadContractFromFiles } from '../../src/openapi/load.js';
import { validateContract } from '../../src/openapi/validate.js';
import { buildModel } from '../../src/openapi/model.js';
import { ROOT } from '../helpers/util.js';

const fx = (p) => path.join(ROOT, 'test/fixtures', p);
const codes = (r) => r.issues.map((i) => i.code);

describe('loading', () => {
  test('follows relative file references, including recursive ones', async () => {
    const set = await loadContract(fx('multi/api.yaml'));
    assert.deepEqual([...set.files.values()].map((f) => f.rel).sort(), ['api.yaml', 'common.yaml', path.join('schemas', 'user.yaml')].sort());
    const v = validateContract(set);
    assert.equal(v.valid, true, JSON.stringify(v.issues));
    const model = buildModel(set);
    assert.ok(model.operations.has('GET /users/{}'));
    assert.equal(set.location(path.join(set.rootDir, 'schemas/user.yaml'), '/properties/email').line, 5);
  });

  test('refuses references outside the contract directory and never fetches remote ones', async () => {
    const set = await loadContract(fx('traversal/api.yaml'));
    const c = set.issues.map((i) => i.code);
    assert.ok(c.includes('bad-ref'));
    assert.ok(c.includes('remote-ref'));
    assert.equal(set.files.size, 1);
    assert.ok(set.issues.some((i) => /escapes the contract root/.test(i.message)));
  });

  test('YAML syntax errors are reported with a line number', async () => {
    const set = await loadContract(fx('malformed/not-yaml.yaml'));
    assert.equal(set.root, undefined);
    assert.ok(set.issues[0].line >= 1);
  });

  test('duplicate keys are an error', async () => {
    const set = await loadContract(fx('malformed/duplicate-keys.yaml'));
    assert.ok(set.issues.some((i) => /unique|duplicate/i.test(i.message)));
  });

  test('alias expansion is bounded (billion laughs)', async () => {
    const lines = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]'];
    for (let i = 1; i < 10; i++) lines.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(10).fill('*' + String.fromCharCode(96 + i)).join(',')}]`);
    const set = await loadContractFromFiles({ 'x.yaml': lines.join('\n') }, 'x.yaml');
    assert.equal(set.root, undefined);
    assert.ok(set.issues.some((i) => /alias/i.test(i.message)));
  });

  test('missing file', async () => {
    const set = await loadContract(fx('nope.yaml'));
    assert.equal(set.issues[0].code, 'read-error');
  });
});

describe('validation of malformed contracts', () => {
  test('Swagger 2.0 is rejected with a clear message', async () => {
    const r = validateContract(await loadContract(fx('malformed/swagger2.yaml')));
    assert.equal(r.valid, false);
    assert.match(r.issues[0].message, /Swagger 2.0 is not supported/);
  });

  test('reports each structural problem with its location', async () => {
    const r = validateContract(await loadContract(fx('malformed/bad-schemas.yaml')));
    assert.equal(r.valid, false);
    const c = codes(r);
    for (const expected of ['unknown-security-scheme', 'path-parameter-not-required', 'bad-parameter', 'missing-path-parameter', 'unknown-path-parameter', 'bad-schema-type', 'bad-status-code', 'duplicate-operation-id', 'array-without-items', 'impossible-bounds', 'bad-pattern', 'bad-required']) {
      assert.ok(c.includes(expected), `expected ${expected} in ${c.join(', ')}`);
    }
    for (const i of r.issues) assert.ok(i.line, `issue ${i.code} has a line`);
  });

  test('3.1 nullable keyword is flagged as ignored', async () => {
    const set = await loadContractFromFiles({ 'a.yaml': 'openapi: 3.1.0\ninfo: {title: t, version: "1"}\npaths: {}\ncomponents:\n  schemas:\n    A: {type: string, nullable: true}\n' }, 'a.yaml');
    assert.ok(codes(validateContract(set)).includes('nullable-ignored'));
  });

  test('OpenAPI 3.2 QUERY operations and additionalOperations are modelled', async () => {
    const set = await loadContractFromFiles({ 'a.yaml': 'openapi: 3.2.0\ninfo: {title: t, version: "1"}\npaths:\n  /s:\n    query:\n      responses: {"200": {description: ok}}\n    additionalOperations:\n      LINK:\n        responses: {"204": {description: ok}}\n' }, 'a.yaml');
    assert.equal(validateContract(set).valid, true);
    assert.deepEqual([...buildModel(set).operations.keys()].sort(), ['LINK /s', 'QUERY /s']);
  });
});
