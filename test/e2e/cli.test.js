import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT, startDemo } from '../helpers/util.js';

const BIN = path.join(ROOT, 'bin/contractlab.js');
const EX = path.join(ROOT, 'examples/orders');

function run(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: opts.cwd ?? ROOT, env: { ...process.env, NO_COLOR: '1', ...(opts.env ?? {}) } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('CLI', () => {
  test('--version matches package.json', async () => {
    const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
    const r = await run(['--version']);
    assert.equal(r.stdout.trim(), pkg.version);
  });

  test('diff exit codes: breaking = 1, compatible fix = 0, --fail-on none = 0', async () => {
    const c = path.join(EX, 'consumers');
    const bad = await run(['diff', path.join(EX, 'contracts/orders-v1.yaml'), path.join(EX, 'contracts/orders-v2.yaml'), '--consumers', c]);
    assert.equal(bad.code, 1, bad.stderr);
    assert.match(bad.stdout, /INCOMPATIBLE/);
    const good = await run(['diff', path.join(EX, 'contracts/orders-v1.yaml'), path.join(EX, 'contracts/orders-v2-fixed.yaml'), '--consumers', c]);
    assert.equal(good.code, 0, good.stdout);
    assert.match(good.stdout, /COMPATIBLE/);
    const none = await run(['diff', path.join(EX, 'contracts/orders-v1.yaml'), path.join(EX, 'contracts/orders-v2.yaml'), '--consumers', c, '--fail-on', 'none']);
    assert.equal(none.code, 0);
  });

  test('invalid contract exits 2 and names the problem', async () => {
    const r = await run(['validate', path.join(ROOT, 'test/fixtures/malformed/bad-schemas.yaml')]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /bad-schemas.yaml:\d+/);
    const d = await run(['diff', path.join(ROOT, 'test/fixtures/malformed/swagger2.yaml'), path.join(EX, 'contracts/orders-v1.yaml')]);
    assert.equal(d.code, 2);
    assert.match(d.stdout, /Swagger 2.0/);
  });

  test('usage errors exit 2', async () => {
    assert.equal((await run(['diff', 'only-one.yaml'])).code, 2);
    assert.equal((await run(['frobnicate'])).code, 2);
    assert.equal((await run(['diff', 'a', 'b', '--nope'])).code, 2);
    assert.equal((await run(['diff', 'missing-a.yaml', 'missing-b.yaml'])).code, 2);
  });

  test('production target is refused with exit 3', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-prod-'));
    const cfg = path.join(dir, 'contractlab.yaml');
    await (await import('node:fs/promises')).writeFile(cfg, `contracts: {old: ${path.join(EX, 'contracts/orders-v1.yaml')}, new: ${path.join(EX, 'contracts/orders-v2.yaml')}}\ntargets:\n  baseline: {url: 'https://api.example.test', environment: production}\n  candidate: {url: 'http://127.0.0.1:9', environment: local}\n`);
    const r = await run(['run', '--config', cfg]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /production/);
  });

  test('json report re-renders to html, sarif and markdown', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-rep-'));
    const json = path.join(dir, 'r.json');
    await run(['diff', path.join(EX, 'contracts/orders-v1.yaml'), path.join(EX, 'contracts/orders-v2.yaml'), '--report', `json:${json}`]);
    for (const f of ['html', 'sarif', 'markdown']) {
      const r = await run(['report', json, '--format', f]);
      assert.equal(r.code, 0, r.stderr);
      assert.ok(r.stdout.length > 200);
    }
  });

  test('store commands and store: references', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-cli-store-'));
    const s = ['--store-dir', dir];
    assert.equal((await run(['store', 'add', path.join(EX, 'contracts/orders-v1.yaml'), '--name', 'orders', ...s])).code, 0);
    assert.equal((await run(['store', 'add', path.join(EX, 'contracts/orders-v2.yaml'), '--name', 'orders', ...s])).code, 0);
    assert.equal((await run(['store', 'add-consumer', path.join(EX, 'consumers/billing-dashboard.yaml'), ...s])).code, 0);
    const list = await run(['store', 'list', ...s]);
    assert.match(list.stdout, /orders@1.4.0[\s\S]*orders@1.5.0/);
    const d = await run(['diff', 'store:orders@previous', 'store:orders@latest', '--save-run', ...s]);
    assert.equal(d.code, 0, 'no consumers given: only a warning');
    const runs = await run(['store', 'runs', ...s]);
    assert.match(runs.stdout, /compatible/);
  });

  test('generate prints reproducible cases without sending anything', async () => {
    const args = ['generate', '--contract', path.join(EX, 'contracts/orders-v1.yaml'), '--consumers', path.join(EX, 'consumers'), '--seed', '99'];
    const a = await run(args);
    const b = await run(args);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(a.stdout, b.stdout);
    assert.ok(JSON.parse(a.stdout).cases.some((c) => c.generated));
  });

  test('consumers lint', async () => {
    const r = await run(['consumers', 'lint', path.join(EX, 'consumers')]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /billing-dashboard, 2 interactions/);
  });
});

describe('demo end to end (real services on ephemeral ports)', () => {
  const svc = {};
  before(async () => {
    svc.v1 = await startDemo('v1');
    svc.v2 = await startDemo('v2');
    svc.fixed = await startDemo('v2-fixed');
  });
  after(async () => Promise.all(Object.values(svc).map((s) => s.close())));

  test('the breaking change is observed at runtime and linked to the schema finding', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-demo-'));
    const out = path.join(dir, 'r.json');
    const r = await run(['run', '--config', path.join(EX, 'contractlab.yaml'), '--baseline', svc.v1.url, '--candidate', svc.v2.url, '--report', `json:${out}`]);
    assert.equal(r.code, 1, r.stderr);
    const rep = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(rep.runtime.status, 'completed');
    assert.equal(rep.runtime.seed, 20261207);
    const reg = rep.findings.filter((f) => f.rule === 'CL200');
    assert.ok(reg.length >= 2);
    assert.ok(reg.every((f) => f.confirms?.length), 'each regression confirms a schema finding');
    assert.deepEqual(rep.consumers.map((c) => [c.name, c.worst]), [['billing-dashboard', 'breaking'], ['mobile-app', 'none']]);
  });

  test('the compatible fix passes statically and at runtime', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cl-demo-'));
    const out = path.join(dir, 'r.json');
    const r = await run(['run', '--config', path.join(EX, 'contractlab.yaml'), '--new', path.join(EX, 'contracts/orders-v2-fixed.yaml'), '--baseline', svc.v1.url, '--candidate', svc.fixed.url, '--report', `json:${out}`]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const rep = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(rep.summary.verdict, 'compatible');
    assert.equal(rep.summary.breaking, 0);
    assert.equal(rep.findings.filter((f) => f.kind === 'runtime' && f.severity !== 'info').length, 0, JSON.stringify(rep.findings.filter((f) => f.kind === 'runtime')));
  });
});
