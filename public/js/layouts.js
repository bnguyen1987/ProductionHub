// Print Layouts: upload an old print layout / spec sheet, the AI reads it, and the page redraws it as a clean new spec sheet.
// Draft stays in this browser (localStorage). Saved layouts go to /api/layouts so anyone can open and reprint them.
import { $, $$, esc, api, fileToPayload, parseInches, fmtIn, saveForm, loadForm, getCode } from './common.js';
import { openPrint } from './printkit.js';
import { pageCanvas } from './dieline.js';

const today = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };
const EMPTY = () => ({
  id: '', customer: '', shipTo: '', fileNo: '', specNo: '', plateNo: '', design: '', ident: '', style: '', size: '', board: '',
  joint: '', slots: '', flapEnds: '', mm: '', dieCut: '', dieW: '', dieL: '', upL: '1', upW: '1', sheetW: '', sheetL: '', leadEdge: 'top', dieBoxDims: '', dieNo: '', dieImg: '', plateSizes: '', blankW: '', blankL: '', print: '', routing: '', view: 'Outside', widthPanels: '', lengthPanels: '',
  printPanels: [], plates: [], notes: '', changes: '', detailTexts: [], details: [], detailLogos: true, origDate: '', revDate: today(), sales: '', designer: '', approved: '', orig: null,
});
const INFO = [
  ['customer', 'Customer'], ['shipTo', 'Ship to'], ['fileNo', 'File #'], ['specNo', 'Spec #'], ['plateNo', 'Plate #'],
  ['style', 'Style'], ['size', 'Size (L × W × D)'],
  ['board', 'Board / flute'], ['print', 'Print / ink'], ['routing', 'Routing'], ['revDate', 'Revision date'],
];
// ---- GCMI flexo ink colors (screen colors are close matches only: check the printed GCMI guide) ----
// [number, color group, name, screen color]. Most are from published screen matches of the GCMI Flexo Color Guide (Edition X);
// the rest are matched from GCMI-to-PMS charts or estimated, so treat them all as a guide.
const INK_GROUPS = ['Yellow', 'Orange', 'Red', 'Purple', 'Blue', 'Green', 'Brown'];
const GCMI = [
  ['13', 'Yellow', 'Yellow', '#F6D13A'], ['10', 'Yellow', 'Warm yellow', '#F7BB29'], ['103', 'Yellow', 'Yellow orange', '#F5A01D'],
  ['11', 'Orange', 'Orange yellow', '#F28F1C'], ['80', 'Orange', 'Orange red', '#DF5B39'], ['81', 'Orange', 'Orange', '#E9602B'], ['2081', 'Orange', 'Burnt orange', '#A9431E'],
  ['74', 'Red', 'Rubine red', '#C5004A'], ['75', 'Red', 'Red', '#B84441'], ['76', 'Red', 'Maroon', '#A6093D'], ['77', 'Red', 'Dark red', '#A6192E'], ['78', 'Red', 'Bluish red', '#C14C56'], ['82', 'Red', 'Red', '#C8102E'],
  ['40', 'Purple', 'Violet', '#4B2A6B'], ['49', 'Purple', 'Burgundy', '#784158'], ['609', 'Purple', 'Purple', '#8E2C8A'],
  ['30', 'Blue', 'Dark blue', '#394E70'], ['31', 'Blue', 'Blue', '#195D9A'], ['32', 'Blue', 'Dark blue', '#105080'], ['33', 'Blue', 'Process blue', '#0077C0'], ['34', 'Blue', 'Reflex blue', '#1D3A8A'],
  ['38', 'Blue', 'Medium blue', '#2C5AA0'], ['39', 'Blue', 'Navy blue', '#334E77'], ['300', 'Blue', 'Deep blue', '#0B3F75'], ['387', 'Blue', 'Teal', '#008C95'], ['388', 'Blue', 'Light blue', '#26A8C0'],
  ['20', 'Green', 'Green', '#297748'], ['21', 'Green', 'Gray green', '#416F52'], ['22', 'Green', 'Dark green', '#2E6B47'], ['24', 'Green', 'Hunter green', '#35624B'], ['25', 'Green', 'Green', '#25794B'], ['29', 'Green', 'Light green', '#5E9A3A'], ['3213', 'Green', 'Bright green', '#007A33'],
  ['50', 'Brown', 'Brown', '#91573E'],
].sort((a, b) => INK_GROUPS.indexOf(a[1]) - INK_GROUPS.indexOf(b[1]) || +a[0] - +b[0]);
const gcmiOf = (code) => GCMI.find((x) => x[0] === String(code || '').trim()) || null;
// common PMS (Pantone) colors, screen matches, so a typed "PMS 286" fills in its color
const PMS = { '021': '#FE5000', '032': '#EF3340', '072': '#10069F', '109': '#FFD100', '116': '#FFCD00', '123': '#FFC72C', '151': '#FF8200', '165': '#FF6720', '185': '#E4002B', '186': '#C8102E',
  '199': '#D50032', '201': '#9D2235', '268': '#582C83', '280': '#012169', '281': '#00205B', '285': '#0072CE', '286': '#0033A0', '287': '#003087', '288': '#002D72', '293': '#003DA5', '294': '#002F6C',
  '300': '#005EB8', '301': '#004B87', '342': '#006747', '347': '#009A44', '348': '#00843D', '355': '#009639', '356': '#007A33', '361': '#43B02A', '368': '#78BE20', '469': '#693F23',
  '485': '#DA291C', '1795': '#D22630', '2685': '#330072', '2945': '#004C97', '3005': '#0077C8', '3425': '#006341', '4625': '#4F2C1D', '877': '#8A8D8F', '7406': '#F1C400', '7409': '#F0B323',
  'REFLEX BLUE': '#001489', 'PROCESS BLUE': '#0085CA', 'YELLOW': '#FEDD00', 'RED 032': '#EF3340', 'WARM RED': '#F9423A', 'RUBINE RED': '#CE0058', 'GREEN': '#00AB84', 'PURPLE': '#BB29BB', 'ORANGE 021': '#FE5000', 'COOL GRAY 11': '#53565A', 'BLACK': '#2D2926' };
function pmsHex(name) {
  const t = String(name || '').toUpperCase().replace(/PANTONE|PMS|\b[CU]\b|#/g, ' ').replace(/\s+/g, ' ').trim();
  return PMS[t] || PMS[t.replace(/^0+(?=\d{3})/, '')] || (/^\d{2}$/.test(t) && PMS['0' + t]) || '';
}
// a custom ink (PMS or anything typed) is kept as "#rrggbb|name"
const customInk = (v) => { const m = String(v || '').match(/^(#[0-9a-f]{6})\|(.*)$/i); return m ? ['c' + m[1].slice(1).toLowerCase(), 'Custom', m[2] || m[1], m[1]] : null; };
// a color word (from the AI or the Print box) → the usual GCMI number for it
const INK_WORDS = [[/reflex/i, '34'], [/process\s*blue/i, '33'], [/navy/i, '39'], [/teal/i, '387'], [/light\s*blue/i, '388'], [/blue/i, '31'], [/maroon|burgundy/i, '76'], [/red/i, '82'],
  [/orange/i, '81'], [/yellow/i, '13'], [/purple|violet/i, '609'], [/hunter|dark\s*green/i, '24'], [/green/i, '25'], [/brown/i, '50']];
function inkCode(v) {
  const t = String(v || '').trim(); if (!t) return '';
  if (/PMS|pantone/i.test(t)) { const h = pmsHex(t); return `${h || '#808080'}|${t.replace(/pantone/i, 'PMS').slice(0, 30)}`; } // an unknown PMS shows gray with its name: pick its color
  if (/black|blk|\bk\b/i.test(t) && !/blue|red|green/i.test(t)) return 'black';
  const m = t.match(/(?:GCMI\s*#?\s*|^|[\s-])(\d{2,4})\b/i); if (m && gcmiOf(m[1])) return m[1];
  const w = INK_WORDS.find(([re]) => re.test(t)); return w ? w[1] : '';
}
// the ink one print item is drawn in: its own pick, else (for a 1-color job) the color in the Print box; null = black
function plateInk(d, p) {
  if (p.ink === 'black') return null;
  if (p.ink) return customInk(p.ink) || gcmiOf(p.ink);
  const pr = String(d.print || '');
  if (!/^\s*1\s*(?:-?\s*colou?r|c\b)/i.test(pr) && !/GCMI/i.test(pr)) return null;
  return gcmiOf(inkCode(pr.replace(/^\s*1\s*(?:-?\s*colou?rs?|c\b)/i, '')));
}
// one hidden filter per ink used on the sheet: black in a logo becomes the ink, white turns see-through
function inkDefs(d) {
  const used = new Map(); (d.plates || []).forEach((p) => { const k = plateInk(d, p); if (k) used.set(k[0], k[3]); });
  if (!used.size) return '';
  const row = (c) => `${((1 - c) * 0.299).toFixed(3)} ${((1 - c) * 0.587).toFixed(3)} ${((1 - c) * 0.114).toFixed(3)} 0 ${c.toFixed(3)}`;
  return `<svg class="ls-inkdefs" width="0" height="0" aria-hidden="true">${[...used].map(([k, h]) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    return `<filter id="gwInk${k}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${row(r)}  ${row(g)}  ${row(b)}  -0.6 -0.6 -0.6 1.75 0"/></filter>`; }).join('')}</svg>`; /* white turns see-through too */
}
// two library plates are the same when the customer, picture, words and size all match
const libKey = (x) => [String(x.customer || '').trim().toLowerCase(), x.kind || 'plate', x.img || '', String(x.text || '').trim(), pin(x.width) || '', pin(x.plen) || ''].join('|');
// the inks picked on the prints, in order: [name, color] (black counts once a print is set to Black)
function inksUsed(d) {
  const seen = new Map();
  (d.plates || []).forEach((p) => {
    if (p.kind === 'hole' || !p.ink) return;
    const k = plateInk(d, p), name = !k ? 'Black' : k[1] === 'Custom' ? k[2] : `GCMI ${k[0]} ${k[1]}`; // on the sheet just the color: GCMI 34 Blue
    if (!seen.has(name)) seen.set(name, k ? k[3] : '#111');
  });
  return [...seen];
}
// class + style for an inked item (text fill, BMC ring, logo filter)
const inkCls = (d, p) => (plateInk(d, p) ? ' ik' : '');
const inkSty = (d, p) => { const k = plateInk(d, p); return k ? ` style="--ink:${k[3]};--inkf:url(#gwInk${k[0]})"` : ''; };
const inkOptions = (cur, customs = []) => `<option value="">Auto${'\u00a0'}(Print box)</option><option value="black"${cur === 'black' ? ' selected' : ''}>Black</option>${customs.length ? `<optgroup label="Custom / PMS">${customs.map((c) => `<option value="${esc(c)}"${cur === c ? ' selected' : ''}>${esc(customInk(c)[2])}</option>`).join('')}</optgroup>` : ''}<option value="+custom">+ Custom / PMS color…</option>${INK_GROUPS.map((g) => `<optgroup label="${g}">${GCMI.filter((x) => x[1] === g).map(([n, gp, nm]) => `<option value="${n}"${cur === n ? ' selected' : ''}>GCMI ${n} ${gp}${nm.toLowerCase() !== gp.toLowerCase() ? ` (${nm.toLowerCase()})` : ''}</option>`).join('')}</optgroup>`).join('')}`;
// Fields compared by "Add my edits"
const TRACK = [['style', 'Style'], ['size', 'Size'], ['board', 'Board'], ['blankW', 'Blank width'], ['blankL', 'Blank length'], ['print', 'Print'], ['routing', 'Routing'], ['widthPanels', 'Panel scores'], ['lengthPanels', 'Length scores']];

let listAll = false; // Saved layouts: false = only the last 3
let L, view, saved = [], ro = null, sel = -1, undo = null, dragged = false;
let origFiles = []; // the scan(s) just read, kept in memory until the layout is saved (then stored with it)
// Undo history: a snapshot after each change (quick changes in a row, like typing, count as one step).
let hist = [], histLock = false, histT = 0, histTyping = false;
// Pictures are kept once in a pool and the history holds a short tag for each, so 40 undo steps stay small.
const imgPool = [];
const slim = (o) => JSON.stringify(o, (k, v) => {
  if (typeof v !== 'string' || v.length < 500 || !v.startsWith('data:image/')) return v;
  let i = imgPool.indexOf(v);
  if (i < 0) i = imgPool.push(v) - 1;
  return '\u0001img' + i;
});
const fat = (j) => JSON.parse(j, (k, v) => (typeof v === 'string' && v.startsWith('\u0001img') ? imgPool[+v.slice(4)] || '' : v));
// Draft save: right away for a plain sheet; a sheet with pictures (a few hundred KB) is saved once typing pauses.
let draftT = 0;
function flushDraft() { if (draftT) { clearTimeout(draftT); draftT = 0; saveForm('layout', L); } }
function saveDraft() {
  const heavy = L.plates.some((p) => p.img) || (L.details || []).length || !!L.dieImg;
  if (!heavy) { if (draftT) { clearTimeout(draftT); draftT = 0; } saveForm('layout', L); return; }
  clearTimeout(draftT);
  draftT = setTimeout(() => { draftT = 0; saveForm('layout', L); }, 250);
}
const onHide = () => flushDraft();
function snap() {
  if (histLock) return;
  const j = slim({ ...L, orig: undefined });
  if (hist.length && hist[hist.length - 1] === j) return;
  const now = Date.now();
  // typing in a box: keystrokes close together count as one step. Button presses and drags are always their own step.
  if (histTyping && hist.length > 1 && now - histT < 700) hist[hist.length - 1] = j; else hist.push(j);
  histT = histTyping ? now : 0;
  histTyping = false;
  if (hist.length > 40) hist.shift();
  const b = $('#lUndoAll'); if (b) b.disabled = hist.length < 2;
}
function undoLast() {
  if (hist.length < 2) return;
  hist.pop();
  const prev = fat(hist[hist.length - 1]);
  histLock = true;
  L = { ...EMPTY(), ...prev, orig: L.orig };
  sel = -1; undo = null;
  fill();
  histLock = false;
  histT = 0;
  const b = $('#lUndoAll'); if (b) b.disabled = hist.length < 2;
}

// ---- inches ----
const BMC_IN = 2, TEXT_IN = 0.5; // plant sizes: a BMC stamp is 2" round, printed text is about 1/2" tall
const pin = (s) => parseInches(String(s ?? '').replace(/["”]/g, '').trim());
const f = (x) => fmtIn(x, '');
// Plant style: inches:sixteenths (10:05 = 10 5/16"). Used on the sheet unless "fractions" is picked.
const c16 = (x) => { if (!isFinite(x)) return '–'; let w = Math.floor(x + 1e-9), n = Math.round((x - w) * 16); if (n === 16) { w++; n = 0; } return `${w}:${String(n).padStart(2, '0')}`; };
const fmtFor = (d) => (d && d.units === 'frac' ? { f: (x) => fmtIn(x, ''), q: (x) => fmtIn(x, '"') } : { f: c16, q: c16 });
const fx = (x) => (Math.abs(x * 16 - Math.round(x * 16)) < 0.02 ? f(x) : String(+x.toFixed(3)));
const show = (s) => { const v = pin(s); return isFinite(v) ? f(v) : String(s ?? '').trim(); };
const list = (s) => String(s || '').split(/[,|;]/).map((x) => x.trim()).filter(Boolean);
const nums = (s) => list(s).map(pin).filter((v) => isFinite(v) && v > 0);
const sum = (a) => a.reduce((t, v) => t + v, 0);
const near = (a, b) => Math.abs(a - b) < 1 / 32;
// one side's measurement taken off the sheet for this item (left / right / top / bottom)
const hidSide = (p, k) => String(p.hideSides || '').split(',').includes(k);
const SIZE_PX = { XS: 6, S: 8, M: 11, L: 15 };
const clampFs = (v) => Math.max(4, Math.min(40, Math.round(+v * 2) / 2));
// font size of a text item: typed size wins, else the old Small/Medium/Large preset
const TEXT_SIZES = [['0.5', '1/2"'], ['1', '1"'], ['1.5', '1 1/2"'], ['2', '2"']]; // band type letter heights
const textIn = (p) => (['0.5', '1', '1.5', '2'].includes(String(p.tin)) ? +p.tin : TEXT_IN);
const textFs = (p) => (+p.fsz > 0 ? clampFs(p.fsz) : clampFs((SIZE_PX[p.size] || 11) * Math.sqrt(textIn(p) / TEXT_IN))); // taller letters draw bigger
const autoFs = {}; // last auto-fit size of each plate, so A+/A- can start from it
// Which way the copy runs: 0 upright, 90 sideways reading top to bottom, 180 upside down, 270 sideways reading bottom to top.
// Older saves only have "flip" (= upside down).
// AI answer → turn (falls back to the older upside_down flag)
const turnOf = (x) => ([90, 180, 270].includes(+x?.turn) ? { turn: +x.turn, flip: false } : { turn: 0, flip: !!x?.upside_down });
// Height ÷ width of each logo picture (loaded once, then the sheet is redrawn so plates can size to it)
const imgRatio = new Map();
function ratioOf(src) {
  if (!src) return 0;
  if (imgRatio.has(src)) return imgRatio.get(src);
  imgRatio.set(src, 0);
  const im = new Image();
  im.onload = () => { imgRatio.set(src, im.naturalWidth ? im.naturalHeight / im.naturalWidth : 0); const el = document.getElementById('lSheet'); if (el && el.isConnected) el.innerHTML = sheetHtml(L, sel); };
  im.src = src;
  return 0;
}
// Width and Length both typed = the real plate size, so the logo fills it (unless "Keep logo shape" is on)
const fillLogo = (p) => !!p.img && !p.keepShape && pin(p.width) > 0 && pin(p.plen) > 0;
// How the manufacturer's joint is closed: glue (default), stitch or tape
const jointName = (d) => (d.joint === 'stitch' ? 'STITCH' : d.joint === 'tape' ? 'TAPE' : 'GLUE');
// Height of each item as a share of its panel's height (from the last drawing), for the Top / Bottom spaces
const itemHs = {};
// Inches typed in the space boxes: 3:05 (plant style), 3 5/16, 3.31
const inOf = (v) => { const t = String(v ?? '').trim(), c = t.match(/^(\d+):(\d{1,2})$/); return c ? +c[1] + +c[2] / 16 : pin(t); };
// Space around the selected item, in inches: left / right to the scores of its length panel, top / bottom to its width panel's scores
// die-cut with the printed sheet hidden: the Space boxes work on the die-cut box (its scores), like the picture
const boxOnly = () => dieOn() && L.dieHideSheet === 'yes';
function withBox(idx, fn) {
  const keep = L, bv = boxView(keep), q = bv.plates[idx];
  if (!q || !(q.panel >= 1)) return null;
  L = bv; try { return fn(q, bv); } finally { L = keep; }
}
function spaces(p, idx = sel) {
  if (boxOnly() && p === L.plates[idx]) {
    const sh = itemHs[idx], g0 = dieGeom(); // the item's height share of the sheet → of its box panel
    return withBox(idx, (q, bv) => { const rIn = nums(bv.widthPanels)[q.panel - 1]; const o = spacesRaw(q, idx, sh >= 0 && rIn > 0 ? Math.min(0.98, (sh * g0.sW) / rIn) : undefined); return o; }) || {};
  }
  return spacesRaw(p, idx);
}
function spacesRaw(p, idx = sel, hsOver) {
  const g = geom(), sp = span(p, g), rowIn = g.rows[p.panel - 1], out = {};
  if (sp) {
    let k = g.scores.findIndex((x, j) => j < g.scores.length - 1 && sp[0] >= x - 1e-6 && sp[0] < g.scores[j + 1] - 1e-6);
    if (k < 0) k = sp[0] < 0 ? 0 : g.scores.length - 2;
    if (k >= 0 && g.scores.length > 1) { out.k = k; out.left = sp[0] - g.scores[k]; out.right = g.scores[k + 1] - sp[1]; out.w = sp[1] - sp[0]; }
  }
  // a BMC is a true 2" circle; text is about 1/2" tall; a plate / hand hole with a Length typed uses that Length
  const plIn = pin(p.plen), hs = rowIn > 0 && p.kind === 'bmc' ? BMC_IN / rowIn : rowIn > 0 && p.kind === 'text' ? Math.min(textIn(p) / rowIn, 0.98) : rowIn > 0 && hasW(p) && plIn > 0 ? Math.min(plIn / rowIn, 0.98) : hsOver !== undefined ? hsOver : itemHs[idx];
  if (rowIn > 0 && hs >= 0) { const dy = Math.max(-0.5, Math.min(0.5, +p.dy || 0)); out.rowIn = rowIn; out.hs = hs; out.top = (0.5 + dy - hs / 2) * rowIn; out.bottom = (0.5 - dy - hs / 2) * rowIn; }
  return out;
}
// a short note at the bottom of the screen (e.g. "Copied to 3 matching items.")
function flashMsg(text) {
  let el = document.getElementById('layToast');
  if (!el) { el = document.createElement('div'); el.id = 'layToast'; el.className = 'lay-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = text; el.classList.add('on');
  clearTimeout(flashMsg.t); flashMsg.t = setTimeout(() => el.classList.remove('on'), 2600);
}
// ---- copy to matching: the same plate (same logo or same copy), hand hole or BMC elsewhere on the sheet ----
const normTxt = (t) => String(t || '').replace(/\s+/g, ' ').trim().toUpperCase();
function matchesOf(i) {
  const a = L.plates[i]; if (!a) return [];
  return L.plates.map((b, j) => j).filter((j) => {
    const b = L.plates[j]; if (j === i || b.kind !== a.kind) return false;
    if (a.kind === 'hole' || a.kind === 'bmc') return true;
    return a.img ? b.img === a.img : !b.img && normTxt(a.text) && normTxt(b.text) === normTxt(a.text);
  });
}
// Size, turn and look are copied; each copy keeps its own panel. Up/down: the same distance from the top score.
// Left/right: centred if the original is centred in its panel, else the same distance from the left score.
function copyToMatching(i) {
  const a = L.plates[i], js = matchesOf(i); if (!a || !js.length) return 0;
  const sa = spaces(a, i), centred = sa.left != null && Math.abs(sa.left - sa.right) <= 1 / 16 + 1e-6;
  const keys = ['width', 'plen', 'turn', 'flip', 'fsz', 'ta', 'keepShape', 'nosize', 'nodim', 'hideSides', 'hole'];
  js.forEach((j) => {
    const b = L.plates[j];
    keys.forEach((k) => { if (a[k] === undefined) delete b[k]; else b[k] = a[k]; });
    if (geom().rows[b.panel - 1] === geom().rows[a.panel - 1] || !(sa.top >= 0)) b.dy = a.dy; else setSpace(b, 'top', sa.top, j);
    const sb = spaces(b, j);
    if (sb.left != null) setSpace(b, 'left', centred ? Math.floor(((sb.left + sb.right) / 2) * 16 + 1e-6) / 16 : sa.left, j);
  });
  return js.length;
}
function setSpace(p, side, v, idx = sel) {
  if (boxOnly() && p === L.plates[idx]) {
    const g0 = dieGeom(), sh = itemHs[idx];
    const ok = withBox(idx, (q, bv) => {
      const rows = nums(bv.widthPanels), rIn = rows[q.panel - 1];
      const done = setSpaceRaw(q, side, v, idx, spacesRaw(q, idx, sh >= 0 && rIn > 0 ? Math.min(0.98, (sh * g0.sW) / rIn) : undefined));
      if (!done) return false;
      // back onto the sheet, past the trim
      const top = rows.slice(0, q.panel - 1).reduce((a, b) => a + b, 0), cy = g0.trimW + top + rIn * (0.5 + (+q.dy || 0));
      if (isFinite(pin(q.start))) p.start = f(Math.round((pin(q.start) + g0.trimL) * 16) / 16);
      p.dy = Math.round(Math.max(-0.5, Math.min(0.5, cy / g0.sW - 0.5)) * 10000) / 10000;
      return true;
    });
    return !!ok;
  }
  return setSpaceRaw(p, side, v, idx);
}
function setSpaceRaw(p, side, v, idx = sel, spIn) {
  const sp = spIn || spacesRaw(p, idx), g = geom();
  if (!isFinite(v) || v < 0) return false;
  if ((side === 'left' || side === 'right') && sp.k != null) {
    const st = side === 'left' ? g.scores[sp.k] + v : g.scores[sp.k + 1] - v - sp.w;
    p.start = f(Math.round(Math.max(0, st) * 16) / 16);
  } else if ((side === 'top' || side === 'bottom') && sp.rowIn > 0) {
    const dy = side === 'top' ? v / sp.rowIn + sp.hs / 2 - 0.5 : 0.5 - v / sp.rowIn - sp.hs / 2;
    p.dy = Math.round(Math.max(-0.5, Math.min(0.5, dy)) * 10000) / 10000;
  } else return false;
  return true;
}


// plates and hand holes both have a typed Width and Length
const hasW = (p) => p.kind === 'plate' || p.kind === 'hole';
const isHinge = (p) => p.kind === 'hole' && p.hole === 'hinge';
// Stretch a logo to fill its plate box (Width x Length); only a huge stretch (e.g. a wide logo
// turned sideways into a tall box) smears it, so then it keeps its own shape
const fitsShape = (ir, w, h) => { if (!ir || !(w > 0) || !(h > 0)) return false; const k = (h / w) / ir; return k > 0.25 && k < 4; /* up to 4x fills the plate; more (e.g. a wrong Turn) would smear it */ };
// ---- die-cut sheets: the sheet becomes the layout's one panel, so every distance is from the sheet edges ----
const dieOn = (d = L) => d.dieCut === 'on';
function dieGeom(d = L) {
  const dW = pin(d.dieW), dL = pin(d.dieL), uL = Math.max(1, Math.min(12, parseInt(d.upL, 10) || 1)), uW = Math.max(1, Math.min(12, parseInt(d.upW, 10) || 1));
  const sW = pin(d.sheetW), sL = pin(d.sheetL);
  const ok = dW > 0 && dL > 0 && sW > 0 && sL > 0;
  return { ok, dW, dL, uL, uW, sW, sL, trimL: ok ? (sL - uL * dL) / 2 : 0, trimW: ok ? (sW - uW * dW) / 2 : 0 };
}
// sheet = the dies plus 1" overall (1/2" each side)
function autoSheet() {
  const g = dieGeom(); if (!(g.dW > 0 && g.dL > 0)) return false;
  L.sheetW = fx(g.uW * g.dW + 1); L.sheetL = fx(g.uL * g.dL + 1); return true;
}
// keep the layout's panels = the sheet while die-cut is on (the box's own panels are kept aside)
function syncDiePanels() {
  if (!dieOn()) return;
  const g = dieGeom();
  if (g.sW > 0) L.widthPanels = fx(g.sW);
  if (g.sL > 0) L.lengthPanels = fx(g.sL);
  L.printPanels = [1];
  L.plates.forEach((p) => { p.panel = 1; });
}
// ---- die-cut box styles: panel sizes from L x W x D (an estimate until checked against the die) ----
// x = the panels along the box length (L), y = along the width (W). flex = the panels that take up whatever is left
// to match the die blank (tucks, lock tabs, glue tabs), so the panels add up to the die size.
const ROLL = (L, D, t, mid) => [['Tab', t], ['Roll-in', D], [mid, D], ['Length', L], [mid, D], ['Roll-in', D], ['Tab', t]];
const ROLLW = (W, D, t) => [['Tab', t], ['Roll-in', D], ['Side', D], ['Width', W], ['Side', D], ['Roll-in', D], ['Tab', t]];
const MAILER = (L, W, D) => ({ x: ROLL(L, D, 1, 'End'), fx: [0, 6], y: [['Front', D], ['Bottom', W], ['Back', D], ['Lid', W], ['Tuck', 1.5]], fy: [4] });
const TRAY = (L, W, D) => ({ x: [['End', D], ['Length', L], ['End', D]], fx: [0, 2], y: [['Side', D], ['Width', W], ['Side', D]], fy: [0, 2] });
const TUCK = (L, W, D) => ({ x: [['Glue tab', 0.75], ['Length', L], ['Width', W], ['Length', L], ['Width', W]], fx: [0], y: [['Tuck', 0.75], ['Top', W], ['Depth', D], ['Bottom', W], ['Tuck', 0.75]], fy: [0, 4] });
const DIE_STYLES = [
  ['retf', 'Roll End Lock Front (mailer)', MAILER],
  ['retfd', 'Roll End Lock Front with Dust Flaps', MAILER],
  ['rett', 'Roll End Tuck Tray', MAILER],
  ['rettd', 'Roll End Tuck Tray with Dust Flap', MAILER],
  ['ret', 'Roll End Tray', (L, W, D) => ({ x: ROLL(L, D, 1, 'End'), fx: [0, 6], y: [['Side', D], ['Width', W], ['Side', D]], fy: [0, 2] })],
  ['rst', 'Roll Side Tray', (L, W, D) => ({ x: [['End', D], ['Length', L], ['End', D]], fx: [0, 2], y: ROLLW(W, D, 1), fy: [0, 6] })],
  ['rerst', 'Roll End Roll Side Tray', (L, W, D) => ({ x: ROLL(L, D, 1, 'End'), fx: [0, 6], y: ROLLW(W, D, 1), fy: [0, 6] })],
  ['dst', 'Design Style Tray', TRAY],
  ['klik', 'KlikLock Design Style Tray', TRAY],
  ['gif', 'Glued-in Fold Tray', TRAY],
  ['hsc', 'Half Slotted Container (HSC)', (L, W, D) => ({ x: [['Glue tab', 1.25], ['Length', L], ['Width', W], ['Length', L], ['Width', W]], fx: [0], y: [['Depth', D], ['Flap', W / 2]], fy: [1] })],
  ['rsc', 'Regular Slotted Container (RSC)', (L, W, D) => ({ x: [['Glue tab', 1.25], ['Length', L], ['Width', W], ['Length', L], ['Width', W]], fx: [0], y: [['Flap', W / 2], ['Depth', D], ['Flap', W / 2]], fy: [0, 2] })],
  ['ste', 'Straight Tuck End', TUCK],
  ['rte', 'Reverse Tuck End', TUCK],
  ['ttab', 'Tuck Top Auto Bottom', TUCK],
];
const dieStyleName = (k) => (DIE_STYLES.find((x) => x[0] === k) || [])[1] || '';
// "19 1/2 x 14 x 3" → [19.5, 14, 3]
function parseLWD(sz) {
  const a = String(sz || '').replace(/["”]/g, '').split(/\s*[x×X*]\s*/).map((v) => pin(v));
  return a.length >= 3 && a.slice(0, 3).every((v) => isFinite(v) && v > 0) ? a.slice(0, 3) : null;
}
// one side's panels, stretched or shrunk in its flex panels to add up to the die size (to the 1/16)
function fitSide(seq, flex, die) {
  const r16 = (v) => Math.round(v * 16) / 16, vals = seq.map(([, v]) => r16(v));
  if (!(die > 0)) return { vals, ok: true };
  const left = die - vals.reduce((a, b) => a + b, 0), per = r16(left / flex.length), out = vals.slice();
  flex.forEach((i, k) => { out[i] = k === flex.length - 1 ? r16(vals[i] + left - per * (flex.length - 1)) : r16(vals[i] + per); });
  return flex.every((i) => out[i] >= 0.25) && Math.abs(per) <= 3 ? { vals: out, ok: true } : { vals, ok: false }; /* off by more than 3" a panel: wrong style or size, keep the plain sizes */
}
// fill the die-cut box's own panels (picture 2) from the box style and SIZE; quiet = no messages (AI read)
function fillBoxPanels(quiet = false) {
  const st = DIE_STYLES.find((x) => x[0] === L.dieStyle), lwd = parseLWD(L.size);
  if (!st) { if (!quiet) flashMsg('Pick the box style first.'); return false; }
  if (!lwd) { if (!quiet) flashMsg('Type the box size (L x W x D) at the top first, e.g. 19 1/2 x 14 x 3.'); return false; }
  const sp = st[2](...lwd), sum2 = (q) => q.reduce((a, [, v]) => a + v, 0), g = dieGeom();
  // the side with the box length runs across the die length, unless the other way matches the die blank better
  const sx = sum2(sp.x), sy = sum2(sp.y), dL = g.dL, dW = g.dW;
  const swap = dL > 0 && dW > 0 && Math.abs(sy - dL) + Math.abs(sx - dW) < Math.abs(sx - dL) + Math.abs(sy - dW);
  const cols = swap ? [sp.y, sp.fy] : [sp.x, sp.fx], rows = swap ? [sp.x, sp.fx] : [sp.y, sp.fy];
  const c = fitSide(cols[0], cols[1], dL), r = fitSide(rows[0], rows[1], dW);
  L.boxLengthPanels = c.vals.map(fx).join(', '); L.boxWidthPanels = r.vals.map(fx).join(', ');
  L.boxColNames = cols[0].map(([n]) => n).join('|'); L.boxRowNames = rows[0].map(([n]) => n).join('|');
  L.boxEst = 'yes'; L.boxPrintPanels = [];
  if (!quiet) flashMsg(c.ok && r.ok ? 'Box panels filled in from the style. They are an estimate: check them against the die.' : 'Box panels filled in, but they do not add up to the die blank size. Check the style, the box size and the die blank.');
  return true;
}
// ---- corrugation direction: a small symbol by the layout heading (flutes drawn as waves, arrows along them) ----
// Auto: a regular box has its flutes up and down (along the depth); a die-cut sheet only when the die drawing says so
function corrDir(d) { if (d.corr === 'none') return ''; if (d.corr === 'down' || d.corr === 'across') return d.corr; if (dieOn(d)) return d.corrAuto || ''; return 'down'; }
function corrBadge(d) {
  const dir = corrDir(d); if (!dir) return '';
  const wave = 'M2 4 q2.5 -3 5 0 t5 0 t5 0 t5 0 t5 0', g = dir === 'down' ? 'rotate(90 16 16)' : '';
  return `<span class="ls-corr" title="Corrugation (flutes) run ${dir === 'down' ? 'up and down' : 'left and right'}">CORR <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><g transform="${g}" fill="none" stroke="#1f3a5f" stroke-width="1.6"><path d="${wave}" transform="translate(2 9)"/><path d="${wave}" transform="translate(2 15)"/><path d="${wave}" transform="translate(2 21)"/><path d="M3 29 H29 M3 29 l3 -2.5 M3 29 l3 2.5 M29 29 l-3 -2.5 M29 29 l-3 2.5" stroke-width="1.3"/></g></svg></span>`;
}
// die-cut: the printed sheet is drawn to scale in the left part of the drawing (picture 1); the die-cut box goes beside it (picture 2)
const DIE_PX = 380; // (the die-cut box beside it gets the rest)
const dieScale = (totL, totW, drawH = 270, solo = false) => Math.min((solo ? 786 : DIE_PX) / totL, (drawH * (solo ? 1.6 : 1.3)) / totW); // solo: the printed sheet alone gets the full width
// the die-cut box (one piece) with its print, for picture 2: the box's own panels, items moved back by the trim.
// On a 2-up or more sheet only the first (top left) piece is shown.
function boxView(d) {
  const g = dieGeom(d), tW = g.ok ? g.trimW : 0, tL = g.ok ? g.trimL : 0, sW = g.sW || 1;
  const own = nums(d.boxWidthPanels).length && nums(d.boxLengthPanels).length;
  const c = { ...d, dieCut: '', widthPanels: own ? d.boxWidthPanels : fx(g.dW || 1), lengthPanels: own ? d.boxLengthPanels : fx(g.dL || 1), printPanels: own ? (d.boxPrintPanels || []) : [1], blankW: fx(g.dW), blankL: fx(g.dL) };
  const rows = nums(c.widthPanels), multi = g.uL * g.uW > 1;
  const rn = String(d.boxRowNames || '').split('|'), cn = String(d.boxColNames || '').split('|');
  c.isDieBox = true; // the die-cut box picture: no "scored length" line under it
  const noDims = d.dieBoxDims === 'hide';                                                // print measurements taken off the box (the printed sheet keeps them)
  c.rowNames = own && rn.length === rows.length ? rn : null; c.colNames = own && cn.length === nums(c.lengthPanels).length ? cn : null;
  if (d.dieImg) { c.toScale = true; c.bgImg = d.dieImg; } // the real die shape behind the box, so it is drawn to scale
  c.estNote = own && d.boxEst === 'yes' && d.dieStyle ? `${dieStyleName(d.dieStyle)} panels estimated from ${String(d.size || '').trim() || 'the box size'} - check against the die` : '';
  c.plates = (d.plates || []).map((p0) => {
    const p = { ...p0 }, cy = sW * (0.5 + (+p.dy || 0)) - tW, st = pin(p.start);
    if (multi && (cy > g.dW + 0.01 || (isFinite(st) && st - tL > g.dL - 0.01))) return { ...p, panel: 0 }; // on another die piece: not drawn (kept, so item numbers still match)
    let top = 0, k = 0;
    for (; k < rows.length - 1 && cy > top + rows[k]; k++) top += rows[k];
    const rh = rows[k] || sW;
    p.panel = k + 1; p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (cy - top) / rh - 0.5)) * 10000) / 10000;
    if (isFinite(st)) p.start = fx(Math.max(0, Math.round((st - tL) * 16) / 16));
    if (noDims) p.nodim = true;
    return p;
  });
  return c;
}
function setDieCut(on) {
  if (on === dieOn()) return;
  if (on) {
    L.boxWidthPanels = L.widthPanels; L.boxLengthPanels = L.lengthPanels; L.boxPrintPanels = L.printPanels;
    if (!(pin(L.dieW) > 0) && pin(L.blankW) > 0) { L.dieW = L.blankW; L.dieL = L.blankL; }
    L.upL = L.upL || '1'; L.upW = L.upW || '1'; L.leadEdge = L.leadEdge || 'top';
    if (!(pin(L.sheetW) > 0 && pin(L.sheetL) > 0)) autoSheet();
    // plates keep their spot on the sheet: their row's position moves down by the trim and rows above
    const rows = nums(L.widthPanels), g = dieGeom({ ...L, dieCut: 'on' }), tW = g.ok ? g.trimW : 0.5, tL = g.ok ? g.trimL : 0.5, sW = g.sW || 1;
    L.plates.forEach((p) => {
      const top = rows.slice(0, p.panel - 1).reduce((a, b) => a + b, 0), rh = rows[p.panel - 1] || 0;
      const c = tW + top + rh * (0.5 + (+p.dy || 0));
      p.dy = Math.round(Math.max(-0.5, Math.min(0.5, c / sW - 0.5)) * 10000) / 10000;
      const st = pin(p.start); if (isFinite(st)) p.start = fx(Math.round((st + tL) * 16) / 16);
      p.panel = 1;
    });
    L.dieCut = 'on';
    syncDiePanels();
  } else {
    // back to the box's own panels: each item moves back by the trim and onto the row it sits in
    const g = dieGeom(), tW = g.ok ? g.trimW : 0, tL = g.ok ? g.trimL : 0, sW = g.sW || 1;
    L.dieCut = '';
    if (L.boxWidthPanels !== undefined) { L.widthPanels = L.boxWidthPanels; L.lengthPanels = L.boxLengthPanels; L.printPanels = L.boxPrintPanels || []; }
    const rows = nums(L.widthPanels);
    L.plates.forEach((p) => {
      const c = sW * (0.5 + (+p.dy || 0)) - tW;
      let top = 0, k = 0;
      for (; k < rows.length - 1 && c > top + rows[k]; k++) top += rows[k];
      const rh = rows[k] || sW;
      p.panel = k + 1; p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (c - top) / rh - 0.5)) * 10000) / 10000;
      const st = pin(p.start); if (isFinite(st)) p.start = fx(Math.max(0, Math.round((st - tL) * 16) / 16));
    });
  }
}
const angleOf = (p) => (((+p.turn || 0) + (p.flip ? 180 : 0)) % 360 + 360) % 360;
function setAngle(p, a) { p.turn = ((+a % 360) + 360) % 360; p.flip = false; }
const TURNS = [[0, 'Upright'], [90, 'Sideways ↓'], [180, 'Upside down'], [270, 'Sideways ↑']];
// Size of a text item along the sheet, in drawing px (sideways text takes its line stack along the sheet)
function textAlongPx(p) {
  const ls = String(p.text || 'TEXT').split('\n').map((x) => x.trim()).filter(Boolean), fs = textFs(p);
  const n = Math.max(1, ls.length), longest = Math.max(1, ...ls.map((x) => x.length));
  return angleOf(p) % 180 === 90 ? n * fs * 1.2 + fs * 0.3 : longest * fs * 0.6 + 6;
}

// Box Maker's Certificate (BMC) values from the freight rules (NMFC Item 222 / UFC Rule 41).
// [max gross wt lbs, size limit in (L+W+D), min combined facings lbs/MSF (Mullen only)]. Confirm against the plant's stamp.
const BMC = {
  single: { ECT: { 23: [20, 40], 26: [35, 50], 29: [50, 60], 32: [65, 75], 40: [80, 80], 44: [95, 85], 55: [120, 95] },
    Mullen: { 125: [20, 40, 52], 150: [35, 50, 66], 175: [50, 60, 75], 200: [65, 75, 84], 250: [80, 80, 111], 275: [95, 85, 138], 350: [120, 95, 180] } },
  double: { ECT: { 42: [80, 85], 48: [100, 95], 51: [120, 105], 61: [140, 110], 71: [160, 115], 82: [180, 120] },
    Mullen: { 200: [80, 85, 92], 275: [100, 95, 110], 350: [120, 105, 126], 400: [140, 110, 180], 500: [160, 115, 222], 600: [180, 120, 270] } },
};
const bmcOf = (p) => { const w = p.wall === 'double' ? 'double' : 'single', tst = p.test === 'Mullen' ? 'Mullen' : 'ECT'; return { w, tst, v: String(p.rating || ''), row: BMC[w][tst][p.rating] }; };
const bmcLabel = (p) => { const b = bmcOf(p); return `${b.v || '?'} ${b.tst === 'ECT' ? 'ECT' : 'lb Mullen'}, ${b.w} wall`; };
// Default BMC from the board field: "ECT 32 C" → ECT 32; "200# C Kraft" → Mullen 200; BC / DW → double wall.
function bmcFromBoard(board) {
  const b = String(board || ''), dbl = /\b(BC|EB|DW|double)\b/i.test(b);
  const n = (b.match(/(\d{2,3})/) || [])[1];
  const ect = /ECT/i.test(b) || (n && +n < 100);
  return { test: ect ? 'ECT' : 'Mullen', wall: dbl ? 'double' : 'single', rating: n || (ect ? '32' : '200') };
}

export function render(v) {
  view = v;
  readToolLink();
  L = { ...EMPTY(), ...(loadForm('layout') || {}) };
  view.innerHTML = `
    <div class="page-head"><h1>Print Layouts</h1><p>Upload an old print layout or spec sheet. It reads the panels, print placement and notes, and draws a clean new spec sheet. Check every number before it goes to the floor.</p></div>
    <div class="stack lay-page">
      <div class="layout two">
        <section class="card">
          <h2><span class="n">1</span>Upload old layout</h2>
          <label class="drop" id="lDrop">
            <input type="file" accept="application/pdf,image/*" multiple aria-label="Upload old layout">
            <div class="big">Drop the box measurements and the print layout</div>
            <div class="hint">Pick both files at once: 1st the box measurements, 2nd the print layout (or one PDF with both pages). Handwritten changes are picked up too.</div>
          </label>
          <div id="lAiMsg" style="margin-top:10px"></div>
          <div id="lOrig" class="lay-orig"></div>
        </section>
        <section class="card">
          <h2>Saved layouts</h2>
          <input type="search" id="lFind" placeholder="Search Spec #, Plate # or customer" aria-label="Search saved layouts">
          <div id="lList" style="margin-top:10px"><div class="hint"><span class="spinner"></span> Loading…</div></div>
        </section>
      </div>
        <section class="card lay-preview">
          <h2>New spec sheet <span class="hint" style="text-transform:none;letter-spacing:0;font-weight:500">updates as you edit below</span></h2>
          <div class="lsheet-wrap" id="lWrap"><div id="lSheet" data-no-i18n></div></div>
          <div id="lWarn"></div>
          <div id="lSelBar" class="sel-bar"></div>
          <div class="btn-row" style="margin-top:12px">
            <button type="button" class="btn primary" id="lPrint">Print / save PDF</button>
            <input type="text" id="lName" placeholder="Your name" aria-label="Your name" style="max-width:170px">
            <button type="button" class="btn" id="lSave">Save</button>
            <button type="button" class="btn" id="lUndoAll" disabled title="Undo the last change (Ctrl+Z)">↶ Undo</button>
            <button type="button" class="btn ghost" id="lNew">Start over</button>
            <button type="button" class="btn ghost" id="lVerBtn" style="display:none">Versions</button>
          </div>
          <div id="lSaveMsg" style="margin-top:8px"></div>
          <div id="lVers"></div>
        </section>
      <div class="layout two">
        <div class="stack">
        <section class="card">
          <h2><span class="n">2</span>Sheet details</h2>
          <div class="row">${INFO.map(([k, t]) => `<div class="field"><label>${t}</label><input type="text" data-l="${k}"></div>`).join('')}</div>
          <div class="row">
            <div class="field"><label>Blank width (in)</label><input type="text" inputmode="decimal" data-l="blankW" placeholder="e.g. 34 1/16"></div>
            <div class="field"><label>Blank length (in)</label><input type="text" inputmode="decimal" data-l="blankL" placeholder="e.g. 133 1/16"></div>
            <div class="field"><label>View</label><select data-l="view"><option value="Outside">Outside</option><option value="Inside">Inside</option></select></div>
          </div>
        </section>
        <section class="card">
          <h2><span class="n">4</span>Notes and changes</h2>
          <div class="field"><label>Print and production notes (one per line)</label><textarea data-l="notes" rows="5"></textarea></div>
          <div class="lbl" style="margin:12px 0 6px">Print detail box <span class="hint" style="font-weight:500">close-ups of the logo / print for the operator</span></div>
          <label class="chk" style="margin-bottom:6px"><input type="checkbox" id="lDetLogos"> Show the plate logos zoomed in</label>
          <div id="lDetPics" class="det-pics"></div>
          <label class="btn small" style="margin:6px 0">+ Add close-up picture<input type="file" accept="image/*" hidden id="lDetAdd"></label>
          <div class="lbl" style="margin:8px 0 6px">Text boxes in the detail box (up to 4, side by side)</div>
          <div id="lDetTexts" class="det-texts"></div>
          <button type="button" class="btn small" id="lDetTextAdd" style="margin-top:6px">+ Add text box</button>
        </section>
        </div>
        <div class="stack">
        <section class="card">
          <h2><span class="n">3</span>Panels and print</h2>
          <div class="field" style="max-width:300px;margin:0 0 10px"><label>Corrugation (flutes) run</label><select data-l="corr" title="Shown as a small symbol on the sheet"><option value="">Auto</option><option value="down">Up &amp; down ↕</option><option value="across">Left &amp; right ↔</option><option value="none">Don't show</option></select></div>
          <label class="chk" style="margin:0 0 10px;font-weight:600"><input type="checkbox" id="lDieOn"> Die-cut sheet <span class="hint" style="font-weight:500">(printed on a press or flexo, then die cut on the Marumatsu)</span></label>
          <p class="hint" id="lDieBoxOnly" hidden style="margin:-6px 0 10px">Die-cut job: showing just the die-cut box. Tick <b>Die-cut sheet</b> to show the printed sheet again.</p>

          <div id="lDieBox" class="die-box" hidden>
            <div class="row">
              <div class="field"><label>Die blank width (in)</label><input type="text" inputmode="decimal" data-die="dieW" placeholder="e.g. 33 7/8"></div>
              <div class="field"><label>Die blank length (in)</label><input type="text" inputmode="decimal" data-die="dieL" placeholder="e.g. 37 5/8"></div>
              <div class="field"><label>Number up across the length</label><input type="number" min="1" max="12" step="1" data-die="upL"></div>
              <div class="field"><label>Number up across the width</label><input type="number" min="1" max="12" step="1" data-die="upW"></div>
            </div>
            <div class="row">
              <div class="field"><label>Sheet width (in)</label><input type="text" inputmode="decimal" data-die="sheetW"></div>
              <div class="field"><label>Sheet length (in)</label><input type="text" inputmode="decimal" data-die="sheetL"></div>
              <div class="field"><label>Lead edge</label><select data-die="leadEdge"><option value="top">Top</option><option value="bottom">Bottom</option><option value="left">Left</option><option value="right">Right</option><option value="none">None (don't show)</option></select></div>
              <div class="field"><label>Die #</label><input type="text" data-die="dieNo"></div>
            </div>
            <div class="row">
              <div class="field"><label>Box style</label><select data-die="dieStyle"><option value="">– pick –</option>${DIE_STYLES.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></div>
              <div class="field" style="align-self:end"><button type="button" class="btn small" id="lBoxFill" title="Panel sizes from the box style and the box size (L x W x D)">Fill box panels from style</button></div>
              <div class="field" style="align-self:end"><div class="btn-row" style="margin:0"><button type="button" class="btn small ghost" id="lBoxFlipX" title="Turn the panel order around, left to right (e.g. the tuck on the other end)">Flip panels ↔</button><button type="button" class="btn small ghost" id="lBoxFlipY" title="Turn the panel order around, top to bottom">Flip panels ↕</button></div></div>
            </div>
            <div class="row">
              <div class="field"><label>Box panels down, top to bottom (picture 2)</label><input type="text" data-die="boxWidthPanels" placeholder="3, 14, 3, 14, 1 5/8"></div>
              <div class="field"><label>Box panels across, left to right (picture 2)</label><input type="text" data-die="boxLengthPanels" placeholder="1, 3, 3, 19 1/2, 3, 3, 1"></div>
            </div>
            <p class="hint" id="lBoxInfo" style="margin:-2px 0 8px"></p>
            <div class="btn-row" style="align-items:center"><button type="button" class="btn small" id="lSheetAuto" title="Sheet = die blanks + 1 inch (1/2 inch on each side)">Sheet = dies + 1"</button>
              <label class="btn small">Die drawing (photo or PDF)<input type="file" accept="image/*,application/pdf" hidden id="lDieImg"></label>
              <button type="button" class="btn small" id="lDieTurn" title="Turn the die drawing a quarter turn so its length runs left to right">Turn drawing 90°</button><button type="button" class="btn small" id="lDieStraight" title="Wipe the blue dimension lines and numbers, turn the scanned drawing straight and cut it to the die line's edges">Clean up drawing</button><button type="button" class="btn small" id="lDieErase" title="Then drag a box over picture 2 to white out that part of the die drawing (e.g. a logo printed on it)">Erase part of drawing</button><button type="button" class="btn small ghost danger" id="lDieImgDel">Remove drawing</button><span class="hint" id="lDieInfo"></span></div>
            <p class="hint" style="margin:6px 0 0">Picture 1 = the printed sheet, measured from the sheet edges. Picture 2 = the die-cut box, measured from its scores.</p>
          </div>
          <div id="lPanelBox">
          <div class="field"><label>Panel scores across the width, top to bottom</label><input type="text" data-l="widthPanels" placeholder="4 7/8, 9 11/16, 4 15/16, 9 11/16, 4 7/8"></div>
          <div id="lWChk" class="hint" style="margin:4px 0 10px"></div>
          <div class="field"><label>Scores along the length, left to right</label><input type="text" data-l="lengthPanels" placeholder="4 3/4, 123 1/16, 4 3/4"></div>
          <div id="lLChk" class="hint" style="margin:4px 0 10px"></div>
          </div>
          <div class="field" style="max-width:260px;margin-bottom:10px"><label>Measurements on the sheet</label><select data-l="units"><option value="">10:05 (inches:sixteenths)</option><option value="frac">10 5/16 (fractions)</option></select></div>
          <div class="field" style="max-width:220px;margin-bottom:10px"><label>Millimeters on panel sizes</label><select data-l="mm"><option value="">Don't show</option><option value="on">Show, e.g. 7:02 (180)</option></select></div>
          <div class="field" style="max-width:260px;margin-bottom:10px"><label>Glue tab</label><select data-l="glueTab"><option value="">Auto (RSC-type: small 1st length panel)</option><option value="on">Show</option><option value="off">Don't show</option></select></div>
          <div class="field" style="max-width:220px;margin-bottom:10px"><label>Slots</label><select data-l="slots"><option value="">Auto (with the glue tab)</option><option value="on">Top &amp; bottom flaps (at each score)</option><option value="ends">End flaps (between the rows)</option><option value="off">Don't show</option></select></div>
          <div class="field" style="max-width:200px;margin-bottom:10px"><label>Joint</label><select data-l="joint"><option value="">Glue</option><option value="stitch">Stitch</option><option value="tape">Tape</option></select></div>
          <div class="field" style="max-width:200px;margin-bottom:10px"><label>Plate sizes</label><select data-l="plateSizes"><option value="">In Print Detail</option><option value="show">Print Detail + drawing</option></select></div>
          <div class="lbl" style="margin:4px 0 6px">Printed panels <span class="hint" style="font-weight:500">only the panels with a plate, BMC or text get shaded; a row picked here with nothing on it is shaded whole</span></div>
          <div class="seg" id="lPP"></div>
          <div class="lbl" style="margin:14px 0 6px">Print, BMC and text on the sheet <span class="hint" style="font-weight:500">start = inches from the left edge of the blank</span></div>
          <div id="lPlates"></div>
          <div class="btn-row" style="margin-top:8px"><button type="button" class="btn small" id="lAddPlate">+ Add plate</button><button type="button" class="btn small" id="lAddBmc">+ Add BMC</button><button type="button" class="btn small" id="lAddText">+ Add text</button><button type="button" class="btn small" id="lAddHole">+ Add hand hole</button><button type="button" class="btn small" id="lLibBtn" aria-expanded="false">+ From library / Plate #</button></div>
          <div id="lLib" class="lay-lib" hidden>
            <div class="lay-pfind"><label for="lPFind"><b>Find by Plate #</b></label>
              <div class="row-inline"><input type="text" id="lPFind" placeholder="e.g. 5763" autocomplete="off"><button type="button" class="btn small" id="lPFindGo">Find</button></div>
              <div id="lPFindOut"></div></div>
            <div id="lLibList"></div></div>
        </section>
        </div>
      </div>
    </div>`;

  const drop = $('#lDrop'), inp = drop.querySelector('input');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer.files.length) readLayout([...e.dataTransfer.files]); });
  inp.addEventListener('change', () => { if (inp.files.length) readLayout([...inp.files]); inp.value = ''; });
  view.addEventListener('input', onInput);
  view.addEventListener('focusin', (e) => { const k = e.target.dataset && e.target.dataset.l; if (k === 'lengthPanels' || k === 'widthPanels') panelSnap = placeSnap(); });
  view.addEventListener('focusout', (e) => { const k = e.target.dataset && e.target.dataset.l; if (k === 'lengthPanels' || k === 'widthPanels') panelSnap = null; });
  view.addEventListener('change', onInput);
  const mid = () => { const lp = nums(L.lengthPanels), tl = lp.length ? sum(lp) : pin(L.blankL); return isFinite(tl) && tl > 0 ? fx(Math.max(0, tl / 2 - 3)) : '10'; };
  const addItem = (it) => { L.plates.push(it); sel = L.plates.length - 1; undo = null; paintPlates(); update(); };
  $('#lAddPlate').onclick = () => addItem({ kind: 'plate', panel: L.printPanels[0] || 1, start: '', width: '', text: '', flip: false });
  // the plant's usual spot for a BMC and text: the 1st length panel (past the glue tab) on P3
  const usualSpot = (wIn) => { const g = geom(); const panel = g.rows.length >= 3 ? 3 : g.rows.length; if (!g.lp.length) return { panel, start: mid() };
    const k = g.tab && g.lp.length > 1 ? 1 : 0, a = g.scores[k], len = g.lp[k]; return { panel, start: fx(Math.round(Math.max(a, a + (len - wIn) / 2) * 16) / 16) }; };
  $('#lAddBmc').onclick = () => addItem({ kind: 'bmc', ...usualSpot(BMC_IN), ...bmcFromBoard(L.board), flip: false });
  $('#lAddText').onclick = () => { const u = usualSpot(4); const besideBmc = L.plates.some((q) => q.kind === 'bmc' && q.panel === u.panel); addItem({ kind: 'text', panel: u.panel, start: fx(pin(u.start)), text: '', size: 'M', flip: false, ...(besideBmc ? { dy: 0.35 } : {}) }); }; // under the BMC when there is one
  // ---- die-cut sheet buttons ----
  $('#lSheetAuto').onclick = () => { L.sheetAuto = ''; if (autoSheet()) { syncDiePanels(); paintDie(); update(); } else flashMsg('Type the die blank width and length first.'); };
  $('#lDieImg').onchange = async (e) => {
    const file = e.target.files && e.target.files[0]; e.target.value = '';
    if (!file) return;
    try { const c = await pageCanvas(file, 1, 2000); L.dieImg = toLogo(c, 0, 0, c.width, c.height, false, false, 0, 1600); paintDie(); update(); }
    catch (err) { alert(err.message || 'Could not read that file.'); }
  };
  $('#lDieImgDel').onclick = () => { L.dieImg = ''; paintDie(); update(); };
  // die-cut: take the printed sheet off, keep just the die-cut box (the die blank as one piece if it has no panels yet)

  $('#lDieStraight').onclick = async () => { if (!L.dieImg) return; try { L.dieImg = await straightenTrim(L.dieImg); update(); flashMsg('Drawing cleaned up: kept only the black cut lines and red scores, straightened and trimmed. Undo puts it back.'); } catch { flashMsg('Could not straighten this drawing.'); } };
  $('#lBoxFill').onclick = () => { if (fillBoxPanels()) { paintDie(); update(); } };
  $('#lDieErase').onclick = () => { eraseMode = !eraseMode; paintDie(); if (eraseMode) flashMsg('Drag a box over picture 2 to erase that part of the die drawing.'); };
  // the die drawing may have the box the other way round (tuck on the left): turn the panel order around to match it
  const flipBox = (pk, nk) => { L[pk] = list(L[pk]).reverse().join(', '); if (L[nk]) L[nk] = String(L[nk]).split('|').reverse().join('|'); paintDie(); update(); };
  $('#lBoxFlipX').onclick = () => flipBox('boxLengthPanels', 'boxColNames');
  $('#lBoxFlipY').onclick = () => flipBox('boxWidthPanels', 'boxRowNames');
  $('#lDieTurn').onclick = async () => { if (L.dieImg) { L.dieImg = await turnImg(L.dieImg); update(); } };
  // Hand hole: starts 3 3/4" × 1 1/4" (a common size, change it), centred in the 2nd length panel of the middle row, toward the top
  $('#lAddHole').onclick = () => {
    const g = geom(), nR = g.rows.length || 1, row = nR >= 3 ? Math.ceil(nR / 2) : 1;
    const k = g.lp.length >= 3 ? 1 : 0, a = g.scores[k] || 0, b = g.scores[k + 1] || g.totL || 12;
    addItem({ kind: 'hole', hole: 'cut', panel: row, width: '3 3/4', plen: '1 1/4', start: fx(Math.max(0, Math.round((a + (b - a - 3.75) / 2) * 16) / 16)), dy: -0.2, text: '', flip: false });
  };
  // ---- customer plate library ----
  let libAll = false;
  const libAdd = (x) => {
    const g = geom(), k = g.lp.length >= 3 ? 1 : 0, a = g.scores[k] || 0, b = g.scores[k + 1] || g.totL || 12, w = pin(x.width);
    const start = isFinite(w) && w > 0 ? fx(Math.max(0, Math.round((a + (b - a - w) / 2) * 16) / 16)) : mid();
    addItem({ kind: x.kind === 'hole' ? 'hole' : 'plate', panel: L.printPanels[0] || 1, start, width: x.width || '', plen: x.plen || '', text: x.text || '', img: x.img || '', turn: +x.turn || 0, flip: false, keepShape: !!x.keepShape, fsz: x.fsz || '', ta: x.ta || '', dy: 0 });
    flashMsg('Added from the library. Move it into place.');
  };
  // ---- find a print plate by its Plate #: from the saved sheets that use that plate (or an old sheet's design no.) ----
  async function findPlate() {
    const out = $('#lPFindOut'), num = $('#lPFind').value.trim().replace(/^(plate|print plate)?\s*#?\s*/i, '');
    if (!num) { out.innerHTML = ''; return; }
    out.innerHTML = '<div class="hint">Looking…</div>';
    try {
      if (!saved.length) saved = (await api('/api/layouts')).layouts || [];
      const n = num.toLowerCase(), hits = saved.filter((x) => [x.plateNo, x.design].some((v) => String(v || '').trim().toLowerCase() === n)).slice(0, 5);
      if (!hits.length) { out.innerHTML = `<div class="hint">No saved sheet has Plate # ${esc(num)}. Check the number, or add the plate by hand.</div>`; return; }
      const docs = (await Promise.all(hits.map((x) => api('/api/layouts?id=' + encodeURIComponent(x.id)).then((r) => r.layout).catch(() => null)))).filter(Boolean);
      const groups = docs.map((d) => ({ d, plates: (d.plates || []).filter((p) => p.kind === 'plate' && (p.img || String(p.text || '').trim())) })).filter((g) => g.plates.length);
      if (!groups.length) { out.innerHTML = `<div class="hint">Found Plate # ${esc(num)} but those sheets have no plates on them yet.</div>`; return; }
      const sz = (p) => [show(p.width) && show(p.width) + ' wide', show(p.plen) && show(p.plen) + ' long'].filter(Boolean).join(' × ') || 'No size';
      out.innerHTML = groups.map((g, gi) => `<div class="lay-pf-group"><div class="lay-lib-head"><span><b>Plate # ${esc(num)}</b> <span class="hint">from Spec # ${esc(g.d.specNo || '–')} · ${esc(g.d.customer || '')}</span></span>
          <button type="button" class="btn small" data-pfall="${gi}" title="Put every plate from that sheet on this one, in the same panels and spots">Add all (same spots)</button></div>
        <div class="lay-lib-grid">${g.plates.map((p, k) => `<div class="lay-lib-card"><div class="lay-lib-pic">${p.img ? `<img src="${p.img}" alt="">` : `<span>${esc(p.text)}</span>`}</div>
          <div class="lay-lib-txt"><b>${esc(String(p.text || 'Logo').split('\n')[0].slice(0, 40) || 'Logo')}</b><span class="hint">${esc(sz(p))} · P${p.panel}</span></div>
          <div class="btn-row"><button type="button" class="btn small" data-pfadd="${gi}:${k}">Add</button></div></div>`).join('')}</div></div>`).join('');
      const take = (p) => ({ kind: 'plate', panel: p.panel, start: p.start, width: p.width || '', plen: p.plen || '', text: p.text || '', img: p.img || '', turn: +p.turn || 0, flip: !!p.flip, keepShape: !!p.keepShape, fsz: p.fsz || '', ta: p.ta || '', dy: +p.dy || 0, nosize: !!p.nosize });
      const setNo = () => { if (!String(L.plateNo || '').trim()) { L.plateNo = num; const f = $('[data-l="plateNo"]'); if (f) f.value = num; } };
      $$('[data-pfadd]', out).forEach((bt) => bt.onclick = () => { const [gi, k] = bt.dataset.pfadd.split(':').map(Number); setNo(); libAdd(take(groups[gi].plates[k])); });
      $$('[data-pfall]', out).forEach((bt) => bt.onclick = () => {
        setNo(); groups[+bt.dataset.pfall].plates.forEach((p) => { L.plates.push(take(p)); });
        paintPlates(); update(); flashMsg(`Added ${groups[+bt.dataset.pfall].plates.length} plate(s) in the same spots. Check them against this sheet's panels.`);
      });
    } catch (e) { out.innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; }
  }
  $('#lPFindGo').onclick = findPlate;
  $('#lPFind').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); findPlate(); } };
  async function paintLib() {
    const box = $('#lLibList'); if (!box) return;
    const cust = String(L.customer || '').trim();
    box.innerHTML = `<div class="hint">Loading…</div>`;
    let plates = [];
    try { plates = (await api('/api/platelib' + (libAll || !cust ? '' : '?customer=' + encodeURIComponent(cust)))).plates || []; }
    catch (e) { box.innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; return; }
    box.innerHTML = `<div class="lay-lib-head"><b>${libAll || !cust ? 'Plate library: all customers' : 'Plate library: ' + esc(cust)}</b>
        ${cust ? `<button type="button" class="linklike" id="lLibAll">${libAll ? 'Just this customer' : 'Show all customers'}</button>` : ''}
        ${plates.length > 1 ? `<button type="button" class="linklike" id="lLibDedup" title="Keep the first one saved of each plate, remove the extra copies">Remove duplicates</button>` : ''}</div>
      ${plates.length ? `<div class="lay-lib-grid">${plates.map((x) => `<div class="lay-lib-card">
          <div class="lay-lib-pic">${x.img ? `<img src="${x.img}" alt="">` : `<span>${esc(x.text || '')}</span>`}</div>
          <div class="lay-lib-txt"><b>${esc(x.name || (x.text || 'Plate').split('\n')[0])}</b><span class="hint">${[x.width && show(x.width) + ' wide', x.plen && show(x.plen) + ' long'].filter(Boolean).join(' × ') || 'No size'}${libAll ? ' · ' + esc(x.customer) : ''}</span></div>
          <div class="btn-row"><button type="button" class="btn small" data-libadd="${esc(x.id)}">Add</button><button type="button" class="btn small ghost danger" data-libdel="${esc(x.id)}" aria-label="Remove from library">✕</button></div></div>`).join('')}</div>`
        : `<div class="hint">${cust && !libAll ? `Nothing saved for ${esc(cust)} yet.` : 'The library is empty.'} Click a plate on the sheet and press <b>Save to library</b> to keep it for next time.</div>`}`;
    if ($('#lLibAll')) $('#lLibAll').onclick = () => { libAll = !libAll; paintLib(); };
    if ($('#lLibDedup')) $('#lLibDedup').onclick = async () => {
      const keep = new Set(), extra = [];
      plates.slice().reverse().forEach((x) => { const k = libKey(x); if (keep.has(k)) extra.push(x); else keep.add(k); }); // oldest first: the first one saved stays
      if (!extra.length) { flashMsg('No duplicates found in this list.'); return; }
      if (!confirm(`Remove ${extra.length} duplicate plate${extra.length === 1 ? '' : 's'}? The first one saved of each is kept. Sheets that already use them are not changed.`)) return;
      let n = 0;
      for (const x of extra) { try { await api('/api/platelib?id=' + encodeURIComponent(x.id), { method: 'DELETE' }); n++; } catch { /* keep going */ } }
      flashMsg(`Removed ${n} duplicate${n === 1 ? '' : 's'}.`); paintLib();
    };
    $$('[data-libadd]', box).forEach((bt) => bt.onclick = () => { const x = plates.find((y) => y.id === bt.dataset.libadd); if (x) libAdd(x); });
    $$('[data-libdel]', box).forEach((bt) => bt.onclick = async () => {
      if (!confirm('Remove this plate from the library? Sheets that already use it keep it.')) return;
      try { await api('/api/platelib?id=' + encodeURIComponent(bt.dataset.libdel), { method: 'DELETE' }); paintLib(); } catch (e) { alert(e.message); }
    });
  }
  window.__layPaintLib = paintLib;
  $('#lLibBtn').onclick = () => { const box = $('#lLib'), open = box.hidden; box.hidden = !open; $('#lLibBtn').setAttribute('aria-expanded', String(open)); if (open) paintLib(); };
  $('#lDetTextAdd').onclick = () => { if (L.detailTexts.length >= 4) return alert('The detail box holds up to 4 text boxes.'); L.detailTexts.push(''); paintDetails(); update(); const t = $$('#lDetTexts textarea').pop(); if (t) t.focus(); };
  $('#lDetLogos').onchange = (e) => { L.detailLogos = e.target.checked; update(); };
  $('#lDetAdd').onchange = (e) => { const f0 = e.target.files[0]; e.target.value = ''; if (f0) addDetail(f0); };
  $('#lPrint').onclick = () => printCheck(printSheet);
  $('#lSave').onclick = save;
  $('#lUndoAll').onclick = undoLast;
  hist = []; histT = 0; imgPool.length = 0;
  window.addEventListener('pagehide', onHide); document.addEventListener('visibilitychange', onHide);
  $('#lVerBtn').onclick = showVersions;
  $('#lNew').onclick = () => { if (!confirm('Clear this layout and start over?')) return; L = EMPTY(); sel = -1; undo = null; origFiles = []; $('#lVers').innerHTML = ''; fill(); $('#lAiMsg').innerHTML = ''; $('#lSaveMsg').innerHTML = ''; };
  $('#lFind').oninput = () => { if (toolFind) { toolFind = null; history.replaceState(null, '', '#layouts'); } paintList(); };
  $('#lSheet').addEventListener('click', (e) => {
    if (dragged) { dragged = false; return; }
    const dp = e.target.closest('[data-diepic]');
    if (dp && dp.dataset.diepic === 'dims') { L.dieBoxDims = L.dieBoxDims === 'hide' ? '' : 'hide'; update(); return; }
    if (dp) { const a = dp.dataset.diepic; L.dieHideSheet = a === 'hidesheet' ? 'yes' : ''; L.dieHideBox = a === 'hidebox' ? 'yes' : ''; paintDie(); update(); return; }
    const b3e = e.target.closest('[data-b3]');
    if (b3e) { const a = b3e.dataset.b3, k3 = parseInt(L.box3d, 10) || 0, f3 = /f/.test(L.box3d || '');
      L.box3d = a === 'off' ? 'off' : a === 'on' ? '' : a === 'flip' ? String(k3) + (f3 ? '' : 'f') : String((k3 + 1) % 4) + (f3 ? 'f' : ''); update(); return; }
    const px = e.target.closest('[data-picx]');
    if (px) {
      const k = px.dataset.picx, n = +k.slice(1);
      if (k[0] === 'l' && L.plates[n]) { const img = L.plates[n].img; L.plates.forEach((p) => { if (p.img === img) p.nodetail = true; }); }
      else if (k[0] === 'd') { L.details.splice(n, 1); paintDetails(); }
      update(); return;
    }
    const asz = e.target.closest('[data-addsz]');
    if (asz) {
      const n = +asz.dataset.addsz; select(n);
      const row = document.querySelector(`.plate-row[data-plate="${n}"]`), wI = row && row.querySelector('[data-p="width"]');
      const inp = wI && !wI.value.trim() ? wI : row && row.querySelector('[data-p="plen"]');
      if (inp) { inp.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => inp.focus(), 300); }
      return;
    }
    const szx = e.target.closest('[data-szx]');
    if (szx) {
      const ids = szx.dataset.szx.split(',').map(Number), img = (L.plates[ids[0]] || {}).img;
      L.plates.forEach((p, k) => { if (ids.includes(k) || (img && p.img === img)) p.nosize = true; });
      paintPlates(); update(); return;
    }
    if (e.target.closest('[data-szshow]')) { L.plates.forEach((p) => { delete p.nosize; }); paintPlates(); update(); return; }
    if (e.target.closest('[data-picshow]')) { L.plates.forEach((p) => { delete p.nodetail; }); update(); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) { openEditor(ed.dataset.edit, ed); return; }
    const g = e.target.closest('[data-pi]');
    const pi = g ? +g.dataset.pi : -1;
    if (pi >= 0 && pi === sel && L.plates[pi] && !['bmc', 'hole'].includes(L.plates[pi].kind)) { openEditor('item:' + pi, g); return; } // tap a selected item again to change its words
    closeEditor();
    select(pi);
  });
  $('#lSheet').addEventListener('dblclick', (e) => {
    const g = e.target.closest('[data-pi]');
    const p = g && L.plates[+g.dataset.pi];
    if (p && !['bmc', 'hole'].includes(p.kind)) openEditor('item:' + g.dataset.pi, g);
  });
  $('#lSheet').addEventListener('pointerdown', startDrag);
  $('#lPlates').addEventListener('focusin', (e) => { const r = e.target.closest('[data-plate]'); if (r && +r.dataset.plate !== sel) select(+r.dataset.plate, false); });
  document.addEventListener('keydown', onKey);
  $('#lName').value = loadForm('layout_name') || '';
  ro = new ResizeObserver(fit);
  ro.observe($('#lWrap'));
  fill();
  loadList();
}

export function destroy() {
  flushDraft();
  window.removeEventListener('pagehide', onHide); document.removeEventListener('visibilitychange', onHide);
  if (ro) ro.disconnect(); ro = null; document.removeEventListener('keydown', onKey); sel = -1; undo = null; hist = []; imgPool.length = 0;
}

// ---- select / highlight / delete a print on the sheet ----
function onKey(e) {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.closest('input,textarea,select,[contenteditable]')) { e.preventDefault(); undoLast(); return; }
  if (sel < 0 || e.target.closest('input,textarea,select,[contenteditable]')) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delPlate(sel); }
  else if (e.key === 'Escape') select(-1);
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); nudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 16)); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); movePanel(e.key === 'ArrowUp' ? -1 : 1); }
}
// Move the selected item: along the length (inches) or to another width panel.
function nudge(dIn) {
  const p = L.plates[sel]; if (!p) return;
  const lp = nums(L.lengthPanels), tl = lp.length ? sum(lp) : pin(L.blankL);
  const w = hasW(p) && isFinite(pin(p.width)) ? pin(p.width) : p.kind === 'bmc' ? BMC_IN : 0;
  let st = (isFinite(pin(p.start)) ? pin(p.start) : 0) + dIn;
  st = Math.max(0, isFinite(tl) ? Math.min(tl - w, st) : st);
  p.start = f(Math.round(st * 16) / 16);
  paintPlates(); update();
}
// Up/down: step 0.15 of the panel height; past the edge it moves onto the next panel.
function movePanel(d) {
  const p = L.plates[sel]; if (!p) return;
  const n = Math.max(1, nums(L.widthPanels).length);
  const rowIn = nums(L.widthPanels)[p.panel - 1];
  let dy = (+p.dy || 0) + d * (rowIn > 0 ? 0.25 / rowIn : 0.15); // 1/4" a step when the panel size is known
  if (dy < -0.501 && p.panel > 1) { p.panel--; dy = 0.45; }
  else if (dy > 0.501 && p.panel < n) { p.panel++; dy = -0.45; }
  p.dy = Math.round(Math.max(-0.5, Math.min(0.5, dy)) * 10000) / 10000;
  paintPlates(); update();
}
function select(i, repaintRows = true) {
  sel = i >= 0 && i < L.plates.length ? i : -1;
  if (sel >= 0) undo = null;
  if (repaintRows) paintPlates(); else markRows();
  update();
}
function delPlate(i) {
  if (i < 0 || i >= L.plates.length) return;
  undo = { p: L.plates[i], i };
  L.plates.splice(i, 1);
  sel = -1;
  paintPlates(); update();
}
function markRows() { $$('.plate-row', view).forEach((r) => r.classList.toggle('sel', +r.dataset.plate === sel)); }
function paintSelBar() {
  const bar = $('#lSelBar');
  if (!bar) return;
  const p = L.plates[sel];
  if (p) {
    const what = p.kind === 'hole' ? `<b>Selected ${isHinge(p) ? 'hinged hand hole' : 'hand hole'}:</b> P${p.panel} · ${esc(show(p.width) || '?')} × ${esc(show(p.plen) || '?')}` : p.kind === 'bmc' ? `<b>Selected BMC:</b> P${p.panel} · ${esc(bmcLabel(p))}` : `<b>${p.kind === 'text' ? 'Selected text:' : 'Selected print:'}</b> P${p.panel}${p.text ? ' · ' + esc(String(p.text).replace(/\s+/g, ' ').slice(0, 70)) + (String(p.text).length > 70 ? '…' : '') : ''}`;
    const nP = Math.max(1, nums(L.widthPanels).length, p.panel);
    // Same rows and the same buttons for every item: a button that does not apply is greyed out, never removed,
    // so nothing jumps around when you click from a plate to a BMC or text.
    const isB = p.kind === 'bmc' || p.kind === 'hole', isT = p.kind === 'text', isP = p.kind === 'plate', isH = p.kind === 'hole';
    const dis = (off) => (off ? ' disabled' : '');
    const ta = p.ta || (isT ? 'left' : 'center');
    const keepOk = isP && p.img && pin(p.width) > 0 && pin(p.plen) > 0;
    bar.innerHTML = `<div class="sb-title">${what}</div>
      <div class="sb-row sel-move"><span class="sb-lab">Move</span>
        <select id="lMvP" aria-label="Panel">${Array.from({ length: nP }, (_, k) => `<option value="${k + 1}" ${p.panel === k + 1 ? 'selected' : ''}>P${k + 1}</option>`).join('')}</select>
        <button type="button" class="btn small" id="lMvL" aria-label="Move left">◀</button>
        <input type="text" id="lMvS" value="${esc(show(p.start))}" aria-label="Start in inches from the left edge" title="Inches from the left edge of the blank">
        <button type="button" class="btn small" id="lMvR" aria-label="Move right">▶</button>
        <button type="button" class="btn small" id="lMvU" aria-label="Move up">▲</button><button type="button" class="btn small" id="lMvD" aria-label="Move down">▼</button>
        <button type="button" class="btn small" id="lCtrH" title="Center left-right in its panel (die-cut: in its panel of the die-cut box)">Center ↔</button><button type="button" class="btn small" id="lCtrV" title="Center top-to-bottom in its panel">Center ↕</button></div>
      <div class="sb-row sel-space"><span class="sb-lab">Space (in)</span>${[['left', 'Left', '#c0392b'], ['right', 'Right', '#c0392b'], ['top', 'Top', '#1565c0'], ['bottom', 'Bottom', '#1565c0']].map(([k, n, c]) => `<label style="color:${c}">${n} <input type="text" data-space="${k}" aria-label="${n} space in inches" title="Type the inches (3:05, 3 5/16 or 3.31) and press Enter"></label><button type="button" class="sb-hide${hidSide(p, k) ? ' off' : ''}" data-hideside="${k}" title="${hidSide(p, k) ? 'Show' : 'Hide'} the ${n.toLowerCase()} measurement on the sheet" aria-label="${hidSide(p, k) ? 'Show' : 'Hide'} ${n.toLowerCase()} measurement">${hidSide(p, k) ? '↺' : '×'}</button>`).join('')}</div>
      <div class="sb-row"><span class="sb-lab">Text</span>
        <button type="button" class="btn small" id="lFsDn" aria-label="Smaller text"${dis(isB)}>A−</button><span class="fs-val">${isB ? '–' : isT ? textFs(p) : +p.fsz > 0 ? p.fsz : 'Auto'}</span><button type="button" class="btn small" id="lFsUp" aria-label="Bigger text"${dis(isB)}>A+</button><button type="button" class="btn small ghost" id="lFsAuto"${dis(!(isP && +p.fsz > 0))}>Auto</button>
        <span class="sb-gap"></span>${['left', 'center', 'right'].map((a) => `<button type="button" class="btn small" data-ta="${a}" aria-pressed="${!isB && ta === a}"${dis(isB)}>${a === 'left' ? 'Left' : a === 'center' ? 'Center' : 'Right'}</button>`).join('')}
        <span class="sb-gap"></span><button type="button" class="btn small" id="lEditSel"${dis(isB)}>Edit text</button></div>
      ${isT ? `<div class="sb-row"><span class="sb-lab">Height</span>${TEXT_SIZES.map(([v, n]) => `<button type="button" class="btn small" data-tin="${v}" aria-pressed="${String(textIn(p)) === v}">${n}</button>`).join('')}<span class="hint" style="margin-left:6px">band type letter height</span></div>` : ''}
      <div class="sb-row"><span class="sb-lab">Turn</span>
        <button type="button" class="btn small sb-turn" id="lTurn"${dis(isH)} title="Turn the copy a quarter turn (upright → sideways ↓ → upside down → sideways ↑)">Turn 90° <span class="hint">(${TURNS.find(([a]) => a === angleOf(p))[1]})</span></button>
        <button type="button" class="btn small" id="lFlip" aria-pressed="${angleOf(p) === 180}"${dis(isH && !isHinge(p))}>${isH ? 'Hinge on bottom' : 'Upside down'}</button></div>
      <div class="sb-row"><span class="sb-lab">Ink</span>
        <span class="ink-sw" id="lPInkSw" style="background:${(plateInk(L, p) || [0, 0, 0, '#111'])[3]}"></span><select id="lPInk" class="sb-ink" title="The ink this print runs in">${inkOptions(p.ink || '', [...new Set(L.plates.map((q) => q.ink).filter((v) => customInk(v)))])}</select>
        <span class="sb-custom" id="lPInkC"${customInk(p.ink) ? '' : ' hidden'}><input type="text" id="lPInkN" placeholder="PMS 286" maxlength="30" value="${esc(customInk(p.ink) ? customInk(p.ink)[2] : '')}" title="Name of the color, e.g. PMS 286 C"><input type="color" id="lPInkH" value="${customInk(p.ink) ? customInk(p.ink)[3] : '#0033a0'}" title="Pick the color"></span>
        <button type="button" class="btn small" id="lPInkAll" title="Use this ink for every print on the sheet">Use for all prints</button></div>
      <div class="sb-row"><span class="sb-lab">Plate</span>
        <button type="button" class="btn small sb-w1" id="lDims"${dis(isT)}>${p.nodim ? 'Show distances' : 'Hide distances'}</button>
        <button type="button" class="btn small sb-w1" id="lSize"${dis(!hasW(p))}>${p.nosize ? 'Show size' : 'Hide size'}</button>
        <button type="button" class="btn small sb-w1" id="lHl">${p.hl ? 'Remove highlight' : 'Highlight'}</button>
        <label class="btn small sb-w2${isP ? '' : ' is-off'}">${p.img ? 'Change image' : 'Add image'}<input type="file" accept="image/*" hidden id="lSelImg"${dis(!isP)}></label>
        <button type="button" class="btn small" id="lLibSave"${dis(!hasW(p) || !(p.img || String(p.text || '').trim()))} title="Keep this plate (picture, copy, size, turn) under this customer for the next spec">Save to library</button>
        <button type="button" class="btn small" id="lKeep" aria-pressed="${!!p.keepShape}"${dis(!keepOk)} title="Off: the logo fills the plate Width × Length. On: the logo keeps its own shape inside the box.">Keep logo shape</button>
        <button type="button" class="btn small" id="lFit" aria-pressed="${!!p.fit}"${dis(!p.img)} title="Draw a logo that is too big for its panel shrunk to fit on the layout. Its real size stays in Print Detail; no distances are drawn for it while it is shrunk.">Fit in panel</button></div>
      <div class="sb-row sb-end"><button type="button" class="btn small" id="lCopyM"${dis(!matchesOf(sel).length)} title="Give the same plate everywhere else on the sheet this one's size, turn and spot in its panel">Copy to matching (${matchesOf(sel).length})</button><button type="button" class="btn small" id="lDup">Duplicate</button><button type="button" class="btn small danger" id="lDelSel">Delete</button><button type="button" class="btn small ghost" id="lDone">Done</button></div>`;
    $('#lHl').onclick = () => { p.hl = !p.hl; paintPlates(); update(); };
    $('#lMvP').onchange = (e) => { p.panel = +e.target.value; p.dy = 0; paintPlates(); update(); };
    $('#lMvL').onclick = () => nudge(-0.5);
    $('#lMvR').onclick = () => nudge(0.5);
    $('#lMvU').onclick = () => movePanel(-1);
    $('#lCtrH').onclick = () => centerItem(sel);
    const stepFs = (d) => { const cur = p.kind === 'text' ? textFs(p) : +p.fsz > 0 ? +p.fsz : autoFs[sel] || 8; p.fsz = clampFs(cur + d); paintPlates(); update(); };
    if ($('#lFsDn')) { $('#lFsDn').onclick = () => stepFs(-1); $('#lFsUp').onclick = () => stepFs(1); }
    if ($('#lFsAuto')) $('#lFsAuto').onclick = () => { p.fsz = ''; paintPlates(); update(); };
    $$('[data-ta]', bar).forEach((b) => b.onclick = () => { p.ta = b.dataset.ta; paintPlates(); update(); });
    $('#lCtrV').onclick = () => {
      if (dieOn()) { const sW = dieGeom().sW || 1, [a2, b2] = dieBoxSeg('W', sW * (0.5 + (+p.dy || 0))); p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (a2 + b2) / 2 / sW - 0.5)) * 10000) / 10000; }
      else p.dy = 0;
      paintPlates(); update();
    };
    $('#lMvD').onclick = () => movePanel(1);
    $('#lMvS').onchange = (e) => { const v = pin(e.target.value); if (isFinite(v)) { p.start = e.target.value.trim(); nudge(0); } };
    $('#lSize').onclick = () => { p.nosize = !p.nosize; paintPlates(); update(); };
    if ($('#lDims')) $('#lDims').onclick = () => { p.nodim = !p.nodim; paintPlates(); update(); };
    $$('[data-tin]').forEach((b) => (b.onclick = () => { p.tin = b.dataset.tin; paintPlates(); update(); }));
    if ($('#lEditSel')) $('#lEditSel').onclick = () => { const g = $(`#lSheet [data-pi="${sel}"]`); openEditor('item:' + sel, g || $('#lSheet')); };
    // fill the space boxes after the sheet is drawn (heights come from the drawing)
    $$('[data-hideside]', bar).forEach((b) => b.onclick = () => { const k = b.dataset.hideside, set = new Set(String(p.hideSides || '').split(',').filter(Boolean));
      set.has(k) ? set.delete(k) : set.add(k); p.hideSides = [...set].join(','); paintPlates(); update(); });
    const fillSpaces = () => { const sp = spaces(p), q = fmtFor(L).q; $$('[data-space]', bar).forEach((i) => { if (document.activeElement !== i) i.value = isFinite(sp[i.dataset.space]) ? q(Math.max(0, sp[i.dataset.space])) : ''; }); };
    requestAnimationFrame(fillSpaces);
    $$('[data-space]', bar).forEach((i) => {
      i.onchange = () => { if (setSpace(p, i.dataset.space, inOf(i.value))) { paintPlates(); update(); } else fillSpaces(); };
      i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } e.stopPropagation(); };
    });
    $('#lDelSel').onclick = () => delPlate(sel);
    $('#lDup').onclick = () => duplicate(sel);
    $('#lLibSave').onclick = async () => {
      const cust = String(L.customer || '').trim();
      if (!cust) { flashMsg('Fill in Customer first, so the plate is kept under that customer.'); $('[data-l="customer"]')?.focus(); return; }
      try {
        const have = (await api('/api/platelib?customer=' + encodeURIComponent(cust))).plates || [];
        const mine = libKey({ customer: cust, kind: p.kind, img: p.img || '', text: p.text || '', width: p.width, plen: p.plen }), dup = have.find((x) => libKey(x) === mine);
        if (dup) { flashMsg(`Already in the library under ${cust}${dup.name ? ` as "${dup.name}"` : ''}.`); return; }
      } catch { /* can't check: save anyway */ }
      const name = prompt('Name for this plate in the library:', (String(p.text || '').split('\n')[0] || (p.img ? cust + ' logo' : 'Plate')).slice(0, 80));
      if (name === null) return;
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      try {
        await api('/api/platelib?id=' + id, { method: 'PUT', body: JSON.stringify({ customer: cust, name, kind: p.kind, text: p.text || '', img: p.img || '', width: p.width || '', plen: p.plen || '', turn: angleOf(p), keepShape: !!p.keepShape, fsz: p.fsz || '', ta: p.ta || '', savedBy: ($('#lName') && $('#lName').value.trim()) || '' }) });
        flashMsg(`Saved to the library under ${cust}.`);
        if ($('#lLib') && !$('#lLib').hidden && window.__layPaintLib) window.__layPaintLib();
      } catch (e) { flashMsg(e.message); }
    };
    $('#lCopyM').onclick = () => { const n = copyToMatching(sel); paintPlates(); update(); flashMsg(`Copied to ${n} matching item${n === 1 ? '' : 's'}.`); };
    $('#lFlip').onclick = () => { setAngle(p, angleOf(p) === 180 ? 0 : 180); paintPlates(); update(); };
    $('#lTurn').onclick = () => { setAngle(p, angleOf(p) + 90); paintPlates(); update(); };
    $('#lPInk').onchange = (e) => {
      if (e.target.value === '+custom') { p.ink = `${$('#lPInkH').value}|${$('#lPInkN').value.trim() || 'Custom'}`; paintPlates(); update(); setTimeout(() => $('#lPInkN')?.focus(), 0); return; }
      p.ink = e.target.value; paintPlates(); update();
    };
    // custom / PMS: type the name (a known PMS fills in its color) and/or pick the color
    const setCustom = (fromName) => { const n = $('#lPInkN').value.trim(), h = fromName && pmsHex(n); if (h) $('#lPInkH').value = h.toLowerCase(); p.ink = `${$('#lPInkH').value}|${n || 'Custom'}`; paintPlates(); update(); };
    $('#lPInkN').onchange = () => setCustom(true);
    $('#lPInkN').onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); $('#lPInkN').blur(); } };
    $('#lPInkH').onchange = () => setCustom(false);
    $('#lPInkAll').onclick = () => { const v = p.ink || ''; let n = 0; L.plates.forEach((q) => { if (q.kind !== 'hole') { q.ink = v; n++; } }); paintPlates(); update(); flashMsg(`${n} print${n === 1 ? '' : 's'} set to ${v === 'black' ? 'black' : v ? 'GCMI ' + v : 'Auto'}.`); };
    if ($('#lKeep')) $('#lKeep').onclick = () => { p.keepShape = !p.keepShape; paintPlates(); update(); };
    if ($('#lFit')) $('#lFit').onclick = () => { p.fit = !p.fit; paintPlates(); update(); };
    if ($('#lSelImg')) $('#lSelImg').onchange = (e) => { const f0 = e.target.files[0]; if (f0) addImage(sel, f0); };
    $('#lDone').onclick = () => select(-1);
  } else if (undo) {
    bar.innerHTML = `<span>Deleted.</span><span class="btn-row"><button type="button" class="btn small" id="lUndo">Undo</button></span>`;
    $('#lUndo').onclick = () => { L.plates.splice(Math.min(undo.i, L.plates.length), 0, undo.p); const i = undo.i; undo = null; select(i); };
  } else bar.innerHTML = L.plates.length ? '<span class="hint">Drag a print, BMC or text to move it, or tap it and use the arrow keys / Move controls. Tap any words on the sheet to change them.</span>' : '';
}

function fill() {
  setTimeout(paintOrig, 0);
  $$('[data-l]', view).forEach((el) => { el.value = L[el.dataset.l] ?? ''; });
  if (!Array.isArray(L.details)) L.details = [];
  if (!Array.isArray(L.detailTexts)) L.detailTexts = L.detailText ? [L.detailText] : []; // older drafts had one text
  delete L.detailText;
  if (L.detailLogos === undefined) L.detailLogos = true;
  $('#lDetLogos').checked = !!L.detailLogos;
  paintDie();
  paintDetails();
  paintPlates();
  update();
}

// die-cut part of the form: show / hide, fill the boxes
function paintDie() {
  const on = dieOn();
  $('#lDieOn').checked = on; $('#lDieBox').hidden = !on; $('#lPanelBox').hidden = on;
  $('#lDieBoxOnly').hidden = on || L.dieBox !== 'yes';
  $$('[data-die]', view).forEach((el) => { if (document.activeElement !== el) el.value = L[el.dataset.die] ?? ''; });
  const g = dieGeom();
  $('#lDieInfo').textContent = (L.dieImg ? 'Die drawing added. ' : '') + (g.ok ? `Trim: ${fmtIn(g.trimL)} each end, ${fmtIn(g.trimW)} top and bottom.` : '');
  $('#lDieImgDel').hidden = !L.dieImg; $('#lDieErase').hidden = !L.dieImg; $('#lDieStraight').hidden = !L.dieImg;
  if (!L.dieImg) eraseMode = false;
  $('#lDieErase').textContent = eraseMode ? 'Done erasing' : 'Erase part of drawing'; $('#lDieErase').classList.toggle('primary', eraseMode);
  view.classList.toggle('lay-erasing', eraseMode);
  const sumOf = (k) => nums(L[k]).reduce((a, b) => a + b, 0), bw = sumOf('boxWidthPanels'), bl = sumOf('boxLengthPanels');
  const off = (bw && g.dW && Math.abs(bw - g.dW) > 1 / 32) || (bl && g.dL && Math.abs(bl - g.dL) > 1 / 32);
  $('#lBoxInfo').innerHTML = !bw && !bl ? 'No box panels yet: pick the style and fill them, or type them in.' : `<span>Box panels add up to ${fmtIn(bw)} × ${fmtIn(bl)}.</span>${off ? ' <b style="color:#b45309">Not the die blank size.</b>' : ''}${L.boxEst === 'yes' ? ' <span>Estimate from the style: check against the die.</span>' : ''}`;
}
function onInput(e) {
  const t = e.target;
  const typed = t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['checkbox', 'file', 'radio'].includes(t.type));
  // Typed boxes are handled as you type ("input"); dropdowns and checkboxes when picked ("change"). Handling both would
  // redraw the sheet a second time when a box loses focus, right under the mouse, and swallow the click on the sheet.
  if (typed ? e.type !== 'input' : e.type !== 'change') return;
  histTyping = typed;
  if (t.dataset.img !== undefined) { if (e.type === 'change' && t.files[0]) addImage(+t.dataset.img, t.files[0]); return; }
  if (t.id === 'lDieOn') { setDieCut(t.checked); paintDie(); paintPP(); paintPlates(); update(); return; }
  if (t.dataset.die) {
    const k = t.dataset.die; L[k] = t.value;
    if (['dieW', 'dieL', 'upL', 'upW'].includes(k) && L.sheetAuto !== 'no') autoSheet();
    if (k === 'sheetW' || k === 'sheetL') L.sheetAuto = 'no';
    if (k === 'boxWidthPanels' || k === 'boxLengthPanels') L.boxEst = ''; // typed by hand: no longer an estimate
    syncDiePanels(); paintDie(); update(); return;
  }
  if (t.dataset.l) { const k = t.dataset.l; if (k === 'lengthPanels' || k === 'widthPanels') { keepPlace(() => { L[k] = t.value; }); if (L.plates.length) paintPlates(); } else L[k] = t.value; if (k === 'widthPanels') paintPP(); update(); return; }
  const row = t.closest('[data-plate]');
  if (row) {
    const p = L.plates[+row.dataset.plate];
    const k = t.dataset.p;
    if (!p || !k) return;
    if (k === 'dims') { p.nodim = !t.checked; update(); return; }
    if (k === 'size') { p.nosize = !t.checked; update(); return; }
    if (k === 'turn') { setAngle(p, +t.value); update(); return; }
    if (k === 'hingeSide') { setAngle(p, t.value === 'bottom' ? 180 : 0); update(); return; }
    if (k === 'hole') { p.hole = t.value === 'hinge' ? 'hinge' : 'cut'; paintPlates(); update(); return; }
    if (k === 'fsz') { p.fsz = t.value === '' ? '' : clampFs(t.value); update(); return; }
    p[k] = k === 'flip' || k === 'hl' ? t.checked : k === 'panel' ? +t.value : t.value;
    if (k === 'test' || k === 'wall') { const r = BMC[p.wall === 'double' ? 'double' : 'single'][p.test === 'Mullen' ? 'Mullen' : 'ECT']; if (!r[p.rating]) p.rating = p.test === 'Mullen' ? (p.wall === 'double' ? '275' : '200') : (p.wall === 'double' ? '48' : '32'); }
    if (k === 'test' || k === 'wall' || k === 'rating') { paintPlates(); }
    update();
  }
}

function update() {
  saveDraft();
  snap();
  const wp = nums(L.widthPanels), lp = nums(L.lengthPanels), bw = pin(L.blankW), bl = pin(L.blankL);
  const chk = (a, b, what) => !a.length ? '' : `Adds up to <b>${f(sum(a))}"</b>${isFinite(b) ? (near(sum(a), b) ? ` <span class="pill ok">matches the blank ${what}</span>` : ` <span class="pill warn">blank ${what} is ${f(b)}"</span>`) : ''}`;
  $('#lWChk').innerHTML = chk(wp, bw, 'width');
  $('#lLChk').innerHTML = lp.length ? chk(lp, bl, 'length').replace(/<span class="pill warn">blank length is ([^<]+)<\/span>/, (m, x) => `<span class="hint">scored length · blank is ${x}</span>`) : '';
  paintPP();
  $('#lSheet').innerHTML = sheetHtml(L, sel);
  paintWarn();
  paintSelBar();
  fit();
}

// ---- sheet geometry in inches (same rules as the drawing) ----
function geom(d = L) {
  const wp = nums(d.widthPanels), lp = nums(d.lengthPanels), bl = pin(d.blankL), bw = pin(d.blankW);
  const rows = wp.length ? wp : [isFinite(bw) && bw > 0 ? bw : 1];
  const totL = lp.length ? sum(lp) : (isFinite(bl) && bl > 0 ? bl : 100);
  const scores = [0]; lp.forEach((v) => scores.push(scores[scores.length - 1] + v));
  const tab = rows.length >= 2 && lp.length >= 4 && (d.glueTab === 'on' || (d.glueTab !== 'off' && lp[0] > 0 && lp[0] <= 2.5));
  // slots: cut at each score in the top and bottom flap rows (on with the glue tab, or set on / off by hand)
  const slotsOn = rows.length >= 2 && (d.slots === 'on' || (!d.slots && tab));
  const flap = new Set(!tab && !slotsOn ? [] : rows.length >= 3 ? [0, rows.length - 1] : [rows[0] <= rows[1] ? 0 : 1]);
  // drawing scale (x1 - x0 = 786; a die-cut sheet is drawn to scale, so its width may limit it)
  const pxIn = dieOn(d) ? dieScale(totL, sum(rows), 270, d.dieHideBox === 'yes') : 786 / totL;
  return { wp, lp, rows, totL, scores, tab, flap, slotsOn, pxIn };
}
// Inches an item covers along the length: [start, end]
function span(p, g) {
  const s = pin(p.start);
  if (!isFinite(s)) return null;
  let w;
  if (p.kind === 'bmc') w = BMC_IN;
  else if (p.kind === 'text') w = textAlongPx(p) / g.pxIn;
  else w = isFinite(pin(p.width)) && pin(p.width) > 0 ? pin(p.width) : g.totL * 0.1;
  return [s, s + w];
}
const itemName = (p) => (p.kind === 'bmc' ? 'BMC' : p.kind === 'hole' ? (isHinge(p) ? 'Hinged hand hole' : 'Hand hole') : p.kind === 'text' ? `Text "${String(p.text || '').split('\n')[0].slice(0, 22)}"` : `Plate${p.text ? ` "${String(p.text).split('\n')[0].slice(0, 22)}"` : ''}`);

// ---- placement warnings: crossing a score, off the blank, on the glue tab, overlapping, no width ----
// Panel sizes should add up to the blank size: the length may run up to about 1" short (trim), the width must match
function totalsCheck(g = geom()) {
  if (dieOn()) { // die-cut: the dies have to fit on the sheet
    const dg = dieGeom(); if (!dg.ok) return [{ i: null, msg: 'Die-cut sheet: type the die blank size and the sheet size.' }];
    const w = [];
    if (dg.trimL < -1e-6) w.push({ i: null, msg: `The die blanks (${dg.uL} × ${f(dg.dL)}") are longer than the sheet (${f(dg.sL)}").` });
    if (dg.trimW < -1e-6) w.push({ i: null, msg: `The die blanks (${dg.uW} × ${f(dg.dW)}") are wider than the sheet (${f(dg.sW)}").` });
    return w;
  }
  const out = [], bl = pin(L.blankL), bw = pin(L.blankW), sumW = g.rows.reduce((a, b) => a + b, 0);
  const say = (d) => `${f(Math.abs(d))}" ${d > 0 ? 'short' : 'over'}`;
  if (g.lp.length && bl > 0) { const d = bl - g.totL; if (d > 1 + 1e-6 || d < -1 / 16) out.push({ i: null, msg: `Length panels add up to ${f(g.totL)}" but the blank length is ${f(bl)}" (${say(d)}). Check the panel sizes.` }); }
  if (g.rows.length && bw > 0) { const d = bw - sumW; if (Math.abs(d) > 1 / 4) out.push({ i: null, msg: `Width panels add up to ${f(sumW)}" but the blank width is ${f(bw)}" (${say(d)}). Check the panel sizes.` }); }
  return out;
}
function placementWarnings() {
  const g = geom(), out = [], tol = 1 / 32;
  out.push(...totalsCheck(g));
  const items = L.plates.map((p, i) => ({ p, i, sp: span(p, g) }));
  items.forEach(({ p, i, sp }) => {
    if (!sp) return;
    const [a, b] = sp, who = `${itemName(p)} on P${p.panel}`;
    if (hasW(p) && !(isFinite(pin(p.width)) && pin(p.width) > 0)) out.push({ i, msg: `${who} has no width. Fill in Width so the distances are right.` });
    else if (isEst(p)) out.push({ i, msg: `${who}: the layout sheet didn't give its ${p._estAt && !p._estAt.width ? 'position' : 'size or position'}, so its measurements (marked ≈) are a guess. Type the real Start / Width or drag it into place.` });
    if (a < -tol || b > g.totL + tol) out.push({ i, msg: `${who} runs off the end of the blank.` });
    if (g.tab && g.flap.has(p.panel - 1) && a < g.lp[0] - tol) out.push({ i, msg: `${who} is beside the ${jointName(L).toLowerCase()} tab, where there is no flap.` });
    else if (g.tab && a < g.lp[0] - tol && p.kind !== 'text') out.push({ i, msg: `${who} sits on the ${jointName(L).toLowerCase()} tab.` });
    const sc = g.scores.slice(1, -1).find((x) => x > a + tol && x < b - tol);
    if (sc !== undefined && !(g.tab && sc === g.lp[0] && a < g.lp[0] - tol)) out.push({ i, msg: `${who} crosses the ${g.slotsOn && g.flap.has(p.panel - 1) ? 'slot' : 'score'} at ${f(sc)}".` });
  });
  for (let x = 0; x < items.length; x++) for (let y = x + 1; y < items.length; y++) {
    const A = items[x], B = items[y];
    if (!A.sp || !B.sp || A.p.panel !== B.p.panel || A.p.kind === 'text' && B.p.kind === 'text') continue;
    const ov = Math.min(A.sp[1], B.sp[1]) - Math.max(A.sp[0], B.sp[0]);
    if (ov > 1 / 16 && Math.abs((+A.p.dy || 0) - (+B.p.dy || 0)) < 0.3) out.push({ i: B.i, msg: `${itemName(A.p)} and ${itemName(B.p)} overlap on P${A.p.panel}.` });
  }
  return out;
}
function paintWarn() {
  const box = $('#lWarn');
  if (!box) return;
  const w = placementWarnings();
  box.innerHTML = w.length ? `<div class="alert warn lay-warn"><b>Check placement</b> <span class="hint">(not printed)</span><ul>${w.slice(0, 8).map((x) => `<li>${x.i == null ? esc(x.msg) : `<a href="#" data-wsel="${x.i}">${esc(x.msg)}</a>`}</li>`).join('')}</ul></div>` : '';
  $$('[data-wsel]', box).forEach((a) => a.onclick = (e) => { e.preventDefault(); select(+a.dataset.wsel); });
}

// ---- duplicate: copy an item onto the next panel of the same size, same spot within it ----
// Center an item left-right inside the length panel it sits in (the panel under its middle).
// die-cut: the box panel (picture 2) under a spot on the sheet, as [from, to] in sheet inches, across the length ('L') or the width ('W')
function dieBoxSeg(ax, at) {
  const g = dieGeom(), trim = ax === 'L' ? g.trimL : g.trimW, die = ax === 'L' ? g.dL : g.dW;
  const panels = nums(ax === 'L' ? L.boxLengthPanels : L.boxWidthPanels), list2 = panels.length ? panels : [die];
  const k0 = Math.floor(Math.max(0, at - trim) / (die || 1)), base = trim + Math.min(k0, (ax === 'L' ? g.uL : g.uW) - 1) * die; // which die piece (2-up or more)
  let a = base;
  for (const v of list2) { if (at < a + v - 1e-6) return [a, a + v]; a += v; }
  return [a - list2[list2.length - 1], a];
}
function centerItem(i) {
  const p = L.plates[i];
  if (!p) return;
  const g = geom(), sp = span(p, g);
  if (!sp) return;
  const w = sp[1] - sp[0], mid = (sp[0] + sp[1]) / 2;
  if (dieOn()) { const [a2, b2] = dieBoxSeg('L', mid); p.start = f(Math.round(Math.max(a2, a2 + (b2 - a2 - w) / 2) * 16) / 16); paintPlates(); update(); return; }
  let a = 0, b = g.totL;
  if (g.lp.length) { const k = Math.max(0, g.scores.findIndex((x, j) => j < g.lp.length && mid >= x - 1e-6 && mid < g.scores[j + 1] + 1e-6)); a = g.scores[k]; b = g.scores[k + 1]; }
  p.start = f(Math.round(Math.max(a, a + (b - a - w) / 2) * 16) / 16);
  paintPlates(); update();
}

function duplicate(i) {
  const p = L.plates[i];
  if (!p) return;
  const g = geom(), c = JSON.parse(JSON.stringify(p));
  const s = pin(p.start), sp = span(p, g);
  if (isFinite(s) && g.lp.length) {
    const k = g.scores.findIndex((x, j) => j < g.lp.length && s >= x - 1e-6 && s < g.scores[j + 1] - 1e-6);
    const len = g.lp[k], off = s - g.scores[k];
    const same = g.lp.map((v, j) => j).filter((j) => j !== k && Math.abs(g.lp[j] - len) <= 0.13);
    const taken = (j) => L.plates.some((q) => q !== p && q.panel === p.panel && (q.kind || 'plate') === (p.kind || 'plate') && isFinite(pin(q.start)) && pin(q.start) >= g.scores[j] - 1e-6 && pin(q.start) < g.scores[j + 1] - 1e-6);
    const j = same.find((x) => x > k && !taken(x)) ?? same.find((x) => !taken(x));
    if (j !== undefined) c.start = f(Math.round((g.scores[j] + Math.min(off, g.lp[j] - (sp ? sp[1] - sp[0] : 0))) * 16) / 16);
    else if (sp) c.start = f(Math.min(g.totL - (sp[1] - sp[0]), sp[1] + 1));
  } else if (sp) c.start = f(sp[1] + 1);
  L.plates.splice(i + 1, 0, c);
  sel = i + 1; undo = null;
  paintPlates(); update();
}

function paintPP() {
  const n = Math.max(nums(L.widthPanels).length, 1);
  L.printPanels = L.printPanels.filter((p) => p <= n);
  const box = $('#lPP');
  const html = Array.from({ length: n }, (_, i) => `<button type="button" data-pp="${i + 1}" aria-pressed="${L.printPanels.includes(i + 1)}">P${i + 1}</button>`).join('');
  if (box.innerHTML !== html) {
    box.innerHTML = html;
    $$('[data-pp]', box).forEach((b) => b.onclick = () => {
      const k = +b.dataset.pp;
      L.printPanels = L.printPanels.includes(k) ? L.printPanels.filter((x) => x !== k) : [...L.printPanels, k].sort((a, c) => a - c);
      update();
    });
  }
}

function paintPlates() {
  const n = Math.max(nums(L.widthPanels).length, 1);
  const opt = (v, cur, label = v) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  $('#lPlates').innerHTML = L.plates.length ? L.plates.map((p, i) => {
    const kind = p.kind || 'plate';
    const head = `<div class="field"><label>${kind === 'bmc' ? 'BMC on' : kind === 'text' ? 'Text on' : kind === 'hole' ? 'Hand hole on' : 'Panel'}</label><select data-p="panel">${Array.from({ length: Math.max(n, p.panel) }, (_, k) => opt(k + 1, p.panel, 'P' + (k + 1))).join('')}</select></div>
      <div class="field"><label>Start (in)</label><input type="text" inputmode="decimal" data-p="start" value="${esc(p.start)}"></div>`;
    // Each row: fields across the top, then the copy box, picture buttons and the options line.
    let top = '', body = '';
    if (kind === 'bmc') {
      const b = bmcOf(p), ratings = Object.keys(BMC[b.w][b.tst]);
      if (b.v && !ratings.includes(b.v)) ratings.unshift(b.v);
      top = `<div class="field"><label>Test</label><select data-p="test">${opt('ECT', b.tst)}${opt('Mullen', b.tst, 'Mullen (burst)')}</select></div>
        <div class="field"><label>Wall</label><select data-p="wall">${opt('single', b.w, 'Single')}${opt('double', b.w, 'Double')}</select></div>
        <div class="field"><label>Rating</label><select data-p="rating">${ratings.map((r) => opt(r, b.v, b.tst === 'ECT' ? r + ' ECT' : r + ' lb')).join('')}</select></div>`;
      body = `<div class="hint bmc-vals">${b.row ? `Size limit ${b.row[1]}" · Gross wt ${b.row[0]} lbs${b.row[2] ? ` · Facings ${b.row[2]} lbs/MSF` : ''}` : 'Not a standard rating. Check the values on the stamp.'}</div>`;
    } else if (kind === 'hole') {
      top = `<div class="field"><label>Type</label><select data-p="hole">${opt('cut', p.hole || 'cut', 'Cut-out')}${opt('hinge', p.hole || 'cut', 'Hinged')}</select></div>
        <div class="field"><label>Width (in)</label><input type="text" inputmode="decimal" data-p="width" value="${esc(p.width)}"></div><div class="field"><label>Length (in)</label><input type="text" inputmode="decimal" data-p="plen" value="${esc(p.plen || '')}" title="Top to bottom"></div>`;
      body = isHinge(p) ? `<div class="field" style="max-width:220px"><label>Hinge (fold line) on</label><select data-p="hingeSide">${opt('top', angleOf(p) === 180 ? 'bottom' : 'top', 'Top edge')}${opt('bottom', angleOf(p) === 180 ? 'bottom' : 'top', 'Bottom edge')}</select></div>` : '';
    } else if (kind === 'text') {
      top = `<div class="field"><label>Font size</label><input type="number" min="4" max="40" step="0.5" data-p="fsz" value="${textFs(p)}"></div><div class="field"><label>Text align</label><select data-p="ta">${opt('left', p.ta || 'left', 'Left')}${opt('center', p.ta || 'left', 'Center')}${opt('right', p.ta || 'left', 'Right')}</select></div>`;
      body = `<div class="field"><label>Text</label><textarea data-p="text" rows="2" placeholder="Type anything (Enter = new line)">${esc(p.text)}</textarea></div>
        <div class="field" style="max-width:180px"><label>Letter height (band type)</label><select data-p="tin">${TEXT_SIZES.map(([v, n]) => `<option value="${v}" ${String(textIn(p)) === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`;
    } else {
      top = `<div class="field"><label>Width (in)</label><input type="text" inputmode="decimal" data-p="width" value="${esc(p.width)}"></div><div class="field"><label>Length (in)</label><input type="text" inputmode="decimal" data-p="plen" value="${esc(p.plen || '')}" placeholder="Auto" title="Plate size top to bottom (across the panel). Blank = fit the copy."></div><div class="field"><label>Font size</label><input type="number" min="4" max="40" step="0.5" data-p="fsz" value="${+p.fsz > 0 ? p.fsz : ''}" placeholder="Auto"></div><div class="field"><label>Text align</label><select data-p="ta">${opt('left', p.ta || 'center', 'Left')}${opt('center', p.ta || 'center', 'Center')}${opt('right', p.ta || 'center', 'Right')}</select></div>`;
      body = `<div class="field"><label>Copy on the plate</label><textarea data-p="text" rows="2">${esc(p.text)}</textarea></div>
        <div class="plate-img">${p.img ? `<img src="${p.img}" alt="Logo">` : ''}<label class="btn small">${p.img ? 'Change image' : 'Add image'}<input type="file" accept="image/*" hidden data-img="${i}"></label>${p.img ? `<button type="button" class="btn small ghost" data-noimg="${i}">Remove image</button>` : ''}</div>`;
    }
    return `
    <div class="plate-row k-${kind}${i === sel ? ' sel' : ''}" data-plate="${i}">
      <div class="pr-top">${head}${top}</div>
      ${body}
      <div class="pr-opts">
        ${kind === 'hole' ? '' : `<label class="chk">Turn <select data-p="turn">${TURNS.map(([a, n]) => `<option value="${a}" ${angleOf(p) === a ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`}
        <label class="chk"><input type="checkbox" data-p="hl" ${p.hl ? 'checked' : ''}> Highlight</label>
        ${kind !== 'text' ? `<label class="chk"><input type="checkbox" data-p="dims" ${p.nodim ? '' : 'checked'}> Distances</label>` : ''}
        ${hasW(p) ? `<label class="chk"><input type="checkbox" data-p="size" ${p.nosize ? '' : 'checked'}> Show size</label>` : ''}
        <button type="button" class="btn small ghost" data-dup="${i}">Duplicate</button>
        <button type="button" class="btn small ghost danger" data-del="${i}" aria-label="Remove">✕</button>
      </div>
    </div>`; }).join('') : '<p class="hint" style="margin:0">Nothing on the sheet yet.</p>';
  $$('[data-del]', $('#lPlates')).forEach((b) => b.onclick = () => delPlate(+b.dataset.del));
  $$('[data-dup]', $('#lPlates')).forEach((b) => b.onclick = () => duplicate(+b.dataset.dup));
  $$('[data-noimg]', $('#lPlates')).forEach((b) => b.onclick = () => { const p = L.plates[+b.dataset.noimg]; if (p) { p.img = ''; paintPlates(); update(); } });
}

function fit() {
  const wrap = $('#lWrap'), sh = wrap && wrap.firstElementChild && wrap.querySelector('.lsheet');
  if (!sh) return;
  const k = Math.min(1, wrap.clientWidth / 1000);
  sh.style.transform = `scale(${k})`;
  wrap.style.height = Math.ceil(sh.offsetHeight * k) + 'px';
}

// ---- logo images on plates ----
// Shrink a canvas region to a small JPEG data URL (max 520 px wide), trimming white margins; rotate 180° when asked.
// a picture turned a quarter turn clockwise
function turnImg(src) {
  return new Promise((ok) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalHeight; c.height = im.naturalWidth; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(im, 0, 0); ok(c.toDataURL('image/jpeg', 0.85)); }; im.onerror = () => ok(src); im.src = src; });
}
// ---- a scanned die drawing: turn it straight (a scan is often a degree or two off) and cut it to the die line's own edges ----
// The die line on a CAD / scanned drawing: black and red pixels, joined into pieces; the biggest piece is the die (the page
// frame and title block are mostly empty boxes and text). Blue (dimension marks) and grey haze go, and so does the dark edge of
// anything blue. Returns { img, w, h } cut to the die, or null when no clear die is found.
function isolateDie(id) {
  const W = id.width, H = id.height, px = id.data, N = W * H;
  const red = new Uint8Array(N), blue = new Uint8Array(N), lumA = new Float32Array(N);
  for (let i = 0, k = 0; i < N; i++, k += 4) { const r = px[k], g = px[k + 1], b = px[k + 2], l = r * 0.3 + g * 0.59 + b * 0.11; lumA[i] = l;
    if (r > g + 40 && r > b + 25 && r > 90) red[i] = 1; else if ((b > r + 12 && b >= g - 6 && b > 60) || (b > r + 5 && b > 60 && l < 235)) blue[i] = 1; }
  // grow a mask by rad pixels (box window, from a summed table)
  const grow = (m, rad) => { const S = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += m[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
    const o = new Uint8Array(N);
    for (let y = 0; y < H; y++) { const y0 = Math.max(0, y - rad), y1 = Math.min(H, y + rad + 1);
      for (let x = 0; x < W; x++) { const x0 = Math.max(0, x - rad), x1 = Math.min(W, x + rad + 1);
        if (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0] > 0) o[y * W + x] = 1; } }
    return o; };
  const nearB = grow(blue, 3), keep = new Uint8Array(N);
  for (let i = 0; i < N; i++) keep[i] = red[i] || (lumA[i] < 150 && !blue[i] && !(nearB[i] && lumA[i] > 95)) ? 1 : 0;
  const joined = grow(keep, 2);
  // label the pieces
  const lab = new Int32Array(N), stack = new Int32Array(N), cnt = [0], bb = [null];
  let n = 0;
  for (let i = 0; i < N; i++) { if (!joined[i] || lab[i]) continue;
    n++; let sp = 0, c = 0, x0 = W, y0 = H, x1 = 0, y1 = 0; stack[sp++] = i; lab[i] = n;
    while (sp) { const j = stack[--sp], x = j % W, y = (j - x) / W; c++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && joined[j - 1] && !lab[j - 1]) { lab[j - 1] = n; stack[sp++] = j - 1; }
      if (x < W - 1 && joined[j + 1] && !lab[j + 1]) { lab[j + 1] = n; stack[sp++] = j + 1; }
      if (y > 0 && joined[j - W] && !lab[j - W]) { lab[j - W] = n; stack[sp++] = j - W; }
      if (y < H - 1 && joined[j + W] && !lab[j + W]) { lab[j + W] = n; stack[sp++] = j + W; } }
    cnt.push(c); bb.push([x0, y0, x1, y1]); }
  let best = 0; for (let k = 1; k <= n; k++) if (!best || cnt[k] > cnt[best]) best = k;
  if (!best) return null;
  const [X0, Y0, X1, Y1] = bb[best], dw = X1 - X0 + 1, dh = Y1 - Y0 + 1, big = Math.max(dw, dh);
  if (dw < W * 0.3 && dh < H * 0.3) return null;
  // other pieces inside the die that are real shapes (a cut-out slot or hole), not a stray line or a number
  const ok = new Uint8Array(n + 1); ok[best] = 1;
  for (let k = 1; k <= n; k++) { if (k === best) continue; const [a, b2, c2, d] = bb[k];
    if (a >= X0 && c2 <= X1 && b2 >= Y0 && d <= Y1 && Math.max(c2 - a, d - b2) > big * 0.04 && Math.min(c2 - a, d - b2) > big * 0.015) ok[k] = 1; }
  const out = new ImageData(dw, dh), op = out.data; op.fill(255);
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) { const i = y * W + x; if (!keep[i] || !ok[lab[i]]) continue;
    const k = i * 4, o = ((y - Y0) * dw + (x - X0)) * 4; op[o] = px[k]; op[o + 1] = px[k + 1]; op[o + 2] = px[k + 2]; }
  return { img: out, w: dw, h: dh };
}
async function straightenTrim(url) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const W = img.naturalWidth, H = img.naturalHeight; if (!W || !H) return url;
  // the CAD drawing's dimension lines, arrows and numbers are blue: wipe anything blue (black cut lines and red scores stay)
  const cb = document.createElement('canvas'); cb.width = W; cb.height = H; const gb = cb.getContext('2d'); gb.fillStyle = '#fff'; gb.fillRect(0, 0, W, H); gb.drawImage(img, 0, 0);
  const id = gb.getImageData(0, 0, W, H), px = id.data;
  for (let k = 0; k < px.length; k += 4) { const r = px[k], g = px[k + 1], b = px[k + 2]; if ((b > r + 12 && b >= g - 6 && b > 60) || r * 0.3 + g * 0.59 + b * 0.11 > 215) { px[k] = px[k + 1] = px[k + 2] = 255; } } // blue, and the faint paper / scan haze
  gb.putImageData(id, 0, 0);
  // a small black-and-white copy to measure on
  const sm = Math.min(1, 500 / Math.max(W, H)), w = Math.max(1, Math.round(W * sm)), h = Math.max(1, Math.round(H * sm));
  const dark = (cv, cw, ch) => { const d = cv.getContext('2d').getImageData(0, 0, cw, ch).data, pts = [];
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const k = (y * cw + x) * 4; if (d[k] * 0.3 + d[k + 1] * 0.59 + d[k + 2] * 0.11 < 150) pts.push(x, y); } return pts; };
  const c0 = document.createElement('canvas'); c0.width = w; c0.height = h; const g0 = c0.getContext('2d'); g0.fillStyle = '#fff'; g0.fillRect(0, 0, w, h); g0.drawImage(cb, 0, 0, w, h);
  const pts = dark(c0, w, h); if (pts.length < 50) return cb.toDataURL('image/jpeg', 0.85);
  // the turn that lines the long straight lines up with the rows best (-4° … 4°)
  let best = 0, bestScore = -1;
  for (let a = -4; a <= 4.001; a += 0.25) {
    const r = (a * Math.PI) / 180, sn = Math.sin(r), cs = Math.cos(r), bins = new Map();
    for (let i = 0; i < pts.length; i += 2) { const yy = Math.round(-pts[i] * sn + pts[i + 1] * cs); bins.set(yy, (bins.get(yy) || 0) + 1); }
    let sc = 0; bins.forEach((v) => { sc += v * v; });
    if (sc > bestScore) { bestScore = sc; best = a; }
  }
  // turn the full picture, white behind
  const rad = (best * Math.PI) / 180, c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
  const g1 = c1.getContext('2d'); g1.fillStyle = '#fff'; g1.fillRect(0, 0, W, H); g1.translate(W / 2, H / 2); g1.rotate(-rad); g1.drawImage(cb, -W / 2, -H / 2);
  // keep only the die line itself: black cut lines and red scores joined into one drawing; drops the title block, frame,
  // notes ("PRINTED SIDE UP"), dimension marks and anything else that is not part of the die
  try {
    const c3 = document.createElement('canvas'); c3.width = W; c3.height = H; const g3 = c3.getContext('2d'); g3.fillStyle = '#fff'; g3.fillRect(0, 0, W, H);
    g3.translate(W / 2, H / 2); g3.rotate(-rad); g3.drawImage(img, -W / 2, -H / 2); g3.setTransform(1, 0, 0, 1, 0, 0);
    const die = isolateDie(g3.getImageData(0, 0, W, H));
    if (die) { const o = document.createElement('canvas'); o.width = die.w; o.height = die.h; o.getContext('2d').putImageData(die.img, 0, 0); return o.toDataURL('image/png'); }
  } catch (e) { console.warn('die isolate', e); }
  // cut to the die line: the rows / columns that hold real lines (a few dark pixels), ignoring specks
  const c2 = document.createElement('canvas'); c2.width = w; c2.height = h; const g2 = c2.getContext('2d'); g2.drawImage(c1, 0, 0, w, h);
  const p2 = dark(c2, w, h), rows = new Array(h).fill(0), cols = new Array(w).fill(0);
  for (let i = 0; i < p2.length; i += 2) { cols[p2[i]]++; rows[p2[i + 1]]++; }
  const edge = (arr, min) => { let a = arr.findIndex((v) => v >= min); let b = arr.length - 1 - [...arr].reverse().findIndex((v) => v >= min); return a < 0 ? [0, arr.length - 1] : [a, b]; };
  const [y0, y1] = edge(rows, 3), [x0, x1] = edge(cols, 3);
  if (x1 - x0 < w * 0.3 || y1 - y0 < h * 0.3) return c1.toDataURL('image/jpeg', 0.85);
  const k = W / w, out = document.createElement('canvas'), ow = Math.round((x1 - x0 + 1) * k), oh = Math.round((y1 - y0 + 1) * k);
  out.width = ow; out.height = oh; out.getContext('2d').drawImage(c1, Math.round(x0 * k), Math.round(y0 * k), ow, oh, 0, 0, ow, oh);
  return out.toDataURL('image/jpeg', 0.85);
}
function toLogo(src, sx, sy, sw, sh, flip = false, stripLines = false, rot = 0, maxPx) {
  sx = Math.max(0, Math.round(sx)); sy = Math.max(0, Math.round(sy));
  sw = Math.min(src.width - sx, Math.round(sw)); sh = Math.min(src.height - sy, Math.round(sh));
  if (sw < 4 || sh < 4) return '';
  if (stripLines) {
    // drop straight drawing lines (old plate borders / score lines) that run along the edges of a cut-out
    const px = src.getContext('2d').getImageData(sx, sy, sw, sh).data;
    const dark = (x, y) => { const i = (y * sw + x) * 4; return px[i] + px[i + 1] + px[i + 2] < 520; };
    // a 3-pixel strip, so slightly wavy hand-drawn lines count too
    const colLine = (x) => { let n = 0; for (let y = 0; y < sh; y++) if (dark(x, y) || (x > 0 && dark(x - 1, y)) || (x < sw - 1 && dark(x + 1, y))) n++; return n > sh * 0.5; };
    const rowLine = (y) => { let n = 0; for (let x = 0; x < sw; x++) if (dark(x, y) || (y > 0 && dark(x, y - 1)) || (y < sh - 1 && dark(x, y + 1))) n++; return n > sw * 0.5; };
    let l = 0, r = sw - 1, t = 0, b = sh - 1;
    for (let x = 0; x < sw * 0.22; x++) if (colLine(x)) l = x + 1;
    for (let x = sw - 1; x > sw * 0.78; x--) if (colLine(x)) r = x - 1;
    for (let y = 0; y < sh * 0.18; y++) if (rowLine(y)) t = y + 1;
    for (let y = sh - 1; y > sh * 0.82; y--) if (rowLine(y)) b = y - 1;
    if (r - l > 8 && b - t > 8) { sx += l; sy += t; sw = r - l + 1; sh = b - t + 1; }
  }
  // trim near-white margins
  const d = src.getContext('2d').getImageData(sx, sy, sw, sh).data;
  let x0 = sw, y0 = sh, x1 = -1, y1 = -1;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = (y * sw + x) * 4;
    if (d[i] + d[i + 1] + d[i + 2] < 600) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 > x0 && y1 > y0) { const m = 3; sx += Math.max(0, x0 - m); sy += Math.max(0, y0 - m); sw = Math.min(x1 - x0 + 2 * m, src.width - sx); sh = Math.min(y1 - y0 + 2 * m, src.height - sy); }
  // turn the cut-out upright (pages scanned sideways), plus 180° for plates printed upside down
  const turn = ((Math.round((+rot || 0) / 90) * 90) + (flip ? 180 : 0)) % 360;
  const side = turn === 90 || turn === 270;
  const k = Math.min(1, (maxPx || 520) / (side ? sh : sw));
  const dw = Math.max(1, Math.round(sw * k)), dh = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = side ? dh : dw; c.height = side ? dw : dh;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2); g.rotate((turn * Math.PI) / 180); g.translate(-dw / 2, -dh / 2);
  g.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  return c.toDataURL('image/jpeg', 0.85);
}
function paintDetails() {
  const tb = $('#lDetTexts');
  if (tb) {
    tb.innerHTML = L.detailTexts.map((x, i) => `<div class="det-text"><textarea rows="3" data-dtx="${i}" placeholder="e.g. Fabri-Cote address, Black ink only">${esc(x)}</textarea><button type="button" class="btn small ghost danger" data-dtrm="${i}" aria-label="Remove text box">✕</button></div>`).join('');
    $$('[data-dtx]', tb).forEach((ta) => ta.oninput = () => { L.detailTexts[+ta.dataset.dtx] = ta.value; histTyping = true; update(); });
    $$('[data-dtrm]', tb).forEach((b) => b.onclick = () => { L.detailTexts.splice(+b.dataset.dtrm, 1); paintDetails(); update(); });
    const add = $('#lDetTextAdd'); if (add) add.disabled = L.detailTexts.length >= 4;
  }
  const box = $('#lDetPics');
  if (!box) return;
  box.innerHTML = L.details.map((d, i) => `<div class="det-pic"><img src="${d.img}" alt="Close-up"><input type="text" data-dcap="${i}" value="${esc(d.caption || '')}" placeholder="Caption (optional)"><button type="button" class="btn small ghost danger" data-drm="${i}" aria-label="Remove picture">✕</button></div>`).join('');
  $$('[data-drm]', box).forEach((b) => b.onclick = () => { L.details.splice(+b.dataset.drm, 1); paintDetails(); update(); });
  $$('[data-dcap]', box).forEach((inp) => inp.oninput = () => { L.details[+inp.dataset.dcap].caption = inp.value; histTyping = true; update(); });
}
async function addDetail(file) {
  try {
    if (!file.type.startsWith('image/')) throw new Error('Pick a picture (JPG or PNG) of the logo.');
    if (L.details.length >= 3) throw new Error('The detail box holds up to 3 pictures. Remove one first.');
    const c = await pageCanvas(file, 1, 1400);
    L.details.push({ img: toLogo(c, 0, 0, c.width, c.height, false), caption: '' });
    paintDetails(); update();
  } catch (e) { alert(e.message); }
}

async function addImage(i, file) {
  const p = L.plates[i];
  if (!p) return;
  try {
    if (!file.type.startsWith('image/')) throw new Error('Pick a picture (JPG or PNG) of the logo.');
    const c = await pageCanvas(file, 1, 1200);
    p.img = toLogo(c, 0, 0, c.width, c.height, false);
    paintPlates(); update();
  } catch (e) { alert(e.message); }
}
// After a read: cut each plate's logo out of the uploaded pages, using the box the AI gave.
async function cutLogos(files, aiPlates) {
  const pages = {};
  let n = 0;
  for (let i = 0; i < aiPlates.length; i++) {
    const src = aiPlates[i] && aiPlates[i].source, p = L.plates.find((x) => x._ai === i);
    const b = src && Array.isArray(src.box) && src.box.map(Number);
    if (!p || !b || b.length !== 4 || b.some((v) => !isFinite(v)) || b[2] <= b[0] || b[3] <= b[1]) continue;
    const fi = Math.max(1, Math.min(files.length, parseInt(src.file, 10) || 1)) - 1, pg = Math.max(1, parseInt(src.page, 10) || 1);
    const key = fi + ':' + pg;
    try {
      if (!pages[key]) pages[key] = await pageCanvas(files[fi], pg, 2400);
      const c = pages[key], W = c.width, H = c.height;
      const padX = (b[2] - b[0]) * 0.06 * W, padY = (b[3] - b[1]) * 0.08 * H;
      const url = toLogo(c, b[0] * W - padX, b[1] * H - padY, (b[2] - b[0]) * W + 2 * padX, (b[3] - b[1]) * H + 2 * padY, !!p.flip, true, +src.rotation || 0);
      if (url) { p.img = url; n++; }
    } catch (e) { console.warn('logo cut', e); }
  }
  L.plates.forEach((p) => delete p._ai);
  return n;
}

// ---- edit text right on the sheet ----
const LABELS = { customer: 'Customer', shipTo: 'Ship to', fileNo: 'File #', plateNo: 'Plate #', design: 'Design no.', ident: 'Ident', style: 'Style', size: 'Size (L × W × D)', board: 'Board / flute',
  blank: 'Blank size (width x length)',  print: 'Print / ink', routing: 'Routing', view: 'View', origDate: 'Original date', revDate: 'Revision date', sales: 'Sales', designer: 'Designer', approved: 'Approved by' };
// Changing a panel size must not move the print off its measurements: each item keeps its distance from the score on its
// left (length panels) and its distance from the top score of its row (width panels), in inches.
function placeSnap() {
  const g0 = geom();
  return { nL: g0.lp.length, nRows: g0.rows.length, items: L.plates.map((p) => {
    const st = pin(p.start), k = isFinite(st) ? g0.scores.findIndex((x, j) => j < g0.scores.length - 1 && st >= x - 1e-6 && st < g0.scores[j + 1] - 1e-6) : -1;
    const row = g0.rows[p.panel - 1];
    return { p, start: p.start, dy: p.dy, est: p._estAt ? p._estAt.start : undefined, k, off: k >= 0 ? st - g0.scores[k] : null, cIn: row > 0 ? (0.5 + (+p.dy || 0)) * row : null };
  }) };
}
// put every item back at its measurements from the snapshot (panel count changed while typing: back where it was)
function applySnap(snap) {
  const g1 = geom(), sameL = snap.nL === g1.lp.length && g1.lp.length > 0, sameW = snap.nRows === g1.rows.length;
  snap.items.forEach((o) => {
    const p = o.p; if (!L.plates.includes(p)) return;
    p.start = sameL && o.k >= 0 && g1.scores[o.k] !== undefined ? f(Math.round((g1.scores[o.k] + o.off) * 16) / 16) : o.start;
    if (p._estAt && o.est === o.start) p._estAt.start = p.start; // still an estimate: keep it marked
    const row = g1.rows[p.panel - 1];
    p.dy = sameW && o.cIn != null && row > 0 && (+o.dy || 0) !== 0 ? Math.round(Math.max(-0.5, Math.min(0.5, o.cIn / row - 0.5)) * 10000) / 10000 : o.dy;
  });
}
let panelSnap = null; // taken when a panel-size box gets focus, so every keystroke works from the sizes before the edit
function keepPlace(change) { const snap = panelSnap || placeSnap(); change(); applySnap(snap); }
// an item whose position / size came from a guess (the layout sheet did not give it) and has not been changed since
const isEst = (p) => !!(p && p._estAt && p.start === p._estAt.start && String(p.width || '') === String(p._estAt.width || ''));
const panelList = (k) => String(L[k === 'lp' ? 'lengthPanels' : 'widthPanels'] || '').split(/[,;|]+/).map((x) => x.trim()).filter(Boolean);
function editValue(key) {
  if (key === 'blank') return L.blankW || L.blankL ? `${show(L.blankW)} x ${show(L.blankL)}` : '';
  const [k, i] = key.split(':');
  if (k === 'notes' || k === 'changes') return i === 'new' ? '' : L[k].split('\n').map((x) => x.trim()).filter(Boolean)[+i] || '';
  if (k === 'item') return (L.plates[+i] || {}).text || '';
  if (k === 'dtext') return i === 'new' ? '' : L.detailTexts[+i] || '';
  if (k === 'lp' || k === 'wp') return panelList(k)[+i] || '';
  if (k === 'flap') { const sd = key.split(':')[2], v = parseEnds(L.flapEnds)[(+i + 1) + sd], lp = nums(L.lengthPanels); return isFinite(v) ? f(v) : f(sd === 'L' ? lp[0] : lp[lp.length - 1]); }
  return L[key] ?? '';
}
function setValue(key, v) {
  v = v.trim();
  if (key === 'blank') { const m = v.split(/\s*[x×X]\s*/); L.blankW = m[0] || ''; L.blankL = m[1] || ''; return; }
  const [k, i] = key.split(':');
  if (k === 'flap') { // one row's end flap; blank or the full size = same as the other rows
    const sd = key.split(':')[2], lp = nums(L.lengthPanels), full = sd === 'L' ? lp[0] : lp[lp.length - 1], m = parseEnds(L.flapEnds), n = inOf(v);
    if (v && isFinite(n) && n >= 0 && n < full - 1e-6) m[(+i + 1) + sd] = Math.round(n * 16) / 16; else delete m[(+i + 1) + sd];
    L.flapEnds = Object.entries(m).map(([kk, vv]) => `${kk}=${fx(vv)}`).join('; ');
    return;
  }
  if (k === 'lp' || k === 'wp') { // one panel size typed on the sheet (3:05, 3 5/16 or 3.31)
    const arr = panelList(k), n = inOf(v);
    if (!(n > 0) || !arr.length) return;
    arr[+i] = fx(Math.round(n * 16) / 16);
    keepPlace(() => { L[k === 'lp' ? 'lengthPanels' : 'widthPanels'] = arr.join(', '); });
    return;
  }
  if (k === 'notes' || k === 'changes') {
    const arr = L[k].split('\n').map((x) => x.trim()).filter(Boolean);
    if (i === 'new') { if (v) arr.push(v); } else if (v) arr[+i] = v; else arr.splice(+i, 1);
    L[k] = arr.join('\n'); return;
  }
  if (k === 'dtext') { const lines = v.split('\n').map((x) => x.trimEnd()).join('\n').trim(); if (i === 'new') { if (lines && L.detailTexts.length < 4) L.detailTexts.push(lines); } else if (lines) L.detailTexts[+i] = lines; else L.detailTexts.splice(+i, 1); return; }
  if (k === 'item') { if (L.plates[+i]) L.plates[+i].text = v.split('\n').map((x) => x.trim()).filter(Boolean).join('\n'); return; }
  L[key] = key === 'view' ? (/^in/i.test(v) ? 'Inside' : 'Outside') : v;
}
function openEditor(key, anchor) {
  closeEditor();
  const card = $('.lay-preview'), cr = card.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
  const [k, i] = key.split(':');
  const label = k === 'dtext' ? (i === 'new' ? 'New text box' : 'Text box ' + (+i + 1)) : k === 'notes' ? (i === 'new' ? 'New note' : 'Note ' + (+i + 1)) : k === 'changes' ? (i === 'new' ? 'New change' : 'Change line') : k === 'item' ? ((L.plates[+i] || {}).kind === 'text' ? 'Text' : 'Copy on the plate') : k === 'lp' ? `Length panel ${+i + 1} (inches)` : k === 'flap' ? `${key.split(':')[2] === 'L' ? 'Left' : 'Right'} end flap, row ${+i + 1} only (inches; blank = same as the others)` : k === 'wp' ? `Width panel ${+i + 1} (inches)` : LABELS[key] || key;
  const multi = k === 'item' || k === 'dtext'; // text items and plate copy can have several lines
  const long = multi || k === 'notes' || k === 'changes' || key === 'customer' || key === 'shipTo';
  const box = document.createElement('div');
  box.className = 'sheet-editor';
  box.innerHTML = `<div class="lbl">${esc(label)}</div>${long ? '<textarea rows="3"></textarea>' : '<input type="text">'}${multi ? '<div class="hint">Enter = new line. Save when done.</div>' : ''}
    <div class="btn-row"><button type="button" class="btn small primary" data-ok>Save</button><button type="button" class="btn small ghost" data-x>Cancel</button>${(k === 'notes' || k === 'changes') && i !== 'new' ? '<button type="button" class="btn small ghost danger" data-rm>Delete line</button>' : ''}</div>`;
  card.appendChild(box);
  const w = Math.min(380, cr.width - 16);
  box.style.width = w + 'px';
  box.style.left = Math.max(8, Math.min(ar.left - cr.left, cr.width - w - 8)) + 'px';
  box.style.top = (ar.bottom - cr.top + 4) + 'px';
  const f = box.querySelector('input,textarea');
  f.value = editValue(key);
  f.focus(); f.select();
  const ok = () => { setValue(key, f.value); closeEditor(); fill(); };
  box.querySelector('[data-ok]').onclick = ok;
  box.querySelector('[data-x]').onclick = closeEditor;
  const rm = box.querySelector('[data-rm]'); if (rm) rm.onclick = () => { setValue(key, ''); closeEditor(); fill(); };
  f.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (!multi && !e.shiftKey))) { e.preventDefault(); ok(); }
    else if (e.key === 'Escape') closeEditor();
  });
}
function closeEditor() { $$('.sheet-editor').forEach((b) => b.remove()); }

// ---- resize a plate with its handles ----
function startResize(e) {
  const hd = e.target.closest('[data-hpi]'), svg = hd.ownerSVGElement, p = L.plates[+hd.dataset.hpi];
  if (!svg || !p) return;
  e.preventDefault(); e.stopPropagation();
  // the drawing is redrawn while dragging, so convert with whichever <svg> is on screen now
  const toSvg = (ev) => { const cur = $('#lSheet svg.ls-svg') || svg, pt = cur.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(cur.getScreenCTM().inverse()); };
  const a = toSvg(e), pxIn = (+svg.dataset.x1 - +svg.dataset.x0) / +svg.dataset.totl;
  const rows = svg.dataset.rows.split(';').map((r) => r.split(',').map(Number)), rh = (rows[p.panel - 1] || rows[0])[1];
  const rowIn = (svg.dataset.rowsin || '').split(',').map(Number)[p.panel - 1]; // panel size in inches, to turn the dragged height into inches
  const box = svg.querySelector(`[data-pi="${hd.dataset.hpi}"] .ls-pbox`);
  const w0 = isFinite(pin(p.width)) && pin(p.width) > 0 ? pin(p.width) : (box ? +box.getAttribute('width') / pxIn : 10);
  const h0 = box ? +box.getAttribute('height') : rh * 0.6;
  const kind = hd.dataset.handle;
  let raf = 0;
  hd.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const b = toSvg(ev);
    if (kind === 'w') p.width = f(Math.max(1, Math.round((w0 + (b.x - a.x) / pxIn) * 16) / 16));
    else {
      const share = Math.max(0.1, Math.min(0.98, (h0 + 2 * (b.y - a.y)) / rh));
      if (rowIn > 0) { p.plen = f(Math.max(0.5, Math.round(share * rowIn * 16) / 16)); p.hgt = 0; } else p.hgt = Math.round(share * 100) / 100;
    }
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; $('#lSheet').innerHTML = sheetHtml(L, sel); }); // at most one redraw per screen frame
  };
  const up = () => {
    hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', up); hd.removeEventListener('pointercancel', up);
    document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    dragged = true; setTimeout(() => (dragged = false), 60);
    paintPlates(); update();
  };
  // the handle is redrawn while dragging, so listen on the document
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
}

// ---- drag items on the sheet ----
// ---- erase part of the die drawing: drag a box over picture 2 (white it out of the picture) ----
let eraseMode = false;
function startErase(e) {
  const svg = e.target.closest('svg'), im = svg && svg.querySelector('image.ls-bg');
  if (!im || e.button > 0) return;
  e.preventDefault(); e.stopPropagation();
  const toSvg = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  const a = toSvg(e), ns = 'http://www.w3.org/2000/svg', box = document.createElementNS(ns, 'rect');
  box.setAttribute('fill', 'rgba(220,38,38,.15)'); box.setAttribute('stroke', '#dc2626'); box.setAttribute('stroke-dasharray', '4 3'); svg.appendChild(box);
  let b = a;
  const draw = () => { box.setAttribute('x', Math.min(a.x, b.x)); box.setAttribute('y', Math.min(a.y, b.y)); box.setAttribute('width', Math.abs(b.x - a.x)); box.setAttribute('height', Math.abs(b.y - a.y)); };
  const move = (ev) => { b = toSvg(ev); draw(); };
  const up = () => {
    svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); svg.removeEventListener('pointercancel', up); box.remove();
    const ix = +im.getAttribute('x'), iy = +im.getAttribute('y'), iw = +im.getAttribute('width'), ih = +im.getAttribute('height');
    const fx0 = (Math.min(a.x, b.x) - ix) / iw, fy0 = (Math.min(a.y, b.y) - iy) / ih, fw = Math.abs(b.x - a.x) / iw, fh = Math.abs(b.y - a.y) / ih;
    if (fw < 0.005 || fh < 0.005) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0); g.fillStyle = '#fff'; g.fillRect(fx0 * c.width, fy0 * c.height, fw * c.width, fh * c.height);
      L.dieImg = c.toDataURL('image/jpeg', 0.85); update();
    };
    img.src = L.dieImg;
  };
  svg.setPointerCapture(e.pointerId);
  svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
}
function startDrag(e) {
  if (eraseMode && e.target.closest('.ls-two2')) return startErase(e);
  if (e.target.closest('[data-hpi]')) return startResize(e);
  const g = e.target.closest('[data-pi]');
  if (!g || e.button > 0) return;
  const svg = g.ownerSVGElement, p = L.plates[+g.dataset.pi];
  if (!svg || !p) return;
  const toSvg = (ev) => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  const a = toSvg(e), x0 = +svg.dataset.x0, x1 = +svg.dataset.x1, totL = +svg.dataset.totl;
  const rows = svg.dataset.rows.split(';').map((r) => r.split(',').map(Number));
  const pxIn = (x1 - x0) / totL;
  let moved = false, dx = 0, dy = 0;
  g.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const b = toSvg(ev); dx = b.x - a.x; dy = b.y - a.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; svg.classList.add('dragging'); closeEditor(); }
    g.setAttribute('transform', `translate(${dx.toFixed(1)} ${dy.toFixed(1)})`);
  };
  const up = () => {
    g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
    svg.classList.remove('dragging');
    if (!moved) return;
    dragged = true; setTimeout(() => (dragged = false), 60);
    // picture 2 of a die-cut layout (the die-cut box): move it there, then put it back on the sheet past the trim
    const onBox = svg.dataset.box === '1', q = onBox ? boxView(L).plates[+g.dataset.pi] : p;
    if (!q || !(q.panel >= 1)) return;
    const rowsIn = (svg.dataset.rowsin || '').split(',').map(Number);
    const r0 = rows[q.panel - 1] || rows[0];
    const y = r0[0] + r0[1] / 2 + (+q.dy || 0) * r0[1] + dy;
    let k = rows.findIndex(([ry, rh]) => y >= ry && y < ry + rh);
    if (k < 0) k = y < rows[0][0] ? 0 : rows.length - 1;
    const rk = rows[k], top = rowsIn.slice(0, k).reduce((a2, b2) => a2 + b2, 0), rIn = rowsIn[k] || 1;
    const yIn = top + Math.round(Math.max(0, Math.min(rIn, ((y - rk[0]) / rk[1]) * rIn)) * 16) / 16; // to the 1/16
    const w = hasW(p) && isFinite(pin(p.width)) ? pin(p.width) : 0;
    let s = (isFinite(pin(q.start)) ? pin(q.start) : 0) + dx / pxIn;
    s = Math.max(0, Math.min(totL - w, Math.round(s * 16) / 16));
    if (onBox) {
      const dg = dieGeom();
      p.start = f(Math.round((s + dg.trimL) * 16) / 16); p.panel = 1;
      p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (yIn + dg.trimW) / dg.sW - 0.5)) * 10000) / 10000;
    } else { p.start = f(s); p.panel = k + 1; p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (yIn - top) / rIn - 0.5)) * 10000) / 10000; }
    sel = +g.dataset.pi; undo = null;
    paintPlates(); update();
  };
  g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
}

// ---- AI read ----
// Layout reads take 20–90 s, longer than a normal request may run, so they go through a background job and the page checks back.
async function aiJob(body) {
  const { id } = await api('/api/aijob', { method: 'POST', body: JSON.stringify(body) });
  const t0 = Date.now();
  while (Date.now() - t0 < 6 * 60 * 1000) {
    await new Promise((z) => setTimeout(z, 3000));
    let j;
    try { j = await api('/api/aijob?id=' + encodeURIComponent(id)); } catch (e) { if (/not found|Bad id/i.test(e.message)) throw e; continue; }
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new Error(j.error || 'AI request failed. Try again, or enter values by hand.');
  }
  throw new Error('The AI took too long. Try again.');
}
// Place an item from the AI by panel + alignment (hand-drawn layouts are not to scale).
// Returns the start in inches from the left edge of the blank, or null to use the AI's start_in.
function placeStart(src, wIn, lp) {
  const lpN = parseInt(src && src.length_panel, 10);
  if (!lp.length || !(lpN >= 1 && lpN <= lp.length)) return null;
  const left = sum(lp.slice(0, lpN - 1)), len = lp[lpN - 1], right = left + len;
  const w = Math.min(wIn, len);
  const off = src.offset_in !== null && src.offset_in !== undefined && isFinite(+src.offset_in) ? +src.offset_in : null;
  const m = Math.min(1.5, len * 0.08);
  let s;
  if (src.align === 'right') s = right - w - (off ?? m);
  else if (src.align === 'center') s = left + (len - w) / 2;
  else s = left + (off ?? m);
  return Math.round(Math.max(left, Math.min(right - w, s)) * 16) / 16;
}

async function readLayout(input) {
  const files = (Array.isArray(input) ? input : [input]).slice(0, 4);
  const msg = $('#lAiMsg');
  msg.innerHTML = `<div class="alert info"><span class="spinner"></span> Reading ${files.length > 1 ? `${files.length} files` : esc(files[0].name)}… this can take up to a minute.</div>${files.length > 1 ? `<ol class="hint lay-files">${files.map((f, i) => `<li>${esc(f.name)}${i === 0 ? ' <b>(box measurements)</b>' : i === 1 ? ' <b>(print layout)</b>' : ''}</li>`).join('')}</ol>` : ''}`;
  try {
    const list = [];
    for (const f of files) list.push({ ...(await fileToPayload(f)), name: f.name });
    origFiles = files.slice();
    const size = list.reduce((t, x) => t + x.data.length, 0);
    if (size > 5_200_000) throw new Error('Those files are too large together (max about 4 MB). Upload just the print layout, or use photos/screenshots instead of PDFs.');
    const r = await aiJob({ task: 'layout', files: list });
    const str = (x) => (x === null || x === undefined ? '' : String(x).trim());
    const arr = (x) => (Array.isArray(x) ? x : []);
    const n = arr(r.width_panels).length;
    const lp = arr(r.length_panels).map(pin).filter((v) => isFinite(v) && v > 0);
    const totL = lp.length ? sum(lp) : pin(r.blank_length);
    const pxIn = isFinite(totL) && totL > 0 ? 786 / totL : 6; // drawing scale (x1 - x0 = 786)
    const textIn = (txt, fs = 11) => (Math.max(1, ...String(txt || 'TEXT').split('\n').map((x) => x.trim().length)) * fs * 0.6 + 6) / pxIn;
    const startOf = (src, wIn) => { const ps = placeStart(src, wIn, lp); return ps !== null ? fx(ps) : src && src.start_in !== null && src.start_in !== undefined && isFinite(+src.start_in) ? fx(+src.start_in) : ''; };
    const plates = arr(r.plates).map((p, k) => {
      const lpN = parseInt(p.length_panel, 10), seg = lpN >= 1 && lpN <= lp.length ? lp[lpN - 1] : 0;
      const wIn = isFinite(+p.width_in) && +p.width_in > 0 ? +p.width_in : seg ? Math.min(seg * 0.6, 12) : 0;
      const wGiven = isFinite(+p.width_in) && +p.width_in > 0, posGiven = (p.offset_in !== null && p.offset_in !== undefined && isFinite(+p.offset_in)) || (p.start_in !== null && p.start_in !== undefined && isFinite(+p.start_in));
      const st0 = startOf(p, wIn || 10), w0 = wIn ? fx(wIn) : '';
      return {
        ...(!wGiven || !posGiven ? { _estAt: { start: st0, width: w0 } } : {}),
        panel: Math.max(1, parseInt(p.panel, 10) || 1), start: st0,
        width: w0, plen: isFinite(+p.height_in) && +p.height_in > 0 ? fx(+p.height_in) : '', text: str(p.text), ...turnOf(p), kind: 'plate', _ai: k, ink: inkCode(p.ink),
        _dx: p.die_x_in !== null && isFinite(+p.die_x_in) ? +p.die_x_in : null, _dy: p.die_y_in !== null && isFinite(+p.die_y_in) ? +p.die_y_in : null,
      };
    });
    const texts = arr(r.texts).filter((x) => x && str(x.text)).map((x) => ({ kind: 'text', panel: Math.max(1, parseInt(x.panel, 10) || 1), start: startOf(x, [90, 270].includes(+x.turn) ? (Math.max(1, str(x.text).split('\n').filter((y) => y.trim()).length) * 11 * 1.2 + 3.3) / pxIn : textIn(x.text)), text: str(x.text).split('\n').map((y) => y.trim()).filter(Boolean).join('\n'), size: 'M', ...turnOf(x) })).filter((x) => x.start !== '');
    // hand holes: 3 3/4 × 1 1/4 when the sheet gives no size; up/down from top_in when given, else a little above the middle
    const rowsIn = arr(r.width_panels).map((v) => pin(show(v)));
    const holes = arr(r.hand_holes).slice(0, 6).filter((x) => x && typeof x === 'object').map((x) => {
      const wIn = +x.width_in > 0 ? +x.width_in : 3.75, hIn = +x.height_in > 0 ? +x.height_in : 1.25, panel = Math.max(1, parseInt(x.panel, 10) || 1), rowIn = rowsIn[panel - 1];
      const dy = +x.top_in >= 0 && x.top_in !== null && rowIn > 0 ? Math.max(-0.5, Math.min(0.5, (+x.top_in + hIn / 2) / rowIn - 0.5)) : -0.2;
      return { kind: 'hole', hole: x.type === 'hinge' ? 'hinge' : 'cut', panel, start: startOf(x, wIn), width: fx(wIn), plen: fx(hIn), dy: Math.round(dy * 10000) / 10000, text: '', turn: x.type === 'hinge' && x.hinge === 'bottom' ? 180 : 0, flip: false };
    });
    let pp = arr(r.printed_panels).map((x) => parseInt(x, 10)).filter((x) => x >= 1 && (!n || x <= n));
    if (!pp.length) pp = [...new Set(plates.map((p) => p.panel))].sort((a, b) => a - b);
    L = {
      ...EMPTY(),
      customer: str(r.customer), shipTo: str(r.ship_to), fileNo: str(r.file_no), specNo: str(r.spec_no), plateNo: str(r.plate_no), design: str(r.design_no),
      ident: str(r.ident), style: str(r.style), size: str(r.size), board: str(r.board),
      mm: r.shows_mm === true ? 'on' : '', slots: r.slots === true ? (r.slots_at === 'end_panels' ? 'ends' : 'on') : '', joint: ['stitch', 'tape'].includes(String(r.joint || '').toLowerCase()) ? String(r.joint).toLowerCase() : '', blankW: show(r.blank_width), blankL: show(r.blank_length), print: str(r.print), routing: str(r.routing),
      view: r.view === 'Inside' ? 'Inside' : 'Outside',
      widthPanels: arr(r.width_panels).map(show).join(', '), lengthPanels: arr(r.length_panels).map(show).join(', '),
      printPanels: pp, plates: [...plates, ...texts, ...holes], notes: arr(r.notes).map(str).filter(Boolean).join('\n'), changes: arr(r.changes).map(str).filter(Boolean).join('\n'),
      origDate: str(r.original_date), sales: str(r.sales), designer: str(r.designer),
    };
    let bmcMsg = '';
    const bm = r.bmc;
    if (bm && bm.present) {
      const def = bmcFromBoard(L.board);
      const tst = /mullen|burst/i.test(bm.test || '') ? 'Mullen' : /ect/i.test(bm.test || '') ? 'ECT' : def.test;
      const wall = /double/i.test(bm.wall || '') ? 'double' : /single/i.test(bm.wall || '') ? 'single' : def.wall;
      const tl = lp.length ? sum(lp) : pin(L.blankL);
      const bmcIn = BMC_IN; // a BMC is 2" round
      const ps = placeStart(bm, bmcIn, lp);
      const hasPos = ps !== null || (bm.start_in !== null && bm.start_in !== undefined && isFinite(+bm.start_in));
      const bp = parseInt(bm.panel, 10);
      const panel = bp >= 1 && (!n || bp <= n) ? bp : n >= 3 ? 3 : (n || 1); // not on the sheet: the plant's usual spot, P3
      const tabK = lp.length >= 4 && lp[0] <= 2.5 ? 1 : 0; // past the glue tab
      const bStart = ps !== null ? ps : hasPos ? +bm.start_in : lp.length ? Math.round((sum(lp.slice(0, tabK)) + Math.max(0, (lp[tabK] - bmcIn) / 2)) * 16) / 16 : Math.max(0, (isFinite(tl) ? tl : 60) / 2 - 3);
      const extra = str(bm.extra_text);
      L.plates.push({ kind: 'bmc', panel, start: fx(bStart), test: tst, wall, rating: String(parseInt(bm.value, 10) || def.rating), flip: !!bm.upside_down, nodim: !!extra, dy: extra ? (bm.upside_down ? 0.2 : -0.2) : 0 });
      // size text written with the BMC goes centered under the stamp (above it when upside down)
      if (extra) L.plates.push({ kind: 'text', panel, start: fx(Math.round(Math.max(lp.reduce((a, v) => (a + v <= bStart + 1e-6 ? a + v : a), 0) + 0.25, bStart + 0.5 - textIn(extra) / 2) * 16) / 16), text: extra, size: 'M', flip: !!bm.upside_down, dy: bm.upside_down ? -0.24 : 0.24 });
      const line = `Handwritten BMC note converted to a BMC stamp${bm.written ? ` (old sheet: "${str(bm.written)}")` : ''}.`;
      L.changes = (L.changes ? L.changes + '\n' : '') + line;
      bmcMsg = ` <br>Found a BMC note and made a stamp (${esc(bmcLabel(L.plates.find((x) => x.kind === 'bmc')))}).${hasPos && bm.panel ? '' : ' Its spot was not on the sheet, so it is in the usual place (1st length panel on P3). Move it if needed.'}`;
    }
    // die-cut job: the sheet becomes the layout; the drawing's own panels place the print on the die blank, then shift by the trim
    if (r.die_cut === true) {
      const num = (v) => (+v > 0 ? fx(Math.round(+v * 16) / 16) : '');
      L.dieW = num(r.die_blank_width_in) || L.blankW; L.dieL = num(r.die_blank_length_in) || L.blankL;
      L.upL = String(Math.max(1, Math.min(12, parseInt(r.up_across_length, 10) || 1))); L.upW = String(Math.max(1, Math.min(12, parseInt(r.up_across_width, 10) || 1)));
      L.sheetW = num(r.sheet_width_in); L.sheetL = num(r.sheet_length_in); L.sheetAuto = L.sheetW && L.sheetL ? 'no' : '';
      L.leadEdge = ['top', 'bottom', 'left', 'right'].includes(r.lead_edge) ? r.lead_edge : 'top';
      L.corrAuto = ['down', 'across'].includes(r.corr_direction) ? r.corr_direction : ''; L.dieNo = str(r.die_no);
      if (!L.widthPanels && pin(L.dieW) > 0) L.widthPanels = L.dieW; // no panels shown: the blank is one panel
      if (!L.lengthPanels && pin(L.dieL) > 0) L.lengthPanels = L.dieL;
      // the sheet turned the same way as the die blank (the AI's positions are measured with the die length left to right)
      { const dw = pin(L.dieW), dl = pin(L.dieL), sw = pin(L.sheetW), sl = pin(L.sheetL);
        if (dw > 0 && dl > 0 && sw > 0 && sl > 0 && Math.abs(dw - dl) > 1 && (dw > dl) !== (sw > sl)) { L.sheetW = fx(sl); L.sheetL = fx(sw); } }
      setDieCut(true);
      // print drawn on the die line: its center on the die blank → its spot on the sheet (first blank, past the trim)
      const dg2 = dieGeom();
      if (dg2.ok) L.plates.forEach((p) => {
        if (p.kind !== 'plate' || p._dx === null || p._dx === undefined) return;
        const w = pin(p.width) > 0 ? pin(p.width) : 6, h = pin(p.plen) > 0 ? pin(p.plen) : 0;
        p.start = fx(Math.max(0, Math.round((dg2.trimL + p._dx - w / 2) * 16) / 16));
        if (p._dy !== null && p._dy !== undefined) p.dy = Math.round(Math.max(-0.5, Math.min(0.5, (dg2.trimW + p._dy) / dg2.sW - 0.5)) * 10000) / 10000;
        if (!h) p.plen = '';
      });
      // the drawing shows only the blank: estimate the box's own panels from the style (picture 2)
      // no guessing: the box style is noted, but panel sizes come only from the die drawing's own marks
      if (DIE_STYLES.some((x) => x[0] === r.die_style)) L.dieStyle = r.die_style;
      // panel sizes read off the die drawing's own marks beat the style's estimate (when they add up to the die blank)
      const dg3 = dieGeom(), real = (arr2, die) => { const v = (Array.isArray(arr2) ? arr2 : []).map(Number).filter((x) => x > 0); return v.length >= 2 && die > 0 && Math.abs(v.reduce((a2, b2) => a2 + b2, 0) - die) <= 0.3 ? v : null; };
      const pl = real(r.die_panels_length_in, dg3.dL), pw = real(r.die_panels_width_in, dg3.dW);
      // every panel size known for sure: show just the die-cut box (its own panels, the print measured from its scores);
      // the printed sheet comes back by ticking Die-cut sheet. Otherwise stay on the sheet with the die blank as one piece.
      if (pl && pw) {
        L.boxLengthPanels = pl.map(fx).join(', '); L.boxWidthPanels = pw.map(fx).join(', '); L.boxColNames = ''; L.boxRowNames = ''; L.boxEst = ''; L.boxPrintPanels = [];
        L.dieHideSheet = 'yes';
      }
      else if (DIE_STYLES.some((x) => x[0] === r.die_style)) L.dieStyle = r.die_style;
    }
    // a plate the AI found but could not place: put it in the middle (of the die blank, or of its panel) so it is not lost
    let unplaced = 0;
    L.plates.forEach((p) => {
      delete p._dx; delete p._dy;
      if (p.kind !== 'plate' || isFinite(pin(p.start))) return;
      const w = pin(p.width) > 0 ? pin(p.width) : 6, g = dieOn() ? dieGeom() : null;
      const mid = g && g.ok ? g.trimL + g.dL / 2 : (lp.length ? sum(lp) : pin(L.blankL) || 20) / 2;
      p.start = fx(Math.max(0, Math.round((mid - w / 2) * 16) / 16)); if (g && g.ok) p.dy = Math.round(((g.trimW + g.dW / 2) / g.sW - 0.5) * 10000) / 10000;
      unplaced++;
    });
    if (unplaced) bmcMsg += ` <br>${unplaced === 1 ? 'A print plate had no clear spot, so it is in the middle. Move it to the right spot.' : `${unplaced} print plates had no clear spot, so they are in the middle. Move them to the right spot.`}`;
    L.orig = Object.fromEntries(TRACK.map(([k]) => [k, L[k]]));
    fill();
    const miss = [];
    if (!L.widthPanels) miss.push('panel scores');
    if (dieOn() ? !(L.dieW && L.dieL) : !(L.blankW && L.blankL)) miss.push(dieOn() ? 'die blank size' : 'blank size');
    const low = r.confidence === 'low';
    const done = (logos) => `<div class="alert ${miss.length || low ? 'warn' : 'ok'}">Read the layout.${miss.length ? ` Could not find: ${miss.join(', ')}. Fill those in below.` : ' Check every number against the old sheet.'}${bmcMsg}${logos}${r.unclear ? ` <br><b>Hard to read:</b> ${esc(r.unclear)}` : ''}</div>`;
    msg.innerHTML = done(plates.some((p, k) => r.plates[k] && r.plates[k].source) ? ' <br><span class="spinner"></span> Cutting the logos out of the layout…' : '');
    const got = await cutLogos(files, arr(r.plates));
    if ((dieOn() || L.dieBox === 'yes') && r.die_drawing && Array.isArray(r.die_drawing.box)) { // the die line drawing, behind each blank
      try {
        const b = r.die_drawing.box.map(Number);
        if (b.length === 4 && b.every(isFinite) && b[2] > b[0] && b[3] > b[1]) {
          const fi = Math.max(1, Math.min(files.length, parseInt(r.die_drawing.file, 10) || 1)) - 1, pg = Math.max(1, parseInt(r.die_drawing.page, 10) || 1), c = await pageCanvas(files[fi], pg, 2400);
          // white out the print drawn on the die line (each logo the AI found on this page), so it does not show twice behind the plates
          const cx = c.getContext('2d'); cx.fillStyle = '#fff';
          arr(r.plates).forEach((pl) => { const sb = pl && pl.source && Array.isArray(pl.source.box) && pl.source.box.map(Number);
            if (!sb || sb.length !== 4 || !sb.every(isFinite) || (Math.max(1, parseInt(pl.source.file, 10) || 1) - 1) !== fi || (Math.max(1, parseInt(pl.source.page, 10) || 1)) !== pg) return;
            const px = (sb[2] - sb[0]) * 0.08, py = (sb[3] - sb[1]) * 0.08;
            cx.fillRect((sb[0] - px) * c.width, (sb[1] - py) * c.height, (sb[2] - sb[0] + 2 * px) * c.width, (sb[3] - sb[1] + 2 * py) * c.height); });
          // wipe the dimension marks the AI found, but only on a drawing whose marks are not blue (a blue CAD drawing is cleaned
          // by colour later, which keeps the die's own lines whole; the AI's boxes can cut through them)
          const bluish = (() => { const x0 = Math.round(b[0] * c.width), y0 = Math.round(b[1] * c.height), ww = Math.max(1, Math.round((b[2] - b[0]) * c.width)), hh = Math.max(1, Math.round((b[3] - b[1]) * c.height));
            const d0 = cx.getImageData(x0, y0, ww, hh).data; let n = 0, tot = 0; for (let k = 0; k < d0.length; k += 16) { tot++; if (d0[k + 2] > d0[k] + 25 && d0[k + 2] > 70 && d0[k + 2] < 245) n++; } return n / Math.max(1, tot) > 0.002; })();
          if (!bluish) arr(r.die_drawing.erase).slice(0, 60).forEach((eb) => { const e2 = Array.isArray(eb) && eb.map(Number); if (!e2 || e2.length !== 4 || !e2.every(isFinite)) return;
            cx.fillRect(Math.min(e2[0], e2[2]) * c.width, Math.min(e2[1], e2[3]) * c.height, Math.abs(e2[2] - e2[0]) * c.width, Math.abs(e2[3] - e2[1]) * c.height); });
          const bp = [Math.max(0, b[0] - 0.03), Math.max(0, b[1] - 0.03), Math.min(1, b[2] + 0.03), Math.min(1, b[3] + 0.03)]; // a little extra: only the die itself is kept
          let url = toLogo(c, bp[0] * c.width, bp[1] * c.height, (bp[2] - bp[0]) * c.width, (bp[3] - bp[1]) * c.height, false, false, +r.die_drawing.rotation || 0, 1600);
          if (url) { try { url = await straightenTrim(url); } catch { /* keep it as cut */ } L.dieImg = url; paintDie(); update(); }
        }
      } catch (e) { console.warn('die drawing', e); }
    }
    if (got) { paintPlates(); update(); }
    msg.innerHTML = done(got ? ` <br>Copied ${got} logo${got > 1 ? 's' : ''} from the layout. If one looks wrong, use Change image or Remove image on that plate.` : plates.length ? ' <br>Logos were not copied. Use Add image on a plate to put the real logo in.' : (L.printPanels || []).length ? ` <br>The AI marked panel${L.printPanels.length > 1 ? 's' : ''} ${L.printPanels.join(', ')} for print but found no plate copy. Use + Add plate to put the print in.` : '');
  } catch (e) {
    msg.innerHTML = `<div class="alert err">${esc(e.message)}</div>`;
  }
}


// ---- the sheet ----
function sheetHtml(d, selIdx = -1, opt = {}) {
  if (!opt.H && !opt.print) opt = { ...opt, H: 460 }; // on screen the layout drawing gets the most room
  const b3 = box3dSvg(d, opt.print); // 3D view of the box, its own box under the drawing
  // a die-cut box shown alone that is not much wider than tall leaves the right of the page empty: the notes / detail go there
  // a die-cut box without its printed sheet: the drawing on the left, the notes / detail stacked on the right
  // printing a die-cut job with both pictures: the page is not wide enough for both side by side at a good size, so they are
  // stacked on the left (each as big as the page allows) and the notes / detail go in a column on the right
  const stack = false && !!opt.print && dieOn(d) && d.dieHideSheet !== 'yes' && d.dieHideBox !== 'yes'; // (off: printed like an RSC - pictures across the top, notes / detail underneath)
  const side = (dieOn(d) && d.dieHideSheet === 'yes') || stack, natural = side; // a die-cut box alone is drawn at its own size
  const cell = (t, v, k, span = 1) => `<div class="ls-cell"${k ? ` data-edit="${k}"` : ''}${span > 1 ? ` style="grid-column:span ${span}"` : ''}><span>${t}</span><b>${esc(v) || '&nbsp;'}</b></div>`;
  const F = fmtFor(d).f, sh = (v) => { const x = pin(v); return isFinite(x) ? F(x) : String(v ?? '').trim(); };
  const dcH = dieOn(d) || d.dieBox === 'yes'; // a die-cut job (sheet, or just its die-cut box): die # and sheet size in the header
  const blank = dcH ? (d.sheetW || d.sheetL ? `${sh(d.sheetW) || '?'} x ${sh(d.sheetL) || '?'}` : '') : d.blankW || d.blankL ? `${sh(d.blankW) || '?'} x ${sh(d.blankL) || '?'}` : '';
  const notes = d.notes.split('\n').map((x) => x.trim()).filter(Boolean);
  // close-ups: plate logos (once each) + pictures added for the detail box, at most 3
  const seen = new Set(), pics = [];
  // logos hidden with the × on the sheet: the plate keeps its logo, it just isn't zoomed in
  const hiddenLogos = new Set((d.plates || []).filter((p) => p.kind === 'plate' && p.img && p.nodetail).map((p) => p.img));
  if (d.detailLogos !== false) (d.plates || []).forEach((p, i) => { if (p.kind === 'plate' && p.img && !seen.has(p.img) && !hiddenLogos.has(p.img)) { seen.add(p.img); pics.push({ img: p.img, caption: '', x: 'l' + i, p }); /* no automatic caption: the logo speaks for itself */ } });
  (d.details || []).forEach((x, k) => x && x.img && pics.push({ img: x.img, caption: x.caption || '', x: 'd' + k }));
  pics.splice(3);
  // plate sizes in the Print Detail box: on each logo close-up, and a list for plates with no logo. × hides one (p.nosize).
  const q = fmtFor(d).q, PL = d.plates || [];
  const sizeOf = (p) => { const w = pin(p.width), l = pin(p.plen); return { w: isFinite(w) && w > 0 ? w : 0, l: isFinite(l) && l > 0 ? l : 0 }; };
  const sizeList = [], seenSz = new Map();
  PL.forEach((p, i) => {
    if (p.kind !== 'plate' || p.img || p.nosize) return;
    const { w, l } = sizeOf(p); if (!w && !l) return;
    const name = String(p.text || 'Plate').split('\n').map((x) => x.trim()).filter(Boolean).join(' ').slice(0, 40) || 'Plate';
    const key = name + '|' + w + '|' + l;
    if (seenSz.has(key)) { seenSz.get(key).n++; seenSz.get(key).idx.push(i); return; }
    const row = { name, sz: w && l ? `${q(w)} × ${q(l)}` : w ? `${q(w)} wide` : `${q(l)} long`, n: 1, idx: [i] };
    seenSz.set(key, row); sizeList.push(row);
  });
  const hiddenSz = PL.filter((p) => p.kind === 'plate' && p.nosize && (sizeOf(p).w || sizeOf(p).l)).length;
  const picDims = (x) => {
    if (x.x[0] !== 'l') return null;
    const p = PL[+x.x.slice(1)]; if (!p || p.nosize) return null;
    const { w, l } = sizeOf(p), side = angleOf(p) % 180 === 90; // the close-up is upright: a sideways plate's width runs up and down
    const h = side ? l : w, v = side ? w : l;
    return h || v ? { h, v, i: +x.x.slice(1) } : null;
  };
  // wide, short logos next to a tall one: stack the wide ones in one column, so every picture comes out bigger
  const picRow = (list, fig) => {
    const asp = (x) => { const dm = picDims(x); return dm && dm.h > 0 && dm.v > 0 ? dm.h / dm.v : 0; };
    const wide = list.filter((x) => asp(x) >= 2.5);
    if (!(list.length >= 3 && wide.length >= 2 && wide.length < list.length)) return list.map(fig).join('');
    let done = false;
    return list.map((x) => { if (!wide.includes(x)) return fig(x); if (done) return ''; done = true; return `<div class="ls-pstack">${wide.map(fig).join('')}</div>`; }).join('');
  };
  const dimFig = (x) => {
    const dm = picDims(x);
    const img = `<img src="${x.img}" alt="">`;
    // a logo plate with no Width / Length typed yet: a reminder on screen (never printed)
    if (!dm) { const pl = x.x[0] === 'l' ? PL[+x.x.slice(1)] : null; return img + (pl && !pl.nosize && !opt.print ? `<button type="button" class="linklike ls-addsz" data-addsz="${x.x.slice(1)}">+ Add plate size</button>` : ''); }
    return `<div class="pd">${img}${dm.v ? `<span class="pd-v"><i></i><b>${q(dm.v)}</b><i></i></span>` : '<span></span>'}${dm.h ? `<span class="pd-h"><i></i><b>${q(dm.h)}</b><i></i></span>` : ''}${opt.print ? '' : `<button type="button" class="ls-szx" data-szx="${dm.i}" title="Hide this size" aria-label="Hide size">×</button>`}</div>${!opt.print && (!dm.h || !dm.v) ? `<button type="button" class="linklike ls-addsz" data-addsz="${dm.i}">+ Add ${dm.h ? 'length' : 'width'}</button>` : ''}`;
  };
  const allT = Array.isArray(d.detailTexts) ? d.detailTexts : d.detailText ? [d.detailText] : [];
  const dtexts = allT.map((x, k) => ({ x: String(x || ''), k })).filter((o) => o.x.trim()).slice(0, 4);
  const changes = d.changes.split('\n').map((x) => x.trim().replace(/^[-•]\s*/, '')).filter(Boolean);
  const head2 = [d.specNo && `Spec # ${esc(d.specNo)}`, d.fileNo && `File # ${esc(d.fileNo)}`, d.createdBy && `Created by ${esc(d.createdBy)}`, `<span data-edit="revDate">Revised ${esc(d.revDate) || '—'}</span>`].filter(Boolean).join('&nbsp; | &nbsp;');
  return `<div class="lsheet${opt.print ? ' ls-print' : ''}">${inkDefs(d)}
    <div class="ls-top"><div class="ls-title">PRINT LAYOUT SHEET</div><div class="ls-co">GoldenWest Packaging Group&nbsp; | &nbsp;Ontario, CA${head2 ? `<br>${head2}` : ''}</div></div>
    <div class="ls-grid">
      ${cell('CUSTOMER', d.customer, 'customer', 2)}${cell('SHIP TO', d.shipTo, 'shipTo', 3)}${dcH ? cell('PLATE # / DIE #', [d.plateNo, d.dieNo].map((x) => String(x || '').trim() || '–').join(' / '), 'plateNo') : cell('PLATE #', d.plateNo, 'plateNo')}${cell('STYLE', d.style, 'style')}${cell('VIEW', d.view, 'view')}
      ${cell('SIZE (L X W X D)', d.size, 'size', 2)}${cell('BOARD / FLUTE', d.board, 'board')}${cell(dcH ? 'SHEET SIZE' : 'BLANK SIZE', blank, dcH ? '' : 'blank', 2)}${(() => { const u = inksUsed(d); if (!u.length) return cell('PRINT', d.print, 'print', 2);
        return `<div class="ls-cell" data-edit="print" style="grid-column:span 2" title="From the ink picked on each print"><span>PRINT</span><b>${u.length} color - ${u.map(([n, h]) => `<i class="ls-inkdot" style="background:${h}"></i>${esc(n)}`).join(', ')}</b></div>`; })()}${cell('ROUTING', d.routing, 'routing')}
    </div>
    <div class="ls-h">${corrBadge(d)}BOX LAYOUT &amp; PRINT PLACEMENT <i>${dieOn(d) && d.dieHideSheet === 'yes' ? `${esc(d.view)} view - die-cut box, not to scale. Dimensions in inches.` : dieOn(d) && d.dieHideBox === 'yes' ? `${esc(d.view)} view - printed sheet, to scale. Dimensions in inches.` : dieOn(d) ? `${esc(d.view)} view - 1: printed sheet, to scale · 2: die-cut box, not to scale. Dimensions in inches.` : d.dieBox === 'yes' ? `${esc(d.view)} view - die-cut box, panel sizes from the die drawing · not to scale. Dimensions in inches.` : `${esc(d.view)} view - not to scale (height exaggerated for readability). Dimensions in inches.`}</i></div>
    ${side ? `<div class="ls-side${natural ? ' nat' : ''}"><div class="ls-sidel">` : ''}${dieOn(d) ? dieTwo(d, selIdx, { ...opt, stack }) : drawing(d, selIdx, opt.H, !opt.print)}${side ? '</div>' : ''}
    <div class="ls-boxes${b3 ? ' has-3d' : ''}"${opt.boxesH ? ` style="min-height:${opt.boxesH}px"` : ''}>
      <div class="ls-notecol"><div class="ls-box ls-legbox"><div class="ls-bh">MEASUREMENT COLORS</div><div class="ls-legend">${[['#222', 'Panel / sheet sizes'], ['#c0392b', 'Across, to the scores / edges'], ['#1565c0', 'Up & down, to the scores / edges'], ['#7b2cbf', 'Between prints'], ...((d.plates || []).some((p) => p.kind === 'hole') ? [['#1e8e3e', 'Hand holes']] : [])].map(([c, n]) => `<span><i style="background:${c};color:${c}"></i>${esc(n)}</span>`).join('')}</div></div><div class="ls-box"><div class="ls-bh">PRINT &amp; PRODUCTION NOTES</div><ol>${notes.map((x, k) => `<li data-edit="notes:${k}">${esc(x)}</li>`).join('')}<li class="ls-add" data-edit="notes:new">+ add note</li></ol>${!opt.print && d.box3d === 'off' && !dieOn(d) ? '<div class="ls-picshow"><button type="button" class="linklike" data-b3="on">Show 3D view</button></div>' : ''}</div></div>
      <div class="ls-box ls-detail"><div class="ls-bh">PRINT DETAIL (ZOOMED IN)</div>
        ${pics.length ? `<div class="ls-pics">${picRow(pics, (x) => `<figure${x.p ? ` class="${inkCls(d, x.p).trim()}"${inkSty(d, x.p)}` : ''}>${opt.print ? '' : `<button type="button" class="ls-picx" data-picx="${x.x}" title="Take this picture off the sheet" aria-label="Remove picture">×</button>`}${dimFig(x)}${x.p && angleOf(x.p) === 180 ? '<div class="ls-updtag">\u2191 Print this one upside down \u21BB</div>' : ''}${x.caption ? `<figcaption>${esc(x.caption)}</figcaption>` : ''}</figure>`)}</div>` : '<div class="ls-empty ls-nopic">No close-up yet. Add one under "Print detail box", or add a logo to a plate.</div>'}
        ${sizeList.length ? `<div class="ls-sizes"><b>Plate sizes (W × L):</b>${sizeList.map((r) => `<span class="ls-sz">${esc(r.name)}${r.n > 1 ? ` (×${r.n})` : ''} — <b>${r.sz}</b>${opt.print ? '' : `<button type="button" class="ls-szx in" data-szx="${r.idx.join(',')}" title="Hide this size" aria-label="Hide size">×</button>`}</span>`).join('')}</div>` : ''}
        ${!opt.print && hiddenSz ? `<div class="ls-picshow"><button type="button" class="linklike" data-szshow="1">Show ${hiddenSz} hidden size${hiddenSz > 1 ? 's' : ''}</button></div>` : ''}
        ${!opt.print && d.detailLogos !== false && hiddenLogos.size ? `<div class="ls-picshow"><button type="button" class="linklike" data-picshow="1">Show ${hiddenLogos.size} hidden logo${hiddenLogos.size > 1 ? 's' : ''}</button></div>` : ''}
        <div class="ls-dtexts">${dtexts.map((o) => `<div class="ls-dtext" data-edit="dtext:${o.k}">${esc(o.x).replace(/\n/g, '<br>')}</div>`).join('')}${allT.length < 4 ? '<div class="ls-dtext ls-dnew" data-edit="dtext:new"><span class="ls-add">+ add text box</span></div>' : ''}</div></div>
    ${b3}</div>${side ? '</div>' : ''}
  </div>`;
}

// ---- 3D picture of the box (regular 4-panel boxes): the flat layout folded up, seen from one corner ----
// d.box3d: '' / '1' / '2' / '3' = which panel is in front (Turn box), plus 'f' = turned upside down (Flip); 'off' = hidden
function box3dSvg(d, print) {
  if (dieOn(d) || d.box3d === 'off') return '';
  const g = geom(d), lp = g.lp; let body = lp.slice(), off = 0;
  if (lp.length === 5 && (g.tab || lp[0] <= 2.5)) { body = lp.slice(1); off = lp[0]; } // glue tab first
  else if (lp.length === 5 && lp[4] <= 2.5) body = lp.slice(0, 4); // glue tab last
  if (body.length !== 4 || body.some((v) => !(v > 0))) return '';
  const rows = g.rows, flaps = rows.length >= 3 ? new Set([0, rows.length - 1]) : g.flap;
  let bi = rows.findIndex((v, i) => !flaps.has(i)); if (bi < 0) bi = 0;
  // flipped upside down (turned over front to back): the bottom flaps are on top, each side shows upside down, left and right swap
  const flip = /f/.test(d.box3d || '');
  const D = rows[bi], top = flip ? (flaps.has(bi + 1) && bi + 1 < rows.length ? bi + 1 : null) : bi > 0 && flaps.has(bi - 1) ? bi - 1 : null, h0 = top !== null ? rows[top] : 0;
  const k = (parseInt(d.box3d, 10) || 0) % 4, at0 = (j) => (k + j) % 4, at = (j) => at0(flip ? (4 - j) % 4 : j), Lf = body[at(0)], Ws = body[at(1)];
  const C = 0.866, S2 = 0.5, P = ([x, y, z]) => [(x + y) * C, (x - y) * S2 - z];
  const add = (a, b, m = 1) => a.map((v, i) => v + b[i] * m), up = [0, 0, 1];
  // front, right, back, left: start corner, direction along the panel, outward side
  const face = [[[0, 0, 0], [1, 0, 0], [0, -1, 0]], [[Lf, 0, 0], [0, 1, 0], [1, 0, 0]], [[Lf, Ws, 0], [-1, 0, 0], [0, 1, 0]], [[0, Ws, 0], [0, -1, 0], [-1, 0, 0]]];
  const pStart = (i) => off + body.slice(0, i).reduce((a, b) => a + b, 0);
  const mtx = (o, du, dv) => { const [ox, oy] = P(o), [a, b] = P(du), [c, e] = P(dv); return `matrix(${a.toFixed(4)} ${b.toFixed(4)} ${c.toFixed(4)} ${e.toFixed(4)} ${ox.toFixed(3)} ${oy.toFixed(3)})`; };
  const poly = (pts, fill) => `<polygon points="${pts.map((q) => P(q).map((v) => v.toFixed(3)).join(',')).join(' ')}" fill="${fill}" stroke="#6b4f2a" stroke-width="1.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  // the print in a panel's own inches (u along the panel from its left score, v down from the top of the row)
  const prints = (pi, row, len, rh) => {
    const a = pStart(pi), out = [];
    (d.plates || []).forEach((p) => {
      if ((p.panel || 1) - 1 !== row) return;
      const sp = span(p, g); if (!sp) return;
      const mid = (sp[0] + sp[1]) / 2; if (mid < a || mid >= a + len) return;
      const w = sp[1] - sp[0], ang = angleOf(p), side = ang === 90 || ang === 270, ir = p.img ? ratioOf(p.img) : 0;
      const h = p.kind === 'bmc' ? BMC_IN : pin(p.plen) > 0 ? pin(p.plen) : p.img && ir ? (side ? w / ir : w * ir) : p.kind === 'text' ? Math.min(rh * 0.5, textIn(p)) : Math.min(rh * 0.6, 3);
      let cx = mid - a, cy = rh * (0.5 + Math.max(-0.5, Math.min(0.5, +p.dy || 0))); const vw = side ? h : w, vh = side ? w : h;
      if (flip) { cx = len - cx; cy = rh - cy; }
      let inner = '';
      if (p.kind === 'bmc') inner = `<circle r=".5" fill="none" stroke="#111" stroke-width=".06"/><text y=".1" font-size=".28" text-anchor="middle" font-weight="700" fill="#111">BMC</text>`;
      else if (p.kind === 'hole') inner = `<rect x="${(-vw / 2).toFixed(3)}" y="${(-vh / 2).toFixed(3)}" width="${vw.toFixed(3)}" height="${vh.toFixed(3)}" rx="${(Math.min(vw, vh) / 2).toFixed(3)}" fill="#3a2a16"/>`;
      else if (p.img) inner = `<image href="${p.img}" x="${(-vw / 2).toFixed(3)}" y="${(-vh / 2).toFixed(3)}" width="${vw.toFixed(3)}" height="${vh.toFixed(3)}" preserveAspectRatio="${fillLogo(p) && fitsShape(ir, vw, vh) ? 'none' : 'xMidYMid meet'}" filter="url(#${uid}clr)"/>`;
      else {
        const lines = String(p.text || '').split('\n').map((x) => x.trim()).filter(Boolean); if (!lines.length) return;
        const fs = Math.max(0.15, Math.min((vh * 0.85) / lines.length / 1.2, vw / (Math.max(...lines.map((l) => l.length)) * 0.58)));
        inner = lines.map((l, j) => `<text y="${((j - (lines.length - 1) / 2) * fs * 1.2 + fs * 0.35).toFixed(3)}" font-size="${fs.toFixed(3)}" text-anchor="middle" font-weight="700" fill="#111">${esc(l)}</text>`).join('');
      }
      out.push(`<g class="b3p${inkCls(d, p)}"${inkSty(d, p)} transform="translate(${cx.toFixed(3)} ${cy.toFixed(3)}) rotate(${(ang + (flip ? 180 : 0)) % 360})">${inner}</g>`);
    });
    return out.join('');
  };
  const uid = 'b3' + Math.random().toString(36).slice(2, 7), o = [];
  // logos: white (paper) turns see-through so the board shows, the ink stays
  o.push(`<filter id="${uid}clr" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  -0.6 -0.6 -0.6 1.75 0"/></filter>`);
  const facePic = (j, fill) => { // a side of the box with its print
    const [A, e] = face[j], len = j % 2 ? Ws : Lf;
    o.push(poly([A, add(A, e, len), add(add(A, e, len), up, D), add(A, up, D)], fill));
    o.push(`<clipPath id="${uid}f${j}"><rect width="${len}" height="${D}"/></clipPath><g transform="${mtx(add(A, up, D), e, [0, 0, -1])}" clip-path="url(#${uid}f${j})">${prints(at(j), bi, body[at(j)], D)}</g>`);
  };
  facePic(0, '#d9b27c'); facePic(1, '#c39a62');
  // top: open (no top flaps) or closed with the two outer flaps (on the longer panels) meeting in the middle
  const T = [[0, 0, D], [Lf, 0, D], [Lf, Ws, D], [0, Ws, D]];
  if (top === null && flip) o.push(poly(T, '#e7c995')); // upside down with no bottom flaps drawn: a plain bottom
  else if (top === null) { o.push(poly(T, '#8a6a3e')); o.push(poly([[0.4, 0.4, D], [Lf - 0.4, 0.4, D], [Lf - 0.4, Ws - 0.4, D], [0.4, Ws - 0.4, D]], '#6f5330')); }
  else {
    o.push(poly(T, '#e7c995'));
    const outer = body[at(0)] >= body[at(1)] ? [0, 2] : [1, 3];
    outer.forEach((j) => {
      const [A, e, n] = face[j], len = j % 2 ? Ws : Lf, depth = Math.min(h0, (j % 2 ? Lf : Ws) / 2 + 0.01);
      o.push(`<clipPath id="${uid}t${j}"><rect y="${(h0 - depth).toFixed(3)}" width="${len}" height="${depth.toFixed(3)}"/></clipPath><g transform="${mtx(add(add(A, up, D), n, -h0), e, n)}" clip-path="url(#${uid}t${j})">${prints(at(j), top, body[at(j)], h0)}</g>`);
    });
    const [Ao, eo, no] = face[outer[0]], lo = outer[0] % 2 ? Ws : Lf, dep = Math.min(h0, (outer[0] % 2 ? Lf : Ws) / 2); // seam where the flaps meet
    const s1 = add(add(Ao, up, D), no, -dep), s2 = add(s1, eo, lo), [x1, y1] = P(s1), [x2, y2] = P(s2);
    o.push(`<line x1="${x1.toFixed(3)}" y1="${y1.toFixed(3)}" x2="${x2.toFixed(3)}" y2="${y2.toFixed(3)}" stroke="#6b4f2a" stroke-width="1" vector-effect="non-scaling-stroke"/>`);
  }
  // the box's size along its edges: front length, side width, height (from SIZE L x W x D; the panels if SIZE is blank)
  const lwd = parseLWD(d.size), big = Math.max(Lf, Ws, D), gap = big * 0.1, fs = big * 0.08, extra = [];
  const lenOf = (panelLen, isLong) => lwd ? (isLong ? lwd[0] : lwd[1]) : panelLen;
  const frontLong = Lf >= Ws, dims = [
    { a: [0, 0, 0], b: [Lf, 0, 0], off: [0, -gap, 0], v: lenOf(Lf, frontLong) },
    { a: [Lf, 0, 0], b: [Lf, Ws, 0], off: [gap, 0, 0], v: lenOf(Ws, !frontLong) },
    { a: [0, 0, 0], b: [0, 0, D], off: [-gap * 0.8, -gap * 0.8, 0], v: lwd ? lwd[2] : D },
  ];
  o.push(`<marker id="${uid}ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 1 L10 5 L0 9z" fill="#c0392b"/></marker>`.replace('markerWidth="7" markerHeight="7"', `markerWidth="${(fs * 0.55).toFixed(3)}" markerHeight="${(fs * 0.55).toFixed(3)}"`));
  dims.forEach(({ a, b, off, v }) => {
    const A2 = add(a, off), B2 = add(b, off), [ax, ay] = P(A2), [bx, by] = P(B2), [ex, ey] = P(add(a, off, 1.06)), [ox, oy] = P(a);
    // thin extension lines from the box to the dimension line, then the line with arrows, then the size on a white tag
    o.push(`<line x1="${ox.toFixed(3)}" y1="${oy.toFixed(3)}" x2="${ex.toFixed(3)}" y2="${ey.toFixed(3)}" stroke="#c0392b" stroke-width=".6" vector-effect="non-scaling-stroke" stroke-dasharray="2 2"/>`);
    const [o2x, o2y] = P(b), [e2x, e2y] = P(add(b, off, 1.06));
    o.push(`<line x1="${o2x.toFixed(3)}" y1="${o2y.toFixed(3)}" x2="${e2x.toFixed(3)}" y2="${e2y.toFixed(3)}" stroke="#c0392b" stroke-width=".6" vector-effect="non-scaling-stroke" stroke-dasharray="2 2"/>`);
    o.push(`<line x1="${ax.toFixed(3)}" y1="${ay.toFixed(3)}" x2="${bx.toFixed(3)}" y2="${by.toFixed(3)}" stroke="#c0392b" stroke-width="1.1" vector-effect="non-scaling-stroke" marker-start="url(#${uid}ar)" marker-end="url(#${uid}ar)"/>`);
    let ang = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI; if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, txt = f(v), tw = txt.length * fs * 0.58 + fs * 0.4;
    o.push(`<g transform="translate(${mx.toFixed(3)} ${my.toFixed(3)}) rotate(${ang.toFixed(1)})"><rect x="${(-tw / 2).toFixed(3)}" y="${(-fs * 0.7).toFixed(3)}" width="${tw.toFixed(3)}" height="${(fs * 1.3).toFixed(3)}" rx="${(fs * 0.2).toFixed(3)}" fill="#fff" stroke="#c0392b" stroke-width=".6" vector-effect="non-scaling-stroke"/><text y="${(fs * 0.33).toFixed(3)}" font-size="${fs.toFixed(3)}" font-weight="700" text-anchor="middle" fill="#c0392b">${esc(txt)}</text></g>`);
    extra.push([ax, ay], [bx, by], [mx - tw, my - fs], [mx + tw, my + fs]);
  });
  const pts = [[0, 0, 0], [Lf, 0, 0], [Lf, Ws, 0], [0, Ws, 0]].flatMap((q) => [P(q), P(add(q, up, D))]).concat(extra);
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), pad = Math.max(Lf, Ws, D) * 0.03;
  // the box itself sits in the middle (the size tags stick out more on one side: the other side gets the same room)
  const bxs = [[0, 0, 0], [Lf, 0, 0], [Lf, Ws, 0], [0, Ws, 0]].map((q) => P(q)[0]), bcx = (Math.min(...bxs) + Math.max(...bxs)) / 2;
  const half = Math.max(bcx - Math.min(...xs), Math.max(...xs) - bcx) + pad;
  const vb = [bcx - half, Math.min(...ys) - pad, 2 * half, Math.max(...ys) - Math.min(...ys) + 2 * pad].map((v) => v.toFixed(2)).join(' ');
  return `<div class="ls-box ls-3dbox"><div class="ls-bh">3D VIEW${print ? '' : `<span class="ls-3db"><button type="button" class="ls-3dturn" data-b3="turn" title="Turn the box to see the next side">↻ Turn</button><button type="button" class="ls-3dturn${/f/.test(d.box3d || '') ? ' on' : ''}" data-b3="flip" title="Turn the box upside down to see the bottom">⇅ Flip</button><button type="button" class="ls-picx in" data-b3="off" title="Take the 3D view off the sheet" aria-label="Hide 3D view">×</button></span>`}</div>
    <svg class="ls-3dsvg" viewBox="${vb}" xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif">${o.join('')}</svg></div>`;
}

// die-cut: 1 = the printed sheet (plates measured from the sheet edges), 2 = one die-cut box (measured from its scores and panels)
function dieTwo(d, selIdx, opt) {
  const xBtn = (k, what) => opt.print ? '' : `<button type="button" class="ls-picx in ls-capx" data-diepic="${k}" title="Take the ${what} off the sheet (the other picture gets bigger)" aria-label="Hide the ${what}">×</button>`;
  const back = (k, what) => opt.print ? '' : `<button type="button" class="linklike ls-capshow" data-diepic="${k}">+ Show the ${what}</button>`;
  const dimsBtn = opt.print ? '' : `<button type="button" class="linklike ls-capdims" data-diepic="dims" title="Show or hide the print measurements on the die-cut box (the printed sheet keeps them)">${d.dieBoxDims === 'hide' ? 'Show measurements' : 'Hide measurements'}</button>`;
  if (opt.stack) { // printing: printed sheet above, die-cut box below, each at its own natural size
    const g0 = dieGeom(d), n0 = g0.uL * g0.uW;
    // both pictures at the same scale, lined up on the left, same width page: a 54" box looks as wide as it is next to a 55" sheet
    const bv = boxView(d), gs = geom(d), gb = geom(bv), H0 = opt.H || 270, tws = sum(gs.rows), twb = sum(gb.rows);
    const X0 = 24, colW = 1000 - 270 - 8, room = opt.row ? (colW - 12) / 2 - X0 - 72 : colW - X0 - 118;   // never wider than its space (it would print shrunk, text and all)
    const k = Math.min(dieScale(gs.totL, tws, H0, true), Math.min(786 / gb.totL, (H0 * 1.6) / twb), room / Math.max(gs.totL, gb.totL));
    const vb = Math.ceil(X0 + Math.max(gs.totL, gb.totL) * k + (opt.row ? 72 : 118));
    const box = drawing({ ...bv, solo: true, forceK: k, forceVbW: vb, forceX0: X0 }, -1, H0, false).replace(/ data-(?:hpi|edit)="[^"]*"/g, '').replace(/<rect class="ls-handle"[^>]*\/>/g, '').replace('<svg class="ls-svg"', '<svg class="ls-svg" data-box="1"');
    const one = `<div class="ls-cap">1 · PRINTED SHEET <i>before die cut</i></div>${drawing({ ...d, dieHideBox: 'yes', forceK: k, forceVbW: vb, forceX0: X0 }, -1, H0, false)}`;
    const two = `<div class="ls-cap"${opt.row ? '' : ' style="margin-top:6px"'}>2 · DIE-CUT BOX <i>after die cut${n0 > 1 ? ` · 1 of ${n0}` : ''}</i></div>${box}`;
    // squarish sheets come out bigger side by side (printSheet tries both and keeps the bigger)
    return opt.row ? `<div class="ls-stackrow"><div>${one}</div><div>${two}</div></div>` : one + '\n      ' + two;
  }
  if (d.dieHideSheet === 'yes') { // just the die-cut box, the full width
    const one = drawing({ ...boxView(d), solo: true }, selIdx, opt.H || 270, false).replace(/ data-(?:hpi|edit)="[^"]*"/g, '').replace(/<rect class="ls-handle"[^>]*\/>/g, '').replace('<svg class="ls-svg"', '<svg class="ls-svg" data-box="1"');
    const n = dieGeom(d).uL * dieGeom(d).uW;
    return `<div class="ls-cap">DIE-CUT BOX <i>after die cut${n > 1 ? ` · 1 of ${n}` : ''}</i>${dimsBtn}${back('sheet', 'printed sheet')}</div>${one}`;
  }
  if (d.dieHideBox === 'yes') // just the printed sheet, the full width
    return `<div class="ls-cap">PRINTED SHEET <i>before die cut</i>${back('box', 'die-cut box')}</div>${drawing(d, selIdx, opt.H || 270, !opt.print)}`;
  const g = geom(d), H0 = opt.H || 270, k = dieScale(g.totL, sum(g.rows), H0);
  const vb1 = Math.ceil(64 + g.totL * k + 48); let vb2 = Math.max(330, 1000 - vb1 - 14);
  const H1 = sum(g.rows) * k; // picture 2 as tall as the sheet
  const bx0 = d.dieBoxDims === 'hide' ? 14 : 64; // measurements hidden: nothing is drawn left of the box, so it gets that room too
  const two = drawing({ ...boxView(d), ...(bx0 !== 64 ? { forceX0: bx0 } : {}) }, -1, Math.max(180, H1 * 1.4), false, vb2 - bx0 - 62, vb2).replace(/ data-(?:hpi|edit)="[^"]*"/g, '').replace('<svg class="ls-svg"', '<svg class="ls-svg" data-box="1"');
  const n = dieGeom(d).uL * dieGeom(d).uW;
  { const vw = +((two.match(/viewBox="0 0 (\d+(?:\.\d+)?)/) || [])[1]); if (vw > 0) vb2 = vw; } // the box picture's own width: the two pictures share the row by what they really use
  return `<div class="ls-two">
    <div class="ls-two1" style="flex:${vb1} 1 0"><div class="ls-cap">1 · PRINTED SHEET <i>before die cut</i>${xBtn('hidesheet', 'printed sheet')}</div>${drawing(d, selIdx, H0, !opt.print)}</div>
    <div class="ls-two2" style="flex:${vb2} 1 0"><div class="ls-cap">2 · DIE-CUT BOX <i>after die cut${n > 1 ? ` · 1 of ${n}` : ''}</i>${dimsBtn}${xBtn('hidebox', 'die-cut box')}</div>${two}</div>
  </div>`;
}

// SVG of the blank: width panels as rows (height exaggerated), length scores as columns, plates and the gaps between them.
let mkSeq = 0;
function drawing(d, selIdx = -1, drawH = 270, editable = false, wAvail = 786, vbW = 1000) {
  // panel sizes can also show millimeters, cut down to the whole mm like the plant's sheets: 7:02 (180)
  const mmOn = d.mm === 'on', mm = (x) => Math.floor(x * 25.4 + 1e-6);
  const { f, q } = fmtFor(d); // q = with inch mark in fractions mode
  const uid = 'm' + (++mkSeq) + '-'; // own arrowhead ids per copy (the hidden preview's ids would not print)
  const x0 = d.forceX0 || 64, y0 = 30, DC = dieOn(d), dg = DC ? dieGeom(d) : null; // (printed die-cut pictures: a narrower left margin, nothing is drawn there)
  let x1 = x0 + wAvail, H = drawH || 270;
  const wp = nums(d.widthPanels), lp = nums(d.lengthPanels);
  const bw = pin(d.blankW), bl = pin(d.blankL);
  const rows = wp.length ? wp : [isFinite(bw) && bw > 0 ? bw : 1];
  const totW = sum(rows);
  const totL = lp.length ? sum(lp) : (isFinite(bl) && bl > 0 ? bl : 100);
  // a die-cut sheet is drawn to scale (same inches across and down), so the die drawing keeps its true shape
  if (DC) { const solo = d.dieHideBox === 'yes', k = d.forceK || dieScale(totL, totW, drawH || 270, solo); x1 = x0 + totL * k; H = totW * k; vbW = d.forceVbW || Math.ceil(x1 + 48); }
  else if (d.toScale) { const k = d.forceK || Math.min(wAvail / totL, ((drawH || 270) * (d.solo ? 1.6 : 1.15)) / totW); x1 = x0 + totL * k; H = totW * k; if (d.forceVbW) vbW = d.forceVbW; else if (d.solo) vbW = Math.ceil(x1 + 118); else if (d.isDieBox) vbW = Math.ceil(x1 + 72); } // die-cut box: no empty space to its right
  else if (d.forceK) { x1 = x0 + totL * d.forceK; H = totW * d.forceK; if (d.forceVbW) vbW = d.forceVbW; } // printed with the printed sheet: same scale
  const X = (i) => x0 + (Math.max(0, Math.min(totL, i)) / totL) * (x1 - x0);
  const wts = d.toScale ? rows.slice() : rows.map((r) => Math.max(r, totW * 0.17));
  const ws = sum(wts);
  let yy = y0;
  const R = rows.map((r, i) => { const h = (wts[i] / ws) * H; const o = { y: yy, h, m: yy + h / 2 }; yy += h; return o; });
  const scores = [0]; lp.forEach((v) => scores.push(scores[scores.length - 1] + v));
  const pp = new Set(d.printPanels || []);
  const o = []; o.hl = []; o.vl = []; // o.hl: red / purple lines across; o.vl: up / down numbers that can slide along their arrow
  if (d.bgImg) o.push(`<image class="ls-bg" href="${d.bgImg}" x="${x0}" y="${y0}" width="${(x1 - x0).toFixed(1)}" height="${H.toFixed(1)}" preserveAspectRatio="none" opacity=".9" style="mix-blend-mode:multiply"/>`);
  const RED = '#c0392b', BLUE = '#1565c0', GREEN = '#1e8e3e', PURPLE = '#7b2cbf', INK = '#222', DASH = 'stroke-dasharray="6 4"';
  const t = (x, y, s, a = {}) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${a.size || 10}" fill="${a.fill || INK}" text-anchor="${a.anchor || 'middle'}"${a.weight ? ` font-weight="${a.weight}"` : ''}${a.tr ? ` transform="${a.tr}"` : ''}>${esc(s)}</text>`;
  const arrow = (xa, xb, y, c) => `<line x1="${xa.toFixed(1)}" y1="${y.toFixed(1)}" x2="${xb.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${c}" stroke-width="1" marker-start="url(#${uid}la${c === RED ? 'r' : c === GREEN ? 'g' : c === PURPLE ? 'p' : 'k'})" marker-end="url(#${uid}la${c === RED ? 'r' : c === GREEN ? 'g' : c === PURPLE ? 'p' : 'k'})"/>`;

  // printed rows, outline, scores
  // RSC-type blank: the 1st length panel is a glue tab (no flaps above/below it, tapered ends) and the flap rows are slotted at each score.
  const tab = rows.length >= 2 && lp.length >= 4 && (d.glueTab === 'on' || (d.glueTab !== 'off' && lp[0] > 0 && lp[0] <= 2.5));
  // slots: cut at each score in the top and bottom flap rows (on with the glue tab, or set on / off by hand)
  const slotsOn = rows.length >= 2 && (d.slots === 'on' || (!d.slots && tab));
  const flap = new Set(!tab && !slotsOn ? [] : rows.length >= 3 ? [0, rows.length - 1] : [rows[0] <= rows[1] ? 0 : 1]);
  const body = R.filter((r, i) => !flap.has(i));
  const yE = y0 + H, xg = tab ? X(lp[0]) : x0;
  const bT = body.length ? body[0].y : y0, bB = body.length ? body[body.length - 1].y + body[body.length - 1].h : yE;
  const tp = Math.min(10, (bB - bT) * 0.2);
  // Shade only the panels/flaps that carry print: each cell (row × length panel) that a plate, BMC or text sits in.
  // A row marked printed with nothing placed on it yet is shaded whole.
  const segs = lp.length ? lp.map((v, j) => [scores[j], scores[j + 1]]) : [[0, totL]];
  const items = (d.plates || []).map((p) => {
    const st = pin(p.start); if (p.kind === 'hole' || !isFinite(st) || p.panel < 1 || p.panel > R.length) return null; // a hand hole is not print
    const w = hasW(p) && isFinite(pin(p.width)) && pin(p.width) > 0 ? pin(p.width) : p.kind === 'bmc' ? BMC_IN : textAlongPx(p) / ((x1 - x0) / totL);
    return { row: p.panel - 1, a: st, b: st + w };
  }).filter(Boolean);
  const shadedRows = new Set();
  R.forEach((r, i) => {
    if (DC) return; // die-cut: the die drawing shows the blank, so no shading
    const mine = items.filter((it) => it.row === i);
    const cells = mine.length ? segs.map((sg, j) => (mine.some((it) => it.a < sg[1] - 1e-6 && it.b > sg[0] + 1e-6) ? j : -1)).filter((j) => j >= 0) : pp.has(i + 1) ? segs.map((_, j) => j) : [];
    cells.forEach((j) => {
      if (tab && j === 0 && flap.has(i)) return; // no flap beside the glue tab
      const xa = j === 0 && tab && !flap.has(i) ? x0 : X(segs[j][0]), xb = X(segs[j][1]);
      o.push(`<rect x="${xa.toFixed(1)}" y="${r.y.toFixed(1)}" width="${(xb - xa).toFixed(1)}" height="${r.h.toFixed(1)}" fill="#e6eef7"${d.bgImg ? ' fill-opacity=".45"' : ''}/>`);
      shadedRows.add(i);
    });
  });
  const ends = rowEnds(d, rows.length, lp, X, x0, x1, tab);
  if (tab) {
    o.push(`<path d="M${xg.toFixed(1)} ${y0}H${x1}V${yE}H${xg.toFixed(1)}V${bB.toFixed(1)}L${x0} ${(bB - tp).toFixed(1)}V${(bT + tp).toFixed(1)}L${xg.toFixed(1)} ${bT.toFixed(1)}Z" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`);
    if (xg - x0 >= 9 && bB - bT > 40) o.push(t((x0 + xg) / 2 + 2.5, (bT + bB) / 2, jointName(d) + ' TAB', { size: 6.5, weight: 700, fill: '#555', tr: `rotate(-90 ${((x0 + xg) / 2 + 2.5).toFixed(1)} ${((bT + bB) / 2).toFixed(1)})` }));
  } else if (!ends.any) { if (!d.bgImg) o.push(`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${H}" fill="none" stroke="${INK}" stroke-width="1.6"/>`); } // with the die drawing behind it, the drawing is the outline
  else {
    // one row's end flap set smaller: blank the cut-away part and step the outline around it
    R.forEach((r, i) => {
      if (ends.L[i] > x0) o.push(`<rect x="${x0}" y="${r.y.toFixed(1)}" width="${(ends.L[i] - x0).toFixed(1)}" height="${r.h.toFixed(1)}" fill="#fff"/>`);
      if (ends.R[i] < x1) o.push(`<rect x="${ends.R[i].toFixed(1)}" y="${r.y.toFixed(1)}" width="${(x1 - ends.R[i]).toFixed(1)}" height="${r.h.toFixed(1)}" fill="#fff"/>`);
    });
    const pts = [];
    R.forEach((r, i) => { pts.push([ends.L[i], r.y], [ends.L[i], r.y + r.h]); });
    for (let i = R.length - 1; i >= 0; i--) pts.push([ends.R[i], R[i].y + R[i].h], [ends.R[i], R[i].y]);
    o.push(`<path d="M${pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join(' L')} Z" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linejoin="miter"/>`);
  }
  if (DC && !d.isDieBox && (d.leadEdge || 'top') !== 'none') { // lead edge bar on the printed sheet (Lead edge: None takes it off)
    // plain sheet: no die line on the printed sheet (the die-cut box is picture 2)
    // lead edge: a thick bar on that edge of the sheet, named outside it
    const le = d.leadEdge || 'top', LE = '#e67e22';
    const bar = { top: [x0, y0, x1, y0], bottom: [x0, y0 + H, x1, y0 + H], left: [x0, y0, x0, y0 + H], right: [x1, y0, x1, y0 + H] }[le] || [x0, y0, x1, y0];
    o.push(`<line x1="${bar[0].toFixed(1)}" y1="${bar[1].toFixed(1)}" x2="${bar[2].toFixed(1)}" y2="${bar[3].toFixed(1)}" stroke="${LE}" stroke-width="5" stroke-linecap="butt" opacity=".9"/>`);
    const lx = le === 'left' ? x0 + 12 : le === 'right' ? x1 - 12 : (x0 + x1) / 2, ly = le === 'top' ? y0 + 14 : le === 'bottom' ? y0 + H - 7 : y0 + H / 2;
    const vert = le === 'left' || le === 'right';
    const lw2 = 92, rx = vert ? lx - 7 : lx - lw2 / 2, ry = vert ? ly - lw2 / 2 : ly - 10;
    o.push(`<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${vert ? 13 : lw2}" height="${vert ? lw2 : 13}" fill="#fff" fill-opacity=".9"/>`);
    o.push(`<text x="${(vert ? lx + 3.5 : lx).toFixed(1)}" y="${ly.toFixed(1)}" font-size="10" font-weight="700" fill="${LE}" text-anchor="middle"${vert ? ` transform="rotate(${le === 'left' ? -90 : 90} ${lx.toFixed(1)} ${ly.toFixed(1)})"` : ''}>${le === 'top' ? '▲ LEAD EDGE ▲' : le === 'bottom' ? '▼ LEAD EDGE ▼' : 'LEAD EDGE'}</text>`);
  }
  R.slice(1).forEach((r, i) => { // fold between two rows, only where both rows are there (the rest is the outline)
    const a = Math.max(xg, ends.L[i], ends.L[i + 1]), b = Math.min(x1, ends.R[i], ends.R[i + 1]);
    o.push(`<line x1="${a.toFixed(1)}" y1="${r.y.toFixed(1)}" x2="${b.toFixed(1)}" y2="${r.y.toFixed(1)}" stroke="${INK}" ${DASH}/>`);
    // slots in the end flaps (first and last length panel), cut along the fold between the rows
    if (d.slots === 'ends' && lp.length >= 2) {
      const xl = X(scores[1]), xr = X(scores[scores.length - 2]);
      [[a, xl], [xr, b]].forEach(([sa, sb]) => { if (sb - sa > 3) o.push(`<rect x="${sa.toFixed(1)}" y="${(r.y - 2.2).toFixed(1)}" width="${(sb - sa).toFixed(1)}" height="4.4" fill="#fff" stroke="${INK}" stroke-width="1"/>`); });
    }
  });
  // size of each changed end flap, in the row; and (on screen) every end flap can be clicked to change it for that row only
  if (lp.length >= 2 && !tab) R.forEach((r, i) => {
    [['L', X(scores[1]), ends.L[i]], ['R', X(scores[scores.length - 2]), ends.R[i]]].forEach(([sd, sc, edge]) => {
      const a = Math.min(sc, edge), b = Math.max(sc, edge), sz = ends.in[sd][i];
      if (sz != null && b - a >= 4) {
        o.push(arrow(a + 0.5, b - 0.5, r.m, INK));
        const lab = f(sz), w = lab.length * 6.2 + 6;
        const lx = b - a >= w + 4 ? (a + b) / 2 : sd === 'L' ? (x0 + a) / 2 : (b + x1) / 2;
        o.push(`<rect x="${(lx - w / 2).toFixed(1)}" y="${(r.m - 7).toFixed(1)}" width="${w.toFixed(1)}" height="13" fill="#fff"/>` + t(lx, r.m + 3.5, lab, { size: 10, weight: 700 }));
      }
      if (editable) o.push(`<rect class="ls-flapedit" data-edit="flap:${i}:${sd}" x="${(sd === 'L' ? x0 : sc).toFixed(1)}" y="${r.y.toFixed(1)}" width="${(sd === 'L' ? sc - x0 : x1 - sc).toFixed(1)}" height="${r.h.toFixed(1)}" fill="transparent"><title>Change this end flap for this row only</title></rect>`);
    });
  });
  scores.slice(1, -1).forEach((sc) => {
    const x = X(sc).toFixed(1);
    if (!tab && !slotsOn) { o.push(`<line x1="${x}" y1="${y0}" x2="${x}" y2="${yE}" stroke="${INK}" ${DASH}/>`); return; }
    R.forEach((r, i) => o.push(flap.has(i) && slotsOn
      ? `<rect x="${(+x - 2.2).toFixed(1)}" y="${r.y.toFixed(1)}" width="4.4" height="${r.h.toFixed(1)}" fill="#fff" stroke="${INK}" stroke-width="1"/>` // slot (cut out)
      : `<line x1="${x}" y1="${r.y.toFixed(1)}" x2="${x}" y2="${(r.y + r.h).toFixed(1)}" stroke="${INK}" ${DASH}/>`));
  });

  // Measurements like the plant's measurement sheet:
  // left = each width panel, right = running total down the side, top = each length panel, bottom = running total at each score.
  let cumW = 0;
  // one panel each way (a die-cut piece with no panels yet): its size once, along the bottom and down the right
  const oneUp = !DC && rows.length === 1, oneAcross = !DC && lp.length === 1;
  R.forEach((r, i) => {
    cumW += rows[i];
    if (wp.length && !DC && !oneUp) {
      o.push(`<g class="ls-dimedit" data-edit="wp:${i}"><rect x="${x0 - 52}" y="${(r.m - 7).toFixed(1)}" width="40" height="14" fill="#fff" fill-opacity="0"/>${t(x0 - 14, r.m + 3.5, f(rows[i]), { anchor: 'end', size: 10, weight: 700 })}${mmOn ? t(x0 - 14, r.m + 15, `(${mm(rows[i])})`, { anchor: 'end', size: 9 }) : ''}</g>`);
      o.push(`<line x1="${x0 - 7}" y1="${(r.y + 1.5).toFixed(1)}" x2="${x0 - 7}" y2="${(r.y + r.h - 1.5).toFixed(1)}" stroke="${INK}" stroke-width=".8" marker-start="url(#${uid}lak)" marker-end="url(#${uid}lak)"/>`);
      if (d.rowNames && d.rowNames[i] && r.h >= 26) o.push(t(x0 - 14, r.m + (mmOn ? 26 : 15), d.rowNames[i], { anchor: 'end', size: 8.5, fill: '#6b7c93' }));
      o.push(`<line x1="${x0 - 11}" y1="${r.y.toFixed(1)}" x2="${x0 - 3}" y2="${r.y.toFixed(1)}" stroke="${INK}" stroke-width=".8"/>`);
    }
    o.push(`<line x1="${x1 + 4}" y1="${r.y.toFixed(1)}" x2="${x1 + 14}" y2="${r.y.toFixed(1)}" stroke="${INK}"/>`);
    if (wp.length && !DC) { // (a plain die-cut sheet has its width once, on the far right)
      o.push(`<line x1="${x1 + 9}" y1="${(r.y + 1.5).toFixed(1)}" x2="${x1 + 9}" y2="${(r.y + r.h - 1.5).toFixed(1)}" stroke="${INK}" stroke-width=".8" marker-start="url(#${uid}lak)" marker-end="url(#${uid}lak)"/>`);
      o.push(t(x1 + 48, r.m + 3.5, f(cumW), { size: 10.5, weight: 700 }));
      if (mmOn) o.push(t(x1 + 48, r.m + 15, `(${mm(cumW)})`, { size: 9 }));
    }
  });
  o.push(`<line x1="${x1 + 4}" y1="${y0 + H}" x2="${x1 + 14}" y2="${y0 + H}" stroke="${INK}"/>`);
  // overall width down the right side
  const W = wp.length ? totW : bw;
  if (isFinite(W) && W > 0 && !oneUp) {
    const ox = DC ? 14 : 84; // a plain die-cut sheet has nothing else on its right
    o.push(`<line x1="${x1 + ox}" y1="${y0}" x2="${x1 + ox}" y2="${y0 + H}" stroke="${INK}" marker-start="url(#${uid}lak)" marker-end="url(#${uid}lak)"/>`);
    o.push(`<line x1="${x1 + ox - 6}" y1="${y0}" x2="${x1 + ox + 6}" y2="${y0}" stroke="${INK}" stroke-width=".8"/><line x1="${x1 + ox - 6}" y1="${y0 + H}" x2="${x1 + ox + 6}" y2="${y0 + H}" stroke="${INK}" stroke-width=".8"/>`);
    o.push(t(x1 + ox + 16, y0 + H / 2, f(W) + (mmOn ? ` (${mm(W)})` : ''), { size: 11, weight: 700, tr: `rotate(90 ${x1 + ox + 16} ${y0 + H / 2})` }));
  }

  const yb = y0 + H + 18;
  if (lp.length) {
    // top: size of each length panel
    // label(i) = [inches, mm or ''], dir = -1 for the top row (spare room above), +1 for the bottom row (below)
    const dimRow = (yl, label, edit = false, dir = -1) => lp.forEach((v, i) => {
      const a = X(scores[i]), b = X(scores[i + 1]), cx = (a + b) / 2, [inch, mmL] = label(i);
      const full = inch + (mmL ? ` (${mmL})` : ''), wOf = (s2) => s2.length * 6.2 + 6, room = b - a - 4;
      o.push(arrow(a + 0.5, b - 0.5, yl, INK));
      const g0 = edit ? `<g class="ls-dimedit" data-edit="lp:${i}">` : '', g1 = edit ? '</g>' : '';
      const onLine = (s2) => `<rect x="${(cx - wOf(s2) / 2).toFixed(1)}" y="${(yl - 7).toFixed(1)}" width="${wOf(s2).toFixed(1)}" height="13" fill="#fff"/>` + t(cx, yl + 3.5, s2, { size: 10, weight: 700 });
      const off = (s2, k, sz = 10) => t(cx, yl + 3.5 + dir * 11 * k, s2, { size: sz, weight: sz === 10 ? 700 : 400 });
      if (wOf(full) <= room) o.push(g0 + onLine(full) + g1); // fits on the arrow
      else if (i === 0) o.push(g0 + t(a - 3, yl + 3.5, full, { size: 10, weight: 700, anchor: 'end' }) + g1); // first (glue tab): outside on the left
      else if (wOf(inch) <= room) o.push(g0 + onLine(inch) + (mmL ? off(`(${mmL})`, 1, 9) : '') + g1); // narrow: mm just outside
      else o.push(g0 + off(inch, 1) + (mmL ? off(`(${mmL})`, dir < 0 ? 1 : 2, 9).replace(/x="([\d.]+)"/, (m0, x) => `x="${(+x + (dir < 0 ? wOf(inch) / 2 + 14 : 0)).toFixed(1)}"`) : '') + g1); // very narrow: beside the line
    });
    if (!oneAcross) {
      scores.forEach((sc) => o.push(`<line x1="${X(sc).toFixed(1)}" y1="${y0 - 18}" x2="${X(sc).toFixed(1)}" y2="${y0 - 3}" stroke="${INK}" stroke-width=".8"/>`));
      dimRow(y0 - 10, (i) => [f(lp[i]), mmOn ? String(mm(lp[i])) : ''], !DC, -1); // the top row can be clicked to change a panel
    }
    // bottom: running total at the end of each panel, centered under that panel (same layout as the top row)
    if (!DC) {
      scores.forEach((sc) => o.push(`<line x1="${X(sc).toFixed(1)}" y1="${y0 + H + 3}" x2="${X(sc).toFixed(1)}" y2="${y0 + H + 18}" stroke="${INK}" stroke-width=".8"/>`));
      dimRow(y0 + H + 11, (i) => [f(scores[i + 1]), mmOn ? String(mm(scores[i + 1])) : ''], false, 1);
    }
  }
  // die-cut box (picture 2): each length panel's name just inside the top edge, where it fits
  if (d.colNames) lp.forEach((v, i) => { const a = X(scores[i]), b = X(scores[i + 1]), nm = d.colNames[i] || ''; if (nm && nm.length * 4.6 + 4 <= b - a) o.push(t((a + b) / 2, y0 + 10, nm, { size: 8, fill: '#6b7c93' })); });
  if (d.estNote) o.push(t((x0 + x1) / 2, yb + 37, d.estNote, { size: 8.5, fill: '#a05a00' }));
  const blankNote = isFinite(bl) && bl > 0 && lp.length && !near(bl, totL) ? ` (blank ${f(bl)})` : '';
  if (DC) o.push(t((x0 + x1) / 2, yb + 24, dg.ok ? `Sheet ${f(dg.sW)} × ${f(dg.sL)} · ${dg.uW * dg.uL}-up · measured from the sheet edges` : 'Die-cut sheet: type the die blank size and the sheet size', { size: 10.5, weight: 600 }));
  else if (!d.isDieBox) o.push(t((x0 + x1) / 2, yb + 24, lp.length ? `${f(totL)} scored length${blankNote}` : isFinite(bl) && bl > 0 ? `${f(bl)} blank length` : '', { size: 10.5, weight: 600 }));

  // plates
  const plates = (d.plates || []).map((p, i) => ({ ...p, i, s: pin(p.start), w: pin(p.width) })).filter((p) => isFinite(p.s) && p.panel >= 1 && p.panel <= R.length);
  const pxIn = (x1 - x0) / totL;
  const blueLabs = {}; // blue up/down numbers per panel row
  plates.forEach((p) => {
    const r = R[p.panel - 1];
    const m = r.m + Math.max(-0.5, Math.min(0.5, +p.dy || 0)) * r.h; // up/down inside the panel
    p.cy = m;
    const selBox = (x, y, w, h) => { itemHs[p.i] = h / r.h; p.bx0 = x; p.bx1 = x + w; p.by0 = y; p.by1 = y + h; if (p.i === selIdx) o.push(`<rect x="${(x - 4).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="${(w + 8).toFixed(1)}" height="${(h + 8).toFixed(1)}" rx="3" fill="none" stroke="#1a73e8" stroke-width="2.5" stroke-dasharray="5 3" pointer-events="none"/>`); };
    const ang = angleOf(p), side = ang % 180 === 90;
    const rot = (cx, cy = m) => (ang ? ` transform="rotate(${ang} ${cx.toFixed(1)} ${cy.toFixed(1)})"` : '');
    if (p.kind === 'text') {
      const fs = textFs(p);
      let ls = String(p.text || '').split('\n').map((x) => x.trim()).filter(Boolean);
      if (!ls.length) ls = ['TEXT'];
      const lh = fs * 1.2, hh = ls.length * lh + fs * 0.3;
      const w = Math.max(...ls.map((x) => x.length)) * fs * 0.6 + 6, xa = X(p.s) - (side ? (w - hh) / 2 : 0), y = m - hh / 2;
      const base = m - ((ls.length - 1) * lh) / 2 + fs * 0.35;
      o.push(`<g class="ls-plate${inkCls(d, p)}"${inkSty(d, p)} data-pi="${p.i}"><g${rot(xa + w / 2)}><rect x="${xa.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${hh.toFixed(1)}" fill="${p.hl ? '#ffeb3b' : '#fff'}" fill-opacity="${p.hl ? 1 : 0}"/>${ls.map((x, k) => t(p.ta === 'center' ? xa + w / 2 : p.ta === 'right' ? xa + w - 3 : xa + 3, base + k * lh, x, { size: fs, weight: 700, anchor: p.ta === 'center' ? 'middle' : p.ta === 'right' ? 'end' : 'start' })).join('')}</g></g>`);
      if (side) selBox(xa + w / 2 - hh / 2, m - w / 2, hh, w); else selBox(xa, y, w, hh);
      p.skip = true;
      return;
    }
    if (p.kind === 'bmc') {
      // A BMC is 2" round: drawn exactly 2" across and 2" up and down at this drawing's scale (the panel rows can be drawn
      // taller or shorter than the length, so the stamp follows each direction's own scale, like the text and the plates)
      const D = BMC_IN, rowIn0 = rows[p.panel - 1], rx = (D * pxIn) / 2, ry = rowIn0 > 0 ? Math.min(r.h / 2, ((D / rowIn0) * r.h) / 2) : Math.min(r.h / 2, rx);
      const rr = Math.min(rx, ry), cx = X(p.s + D / 2), xa = cx - rx;
      const b = bmcOf(p), big = rr >= 15;
      o.push(`<g class="ls-plate${inkCls(d, p)}"${inkSty(d, p)} data-pi="${p.i}"><g${rot(cx)}><ellipse cx="${cx.toFixed(1)}" cy="${m.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="${p.hl ? '#ffeb3b' : '#fff'}" stroke="${INK}" stroke-width="1.2"/>${rr > 5 ? `<ellipse cx="${cx.toFixed(1)}" cy="${m.toFixed(1)}" rx="${(rx - 2).toFixed(1)}" ry="${(ry - 2).toFixed(1)}" fill="none" stroke="${INK}" stroke-width=".5"/>` : ''}${big ? t(cx, m - 1, 'BMC', { size: 7.5, weight: 700 }) + t(cx, m + 7, `${b.v} ${b.tst === 'ECT' ? 'ECT' : 'LB'}`, { size: 6 }) : t(cx, m + Math.min(6, Math.max(3, rr * 0.85)) * 0.36, 'BMC', { size: Math.min(6.5, Math.max(3, rr * 0.85)), weight: 700 })}</g></g>`);
      selBox(xa, m - ry, rx * 2, ry * 2);
      p.xa = Math.min(xa, X(p.s)); p.xb = Math.max(cx + rx, X(p.s + D)); p.e = p.s + D;
      // blue up / down distances to the panel's scores, worked out for a true 2" circle
      const rowIn = rows[p.panel - 1];
      if (!p.nodim && rowIn > 0) {
        const dy = Math.max(-0.5, Math.min(0.5, +p.dy || 0));
        [[r.y, m - ry, (0.5 + dy) * rowIn - D / 2, 'top'], [m + ry, r.y + r.h, (0.5 - dy) * rowIn - D / 2, 'bottom']].forEach(([ya, yb2, gIn, side]) => {
          if (!(gIn > 1 / 32) || yb2 - ya < 6 || hidSide(p, side)) return;
          o.push(`<!--e${p.i}${side}-->`);
          o.push(`<line x1="${cx.toFixed(1)}" y1="${(ya + 0.5).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(yb2 - 0.5).toFixed(1)}" stroke="${BLUE}" stroke-width="1" marker-start="url(#${uid}lab)" marker-end="url(#${uid}lab)"/>`);
          const lab = q(gIn), lw = lab.length * 5.4 + 8, ly = (ya + yb2) / 2;
          (blueLabs[p.panel] = blueLabs[p.panel] || []).push({ x1: cx + 3, x2: cx + 3 + lw, y: ly + 3.4 });
          o.push(`<rect x="${(cx + 3).toFixed(1)}" y="${(ly - 6).toFixed(1)}" width="${lw.toFixed(1)}" height="12" fill="#fff" fill-opacity=".9"/>` + t(cx + 3 + lw / 2, ly + 3.4, lab, { size: 9.5, fill: BLUE, weight: 700 }), '<!--/e-->');
        });
      }
      return;
    }
    const w = isFinite(p.w) && p.w > 0 ? p.w : totL * 0.1;
    // "Fit in panel": a logo bigger than its panel is drawn shrunk to fit (same centre); its real size is in Print Detail
    let fitK = 1;
    if (p.fit && p.img) {
      const mid0 = p.s + w / 2, k0 = Math.max(0, scores.findIndex((sc, j) => j < scores.length - 1 && mid0 >= sc - 1e-6 && mid0 < scores[j + 1])), pa = scores[k0] ?? 0, pb = scores[k0 + 1] ?? totL;
      const rIn0 = rows[p.panel - 1], pl0 = pin(p.plen);
      fitK = Math.min(1, ((pb - pa) * 0.85) / w, rIn0 > 0 && pl0 > 0 ? (rIn0 * 0.85) / pl0 : 1);
    }
    const sD = p.s + (w * (1 - fitK)) / 2, wD = w * fitK;
    const xa = X(sD), xb = Math.max(X(sD + wD), xa + (p.img ? 10 : 24)); /* a logo is drawn at its true size (a small one near a score must not cover the gap); copy needs room to read */
    // Fit all of the copy: shrink the type (9 → 5 px) and let the box grow up to ~90% of the panel height.
    // plate size top to bottom: Length in inches (drawn at the panel's scale), else an older dragged share of the panel
    const plIn = pin(p.plen) * (fitK < 1 ? fitK : 1), rowIn = rows[p.panel - 1];
    const setH = isFinite(plIn) && plIn > 0 && rowIn > 0 ? Math.max(6, Math.min(0.98, plIn / rowIn) * r.h)
      : +p.hgt > 0 ? Math.max(0.15, Math.min(0.98, +p.hgt)) * r.h : 0;
    const cx = (xa + xb) / 2, hMax = setH || r.h * 0.9, base = setH || Math.min(r.h * 0.8, 52), bw = xb - xa;
    // a sideways plate runs its lines top to bottom: a line gets the box height, the stack of lines the box width
    const alongMax = side ? hMax : bw, acrossMax = side ? bw : hMax;
    const raw = p.kind === 'hole' ? [] : String(p.text || '').split('\n').map((x) => x.trim()).filter(Boolean);
    let fs = 9, lines = [];
    if (+p.fsz > 0) { // size typed by hand: keep it, just wrap
      fs = clampFs(p.fsz);
      lines = raw.flatMap((x) => wrapHard(x, Math.max(3, Math.floor((alongMax - 6) / (fs * 0.58)))));
    } else {
      for (; fs >= 5; fs -= 0.5) {
        const per = Math.max(3, Math.floor((alongMax - 6) / (fs * 0.58)));
        lines = raw.flatMap((x) => wrapHard(x, per));
        const splitsWord = raw.some((x) => x.split(/\s+/).some((w) => w.length > per));
        if (lines.length * fs * 1.18 + 6 <= acrossMax && (!splitsWord || fs <= 6)) break; // shrink a little more rather than break a word
      }
      fs = Math.max(5, fs);
      autoFs[p.i] = fs;
    }
    const lh = fs * 1.18;
    const maxL = Math.max(1, Math.floor((acrossMax - 6) / lh));
    if (lines.length > maxL) { lines = lines.slice(0, maxL); lines[maxL - 1] += '…'; }
    // a logo with no Length typed takes its own shape: the box grows taller as the plate gets wider
    const ir = p.img ? ratioOf(p.img) : 0;
    // a logo in a very tall panel (drawn squeezed up and down) would come out tiny: let its box grow toward its true shape,
    // up to the panel's height. It only ever grows (a normal panel keeps the box exactly as before).
    const trueH = 0; /* logos are drawn at their actual size on the box (Print Detail shows the art) */
    const h = trueH > setH + 2 ? trueH
      : p.img && !setH && ir ? Math.max(12, Math.min(hMax, (side ? bw / ir : bw * ir) + 4))
      : p.img || setH ? base
      : side ? Math.max(base, Math.min(hMax, Math.max(1, ...lines.map((l) => l.length)) * fs * 0.58 + 10))
        : Math.max(base, Math.min(hMax, lines.length * lh + 8));
    // a grown logo keeps the edge nearest a score where it was (a label 1/4" under the top score grows down, not over the score)
    const dyG = +p.dy || 0, yG = dyG < -0.05 ? m - setH / 2 : dyG > 0.05 ? m + setH / 2 - h : m - h / 2;
    const y = trueH > setH + 2 ? Math.max(r.y + 3, Math.min(r.y + r.h - h - 3, yG)) : m - h / 2; // a grown logo stays inside its panel
    const ym = y + h / 2; // the logo / copy is drawn centred in its box
    // the copy / logo is laid out upright in a box the turned way round (vw × vh), centred on the plate, then turned
    const vw = side ? h : bw, vh = side ? bw : h, vxa = cx - vw / 2, vxb = cx + vw / 2, vya = ym - vh / 2;
    const y1 = ym - ((lines.length - 1) * lh) / 2 + fs * 0.35;
    const txt = p.img
      ? `<image href="${p.img}" x="${(vxa + 2).toFixed(1)}" y="${(vya + 2).toFixed(1)}" width="${Math.max(1, vw - 4).toFixed(1)}" height="${Math.max(1, vh - 4).toFixed(1)}" preserveAspectRatio="${fillLogo(p) && fitsShape(ir, vw, vh) ? 'none' : 'xMidYMid meet'}" style="mix-blend-mode:multiply"/>`
      : lines.map((ln, k) => t(p.ta === 'left' ? vxa + 4 : p.ta === 'right' ? vxb - 4 : cx, y1 + k * lh, ln, { size: fs, weight: 600, anchor: p.ta === 'left' ? 'start' : p.ta === 'right' ? 'end' : 'middle' })).join('');
    if (p.kind === 'hole') o.push(`<g class="ls-plate" data-pi="${p.i}">${holeSvg(p, xa, y, bw, h)}</g>`); else
    o.push(`<g class="ls-plate${inkCls(d, p)}"${inkSty(d, p)} data-pi="${p.i}"><rect class="ls-pbox" x="${xa.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${p.hl ? '#ffeb3b' : '#fff'}" fill-opacity="${p.hl ? 1 : 0}" stroke="#8a96a3" stroke-width=".8" stroke-dasharray="3 3"/><g${rot(cx, ym)}>${txt}</g></g>`);
    selBox(xa, y, xb - xa, h);
    // plate length (its width along the sheet): arrow across the plate, under it (or over it when there is no room)
    const pw = pin(p.width);
    let wLab = 0; // width of the plate-size number in the middle, so the blue arrows can sit just beside it
    // hand hole: its size as one label (Width × Length) just under it, or over it when there is no room
    if (p.kind === 'hole' && !p.nosize && (pw > 0 || plIn > 0)) {
      const lab = [pw > 0 ? q(pw) : '?', plIn > 0 ? q(plIn) : '?'].join(' × '), lw = lab.length * 5.2 + 8, ccx = (xa + xb) / 2;
      const below = y + h + 14 <= r.y + r.h - 2, yl = below ? y + h + 9 : y - 6;
      o.push(`<rect x="${(ccx - lw / 2).toFixed(1)}" y="${(yl - 6).toFixed(1)}" width="${lw.toFixed(1)}" height="11" fill="#fff" fill-opacity=".9"/>` + t(ccx, yl + 3, lab, { size: 9, weight: 700, fill: GREEN }));
      wLab = lw;
    }
    if (!p.nosize && p.kind !== 'hole' && d.plateSizes === 'show' && isFinite(pw) && pw > 0 && xb - xa >= 14) {
      const below = y + h + 13 <= r.y + r.h - 2, yd = below ? y + h + 7 : y - 7;
      const lab = q(pw), lw = lab.length * 5.4 + 8, ccx = (xa + xb) / 2;
      o.push(`<line x1="${xa.toFixed(1)}" y1="${(below ? y + h + 2 : y - 2).toFixed(1)}" x2="${xa.toFixed(1)}" y2="${(yd + (below ? 3 : -3)).toFixed(1)}" stroke="${INK}" stroke-width=".6"/>`);
      o.push(`<line x1="${xb.toFixed(1)}" y1="${(below ? y + h + 2 : y - 2).toFixed(1)}" x2="${xb.toFixed(1)}" y2="${(yd + (below ? 3 : -3)).toFixed(1)}" stroke="${INK}" stroke-width=".6"/>`);
      o.push(arrow(xa + 0.5, xb - 0.5, yd, INK));
      if (xb - xa >= lw + 10) wLab = lw;
      if (xb - xa >= lw + 10) o.push(`<rect x="${(ccx - lw / 2).toFixed(1)}" y="${(yd - 5.5).toFixed(1)}" width="${lw.toFixed(1)}" height="11" fill="#fff"/>` + t(ccx, yd + 3.2, lab, { size: 9, weight: 700 }));
      else o.push(t(xb + 3, yd + 3.2, lab, { size: 9, weight: 700, anchor: 'start' })); // narrow plate: number beside the arrow
    }
    // plate length top to bottom: arrow on the right side of the plate (gap arrows on that side start past it)
    if (!p.nosize && p.kind !== 'hole' && d.plateSizes === 'show' && isFinite(plIn) && plIn > 0 && h >= 12) {
      const xd = xb + 6;
      o.push(`<line x1="${(xb + 1).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(xd + 3).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${INK}" stroke-width=".6"/><line x1="${(xb + 1).toFixed(1)}" y1="${(y + h).toFixed(1)}" x2="${(xd + 3).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${INK}" stroke-width=".6"/>`);
      o.push(`<line x1="${xd.toFixed(1)}" y1="${(y + 0.5).toFixed(1)}" x2="${xd.toFixed(1)}" y2="${(y + h - 0.5).toFixed(1)}" stroke="${INK}" stroke-width="1" marker-start="url(#${uid}lak)" marker-end="url(#${uid}lak)"/>`);
      const lab = q(plIn);
      o.push(`<rect x="${(xd - 6).toFixed(1)}" y="${(m - lab.length * 2.7 - 4).toFixed(1)}" width="12" height="${(lab.length * 5.4 + 8).toFixed(1)}" fill="#fff"/>` + t(xd + 3.2, m, lab, { size: 9, weight: 700, tr: `rotate(-90 ${(xd + 3.2).toFixed(1)} ${m.toFixed(1)})` }));
      p.dimR = 14;
    }
    // blue distances from the plate up to the panel's top score and down to its bottom score (left of the plate, clear of the other arrows).
    // They belong to "distances", not to the plate size, so hiding the plate size keeps them.
    const isHole = p.kind === 'hole', VC = isHole ? GREEN : BLUE, vm = isHole ? 'lag' : 'lab';
    if (!p.nodim && !(fitK < 1) && isFinite(plIn) && plIn > 0) {
      // in the middle of the plate (just right of the plate-size number when it is shown); a hand hole only from the top score down
      const pxPerIn = r.h / rowIn, xv = (xa + xb) / 2 + (wLab && !isHole ? wLab / 2 + 6 : 0);
      // worked out from the typed Length and the position (not from the drawing, which keeps very thin plates at least 6 px tall)
      const dyc = Math.max(-0.5, Math.min(0.5, +p.dy || 0)), gTop = (0.5 + dyc) * rowIn - plIn / 2, gBot = (0.5 - dyc) * rowIn - plIn / 2;
      (isHole ? [[r.y, y, gTop, 'top']] : [[r.y, y, gTop, 'top'], [y + h, r.y + r.h, gBot, 'bottom']]).forEach(([ya, yb2, gExact, side]) => {
        const gIn = plIn < rowIn ? gExact : (yb2 - ya) / pxPerIn;
        if (gIn < 1 / 32 || yb2 - ya < 0.5 || hidSide(p, side)) return;
        o.push(`<!--e${p.i}${side}-->`);
        if (yb2 - ya < 10) {
          // too tight for an arrow (e.g. 1/8" off a score): a short bar across the gap, the number just outside it with a leader
          const top = ya <= r.y + 0.5, lab = q(gIn), lw = lab.length * 5.4 + 8, ly = top ? ya - 9 : yb2 + 9;
          o.push(`<line x1="${(xv - 4).toFixed(1)}" y1="${ya.toFixed(1)}" x2="${(xv + 4).toFixed(1)}" y2="${ya.toFixed(1)}" stroke="${VC}" stroke-width="1.2"/><line x1="${(xv - 4).toFixed(1)}" y1="${yb2.toFixed(1)}" x2="${(xv + 4).toFixed(1)}" y2="${yb2.toFixed(1)}" stroke="${VC}" stroke-width="1.2"/><line x1="${xv.toFixed(1)}" y1="${ya.toFixed(1)}" x2="${xv.toFixed(1)}" y2="${yb2.toFixed(1)}" stroke="${VC}" stroke-width="1.6"/>`);
          o.push(`<line x1="${xv.toFixed(1)}" y1="${(top ? ya : yb2).toFixed(1)}" x2="${(xv + 4).toFixed(1)}" y2="${(top ? ly + 3 : ly - 3).toFixed(1)}" stroke="${VC}" stroke-width=".7"/>`);
          o.push(`<rect x="${(xv + 4).toFixed(1)}" y="${(ly - 6).toFixed(1)}" width="${lw.toFixed(1)}" height="12" fill="#fff" fill-opacity=".95"/>` + t(xv + 4 + lw / 2, ly + 3.4, lab, { size: 9.5, fill: VC, weight: 700 }), '<!--/e-->');
          return;
        }
        o.push(`<line x1="${xv.toFixed(1)}" y1="${(ya + 0.5).toFixed(1)}" x2="${xv.toFixed(1)}" y2="${(yb2 - 0.5).toFixed(1)}" stroke="${VC}" stroke-width="1" marker-start="url(#${uid}${vm})" marker-end="url(#${uid}${vm})"/>`);
        const lab = q(gIn), lw = lab.length * 5.4 + 8, ly = (ya + yb2) / 2;
        // number to the right of the arrow (remembered so the red numbers keep clear of it)
        const bl = { x1: xv + 3, x2: xv + 3 + lw, y: ly + 3.4 }; (blueLabs[p.panel] = blueLabs[p.panel] || []).push(bl);
        const mkV = (yy) => `<g data-dl="1"><rect x="${(xv + 3).toFixed(1)}" y="${(yy - 6).toFixed(1)}" width="${lw.toFixed(1)}" height="12" fill="#fff"/>` + t(xv + 3 + lw / 2, yy + 3.4, lab, { size: 9.5, fill: VC, weight: 700 }) + '</g>';
        o.vl.push({ k: o.length, ya: ya + 7, yb: yb2 - 7, ly, mk: mkV, bl, x1: xv - 1, x2: xv + 3 + lw });
        o.push(mkV(ly), '<!--/e-->');
      });
    }
    if (p.i === selIdx) { // resize handles: right edge = width, bottom edge = height
      o.push(`<rect class="ls-handle" data-handle="w" data-hpi="${p.i}" x="${(xb + 1).toFixed(1)}" y="${(m - 7).toFixed(1)}" width="9" height="14" rx="2" fill="#1a73e8" stroke="#fff" stroke-width="1.5"/>`);
      o.push(`<rect class="ls-handle" data-handle="h" data-hpi="${p.i}" x="${(cx - 7).toFixed(1)}" y="${(y + h + 1).toFixed(1)}" width="14" height="9" rx="2" fill="#1a73e8" stroke="#fff" stroke-width="1.5"/>`);
    }
    p.xa = xa; p.xb = xb + (p.dimR || 0); p.e = p.s + w; p.fitted = fitK < 1; p.yt = y; p.yb = y + h; // a shrunk logo's distances would not be real: none drawn
  });
  // purple distances between items stacked in the same panel (logo above text above BMC…): from one item's bottom to the
  // top of the nearest item below it that lines up with it. Hide one with the item's Space top / bottom buttons.
  for (let i = 1; i <= R.length; i++) {
    const r = R[i - 1], rowIn = rows[i - 1]; if (!(rowIn > 0)) continue;
    const its = plates.filter((p) => p.panel === i && p.by0 !== undefined && !p.fitted && p.kind !== 'hole');
    its.forEach((A) => {
      let B = null;
      for (const C of its) if (C !== A && C.by0 >= A.by1 - 0.5 && Math.min(A.bx1, C.bx1) - Math.max(A.bx0, C.bx0) > 2 && (!B || C.by0 < B.by0)) B = C;
      if (!B || (A.nodim && B.nodim) || hidSide(A, 'bottom') || hidSide(B, 'top')) return;
      // worked out in inches from each item's position and real size (BMC 2", text 1/2" a line, a plate's typed size); the drawing only if unknown
      const hIn = (P) => { const side = [90, 270].includes(angleOf(P)), pl = pin(P.plen), pw = pin(P.width);
        if (P.kind === 'bmc') return BMC_IN;
        if (P.kind === 'text') return side ? NaN : Math.max(1, String(P.text || '').split('\n').filter((x) => x.trim()).length) * textIn(P);
        const v = side ? pw : pl; return v > 0 ? v : NaN; };
      const ext = (P) => { const c = (0.5 + Math.max(-0.5, Math.min(0.5, +P.dy || 0))) * rowIn, h = hIn(P); return isFinite(h) ? [c - h / 2, c + h / 2] : [((P.by0 - r.y) * rowIn) / r.h, ((P.by1 - r.y) * rowIn) / r.h]; };
      const gIn = ext(B)[0] - ext(A)[1]; if (!(gIn > 1 / 32) || B.by0 - A.by1 < 6) return;
      for (const [P, side] of [[A, 'bottom'], [B, 'top']]) { const k = o.indexOf(`<!--e${P.i}${side}-->`); if (k >= 0) for (let j = k; j < o.length; j++) { const end = o[j] === '<!--/e-->'; o[j] = ''; if (end) break; } } // measured to each other instead of to the scores
      const xm = (Math.max(A.bx0, B.bx0) + Math.min(A.bx1, B.bx1)) / 2, ya = A.by1, yb2 = B.by0;
      o.push(`<line x1="${xm.toFixed(1)}" y1="${(ya + 0.5).toFixed(1)}" x2="${xm.toFixed(1)}" y2="${(yb2 - 0.5).toFixed(1)}" stroke="${PURPLE}" stroke-width="1" marker-start="url(#${uid}lap)" marker-end="url(#${uid}lap)"/>`);
      const lab = q(gIn), lw = lab.length * 5.4 + 8, ly = (ya + yb2) / 2;
      const bl = { x1: xm + 3, x2: xm + 3 + lw, y: ly + 3.4 }; (blueLabs[i] = blueLabs[i] || []).push(bl);
      const mkV = (yy) => `<g data-dl="1"><rect x="${(xm + 3).toFixed(1)}" y="${(yy - 6).toFixed(1)}" width="${lw.toFixed(1)}" height="12" fill="#fff"/>` + t(xm + 3 + lw / 2, yy + 3.4, lab, { size: 9.5, fill: PURPLE, weight: 700 }) + '</g>';
      o.vl.push({ k: o.length, ya: ya + 7, yb: yb2 - 7, ly, mk: mkV, bl, x1: xm - 1, x2: xm + 3 + lw });
      o.push(mkV(ly));
    });
  }
  // gaps: from the nearest score (or plate) on the left of each plate, and from the last plate to the next score
  for (let i = 1; i <= R.length; i++) {
    const all = plates.filter((p) => p.panel === i && !p.skip && !p.nodim && !p.fitted);
    // hand holes are cut, not print: each one is measured on its own, from the score on its left (green)
    const holes = all.filter((p) => p.kind === 'hole'), row = all.filter((p) => p.kind !== 'hole').sort((a, b) => a.s - b.s);
    if (!all.length) continue;
    let prevEnd = null, prevDim = 0, prev = null;
    const placed = (blueLabs[i] || []).slice(), botY = R[i - 1].y + R[i - 1].h - 3;
    // two items are side by side (measure between them) when they share most of their height; a small logo beside a
    // tall strip running down the panel is not: the strip is measured from the score instead
    const o2b = (list) => Math.max(...list.map((o2) => o2.yb));
    const sideBySide = (a, b) => { if (!a || !b) return false; if (![a.yt, a.yb, b.yt, b.yb].every(isFinite)) return true; /* height not known: side by side, as before */ const ov = Math.min(a.yb, b.yb) - Math.max(a.yt, b.yt), big = Math.max(a.yb - a.yt, b.yb - b.yt);
      return ov > 0 && ov >= big * 0.25; };
    holes.forEach((p) => {
      const sc = scores.filter((s) => s <= p.s + 1e-6).pop() ?? 0;
      if (p.s - sc > 0.01 && !hidSide(p, 'left')) gapMark(o, X(sc), p.xa, p.cy, q(p.s - sc), GREEN, t, arrow, R[i - 1].y + 10, null, placed, botY);
    });
    row.forEach((p, k) => {
      const sc = scores.filter((s) => s <= p.s + 1e-6).pop() ?? 0;
      // from the item before it, unless that one sits above / below it (overlaps along the length): then from the score
      const fromPlate = prevEnd !== null && prevEnd >= sc - 1e-6 && prevEnd <= p.s + 1e-6 && (!prev || prev.e < prevEnd - 1e-6 || sideBySide(prev, p));
      const a = fromPlate ? prevEnd : sc;
      const gap = p.s - a;
      let y = p.cy; const topY = R[i - 1].y + 10;
      // measured from the score past other items (a strip beside a logo): run the arrow where nothing is in the way
      if (!fromPlate) {
        const inWay = row.filter((o2) => o2 !== p && o2.e <= p.s + 1e-6 && o2.s >= a - 1e-6), clear = (yy) => inWay.every((o2) => yy < o2.yt - 6 || yy > o2.yb + 6);
        if (!clear(y)) y = [p.yb - 10, p.yt + 10, (p.yb + o2b(inWay)) / 2].find((yy) => yy > p.yt && yy < p.yb && clear(yy)) ?? y;
      }
      // start past the previous plate's Length dimension when there is room, else at the plate edge itself
      const xs = X(a) + (fromPlate && p.xa - (X(a) + prevDim) >= 8 ? prevDim : 0);
      if (gap > 0.01 && !hidSide(p, 'left')) gapMark(o, xs, p.xa, y, (isEst(p) ? '≈' : '') + q(gap), p.kind === 'hole' ? GREEN : fromPlate ? PURPLE : RED, t, arrow, topY, p.vdim ? p.xa - 12 : null, placed, botY);
      prevEnd = Math.max(prevEnd ?? -Infinity, p.e); prevDim = p.dimR || 0; prev = p;
      // gap to the next score, when that score comes before the next plate
      // (an item further along that sits above / below this one, not beside it, does not count: this one still gets its own right distance,
      // unless that line would run through another item)
      const runsThrough = (n) => n.yt !== undefined && p.cy > n.yt - 2 && p.cy < n.yb + 2;
      const next = row.slice(k + 1).find((n) => n.s >= p.e - 1e-6 && (sideBySide(p, n) || runsThrough(n))), scR = scores.find((s) => s >= p.e - 1e-6) ?? totL;
      if ((!next || scR <= next.s + 1e-6) && scR - p.e > 0.01 && p.kind !== 'hole' && !hidSide(p, 'right')) { /* a hand hole is measured from the left only */ gapMark(o, X(scR) - p.xb >= 8 ? p.xb : X(scR) - (p.xb - (p.dimR || 0)) >= 4 ? p.xb - (p.dimR || 0) : Math.min(X(p.e), X(scR) - 2), X(scR), y, (isEst(p) ? '≈' : '') + q(scR - p.e), p.kind === 'hole' ? GREEN : RED, t, arrow, topY, null, placed, botY); prevEnd = scR; prevDim = 0; }
    });
  }

  // an up / down number never sits on a line running across: slide it along its own arrow to a clear spot
  { const crosses = (yy, L) => o.hl.some((h) => h.y > yy - 8 && h.y < yy + 8 && Math.min(h.x2, L.x2) - Math.max(h.x1, L.x1) > 0);
    for (const L of o.vl) { if (!o[L.k] || !crosses(L.ly, L)) continue;
      let ny; for (let dd = 3; dd <= L.yb - L.ya && ny === undefined; dd += 3) ny = [L.ly - dd, L.ly + dd].find((yy) => yy >= L.ya && yy <= L.yb && !crosses(yy, L) && !o.vl.some((M) => M !== L && o[M.k] && M.x1 < L.x2 && M.x2 > L.x1 && Math.abs(M.ly - yy) < 13));
      if (ny !== undefined) { o[L.k] = L.mk(ny); L.ly = ny; L.bl.y = ny + 3.4; } } }
  // numbers on top of every line, so a line never runs through a number (it goes behind it)
  { const labs = [], rest = []; for (const x of o) (typeof x === 'string' && x.startsWith('<g data-dl')) ? labs.push(x) : rest.push(x); o.length = 0; o.push(...rest, ...labs); }
  const mk = (id, c) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1L10 5L0 9z" fill="${c}"/></marker>`;
  return `<svg class="ls-svg" data-x0="${x0}" data-x1="${x1}" data-totl="${totL}" data-rowsin="${rows.join(',')}" data-rows="${R.map((r) => r.y.toFixed(1) + ',' + r.h.toFixed(1)).join(';')}" viewBox="0 0 ${vbW} ${yb + (d.estNote ? 44 : 36)}"${d.solo || (DC && d.dieHideBox === 'yes') ? ` width="${vbW}" height="${yb + (d.estNote ? 44 : 36)}"` : ''} xmlns="http://www.w3.org/2000/svg" font-family="Arial, Helvetica, sans-serif"><defs>${mk(uid + 'lak', INK)}${mk(uid + 'lar', RED)}${mk(uid + 'lab', BLUE)}${mk(uid + 'lag', GREEN)}${mk(uid + 'lap', PURPLE)}</defs>${o.join('')}</svg>`;
}

// maxRight: the label must end left of this x (keeps it off the blue top/bottom number beside the plate)
// placed: labels already put at the top / bottom of this panel row, so a new one never lands on another (it moves to the bottom)
// Hand hole: a rounded slot. Cut-out = solid cut line, shaded (the board is removed).
// Hinged = cut on three sides, the straight fold line (dashed) left on, top or bottom.
function holeSvg(p, x, y, w, h) {
  const hl = p.hl ? '#ffeb3b' : null, f1 = (v) => v.toFixed(1);
  if (!isHinge(p)) {
    const rr = Math.min(h, w) / 2;
    return `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" rx="${f1(rr)}" fill="${hl || '#d5d9de'}" stroke="#111" stroke-width="1.3"/>`
      + (w >= 46 && h >= 9 ? `<text x="${f1(x + w / 2)}" y="${f1(y + h / 2 + 2.6)}" text-anchor="middle" font-size="7" font-weight="700" fill="#333" font-family="Arial,sans-serif">HAND HOLE</text>` : '');
  }
  const bottom = angleOf(p) === 180, rr = Math.min(h * 0.9, w / 2), yH = bottom ? y + h : y, yF = bottom ? y : y + h, sg = bottom ? -1 : 1;
  // three cut sides with rounded corners away from the fold
  const cut = `M${f1(x)} ${f1(yH)} V${f1(yF - sg * rr)} A${f1(rr)} ${f1(rr)} 0 0 ${bottom ? 1 : 0} ${f1(x + rr)} ${f1(yF)} H${f1(x + w - rr)} A${f1(rr)} ${f1(rr)} 0 0 ${bottom ? 1 : 0} ${f1(x + w)} ${f1(yF - sg * rr)} V${f1(yH)}`;
  return `<path d="${cut} Z" fill="${hl || '#eef1f4'}" stroke="none"/><path d="${cut}" fill="none" stroke="#111" stroke-width="1.3"/>`
    + `<line x1="${f1(x)}" y1="${f1(yH)}" x2="${f1(x + w)}" y2="${f1(yH)}" stroke="#111" stroke-width="1" stroke-dasharray="4 3"/>`
    + (w >= 46 && h >= 9 ? `<text x="${f1(x + w / 2)}" y="${f1(y + h / 2 + 2.6)}" text-anchor="middle" font-size="7" font-weight="700" fill="#333" font-family="Arial,sans-serif">HINGED H.H.</text>` : '');
}
// End flaps changed for one row only: d.flapEnds = "5L=2; 5R=2" (row number, side, flap size in inches)
function parseEnds(v) { const m = {}; String(v || '').split(/[;,]/).forEach((x) => { const r = x.trim().match(/^(\d+)([LR])\s*=\s*(.+)$/i); if (r) m[r[1] + r[2].toUpperCase()] = pin(r[3]); }); return m; }
function rowEnds(d, n, lp, X, x0, x1, tab) {
  const m = parseEnds(d.flapEnds), out = { L: [], R: [], in: { L: [], R: [] }, any: false };
  for (let i = 0; i < n; i++) {
    ['L', 'R'].forEach((sd) => {
      const v = m[(i + 1) + sd], full = sd === 'L' ? lp[0] : lp[lp.length - 1];
      const ok = lp.length >= 2 && !tab && isFinite(v) && v >= 0 && v < full;
      if (sd === 'L') out.L[i] = ok ? X(lp[0] - v) : x0; else out.R[i] = ok ? X(lp.slice(0, -1).reduce((a, b) => a + b, 0) + v) : x1;
      out.in[sd][i] = ok ? v : null;
      if (ok) out.any = true;
    });
  }
  return out;
}
function gapMark(o, xa, xb, y, label, c, t, arrow, topY = null, maxRight = null, placed = null, botY = null) {
  if (xb - xa < 1.5) return;
  const w = label.length * 5.4 + 8; let cx = (xa + xb) / 2;
  if (o.hl) o.hl.push({ x1: xa, x2: xb, y });
  if (xb - xa >= 8) o.push(arrow(xa + 1, xb - 1, y, c));
  else o.push(`<line x1="${xa.toFixed(1)}" y1="${y.toFixed(1)}" x2="${xb.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${c}" stroke-width="2"/>`); // too tight for arrowheads
  if (xb - xa < w + 14) { // short gap: label goes at the top of the panel (clear of the plate) so the arrow stays visible
    let ly = topY !== null ? Math.min(topY, y - 8) : y - 8;
    const lx = maxRight != null && cx + w / 2 > maxRight ? maxRight - w / 2 : cx;
    const hits = (yy) => placed && placed.some((b) => Math.abs(b.y - yy) < 11 && lx - w / 2 < b.x2 + 2 && lx + w / 2 > b.x1 - 2);
    if (hits(ly) && botY !== null && !hits(botY)) ly = botY;
    if (placed) placed.push({ x1: lx - w / 2, x2: lx + w / 2, y: ly });
    o.push(`<g data-dl="1"><rect x="${(lx - w / 2).toFixed(1)}" y="${(ly - 9).toFixed(1)}" width="${w.toFixed(1)}" height="11" fill="#fff"/>` + t(lx, ly, label, { size: 9, fill: c, weight: 700 }) + '</g>');
    const below = ly > y;
    if (Math.abs(y - ly) > 14 || lx !== cx) o.push(`<line x1="${lx.toFixed(1)}" y1="${(below ? ly - 10 : ly + 2).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(below ? y + 2 : y - 2).toFixed(1)}" stroke="${c}" stroke-width=".6" stroke-dasharray="2 2"/>`);
    return;
  }
  // keep the number off an up / down number that sits on this line: slide it along the line
  const hitsB = (xx) => placed && placed.some((b) => Math.abs(b.y - (y + 3.5)) < 12 && xx - w / 2 < b.x2 + 3 && xx + w / 2 > b.x1 - 3);
  if (hitsB(cx)) { for (let dd = 6; dd < (xb - xa) / 2; dd += 6) { const ok = [cx - dd, cx + dd].find((xx) => xx - w / 2 > xa + 6 && xx + w / 2 < xb - 6 && !hitsB(xx)); if (ok !== undefined) { cx = ok; break; } } }
  if (placed) placed.push({ x1: cx - w / 2, x2: cx + w / 2, y: y + 3.5 });
  o.push(`<g data-dl="1"><rect x="${(cx - w / 2).toFixed(1)}" y="${(y - 6.5).toFixed(1)}" width="${w.toFixed(1)}" height="13" fill="#fff"/>` + t(cx, y + 3.5, label, { size: 9.5, fill: c, weight: 700 }) + '</g>');
}

// Word wrap that splits words longer than a line instead of cutting them off.
function wrapHard(s, n) {
  const out = []; let cur = '';
  for (let w of String(s).split(/\s+/).filter(Boolean)) {
    while (w.length > n) { if (cur) { out.push(cur); cur = ''; } out.push(w.slice(0, n)); w = w.slice(n); }
    if (!w) continue;
    if ((cur + ' ' + w).trim().length > n && cur) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) out.push(cur);
  return out;
}
function wrap(s, n) {
  const out = []; let cur = '';
  for (const w of String(s).split(/\s+/).filter(Boolean)) {
    if ((cur + ' ' + w).trim().length > n && cur) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) out.push(cur);
  return out.map((x) => (x.length > n ? x.slice(0, n - 1) + '…' : x));
}

// Fill one landscape letter page (about 998 × 758 px printable at 0.3" margins):
// measure the sheet as it prints, then give the spare height to the drawing (and the rest to the bottom boxes).
// A sheet that is too tall is scaled down instead.
// ---- quick check before printing: anything unfinished, with "Print anyway" ----
function printIssues() {
  const out = [];
  if (!String(L.specNo || '').trim()) out.push({ i: null, msg: 'No Spec # on the sheet.' });
  if (L.plates.some((p) => p.kind === 'plate') && !String(L.plateNo || '').trim()) out.push({ i: null, msg: 'No Plate # on the sheet.' });
  L.plates.forEach((p, i) => {
    if (!hasW(p)) return;
    if (!(pin(p.plen) > 0)) out.push({ i, msg: `${itemName(p)} on P${p.panel} has no length (top to bottom).` });
  });
  placementWarnings().forEach((w) => out.push(w));
  return out;
}
function printCheck(go) {
  const list = printIssues();
  if (!list.length) return go();
  document.getElementById('lPrintChk')?.remove();
  const ov = document.createElement('div');
  ov.id = 'lPrintChk'; ov.className = 'lay-chk';
  ov.innerHTML = `<div class="lay-chk-box" role="dialog" aria-modal="true" aria-labelledby="lChkT">
      <h3 id="lChkT">Before you print</h3>
      <p class="hint">${list.length} thing${list.length > 1 ? 's' : ''} to look at. Click one to go to it.</p>
      <ul>${list.slice(0, 12).map((x, k) => `<li>${x.i == null ? esc(x.msg) : `<a href="#" data-chk="${k}">${esc(x.msg)}</a>`}</li>`).join('')}${list.length > 12 ? `<li class="hint">… and ${list.length - 12} more</li>` : ''}</ul>
      <div class="btn-row"><button type="button" class="btn" id="lChkFix">Go back and fix</button><button type="button" class="btn ghost" id="lChkGo">Print anyway</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', esc1); };
  const esc1 = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc1);
  ov.onclick = (e) => { if (e.target === ov) close(); };
  $('#lChkFix').onclick = close;
  $('#lChkGo').onclick = () => { close(); go(); };
  $$('[data-chk]', ov).forEach((a) => a.onclick = (e) => { e.preventDefault(); const x = list[+a.dataset.chk]; close(); select(x.i); document.getElementById('lSheet')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  $('#lChkFix').focus();
}
function printSheet() {
  // letter landscape, 0.25" margins: 10.5" x 8" to print on = 1008 x 768 px; the sheet is laid out 1000 px wide
  const KW = 0.998, AVAIL = Math.floor(756 / KW);
  let ROW = {}; // die-cut pictures printed side by side ({ row: true }) or one above the other
  const measure = (o) => {
    const m = document.createElement('div');
    m.style.cssText = 'position:absolute;left:-10000px;top:0;width:1000px;visibility:hidden;font-size:12.5px;line-height:1.35;color:#000;background:#fff';
    m.innerHTML = sheetHtml(L, -1, { print: true, ...ROW, ...o });
    document.body.appendChild(m);
    const sv = m.querySelector('svg.ls-svg');
    const r = { h: m.firstElementChild.offsetHeight, boxes: (m.querySelector('.ls-boxes') || {}).offsetHeight || 0, pic: sv ? ((+sv.dataset.x1 - +sv.dataset.x0) * sv.getBoundingClientRect().width) / (+(sv.getAttribute('viewBox') || '0 0 1').split(' ')[2] || 1) : 0 }; // the sheet's drawn length on paper
    m.remove();
    return r;
  };
  const best = (() => { if (true || !(dieOn(L) && L.dieHideSheet !== 'yes' && L.dieHideBox !== 'yes')) return null;
    const size = (row) => { ROW = row ? { row: true } : {}; let lo = 60, hi = 1100; if (measure({ H: lo }).h > AVAIL) return 0;
      for (let i = 0; i < 10; i++) { const mid = Math.round((lo + hi) / 2); if (measure({ H: mid }).h <= AVAIL) lo = mid; else hi = mid; }
      return measure({ H: lo }).pic; };
    const a = size(false), b = size(true); return b > a * 1.03 ? { row: true } : {}; })();
  ROW = {}; void best; // printed die-cut: always one above the other (side by side kept for later, not used)
  let o = { H: 270 }, k = KW;
  const m0 = measure(o);
  // the drawing's height setting does not map 1:1 to its printed height (a to-scale die-cut box grows faster, a wide box
  // stops growing once it fills the width), so find the tallest setting that still fits, leaving the boxes ~115 px
  const boxNeed = Math.max(0, 115 - m0.boxes), fits = (H) => measure({ H }).h <= AVAIL - boxNeed;
  const LO = 60; // low enough that the stacked die-cut pictures can shrink to fit, rather than the whole page shrinking (empty space at the side)
  const dcAcross = dieOn(L) && L.dieHideSheet !== 'yes' && L.dieHideBox !== 'yes'; // die-cut, both pictures side by side across the top: they fill the width as on screen
  if (dcAcross) {
    const m1 = measure({ H: 270 }), extra = AVAIL - m1.h;
    if (extra >= 0) o = { H: 270, boxesH: extra > 4 ? m1.boxes + extra : 0 };
    else { o = { H: 270 }; k = Math.min(KW, (AVAIL / m1.h) * KW); }
  } else if (fits(LO)) {
    let lo = LO, hi = 1100;
    for (let i = 0; i < 10; i++) { const mid = Math.round((lo + hi) / 2); if (fits(mid)) lo = mid; else hi = mid; }
    const m1 = measure({ H: lo }), extra = AVAIL - m1.h;
    o = { H: lo, boxesH: extra > 4 ? m1.boxes + extra : 0 }; // what is left goes to the notes / detail boxes
  } else {
    // too tall even with a short drawing: shrink what is left over
    o = { H: LO };
    const m1 = measure(o);
    if (m1.h > AVAIL) k = Math.min(KW, (AVAIL / m1.h) * KW);
  }
  // the browser uses the page title as the PDF file name: "668565 Fabri-Cote"
  const oldTitle = document.title;
  const fname = [(L.specNo || L.fileNo) && String(L.specNo || L.fileNo).trim(), String(L.customer || '').split(/[,\n]/)[0].trim()].filter(Boolean).join(' ').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (fname) {
    document.title = fname;
    const back = () => { document.title = oldTitle; window.removeEventListener('afterprint', back); };
    window.addEventListener('afterprint', back);
    setTimeout(back, 60000); // in case the browser never reports the print as done
  }
  openPrint(`<style>@page{size:letter landscape;margin:0.25in}</style><div class="lsheet-print" style="zoom:${k.toFixed(3)}">${sheetHtml(L, -1, { print: true, ...ROW, ...o })}</div>`);
}

// ---- original scan(s) ----
// The file exactly as uploaded, as base64 (no shrinking), for keeping with the saved layout.
function rawBase64(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(file); });
}
function paintOrig() {
  const box = $('#lOrig');
  if (!box) return;
  const vb = $('#lVerBtn'); if (vb) vb.style.display = L.id ? '' : 'none';
  if (origFiles.length) {
    box.innerHTML = `<div class="hint">Original scan: ${origFiles.map((f) => esc(f.name)).join(', ')}. It is kept with the layout when you press Save.</div>`;
    return;
  }
  const list = (L.originals || []).map((o, i) => (o ? { ...o, i } : null)).filter(Boolean);
  box.innerHTML = list.length && L.id ? `<div class="btn-row"><span class="hint">Original scan:</span>${list.map((o) => `<button type="button" class="btn small" data-orig="${o.i}">View ${esc(o.name)}</button>`).join('')}</div>` : '';
  $$('[data-orig]', box).forEach((b) => b.onclick = () => viewOriginal(+b.dataset.orig));
}
async function viewOriginal(i) {
  const w = window.open('', '_blank'); // open now (a click), fill in when the file arrives, so pop-up blockers allow it
  try {
    const res = await fetch('/api/layouts?id=' + encodeURIComponent(L.id) + '&original=' + i, { headers: { 'x-access-code': getCode() } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not open the original');
    const url = URL.createObjectURL(await res.blob());
    if (w) w.location = url; else location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (e) { if (w) w.close(); alert(e.message); }
}

// ---- versions ----
async function showVersions() {
  const box = $('#lVers');
  if (!L.id) return;
  if (box.innerHTML) { box.innerHTML = ''; return; } // second press hides the list
  box.innerHTML = '<div class="hint"><span class="spinner"></span> Loading versions…</div>';
  try {
    const { versions } = await api('/api/layouts?id=' + encodeURIComponent(L.id) + '&versions=1');
    const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '?');
    box.innerHTML = versions.length
      ? `<div class="lay-vers"><div class="hint">Earlier saves of this layout (newest first, last ${versions.length}). Opening one does not change anything until you press Save.</div>
        ${versions.map((v) => `<div class="lay-item"><div><b>${esc(when(v.updatedAt))}</b><div class="hint">Saved by ${esc(v.updatedBy || '?')}</div></div><button type="button" class="btn small" data-ver="${esc(v.ts)}">Open</button></div>`).join('')}</div>`
      : '<div class="hint">No earlier versions yet. Each time this layout is saved, the one before it is kept here.</div>';
    $$('[data-ver]', box).forEach((b) => b.onclick = async () => {
      try {
        const { layout } = await api('/api/layouts?id=' + encodeURIComponent(L.id) + '&version=' + b.dataset.ver);
        const keepId = L.id, keepOrig = L.originals;
        L = { ...EMPTY(), ...layout, id: keepId, originals: keepOrig, orig: null };
        sel = -1; undo = null; origFiles = [];
        fill();
        box.innerHTML = '';
        $('#lSaveMsg').innerHTML = `<div class="alert info">Showing the version saved ${esc(when(layout.updatedAt))} by ${esc(layout.updatedBy || '?')}. Press Save to make it the current one, or Undo to go back.</div>`;
      } catch (e) { $('#lSaveMsg').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
    });
  } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

// ---- saved layouts ----
async function save() {
  const name = $('#lName').value.trim();
  const msg = $('#lSaveMsg');
  if (!name) { msg.innerHTML = '<div class="alert warn">Type your name to save.</div>'; $('#lName').focus(); return; }
  if (!L.customer && !L.specNo && !L.fileNo && !L.design) { msg.innerHTML = '<div class="alert warn">Add a Spec # or customer first.</div>'; return; }
  saveForm('layout_name', name);
  // the Spec # is the key: a new sheet with the Spec # of a saved one is saved over it (the old one stays under Versions)
  const sameSpec = !L.id && L.specNo && saved.find((x) => String(x.specNo || '').trim().toLowerCase() === String(L.specNo).trim().toLowerCase());
  if (sameSpec) L.id = sameSpec.id;
  if (!L.id) L.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const btn = $('#lSave'); btn.disabled = true;
  try {
    const { orig, originals, ...body } = L;
    const pending = origFiles.slice();
    const r = await api('/api/layouts?id=' + encodeURIComponent(L.id), { method: 'PUT', body: JSON.stringify({ ...body, newOriginals: pending.length > 0, updatedBy: name }) });
    L.originals = r.layout.originals || []; L.createdBy = r.layout.createdBy || L.createdBy || ''; L.createdAt = r.layout.createdAt || L.createdAt || ''; update();
    // store the original scan(s) with it, one file per request
    let kept = 0, skipped = [];
    for (let i = 0; i < pending.length; i++) {
      const f = pending[i];
      if (f.size > 4_200_000) { skipped.push(f.name); continue; }
      msg.innerHTML = `<div class="alert info"><span class="spinner"></span> Saving the original scan (${i + 1} of ${pending.length})…</div>`;
      const data = await rawBase64(f);
      const u = await api('/api/layouts?id=' + encodeURIComponent(L.id) + '&original=' + i, { method: 'PUT', body: JSON.stringify({ name: f.name, mediaType: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg'), data }) });
      L.originals = u.originals || L.originals;
      kept++;
    }
    origFiles = [];
    saveForm('layout', L);
    paintOrig();
    msg.innerHTML = `<div class="alert ok">Saved${L.specNo ? ` as Spec # ${esc(L.specNo)}` : ''}${sameSpec ? ' (replaced the saved sheet with that Spec #; the old one is under Versions)' : ''}. Anyone can open it from Saved layouts.${kept ? ` The original scan is kept with it.` : ''}${skipped.length ? ` <br>Too big to keep the original: ${skipped.map(esc).join(', ')} (over 4 MB).` : ''}</div>`;
    $('#lVers').innerHTML = '';
    loadList();
  } catch (e) { msg.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  finally { btn.disabled = false; }
}

// ---- a link from the ToolingTracker: #layouts?find=3437&type=P&specs=88806,88857 ----
// type = the tool's scan letter: P rack plate, T tube plate (the sheet's Plate #); D flat die, A flat die A, R rotary die (its Die #)
const TOOL_TYPES = { P: 'Rack Plate', T: 'Tube Plate', D: 'Flat Die', A: 'Flat Die A', R: 'Rotary Die' };
let toolFind = null;
function readToolLink() {
  const q = new URLSearchParams((location.hash.split('?')[1] || ''));
  const find = String(q.get('find') || '').trim().toUpperCase(), type = String(q.get('type') || '').trim().toUpperCase();
  toolFind = find ? { find, type: TOOL_TYPES[type] ? type : '', specs: String(q.get('specs') || '').split(/[,\s]+/).map((x) => x.replace(/\D/g, '').replace(/^0+/, '')).filter(Boolean) } : null;
}
// the numbers in a Plate # / Die # box ("5385", "5385 / A214", "P-3437") → ["5385", "A214", "3437"]
const toolTokens = (v) => String(v || '').toUpperCase().split(/[\s,/&;+]+/).map((x) => x.replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]?)0+(?=\d)/, '$1')).filter(Boolean);
function toolMatch(x) {
  const t = toolFind; if (!t) return false;
  const m = t.find.match(/^([A-Z]?)0*(\d+)$/); if (!m) return false;
  const letter = t.type || m[1], num = m[2], want = new Set([num, letter + num]); // "190" and "D190" both count
  const isDie = ['D', 'A', 'R'].includes(letter), isPlate = ['P', 'T'].includes(letter);
  const boxes = isDie ? [x.dieNo] : isPlate ? [x.plateNo] : [x.plateNo, x.dieNo];
  const hit = boxes.some((b) => toolTokens(b).some((k) => want.has(k)));
  const spec = t.specs.length && t.specs.includes(String(x.specNo || '').replace(/\D/g, '').replace(/^0+/, ''));
  return hit || spec;
}

async function loadList() {
  try {
    const r = await api('/api/layouts'); saved = r.layouts || []; paintList();
    // from the ToolingTracker with exactly one layout for that tool: open it straight away
    if (toolFind && !toolFind.opened) { toolFind.opened = true; const hits = saved.filter(toolMatch); if (hits.length === 1) $(`#lList [data-open="${CSS.escape(hits[0].id)}"]`)?.click(); else $('#lList')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }
  catch { const b = $('#lList'); if (b) b.innerHTML = '<p class="hint">Could not load saved layouts right now.</p>'; }
}

function clearTool() { toolFind = null; if (location.hash.includes('?')) history.replaceState(null, '', '#layouts'); paintList(); }
function paintList() {
  const box = $('#lList');
  if (!box) return;
  // Spec #, Plate # (also an old sheet's design no.), customer; "spec 88857", "#5763" or "plate 5763" work too
  const q = $('#lFind').value.trim().toLowerCase().replace(/^(spec|plate|print plate|die)\s*(#|no\.?)?\s*|^#\s*/, '');
  const tool = toolFind;
  const rows = tool ? saved.filter(toolMatch) : saved.filter((x) => !q || [x.specNo, x.plateNo, x.dieNo, x.design, x.customer, x.fileNo, x.style].join(' ').toLowerCase().includes(q));
  const toolBar = tool ? `<div class="alert info lay-toolbar">Layouts for ${esc(TOOL_TYPES[tool.type] || 'tool')} <b>${esc(['D', 'P'].includes(tool.type) ? tool.find.replace(/^[A-Z]/, '') : tool.find)}</b> (from the ToolingTracker)${tool.specs.length ? ` or Spec # ${esc(tool.specs.join(', '))}` : ''} <button type="button" class="linklike" id="lToolClear">Show all layouts</button></div>` : '';
  if (tool && !rows.length) { box.innerHTML = toolBar + '<p class="hint" style="margin:0">No saved layout uses this tool yet. Search below by Spec #, or make a new layout.</p>'; $('#lToolClear').onclick = clearTool; return; }
  if (!saved.length) { box.innerHTML = '<p class="hint" style="margin:0">No saved layouts yet.</p>'; return; }
  if (!rows.length) { box.innerHTML = '<p class="hint" style="margin:0">No match.</p>'; return; }
  // only the 3 most recent show; a search looks through all of them
  const SHOW = 3, cut = !q && !tool && !listAll && rows.length > SHOW;
  box.innerHTML = toolBar + rows.slice(0, cut ? SHOW : 100).map((x) => `
    <div class="lay-item">
      <div><b>${x.specNo ? 'Spec # ' + esc(x.specNo) + ' · ' : ''}${esc(x.customer || 'No customer')}</b><div class="hint">${[x.plateNo && 'Plate # ' + x.plateNo, x.dieNo && 'Die # ' + x.dieNo, !x.specNo && x.fileNo && 'File # ' + x.fileNo, x.design, x.style].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="hint">${x.createdBy && x.createdBy !== x.updatedBy ? `Created by ${esc(x.createdBy)} · last saved by ` : x.createdBy ? 'Created by ' : ''}${esc(x.updatedBy || '')}${x.updatedAt ? ' · ' + new Date(x.updatedAt).toLocaleDateString() : ''}</div></div>
      <div class="btn-row"><button type="button" class="btn small" data-open="${esc(x.id)}">Open</button><button type="button" class="btn small ghost danger" data-rm="${esc(x.id)}" aria-label="Delete">✕</button></div>
    </div>`).join('') + (cut ? `<button type="button" class="btn small ghost" id="lListAll" style="margin-top:6px">Show all ${rows.length} saved layouts</button>`
      : !q && listAll && rows.length > SHOW ? `<button type="button" class="btn small ghost" id="lListAll" style="margin-top:6px">Show only the last ${SHOW}</button>` : '');
  if ($('#lListAll')) $('#lListAll').onclick = () => { listAll = !listAll; paintList(); };
  if ($('#lToolClear')) $('#lToolClear').onclick = clearTool;
  $$('[data-open]', box).forEach((b) => b.onclick = async () => {
    try {
      const { layout } = await api('/api/layouts?id=' + encodeURIComponent(b.dataset.open));
      L = { ...EMPTY(), ...layout, orig: null };
      origFiles = []; $('#lVers').innerHTML = '';
      fill();
      $('#lSaveMsg').innerHTML = `<div class="alert info">Opened ${esc(layout.customer || 'layout')}. Save again to update it.</div>`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { $('#lSaveMsg').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  });
  $$('[data-rm]', box).forEach((b) => b.onclick = async () => {
    if (!confirm('Delete this saved layout?')) return;
    try { await api('/api/layouts?id=' + encodeURIComponent(b.dataset.rm), { method: 'DELETE' }); if (L.id === b.dataset.rm) L.id = ''; loadList(); }
    catch (e) { alert(e.message); }
  });
}
