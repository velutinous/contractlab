// Self-contained HTML report: one file, no network requests, strict CSP.

import { createHash } from 'node:crypto';
import { viewerMain } from './viewer.js';

const CSS = `
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1d1d1f;--muted:#6b6b70;--line:#e3e3e0;--code:#f1f1ee;
--breaking:#c8102e;--review:#7b3fbf;--warning:#b26a00;--info:#2f6fb3;--ok:#2e7d32;--add:#e7f6ea;--del:#fdecee;--focus:#fff4c2}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--panel:#1b1b1f;--ink:#ececf0;--muted:#9a9aa3;--line:#2c2c33;--code:#232329;
--breaking:#ff5a6e;--review:#b88cff;--warning:#ffb547;--info:#6aa8ff;--ok:#5fd17a;--add:#14301c;--del:#3a1820;--focus:#3d3410}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
code,pre,.code,.ln{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
#app{max-width:1280px;margin:0 auto;padding:20px 24px 60px}
.top{display:flex;align-items:center;gap:20px;flex-wrap:wrap;margin-bottom:16px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px}.logo{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--ink);color:var(--bg);font-size:15px}
.title{flex:1;min-width:280px}.contracts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-weight:600;font-size:15px}.arrow{color:var(--muted)}
.pill{padding:2px 10px;border-radius:999px;border:1px solid var(--line);background:var(--panel)}
.verdict{font-weight:700;padding:8px 16px;border-radius:8px;color:#fff;letter-spacing:.02em}
.v-incompatible{background:var(--breaking)}.v-needs-review{background:var(--review)}.v-compatible{background:var(--ok)}.v-invalid{background:#555}
.muted{color:var(--muted)}.small{font-size:12px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}
.stat{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:10px 14px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit;text-align:left;cursor:pointer;opacity:.55}
.stat.on,.stat.plain{opacity:1}.stat.plain{cursor:default}.stat b{font-size:22px;line-height:1.1}
.stat.s-breaking b{color:var(--breaking)}.stat.s-review b{color:var(--review)}.stat.s-warning b{color:var(--warning)}.stat.s-info b{color:var(--info)}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin-bottom:14px;flex-wrap:wrap}
.tabs button{font:inherit;background:none;border:0;border-bottom:2px solid transparent;padding:8px 12px;color:var(--muted);cursor:pointer}
.tabs button.on{color:var(--ink);border-bottom-color:var(--ink);font-weight:600}
.filters{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.filters input[type=search]{flex:1;min-width:220px;padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit}
select{padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit}
.check{display:flex;gap:4px;align-items:center;color:var(--muted)}
button.link{background:none;border:0;color:var(--info);cursor:pointer;font:inherit;padding:0}
h3.op{margin:18px 0 8px;font-size:14px;display:flex;align-items:center;gap:6px}
.m{font:700 11px/1 ui-monospace,monospace;padding:4px 6px;border-radius:4px;color:#fff;background:#555}
.m-get{background:#2f6fb3}.m-post{background:#2e7d32}.m-put{background:#b26a00}.m-patch{background:#8a6d00}.m-delete{background:#c8102e}
.card{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:10px;margin-bottom:8px;overflow:hidden}
.card.s-breaking{border-left-color:var(--breaking)}.card.s-review{border-left-color:var(--review)}.card.s-warning{border-left-color:var(--warning)}.card.s-info{border-left-color:var(--info)}.card.s-ok{border-left-color:var(--ok)}
.card.flash{box-shadow:0 0 0 3px var(--focus)}
.card-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:100%;padding:10px 12px;background:none;border:0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.card-head.static{cursor:default}
.card-sub{display:flex;gap:12px;flex-wrap:wrap;padding:0 12px 10px;color:var(--muted);font-size:12.5px}
.card-sub code{background:var(--code);padding:1px 6px;border-radius:4px;color:var(--ink)}
.sev{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding:2px 7px;border-radius:4px;color:#fff;background:#777}
.sev.s-breaking{background:var(--breaking)}.sev.s-review{background:var(--review)}.sev.s-warning{background:var(--warning)}.sev.s-info{background:var(--info)}.sev.s-ok{background:var(--ok)}
.kind{font-size:11px;padding:2px 6px;border-radius:4px;border:1px solid var(--line);color:var(--muted)}.kind.k-runtime{border-color:var(--breaking);color:var(--breaking)}
.rule{font:600 12px ui-monospace,monospace;color:var(--muted)}.msg{flex:1;min-width:240px}
.tag{font-size:11px;padding:2px 7px;border-radius:999px;background:var(--code);color:var(--muted)}.tag.s-breaking{background:var(--breaking);color:#fff}.tag.s-warning{background:var(--warning);color:#fff}
.loc{color:var(--info);text-decoration:none}.loc:hover{text-decoration:underline}
.more{border-top:1px solid var(--line);padding:10px 14px;display:grid;gap:10px}
.more ul,.more ol{margin:4px 0 0;padding-left:20px}.k{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:2px}
.ba{display:grid;grid-template-columns:1fr 1fr;gap:10px}.ba code,.ptr code{display:block;background:var(--code);padding:6px 8px;border-radius:6px;white-space:pre-wrap;word-break:break-word}
.chip{display:inline-block;margin:2px 4px 2px 0;font:600 11px ui-monospace,monospace;padding:2px 7px;border-radius:999px;border:1px solid var(--line);color:var(--ink);text-decoration:none}
.chip.s-breaking{border-color:var(--breaking);color:var(--breaking)}.chip.s-warning{border-color:var(--warning);color:var(--warning)}.chip.s-review{border-color:var(--review);color:var(--review)}.chip.s-info{border-color:var(--info);color:var(--info)}
.empty{padding:30px;text-align:center;color:var(--muted)}
.diffwrap{overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--panel);max-height:75vh}
table.diff{border-collapse:collapse;width:100%;table-layout:fixed}
table.diff th{position:sticky;top:0;background:var(--panel);text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);font-size:12px;color:var(--muted);z-index:1}
table.diff td{padding:0 6px;vertical-align:top;white-space:pre-wrap;word-break:break-all}
table.diff td.ln{width:44px;color:var(--muted);text-align:right;user-select:none}table.diff td.mk{width:26px;padding:0 2px}
table.diff col.c-mk{width:26px}table.diff col.c-ln{width:44px}
table.diff tr.del td.code:nth-child(3){background:var(--del)}table.diff tr.add td.code:nth-child(6){background:var(--add)}
table.diff tr.focus td{background:var(--focus)!important}table.diff tr.gap td{color:var(--muted);text-align:center;background:var(--code);font-size:12px}
.dot{border:0;border-radius:999px;min-width:18px;height:18px;color:#fff;font:700 10px/18px ui-monospace,monospace;cursor:pointer;margin-top:1px}
.dot.s-breaking{background:var(--breaking)}.dot.s-review{background:var(--review)}.dot.s-warning{background:var(--warning)}.dot.s-info{background:var(--info)}
table.grid{width:100%;border-collapse:collapse;margin:0 0 6px}table.grid th,table.grid td{text-align:left;padding:6px 12px;border-top:1px solid var(--line);vertical-align:top}table.grid th{font-size:12px;color:var(--muted);font-weight:600}
.sides{display:grid;grid-template-columns:1fr 1fr;gap:12px}.side h4{margin:0 0 6px}
pre{background:var(--code);padding:8px 10px;border-radius:6px;overflow:auto;max-height:360px;margin:0 0 8px;white-space:pre-wrap;word-break:break-word}
.checks{list-style:none;padding:0;margin:0;font-size:12.5px}.checks .ok{color:var(--ok)}.checks .bad{color:var(--breaking);font-weight:600}
.err{color:var(--breaking)}.prose{max-width:860px}.prose h3{margin-top:22px}
details summary{cursor:pointer;color:var(--muted);padding:6px 12px}
footer{margin-top:30px;color:var(--muted);font-size:12px;text-align:center}
@media (max-width:760px){.sides,.ba{grid-template-columns:1fr}#app{padding:14px}}
`;

/**
 * @param {any} report
 * @param {{ title?: string }} [o]
 */
export function renderHtml(report, o = {}) {
  // Escape so contract text can never close the <script> element.
  const json = JSON.stringify(report).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const script = `(${viewerMain.toString()})();`;
  const scriptHash = createHash('sha256').update(script).digest('base64');
  const styleHash = createHash('sha256').update(CSS).digest('base64');
  const title = o.title ?? `ContractLab: ${report.contracts.old.title ?? report.contracts.old.path} ${report.contracts.old.version ?? ''} → ${report.contracts.new.version ?? report.contracts.new.path}`;
  const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => /** @type {any} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div id="app"><noscript>This report needs JavaScript. The same data is in the JSON report (--format json).</noscript></div>
<script type="application/json" id="report-data">${json}</script>
<script>${script}</script>
</body>
</html>
`;
}
