// Command-line interface.

import { parseArgs } from 'node:util';
import { writeFile, readFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { analyze, exitCodeFor, UsageError, expandConsumerPaths } from './analyze.js';
import { loadContract } from './openapi/load.js';
import { validateContract } from './openapi/validate.js';
import { buildModel } from './openapi/model.js';
import { loadConfig, ConfigError } from './config.js';
import { renderText, palette } from './report/text.js';
import { renderMarkdown } from './report/markdown.js';
import { renderSarif } from './report/sarif.js';
import { renderHtml } from './report/html.js';
import { RULES } from './diff/rules.js';
import { renderRulesMarkdown } from './report/rules-doc.js';
import { Store, StoreError } from './store/store.js';
import { SafetyError } from './runtime/execute.js';
import { generateCases } from './runtime/generate.js';
import { loadConsumerFile } from './consumers/consumer.js';
import { VERSION } from './version.js';

export const EXIT = { ok: 0, findings: 1, invalid: 2, config: 3, cancelled: 130 };
const FORMATS = ['text', 'json', 'markdown', 'html', 'sarif'];

const HELP = `ContractLab ${VERSION}: API compatibility testing for OpenAPI 3.x (and GraphQL SDL)

Usage
  contractlab diff <old> <new> [options]       Compare two contracts; with --consumers, show who is affected
  contractlab run [--config contractlab.yaml]   Diff + consumer checks + requests against two test services
  contractlab validate <contract>...            Check contracts are valid OpenAPI 3.0/3.1/3.2
  contractlab generate --contract <file> --consumers <path>   Print the cases a run would send (no requests)
  contractlab consumers lint <path>...          Check consumer contract files
  contractlab report <report.json> --format <f> Re-render a saved JSON report
  contractlab store <add|list|add-consumer|consumers|runs|show-run> ...
  contractlab graphql <old.graphql> <new.graphql> [--operations <path>...]
  contractlab rules [--format markdown|json]    List the compatibility rules
  contractlab init                              Write a starter contractlab.yaml

Contracts are file paths, or store references: store:<name>@<version|latest|previous>.

Common options
  --consumers <path>        Consumer file, directory or glob (repeatable)
  --format <f>              stdout format: text (default), json, markdown, html, sarif
  --report <f>:<file>       Also write a report file, e.g. --report html:report.html (repeatable)
  --fail-on <level>         breaking (default), review, warning, info, none
  --severity <RULE>=<lvl>   Override a rule's severity (repeatable)
  --ignore <RULE>           Ignore a rule (repeatable)
  --no-sources              Do not embed contract sources in JSON/HTML reports
  --save-run                Save the JSON report in the store
  --store-dir <dir>         Store location (default .contractlab)
  --verbose, --no-color, --help, --version

Run options
  --config <file>           Configuration file (default ./contractlab.yaml)
  --old/--new <contract>    Override contracts from the config
  --baseline <url> --candidate <url>   Override target URLs (environment must be set in config or --environment)
  --environment <env>       Environment for URL overrides: local, test, staging or production
  --seed <n>                Seed for generated cases
  --no-generate             Only send the consumers' recorded requests
  --allow-production        Permit requests to targets marked production (safe methods, no generated cases)

Exit codes: 0 compatible, 1 findings at or above --fail-on, 2 invalid contract or usage error,
            3 configuration or safety refusal, 130 cancelled.
Docs: https://github.com/velutinous/contractlab`;

const OPTIONS = /** @type {const} */ ({
  consumers: { type: 'string', multiple: true },
  format: { type: 'string', short: 'f' },
  report: { type: 'string', multiple: true },
  'fail-on': { type: 'string' },
  severity: { type: 'string', multiple: true },
  ignore: { type: 'string', multiple: true },
  'no-sources': { type: 'boolean' },
  'save-run': { type: 'boolean' },
  'store-dir': { type: 'string' },
  verbose: { type: 'boolean', short: 'v' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  config: { type: 'string', short: 'c' },
  old: { type: 'string' },
  new: { type: 'string' },
  baseline: { type: 'string' },
  candidate: { type: 'string' },
  environment: { type: 'string' },
  seed: { type: 'string' },
  'no-generate': { type: 'boolean' },
  'allow-production': { type: 'boolean' },
  contract: { type: 'string' },
  max: { type: 'string' },
  name: { type: 'string' },
  'contract-version': { type: 'string' },
  force: { type: 'boolean' },
  output: { type: 'string', short: 'o' },
  operations: { type: 'string', multiple: true },
});

/**
 * @param {string[]} argv
 * @param {{ stdout?: (s: string) => void, stderr?: (s: string) => void, env?: NodeJS.ProcessEnv, signal?: AbortSignal, isTTY?: boolean }} [io]
 */
export async function main(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  const env = io.env ?? process.env;
  let args;
  try {
    args = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    err(`contractlab: ${/** @type {Error} */ (e).message}\nRun "contractlab --help" for usage.\n`);
    return EXIT.invalid;
  }
  const v = args.values;
  const [cmd, ...pos] = args.positionals;
  if (v.version) {
    out(`${VERSION}\n`);
    return EXIT.ok;
  }
  if (v.help || !cmd) {
    out(HELP + '\n');
    return cmd || v.help ? EXIT.ok : EXIT.invalid;
  }
  const color = !v['no-color'] && !env.NO_COLOR && (io.isTTY ?? process.stdout.isTTY ?? false);
  const c = palette(color);
  try {
    switch (cmd) {
      case 'diff':
        return await cmdDiff(pos, v, { out, err, env, color, signal: io.signal });
      case 'run':
        return await cmdRun(pos, v, { out, err, env, color, signal: io.signal });
      case 'validate':
        return await cmdValidate(pos, v, { out, c });
      case 'generate':
        return await cmdGenerate(v, { out });
      case 'consumers':
        return await cmdConsumers(pos, { out, c });
      case 'report':
        return await cmdReport(pos, v, { out, color });
      case 'store':
        return await cmdStore(pos, v, { out });
      case 'graphql': {
        const { cmdGraphql } = await import('./graphql/cli.js');
        return await cmdGraphql(pos, v, { out, err, color });
      }
      case 'rules':
        out(v.format === 'json' ? JSON.stringify(RULES, null, 2) + '\n' : v.format === 'markdown' ? renderRulesMarkdown() : RULES.map((r) => `${r.id}  ${r.severity.padEnd(8)}  ${r.title}`).join('\n') + '\n');
        return EXIT.ok;
      case 'init':
        return await cmdInit({ out });
      default:
        throw new UsageError(`Unknown command "${cmd}". Run "contractlab --help".`);
    }
  } catch (e) {
    if (e instanceof UsageError) {
      err(`contractlab: ${e.message}\n`);
      return EXIT.invalid;
    }
    if (e instanceof ConfigError || e instanceof SafetyError || e instanceof StoreError) {
      err(`contractlab: ${e.message}\n`);
      return EXIT.config;
    }
    throw e;
  }
}

/** @param {any} v */
function parseRuleOptions(v) {
  /** @type {Record<string, string>} */
  const severity = {};
  for (const s of v.severity ?? []) {
    const m = /^(CL\d{3})=(breaking|review|warning|info)$/.exec(s);
    if (!m) throw new UsageError(`--severity expects RULE=level, e.g. CL042=breaking (got ${s})`);
    if (!RULES.some((r) => r.id === m[1])) throw new UsageError(`Unknown rule ${m[1]}`);
    severity[m[1]] = m[2];
  }
  for (const id of v.ignore ?? []) if (!RULES.some((r) => r.id === id)) throw new UsageError(`Unknown rule ${id}`);
  return { severity, ignore: v.ignore ?? [] };
}

/**
 * Resolve a contract argument: file path or store reference.
 * @param {string} ref
 * @param {any} v
 * @param {string} baseDir
 */
async function contractArg(ref, v, baseDir) {
  if (typeof ref === 'string' && ref.startsWith('store:')) {
    const store = new Store(path.resolve(baseDir, v['store-dir'] ?? '.contractlab'));
    const m = await store.resolveContract(ref.slice(6));
    return { set: await store.materialize(m), label: `${m.name}@${m.version}` };
  }
  const p = path.resolve(baseDir, ref);
  try {
    await stat(p);
  } catch {
    throw new UsageError(`Contract not found: ${ref}`);
  }
  return { set: await loadContract(p), label: path.relative(process.cwd(), p) };
}

/**
 * @param {any} report
 * @param {any} v
 * @param {{ out: (s: string) => void, color: boolean }} io
 */
export async function emit(report, v, io) {
  const fmt = v.format ?? 'text';
  if (!FORMATS.includes(fmt)) throw new UsageError(`--format must be one of ${FORMATS.join(', ')}`);
  const render = (/** @type {string} */ f, /** @type {boolean} */ col) =>
    f === 'json' ? JSON.stringify(report, null, 2) + '\n' : f === 'markdown' ? renderMarkdown(report) : f === 'html' ? renderHtml(report) : f === 'sarif' ? renderSarif(report) + '\n' : renderText(report, { color: col, verbose: v.verbose });
  const text = render(fmt, io.color);
  if (v.output) {
    await mkdir(path.dirname(path.resolve(v.output)), { recursive: true });
    await writeFile(v.output, text);
  } else io.out(text);
  for (const spec of v.report ?? []) {
    const i = spec.indexOf(':');
    const f = spec.slice(0, i);
    const file = spec.slice(i + 1);
    if (i < 1 || !FORMATS.includes(f) || !file) throw new UsageError(`--report expects format:file, e.g. html:report.html (got ${spec})`);
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await writeFile(file, render(f, false));
  }
}

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: any, err: any, env: any, color: boolean, signal?: AbortSignal }} io
 */
async function cmdDiff(pos, v, io) {
  if (pos.length !== 2) throw new UsageError('diff needs exactly two contracts: contractlab diff <old> <new>');
  const rules = parseRuleOptions(v);
  const a = await contractArg(pos[0], v, process.cwd());
  const b = await contractArg(pos[1], v, process.cwd());
  const report = await analyze({ old: a.set, new: b.set, oldLabel: a.label, newLabel: b.label, consumers: v.consumers, rules, includeSources: !v['no-sources'] });
  await emit(report, v, io);
  if (v['save-run']) await saveRun(report, v, io);
  return exitCodeFor(report, v['fail-on'] ?? 'breaking');
}

/** @param {any} report @param {any} v @param {any} io */
async function saveRun(report, v, io) {
  const store = new Store(v['store-dir'] ?? '.contractlab');
  const id = await store.saveRun(report);
  io.err(`Saved run ${id} in ${store.dir}\n`);
}

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: any, err: any, env: any, color: boolean, signal?: AbortSignal }} io
 */
async function cmdRun(pos, v, io) {
  if (pos.length) throw new UsageError('run takes no positional arguments; use --config, --old and --new');
  const cfgFile = v.config ?? 'contractlab.yaml';
  const cfg = await loadConfig(cfgFile);
  const rules = parseRuleOptions(v);
  rules.severity = { ...cfg.rules.severity, ...rules.severity };
  rules.ignore = [...cfg.rules.ignore, ...rules.ignore];
  const oldRef = v.old ?? cfg.contracts.old;
  const newRef = v.new ?? cfg.contracts.new;
  if (!oldRef || !newRef) throw new ConfigError('contracts.old and contracts.new are required (in the config or with --old/--new)');
  const a = await contractArg(oldRef, v, cfg.baseDir);
  const b = await contractArg(newRef, v, cfg.baseDir);
  const targets = structuredClone(cfg.targets ?? {});
  for (const k of /** @type {const} */ (['baseline', 'candidate'])) {
    if (v[k]) targets[k] = { ...(targets[k] ?? {}), url: v[k], ...(v.environment ? { environment: v.environment } : {}) };
  }
  const hasTargets = targets.baseline || targets.candidate;
  const seed = v.seed !== undefined ? Number(v.seed) : cfg.generate.seed;
  if (v.seed !== undefined && !Number.isInteger(seed)) throw new UsageError('--seed must be an integer');
  // Ctrl-C: stop sending, then write whatever was observed.
  const ac = new AbortController();
  const onSig = () => {
    if (ac.signal.aborted) process.exit(EXIT.cancelled);
    io.err('\nCancelling: finishing in-flight requests and writing a partial report (Ctrl-C again to quit now)\n');
    ac.abort();
  };
  if (!io.signal) process.on('SIGINT', onSig);
  const signal = io.signal ? AbortSignal.any([io.signal, ac.signal]) : ac.signal;
  const progress = process.stderr.isTTY && !io.signal ? (/** @type {any} */ e) => process.stderr.write(`\r  running cases ${e.done}/${e.total}   `) : undefined;
  let report;
  try {
    report = await analyze({
      old: a.set,
      new: b.set,
      oldLabel: a.label,
      newLabel: b.label,
      consumers: cfg.consumers,
      baseDir: cfg.baseDir,
      rules,
      includeSources: !v['no-sources'],
      run: hasTargets ? { targets, allowProduction: v['allow-production'], limits: cfg.limits, generate: { ...cfg.generate, enabled: v['no-generate'] ? false : cfg.generate.enabled, seed } } : null,
      signal,
      env: io.env,
      onProgress: progress,
    });
  } finally {
    if (!io.signal) process.off('SIGINT', onSig);
    if (progress) process.stderr.write('\r' + ' '.repeat(40) + '\r');
  }
  if (!hasTargets) io.err('No targets configured: ran static analysis only. Add targets.baseline and targets.candidate to run requests.\n');
  const reportOpts = { ...v };
  if (!reportOpts.report?.length && cfg.report && typeof cfg.report === 'object') {
    reportOpts.report = Object.entries(cfg.report).map(([f, file]) => `${f}:${path.resolve(cfg.baseDir, /** @type {string} */ (file))}`);
  }
  await emit(report, reportOpts, io);
  if (v['save-run'] || cfg.store) await saveRun(report, { ...v, 'store-dir': v['store-dir'] ?? cfg.store ?? undefined }, io);
  if (report.runtime?.status === 'cancelled') return EXIT.cancelled;
  return exitCodeFor(report, v['fail-on'] ?? cfg.failOn);
}

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: any, c: any }} io
 */
async function cmdValidate(pos, v, io) {
  if (!pos.length) throw new UsageError('validate needs at least one contract');
  let bad = false;
  const all = [];
  for (const p of pos) {
    const { set } = await contractArg(p, v, process.cwd());
    const r = validateContract(set);
    const ops = set.root ? buildModel(set).operations.size : 0;
    all.push({ path: p, ...r, operations: ops });
    if (!r.valid) bad = true;
    if (v.format === 'json') continue;
    io.out(`${r.valid ? io.c.green('valid  ') : io.c.red('invalid')} ${p}${r.version ? ` (OpenAPI ${r.version}, ${ops} operations, ${set.files.size} file${set.files.size === 1 ? '' : 's'})` : ''}\n`);
    for (const i of r.issues) io.out(`  ${i.severity === 'error' ? io.c.red('error  ') : io.c.yellow('warning')} ${i.message} ${io.c.dim(`${i.file}${i.line ? ':' + i.line : ''}${i.pointer && i.pointer !== '/' ? ' ' + i.pointer : ''}`)}\n`);
  }
  if (v.format === 'json') io.out(JSON.stringify(all, null, 2) + '\n');
  return bad ? EXIT.invalid : EXIT.ok;
}

/**
 * @param {any} v
 * @param {{ out: any }} io
 */
async function cmdGenerate(v, io) {
  if (!v.contract || !v.consumers?.length) throw new UsageError('generate needs --contract <file> and --consumers <path>');
  const { set } = await contractArg(v.contract, v, process.cwd());
  const model = buildModel(set);
  const consumers = [];
  for (const f of await expandConsumerPaths(v.consumers, process.cwd())) {
    const { consumer, issues } = await loadConsumerFile(f);
    if (!consumer) throw new UsageError(`Invalid consumer file ${f}: ${issues.map((i) => i.message).join('; ')}`);
    consumers.push(consumer);
  }
  const seed = v.seed !== undefined ? Number(v.seed) : 0x5eed;
  const { cases, skipped } = generateCases({ consumers, set, model, seed, maxCasesPerInteraction: v.max ? Number(v.max) : undefined });
  const slim = cases.map((c) => ({ id: c.id, consumer: c.consumer, interaction: c.interaction, operation: c.operation, generated: c.generated, variations: c.variations, request: c.request }));
  io.out(JSON.stringify({ seed, cases: slim, skipped }, null, 2) + '\n');
  return EXIT.ok;
}

/**
 * @param {string[]} pos
 * @param {{ out: any, c: any }} io
 */
async function cmdConsumers(pos, io) {
  const [sub, ...files] = pos;
  if (sub !== 'lint' || !files.length) throw new UsageError('usage: contractlab consumers lint <path>...');
  let bad = false;
  for (const f of await expandConsumerPaths(files, process.cwd())) {
    const { consumer, issues } = await loadConsumerFile(f);
    const rel = path.relative(process.cwd(), f);
    if (consumer) io.out(`${io.c.green('ok     ')} ${rel} (${consumer.name}, ${consumer.interactions.length} interactions, ${consumer.interactions.reduce((n, i) => n + i.expect.body.length, 0)} assertions)\n`);
    else {
      bad = true;
      io.out(`${io.c.red('invalid')} ${rel}\n`);
      for (const i of issues) io.out(`  ${i.line ? `line ${i.line}: ` : ''}${i.message}\n`);
    }
  }
  return bad ? EXIT.invalid : EXIT.ok;
}

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: any, color: boolean }} io
 */
async function cmdReport(pos, v, io) {
  if (pos.length !== 1) throw new UsageError('usage: contractlab report <report.json> --format html -o report.html');
  let report;
  try {
    report = JSON.parse(await readFile(pos[0], 'utf8'));
  } catch (e) {
    throw new UsageError(`Cannot read report ${pos[0]}: ${/** @type {Error} */ (e).message}`);
  }
  if (report?.reportVersion !== 1) throw new UsageError(`${pos[0]} is not a ContractLab report (reportVersion 1)`);
  await emit(report, v, io);
  return EXIT.ok;
}

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: any }} io
 */
async function cmdStore(pos, v, io) {
  const store = new Store(v['store-dir'] ?? '.contractlab');
  const [sub, ...rest] = pos;
  switch (sub) {
    case 'add': {
      if (rest.length !== 1 || !v.name) throw new UsageError('usage: contractlab store add <contract> --name <name> [--contract-version <v>] [--force]');
      const r = await store.addContract({ name: v.name, version: v['contract-version'], file: rest[0], force: v.force });
      io.out(`${r.created ? 'Stored' : 'Unchanged'} ${r.manifest.name}@${r.manifest.version} (${Object.keys(r.manifest.files).length} file(s), sha256 ${r.manifest.sha256.slice(0, 12)}${r.manifest.valid ? '' : `, ${r.manifest.errors} validation error(s)`})\n`);
      return EXIT.ok;
    }
    case 'list': {
      const all = await store.listContracts(rest[0]);
      if (v.format === 'json') io.out(JSON.stringify(all, null, 2) + '\n');
      else if (!all.length) io.out('No contracts stored.\n');
      else for (const m of all) io.out(`${m.name}@${m.version}  ${m.title ?? ''}  openapi ${m.openapi}  ${m.createdAt}  ${m.sha256.slice(0, 12)}${m.valid ? '' : '  (invalid)'}\n`);
      return EXIT.ok;
    }
    case 'add-consumer': {
      if (rest.length !== 1) throw new UsageError('usage: contractlab store add-consumer <consumer.yaml>');
      const m = await store.addConsumer(rest[0]);
      io.out(`Stored consumer ${m.name}@${m.version} (${m.interactions} interactions)\n`);
      return EXIT.ok;
    }
    case 'consumers': {
      const all = await store.listConsumers();
      if (v.format === 'json') io.out(JSON.stringify(all, null, 2) + '\n');
      else if (!all.length) io.out('No consumers stored.\n');
      else for (const m of all) io.out(`${m.name}@${m.version}  ${m.interactions} interactions  ${m.createdAt}\n`);
      return EXIT.ok;
    }
    case 'runs': {
      const all = await store.listRuns();
      if (v.format === 'json') io.out(JSON.stringify(all, null, 2) + '\n');
      else if (!all.length) io.out('No runs stored.\n');
      else for (const r of all) io.out(`${r.id}  ${r.verdict ?? r.error}  ${r.breaking ?? ''} breaking  ${r.old} → ${r.new}\n`);
      return EXIT.ok;
    }
    case 'show-run': {
      if (rest.length !== 1) throw new UsageError('usage: contractlab store show-run <id> [--format html -o run.html]');
      await emit(await store.getRun(rest[0]), v, { out: io.out, color: false });
      return EXIT.ok;
    }
    default:
      throw new UsageError('usage: contractlab store <add|list|add-consumer|consumers|runs|show-run>');
  }
}

/** @param {{ out: any }} io */
async function cmdInit(io) {
  const file = 'contractlab.yaml';
  try {
    await stat(file);
    throw new UsageError(`${file} already exists`);
  } catch (e) {
    if (e instanceof UsageError) throw e;
  }
  await writeFile(
    file,
    `# ContractLab configuration. Paths are relative to this file.
contracts:
  old: openapi/previous.yaml   # or store:<name>@latest
  new: openapi/openapi.yaml
consumers:
  - consumers/                 # one YAML file per consumer (see docs/CONSUMERS.md)
# Uncomment to send requests to two TEST services (never production by default).
# targets:
#   baseline:  { url: 'http://127.0.0.1:4010', environment: local }
#   candidate: { url: 'http://127.0.0.1:4011', environment: local }
generate:
  seed: 1
  maxCasesPerInteraction: 8
failOn: breaking
`,
  );
  io.out(`Wrote ${file}\n`);
  return EXIT.ok;
}
