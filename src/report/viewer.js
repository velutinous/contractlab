// The report viewer. This function is serialised with toString() into a
// single self-contained HTML file, so it must not reference anything outside
// its own body. All report text is untrusted (it comes from contracts and
// service responses): it is only ever inserted with textContent.

// @ts-nocheck -- browser code, serialised into the HTML report; rendered and checked for page errors by scripts/screenshots.mjs (Playwright).
/* eslint-disable */
export function viewerMain() {
  const data = JSON.parse(document.getElementById('report-data').textContent);
  const SEV = ['breaking', 'review', 'warning', 'info'];
  const SEV_LABEL = { breaking: 'Breaking', review: 'Needs review', warning: 'Warning', info: 'Info' };
  const KIND_LABEL = { schema: 'Schema', consumer: 'Consumer', runtime: 'Observed' };
  const state = { tab: 'findings', sev: new Set(['breaking', 'review', 'warning']), kinds: new Set(['schema', 'consumer', 'runtime']), consumer: '', q: '', file: null, focus: null, open: new Set() };

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const k of kids.flat(Infinity)) {
      if (k === null || k === undefined || k === false) continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return el;
  }

  const byId = new Map(data.findings.map((f) => [f.id, f]));
  const casesById = new Map((data.runtime?.cases ?? []).map((c) => [c.id, c]));

  // ---------- header
  function header() {
    const s = data.summary;
    const co = data.contracts;
    const name = (x) => `${x.title ?? x.path}${x.version ? ' ' + x.version : ''}`;
    const verdict = { incompatible: 'Incompatible', 'needs-review': 'Needs review', compatible: 'Compatible', invalid: 'Contract invalid' }[s.verdict];
    return h('header', { class: 'top' },
      h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }, '⟷'), h('span', null, 'ContractLab'), h('span', { class: 'muted small' }, data.tool.version)),
      h('div', { class: 'title' },
        h('div', { class: 'contracts' }, h('span', { class: 'pill old' }, name(co.old)), h('span', { class: 'arrow' }, '→'), h('span', { class: 'pill new' }, name(co.new))),
        h('div', { class: 'muted small' }, `${co.old.path} → ${co.new.path} · generated ${new Date(data.generatedAt).toLocaleString()}`)),
      h('div', { class: `verdict v-${s.verdict}` }, verdict),
    );
  }

  function stats() {
    const s = data.summary;
    const box = (k, n, label) => h('button', { class: `stat s-${k} ${state.sev.has(k) ? 'on' : ''}`, title: `Show/hide ${label}`, onclick: () => { state.sev.has(k) ? state.sev.delete(k) : state.sev.add(k); state.tab = 'findings'; render(); } }, h('b', null, n), h('span', null, label));
    const kids = SEV.map((k) => box(k, s[k], SEV_LABEL[k]));
    kids.push(h('div', { class: 'stat plain' }, h('b', null, `${s.affectedConsumers}/${s.consumers}`), h('span', null, 'consumers affected')));
    if (s.runtime) kids.push(h('div', { class: 'stat plain' }, h('b', null, `${s.runtime.regressions}`), h('span', null, `regressions in ${s.runtime.cases} cases`)));
    return h('section', { class: 'stats' }, kids);
  }

  function tabs() {
    const t = [['findings', 'Findings'], ['diff', 'Contract diff'], ['consumers', 'Consumers'], ...(data.runtime ? [['runtime', 'Runtime evidence']] : []), ['assumptions', 'Assumptions & limits']];
    return h('nav', { class: 'tabs', role: 'tablist' }, t.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': state.tab === k ? 'true' : 'false', class: state.tab === k ? 'on' : '', onclick: () => { state.tab = k; render(); } }, l)));
  }

  // ---------- findings
  function visible() {
    const q = state.q.trim().toLowerCase();
    return data.findings.filter((f) => state.sev.has(f.severity) && state.kinds.has(f.kind)
      && (!state.consumer || (f.affectedConsumers ?? []).some((a) => a.consumer === state.consumer))
      && (!q || [f.rule, f.message, f.operation, f.field, f.title].join(' ').toLowerCase().includes(q)));
  }

  function locLink(side, loc) {
    if (!loc) return null;
    return h('a', { href: '#', class: `loc ${side}`, title: loc.pointer, onclick: (e) => { e.preventDefault(); state.tab = 'diff'; state.file = loc.file; state.focus = { side, line: loc.line }; render(); } }, `${side} ${loc.file}${loc.line ? ':' + loc.line : ''}`);
  }

  function findingCard(f) {
    const open = state.open.has(f.id);
    const consumers = (f.affectedConsumers ?? []);
    const body = open ? h('div', { class: 'more' },
      f.before !== undefined || f.after !== undefined ? h('div', { class: 'ba' }, h('div', null, h('span', { class: 'k' }, 'Before'), h('code', null, fmt(f.before))), h('div', null, h('span', { class: 'k' }, 'After'), h('code', null, fmt(f.after)))) : null,
      f.old?.pointer || f.new?.pointer ? h('div', { class: 'ptr' }, h('span', { class: 'k' }, 'Schema location'), h('code', null, (f.new ?? f.old).pointer)) : null,
      consumers.length ? h('div', null, h('span', { class: 'k' }, f.kind === 'runtime' ? 'Case' : 'Affected consumers'), h('ul', null, consumers.map((a) => h('li', null, h('b', null, `${a.consumer}`), ` / ${a.interaction}: ${a.reason}`, a.escalatedTo ? h('span', { class: 'tag s-breaking' }, 'escalates to breaking') : null, a.file ? h('span', { class: 'muted small' }, `  ${a.file}${a.line ? ':' + a.line : ''}`) : null)))) : null,
      f.variants?.length ? h('div', null, h('span', { class: 'k' }, `Also failing in ${f.variants.length} generated variant(s)`), h('ul', null, f.variants.slice(0, 12).map((v) => h('li', null, h('code', null, v))))) : null,
      f.cases?.length ? h('div', null, h('span', { class: 'k' }, 'Evidence'), f.cases.slice(0, 6).map((id) => h('a', { href: '#', class: 'chip', onclick: (e) => { e.preventDefault(); state.tab = 'runtime'; state.open.add('case-' + id); state.focus = { caseId: id }; render(); } }, `case ${id}`))) : null,
      f.observed?.length ? h('div', null, h('span', { class: 'k' }, 'Observed at runtime'), f.observed.map((id) => h('a', { href: '#', class: 'chip s-breaking', onclick: (e) => { e.preventDefault(); state.open.add(id); jump(id); } }, byId.get(id)?.rule ?? id))) : null,
      f.confirms?.length ? h('div', null, h('span', { class: 'k' }, 'Confirms schema finding'), f.confirms.map((id) => h('a', { href: '#', class: 'chip', onclick: (e) => { e.preventDefault(); state.open.add(id); jump(id); } }, byId.get(id)?.rule ?? id))) : null,
      f.migrations?.length ? h('div', null, h('span', { class: 'k' }, 'Migration options'), h('ol', null, f.migrations.map((m) => h('li', null, m)))) : null,
      f.assumptions?.length ? h('div', null, h('span', { class: 'k' }, 'Assumptions'), h('ul', null, f.assumptions.map((m) => h('li', null, m)))) : null,
      h('div', { class: 'muted small' }, `Rule ${f.rule} (${f.name}) · id ${f.id}`),
    ) : null;
    return h('article', { class: `card s-${f.severity}`, id: `f-${f.id}` },
      h('button', { class: 'card-head', 'aria-expanded': open ? 'true' : 'false', onclick: () => { open ? state.open.delete(f.id) : state.open.add(f.id); render(); } },
        h('span', { class: `sev s-${f.severity}` }, SEV_LABEL[f.severity]),
        h('span', { class: `kind k-${f.kind}` }, KIND_LABEL[f.kind]),
        h('span', { class: 'rule' }, f.rule),
        h('span', { class: 'msg' }, f.message),
        f.observed?.length ? h('span', { class: 'tag s-breaking' }, 'confirmed at runtime') : null,
        consumers.length && f.kind !== 'runtime' ? h('span', { class: 'tag' }, `${new Set(consumers.map((a) => a.consumer)).size} consumer(s)`) : null),
      h('div', { class: 'card-sub' }, f.field ? h('code', null, f.field) : null, locLink('old', f.old), locLink('new', f.new),
        f.consumerAt ? h('span', { class: 'loc' }, `consumer ${f.consumerAt.file}${f.consumerAt.line ? ':' + f.consumerAt.line : ''}`) : null),
      body);
  }

  function jump(id) {
    state.tab = 'findings';
    const f = byId.get(id);
    if (f) { state.sev.add(f.severity); state.kinds.add(f.kind); }
    state.focus = { finding: id };
    render();
  }

  function findingsView() {
    const fs = visible();
    const consumers = [...new Set(data.consumers.map((c) => c.name))];
    const filters = h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Filter by text, rule or field…', value: state.q, 'aria-label': 'Filter findings', oninput: (e) => { state.q = e.target.value; renderList(); } }),
      ['schema', 'consumer', 'runtime'].map((k) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: state.kinds.has(k), onchange: () => { state.kinds.has(k) ? state.kinds.delete(k) : state.kinds.add(k); render(); } }), KIND_LABEL[k])),
      consumers.length ? h('select', { 'aria-label': 'Consumer', onchange: (e) => { state.consumer = e.target.value; render(); } }, h('option', { value: '' }, 'All consumers'), consumers.map((c) => h('option', { value: c, selected: state.consumer === c }, c))) : null,
      h('button', { class: 'link', onclick: () => { const all = visible().every((f) => state.open.has(f.id)); for (const f of visible()) all ? state.open.delete(f.id) : state.open.add(f.id); render(); } }, 'Expand / collapse all'));
    const list = h('div', { id: 'list' });
    const wrap = h('section', null, filters, list);
    fillList(list, fs);
    return wrap;
  }
  function renderList() {
    const list = document.getElementById('list');
    if (list) { list.replaceChildren(); fillList(list, visible()); }
  }
  function fillList(list, fs) {
    if (!fs.length) { list.append(h('p', { class: 'empty' }, data.findings.length ? 'No findings match the filters.' : 'No differences that affect compatibility.')); return; }
    const groups = new Map();
    for (const f of fs) {
      const k = f.operation ?? 'Contract-wide';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(f);
    }
    for (const [op, items] of groups) {
      const [method, ...rest] = op.split(' ');
      list.append(h('h3', { class: 'op' }, rest.length ? [h('span', { class: `m m-${method.toLowerCase()}` }, method), ' ', rest.join(' ').replace(/\{\}/g, '{…}')] : op, h('span', { class: 'muted small' }, ` ${items.length}`)));
      for (const f of items) list.append(findingCard(f));
    }
  }

  // ---------- diff
  function myers(a, b) {
    const n = a.length, m = b.length, max = n + m;
    if (n * m > 4e7) return null; // too big for the browser; caller falls back
    const v = new Int32Array(2 * max + 2);
    const trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[k - 1 + max] < v[k + 1 + max]) ? v[k + 1 + max] : v[k - 1 + max] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[k + max] = x;
        if (x >= n && y >= m) return backtrack(trace, a, b, d, max);
      }
    }
    return null;
  }
  function backtrack(trace, a, b, dEnd, max) {
    const ops = [];
    let x = a.length, y = b.length;
    for (let d = dEnd; d > 0; d--) {
      const v = trace[d];
      const k = x - y;
      const prevK = k === -d || (k !== d && v[k - 1 + max] < v[k + 1 + max]) ? k + 1 : k - 1;
      const prevX = v[prevK + max], prevY = prevX - prevK;
      while (x > prevX && y > prevY) { ops.push(['=', x - 1, y - 1]); x--; y--; }
      if (x === prevX) ops.push(['+', -1, y - 1]); else ops.push(['-', x - 1, -1]);
      x = prevX; y = prevY;
    }
    while (x > 0 && y > 0) { ops.push(['=', x - 1, y - 1]); x--; y--; }
    return ops.reverse();
  }

  function diffPairs() {
    const oldFiles = data.sources?.old ?? [];
    const newFiles = data.sources?.new ?? [];
    const oe = data.contracts.old.files?.[0];
    const ne = data.contracts.new.files?.[0];
    const pairs = [];
    const of0 = oldFiles.find((f) => f.path === oe);
    const nf0 = newFiles.find((f) => f.path === ne);
    if (of0 || nf0) pairs.push({ key: of0 && nf0 && of0.path !== nf0.path ? `${of0.path} → ${nf0.path}` : (nf0 ?? of0).path, old: of0, new: nf0 });
    const names = [...new Set([...oldFiles.map((f) => f.path), ...newFiles.map((f) => f.path)])].filter((n) => n !== oe && n !== ne);
    for (const n of names) pairs.push({ key: n, old: oldFiles.find((f) => f.path === n), new: newFiles.find((f) => f.path === n) });
    return pairs;
  }

  function diffView() {
    const pairs = diffPairs();
    if (!pairs.length) return h('p', { class: 'empty' }, 'This report was generated without contract sources (--no-sources).');
    if (state.file && !pairs.some((p) => p.key === state.file)) {
      const hit = pairs.find((p) => p.old?.path === state.file || p.new?.path === state.file);
      state.file = hit ? hit.key : null;
    }
    if (!state.file) state.file = pairs[0].key;
    const pair = pairs.find((p) => p.key === state.file);
    const of = pair.old;
    const nf = pair.new;
    const pick = pairs.length > 1 ? h('select', { 'aria-label': 'File', onchange: (e) => { state.file = e.target.value; state.focus = null; render(); } }, pairs.map((p) => h('option', { value: p.key, selected: p.key === state.file }, p.key))) : h('code', null, state.file);
    if ((of && of.text === null) || (nf && nf.text === null)) return h('p', { class: 'empty' }, 'File too large to embed.');
    const a = of ? of.text.split('\n') : [];
    const b = nf ? nf.text.split('\n') : [];
    // markers: line -> findings
    const marks = { old: new Map(), new: new Map() };
    for (const f of data.findings) for (const side of ['old', 'new']) {
      const l = f[side];
      const sf = side === 'old' ? of : nf;
      if (l && sf && l.file === sf.path && l.line) { if (!marks[side].has(l.line)) marks[side].set(l.line, []); marks[side].get(l.line).push(f); }
    }
    let ops = myers(a, b);
    if (!ops) ops = a.map((_, i) => ['=', i, i < b.length ? i : -1]);
    const onlyChanges = !!state.onlyChanges;
    const rows = [];
    const keep = new Set();
    ops.forEach((op, i) => { if (op[0] !== '=' || marks.old.has(op[1] + 1) || marks.new.has(op[2] + 1)) for (let j = Math.max(0, i - 3); j <= Math.min(ops.length - 1, i + 3); j++) keep.add(j); });
    let skipped = 0;
    const flush = () => { if (skipped) { rows.push(h('tr', { class: 'gap' }, h('td', { colspan: 6 }, `⋯ ${skipped} unchanged line(s)`))); skipped = 0; } };
    ops.forEach((op, i) => {
      if (onlyChanges && !keep.has(i)) { skipped++; return; }
      flush();
      const [t, ai, bi] = op;
      const ol = ai >= 0 ? ai + 1 : null, nl = bi >= 0 ? bi + 1 : null;
      const mk = (side, line) => {
        const fs = line ? marks[side].get(line) : null;
        if (!fs) return h('td', { class: 'mk' });
        const worst = SEV.find((s) => fs.some((f) => f.severity === s));
        return h('td', { class: 'mk' }, h('button', { class: `dot s-${worst}`, title: fs.map((f) => `${f.rule}: ${f.message}`).join('\n'), onclick: () => { for (const f of fs) state.open.add(f.id); jump(fs[0].id); } }, String(fs.length)));
      };
      const focused = state.focus && ((state.focus.side === 'old' && state.focus.line === ol) || (state.focus.side === 'new' && state.focus.line === nl));
      rows.push(h('tr', { class: `${t === '=' ? '' : t === '-' ? 'del' : 'add'} ${focused ? 'focus' : ''}`, id: focused ? 'focus-row' : undefined },
        mk('old', ol), h('td', { class: 'ln' }, ol ?? ''), h('td', { class: 'code' }, t === '+' ? '' : a[ai]),
        mk('new', nl), h('td', { class: 'ln' }, nl ?? ''), h('td', { class: 'code' }, t === '-' ? '' : b[bi])));
    });
    flush();
    return h('section', null,
      h('div', { class: 'filters' }, h('span', null, 'File '), pick, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: onlyChanges, onchange: () => { state.onlyChanges = !onlyChanges; render(); } }), 'Only changes and findings'),
        h('span', { class: 'muted small' }, 'Dots mark lines with findings; click one to open it.')),
      h('div', { class: 'diffwrap' }, h('table', { class: 'diff' }, h('colgroup', null, h('col', { class: 'c-mk' }), h('col', { class: 'c-ln' }), h('col', null), h('col', { class: 'c-mk' }), h('col', { class: 'c-ln' }), h('col', null)), h('thead', null, h('tr', null, h('th', { colspan: 3 }, `old · ${data.contracts.old.title ?? ''} ${data.contracts.old.version ?? ''}`), h('th', { colspan: 3 }, `new · ${data.contracts.new.title ?? ''} ${data.contracts.new.version ?? ''}`))), h('tbody', null, rows))));
  }

  // ---------- consumers
  function consumersView() {
    if (!data.consumers.length) return h('p', { class: 'empty' }, 'No consumer contracts were supplied. Add consumer files to see who is affected (docs/CONSUMERS.md).');
    return h('section', null, data.consumers.map((c) => {
      const fs = c.findings.map((id) => byId.get(id)).filter(Boolean);
      return h('article', { class: `card s-${c.worst === 'none' ? 'ok' : c.worst}` },
        h('div', { class: 'card-head static' }, h('span', { class: `sev s-${c.worst === 'none' ? 'ok' : c.worst}` }, c.worst === 'none' ? 'Unaffected' : SEV_LABEL[c.worst]), h('b', null, c.name), c.version ? h('span', { class: 'muted' }, ` v${c.version}`) : null, c.owner ? h('span', { class: 'tag' }, c.owner) : null, h('span', { class: 'muted small' }, c.file)),
        h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Interaction'), h('th', null, 'Request'), h('th', null, 'Assertions'), h('th', null, 'Findings'))),
          h('tbody', null, c.interactions.map((i) => {
            const mine = fs.filter((f) => f.affectedConsumers.some((a) => a.consumer === c.name && a.interaction === i.id));
            return h('tr', null, h('td', null, i.id), h('td', null, h('code', null, `${i.method} ${i.path}`)), h('td', null, String(i.assertions)),
              h('td', null, mine.length ? mine.map((f) => h('a', { href: '#', class: `chip s-${f.severity}`, title: f.message, onclick: (e) => { e.preventDefault(); state.open.add(f.id); state.consumer = ''; jump(f.id); } }, f.rule)) : h('span', { class: 'muted' }, 'none')));
          }))));
    }));
  }

  // ---------- runtime
  function runtimeView() {
    const r = data.runtime;
    const t = r.targets;
    const head = h('div', { class: 'card s-ok' }, h('div', { class: 'card-sub' },
      h('span', null, `Status: ${r.status}`), h('span', null, `Baseline ${t.baseline.url} (${t.baseline.environment})`), h('span', null, `Candidate ${t.candidate.url} (${t.candidate.environment})`),
      h('span', null, `Seed ${r.seed}`), h('span', null, `${r.requests} requests in ${r.durationMs} ms`), h('span', null, `Limits: ${r.limits.timeoutMs} ms/request, ${r.limits.maxRequests} requests, concurrency ${r.limits.concurrency}`)),
      r.skipped.length ? h('details', null, h('summary', null, `${r.skipped.length} case(s) skipped`), h('ul', null, r.skipped.map((s) => h('li', null, `${s.consumer} / ${s.interaction}: ${s.reason}`)))) : null);
    const rows = r.cases.map((c) => {
      const ev = c.evaluation;
      const failed = ev.errors.length ? 'error' : ev.regression ? 'regression' : ev.candidateChecks.some((x) => !x.ok) ? 'fails on both' : 'pass';
      const key = 'case-' + c.id;
      const open = state.open.has(key);
      const side = (label, s, checks) => h('div', { class: 'side' }, h('h4', null, label),
        s.request ? h('pre', null, `${s.request.method} ${s.request.url}\n${Object.entries(s.request.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}${s.request.body ? '\n\n' + s.request.body : ''}`) : null,
        s.error ? h('p', { class: 'err' }, `${s.error.code}: ${s.error.message}`) : null,
        s.response ? h('pre', null, `HTTP ${s.response.status} · ${s.response.durationMs} ms\n${Object.entries(s.response.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${pretty(s.response.body)}`) : null,
        checks.length ? checkList(checks) : null);
      return h('article', { class: `card s-${failed === 'regression' ? 'breaking' : failed === 'error' ? 'review' : failed === 'pass' ? 'ok' : 'info'}`, id: key },
        h('button', { class: 'card-head', 'aria-expanded': open ? 'true' : 'false', onclick: () => { open ? state.open.delete(key) : state.open.add(key); render(); } },
          h('span', { class: `sev s-${failed === 'regression' ? 'breaking' : failed === 'error' ? 'review' : failed === 'pass' ? 'ok' : 'info'}` }, failed),
          h('span', { class: 'rule' }, c.id), h('span', { class: 'msg' }, `${c.consumer} / ${c.interaction}`),
          c.generated ? h('span', { class: 'tag' }, c.variations.map((v) => `${v.input}=${typeof v.value === 'string' ? v.value : JSON.stringify(v.value)}`).join(', ')) : h('span', { class: 'tag' }, 'recorded'),
          h('span', { class: 'muted small' }, `${ev.status ? `${ev.status.baseline} / ${ev.status.candidate}` : ''}`)),
        open ? h('div', { class: 'more' },
          c.minimized ? h('p', null, h('b', null, 'Minimised failing input: '), c.minimized.variations.map((v) => `${v.input}=${JSON.stringify(v.value)}`).join(', ') || '(base request)', h('span', { class: 'muted small' }, ` after ${c.minimized.attempts} attempt(s)`)) : null,
          ev.shape.length ? h('p', null, h('b', null, 'Shape changes: '), ev.shape.map((s) => s.change === 'missing' ? `${s.path} missing` : `${s.path} ${s.before} → ${s.after}`).join('; ')) : null,
          [['baseline', ev.conformance.baseline], ['candidate', ev.conformance.candidate]].map(([k, v]) => v.length ? h('p', null, h('b', null, `${k} vs its contract: `), v.map((x) => x.message).join('; ')) : null),
          h('div', { class: 'sides' }, side('Baseline', c.baseline, ev.baselineChecks), side('Candidate', c.candidate, ev.candidateChecks))) : null);
    });
    return h('section', null, head, rows);
  }

  function checkList(checks) {
    const bad = checks.filter((x) => !x.ok);
    const ok = checks.filter((x) => x.ok);
    const shown = [...bad, ...ok.slice(0, Math.max(0, 6 - bad.length))];
    const rest = checks.length - shown.length;
    return h('ul', { class: 'checks' }, shown.map((x) => h('li', { class: x.ok ? 'ok' : 'bad' }, `${x.ok ? '✓' : '✗'} ${x.check}: ${x.message}`)), rest > 0 ? h('li', { class: 'muted' }, `+ ${rest} more passed`) : null);
  }

  // ---------- assumptions
  function assumptionsView() {
    const uniq = new Map();
    for (const f of data.findings) for (const a of f.assumptions ?? []) { if (!uniq.has(a)) uniq.set(a, []); uniq.get(a).push(f); }
    const review = data.findings.filter((f) => f.severity === 'review');
    const issues = ['old', 'new'].flatMap((s) => data.contracts[s].issues.map((i) => ({ ...i, side: s })));
    return h('section', { class: 'prose' },
      h('h3', null, 'Needs a human decision'),
      review.length ? h('ul', null, review.map((f) => h('li', null, h('a', { href: '#', onclick: (e) => { e.preventDefault(); state.open.add(f.id); jump(f.id); } }, f.rule), ` ${f.message}`))) : h('p', { class: 'muted' }, 'Nothing was ambiguous.'),
      h('h3', null, 'Assumptions behind these results'),
      uniq.size ? h('ul', null, [...uniq].map(([a, fs]) => h('li', null, a, h('span', { class: 'muted small' }, ` (${fs.length} finding${fs.length > 1 ? 's' : ''})`)))) : h('p', { class: 'muted' }, 'No rule-specific assumptions apply.'),
      h('h3', null, 'Contract validation'),
      issues.length ? h('ul', null, issues.map((i) => h('li', null, h('span', { class: `tag ${i.severity === 'error' ? 's-breaking' : 's-warning'}` }, i.severity), ` ${i.side}: ${i.message} `, h('span', { class: 'muted small' }, `${i.file}${i.line ? ':' + i.line : ''}`)))) : h('p', { class: 'muted' }, 'Both contracts passed structural validation.'),
      h('h3', null, 'What this report cannot tell you'),
      h('ul', null,
        h('li', null, 'Schema findings describe what the contracts allow. Behaviour that is not in either contract (business rules, rate limits, ordering, timing) is invisible to static comparison.'),
        h('li', null, 'Runtime findings only cover the cases that ran against the configured test services, with their test data.'),
        h('li', null, 'Consumer impact is only as complete as the consumer files: a consumer that reads a field without asserting it is not detected as affected.'),
        h('li', null, 'oneOf/anyOf variants are compared by position; regular-expression changes and if/then/else are flagged for review, not decided.')));
  }

  function fmt(v) { return v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v); }
  function pretty(s) { if (s === undefined) return ''; try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }

  function render() {
    const root = document.getElementById('app');
    const main = state.tab === 'diff' ? diffView() : state.tab === 'consumers' ? consumersView() : state.tab === 'runtime' ? runtimeView() : state.tab === 'assumptions' ? assumptionsView() : findingsView();
    root.replaceChildren(header(), stats(), tabs(), h('main', null, main),
      h('footer', null, `ContractLab ${data.tool.version} · report format v${data.reportVersion} · old ${data.contracts.old.sha256.slice(0, 12)} · new ${data.contracts.new.sha256.slice(0, 12)}`));
    const f = state.focus;
    if (f) {
      const el = f.finding ? document.getElementById('f-' + f.finding) : f.caseId ? document.getElementById('case-' + f.caseId) : document.getElementById('focus-row');
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
      if (f.finding || f.caseId) state.focus = null;
    }
  }
  if (data.summary.verdict === 'invalid') state.tab = 'assumptions';
  render();
}
