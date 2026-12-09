import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, compareVersions, StoreError } from '../../src/store/store.js';
import { analyze } from '../../src/analyze.js';
import { renderHtml } from '../../src/report/html.js';
import { renderSarif } from '../../src/report/sarif.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { renderText } from '../../src/report/text.js';
import { renderRulesMarkdown } from '../../src/report/rules-doc.js';
import { RULES } from '../../src/diff/rules.js';
import { ROOT } from '../helpers/util.js';

const ex = (p) => path.join(ROOT, 'examples/orders', p);

describe('contract store', () => {
  test('semver ordering', () => {
    const vs = ['1.10.0', '1.2.0', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0-alpha', '2.0.0'];
    assert.deepEqual(vs.sort(compareVersions), ['1.2.0-alpha', '1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.10.0', '2.0.0']);
  });

  test('versions are immutable, latest/previous resolve, stored contracts round-trip', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-store-'));
    const store = new Store(dir);
    const a = await store.addContract({ name: 'orders', file: ex('contracts/orders-v1.yaml') });
    assert.equal(a.created, true);
    assert.equal(a.manifest.version, '1.4.0');
    assert.equal((await store.addContract({ name: 'orders', file: ex('contracts/orders-v1.yaml') })).created, false, 'same content is a no-op');
    await assert.rejects(store.addContract({ name: 'orders', version: '1.4.0', file: ex('contracts/orders-v2.yaml') }), StoreError);
    await store.addContract({ name: 'orders', file: ex('contracts/orders-v2.yaml') });
    assert.equal((await store.resolveContract('orders@latest')).version, '1.5.0');
    assert.equal((await store.resolveContract('orders@previous')).version, '1.4.0');
    const oldSet = await store.materialize(await store.resolveContract('orders@1.4.0'));
    const newSet = await store.materialize(await store.resolveContract('orders@latest'));
    const r = await analyze({ old: oldSet, new: newSet, includeSources: false });
    assert.equal(r.summary.verdict, 'compatible', 'no consumers: the enum change is only a warning');
    assert.ok(r.findings.some((f) => f.rule === 'CL042'));
  });

  test('parallel writers do not corrupt the store', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-store-'));
    const stores = Array.from({ length: 6 }, () => new Store(dir));
    await Promise.all(stores.map((s, i) => s.addContract({ name: 'orders', version: `1.0.${i}`, file: ex('contracts/orders-v1.yaml') })));
    assert.equal((await new Store(dir).listContracts('orders')).length, 6);
    assert.ok(!(await readdir(dir)).includes('LOCK'));
  });

  test('corrupted blobs are detected', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-store-'));
    const store = new Store(dir);
    const { manifest } = await store.addContract({ name: 'x', file: ex('contracts/orders-v1.yaml') });
    const sha = Object.values(manifest.files)[0];
    await writeFile(path.join(dir, 'blobs', sha.slice(0, 2), sha), 'tampered');
    await assert.rejects(store.materialize(manifest), /corrupt/);
  });

  test('rejects names that could escape the store directory', async () => {
    const store = new Store(await mkdtemp(path.join(tmpdir(), 'cl-store-')));
    await assert.rejects(store.addContract({ name: '../evil', file: ex('contracts/orders-v1.yaml') }), /Invalid contract name/);
    await assert.rejects(store.getRun('../../etc/passwd'), /Invalid run id/);
  });
});

describe('reports', () => {
  test('HTML report cannot be broken out of by contract text', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-xss-'));
    const evil = '</script><img src=x onerror=alert(1)><script>alert(2)</script>';
    const mk = (t) => `openapi: 3.1.0\ninfo: {title: "${evil.replace(/"/g, '\\"')}", version: "1"}\npaths:\n  /x:\n    get:\n      responses:\n        "200": {description: "${evil.replace(/"/g, '\\"')}", content: {application/json: {schema: {type: ${t}}}}}\n`;
    await writeFile(path.join(dir, 'a.yaml'), mk('string'));
    await writeFile(path.join(dir, 'b.yaml'), mk('integer'));
    const r = await analyze({ old: path.join(dir, 'a.yaml'), new: path.join(dir, 'b.yaml') });
    const html = renderHtml(r);
    assert.ok(!html.includes('<img src=x'));
    assert.equal(html.match(/<\/script>/g).length, 2, 'only the two real closing tags');
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /&lt;\/script&gt;/, 'title is escaped');
  });

  test('SARIF points at repository-relative contract lines', async () => {
    const r = await analyze({ old: ex('contracts/orders-v1.yaml'), new: ex('contracts/orders-v2.yaml'), consumers: [ex('consumers')] });
    const sarif = JSON.parse(renderSarif(r));
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].tool.driver.rules.length, RULES.length);
    const res = sarif.runs[0].results.find((x) => x.ruleId === 'CL042' && x.level === 'error');
    assert.ok(res, 'escalated enum finding is an error');
    const loc = res.locations[0].physicalLocation;
    assert.ok(!path.isAbsolute(loc.artifactLocation.uri));
    assert.ok(loc.artifactLocation.uri.endsWith('examples/orders/contracts/orders-v2.yaml'));
    assert.equal(loc.region.startLine, 83);
  });

  test('Markdown escapes table-breaking characters and text output is stable', async () => {
    const r = await analyze({ old: ex('contracts/orders-v1.yaml'), new: ex('contracts/orders-v2.yaml'), consumers: [ex('consumers')] });
    const md = renderMarkdown(r);
    assert.match(md, /ContractLab: incompatible/);
    for (const line of md.split('\n').filter((l) => l.startsWith('| `CL'))) assert.equal(line.split(/(?<!\\)\|/).length, 7, line);
    const txt = renderText(r, { color: false });
    assert.match(txt, /Verdict: INCOMPATIBLE/);
    assert.match(txt, /Consumers affected: 1 of 2 \(billing-dashboard\)/);
  });

  test('docs/RULES.md is generated from the rule catalog', async () => {
    const doc = await readFile(path.join(ROOT, 'docs/RULES.md'), 'utf8');
    assert.equal(doc, renderRulesMarkdown(), 'run: npm run docs:rules');
  });

  test('rule ids are unique and every rule has a rationale', () => {
    assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
    for (const r of RULES) assert.ok(r.why.length > 20, r.id);
  });
});
