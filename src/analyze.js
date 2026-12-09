// The end-to-end workflow: load + validate both contracts, compare, map
// consumers, optionally run cases against two test services, and assemble a
// single report object that every output format renders.

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { loadContract } from './openapi/load.js';
import { validateContract } from './openapi/validate.js';
import { compareContracts } from './diff/compare.js';
import { loadConsumerFile } from './consumers/consumer.js';
import { analyzeConsumers } from './consumers/impact.js';
import { generateCases } from './runtime/generate.js';
import { checkTargets, executeRun } from './runtime/execute.js';
import { SEVERITY_RANK } from './diff/rules.js';
import { VERSION } from './version.js';

export const REPORT_VERSION = 1;

export class UsageError extends Error {}

/**
 * Expand consumer paths: files, directories (all .yaml/.yml/.json) and simple
 * "*" globs in the last path segment.
 * @param {string[]} inputs
 * @param {string} baseDir
 */
export async function expandConsumerPaths(inputs, baseDir) {
  /** @type {string[]} */
  const out = [];
  for (const raw of inputs) {
    const p = path.resolve(baseDir, raw);
    if (p.includes('*')) {
      const dir = path.dirname(p);
      const re = new RegExp('^' + path.basename(p).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      let names = [];
      try {
        names = await readdir(dir);
      } catch {
        throw new UsageError(`Consumer directory not found: ${path.relative(baseDir, dir) || dir}`);
      }
      for (const n of names.sort()) if (re.test(n)) out.push(path.join(dir, n));
      continue;
    }
    let s;
    try {
      s = await stat(p);
    } catch {
      throw new UsageError(`Consumer file not found: ${raw}`);
    }
    if (s.isDirectory()) {
      for (const n of (await readdir(p)).sort()) if (/\.(ya?ml|json)$/i.test(n)) out.push(path.join(p, n));
    } else out.push(p);
  }
  return [...new Set(out)];
}

/**
 * @param {import('./openapi/load.js').ContractSet} set
 * @param {ReturnType<typeof validateContract>} validation
 * @param {string} label
 */
function contractInfo(set, validation, label) {
  const info = set.data?.info ?? {};
  return {
    label,
    path: path.relative(process.cwd(), set.entry) || set.entry,
    title: typeof info.title === 'string' ? info.title : null,
    version: info.version !== undefined ? String(info.version) : null,
    openapi: set.data?.openapi ?? null,
    sha256: set.sha256,
    files: [...set.files.values()].map((f) => f.rel),
    valid: validation.valid,
    issues: validation.issues,
  };
}

/**
 * @param {{
 *   old: string | import('./openapi/load.js').ContractSet, new: string | import('./openapi/load.js').ContractSet, oldLabel?: string, newLabel?: string,
 *   consumerObjects?: import('./consumers/consumer.js').Consumer[],
 *   loadOptions?: { old?: any, new?: any },
 *   consumers?: string[], baseDir?: string,
 *   rules?: { severity?: Record<string, any>, ignore?: string[] },
 *   run?: null | { targets: any, allowProduction?: boolean, limits?: any, generate?: { enabled?: boolean, seed?: number, maxCasesPerInteraction?: number, maxCases?: number, unsafe?: boolean } },
 *   includeSources?: boolean, signal?: AbortSignal, env?: NodeJS.ProcessEnv,
 *   onProgress?: (e: any) => void,
 * }} o
 */
export async function analyze(o) {
  const baseDir = o.baseDir ?? process.cwd();
  // A contract is a path, or an already loaded ContractSet (from the store).
  const oldSet = typeof o.old === 'string' ? await loadContract(path.resolve(baseDir, o.old), o.loadOptions?.old) : o.old;
  const newSet = typeof o.new === 'string' ? await loadContract(path.resolve(baseDir, o.new), o.loadOptions?.new) : o.new;
  const oldVal = validateContract(oldSet);
  const newVal = validateContract(newSet);
  const report = {
    reportVersion: REPORT_VERSION,
    tool: { name: 'contractlab', version: VERSION },
    generatedAt: new Date().toISOString(),
    contracts: { old: contractInfo(oldSet, oldVal, o.oldLabel ?? 'old'), new: contractInfo(newSet, newVal, o.newLabel ?? 'new') },
    summary: /** @type {any} */ ({}),
    findings: /** @type {any[]} */ ([]),
    consumers: /** @type {any[]} */ ([]),
    consumerIssues: /** @type {any[]} */ ([]),
    interactions: /** @type {any[]} */ ([]),
    runtime: /** @type {any} */ (null),
    sources: /** @type {any} */ (null),
  };

  // A contract that cannot be read at all cannot be compared.
  if (!oldSet.root || !newSet.root || !oldVal.version || !newVal.version) {
    report.summary = summarize(report);
    report.summary.verdict = 'invalid';
    return report;
  }

  const { findings, oldModel, newModel } = compareContracts(oldSet, newSet, { severityOverrides: o.rules?.severity, ignore: o.rules?.ignore });

  // Consumers
  /** @type {import('./consumers/consumer.js').Consumer[]} */
  const consumers = [...(o.consumerObjects ?? [])];
  if (o.consumers?.length) {
    const files = await expandConsumerPaths(o.consumers, baseDir);
    for (const f of files) {
      const { consumer, issues } = await loadConsumerFile(f);
      report.consumerIssues.push(...issues);
      if (consumer) consumers.push(consumer);
    }
  }
  const ca = analyzeConsumers({ oldSet, newSet, oldModel, newModel, consumers, findings });
  const ignore = new Set(o.rules?.ignore ?? []);
  const all = [...findings, ...ca.findings.filter((f) => !ignore.has(f.rule))];
  for (const f of all) if (o.rules?.severity?.[f.rule]) f.severity = o.rules.severity[f.rule];
  report.interactions = ca.interactions;

  // Runtime
  if (o.run) {
    const targets = checkTargets(o.run.targets, { allowProduction: o.run.allowProduction });
    const gen = o.run.generate ?? {};
    const seed = Number.isInteger(gen.seed) ? /** @type {number} */ (gen.seed) : 0x5eed;
    const { cases, skipped } = generateCases({
      consumers: gen.enabled === false ? consumers.map((c) => ({ ...c, interactions: c.interactions.map((i) => ({ ...i, generate: { ...i.generate, enabled: false } })) })) : consumers,
      set: oldSet,
      model: oldModel,
      seed,
      maxCasesPerInteraction: gen.maxCasesPerInteraction,
      maxCases: gen.maxCases,
      allowUnsafe: gen.unsafe === true && !targets.production,
    });
    const run = await executeRun({
      cases,
      targets,
      contracts: { baseline: { set: oldSet, model: oldModel }, candidate: { set: newSet, model: newModel } },
      limits: o.run.limits,
      env: o.env,
      signal: o.signal,
      onProgress: o.onProgress,
      generatedUnsafe: gen.unsafe === true,
    });
    run.seed = seed;
    run.generation = { cases: cases.length, generated: cases.filter((c) => c.generated).length, skipped };
    linkObservations(all, run.findings);
    all.push(...run.findings);
    report.runtime = run;
  }

  all.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || kindRank(a.kind) - kindRank(b.kind) || (a.operation ?? '').localeCompare(b.operation ?? '') || a.rule.localeCompare(b.rule));
  for (const f of all) {
    for (const [side, set] of /** @type {const} */ ([['old', oldSet], ['new', newSet]])) {
      const loc = f[side];
      if (loc && loc.file) loc.uri = path.relative(process.cwd(), path.resolve(set.rootDir, loc.file)).split(path.sep).join('/');
    }
  }
  report.findings = all;
  report.consumers = consumers.map((c) => {
    const hits = all.filter((f) => f.affectedConsumers?.some((/** @type {any} */ a) => a.consumer === c.name) && f.severity !== 'info');
    const worst = hits.reduce((m, f) => Math.max(m, SEVERITY_RANK[/** @type {'breaking'} */ (f.severity)]), 0);
    return {
      name: c.name,
      version: c.version ?? null,
      owner: c.owner ?? null,
      file: c.file,
      interactions: c.interactions.map((i) => ({ id: i.id, method: i.request.method, path: i.request.path, assertions: i.expect.body.length, line: i.at.line })),
      findings: hits.map((f) => f.id),
      worst: Object.entries(SEVERITY_RANK).find(([, v]) => v === worst)?.[0] ?? 'none',
    };
  });
  if (o.includeSources !== false) report.sources = { old: sources(oldSet), new: sources(newSet) };
  report.summary = summarize(report);
  return report;
}

/** @param {string} k */
function kindRank(k) {
  return k === 'runtime' ? 0 : k === 'consumer' ? 1 : 2;
}

/** @param {import('./openapi/load.js').ContractSet} set */
function sources(set) {
  let budget = 2 * 1024 * 1024;
  return [...set.files.values()].map((f) => {
    const text = f.text.length <= budget ? f.text : null;
    budget -= text ? text.length : 0;
    return { path: f.rel, sha256: f.sha256, text };
  });
}

/**
 * Connect observed failures to the schema findings that predicted them.
 * @param {any[]} schemaFindings
 * @param {any[]} runtimeFindings
 */
function linkObservations(schemaFindings, runtimeFindings) {
  for (const rf of runtimeFindings) {
    if (rf.rule !== 'CL200' && rf.rule !== 'CL202') continue;
    const paths = rf.rule === 'CL200' ? rf.fieldPaths ?? [] : (rf.shape ?? []).map((/** @type {any} */ s) => s.path);
    const fields = paths.map((/** @type {string} */ p) => p.replace(/^\$\.?/, '').replace(/\[\d+\]|\[\*\]/g, '[]').split(/\.|(?=\[\])/).filter(Boolean));
    for (const sf of schemaFindings) {
      if (sf.operation !== rf.operation || sf.direction !== 'response' || !sf.target?.field) continue;
      const f = sf.target.field.join('.');
      if (fields.some((/** @type {string[]} */ x) => x.join('.') === f)) {
        (rf.confirms ??= []).push(sf.id);
        (sf.observed ??= []).push(rf.id);
      }
    }
  }
}

/** @param {any} report */
export function summarize(report) {
  /** @type {Record<string, number>} */
  const counts = { breaking: 0, review: 0, warning: 0, info: 0 };
  for (const f of report.findings) counts[f.severity]++;
  const byKind = { schema: 0, consumer: 0, runtime: 0 };
  for (const f of report.findings) /** @type {any} */ (byKind)[f.kind]++;
  const invalid = !report.contracts.old.valid || !report.contracts.new.valid;
  const verdict = counts.breaking ? 'incompatible' : counts.review || invalid ? 'needs-review' : 'compatible';
  return {
    verdict,
    ...counts,
    byKind,
    affectedConsumers: report.consumers.filter((/** @type {any} */ c) => c.findings.length).length,
    consumers: report.consumers.length,
    contractsValid: !invalid,
    runtime: report.runtime ? { status: report.runtime.status, cases: report.runtime.cases.length, requests: report.runtime.requests, regressions: report.findings.filter((/** @type {any} */ f) => f.rule === 'CL200').length } : null,
  };
}

/**
 * Exit code policy.
 * @param {any} report
 * @param {string} failOn breaking|review|warning|info|none
 */
export function exitCodeFor(report, failOn) {
  if (report.summary.verdict === 'invalid') return 2;
  if (failOn === 'none') return 0;
  const threshold = SEVERITY_RANK[/** @type {'breaking'} */ (failOn)];
  if (!threshold) throw new UsageError(`--fail-on must be breaking, review, warning, info or none (got ${failOn})`);
  return report.findings.some((/** @type {any} */ f) => SEVERITY_RANK[/** @type {'breaking'} */ (f.severity)] >= threshold) ? 1 : 0;
}
