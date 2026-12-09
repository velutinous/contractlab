// Terminal output.

import { SEVERITIES } from '../diff/rules.js';

/** @param {boolean} on */
export function palette(on) {
  const w = (/** @type {string} */ a, /** @type {string} */ b) => (/** @type {string} */ s) => (on ? `\x1b[${a}m${s}\x1b[${b}m` : s);
  return { red: w('31', '39'), yellow: w('33', '39'), magenta: w('35', '39'), blue: w('34', '39'), green: w('32', '39'), dim: w('2', '22'), bold: w('1', '22'), cyan: w('36', '39') };
}

/** @param {any} loc */
export function locText(loc) {
  if (!loc) return '';
  return `${loc.uri ?? loc.file}${loc.line ? `:${loc.line}` : ''}`;
}

/**
 * @param {any} report
 * @param {{ color?: boolean, verbose?: boolean, limit?: number, minSeverity?: string }} [o]
 */
export function renderText(report, o = {}) {
  const c = palette(o.color ?? false);
  const sevColor = { breaking: c.red, review: c.magenta, warning: c.yellow, info: c.blue };
  const lines = [];
  const co = report.contracts;
  const name = (/** @type {any} */ x) => `${x.title ?? x.path}${x.version ? ' ' + x.version : ''}`;
  lines.push(c.bold(`ContractLab ${report.tool.version}`) + c.dim(` · ${name(co.old)} → ${name(co.new)}`));
  for (const side of ['old', 'new']) {
    const ci = co[side];
    const errs = ci.issues.filter((/** @type {any} */ i) => i.severity === 'error');
    const warns = ci.issues.filter((/** @type {any} */ i) => i.severity === 'warning');
    if (errs.length || warns.length) {
      lines.push('');
      lines.push(`${side === 'old' ? 'Old' : 'New'} contract ${ci.path}: ${errs.length ? c.red(`${errs.length} error(s)`) : ''}${errs.length && warns.length ? ', ' : ''}${warns.length ? c.yellow(`${warns.length} warning(s)`) : ''}`);
      for (const i of [...errs, ...warns].slice(0, o.verbose ? 200 : 10)) {
        lines.push(`  ${i.severity === 'error' ? c.red('error  ') : c.yellow('warning')} ${i.message} ${c.dim(`${i.file}${i.line ? ':' + i.line : ''}`)}`);
      }
    }
  }
  const s = report.summary;
  if (s.verdict === 'invalid') {
    lines.push('');
    lines.push(c.red(c.bold('Cannot compare: a contract could not be read as OpenAPI 3.x.')));
    return lines.join('\n') + '\n';
  }
  const verdictText = { incompatible: c.red(c.bold('INCOMPATIBLE')), 'needs-review': c.magenta(c.bold('NEEDS REVIEW')), compatible: c.green(c.bold('COMPATIBLE')) };
  lines.push('');
  lines.push(
    `Verdict: ${/** @type {any} */ (verdictText)[s.verdict]}  ` +
      SEVERITIES.map((k) => /** @type {any} */ (sevColor)[k](`${s[k]} ${k}`)).join(c.dim(' · ')) +
      c.dim(`   (schema ${s.byKind.schema} · consumer ${s.byKind.consumer} · runtime ${s.byKind.runtime})`),
  );
  if (s.consumers) {
    const hit = report.consumers.filter((/** @type {any} */ x) => x.findings.length).map((/** @type {any} */ x) => x.name);
    lines.push(`Consumers affected: ${hit.length} of ${s.consumers}${hit.length ? ` (${hit.join(', ')})` : ''}`);
  }
  if (report.runtime) {
    const r = report.runtime;
    lines.push(`Runtime: ${r.status}, ${r.cases.length} cases (${r.generation.generated} generated, seed ${r.seed}), ${r.requests} requests, ${s.runtime.regressions} regression(s)${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`);
  }
  if (report.consumerIssues?.length) {
    lines.push('');
    lines.push(c.red('Consumer files with errors (not analysed):'));
    for (const i of report.consumerIssues) lines.push(`  ${i.file}${i.line ? ':' + i.line : ''} ${i.message}`);
  }

  const byId = new Map(report.findings.map((/** @type {any} */ f) => [f.id, f]));
  const order = o.minSeverity ? SEVERITIES.slice(0, SEVERITIES.indexOf(/** @type {any} */ (o.minSeverity)) + 1) : SEVERITIES;
  for (const sev of order) {
    const fs = report.findings.filter((/** @type {any} */ f) => f.severity === sev);
    if (!fs.length) continue;
    lines.push('');
    lines.push(/** @type {any} */ (sevColor)[sev](c.bold(sev.toUpperCase())));
    const limit = o.verbose ? Infinity : sev === 'info' ? 8 : 40;
    for (const f of fs.slice(0, limit)) {
      const ref = (/** @type {string} */ id) => {
        const g = byId.get(id);
        return g ? `${g.rule} #${id.slice(0, 6)}` : id.slice(0, 6);
      };
      const where = [f.operation, f.field].filter(Boolean).join('  ');
      lines.push(`  ${/** @type {any} */ (sevColor)[sev](f.rule)} ${c.dim(`[${f.kind}]`)} ${c.bold(where || f.title)} ${c.dim(`#${String(f.id).slice(0, 6)}`)}`);
      lines.push(`        ${f.message}`);
      const locs = [f.old ? `old ${locText(f.old)}` : '', f.new ? `new ${locText(f.new)}` : '', f.consumerAt ? `consumer ${f.consumerAt.file}${f.consumerAt.line ? ':' + f.consumerAt.line : ''}` : ''].filter(Boolean).join('  ');
      if (locs) lines.push(`        ${c.dim(locs)}`);
      if (f.variants?.length) lines.push(`        ${c.dim(`also in ${f.variants.length} generated variant(s): ${f.variants.slice(0, 3).join(' | ')}${f.variants.length > 3 ? ' …' : ''}`)}`);
      const aff = (f.affectedConsumers ?? []).filter((/** @type {any} */ a) => f.kind === 'schema');
      if (aff.length) lines.push(`        ${c.cyan('affects')} ${aff.map((/** @type {any} */ a) => `${a.consumer}/${a.interaction} (${a.reason})`).join('; ')}`);
      if (f.observed?.length) lines.push(`        ${c.red('observed at runtime')} ${c.dim(f.observed.map(ref).join(', '))}`);
      if (f.confirms?.length) lines.push(`        ${c.dim(`confirms ${f.confirms.map(ref).join(', ')}`)}`);
      if (o.verbose && f.migrations?.length) for (const m of f.migrations) lines.push(`        ${c.green('fix')} ${m}`);
      else if (f.migrations?.length && sev !== 'info') lines.push(`        ${c.green('fix')} ${f.migrations[0]}`);
      if (o.verbose && f.assumptions?.length) for (const a of f.assumptions) lines.push(`        ${c.dim('assumes ' + a)}`);
    }
    if (fs.length > limit) lines.push(c.dim(`  … ${fs.length - limit} more (use --verbose or an HTML/JSON report)`));
  }
  if (!report.findings.length) {
    lines.push('');
    lines.push(c.green('No differences that affect compatibility.'));
  }
  return lines.join('\n') + '\n';
}
