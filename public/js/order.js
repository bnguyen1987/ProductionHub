import { $, $$, esc, api, fileToPayload, setupDrop, parseInches, fmtIn, fmtNum, saveForm, loadForm, aiRead } from './common.js';
import { checkAll, estimateBlank, runHours, slitterCheck, SPEC_REV } from './ordercalc.js';

const STYLES = ['RSC', 'HSC', 'FOL', 'DST', 'Tube', 'Die Cut', 'Sheet', 'Other'];
const STYLE_LABEL = { Tube: 'Scored tube' };
const FLUTES = ['E', 'B', 'C', 'BC', 'A', 'SF'];
const EMPTY = { customer: '', part: '', spec: '', style: 'RSC', L: '', W: '', D: '', sheetW: '', sheetL: '', flute: 'C', grade: '', colors: '0', qty: '', up: '1', rule: '', handholes: '', upMode: 'piece', notes: '' };
let o, saved = [], listAll = false, lastVerdict = '';

export function render(view) {
  o = { ...EMPTY, ...(loadForm('order') || {}) };
  view.innerHTML = `
    <div class="page-head"><h1>New Order Checker</h1><p>Upload the customer's quote, RFQ or spec sheet. It reads the size, flute and colors, then checks each machine. Always confirm the numbers it pulled before quoting.</p></div>
    <div class="layout wide-left">
      <div class="stack">
        <section class="card">
          <h2><span class="n">1</span>Upload quote</h2>
          <label class="drop" id="oDrop">
            <input type="file" accept="application/pdf,image/*" aria-label="Upload quote">
            <div class="big">Drop a PDF or take a photo of the quote</div>
            <div class="hint">PDF up to about 3 MB, or a clear photo/screenshot</div>
          </label>
          <div id="oFile" class="preview hidden"></div>
          <div id="oAiMsg" style="margin-top:10px"></div>
        </section>
        <section class="card">
          <h2><span class="n">2</span>Order details <span class="hint" style="text-transform:none;letter-spacing:0;font-weight:500">check these</span></h2>
          <div class="row">
            <div class="field"><label>Customer</label><input type="text" data-f="customer"></div>
            <div class="field"><label>Part / design #</label><input type="text" data-f="part"></div>
            <div class="field"><label>Spec #</label><input type="text" data-f="spec" placeholder="if known"></div>
          </div>
          <div class="lbl" style="margin:2px 0 6px">Style</div>
          <div class="seg" id="oStyle" style="margin-bottom:12px">${STYLES.map((s) => `<button type="button" data-k="${s}">${STYLE_LABEL[s] || s}</button>`).join('')}</div>
          <div class="row" id="oBoxRow">
            <div class="field"><label>Box L (in)</label><input type="text" inputmode="decimal" data-f="L"></div>
            <div class="field"><label>Box W (in)</label><input type="text" inputmode="decimal" data-f="W"></div>
            <div class="field"><label>Box D (in)</label><input type="text" inputmode="decimal" data-f="D"></div>
          </div>
          <div class="row">
            <div class="field"><label>Sheet / blank width (in)</label><input type="text" inputmode="decimal" data-f="sheetW" placeholder="from quote"></div>
            <div class="field"><label>Sheet / blank length (in)</label><input type="text" inputmode="decimal" data-f="sheetL" placeholder="from quote"></div>
          </div>
          <div id="oEst"></div>
          <div class="lbl" style="margin:6px 0 6px">Flute</div>
          <div class="seg" id="oFlute" style="margin-bottom:12px">${FLUTES.map((f) => `<button type="button" data-k="${f}">${f === 'SF' ? 'Single face' : f}</button>`).join('')}</div>
          <div class="row">
            <div class="field"><label>Grade</label><input type="text" data-f="grade" placeholder="e.g. 200#, 32 ECT"></div>
            <div class="field"><label>Print colors</label><select data-f="colors">${[0, 1, 2, 3, 4].map((n) => `<option value="${n}">${n === 0 ? 'No print' : n}</option>`).join('')}</select></div>
            <div class="field"><label>Number up</label><input type="number" min="1" step="1" data-f="up"></div>
            <div class="field"><label>Quantity</label><input type="number" min="0" step="1" data-f="qty"></div>
          </div>
          <div id="oUpMode" class="hidden" style="margin:0 0 12px">
            <div class="lbl" style="margin:2px 0 6px">The sheet size above is</div>
            <div class="seg" id="oUpSeg"><button type="button" data-k="piece">One piece</button><button type="button" data-k="sheet">The whole sheet</button></div>
          </div>
          <div class="row">
            <div class="field"><label>Inches of rule (die)</label><input type="number" min="0" step="any" data-f="rule" placeholder="from die line, e.g. 866.82"></div>
            <div class="field"><label>Hand holes</label><select data-f="handholes"><option value="">No</option><option value="yes">Yes</option></select></div>
            <div class="field" style="flex:2"><label>Notes</label><input type="text" data-f="notes" placeholder="anything special"></div>
          </div>
          <div class="btn-row" style="margin-top:12px;align-items:center">
            <input type="text" id="oName" placeholder="Your name" aria-label="Your name" style="max-width:170px">
            <button class="btn" type="button" id="oSave">Save check</button>
            <button class="btn ghost" type="button" id="oReset">Start new order</button></div>
          <div id="oSaveMsg" style="margin-top:8px"></div>
        </section>
        <section class="card">
          <h2>Saved checks</h2>
          <input type="search" id="oFind" placeholder="Search customer, part # or Spec #" aria-label="Search saved checks" style="margin-bottom:8px">
          <div id="oList" class="lay-list"><div class="hint">Loading…</div></div>
        </section>
      </div>
      <div class="stack">
        <section class="card" id="oResult" aria-live="polite"></section>
      </div>
    </div>`;

  $$('[data-f]', view).forEach((el) => { el.value = o[el.dataset.f]; el.addEventListener('input', () => { o[el.dataset.f] = el.value; run(); }); });
  $$('#oStyle button').forEach((b) => b.addEventListener('click', () => { o.style = b.dataset.k; run(); }));
  $$('#oFlute button').forEach((b) => b.addEventListener('click', () => { o.flute = b.dataset.k; run(); }));
  $$('#oUpSeg button').forEach((b) => b.addEventListener('click', () => { o.upMode = b.dataset.k; run(); }));
  $('#oName').value = loadForm('order_name') || '';
  $('#oSave').addEventListener('click', saveCheck);
  $('#oFind').addEventListener('input', paintList);
  loadList();
  $('#oReset').addEventListener('click', () => { $('#oSaveMsg').innerHTML = ''; o = { ...EMPTY }; $$('[data-f]').forEach((el) => (el.value = o[el.dataset.f])); $('#oAiMsg').innerHTML = ''; $('#oFile').classList.add('hidden'); run(); });
  setupDrop($('#oDrop'), readQuote);
  run();
}

function run() {
  saveForm('order', o);
  $$('#oStyle button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === o.style)));
  $$('#oFlute button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === o.flute)));
  $('#oBoxRow').classList.toggle('hidden', o.style === 'Sheet');
  const upN = Math.max(1, parseInt(o.up, 10) || 1);
  $('#oUpMode').classList.toggle('hidden', upN < 2);
  $$('#oUpSeg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === (o.upMode || 'piece'))));

  const L = parseInches(o.L), W = parseInches(o.W), D = parseInches(o.D);
  let sheetW = parseInches(o.sheetW), sheetL = parseInches(o.sheetL);
  let estimated = false;
  const est = estimateBlank({ style: o.style, L, W, D });
  if (!(sheetW > 0 && sheetL > 0) && est) { sheetW = est.sheetW; sheetL = est.sheetL; estimated = true; }
  $('#oEst').innerHTML = estimated
    ? `<div class="alert warn" style="margin-bottom:10px">No sheet size given. Using an <b>estimated</b> ${o.style} blank of ${fmtIn(sheetW)} × ${fmtIn(sheetL)} (2L + 2W + 1¼" joint by D + flaps). Get the real blank size before quoting.</div>`
    : '';

  const box = $('#oResult');
  if (!(sheetW > 0 && sheetL > 0)) {
    lastVerdict = '';
    box.innerHTML = `<h2>Can we run it?</h2>${createdLine()}<p class="hint" style="margin:0">Upload a quote, or enter the sheet size (or box L × W × D for RSC/HSC/FOL).</p>`;
    return;
  }
  const up = Math.max(1, parseInt(o.up, 10) || 1), qty = Math.max(0, Math.floor(+o.qty || 0));
  const order = { sheetW, sheetL, upMode: o.upMode || 'piece', flute: o.flute, colors: +o.colors || 0, L: L > 0 ? L : 0, W: W > 0 ? W : 0, D: D > 0 ? D : 0, style: o.style, handholes: o.handholes === 'yes', up, qty, rule: Math.max(0, parseFloat(String(o.rule).replace(/,/g, '')) || 0) };
  const results = checkAll(order);
  const slit = slitterCheck(order.upMode === 'piece' && up > 1 ? { ...order, up: 1 } : order);
  const pass = results.filter((r) => r.status === 'pass');
  const warn = results.filter((r) => r.status === 'warn' && !r.printOnly); // print-only (EMBA/McKinley) can't finish the job
  const best = pass[0] || warn[0];
  const verdict = pass.length
    ? `<div class="alert ok"><b>Yes, it can run.</b> Best fit: ${esc(pass[0].machine.name)}${pass.length > 1 ? ` (${pass.length} machines qualify)` : ''}.</div>`
    : warn.length
      ? `<div class="alert warn"><b>Maybe.</b> ${warn.length} machine${warn.length > 1 ? 's' : ''} could run it with conditions. Read the notes below.</div>`
      : '<div class="alert err"><b>No.</b> None of the machines can run this as entered.</div>';

  lastVerdict = pass.length ? `Yes: ${pass[0].machine.name}` : warn.length ? `Maybe: ${warn.length} machine(s) with conditions` : 'No machine can run it';
  box.innerHTML = `<h2>Can we run it?</h2>
    ${createdLine()}
    ${verdict}
    ${slit ? `<div class="alert info" style="margin-top:10px"><b>Small order:</b> about ${fmtNum(slit.sqft)} sq ft, under 2,000 sq ft. Policy: run it on the slitter from stock sheets${slit.fits.length ? ` (${slit.fits.map((s) => `#${s.id} ${esc(s.name)}`).join(' or ')})` : ''}.${slit.under12 ? ' Anything under 12" goes to the bandsaw.' : slit.fits.length ? '' : ' Sheet is over the slitter limits (80" × 142").'} Check the Stock Sheet tab for a sheet to cut from.</div>` : ''}    <dl class="kv" style="margin:12px 0">
      <dt>${up > 1 && (o.upMode || 'piece') === 'piece' ? 'Piece (blank)' : 'Sheet'}</dt><dd>${fmtIn(sheetW)} × ${fmtIn(sheetL)}${up > 1 ? ` · ${up}-up` : ''}${estimated ? ' <span class="pill warn">estimated</span>' : ''}</dd>
      <dt>Flute / colors</dt><dd>${esc(o.flute || '–')} · ${+o.colors ? esc(o.colors) + ' color' : 'no print'}</dd>
      ${+o.qty ? `<dt>Quantity</dt><dd>${fmtNum(+o.qty)}</dd>` : ''}
      ${best && qty ? `<dt>Run time</dt><dd><b>${dur(runHours(best.machine, qty, up))}</b> on ${esc(best.machine.name)}</dd>` : ''}
    </dl>
    ${!qty ? '<p class="hint" style="margin:0 0 10px">Enter the quantity to see how long it will take to run.</p>' : ''}
    ${results.map((r) => {
      const m = r.machine;
      const isBest = r === best;
      const hrs = runHours(m, qty, up);
      return `<div class="mach ${r.status}">
        <div class="mach-head">
          <b>${esc(m.name)}</b>
          <span class="pill ${r.status === 'pass' ? 'ok' : r.status === 'warn' ? 'warn' : 'bad'}">${r.status === 'pass' ? 'Can run' : r.printOnly ? 'Print only' : r.status === 'warn' ? 'Check' : 'Cannot run'}</span>
          ${isBest ? '<span class="pill star">Best fit</span>' : ''}
          <span class="meta">#${m.id} · crew ${esc(m.crewTxt)}${m.speed ? ` · ${fmtNum(m.speed)}/hr${m.speedEst ? ' (est.)' : ''}` : ''} · setup ${m.setup} min</span>
        </div>
        ${hrs && r.status !== 'fail' ? `<div class="runtime">Run time: <b>${dur(hrs)}</b> <span class="hint">(${dur(m.setup / 60)} setup + ${dur(hrs - m.setup / 60)} running)</span>${hrs > 8 ? ` <span class="hint">≈ ${fmtNum(hrs / 8, 1)} shifts</span>` : ''}</div>` : ''}
        <ul>
          ${r.fails.map((t) => `<li class="bad">${esc(t)}</li>`).join('')}
          ${r.warns.map((t) => `<li class="warn">${esc(t)}</li>`).join('')}
          ${r.status !== 'fail' ? r.oks.map((t) => `<li>${esc(t)}</li>`).join('') : ''}
          ${r.status !== 'fail' ? `<li>${esc(m.notes)}</li>` : ''}
        </ul>
      </div>`;
    }).join('')}
    <p class="note" style="margin:12px 0 0">Checks sheet size, flute, print colors, panel sizes, inches of rule, number-up and machine minimums against the machine spec sheets (${SPEC_REV}). It does not check die board size, tooling on hand, or schedule capacity. Run time = quantity at the DPR standard speed plus standard setup. Setup times are estimates; shifts are counted as 8 hours.</p>`;
}

// who made this saved check (empty for a check that has not been saved)
const createdLine = () => (o.createdBy ? `<p class="hint" style="margin:0 0 8px">Created by ${esc(o.createdBy)}${o.updatedBy && o.updatedBy !== o.createdBy ? ` · last saved by ${esc(o.updatedBy)}` : ''}</p>` : '');

// 2.25 → "2 hr 15 min"
function dur(h) {
  const m = Math.max(1, Math.round(h * 60));
  const hh = Math.floor(m / 60), mm = m % 60;
  return hh ? `${hh} hr${mm ? ` ${mm} min` : ''}` : `${mm} min`;
}

async function readQuote(file) {
  const msg = $('#oAiMsg'), f = $('#oFile');
  f.classList.remove('hidden');
  f.innerHTML = `${file.type.startsWith('image/') ? `<img src="${URL.createObjectURL(file)}" alt="">` : ''}<div class="fname">${esc(file.name)}</div>`;
  msg.innerHTML = '<div class="alert info"><span class="spinner"></span> Reading the quote…</div>';
  try {
    const payload = await fileToPayload(file);
    const r = await aiRead('quote', payload);
    const num = (v) => (v === null || v === undefined || v === '' || !isFinite(+v) ? '' : String(+v));
    o = {
      ...EMPTY,
      customer: r.customer || '', part: r.part_or_design || '',
      style: STYLES.includes(r.style) ? r.style : (r.style ? 'Other' : 'RSC'), handholes: r.hand_holes ? 'yes' : '',
      L: num(r.box_length_in), W: num(r.box_width_in), D: num(r.box_depth_in),
      sheetW: num(r.sheet_width_in), sheetL: num(r.sheet_length_in),
      flute: FLUTES.includes(r.flute) ? r.flute : (r.flute === 'DW' ? 'BC' : 'C'),
      grade: r.grade || '', colors: String(Math.min(4, Math.max(0, parseInt(r.colors, 10) || 0))),
      qty: num(r.quantity), up: String(Math.max(1, parseInt(r.number_up, 10) || 1)), rule: num(r.rule_in), notes: r.notes || '',
    };
    $$('[data-f]').forEach((el) => (el.value = o[el.dataset.f]));
    run();
    const missing = [];
    if (!r.flute) missing.push('flute');
    if (!(r.sheet_width_in && r.sheet_length_in)) missing.push('sheet size');
    msg.innerHTML = `<div class="alert ${missing.length ? 'warn' : 'ok'}">Read the quote.${missing.length ? ` Could not find: ${missing.join(', ')}. Fill those in below.` : ' Check the details below.'}</div>`;
  } catch (e) {
    msg.innerHTML = `<div class="alert err">${esc(e.message)}</div>`;
  }
}

// ---- saved checks ----
async function saveCheck() {
  const msg = $('#oSaveMsg'), name = $('#oName').value.trim();
  if (!name) { msg.innerHTML = '<div class="alert warn">Type your name first.</div>'; $('#oName').focus(); return; }
  if (!o.customer && !o.part && !o.spec) { msg.innerHTML = '<div class="alert warn">Add a customer, part # or Spec # first.</div>'; return; }
  saveForm('order_name', name);
  if (!o.id) o.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  msg.innerHTML = '<div class="alert info"><span class="spinner"></span> Saving…</div>';
  try {
    const r = await api('/api/orders?id=' + encodeURIComponent(o.id), { method: 'PUT', body: JSON.stringify({ ...o, verdict: lastVerdict, updatedBy: name }) });
    o.createdBy = r.check.createdBy; o.updatedBy = r.check.updatedBy;
    run();
    msg.innerHTML = '<div class="alert ok">Saved. Anyone can open it from Saved checks.</div>';
    loadList();
  } catch (e) { msg.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}
async function loadList() {
  try { saved = (await api('/api/orders')).checks || []; } catch (e) { const b = $('#oList'); if (b) b.innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; return; }
  paintList();
}
function paintList() {
  const box = $('#oList'); if (!box) return;
  const q = $('#oFind').value.trim().toLowerCase().replace(/^(spec|part)\s*#?\s*|^#\s*/, '');
  const rows = saved.filter((x) => !q || [x.spec, x.part, x.customer].join(' ').toLowerCase().includes(q));
  if (!rows.length) { box.innerHTML = `<div class="hint">${saved.length ? 'Nothing matches.' : 'No saved checks yet.'}</div>`; return; }
  const SHOW = 3, cut = !q && !listAll && rows.length > SHOW;
  box.innerHTML = rows.slice(0, cut ? SHOW : 100).map((x) => `<div class="lay-item">
      <div><b>${x.spec ? 'Spec # ' + esc(x.spec) + ' · ' : ''}${esc(x.customer || 'No customer')}</b>
        <div class="hint">${[x.part && 'Part # ' + x.part, x.style, x.verdict].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="hint">${x.createdBy && x.createdBy !== x.updatedBy ? `Created by ${esc(x.createdBy)} · last saved by ` : x.createdBy ? 'Created by ' : ''}${esc(x.updatedBy || '')}${x.updatedAt ? ' · ' + new Date(x.updatedAt).toLocaleDateString() : ''}</div></div>
      <div class="btn-row"><button type="button" class="btn small" data-oopen="${esc(x.id)}">Open</button><button type="button" class="btn small ghost danger" data-orm="${esc(x.id)}" aria-label="Delete">✕</button></div>
    </div>`).join('') + (cut ? `<button type="button" class="btn small ghost" id="oListAll" style="margin-top:6px">Show all ${rows.length} saved checks</button>`
      : !q && listAll && rows.length > SHOW ? `<button type="button" class="btn small ghost" id="oListAll" style="margin-top:6px">Show only the last ${SHOW}</button>` : '');
  if ($('#oListAll')) $('#oListAll').onclick = () => { listAll = !listAll; paintList(); };
  $$('[data-oopen]', box).forEach((b) => b.onclick = async () => {
    try {
      const { check } = await api('/api/orders?id=' + encodeURIComponent(b.dataset.oopen));
      o = { ...EMPTY, ...check };
      $$('[data-f]').forEach((el) => (el.value = o[el.dataset.f] ?? ''));
      $('#oAiMsg').innerHTML = ''; $('#oFile').classList.add('hidden');
      run();
      $('#oSaveMsg').innerHTML = `<div class="alert info">Opened ${esc(o.customer || 'the check')}. Save again to update it.</div>`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { alert(e.message); }
  });
  $$('[data-orm]', box).forEach((b) => b.onclick = async () => {
    if (!confirm('Delete this saved check?')) return;
    try { await api('/api/orders?id=' + encodeURIComponent(b.dataset.orm), { method: 'DELETE' }); if (o.id === b.dataset.orm) { delete o.id; delete o.createdBy; delete o.updatedBy; } loadList(); } catch (e) { alert(e.message); }
  });
}
