// `contractlab graphql <old.graphql> <new.graphql> [--operations <path>...]`

import { analyzeGraphql } from './compare.js';
import { emit } from '../cli.js';
import { exitCodeFor, summarize, UsageError } from '../analyze.js';
import { RULES, SEVERITY_RANK } from '../diff/rules.js';

/**
 * @param {string[]} pos
 * @param {any} v
 * @param {{ out: (s: string) => void, err: (s: string) => void, color: boolean }} io
 */
export async function cmdGraphql(pos, v, io) {
  if (pos.length !== 2) throw new UsageError('graphql needs exactly two SDL files: contractlab graphql <old.graphql> <new.graphql>');
  const report = await analyzeGraphql({ old: pos[0], new: pos[1], operations: v.operations ?? [] });
  applyRuleOptions(report, v);
  await emit(report, v, io);
  return exitCodeFor(report, v['fail-on'] ?? 'breaking');
}

/**
 * --severity CL320=breaking and --ignore CL330, the same as for OpenAPI.
 * @param {any} report
 * @param {any} v
 */
export function applyRuleOptions(report, v) {
  const known = new Set(RULES.map((r) => r.id));
  /** @type {Record<string, string>} */
  const sev = {};
  for (const s of v.severity ?? []) {
    const m = /^(CL\d{3})=(breaking|review|warning|info)$/.exec(s);
    if (!m || !known.has(m[1])) throw new UsageError(`--severity expects RULE=level with a known rule (got ${s})`);
    sev[m[1]] = m[2];
  }
  const ignore = new Set(v.ignore ?? []);
  for (const id of ignore) if (!known.has(id)) throw new UsageError(`Unknown rule ${id}`);
  if (!Object.keys(sev).length && !ignore.size) return;
  report.findings = report.findings.filter((/** @type {any} */ f) => !ignore.has(f.rule));
  for (const f of report.findings) if (sev[f.rule]) f.severity = sev[f.rule];
  report.findings.sort((/** @type {any} */ x, /** @type {any} */ y) => SEVERITY_RANK[/** @type {'info'} */ (y.severity)] - SEVERITY_RANK[/** @type {'info'} */ (x.severity)] || x.rule.localeCompare(y.rule));
  const verdict = report.summary.verdict;
  report.summary = summarize(report);
  if (verdict === 'invalid') report.summary.verdict = 'invalid';
}
