// Markdown for pull-request comments and GitHub Actions job summaries.

import { SEVERITIES } from '../diff/rules.js';
import { locText } from './text.js';

/** Escape text for a Markdown table cell or inline text. */
export function md(/** @type {any} */ s) {
  return String(s ?? '')
    .replace(/[\\`*_{}[\]<>|#]/g, (ch) => `\\${ch}`)
    .replace(/\r?\n/g, ' ');
}

/**
 * @param {any} report
 * @param {{ maxRows?: number, linkBase?: string }} [o]
 */
export function renderMarkdown(report, o = {}) {
  const s = report.summary;
  const co = report.contracts;
  const out = [];
  const icon = { incompatible: '🔴', 'needs-review': '🟣', compatible: '🟢', invalid: '⛔' };
  const name = (/** @type {any} */ x) => `${md(x.title ?? x.path)}${x.version ? ' ' + md(x.version) : ''}`;
  out.push(`### ${/** @type {any} */ (icon)[s.verdict] ?? ''} ContractLab: ${s.verdict.replace('-', ' ')}`);
  out.push('');
  out.push(`**${name(co.old)}** → **${name(co.new)}**`);
  out.push('');
  if (s.verdict === 'invalid') {
    out.push('A contract could not be read as OpenAPI 3.x:');
    for (const side of ['old', 'new']) for (const i of co[side].issues.filter((/** @type {any} */ x) => x.severity === 'error').slice(0, 10)) out.push(`- \`${md(i.file)}${i.line ? ':' + i.line : ''}\` ${md(i.message)}`);
    return out.join('\n') + '\n';
  }
  out.push('| Breaking | Needs review | Warning | Info | Consumers affected |' + (report.runtime ? ' Runtime |' : ''));
  out.push('|---:|---:|---:|---:|---:|' + (report.runtime ? '---|' : ''));
  out.push(`| ${s.breaking} | ${s.review} | ${s.warning} | ${s.info} | ${s.affectedConsumers} of ${s.consumers} |` + (report.runtime ? ` ${s.runtime.status}: ${s.runtime.cases} cases, ${s.runtime.regressions} regression(s), seed \`${report.runtime.seed}\` |` : ''));
  out.push('');
  for (const side of ['old', 'new']) {
    const errs = co[side].issues.filter((/** @type {any} */ i) => i.severity === 'error');
    if (errs.length) out.push(`> ⚠️ The ${side} contract has ${errs.length} validation error(s); results may be incomplete.`);
  }
  const max = o.maxRows ?? 50;
  for (const sev of SEVERITIES.slice(0, 3)) {
    const fs = report.findings.filter((/** @type {any} */ f) => f.severity === sev);
    if (!fs.length) continue;
    out.push(`#### ${sev === 'review' ? 'Needs review' : sev[0].toUpperCase() + sev.slice(1)} (${fs.length})`);
    out.push('');
    out.push('| Rule | Where | Finding | Consumers | Location |');
    out.push('|---|---|---|---|---|');
    for (const f of fs.slice(0, max)) {
      const where = [f.operation, f.field].filter(Boolean).map(md).join('<br>');
      const consumers = [...new Set((f.affectedConsumers ?? []).map((/** @type {any} */ a) => a.consumer))].map(md).join(', ');
      const loc = f.new ? `new \`${md(locText(f.new))}\`` : f.old ? `old \`${md(locText(f.old))}\`` : f.kind === 'runtime' ? `observed${f.cases?.length > 1 ? ` (${f.cases.length} cases)` : ''}` : '';
      const tag = f.kind === 'runtime' ? ' *(observed)*' : f.kind === 'consumer' ? ' *(consumer)*' : '';
      out.push(`| \`${f.rule}\` | ${where} | ${md(f.message)}${tag}${f.observed?.length ? ' **confirmed at runtime**' : ''} | ${consumers} | ${loc} |`);
    }
    if (fs.length > max) out.push(`| | | … ${fs.length - max} more in the full report | | |`);
    out.push('');
  }
  const infos = report.findings.filter((/** @type {any} */ f) => f.severity === 'info');
  if (infos.length) {
    out.push(`<details><summary>${infos.length} compatible change(s)</summary>`);
    out.push('');
    for (const f of infos.slice(0, max)) out.push(`- \`${f.rule}\` ${md(f.message)}`);
    out.push('');
    out.push('</details>');
    out.push('');
  }
  const breaking = report.findings.filter((/** @type {any} */ f) => f.severity === 'breaking' && f.kind === 'schema');
  if (breaking.length) {
    out.push('<details><summary>Suggested migrations</summary>');
    out.push('');
    const seen = new Set();
    for (const f of breaking) {
      if (seen.has(f.rule)) continue;
      seen.add(f.rule);
      out.push(`**${f.rule} ${md(f.title)}**`);
      for (const m of f.migrations) out.push(`- ${md(m)}`);
      out.push('');
    }
    out.push('</details>');
    out.push('');
  }
  out.push(`<sub>ContractLab ${md(report.tool.version)} · rule semantics: docs/RULES.md${o.linkBase ? ` · [full report](${o.linkBase})` : ''}</sub>`);
  return out.join('\n') + '\n';
}
