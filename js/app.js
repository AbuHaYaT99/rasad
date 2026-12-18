/* راصد — نسخة الويب التي تُثبَّت على شاشة الآيفون.
   تعمل بدون إنترنت، وكل البيانات والصور تبقى داخل الهاتف. */
import {T, DB, visitPattern, $, $$, h, esc, toast, modal, confirmBox, alarmBeep, shrinkImage} from './core.js';
import {COLORS, MATERIALS, CAR_TYPES, GOVS} from './lists.js';
import {readRasd, writeRasd, isRasdZip, isEncrypted, RasdError, APP_KEY,
  deviceSigner, trustOf, rememberSender, newFileCode, formatCode} from './rasd.js';
import {Vault, unlock as vaultUnlock, hasPin as vaultHasPin, isBound,
  unlockRecovery, hasRecovery, hasLegacyMaster, sequenceOf, normalizeDigits, westernDigits,
  setSequence, ensureRecovery,
  lockRemaining, registerFailure, registerSuccess, lockClock, WIPE_AT} from './vault.js';
import * as Reg from './registry.js';
import * as Bio from './bio.js';

/** أدوات المخزن التي تحتاجها الخزنة. */
const META = [DB.meta, DB.setMeta, k => DB.del('meta', k)];

/**
 * بعد فتح القفل: يُشفّر ما بقي من سجلات وصور نسخة سابقة.
 * الفتح بطيء عمداً (اشتقاق المفتاح)، فيظهر للمنتسب ما يجري.
 */
async function afterUnlock(say = () => {}){
  try {
    const n = await DB.plainCount();
    if (!n) return;
    say(`تشفير البيانات… 0 من ${n}`);
    await DB.encryptOld(done => { if (done % 5 === 0 || done === n) say(`تشفير البيانات… ${done} من ${n}`); });
  } catch (e){ /* تظهر الحالة في الإعدادات */ }
}

const app = $('#app');
let stack = [];

/* ===================== التنقّل ===================== */
/**
 * اتجاه الانتقال: الداخل إلى الأمام يظهر وهو يكبر قليلاً، والراجع
 * يعود من الخلف. حركة قصيرة (نحو ربع ثانية) فلا تؤخّر العمل، وتُلغى
 * كلياً لمن اختار تقليل الحركة في إعدادات هاتفه.
 */
let navDir = 'in';
function go(fn, ...args){ navDir = 'in'; stack.push([fn, args]); render(); }
function back(){ if (stack.length > 1){ navDir = 'out'; stack.pop(); render(); } }
function reset(fn, ...args){ navDir = 'in'; stack = [[fn, args]]; render(); }
/** يستبدل الشاشة الحالية، فالرجوع يعود لما قبلها لا إليها. */
function replaceScreen(fn, ...args){ navDir = 'in'; stack[stack.length - 1] = [fn, args]; render(); }
async function render(){
  const [fn, args] = stack[stack.length - 1];
  const dir = navDir;
  app.innerHTML = '';
  await fn(...args);
  app.scrollTop = 0;
  const top = app.firstElementChild;
  if (top){
    // الشريط السفلي ثابت لا يتحرك مع الشاشة: تتحرك الشاشة فوقه فقط
    const bar = top.querySelector(':scope > .navbar');
    for (const part of bar ? [...top.children].filter(c => c !== bar) : [top]){
      part.classList.add(dir === 'out' ? 'navOut' : 'navIn');
      const done = e => {
        if (e.target !== part) return;
        part.classList.remove('navIn', 'navOut');
        part.removeEventListener('animationend', done);
      };
      part.addEventListener('animationend', done);
    }
  }
  navDir = 'in';
}

/* ===================== الحركة ===================== */
/*
 * حركة قصيرة وهادئة تعطي الشاشة حياة دون أن تؤخّر العمل، وتتوقف كلها
 * لمن اختار «تقليل الحركة» في إعدادات هاتفه.
 */
const motionOK = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

/** دخول متتابع: كل عنصر يصعد قليلاً ويظهر بعد الذي قبله. */
function stagger(els, step = 55, start = 40){
  if (!motionOK()) return;
  [...els].forEach((el, i) => {
    el.style.setProperty('--d', `${start + i * step}ms`);
    el.classList.add('rise');
    el.addEventListener('animationend', () => el.classList.remove('rise'), {once: true});
  });
}

/** العدّ التصاعدي للأرقام في البطاقات. */
function countUp(el, to, from = 0){
  if (!el) return;
  if (!motionOK() || to <= 0 || to === from){ el.textContent = to; return; }
  const dur = 450 + Math.min(Math.abs(to - from), 60) * 8, t0 = performance.now();
  const frame = t => {
    const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 2.6);
    el.textContent = Math.round(from + (to - from) * e);
    if (p < 1 && el.isConnected) requestAnimationFrame(frame);
  };
  el.textContent = from;
  requestAnimationFrame(frame);
}

/** اهتزاز «لا» عند الخطأ. */
function shake(el){
  if (!el || !motionOK()) return;
  el.animate?.([{transform:'translateX(0)'},{transform:'translateX(12px)'},{transform:'translateX(-12px)'},
    {transform:'translateX(7px)'},{transform:'translateX(-7px)'},{transform:'translateX(0)'}], {duration: 360});
}

/** نبضة نجاح صغيرة. */
function pop(el){
  if (!el || !motionOK()) return;
  el.animate?.([{transform:'scale(1)'},{transform:'scale(1.12)'},{transform:'scale(1)'}], {duration: 280});
}

function screen(title, bodyHtml, color, nav){
  const wrap = h(`<div style="flex:1;display:flex;flex-direction:column;min-height:100%">
    <div class="topbar" ${color ? `style="background:${color}"` : ''}>
      <button id="_back" aria-label="رجوع">&#8594;</button>
      <h1>${esc(title)}</h1>
      <span class="topspacer"></span>
    </div>
    <div class="scroll" id="_body"></div>
    ${nav ? navBar(nav) : ''}
  </div>`);
  wrap.querySelector('#_body').innerHTML = bodyHtml;
  app.appendChild(wrap);
  wrap.querySelector('#_back').onclick = back;
  if (nav) wireNav(wrap, nav);
  return wrap.querySelector('#_body');
}

/* ===================== عناصر مشتركة ===================== */
function field(label, id, opts = {}){
  const {type = 'text', value = '', hint = '', ph = '', mode = '', area = false} = opts;
  const input = area
    ? `<textarea class="inp" id="${id}" placeholder="${esc(ph)}">${esc(value)}</textarea>`
    : `<input class="inp" id="${id}" type="${type}" ${mode ? `inputmode="${mode}"` : ''}
        value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="off" />`;
  return `<label class="field"><span>${esc(label)}</span>${input}
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</label>`;
}
function picker(label, id, items, value = ''){
  const opts = ['<option value=""></option>']
    .concat(items.map(i => `<option ${i === value ? 'selected' : ''}>${esc(i)}</option>`))
    .concat('<option value="__new">+ إضافة جديد…</option>').join('');
  return `<label class="field"><span>${esc(label)}</span>
    <select class="inp" id="${id}">${opts}</select></label>`;
}
/** يتيح إضافة عنصر جديد إلى القائمة ويحفظه في الجهاز. */
async function wirePicker(id, key, baseItems){
  const sel = $('#' + id);
  if (!sel) return;
  const custom = await DB.meta('list_' + key, []);
  custom.forEach(c => {
    if (![...sel.options].some(o => o.value === c))
      sel.add(new Option(c, c), 1);
  });
  sel.onchange = async () => {
    if (sel.value !== '__new') return;
    sel.value = '';
    const m = modal(`<h2>إضافة عنصر جديد</h2>
      <input class="inp" id="nv" placeholder="اكتب العنصر" />
      <div class="row" style="margin-top:14px">
        <button class="btn grey" id="c">إلغاء</button><button class="btn" id="k">إضافة</button></div>`);
    m.card.querySelector('#c').onclick = () => m.close();
    m.card.querySelector('#k').onclick = async () => {
      const v = m.card.querySelector('#nv').value.trim();
      m.close();
      if (!v) return;
      const list = await DB.meta('list_' + key, []);
      if (!list.includes(v)){ list.unshift(v); await DB.setMeta('list_' + key, list); }
      sel.add(new Option(v, v), 1); sel.value = v;
    };
    m.card.querySelector('#nv').focus();
  };
}
const val = id => ($('#' + id)?.value ?? '').trim();

function chipRow(id, items, checked){
  return `<div class="chips" id="${id}">` + items.map(([k, lbl]) =>
    `<button class="chip" data-k="${k}" aria-pressed="${k === checked}">${esc(lbl)}</button>`).join('') + '</div>';
}
function onChips(id, cb){
  const box = $('#' + id); if (!box) return;
  box.onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    [...box.children].forEach(c => c.setAttribute('aria-pressed', c === b));
    cb(b.dataset.k);
  };
}
const chipVal = id => $('#' + id)?.querySelector('[aria-pressed="true"]')?.dataset.k;

/* ===================== أيقونات ===================== */
const ICO = {
  name:`<svg class="ico" viewBox="0 0 48 48"><path d="M2 2h12v4H6v8H2zM46 2H34v4h8v8h4zM2 46h12v-4H6v-8H2zM46 46H34v-4h8v-8h4z"/><circle cx="19" cy="17" r="6"/><path d="M9 34c0-5.5 4.5-9 10-9s10 3.5 10 9z"/><rect x="31" y="22" width="13" height="10" rx="2"/><rect x="31" y="12" width="13" height="3"/></svg>`,
  truck:`<svg class="ico big" viewBox="0 0 48 48"><path d="M2 2h12v4H6v8H2zM46 2H34v4h8v8h4zM2 46h12v-4H6v-8H2zM46 46H34v-4h8v-8h4z"/><rect x="8" y="17" width="20" height="10" rx="5"/><path d="M29 19h6l5 5v3h-11z"/><rect x="8" y="27" width="32" height="3"/><circle cx="14" cy="33" r="3"/><circle cx="23" cy="33" r="3"/><circle cx="35" cy="33" r="3"/></svg>`,
  quota:`<svg class="ico" viewBox="0 0 48 48"><path fill-rule="evenodd" d="M3 6h26v38H3zm3.4 3.4h19.2v31.2H6.4z"/><path d="M9.4 14h13.2v3H9.4zM9.4 21h13.2v3H9.4zM9.4 28H18v3H9.4z"/><path d="M38 16s8 10.5 8 16.2a8 8 0 0 1-16 0C30 26.5 38 16 38 16z"/></svg>`,
  hist:`<svg class="ico" viewBox="0 0 48 48"><path fill-rule="evenodd" d="M14 4h30v34H14zm3 3v28h24V7z"/><path d="M20 12h8v5h-8zM31 12h7v2h-7zM31 15h7v2h-7zM20 21h8v5h-8zM31 21h7v2h-7zM31 24h7v2h-7zM20 29h8v4h-8zM31 29h7v2h-7z"/><path d="M10 10v34h28v-3H13V10z"/></svg>`,
  sett:`<svg class="ico" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.48.48 0 0 0-.59-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.47.47 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.02-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>`,
  star:`<svg class="ico" viewBox="0 0 48 48"><path d="M24 3l6.5 13.5L45 18.5 34.5 29 37 44l-13-7-13 7 2.5-15L3 18.5l14.5-2z"/></svg>`,
  share:`<svg class="ico" viewBox="0 0 48 48"><circle cx="37" cy="10" r="6"/><circle cx="11" cy="24" r="6"/><circle cx="37" cy="38" r="6"/><path d="M15 21l19-9 2 4-19 9zM15 27l19 9-2 4-19-9z"/></svg>`,
  home:`<svg class="ico" viewBox="0 0 48 48"><path d="M24 5 3 24h6v19h12V31h6v12h12V24h6z"/></svg>`,
  key:`<svg class="ico" viewBox="0 0 24 24"><path d="M12.65 10A5.99 5.99 0 0 0 7 6a6 6 0 1 0 5.65 8H17v4h4v-4h2v-4H12.65zM7 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>`,
  ok:`<svg class="ico" viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>`,
  warn:`<svg class="ico" viewBox="0 0 24 24"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>`,
  finger:`<svg class="ico" viewBox="0 0 24 24"><path d="M17.81 4.47a.5.5 0 0 1-.23-.06C15.66 3.42 14 3 12.01 3c-1.98 0-3.86.47-5.57 1.41a.5.5 0 1 1-.48-.88C7.82 2.52 9.86 2 12.01 2c2.13 0 3.99.47 6.03 1.52a.5.5 0 0 1-.23.95zM3.5 9.72a.5.5 0 0 1-.41-.79c.99-1.4 2.25-2.5 3.75-3.27C10 4.04 14 4.03 17.15 5.65c1.5.77 2.76 1.86 3.75 3.25a.5.5 0 1 1-.82.58c-.9-1.26-2.04-2.25-3.39-2.94-2.87-1.47-6.54-1.47-9.4.01C6.04 7.23 4.9 8.23 4 9.5a.5.5 0 0 1-.5.22zm6.25 12.07a.5.5 0 0 1-.35-.15c-.87-.87-1.34-1.43-2.01-2.64-.69-1.23-1.05-2.73-1.05-4.34 0-2.97 2.54-5.39 5.66-5.39s5.66 2.42 5.66 5.39a.5.5 0 0 1-1 0c0-2.42-2.09-4.39-4.66-4.39s-4.66 1.97-4.66 4.39c0 1.44.32 2.77.93 3.85.64 1.15 1.08 1.64 1.85 2.42a.5.5 0 0 1-.37.86zm7.17-1.85c-1.19 0-2.24-.3-3.1-.89a5.27 5.27 0 0 1-2.38-4.39.5.5 0 0 1 1 0c0 1.41.72 2.74 1.94 3.56.71.48 1.54.71 2.54.71.24 0 .64-.03 1.04-.1a.5.5 0 1 1 .17.98c-.57.1-1.07.11-1.22.11zM14.91 22a.52.52 0 0 1-.13-.02c-1.59-.44-2.63-1.03-3.72-2.1a7.3 7.3 0 0 1-2.17-5.22c0-1.62 1.38-2.94 3.08-2.94s3.08 1.32 3.08 2.94c0 1.07.93 1.94 2.08 1.94s2.08-.87 2.08-1.94c0-3.77-3.25-6.83-7.25-6.83-2.84 0-5.44 1.58-6.61 4.03-.39.81-.59 1.76-.59 2.8 0 .78.07 2.01.67 3.61a.5.5 0 1 1-.93.35 10.98 10.98 0 0 1-.73-3.96c0-1.2.23-2.29.68-3.24 1.33-2.79 4.28-4.6 7.51-4.6 4.55 0 8.25 3.51 8.25 7.83 0 1.62-1.38 2.94-3.08 2.94s-3.08-1.32-3.08-2.94c0-1.07-.93-1.94-2.08-1.94s-2.08.87-2.08 1.94c0 1.71.66 3.31 1.87 4.51.95.94 1.86 1.46 3.27 1.85a.5.5 0 0 1-.12.99z"/></svg>`,
  cam:`<svg class="ico" viewBox="0 0 48 48"><path fill-rule="evenodd" d="M18 6h12l3 5h8a3 3 0 0 1 3 3v24a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V14a3 3 0 0 1 3-3h8zm6 10a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12z"/></svg>`,
  user:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>`,
  lock:`<svg class="ico" viewBox="0 0 24 24"><path d="M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-6 9a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm3.1-9H8.9V6a3.1 3.1 0 0 1 6.2 0z"/></svg>`,
  tag:`<svg class="ico" viewBox="0 0 24 24"><path d="M20 10V8h-4V4h-2v4h-4V4H8v4H4v2h4v4H4v2h4v4h2v-4h4v4h2v-4h4v-2h-4v-4zm-6 4h-4v-4h4z"/></svg>`,
  shield:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5z"/></svg>`,
  verified:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5zm-2 16-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9z"/></svg>`,
  bell:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4a1.5 1.5 0 0 0-3 0v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1z"/></svg>`,
  font:`<svg class="ico" viewBox="0 0 24 24"><path d="M9 4v3h5v12h3V7h5V4zm-6 8h3v7h3v-7h3V9H3z"/></svg>`,
  image:`<svg class="ico" viewBox="0 0 24 24"><path d="M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5z"/></svg>`,
  info:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2zm0-8h-2V7h2z"/></svg>`,
  eye:`<svg class="ico" viewBox="0 0 24 24"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>`,
  chev:`<svg class="ico" viewBox="0 0 24 24"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>`,
  up:`<svg class="ico" viewBox="0 0 24 24"><path d="M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z"/></svg>`,
  down:`<svg class="ico" viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`,
  doc:`<svg class="ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm2 16H8v-2h8zm0-4H8v-2h8zm-3-5V3.5L18.5 9z"/></svg>`,
  folder:`<svg class="ico" viewBox="0 0 24 24"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z"/></svg>`,
  list:`<svg class="ico" viewBox="0 0 24 24"><path d="M3 13h2v-2H3zm0 4h2v-2H3zm0-8h2V7H3zm4 4h14v-2H7zm0 4h14v-2H7zM7 7v2h14V7z"/></svg>`,
  pen:`<svg class="ico" viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75z"/></svg>`,
  trash:`<svg class="ico" viewBox="0 0 24 24"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>`,
  pledge:`<svg class="ico" viewBox="0 0 48 48"><path fill-rule="evenodd" d="M9 3h21l9 9v33H9zm3 3v36h24V14h-7V6z"/><path d="M15 20h18v3H15zM15 27h18v3H15zM15 34h11v3H15z"/></svg>`,
};

/* ===================== الشريط السفلي ===================== */
/**
 * ثلاث وجهات دائمة تحت الإبهام: الرئيسية، فحص شامل، السجل. خلفية
 * الشريط هي خلفية اسم السيطرة نفسها، والوجهة المختارة تنبثق فوقه في
 * دائرة ذهبية تنبض حولها حلقة رادار، وتحتها اسمها بالذهبي وشرطة صغيرة،
 * فيُعرف المكان الحالي من نظرة. عند الانتقال تهبط الدائرة السابقة
 * وتصعد الجديدة.
 */
const NAV = [
  {k:'check', t:'بحث شامل', i:'name', fn:() => nameCheckScreen},
  {k:'home',  t:'الرئيسية',  i:'home', fn:() => mainScreen},
  {k:'hist',  t:'السجل',    i:'hist', fn:() => historyScreen},
];

let lastNav = '';
function navBar(active){
  const moved = lastNav !== active;            // أول ظهور أو وجهة جديدة: تنبثق الدائرة
  return `<nav class="navbar">${NAV.map(n => {
    const cls = n.k === active ? ` on${moved ? ' lift' : ''}` : (moved && n.k === lastNav ? ' was' : '');
    return `<button class="navi${cls}" data-nav="${n.k}" ${n.k === active ? 'aria-current="page"' : ''}>
       <span class="nbox"><span class="nring" aria-hidden="true"></span>${ICO[n.i]}</span>
       <span class="t">${n.t}</span><span class="ndot" aria-hidden="true"></span></button>`;
  }).join('')}</nav>`;
}

/** الرئيسية تبقى تحت الجميع، فزر الرجوع يعود إليها لا إلى سلسلة شاشات. */
function wireNav(root, active){
  const from = lastNav;
  lastNav = active;
  // الدائرة الذهبية تنزلق من الوجهة السابقة إلى الجديدة ثم تصعد
  if (from && from !== active && motionOK()) requestAnimationFrame(() => {
    const a = root.querySelector(`[data-nav="${from}"]`), b = root.querySelector(`[data-nav="${active}"]`);
    const box = b?.querySelector('.nbox');
    if (!a || !box?.animate) return;
    const dx = a.getBoundingClientRect().left - b.getBoundingClientRect().left;
    b.classList.add('slide');
    box.animate([{transform:`translate(${dx}px,-22px) scale(.86)`}, {transform:'translate(0,-22px) scale(1)'}],
      {duration: 520, easing: 'cubic-bezier(.2,1.25,.3,1)'});
  });
  root.querySelectorAll('[data-nav]').forEach(btn => {
    btn.onclick = () => {
      const n = NAV.find(x => x.k === btn.dataset.nav);
      if (!n) return;
      if (n.k === active){
        // أنت هنا أصلاً: نبضة صغيرة تؤكد ذلك
        const box = btn.querySelector('.nbox');
        if (motionOK()) box.animate?.([{transform:'translateY(-22px) scale(1)'},
          {transform:'translateY(-22px) scale(1.13)'}, {transform:'translateY(-22px) scale(1)'}], {duration: 300});
        return;
      }
      stack = n.k === 'home' ? [[mainScreen, []]] : [[mainScreen, []], [n.fn(), []]];
      render();
    };
  });
}

/* ===================== شاشة الدخول والإعداد ===================== */

/**
 * المسح الكامل: يُحذف مخزن المتصفح كله، بالسجلات والصور والأقفال.
 * يُستدعى فقط إن فعّله صاحب الهاتف وبلغت المحاولات الخاطئة حدّها.
 */
async function wipeAll(){
  Vault.close();
  try { localStorage.setItem('rasdWiped', '1'); } catch {}
  await DB.destroy();
  location.reload();
}

/** إن كان المسح التلقائي مفعّلاً وبلغ العدد حدّه: يُمسح كل شيء. */
async function maybeWipe(fails, say){
  if (!(await DB.meta('wipeOnFails', false)) || fails < WIPE_AT) return false;
  say('جارٍ مسح البيانات…');
  await wipeAll();
  return true;
}

/** حقل على الخلفية الداكنة: أيقونة، نص، وزر إظهار للرمز. */
function lockField(id, icon, ph, o = {}){
  return `<label class="lf"><span class="lfi">${icon}</span>
    <input id="${id}" type="${o.type || 'text'}" placeholder="${esc(ph)}" value="${esc(o.value ?? '')}"
      autocomplete="${o.ac || 'off'}" autocapitalize="off" autocorrect="off" spellcheck="false"
      ${o.ltr ? 'dir="ltr"' : ''} ${o.mode ? `inputmode="${o.mode}"` : ''} ${o.max ? `maxlength="${o.max}"` : ''} />
    ${o.eye ? `<button type="button" class="eye" data-eye="${id}" aria-label="إظهار الرمز">${ICO.eye}</button>` : ''}</label>`;
}
function wireEyes(root){
  root.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => {
    const i = root.querySelector('#' + b.dataset.eye);
    i.type = i.type === 'password' ? 'text' : 'password';
    b.classList.toggle('on', i.type === 'text');
  });
}

/**
 * بعد الدخول: هاتف أُعدّ قبل سجل السيطرات يُفعَّل برمز المطوّر، وهاتف
 * تغيّر رمز سيطرته يُطلب منه الرمز الجديد، وإلا فالرئيسية.
 */
async function enterApp(){
  const st = await Reg.state(DB.meta);
  if (st === 'current') reset(mainScreen);
  else if (st === 'nofile'){
    reset(mainScreen);
    setTimeout(() => toast('استورد ملف تهيئة سيطرتك من الإعدادات (اضغط على بطاقة السيطرة)'), 700);
  }
  else reset(setupScreen, st);
}

/**
 * نافذة ملف التهيئة: يُختار الملف (يرسله المطوّر أو هاتف أندرويد من
 * السيطرة) أو يُلصق نصه. يُرجع الملف بعد التحقق من توقيع المطوّر، أو null.
 */
function setupFileModal(){
  return new Promise(res => {
    const m = modal(`<div class="bioAsk setupAsk">
      <div class="bioIco popIn">${ICO.doc}</div>
      <h2>ملف تهيئة السيطرة</h2>
      <p>يرسله إليك المطوّر، أو يرسله أي هاتف أندرويد من سيطرتك (الإعدادات ← الأمان ← ملف تهيئة الآيفون). لا يحوي الملف أي رمز.</p>
      <input type="file" id="sfIn" hidden />
      <button class="btn gold" id="sfPick">${ICO.folder} اختيار الملف</button>
      <div class="orLine"><span>أو الصق نص الملف</span></div>
      <textarea id="sfTxt" dir="ltr" rows="3" placeholder="RASDCP1.…" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
      <div class="err" id="sfErr" style="white-space:pre-line"></div>
      <div class="row" style="margin-top:10px">
        <button class="btn grey" id="sfNo">إلغاء</button>
        <button class="btn" id="sfOk">اعتماد النص</button></div>
    </div>`, {sheet: true, cancel: () => done(null)});
    const c = m.card, err = c.querySelector('#sfErr'), inp = c.querySelector('#sfIn');
    function done(v){ m.close(); res(v); }
    const take = async text => {
      err.textContent = 'جارٍ التحقق…';
      try { done(await Reg.parseSetup(text)); }
      catch (e){ err.textContent = e instanceof Reg.SetupError ? e.message : 'تعذّر قراءة الملف'; shake(err); }
    };
    c.querySelector('#sfPick').onclick = () => inp.click();
    inp.onchange = async () => {
      const f = inp.files?.[0]; inp.value = '';
      if (!f) return;
      if (f.size > 64 * 1024){ err.textContent = 'هذا ليس ملف تهيئة راصد'; return; }
      take(await f.text());
    };
    c.querySelector('#sfOk').onclick = () => {
      const t = c.querySelector('#sfTxt').value;
      if (!t.trim()){ err.textContent = 'الصق نص الملف أولاً، أو اختر الملف'; return; }
      take(t);
    };
    c.querySelector('#sfNo').onclick = () => done(null);
  });
}

/**
 * هاتف مُعدّ يستورد ملف تهيئة سيطرته (أول مرة بعد التحديث، أو ملف أحدث
 * بعد تغيير الرمز). الخزنة مفتوحة: يُعاد تغليف رمز الاسترجاع بنصفه الجديد.
 */
async function importSetupForBound(){
  const st = await setupFileModal();
  if (!st) return;
  const tag = await DB.meta('cpTag', '');
  if (!st.entries.some(e => e.t === tag)){
    await confirmBox('ملف سيطرة أخرى', 'هذا الملف ليس لسيطرة هذا الهاتف. اطلب ملف سيطرتك من المطوّر.', 'حسناً');
    return;
  }
  const prev = Reg.loaded();
  if (prev && st.r < prev.r){
    await confirmBox('ملف أقدم', 'هذا الملف أقدم من الملف المحفوظ في الهاتف، فلم يُعتمد.', 'حسناً');
    return;
  }
  Reg.use(st);
  await Reg.saveSetup(DB.setMeta);
  if ((await sequenceOf(DB.meta)) !== st.s) await setSequence(...META, st.s);
  else await ensureRecovery(...META);
  if ((await Reg.state(DB.meta)) === 'renew') return reset(setupScreen, 'renew');
  toast('حُفظ ملف التهيئة ✅ بياناتك كما هي');
  reset(mainScreen); go(settingsScreen);
}

async function lockScreen(){
  if (!(await vaultHasPin(DB.meta))) return setupScreen('fresh');
  const checkpoint = await DB.meta('checkpoint', '');
  const w = h(`<div class="lock">
    <div class="radar"><span class="ring"></span><span class="ring r2"></span>
      <img src="icons/icon-192.png" alt="راصد" /></div>
    <h1>راصد</h1><p>تسجيل دخول السيطرة</p>
    <form class="glass" id="f">
      ${lockField('user', ICO.user, 'اسم المستخدم (اسم السيطرة)', {value: checkpoint, ac: 'username'})}
      ${lockField('pin', ICO.lock, 'رمز الدخول', {type: 'password', ac: 'current-password', ltr: true, eye: true, max: 32})}
      <div class="err" id="e" style="white-space:pre-line"></div>
      <button class="btn gold" id="ok" type="submit">دخول</button>
    </form>
    <button class="btn bio" id="bio" hidden>الدخول بالبصمة</button>
    <button class="btn link" id="forgot">نسيت الرمز؟</button>
  </div>`);
  app.appendChild(w);
  wireEyes(w);
  w.querySelector('form')?.addEventListener('submit', e => e.preventDefault());
  stagger(w.querySelectorAll('.radar, h1, p, .glass, #forgot'), 70);
  const err = w.querySelector('#e'), box = w.querySelector('#pin'), btn = w.querySelector('#ok');
  const user = w.querySelector('#user'), form = w.querySelector('#f');
  const say = t => { err.textContent = t; };
  let busy = false, ticker = 0;

  /* عدّاد الإيقاف: يُحدَّث كل ثانية ما دام الإدخال موقوفاً */
  const tick = async () => {
    clearTimeout(ticker);
    if (!w.isConnected) return;
    const left = await lockRemaining(DB.meta, DB.setMeta);
    if (left <= 0){ if (err.dataset.held){ say(''); delete err.dataset.held; } return; }
    const wipe = (await DB.meta('wipeOnFails', false))
      ? `\n⚠️ المحاولات الباقية قبل مسح كل البيانات: ${WIPE_AT - Number(await DB.meta('fails', 0))}` : '';
    err.dataset.held = '1';
    say(`تم إيقاف الإدخال مؤقتاً بسبب المحاولات الخاطئة.\nالمتبقي ${lockClock(left)}${wipe}`);
    ticker = setTimeout(tick, 1000);
  };

  /** بعد محاولة فتح، برمز الدخول أو برمز الاسترجاع. */
  const afterOpen = async r => {
    if (r === 'hwlost'){
      say('تعذّر الوصول إلى مفتاح الحماية في هذا الهاتف.\nاضغط «نسيت الرمز؟» لفتحه برمز الاسترجاع.');
      return;
    }
    if (r === 'pin' || r === 'master' || r === 'recovery'){
      await registerSuccess(DB.setMeta, META[2]);
      clearTimeout(ticker);
      await afterUnlock(say);
      pop(w.querySelector('.radar img'));
      // رمز الاسترجاع يفتح الهاتف هذه المرة فقط، ولا يغيّر رمز الدخول
      if (r === 'recovery') toast('فُتح برمز الاسترجاع ✅ رمز دخولك لم يتغيّر');
      await enterApp();
      return;
    }
    const fails = await registerFailure(DB.meta, DB.setMeta);
    shake(form);
    if (await maybeWipe(fails, say)) return;
    if (await lockRemaining(DB.meta, DB.setMeta) > 0){ tick(); return; }
    // هاتف أُعدّ قبل ملفات التهيئة: ما زال رمز دخوله هو الرمز الذي أُعدّ به
    const hint = (await Reg.state(DB.meta)) === 'nofile'
      ? '\nإن تغيّر رمز سيطرتك: ادخل بالرمز الذي أعددت به هذا الهاتف، ثم استورد ملف التهيئة من بطاقة السيطرة في الإعدادات، وبعدها يُطلب الرمز الجديد.'
      : '';
    say(`رمز الدخول غير صحيح (${5 - fails} محاولات قبل الإيقاف المؤقت)` + hint);
  };

  /* الدخول بالبصمة: مفتاح البيانات يُفتح بسرّ عند الجهاز بعد تحقّقه
     من صاحبه، فلا يُشتق من رمز الدخول ولا يُحفظ الرمز */
  const bioBtn = w.querySelector('#bio');
  const bioOn = await Bio.enabled(DB.meta) && await Bio.available();
  if (bioOn){
    bioBtn.hidden = false;
    const byBio = async () => {
      if (busy) return;
      if (await lockRemaining(DB.meta, DB.setMeta) > 0){ tick(); return; }
      busy = true; bioBtn.disabled = true; btn.disabled = true;
      try {
        if (await Bio.unlock(...META)){
          await registerSuccess(DB.setMeta, META[2]);
          clearTimeout(ticker);
          await afterUnlock(say);
          await enterApp();
          return;
        }
      } catch (e){ say(e.message || 'تعذّر فتح البصمة'); }
      busy = false; bioBtn.disabled = false; btn.disabled = false;
    };
    bioBtn.onclick = byBio;
    // تُطلب فوراً، فلا يحتاج المنتسب إلى ضغطة زائدة
    setTimeout(byBio, 300);
  }

  /* حماية من التخمين: بعد 5 محاولات خاطئة يُوقف الإدخال 30 ثانية، ثم
     دقيقة، 5، 15، 30 دقيقة، ثم ساعة لكل محاولة. ولا يتجاوزه أي رمز */
  const tryIn = async () => {
    if (busy) return;
    if (!(await Reg.sameCheckpoint(DB.meta, user.value, checkpoint))){
      say(`اسم المستخدم هو اسم السيطرة: ${checkpoint}`); shake(form); return;
    }
    // رمز المطوّر لا مسافات فيه، فتُحذف أي مسافة زائدة في طرفيه
    const pin = (await Reg.isBound(DB.meta)) ? box.value.trim() : box.value;
    if (!pin){ say('اكتب رمز الدخول'); box.focus(); return; }
    if (await lockRemaining(DB.meta, DB.setMeta) > 0){ box.value = ''; tick(); return; }
    busy = true; btn.disabled = true;
    say('جارٍ التحقق…');
    // مهلة قصيرة ليُرسم النص قبل الاشتقاق البطيء
    await new Promise(r => setTimeout(r, 30));
    const r = await vaultUnlock(...META, pin);
    busy = false; btn.disabled = false; box.value = '';
    await afterOpen(r);
  };
  btn.onclick = tryIn;
  w.querySelector('#forgot').onclick = () => forgotModal(checkpoint, afterOpen);
  if (!bioOn) (checkpoint ? box : user).focus?.();
  tick();
}

/**
 * نسيت الرمز: رمز الدخول لا يُحفظ في أي مكان. يفتح الهاتفَ رمزُ الاسترجاع
 * الخاص بالسيطرة حسب تسلسلها، ويعطيه المطوّر. ويُعرض معه تحذير صريح
 * من حذف التطبيق أو مسح بياناته.
 */
async function forgotModal(checkpoint, afterOpen){
  const rec = await hasRecovery(DB.meta);
  const legacy = await hasLegacyMaster(DB.meta);
  const m = modal(`<div class="bioAsk forgotAsk">
    <div class="bioIco warnIco popIn">${ICO.key}</div>
    <h2>نسيت الرمز؟</h2>
    <p>رمز الدخول لا يُحفَظ داخل التطبيق ولا يمكن استخراجه منه. يفتح الهاتفَ رمزُ الاسترجاع الخاص بسيطرتك.</p>
    <div class="fBox">
      <b>اطلب رمز الاسترجاع أو رمز الدخول من مطوّر التطبيق</b>
      <div class="fWho">شرطي أول احمد محمد سعيد<br>شعبة استخبارات شرطة الطاقة — اللواء الأول</div>
      <div class="fHow" style="margin-top:4px">أخبره باسم سيطرتك: <b>${esc(checkpoint)}</b></div>
      ${rec ? `
      <label class="lf light"><span class="lfi">${ICO.key}</span>
        <input id="rCode" type="password" dir="ltr" placeholder="رمز الاسترجاع" maxlength="64"
          autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
        <button type="button" class="eye" data-eye="rCode" aria-label="إظهار الرمز">${ICO.eye}</button></label>
      <div class="err" id="rErr" style="white-space:pre-line;margin-top:6px"></div>
      <button class="btn gold" id="rOpen">فتح الهاتف</button>
      <div class="fHow">الحروف الكبيرة والصغيرة مختلفة: اكتب الرمز كما أُعطي لك تماماً. رمز الاسترجاع يفتح الهاتف هذه المرة، ويبقى رمز الدخول كما هو، وتبقى كل السجلات والصور.</div>`
      : `<div class="fHow">${legacy
        ? 'هذا الهاتف لم يُفتح منذ مدة طويلة. اتصل بالمطوّر قبل أي إجراء.'
        : 'لم يُحدَّد تسلسل لهذه السيطرة بعد، فلا يوجد لها رمز استرجاع. اتصل بالمطوّر قبل أي إجراء.'}</div>`}
    </div>
    <div class="wBox">
      <b>${ICO.warn} تحذير — لا تتسرّع</b>
      <p>لا تحذف التطبيق من الشاشة، ولا تمسح بيانات المتصفح، ولا تُعِد ضبط الجهاز. أي إجراء متسرّع يُفقد كل العجلات والصور والحصص والتعهّدات نهائياً، ولا يمكن استرجاعها بعدها بأي رمز.</p>
      <p>لا تُجرّب رموزاً عشوائية: كل محاولة خاطئة تُطيل مدة إيقاف الإدخال.</p>
      <p>(تحديث التطبيق يتم تلقائياً ولا يمسّ البيانات.)</p>
    </div>
    <button class="btn" id="fOk">إغلاق</button>
  </div>`);
  const q = sel => m.card.querySelector(sel);
  q('#fOk').onclick = () => m.close();
  if (!rec) return;
  wireEyes(m.card);

  const err = q('#rErr'), box = q('#rCode'), btn = q('#rOpen');
  const open = async () => {
    const code = box.value.trim();
    if (!code){ err.textContent = 'اكتب رمز الاسترجاع'; return; }
    const left = await lockRemaining(DB.meta, DB.setMeta);
    if (left > 0){ err.textContent = `الإدخال موقوف مؤقتاً. المتبقي ${lockClock(left)}`; return; }
    btn.disabled = true; btn.textContent = 'جارٍ التحقق…'; err.textContent = '';
    await new Promise(r => setTimeout(r, 30));
    const r = await unlockRecovery(...META, code);
    btn.disabled = false; btn.textContent = 'فتح الهاتف';
    if (r){ m.close(); await afterOpen(r); return; }
    const fails = await registerFailure(DB.meta, DB.setMeta);
    shake(box.parentElement);
    if (await maybeWipe(fails, t => { err.textContent = t; })) return;
    const held = await lockRemaining(DB.meta, DB.setMeta);
    err.textContent = 'رمز الاسترجاع غير صحيح لهذه السيطرة' + (held > 0 ? ` — موقوف ${lockClock(held)}` : '');
  };
  btn.onclick = open;
  box.onkeydown = e => { if (e.key === 'Enter') open(); };
}

/**
 * إعداد السيطرة: اسمها ورمزها، وكلاهما يعطيه المطوّر. يُقبل فقط ما في
 * سجل السيطرات المعتمدة (registry.js)، ومنه يأتي التسلسل ورمز الاسترجاع،
 * فلا يختار أحد في السيطرة تسلسلاً ولا رمزاً. ثلاث حالات:
 *  - 'fresh'    هاتف جديد: الاسم والرمز، ثم يُشفَّر الهاتف بهذا الرمز.
 *  - 'unbound'  هاتف أُعدّ قبل السجل بكلمة مرور اختارها المنتسب: يُفعَّل
 *               برمز المطوّر بعد الدخول، ويمكن تأجيله، والبيانات كما هي.
 *  - 'renew'    تغيّر رمز السيطرة بطلب من المراجع: يُطلب الرمز الجديد.
 */
async function setupScreen(mode = 'fresh'){
  const fresh = mode === 'fresh', renew = mode === 'renew';
  let wiped = false;
  if (fresh){
    try { wiped = localStorage.getItem('rasdWiped') === '1'; localStorage.removeItem('rasdWiped'); } catch {}
    if (wiped) setTimeout(() => confirmBox('مُسحت البيانات',
      `أُدخل رمز خاطئ ${WIPE_AT} مرات متتالية، فمُسحت كل السجلات والصور من هذا الهاتف كما اختار صاحبه في الإعدادات.\n\nابدأ من جديد بإعداد الهاتف.`,
      'حسناً'), 300);
  }
  const cp = fresh ? '' : await DB.meta('checkpoint', '');
  const txt = fresh ? {
      title: 'إعداد السيطرة', sub: 'اختر ملف التهيئة، ثم أدخل اسم السيطرة والرمز الذي أعطاك إياه المطوّر',
      note: 'لكل سيطرة اسم ورمز ثابت وتسلسل يحدّدها المطوّر، ولا يتغيّر الرمز إلا بطلب من المراجع. الحروف الكبيرة والصغيرة في الرمز مختلفة.',
      code: 'رمز السيطرة', btn: 'دخول'}
    : renew ? {
      title: 'رمز جديد لسيطرتك', sub: `تغيّر رمز سيطرة ${esc(cp)} بطلب من المراجع`,
      note: 'أدخل الرمز الجديد الذي أعطاك إياه المطوّر. يصبح هو رمز الدخول من الآن، ويتوقف الرمز السابق. السجلات والصور تبقى كما هي.',
      code: 'الرمز الجديد', btn: 'حفظ ودخول'}
    : {
      title: 'تفعيل السيطرة', sub: 'صار لكل سيطرة رمز ثابت يحدّده المطوّر',
      note: 'أدخل اسم سيطرتك والرمز الذي أعطاك إياه المطوّر. يصبح هو رمز الدخول بدل الرمز الحالي، ومنه يُعرف تسلسل السيطرة ورمز استرجاعها. السجلات والصور تبقى كما هي.',
      code: 'رمز السيطرة', btn: 'تفعيل ودخول'};
  const w = h(`<div class="lock setup">
    <div class="radar sm"><span class="ring"></span><img src="icons/icon-192.png" alt="راصد" /></div>
    <h1>${txt.title}</h1>
    <p>${txt.sub}</p>
    <form class="glass">
      ${renew ? '' : `<button type="button" class="fileBtn" id="sf">${ICO.doc}
        <span><b>اختيار ملف التهيئة</b><small>يرسله المطوّر أو هاتف أندرويد من سيطرتك</small></span></button>
      ${lockField('cp', ICO.user, 'اسم السيطرة', {value: cp})}
      <div class="lh">وهو اسم المستخدم عند الدخول</div>`}
      ${lockField('code', ICO.key, txt.code, {type: 'password', ac: 'off', ltr: true, eye: true, max: Reg.MAX_CODE})}
      <div class="lh">يعطيك إياه المطوّر، وهو رمز الدخول بعدها</div>
      <div class="lnote">${txt.note}</div>
      <div class="err" id="e" style="white-space:pre-line"></div>
      <button class="btn gold" id="ok" type="submit">${txt.btn}</button>
      ${mode === 'unbound' ? '<button class="btn link" id="later" type="button">لاحقاً</button>' : ''}
    </form>
  </div>`);
  app.appendChild(w);
  wireEyes(w);
  w.querySelector('form')?.addEventListener('submit', e => e.preventDefault());
  stagger(w.querySelectorAll('.radar, h1, p, .glass'), 70);
  const e = w.querySelector('#e'), form = w.querySelector('form');
  const nameBox = w.querySelector('#cp'), codeBox = w.querySelector('#code'), okBtn = w.querySelector('#ok');
  w.querySelector('#later')?.addEventListener('click', () => reset(mainScreen));
  const fileBtn = w.querySelector('#sf');
  const showFile = () => {
    const l = Reg.loaded();
    if (!fileBtn || !l) return;
    fileBtn.classList.add('on');
    fileBtn.querySelector('b').textContent = `✓ ملف سيطرة تسلسلها ${l.s}`;
    fileBtn.querySelector('small').textContent = 'اضغط لاختيار ملف آخر';
  };
  showFile();
  if (fileBtn) fileBtn.onclick = async () => {
    const st = await setupFileModal();
    if (!st) return;
    Reg.use(st); showFile(); say('');
    pop(fileBtn);
    nameBox?.focus();
  };
  const say = (t, bad = true) => { e.style.color = bad ? '' : '#E9D8A6'; e.textContent = t; };

  /* في الهاتف الجديد تُحسب المحاولات الخاطئة كما في شاشة الدخول، فلا يُجرَّب رمز بعد رمز */
  let ticker = 0;
  const hold = async () => {
    clearTimeout(ticker);
    if (!fresh || !w.isConnected) return false;
    const left = await lockRemaining(DB.meta, DB.setMeta);
    if (left <= 0){ if (e.dataset.held){ say(''); delete e.dataset.held; } return false; }
    e.dataset.held = '1';
    say(`محاولات خاطئة كثيرة. انتظر ${lockClock(left)}`);
    ticker = setTimeout(hold, 1000);
    return true;
  };
  hold();

  let busy = false;
  okBtn.onclick = async () => {
    if (busy) return;
    const name = renew ? cp : Reg.display(nameBox.value);
    const code = Reg.cleanCode(codeBox.value);
    if (!renew && !Reg.loaded()){ say('اختر ملف التهيئة أولاً'); shake(fileBtn); return; }
    if (name.length < 2){ say('اكتب اسم السيطرة'); shake(nameBox.parentElement); return; }
    if (!code){ say('اكتب الرمز'); shake(codeBox.parentElement); return; }
    if (await hold()) return;
    busy = true; okBtn.disabled = true;
    say('جارٍ التحقق…', false);
    await new Promise(r => setTimeout(r, 30));
    // في التجديد يبقى الاسم كما هو، فالمطابقة بالسيطرة المرتبطة نفسها
    let res;
    if (renew){
      const cur = await Reg.current(DB.meta);
      res = !cur ? {why: 'name'} : (await Reg.codeOk(cur, code)) ? {ok: true, entry: cur} : {why: 'code'};
    } else res = await Reg.check(name, code);
    if (!res.ok){
      busy = false; okBtn.disabled = false;
      if (res.why === 'name'){ say(`اسم «${name}» لا يطابق ملف التهيئة. تأكد من الاسم أو من الملف`); shake(nameBox?.parentElement || form); }
      else { say('الرمز غير صحيح لهذه السيطرة'); codeBox.value = ''; shake(codeBox.parentElement); }
      if (fresh){
        const fails = await registerFailure(DB.meta, DB.setMeta);
        if (await lockRemaining(DB.meta, DB.setMeta) > 0) hold();
        else if (fails >= 3) say(`${e.textContent}\n(${5 - fails} محاولات قبل الإيقاف المؤقت)`);
      }
      return;
    }
    say(fresh ? 'جارٍ تجهيز الهاتف وتشفيره…' : 'جارٍ الحفظ…', false);
    await new Promise(r => setTimeout(r, 30));
    await Reg.bind(...META, res.entry, code, name);
    await registerSuccess(DB.setMeta, META[2]);
    if (fresh) await afterUnlock(t => say(t, false));
    clearTimeout(ticker);
    say('');
    const shown = await DB.meta('checkpoint', name);
    pop(w.querySelector('.radar img'));
    toast(fresh ? `تم إعداد سيطرة ${shown} ✅`
      : renew ? 'حُفظ الرمز الجديد ✅ بياناتك كما هي'
      : `فُعّلت سيطرة ${shown} ✅ بياناتك كما هي`);
    if (fresh) await offerBio();           // عرض البصمة مرة واحدة عند الإعداد الأول
    reset(mainScreen);
  };
}

/**
 * يُعرض مرة واحدة بعد الإعداد الأول: هل تريد فتح التطبيق ببصمتك؟
 * رمز الدخول يبقى هو الأصل، والرفض لا يمنع شيئاً.
 */
async function offerBio(){
  if (!(await Bio.available()) || await Bio.enabled(DB.meta)) return;
  const want = await new Promise(res => {
    const m = modal(`<div class="bioAsk">
      <div class="bioIco popIn">${ICO.finger}</div>
      <h2>افتح التطبيق ببصمتك</h2>
      <p>بدل كتابة رمز الدخول في كل مرة تفتح فيها السيطرة سجلاتها.</p>
      <ul class="bioList">
        <li>بصمتك تبقى عند نظام الهاتف، ولا يراها التطبيق ولا تُرسل إلى أي مكان.</li>
        <li>رمز الدخول يبقى يعمل دائماً، والبصمة اختصار له لا بديل عنه.</li>
        <li>يمكنك تفعيلها أو إيقافها متى شئت من الإعدادات.</li>
      </ul>
      <button class="btn" id="bYes">نعم، فعّل البصمة</button>
      <button class="btn link" id="bNo">لاحقاً — أدخل بالرمز</button>
    </div>`);
    m.card.querySelector('#bNo').onclick = () => { m.close(); res(false); };
    m.card.querySelector('#bYes').onclick = () => { m.close(); res(true); };
  });
  if (!want) return;
  try {
    if (await Bio.enable(...META, await DB.meta('checkpoint','راصد'))) toast('تم تفعيل الدخول بالبصمة');
  } catch (e){ toast(e.message || 'تعذّر تفعيل البصمة'); }
}

/* ===================== الشاشة الرئيسية ===================== */
/** آخر أرقام عُرضت: العدّ يتحرك فقط حين يتغيّر الرقم فعلاً. */
const shown = {today: 0, rep: 0, once: false};
async function mainScreen(){
  const cp = await DB.meta('checkpoint','');
  const visits = await DB.visits();
  const t0 = T.startOfDay();
  const today = visits.filter(v => v.createdAt >= t0).length;
  const keys = visits.map(v => v.plateKey);
  const repeated = new Set(keys.filter((k,i) => keys.indexOf(k) !== i)).size;
  const wc = (await DB.all('watch')).length;
  const ds = (await DB.datasets()).length;
  const qs = await DB.quotas();
  const qc = qs.length, q1 = qs.filter(q => q.kind !== 2).length, q2 = qc - q1;

  const standalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  const hideTip = await DB.meta('hideInstallTip', false);

  const w = h(`<div style="flex:1;display:flex;flex-direction:column">
    <div class="hero">
      <span class="sweep" aria-hidden="true"></span><span class="hring" aria-hidden="true"></span>
      <div class="topicons">
        <button class="ticon" id="bSett" aria-label="الإعدادات">${ICO.sett}</button>
        <div class="hName"><div class="name">سيطرة ${esc(cp)}</div>
          <div class="day">${esc(T.dateOnly(Date.now()))}</div></div>
        <button class="ticon" id="bData" aria-label="مشاركة النسخة">${ICO.share}${
          ds ? `<span class="badge">${ds}</span>` : ''}</button>
      </div>
    </div>
    <div class="scroll">
      ${(!standalone && !hideTip) ? `<div class="note teal" id="tip">
        <b>ثبّت «راصد» على الشاشة الرئيسية</b><br>
        اضغط زر المشاركة في أسفل سفاري <b>&#8679;</b> ثم اختر
        <b>«إضافة إلى الشاشة الرئيسية»</b>. بعدها يفتح التطبيق بأيقونته ويعمل بدون إنترنت.
        <br><a href="تثبيت.html" style="color:#00544A;font-weight:800">الدليل المصوّر بالخطوات ←</a>
        <button class="btn sm grey" id="tipX" style="margin-top:8px">فهمت — أخفِ هذه الرسالة</button>
      </div>` : ''}
      <div class="stats">
        <div class="stat"><b style="color:var(--primary)" id="sToday">${today}</b><span>عجلات اليوم (الكلي ${visits.length})</span></div>
        <div class="stat"><b style="color:var(--danger)" id="sRep">${repeated}</b><span>عجلات متكررة</span></div>
      </div>
      <button class="tile reg" id="bReg"><span class="halo big" aria-hidden="true"><span class="hsw"></span><span class="hpl"></span>${ICO.truck}</span>
        <span class="txt"><span class="t">فحص العجلة</span>
        <span class="s">تصوير • تسجيل اللوحة • كشف التكرار</span></span></button>
      <button class="tile quota" id="bQuota"><span class="halo" style="--pd:.9s" aria-hidden="true"><span class="hpl"></span>${ICO.quota}</span>
        <span class="txt"><span class="t">الحصص النفطية</span>
        <span class="s">${q1 ? 'حصص مسجّلة في السيطرة' : '◀ سجّل الحصص المقررة'}</span></span>
        <span class="n">${q1}</span></button>
      <button class="tile pledge" id="bPledge"><span class="halo" style="--pd:1.5s" aria-hidden="true"><span class="hpl"></span>${ICO.pledge}</span>
        <span class="txt"><span class="t">التعهدات</span>
        <span class="s">${q2 ? 'تعهّدات مصوّرة ومكتوبة' : '◀ تعهّد مصوّر أو مكتوب'}</span></span>
        <span class="n">${q2}</span></button>
      <button class="tile watch" id="bWatch"><span class="halo" style="--pd:2.1s" aria-hidden="true"><span class="hpl"></span>${ICO.star}</span>
        <span class="txt"><span class="t">قائمة المتابعة والتوصيات</span>
        <span class="s">${wc ? 'مركبات مطلوب التركيز عليها' : '◀ أضف مركبات يجب التركيز عليها'}</span></span>
        <span class="n">${wc}</span></button>
    </div>
    ${navBar('home')}</div>`);
  app.appendChild(w);
  w.querySelector('#tipX')?.addEventListener('click', async () => {
    await DB.setMeta('hideInstallTip', true); render();
  });
  // حياة الشاشة: الأرقام تعدّ حين تتغيّر، والبطاقات تدخل متتابعة أول مرة
  countUp(w.querySelector('#sToday'), today, shown.today);
  countUp(w.querySelector('#sRep'), repeated, shown.rep);
  shown.today = today; shown.rep = repeated;
  if (!shown.once){ shown.once = true; stagger(w.querySelectorAll('.scroll > *'), 70, 60); }
  w.querySelector('#bReg').onclick = () => go(registerScreen);
  w.querySelector('#bQuota').onclick = () => go(quotaScreen, 1);
  w.querySelector('#bPledge').onclick = () => go(quotaScreen, 2);
  w.querySelector('#bSett').onclick = () => go(settingsScreen);
  w.querySelector('#bWatch').onclick = () => go(watchScreen);
  w.querySelector('#bData').onclick = () => go(dataScreen);
  wireNav(w, 'home');
}

/* ===================== فحص العجلة ===================== */
let photoBlob = null;

async function registerScreen(pre = {}){
  photoBlob = null;
  const cp = await DB.meta('checkpoint','');
  const lastOfficer = await DB.meta('lastOfficer','');
  const body = screen('فحص العجلة', `
    <div class="photo" id="ph"><div class="ph">اضغط هنا لتصوير العجلة<br><small>أو اختر صورة من الألبوم</small></div></div>
    <input type="file" id="cam" accept="image/*" capture="environment" hidden />
    <input type="file" id="gal" accept="image/*" hidden />
    <div class="row" style="margin:10px 0 4px">
      <button class="btn sm" id="bCam">📷 تصوير</button>
      <button class="btn sm grey" id="bGal">🖼️ من الألبوم</button>
    </div>
    <div class="row" id="ptools" style="margin-bottom:6px;display:none">
      <button class="btn sm light" id="bZoom">تكبير</button>
      <button class="btn sm red" id="bDrop">حذف الصورة</button>
    </div>

    <div class="sec">اللوحة</div>
    ${chipRow('kind', [['new','لوحة جديدة'],['old','لوحة قديمة']], 'new')}
    <div id="plateNew">
      <div class="row g2">
        <div class="w12">${field('رقم العجلة','number',{mode:'numeric', ph:'12345'})}</div>
        <div>${field('رمز المحافظة','code',{mode:'numeric', ph:'11'})}</div>
        <div>${field('الحرف','letter',{ph:'A'})}</div>
      </div>
      <div class="hint" id="govHint"></div>
    </div>
    <div id="plateOld" style="display:none">
      <div class="row g2">
        <div class="w12">${field('رقم العجلة','numberO',{mode:'numeric', ph:'12345'})}</div>
        <div>${field('الحرف','letterO',{ph:'أ'})}</div>
      </div>
      ${picker('المحافظة','govO',GOVS)}
    </div>
    <div class="card" style="text-align:center;padding:10px">
      <div style="font-size:.8em;color:var(--muted)">اللوحة كما ستُحفظ</div>
      <div class="plate" id="prev" style="margin-top:6px">—</div>
    </div>

    <div class="sec">السائق والحمولة</div>
    ${field('اسم السائق','driver')}
    <div class="row">
      <div>${picker('اللون','color',COLORS)}</div>
      <div>${picker('نوع العجلة','carType',CAR_TYPES)}</div>
    </div>
    <div class="row">
      <div>${field('الموديل','carModel',{mode:'numeric'})}</div>
      <div>${picker('نوع المادة','material',MATERIALS)}</div>
    </div>
    ${field('الكمية (لتر)','quantity',{mode:'numeric'})}
    ${field('اسم المنتسب الذي سجّل *','officer',{value:lastOfficer})}
    ${field('ملاحظات','notes',{area:true})}
    <div class="err" id="err"></div>
  `);
  const bar = h(`<div class="bar">
    <button class="btn w2" id="bSave" style="flex:1">🔍 فحص وحفظ</button></div>`);
  body.parentElement.appendChild(bar);

  await wirePicker('color','colors',COLORS);
  await wirePicker('carType','car_types',CAR_TYPES);
  await wirePicker('material','materials',MATERIALS);

  let kind = 'new';
  onChips('kind', k => {
    kind = k;
    $('#plateNew').style.display = k === 'new' ? '' : 'none';
    $('#plateOld').style.display = k === 'old' ? '' : 'none';
    preview();
  });
  const preview = () => {
    const p = kind === 'new'
      ? T.platePretty('new', val('number'), val('letter'), val('code'), '')
      : T.platePretty('old', val('numberO'), val('letterO'), '', val('govO'));
    $('#prev').textContent = p || '—';
    const g = T.govForCode(val('code'));
    $('#govHint').textContent = kind === 'new' && g ? `رمز ${val('code')} = ${g}` : '';
  };
  ['number','letter','code','numberO','letterO','govO'].forEach(id => {
    const el = $('#' + id); if (el) el.oninput = el.onchange = preview;
  });

  /* ---- الصورة ---- */
  const showPhoto = blob => {
    photoBlob = blob;
    const url = URL.createObjectURL(blob);
    $('#ph').innerHTML = `<img src="${url}" alt="صورة العجلة" />`;
    $('#ptools').style.display = '';
  };
  // تُصغّر قبل الحفظ: صورة الآيفون 2–4 ميغابايت تملأ الهاتف بسرعة
  const takePhoto = async f => { if (f) showPhoto(await shrinkImage(f, 1600, 0.88)); };
  $('#cam').onchange = e => takePhoto(e.target.files[0]);
  $('#gal').onchange = e => takePhoto(e.target.files[0]);
  $('#bCam').onclick = () => $('#cam').click();
  $('#bGal').onclick = () => $('#gal').click();
  $('#ph').onclick = () => { if (photoBlob) zoomPhoto(photoBlob); else $('#cam').click(); };
  $('#bZoom').onclick = () => photoBlob && zoomPhoto(photoBlob);
  $('#bDrop').onclick = () => {
    photoBlob = null; $('#ptools').style.display = 'none';
    $('#ph').innerHTML = '<div class="ph">اضغط هنا لتصوير العجلة<br><small>أو اختر صورة من الألبوم</small></div>';
  };

  const collect = () => ({
    kind,
    number: kind === 'new' ? val('number') : val('numberO'),
    letter: kind === 'new' ? val('letter') : val('letterO'),
    code: kind === 'new' ? val('code') : '',
    gov: kind === 'new' ? (T.govForCode(val('code')) || '') : val('govO'),
    driver: val('driver'), color: val('color'), carType: val('carType'),
    carModel: val('carModel'), material: val('material'), quantity: val('quantity'),
    officer: val('officer'), notes: val('notes'),
    checkpoint: cp, createdAt: Date.now(), photo: 0,
  });

  const start = save => {
    const v = collect();
    $('#err').textContent = '';
    if (T.digits(v.number).length < 3){ $('#err').textContent = 'اكتب رقم العجلة (3 أرقام فأكثر)'; return; }
    if (!v.officer){ $('#err').textContent = 'اكتب اسم المنتسب الذي سجّل'; return; }
    askScope(v, save);
  };
  $('#bSave').onclick = () => start(true);

  if (pre.number){ $('#number').value = pre.number; preview(); }
}

function zoomPhoto(blob){
  const url = URL.createObjectURL(blob);
  const m = modal(`<img src="${url}" style="width:100%;border-radius:14px" alt="الصورة" />
    <button class="btn grey" style="margin-top:12px" id="x">إغلاق</button>`);
  m.card.querySelector('#x').onclick = () => { m.close(); URL.revokeObjectURL(url); };
}

function askScope(v, save){
  const m = modal(`<h2>أين نبحث؟</h2>
    <div class="plate" style="margin:8px 0 14px">${esc(T.platePretty(v.kind,v.number,v.letter,v.code,v.gov))}</div>
    <button class="btn" id="full" style="margin-bottom:10px">السجل الكامل
      </button><div class="hint">كل ما سُجّل منذ بداية استعمال التطبيق</div>
    <button class="btn gold" id="today">سجل اليوم</button>
    <div class="hint">ما سُجّل منذ منتصف الليل فقط</div>
    <button class="btn grey sm" id="c">إلغاء</button>`);
  m.card.querySelector('#full').onclick = () => { m.close(); runCheck(v, save, 0); };
  m.card.querySelector('#today').onclick = () => { m.close(); runCheck(v, save, T.startOfDay()); };
  m.card.querySelector('#c').onclick = () => m.close();
}

async function runCheck(v, save, since){
  const scopeLabel = since > 0 ? 'سجل اليوم' : 'السجل الكامل';
  const res = await DB.findMatches(v, since);
  const hits = await DB.findWatch(v.number, v.driver);
  if (save){
    if (photoBlob) v.photo = await DB.putPhoto(photoBlob);
    await DB.setMeta('lastOfficer', v.officer);
    v.id = await DB.addVisit(v);
  }
  if (res.confirmed.length || res.suspected.length || hits.length)
    go(alertScreen, {v, res, hits, saved: save, scopeLabel});
  else firstVisitBox(v, save, scopeLabel);
}

function firstVisitBox(v, save, scopeLabel){
  const m = modal(`
    <div style="text-align:center">
      <div style="width:86px;height:86px;border-radius:50%;background:linear-gradient(145deg,#2D6A4F,#1B4332);
        color:#fff;font-size:2.6em;line-height:86px;margin:0 auto 10px">✔</div>
      <h2>${save ? 'قدوم أول' : 'لا يوجد سجل سابق'}</h2>
      <p style="color:var(--muted);margin:4px 0 12px">لم تُرصد هذه العجلة في ${esc(scopeLabel)}</p>
      <div class="plate">${esc(T.platePretty(v.kind,v.number,v.letter,v.code,v.gov))}</div>
      <div style="margin:14px 0;padding:12px;border-radius:14px;
        background:${save ? '#E4F2E8' : '#ECEFED'};color:${save ? '#1B5E20' : '#5F6368'};font-weight:700">
        ${save ? '✔ تم الحفظ في سجل السيطرة<br>' + esc(T.dateTime(v.createdAt)) : 'لم يتم الحفظ — فحص فقط'}
      </div>
      <button class="btn" id="p">${save ? 'عجلة أخرى' : 'حسناً'}</button>
      ${save ? '<button class="btn grey sm" id="s" style="margin-top:8px">الرجوع للرئيسية</button>' : ''}
    </div>`);
  m.card.querySelector('#p').onclick = () => { m.close(); if (save) reset(mainScreen), go(registerScreen); };
  m.card.querySelector('#s')?.addEventListener('click', () => { m.close(); reset(mainScreen); });
}

/* ===================== شاشة الإنذار ===================== */
async function alertScreen({v, res, hits, saved, scopeLabel}){
  const all = res.confirmed;
  const sound = await DB.meta('alarmSound', true);
  if (sound) alarmBeep(3);

  const level = all.length ? 'var(--danger)' : (res.suspected.length ? 'var(--warning)' : 'var(--accent)');
  const title = all.length ? '⚠ عجلة مكرّرة' : (res.suspected.length ? '⚠ اشتباه' : '⭐ مطلوبة للمتابعة');
  const extras = [];
  if (!saved && (all.length || res.suspected.length)) extras.push('لم يُحفظ');
  if (hits.length) extras.push('⭐ مطلوبة للمتابعة');
  if (scopeLabel === 'سجل اليوم') extras.push('🔎 بحث في سجل اليوم');

  const first = all[0], last = all[all.length - 1];
  const chips = [];
  if (first){
    const cd = T.name(first.driver) && T.name(v.driver) && T.name(first.driver) !== T.name(v.driver);
    const cc = T.color(first.color) && T.color(v.color) && T.color(first.color) !== T.color(v.color);
    const cm = (first.material||'') && (v.material||'') && first.material !== v.material;
    if (cd) chips.push(['bad','السائق تغيّر']);
    if (cc) chips.push(['bad','لون العجلة تغيّر']);
    if (cm) chips.push(['bad','المادة تغيّرت']);
    if (!cd && !cc && !cm) chips.push(['ok','لا اختلاف عن أول رصد']);
    visitPattern(all.map(x => x.createdAt).concat(Date.now()),
                 all.map(x => x.material).concat(v.material)).forEach(p => chips.push(['gold', p]));
  }

  const rows = x => `
    <div><span class="k">السائق:</span> <b>${esc(x.driver || '—')}</b></div>
    <div><span class="k">اللون:</span> ${esc(x.color || '—')} &nbsp; <span class="k">النوع:</span> ${esc(x.carType || '—')}</div>
    <div><span class="k">المادة:</span> ${esc(x.material || '—')} &nbsp; <span class="k">الكمية:</span> ${esc(x.quantity || '—')}</div>
    <div class="k" style="margin-top:4px">${esc(T.dateTime(x.createdAt))} — ${esc(T.ago(x.createdAt))}</div>
    ${x.notes ? `<div style="margin-top:4px">${esc(x.notes)}</div>` : ''}`;

  const w = h(`<div class="alert" style="flex:1;display:flex;flex-direction:column">
    <div class="siren ${all.length ? 'flash' : ''}">
      <div class="ttl" style="color:${level}">${title}</div>
      ${extras.length ? `<div class="sub">${esc(extras.join(' • '))}</div>` : ''}
    </div>
    <div class="scroll wrap">
      <div class="vcard">
        <div class="plate" style="font-size:1.5em">${esc(T.platePretty(v.kind,v.number,v.letter,v.code,v.gov))}</div>
        <div class="vb" style="color:${level}">${all.length ? `القدوم رقم ${all.length + 1}` : (res.suspected.length ? 'اشتباه بتبديل لوحة' : 'في قائمة المتابعة')}</div>
        ${last ? `<div class="vs">آخر مرة ${esc(T.ago(last.createdAt))}</div>` : ''}
        ${chips.length ? `<div class="cg">${chips.map(([k,t]) =>
          `<span class="c ${k}">${k==='bad'?'⚠ ':k==='ok'?'✔ ':'🕑 '}${esc(t)}</span>`).join('')}</div>` : ''}
      </div>

      ${hits.length ? `<h3>توصيات المتابعة</h3>` + hits.map(({w:x}) =>
        `<div class="vrow" style="border:2px solid var(--warning)">
          <b>⭐ ${esc(x.reason)}</b>
          <div class="k" style="margin-top:4px">${esc(x.addedBy || '')} ${esc(T.dateOnly(x.createdAt))}</div></div>`).join('') : ''}

      <h3>البيانات الآن</h3>
      <div class="vrow">${rows(Object.assign({}, v, {createdAt: v.createdAt || Date.now()}))}</div>

      ${all.length ? `<h3>المرّات السابقة (${all.length})</h3>` + all.map((x,i) =>
        `<div class="vrow ${i === all.length-1 ? 'latest' : ''}">
          <b>القدوم ${i+1}</b>${rows(x)}</div>`).join('') : ''}

      ${res.suspected.length ? `<h3>سجلات مشتبهة (${res.suspected.length})</h3>` + res.suspected.map(x =>
        `<div class="vrow"><div class="plate">${esc(x.plate)}</div>${rows(x)}</div>`).join('') : ''}
    </div>
    <div class="bar">
      <button class="btn grey" id="aWatch">⭐ متابعة</button>
      <button class="btn w2 gold" id="aClose">إغلاق</button>
    </div></div>`);
  app.appendChild(w);
  w.querySelector('#aClose').onclick = () => reset(mainScreen);
  w.querySelector('#aWatch').onclick = () => go(watchEditScreen, null,
    {number: v.number, extra: v.code ? `${v.code} ${v.letter}` : v.gov, driver: v.driver,
     color: v.color, carType: v.carType});
}

/* ===================== فحص شامل ===================== */
/**
 * الاسم أولاً، ثم نوع البحث: مرور عجلة، أو تعهّد، أو حصة نفطية،
 * أو توصية متابعة، أو الكل معاً.
 */
/**
 * بحث شامل: باب البحث الوحيد في التطبيق. يُكتب ما يُعرف — اسم أو رقم
 * لوحة أو لون أو مادة — ثم يُختار أين يُبحث.
 */
async function nameCheckScreen(){
  const body = screen('بحث شامل', `
    <!-- بعد البحث ينطوي النموذج في شريط صغير، فتأخذ النتائج الشاشة -->
    <div class="card sBar" id="sBar" hidden>
      <span class="sIco">${ICO.name}</span>
      <div class="sTxt"><b id="sQ"></b><span id="sScope"></span></div>
      <button class="btn sm" id="sEdit">بحث جديد</button>
    </div>
    <div class="card filters" id="sForm">
      <div class="step">عمّا تبحث؟ — اسم أو رقم لوحة أو لون أو مادة</div>
      ${field('','nm',{ph:'مثال: أحمد علي  أو  44597'})}
      <div class="fsep"></div>
      <div class="step" id="s2">أين تبحث؟</div>
      <div id="kindBox">
        ${chipRow('kd',[['all','الكل'],['visit','عجلة'],['pledge','تعهّد'],
                        ['quota','حصة نفطية'],['watch','توصيات']],'all')}
      </div>
      <div id="rngBox">${chipRow('rng',[['all','السجل الكامل'],['today','اليوم فقط']],'all')}</div>
      <button class="btn" id="go">🔍 ابحث</button>
    </div>
    <div id="out"></div>`, 'var(--tile-name)', 'check');

  let rng = 'all', kd = 'all';
  const named = () => val('nm').trim().length >= 2;

  /** الخطوة الثانية مقفلة حتى يُكتب الاسم، فلا يضغط المنتسب في فراغ. */
  const step2 = () => {
    const on = named();
    $('#s2').style.opacity = $('#kindBox').style.opacity = on ? '1' : '.45';
    $('#kindBox').style.pointerEvents = on ? '' : 'none';
    $('#go').disabled = !on;
    $('#rngBox').style.display = (kd === 'visit' || kd === 'all') ? '' : 'none';
  };

  const note = (cls, html) => `<div class="note ${cls}">${html}</div>`;

  // البحث يشمل كل حقل يفيد المنتسب، فلا يحتاج إلى صندوق بحث داخل كل قائمة
  const findVisits = async nm =>
    DB.searchVisits(nm, rng === 'today' ? T.startOfDay() : 0);

  const findQuotas = async (nm, pledge) => {
    const n = T.name(nm), raw = nm.trim(), d = T.digits(raw);
    return (await DB.quotas()).filter(q =>
      (pledge ? Number(q.kind || 1) > 1 : Number(q.kind || 1) === 1) && (
        T.name(q.holder || '').includes(n) ||
        (d && T.digits(q.number || '').includes(d)) ||
        [q.extra, q.gov, q.station, q.destination, q.material, q.amount, q.docNumber, q.notes, q.addedBy]
          .some(x => (x || '').toString().includes(raw))));
  };

  const findWatches = async nm => {
    const n = T.name(nm), raw = nm.trim(), d = T.digits(raw);
    return (await DB.watches()).filter(w =>
      T.name(w.driver || '').includes(n) ||
      (d && T.digits(w.number || '').includes(d)) ||
      [w.extra, w.reason, w.color, w.carType, w.addedBy]
        .some(x => (x || '').toString().includes(raw)));
  };

  /** بطاقة خلاصة: حالة واضحة في رأسها، ثم التفاصيل سطراً سطراً بعناوينها. */
  const vCard = (tone, icon, title, sub, rows = [], counts = []) => `
    <div class="vCard ${tone}"><div class="vHead"><span class="vIco">${ICO[icon] || ''}</span>
      <div><b>${title}</b><span>${sub}</span></div></div>
      ${rows.length ? `<div class="vRows">${rows.map(([l, v, bad]) =>
        `<div class="vRow"><span>${l}</span><b${bad ? ' class="bad"' : ''}>${v}</b></div>`).join('')}</div>` : ''}
      ${counts.length ? `<div class="vCounts">${counts.map(([l, n, k]) =>
        `<button class="vCount${n ? ' on' : ''}" ${n ? `data-kd="${k}"` : 'disabled'}><b>${n || '✔'}</b>
          <span>${n ? l + ' ‹' : l + ': لا شيء'}</span></button>`).join('')}</div>` : ''}
    </div>`;
  const times = n => n === 1 ? 'مرة واحدة' : n === 2 ? 'مرتين' : n <= 10 ? `${n} مرات` : `${n} مرة`;

  const visitBlock = (nm, list, counts = []) => {
    const scope = rng === 'today' ? 'سجل اليوم' : 'السجل الكامل';
    if (!list.length) return vCard('ok', 'ok', 'لا يوجد مرور', `لا شيء يطابق «${esc(nm)}» في ${scope}`, [], counts);
    const plates = [...new Set(list.map(v => v.plate))];
    const many = plates.length > 1;
    const drivers = [...new Set(list.map(v => (v.driver || '').trim()).filter(Boolean))];
    const mats = [...new Set(list.map(v => (v.material || '').trim()).filter(Boolean))];
    const rows = [many ? ['اللوحات', `⚠ ${plates.length} لوحات مختلفة:<br>${plates.map(esc).join('<br>')}`, true]
                       : ['اللوحة', `<bdi>${esc(plates[0])}</bdi>`]];
    if (drivers.length) rows.push([drivers.length > 1 ? 'السائقون' : 'السائق',
      esc(drivers.slice(0, 4).join('، ')) + (drivers.length > 4 ? ` و${drivers.length - 4} غيرهم` : '')]);
    if (mats.length) rows.push(['المواد', esc(mats.join('، '))]);
    rows.push(['آخر مرور', `${esc(T.ago(list[0].createdAt))}<small>${esc(T.dateTime(list[0].createdAt))}</small>`]);
    return vCard(many ? 'bad' : 'gold', many ? 'warn' : 'truck', `مسجّل ${times(list.length)}`,
      `في ${scope} · بحث «${esc(nm)}»`, rows, counts);
  };
  const resTitle = n => n ? `<div class="resT">${n === 1 ? 'النتيجة' : `النتائج (${n}) — الأحدث أولاً`}</div>` : '';

  /** كل بطاقة تُفتح على شاشتها، فالأنواع تختلط في بحث «الكل». */
  const wire = refs => {
    $$('#out .item').forEach((el, i) => {
      const r = refs[i]; if (!r) return;
      el.onclick = () => go(r[0] === 'quota' ? quotaEditScreen
        : r[0] === 'watch' ? watchEditScreen : detailScreen, r[1]);
    });
  };

  const names = await DB.datasetNames();
  const KD = {all:'كل الأنواع', visit:'مرور العجلات', pledge:'التعهدات', quota:'الحصص النفطية', watch:'توصيات المتابعة'};
  /** بحث صريح: يُطوى النموذج في شريط صغير وتُعرض النتائج. */
  const collapse = on => { $('#sBar').hidden = !on; $('#sForm').hidden = on; };
  $('#sEdit').onclick = $('#sBar').onclick = e => {
    e.stopPropagation(); collapse(false);
    $('#nm').focus(); $('#nm').select?.();
  };

  const run = async () => {
    const nm = val('nm');
    if (!named()){ toast('اكتب حرفين على الأقل'); return; }
    let html = '', refs = [];
    // تكرار كل لوحة في السجل كله، لشارة «متكررة»
    const rep = {};
    for (const v of await DB.visits()) rep[v.plateKey] = (rep[v.plateKey] || 0) + 1;
    $('#sQ').textContent = `«${nm.trim()}»`;
    $('#sScope').textContent = KD[kd] + ((kd === 'all' || kd === 'visit') ? ' · ' + (rng === 'today' ? 'اليوم فقط' : 'السجل الكامل') : '');

    if (kd === 'all'){
      const watch = await findWatches(nm);
      const visits = await findVisits(nm);
      const pledges = await findQuotas(nm, true);
      const quota = await findQuotas(nm, false);
      html += watch.map(watchItem).join('');
      refs = refs.concat(watch.map(w => ['watch', w.id]));
      html += visitBlock(nm, visits, [['التعهدات', pledges.length, 'pledge'],
        ['الحصص', quota.length, 'quota'], ['التوصيات', watch.length, 'watch']]);
      html += resTitle(visits.length) + visits.map((v, i) => resultItem(v, i, visits.length, nm, rep, names)).join('');
      refs = refs.concat(visits.map(v => ['visit', v.id]));
    } else if (kd === 'visit'){
      const visits = await findVisits(nm);
      html += visitBlock(nm, visits) + resTitle(visits.length) +
        visits.map((v, i) => resultItem(v, i, visits.length, nm, rep, names)).join('');
      refs = visits.map(v => ['visit', v.id]);
    } else if (kd === 'pledge' || kd === 'quota'){
      const pledge = kd === 'pledge';
      const list = await findQuotas(nm, pledge);
      const what = pledge ? 'تعهّد' : 'حصة نفطية';
      html += list.length
        ? vCard('gold', pledge ? 'pledge' : 'quota', `وُجد ${list.length} ${what}`, `يطابق «${esc(nm)}» · اضغط أي بطاقة لفتحها`)
        : vCard('ok', 'ok', `لا يوجد ${what}`, `لا شيء يطابق «${esc(nm)}»`);
      html += list.map(quotaItem).join('');
      refs = list.map(q => ['quota', q.id]);
    } else {
      const list = await findWatches(nm);
      html += list.length
        ? vCard('bad', 'star', `عليه ${list.length} توصية متابعة`, `بحث «${esc(nm)}»`)
        : vCard('ok', 'ok', 'لا توصية متابعة', `لا شيء على «${esc(nm)}»`);
      html += list.map(watchItem).join('');
      refs = list.map(w => ['watch', w.id]);
    }
    $('#out').innerHTML = html;
    wire(refs);
    // عدّاد كل نوع في بحث «الكل» يفتح ذلك النوع وحده
    $$('#out .vCount[data-kd]').forEach(b => b.onclick = () => {
      kd = b.dataset.kd;
      $$('[data-g="kd"]').forEach(c => c.classList.toggle('on', c.dataset.k === kd));
      step2(); run();
    });
    stagger($$('#out > *'), 45, 20);
    await fillThumbs();
  };
  const search = async () => { document.activeElement?.blur?.(); await run(); if (named()) collapse(true); };

  onChips('kd', k => { kd = k; step2(); if (named()) run(); });
  onChips('rng', k => { rng = k; if (named()) run(); });
  $('#nm').oninput = step2;
  $('#go').onclick = search;
  $('#nm').onkeydown = e => { if (e.key === 'Enter') search(); };
  step2();
  void body;
}

/** يظلّل الكلمة المبحوث عنها أينما وردت، متجاهلاً الهمزات والتشكيل. */
function markQ(text, q){
  const t = String(text || ''), fold = c => ({'أ':'ا','إ':'ا','آ':'ا','ٱ':'ا','ة':'ه','ى':'ي','ی':'ي','ئ':'ي','ؤ':'و','ک':'ك'}[c] || T.westernDigits(c).toLowerCase());
  const isMark = c => /[\u064B-\u0652\u0670\u0640]/.test(c);
  const qq = [...q.trim()].filter(c => !isMark(c)).map(fold).join('');
  if (qq.length < 2 || !t) return esc(t);
  const idx = [], f = [];
  [...t].forEach((c, i) => { if (!isMark(c)) { f.push(fold(c)); idx.push(i); } });
  const fs = f.join(''), chars = [...t];
  const hit = new Array(chars.length).fill(false);
  for (let k = fs.indexOf(qq); k >= 0; k = fs.indexOf(qq, k + qq.length))
    for (let j = idx[k]; j <= idx[k + qq.length - 1]; j++) hit[j] = true;
  let out = '', open = false;
  chars.forEach((c, i) => {
    if (hit[i] && !open){ out += '<mark>'; open = true; }
    if (!hit[i] && open){ out += '</mark>'; open = false; }
    out += esc(c);
  });
  return out + (open ? '</mark>' : '');
}

/**
 * نتيجة بحث: صورة كبيرة، ورقم اللوحة بإطار لوحة، وكل تفصيل بعنوانه،
 * والكلمة المبحوث عنها مظلّلة. الضغط يفتح السجل كاملاً.
 */
function resultItem(v, i, n, q, rep = {}, names = {}){
  const sid = Number(v.source || 0), times = rep[v.plateKey] || 1;
  const row = (l, x) => x ? `<div class="vRow"><span>${l}</span><b>${markQ(x, q)}</b></div>` : '';
  return `<div class="item res${times > 1 ? ' rep' : ''}">
    <div class="rPh${Number(v.photo) ? '' : ' none'}" ${Number(v.photo) ? `data-ph="${Number(v.photo)}"` : ''}></div>
    <span class="rNum">${n > 1 ? `${i + 1} من ${n}` : 'نتيجة واحدة'}</span>
    ${times > 1 ? `<span class="rRep">⚠ متكررة ×${times}</span>` : ''}
    <div class="rBody">
      <div class="rTop"><span class="plate">${markQ(v.plate, q)}</span><span class="rAgo">${esc(T.ago(v.createdAt))}</span></div>
      ${row('السائق', v.driver)}
      ${row('المركبة', [v.color, v.carType, v.carModel].filter(Boolean).join(' · '))}
      ${row('الحمولة', [v.material, v.quantity && v.quantity + ' لتر'].filter(Boolean).join(' · '))}
      ${row('الوقت', T.dateTime(v.createdAt))}
      ${sid ? row('السيطرة', v.checkpoint) : ''}
      ${row('ملاحظات', v.notes)}
      <div class="rFoot"><span class="rSrc${sid ? ' recv' : ''}">${sid ? '📁 ' + esc(names[sid] || 'نسخة مستلمة') : '📱 نسختي'}</span>
        <span class="rMore">كل التفاصيل ‹</span></div>
    </div></div>`;
}

function visitItem(v, names){
  const sid = Number(v.source || 0);
  const from = (names && sid) ? `📁 ${names[sid] || 'نسخة مستلمة'}` : '';
  return `<div class="item"><div class="stripe"
      style="background:${sid ? 'var(--tile-data)' : 'var(--primary)'}"></div><div class="body">
    <div class="hd"><span class="plate">${esc(v.plate)}</span>
      <span class="nm" style="margin-inline-start:8px">${esc(v.driver || '')}</span></div>
    <div class="txt">${esc([v.color, v.carType, v.material, v.quantity && v.quantity + ' لتر']
      .filter(Boolean).join(' • '))}</div>
    <div class="meta">${esc(T.dateTime(v.createdAt))}${v.officer ? ' • ' + esc(v.officer) : ''}${from ? ' • ' + esc(from) : ''}</div>
  </div></div>`;
}

/* ===================== سجل العجلات ===================== */
async function historyScreen(only = 0){
  const names = await DB.datasetNames();
  const body = screen(only ? `سجلات ${names[only] || 'النسخة'}` : 'سجل العجلات', `
    <div class="card filters">
      <div class="step">المدة</div>
      ${chipRow('rng',[['all','السجل الكامل'],['today','اليوم'],['day','يوم محدّد']],'all')}
      <div id="srcRow"></div>
      <button class="btn sm grey" id="calBtn">📅 التقويم</button>
      <div id="calBox" style="display:none"></div>
    </div>
    <div class="count" id="cnt"></div>
    <div id="list"></div>`, 'var(--tile-history)', only ? '' : 'hist');
  let rng = 'all', picked = null, cal = new Date(), src = 'all';
  // من قائمة نسخة مستلمة: سجلات تلك النسخة وحدها
  const all = only ? (await DB.visits()).filter(v => Number(v.source || 0) === only) : await DB.visits();
  const hasReceived = !only && all.some(v => Number(v.source || 0) > 0);
  if (hasReceived){
    $('#srcRow').innerHTML = '<div class="fsep"></div><div class="step">المصدر</div>' +
      chipRow('src', [['all','الكل'],['mine','نسختي'],['received','النسخ المستلمة']],'all');
  }

  const refresh = () => {
    let list = all;
    if (src === 'mine') list = list.filter(v => !Number(v.source || 0));
    if (src === 'received') list = list.filter(v => Number(v.source || 0) > 0);
    if (rng === 'today') list = list.filter(v => v.createdAt >= T.startOfDay());
    if (rng === 'day' && picked){
      const s = T.startOfDay(picked), e = s + 86400000;
      list = list.filter(v => v.createdAt >= s && v.createdAt < e);
    }
    $('#cnt').textContent = (rng === 'day' && picked ? `يوم ${T.dateOnly(picked)} — ` : '') +
      `عدد السجلات: ${list.length}`;
    $('#list').innerHTML = list.length ? list.map(v => visitItem(v, names)).join('')
      : '<div class="empty">لا توجد عجلات في هذه المدة.<br>غيّر المدة أو المصدر من الأعلى، أو ابحث من «بحث شامل».</div>';
    $$('#list .item').forEach((el,i) => el.onclick = () => go(detailScreen, list[i].id));
  };

  const drawCal = () => {
    const y = cal.getFullYear(), m = cal.getMonth();
    const first = new Date(y, m, 1), days = new Date(y, m+1, 0).getDate();
    const have = new Set(all.map(v => T.startOfDay(v.createdAt)));
    let cells = '', wd = first.getDay();
    for (let i = 0; i < wd; i++) cells += '<td></td>';
    for (let d = 1; d <= days; d++){
      const ts = new Date(y, m, d).getTime();
      const cls = [have.has(ts) ? 'has' : '', picked === ts ? 'sel' : ''].filter(Boolean).join(' ');
      cells += `<td><button class="${cls}" data-ts="${ts}" ${ts > Date.now() ? 'disabled' : ''}>${d}</button></td>`;
      if ((wd + d) % 7 === 0) cells += '</tr><tr>';
    }
    $('#calBox').innerHTML = `<div class="cal">
      <div class="ch"><button id="pm">›</button><span>${T.MONTHS[m]} ${y}</span><button id="nm">‹</button></div>
      <table><thead><tr>${['ح','ن','ث','ر','خ','ج','س'].map(d => `<th>${d}</th>`).join('')}</tr></thead>
      <tbody><tr>${cells}</tr></tbody></table></div>`;
    $('#pm').onclick = () => { cal = new Date(y, m-1, 1); drawCal(); };
    $('#nm').onclick = () => { cal = new Date(y, m+1, 1); drawCal(); };
    $$('#calBox td button').forEach(b => b.onclick = () => {
      picked = +b.dataset.ts; rng = 'day';
      $$('#rng .chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.k === 'day'));
      drawCal(); refresh();
    });
  };

  onChips('rng', k => {
    rng = k;
    if (k === 'day' && !picked){ $('#calBox').style.display = ''; drawCal(); }
    refresh();
  });
  $('#calBtn').onclick = () => {
    const box = $('#calBox'); const show = box.style.display === 'none';
    box.style.display = show ? '' : 'none';
    $('#calBtn').textContent = show ? 'إخفاء التقويم' : '📅 التقويم';
    if (show) drawCal();
  };
  if (hasReceived) onChips('src', k => { src = k; refresh(); });
  refresh();
  void body;
}

async function detailScreen(id){
  const v = await DB.get('visits', id);
  if (!v) return back();
  const blob = v.photo ? await DB.photo(v.photo) : null;
  const url = blob ? URL.createObjectURL(blob) : null;
  const same = (await DB.visits()).filter(x => x.plateKey === v.plateKey);
  const body = screen('تفاصيل السجل', `
    ${url ? `<div class="photo"><img src="${url}" alt="صورة" /></div>` : ''}
    <div class="card" style="text-align:center">
      <div class="plate" style="font-size:1.4em">${esc(v.plate)}</div>
      <div style="margin-top:8px;color:var(--muted)">${esc(T.dateTime(v.createdAt))}</div>
    </div>
    <div class="card">
      <div><b>السائق:</b> ${esc(v.driver || '—')}</div>
      <div><b>اللون:</b> ${esc(v.color || '—')}</div>
      <div><b>نوع العجلة:</b> ${esc(v.carType || '—')}</div>
      <div><b>الموديل:</b> ${esc(v.carModel || '—')}</div>
      <div><b>المادة:</b> ${esc(v.material || '—')}</div>
      <div><b>الكمية:</b> ${esc(v.quantity || '—')}</div>
      <div><b>المنتسب:</b> ${esc(v.officer || '—')}</div>
      <div><b>السيطرة:</b> ${esc(v.checkpoint || '—')}</div>
      ${v.notes ? `<hr class="sep"><div>${esc(v.notes)}</div>` : ''}
    </div>
    <div class="note grey">عدد مرات مرور هذه اللوحة: <b>${same.length}</b></div>
    <button class="btn watch" id="toWatch" style="margin-bottom:10px">⭐ إضافة إلى المتابعة</button>
    <button class="btn red" id="del">حذف السجل</button>`);
  $('#toWatch').onclick = () => go(watchEditScreen, null,
    {number: v.number, extra: v.code ? `${v.code} ${v.letter}` : v.gov, driver: v.driver,
     color: v.color, carType: v.carType});
  $('#del').onclick = async () => {
    if (await confirmBox('حذف السجل', `${v.plate}\n${v.driver || ''}`)){
      await DB.del('visits', id); toast('تم الحذف'); back();
    }
  };
  void body;
}

/* ===================== قائمة المتابعة ===================== */
/** بطاقة توصية متابعة — تُستعمل في قائمتها وفي الفحص الشامل. */
function watchItem(w){
  const pc = p => p === 1 ? 'var(--danger)' : p === 2 ? 'var(--watch)' : 'var(--primary)';
  const pl = p => p === 1 ? 'عالية' : p === 2 ? 'متوسطة' : 'عادية';
  return `<div class="item"><div class="stripe" style="background:${pc(w.priority)}"></div><div class="body">
    <div class="hd">${w.number ? `<span class="plate">${esc([w.number, w.extra].filter(Boolean).join(' '))}</span>` : ''}
      <span class="nm">${esc(w.driver || '')}</span>
      <span class="badge" style="background:${pc(w.priority)}">أهمية ${pl(w.priority)}</span></div>
    <div class="txt">⭐ ${esc(w.reason)}</div>
    <div class="meta">${esc(T.dateOnly(w.createdAt))}${w.addedBy ? ' • الموصي: ' + esc(w.addedBy) : ''}</div>
  </div></div>`;
}

async function watchScreen(){
  const body = screen('قائمة المتابعة والتوصيات', `
    <div class="note orange">المركبات المطلوب التركيز عليها. عند فحص أي عجلة يطابق رقمها أو اسم سائقها توصية هنا، يظهر تنبيه مع نص التوصية.</div>
    <div class="count" id="cnt"></div>
    <div id="list"></div>
    <button class="btn watch" id="add" style="margin-top:12px">+ إضافة توصية</button>`, 'var(--watch-red)');
  const draw = async () => {
    const list = await DB.watches();
    $('#cnt').textContent = `عدد التوصيات: ${list.length}`;
    $('#list').innerHTML = list.length ? list.map(watchItem).join('')
      : '<div class="empty">لا توجد توصيات بعد.\nاضغط «إضافة توصية» لإضافة مركبة يجب التركيز عليها.</div>';
    $$('#list .item').forEach((el,i) => el.onclick = () => go(watchEditScreen, list[i].id));
  };
  $('#add').onclick = () => go(watchEditScreen, null);
  await draw();
  void body;
}

async function watchEditScreen(id, pre = {}){
  const w = id ? await DB.get('watch', id) : null;
  const d = w || pre;
  const officer = await DB.meta('lastOfficer','');
  screen(w ? 'تعديل التوصية' : 'إضافة توصية متابعة', `
    <div class="sec">المركبة</div>
    <div class="hint">اكتب رقم اللوحة أو اسم السائق (أحدهما على الأقل)</div>
    <div class="row g2">
      <div class="w12">${field('رقم العجلة','number',{mode:'numeric', value: d.number || ''})}</div>
      <div>${field('المحافظة/الحرف','extra',{value: d.extra || ''})}</div>
    </div>
    ${field('اسم السائق','driver',{value: d.driver || ''})}
    <div class="row">
      <div>${picker('اللون','color',COLORS, d.color || '')}</div>
      <div>${picker('نوع العجلة','carType',CAR_TYPES, d.carType || '')}</div>
    </div>
    <div class="sec">التوصية</div>
    ${field('سبب المتابعة والإجراء المطلوب *','reason',
      {area:true, value: d.reason || '', hint:'مثال: يهرّب كاز بخزان إضافي — تفتيش دقيق وإبلاغ الضابط'})}
    <div class="sec">درجة الأهمية</div>
    ${chipRow('pr',[['1','عالية'],['2','متوسطة'],['3','عادية']], String(d.priority || 1))}
    ${field('الموصي (اسم المنتسب أو الجهة)','by',{value: d.addedBy || officer})}
    <div class="err" id="err"></div>
    <div class="row" style="margin-top:10px">
      ${w ? '<button class="btn red" id="del">حذف</button>' : ''}
      <button class="btn watch" id="save" style="flex:2">حفظ التوصية</button>
    </div>`, 'var(--watch-red)');
  await wirePicker('color','colors',COLORS);
  await wirePicker('carType','car_types',CAR_TYPES);
  onChips('pr', () => {});
  $('#save').onclick = async () => {
    const number = T.digits(val('number')), driver = val('driver'), reason = val('reason');
    if (number.length < 3 && T.name(driver).length < 3){
      $('#err').textContent = 'اكتب رقم العجلة (3 أرقام فأكثر) أو اسم السائق'; return; }
    if (!reason){ $('#err').textContent = 'اكتب سبب المتابعة'; return; }
    await DB.addWatch({
      id: w ? w.id : undefined, number, extra: val('extra'), driver,
      color: val('color'), carType: val('carType'), reason,
      priority: +chipVal('pr'), addedBy: val('by'),
      createdAt: w ? w.createdAt : Date.now(),
    });
    toast('تم حفظ التوصية ⭐'); back();
  };
  $('#del')?.addEventListener('click', async () => {
    if (await confirmBox('حذف التوصية', `${w.driver || ''} ${w.number || ''}\n${w.reason}`)){
      await DB.del('watch', w.id); toast('تم الحذف'); back();
    }
  });
}

/* ===================== الحصص النفطية والتعهدات ===================== */
const QKIND = {1:'حصة نفطية', 2:'تعهّد مصوّر', 3:'تعهّد مكتوب'};

/** نصّ التعهّد كما طلبه الآمر حرفياً. لا يُعدّل. */
const PLEDGE_TEXT = 'إني المرفقة صورتي اعلاه اتعهد بعدم المتاجرة بالمشتقات النفطية ' +
  'وبيعها بالأسواق السوداء وخلاف ذلك اتحمل كافة التبعات القانونية';

const qPlate = q => q.number
  ? T.platePretty(q.kind2 || 'new', q.number, q.letter || '', q.code || '', q.gov || '')
  : '';

/** بطاقة سجل حصة أو تعهّد — تُستعمل في قائمتها وفي الفحص الشامل. */
function quotaItem(q){
  const kind = Number(q.kind || 1);
  const col = kind > 1 ? 'var(--pledge)' : 'var(--quota)';
  const stuff = [q.material, q.amount && 'الكمية: ' + q.amount].filter(Boolean).join('  •  ');
  const route = q.station && q.destination ? `${q.station}  ←  ${q.destination}`
    : q.station || (q.destination ? 'إلى: ' + q.destination : '');
  const rest = [q.notes, q.docNumber && 'كتاب رقم: ' + q.docNumber].filter(Boolean).join('\n');
  const shots = [q.idPhoto && (kind === 3 ? 'صورة المتعهّد' : 'الهوية'),
    q.proofPhoto && (kind > 1 ? 'ورقة التعهّد' : 'إثبات الحصة')].filter(Boolean);
  const line = [q.receivedAt && '📅 ' + T.dateOnly(q.receivedAt).split(' ').pop(),
    shots.length && '📎 ' + shots.join(' + ')].filter(Boolean).join('   ');
  const plate = qPlate(q);
  const ph = q.idPhoto || q.proofPhoto || 0;
  return `<div class="item"><div class="stripe" style="background:${col}"></div><div class="body">
    <div class="hd"><span class="nm">${esc(q.holder)}</span>
      <span class="badge" style="background:${col}">${QKIND[kind] || QKIND[1]}</span></div>
    ${plate || stuff ? `<div class="qrow">
      ${plate ? `<span class="plate">${esc(plate)}</span>` : ''}
      ${stuff ? `<span class="qstuff" style="color:${col}">${esc(stuff)}</span>` : ''}</div>` : ''}
    ${route ? `<div class="txt" style="color:#263238">${esc(route)}</div>` : ''}
    ${rest ? `<div class="txt">${esc(rest)}</div>` : ''}
    <div style="margin-top:6px;font-weight:800;font-size:.86em;color:${shots.length ? 'var(--ok)' : 'var(--muted)'}">
      ${esc(line || 'بلا صور ولا تاريخ')}</div>
    <div class="meta">${esc(T.dateOnly(q.createdAt))}${q.addedBy ? ' • سجّلها: ' + esc(q.addedBy) : ''}</div>
  </div>${ph ? `<div class="qthumb" data-ph="${ph}"></div>` : ''}</div>`;
}

/** يملأ الصور المصغّرة بعد رسم البطاقات: قراءتها من المخزن غير فورية. */
async function fillThumbs(){
  for (const el of $$('[data-ph]')){
    const b = await DB.photo(Number(el.dataset.ph));
    if (b) el.innerHTML = `<img src="${URL.createObjectURL(b)}" alt="" />`;
    el.removeAttribute('data-ph');
  }
}

/**
 * قائمة الحصص والتعهدات. الدخول من بطاقة «الحصص النفطية» أو
 * «التعهدات» يفتحها على نوعها وحده، فلا يبحث المنتسب عمّا لا يخصّه.
 */
async function quotaScreen(focus = 0){
  const all = await DB.quotas();
  const nQ = all.filter(q => Number(q.kind || 1) === 1).length;
  const nP = all.length - nQ;
  const only = Number(focus) || 0;
  const body = screen(
    only === 1 ? 'الحصص النفطية' : only === 2 ? 'التعهدات' : 'الحصص النفطية والتعهدات', `
    <div class="stats plain">
      ${only !== 2 ? `<div class="stat" style="background:var(--quota)">
        <b style="color:#fff">${nQ}</b><span style="color:#B2DFDB">حصة نفطية</span></div>` : ''}
      ${only !== 1 ? `<div class="stat" style="background:var(--pledge)">
        <b style="color:#fff">${nP}</b><span style="color:#D6E6F3">تعهّد</span></div>` : ''}
    </div>
    <div class="sec">${only === 1 ? 'تسجيل حصة نفطية جديدة'
                      : only === 2 ? 'تسجيل تعهّد جديد' : 'تسجيل جديد'}</div>
    <div class="acts">
      ${only !== 2 ? `<button class="act quota" id="add">${ICO.quota}<span>حصة نفطية</span></button>` : ''}
      ${only !== 1 ? `<button class="act pledge" id="addShot">${ICO.cam}<span>رفع تعهّد مصوّر</span></button>
      <button class="act pledge" id="addWrite">${ICO.pledge}<span>كتابة تعهّد</span></button>` : ''}
    </div>
    ${only ? '' : chipRow('kd',[['0','الكل'],['1','الحصص النفطية'],['2','التعهدات']],'0')}
    <div class="count" id="cnt"></div>
    <div id="list"></div>`, only === 2 ? 'var(--pledge)' : 'var(--quota)');
  let kd = String(only);
  const draw = async () => {
    let list = await DB.quotas();
    if (kd === '1') list = list.filter(q => Number(q.kind || 1) === 1);
    else if (kd === '2') list = list.filter(q => Number(q.kind || 1) > 1);
    const pledges = list.filter(q => Number(q.kind || 1) > 1).length;
    $('#cnt').textContent = list.length
      ? `عدد السجلات: ${list.length}` + (pledges ? ` • تعهدات: ${pledges}` : '') : '';
    $('#list').innerHTML = list.length ? list.map(quotaItem).join('')
      : '<div class="empty">لا توجد سجلات بعد.\nاختر من الأعلى ما تريد تسجيله.</div>';
    $$('#list .item').forEach((el,i) => el.onclick = () => go(quotaEditScreen, list[i].id));
    await fillThumbs();
  };
  if (!only) onChips('kd', k => { kd = k; draw(); });
  if ($('#add')) $('#add').onclick = () => go(quotaEditScreen, {kind:1});
  if ($('#addShot')) $('#addShot').onclick = () => go(quotaEditScreen, {kind:2});
  if ($('#addWrite')) $('#addWrite').onclick = () => go(quotaEditScreen, {kind:3});
  await draw();
}

/**
 * إضافة أو تعديل. [arg] إما معرّف سجل قائم، أو {kind} للنوع الجديد:
 * حصة نفطية، أو تعهّد مصوّر يُرفع، أو تعهّد يُكتب هنا ويُطبع بورقة A4.
 */
async function quotaEditScreen(arg){
  const id = (arg && typeof arg === 'object') ? null : arg;
  const q = id ? await DB.get('quota', id) : null;
  const d = q || {};
  const kind = Number(q ? (q.kind || 1) : (arg && arg.kind) || 1);
  const quota = kind === 1, written = kind === 3;
  const officer = await DB.meta('lastOfficer','');
  const dv = ms => ms ? new Date(ms - new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,10) : '';
  const col = quota ? 'var(--quota)' : 'var(--pledge)';

  const what = quota
    ? 'سجّل الحصة النفطية: صاحبها، هويته، إثبات حصته، تاريخ الاستلام، المحطة، وإلى أين تذهب، ورقم العجلة.'
    : written
      ? 'اكتب معلومات المتعهّد وصوّره، ثم اطبع التعهّد بورقة A4 ليوقّع عليها.'
      : 'ارفع صورة ورقة التعهّد الموقّعة، مع صورة هوية المتعهّد ورقم عجلته.';
  const slot = (key, title, hint) => `
    <div class="card" style="margin-top:8px;border:2px solid ${col}">
      <b>${title}</b>
      <div class="photo" id="ph_${key}" style="margin-top:8px">
        <div class="ph">${hint}</div></div>
      <input type="file" id="cam_${key}" accept="image/*" capture="environment" hidden />
      <input type="file" id="gal_${key}" accept="image/*" hidden />
      <div class="row" style="margin-top:8px">
        <button class="btn sm" id="bc_${key}">📷 تصوير</button>
        <button class="btn sm grey" id="bg_${key}">🖼️ ألبوم</button>
        <button class="btn sm red" id="bd_${key}" style="display:none">حذف</button>
      </div>
    </div>`;

  screen(q ? 'تعديل ' + (QKIND[kind] || '') : (quota ? 'حصة نفطية جديدة' : written ? 'كتابة تعهّد' : 'رفع تعهّد مصوّر'), `
    <div class="note teal">${what}</div>
    <div class="sec">${quota ? 'اسم صاحب الحصة' : 'اسم المتعهّد'}</div>
    ${field('الاسم الثلاثي *','holder',{value: d.holder || ''})}

    <div class="sec">الصور</div>
    ${slot('id', written ? 'صورة المتعهّد *' : 'نسخة من الهوية',
       written ? 'هذه الصورة تُطبع في أعلى ورقة التعهّد فوق النصّ'
               : 'اضغط لتصوير الهوية أو اختيارها من الألبوم')}
    ${written ? '' : slot('proof', quota ? 'إثبات الحصة' : 'صورة ورقة التعهّد *',
       quota ? 'صوّر ورقة إثبات الحصة أو اخترها من الألبوم'
             : 'صوّر ورقة التعهّد الموقّعة بخطّ المتعهّد')}

    <div class="sec">${quota ? 'تاريخ الاستلام' : 'تاريخ التعهّد'}</div>
    ${field('التاريخ','got',{type:'date', value: dv(d.receivedAt)})}
    ${quota ? `<div class="sec">المحطة والجهة</div>
      ${field('اسم المحطة أو المكان','station',{value: d.station || ''})}
      ${field('إلى أين تذهب','dest',{value: d.destination || ''})}`
     : field('المكان', 'station', {value: d.station || ''})}

    <div class="sec">المادة والكمية</div>
    <div class="row">
      <div>${picker('نوع المادة','material',MATERIALS, d.material || '')}</div>
      <div>${field('الكمية (لتر)','amount',{value: d.amount || ''})}</div>
    </div>

    <div class="sec">رقم العجلة</div>
    ${chipRow('kind', [['new','لوحة جديدة'],['old','لوحة قديمة']], d.kind2 === 'old' ? 'old' : 'new')}
    <div id="plateNew">
      <div class="row g2">
        <div class="w12">${field('رقم العجلة','number',{mode:'numeric', ph:'12345',
          value: d.kind2 === 'old' ? '' : (d.number || '')})}</div>
        <div>${field('رمز المحافظة','code',{mode:'numeric', ph:'11', value: d.code || ''})}</div>
        <div>${field('الحرف','letter',{ph:'A', value: d.kind2 === 'old' ? '' : (d.letter || '')})}</div>
      </div>
      <div class="hint" id="govHint"></div>
    </div>
    <div id="plateOld" style="display:none">
      <div class="row g2">
        <div class="w12">${field('رقم العجلة','numberO',{mode:'numeric', ph:'12345',
          value: d.kind2 === 'old' ? (d.number || '') : ''})}</div>
        <div>${field('الحرف','letterO',{ph:'أ', value: d.kind2 === 'old' ? (d.letter || '') : ''})}</div>
      </div>
      ${picker('المحافظة','govO',GOVS, d.kind2 === 'old' ? (d.gov || '') : '')}
    </div>
    <div class="card" style="text-align:center;padding:10px">
      <div style="font-size:.8em;color:var(--muted)">اللوحة كما ستُحفظ</div>
      <div class="plate" id="prev" style="margin-top:6px">—</div>
    </div>

    ${written ? `<div class="card" style="margin-top:14px;background:#FFFDE7;border:2px solid var(--pledge)">
      <div style="text-align:center;font-size:1.4em;font-weight:900">تعهّد</div>
      <div style="margin-top:10px;line-height:1.9">${esc(PLEDGE_TEXT)}</div>
      <div class="hint" style="margin-top:10px">هذا هو النص الذي يُطبع بورقة A4 مع صورة المتعهّد والمعلومات أعلاه.</div>
    </div>` : ''}

    <div class="sec">ملاحظات واسم المنتسب</div>
    ${field('تفاصيل إضافية','notes',{area:true, value: d.notes || ''})}
    ${field('اسم المنتسب','by',{value: d.addedBy || officer})}
    ${d.docNumber ? `<div class="hint">من تسجيل سابق: كتاب رقم ${esc(d.docNumber)}</div>` : ''}
    <div class="err" id="err"></div>
    ${written ? '<button class="btn pledge" id="print" style="margin-top:10px">حفظ وطباعة التعهّد A4</button>' : ''}
    <div class="row" style="margin-top:10px">
      ${q ? '<button class="btn red" id="del">حذف</button>' : ''}
      <button class="btn quota" id="save" style="flex:2">${written ? 'حفظ بلا طباعة' : 'حفظ'}</button>
    </div>`, col);

  await wirePicker('material','materials',MATERIALS);
  await wirePicker('govO','governorates',GOVS);

  /* ---- اللوحة بنظام فحص العجلات نفسه ---- */
  let pk = d.kind2 === 'old' ? 'old' : 'new';
  const preview = () => {
    $('#prev').textContent = (pk === 'new'
      ? T.platePretty('new', val('number'), val('letter'), val('code'), '')
      : T.platePretty('old', val('numberO'), val('letterO'), '', val('govO'))) || '—';
    const g = T.govForCode(val('code'));
    $('#govHint').textContent = pk === 'new' && g ? `رمز ${val('code')} = ${g}` : '';
  };
  onChips('kind', k => {
    pk = k;
    $('#plateNew').style.display = k === 'new' ? '' : 'none';
    $('#plateOld').style.display = k === 'old' ? '' : 'none';
    preview();
  });
  if (pk === 'old'){ $('#plateNew').style.display = 'none'; $('#plateOld').style.display = ''; }
  ['number','letter','code','numberO','letterO','govO'].forEach(k => {
    const el = $('#' + k); if (el) el.oninput = el.onchange = preview;
  });
  preview();

  /* ---- الصورتان ---- */
  const shots = {id: null, proof: null};       // Blob جديد، أو undefined = بلا تغيير
  const kept = {id: d.idPhoto || 0, proof: d.proofPhoto || 0};
  const wireSlot = async key => {
    const box = $('#ph_' + key);
    if (!box) return;
    const show = blob => {
      shots[key] = blob;
      const url = URL.createObjectURL(blob);
      box.innerHTML = `<img src="${url}" alt="صورة" />`;
      $('#bd_' + key).style.display = '';
    };
    if (kept[key]){
      const b = await DB.photo(kept[key]);
      if (b){
        box.innerHTML = `<img src="${URL.createObjectURL(b)}" alt="صورة" />`;
        $('#bd_' + key).style.display = '';
      }
    }
    const take = async f => { if (f) show(await shrinkImage(f, 1600, 0.88)); };
    $('#cam_' + key).onchange = e => take(e.target.files[0]);
    $('#gal_' + key).onchange = e => take(e.target.files[0]);
    $('#bc_' + key).onclick = () => $('#cam_' + key).click();
    $('#bg_' + key).onclick = () => $('#gal_' + key).click();
    box.onclick = () => { if (shots[key]) zoomPhoto(shots[key]); else $('#cam_' + key).click(); };
    $('#bd_' + key).onclick = () => {
      shots[key] = null; kept[key] = 0;
      box.innerHTML = '<div class="ph">بلا صورة — اضغط للتصوير</div>';
      $('#bd_' + key).style.display = 'none';
    };
  };
  await wireSlot('id'); await wireSlot('proof');

  const store = async () => {
    const holder = val('holder');
    if (holder.length < 2){ $('#err').textContent = quota ? 'اكتب اسم صاحب الحصة' : 'اكتب اسم المتعهّد'; return null; }
    if (kind === 2 && !shots.proof && !kept.proof){
      $('#err').textContent = 'ارفع صورة ورقة التعهّد'; return null; }
    if (written && !shots.id && !kept.id){
      $('#err').textContent = 'صوّر المتعهّد: صورته تُطبع في أعلى الورقة'; return null; }
    const idPhoto = shots.id ? await DB.putPhoto(shots.id) : kept.id;
    const proofPhoto = shots.proof ? await DB.putPhoto(shots.proof) : kept.proof;
    const rec = {
      id: q ? q.id : undefined, kind, holder,
      kind2: pk,
      number: pk === 'new' ? val('number') : val('numberO'),
      letter: pk === 'new' ? val('letter') : val('letterO'),
      code: pk === 'new' ? val('code') : '',
      gov: pk === 'new' ? (T.govForCode(val('code')) || '') : val('govO'),
      extra: '',
      idPhoto, proofPhoto,
      receivedAt: val('got') ? new Date(val('got')).getTime() : 0,
      station: val('station'), destination: quota ? val('dest') : '',
      material: val('material'), amount: val('amount'),
      notes: val('notes'), addedBy: val('by'),
      createdAt: q ? q.createdAt : Date.now(),
      // رقم الكتاب لم يعد يُدخَل، وما سُجّل منه سابقاً يبقى كما هو
      docNumber: d.docNumber || '',
    };
    const saved = await DB.addQuota(rec);
    if (val('by')) await DB.setMeta('lastOfficer', val('by'));
    return q ? q.id : saved;
  };

  $('#save').onclick = async () => {
    const saved = await store();
    if (saved === null) return;
    toast('تم الحفظ'); back();
  };
  $('#print')?.addEventListener('click', async () => {
    const saved = await store();
    if (saved === null) return;
    toast('تم الحفظ');
    replaceScreen(pledgePrintScreen, saved);
  });
  $('#del')?.addEventListener('click', async () => {
    if (await confirmBox('حذف السجل', `${QKIND[kind]} — ${q.holder}`)){
      await DB.del('quota', q.id); toast('تم الحذف'); back();
    }
  });
}

/**
 * ورقة التعهّد A4: في أعلاها «تعهّد»، ثم صورة المتعهّد، ثم نصّ التعهّد
 * كما هو، ثم المعلومات المسجّلة، وفي أسفلها مكان التوقيعين.
 */
async function pledgePrintScreen(id){
  const q = await DB.get('quota', id);
  const cp = await DB.meta('checkpoint','');
  screen('ورقة التعهّد', `
    <div class="note grey noprint">
      <b>كيف تحفظها PDF على الآيفون:</b><br>
      اضغط «طباعة / حفظ PDF» ← تظهر معاينة الطباعة ← اضغط زر المشاركة ⬆ في أعلاها
      ← اختر <b>«حفظ في الملفات»</b>. وفي الأندرويد: اختر «حفظ بصيغة PDF» من قائمة الطابعة.
    </div>
    <button class="btn sm noprint" id="prt" style="margin-bottom:12px">🖨️ طباعة / حفظ PDF</button>
    <div id="pg" class="report"></div>`, 'var(--pledge)');

  let img = '';
  if (q && q.idPhoto){
    const b = await DB.photo(q.idPhoto);
    if (b) img = `<img class="pimg" src="${URL.createObjectURL(b)}" alt="صورة المتعهّد" />`;
  }
  const plate = qPlate(q || {});
  const rows = [
    ['اسم المتعهّد', q.holder || '—'],
    plate && ['رقم العجلة', plate],
    plate && ['نوع اللوحة', q.kind2 === 'old' ? 'قديمة' : 'جديدة'],
    q.material && ['نوع المادة', q.material],
    q.amount && ['الكمية', q.amount],
    q.station && ['المحطة أو المكان', q.station],
    q.destination && ['إلى أين يذهب', q.destination],
    q.receivedAt && ['تاريخ الاستلام', T.dateOnly(q.receivedAt)],
    q.notes && ['ملاحظات', q.notes],
    ['اسم المنتسب', q.addedBy || '—'],
  ].filter(Boolean);

  $('#pg').innerHTML = `
    <div class="pA4">
      <div class="phead"><span>سيطرة ${esc(cp)}</span><span>${esc(T.dateTime(Date.now()))}</span></div>
      <div class="ptitle">تعهّد</div>
      <div class="pphoto">${img || '<div class="pnoimg">لا توجد صورة</div>'}
        <div class="pcap">صورة المتعهّد</div></div>
      <div class="ptext">${esc(PLEDGE_TEXT)}</div>
      <div class="prows">${rows.map(([k,v]) =>
        `<div><b>${esc(k)}:</b> <bdi>${esc(v)}</bdi></div>`).join('')}</div>
      <div class="psign"><div>توقيع المتعهّد وبصمته</div><div>توقيع المنتسب</div></div>
    </div>`;
  $('#prt').onclick = () => window.print();
}

/* ===================== الإعدادات ===================== */
/* ===================== الإعدادات: قائمة تفتح كل صفحة ===================== */

/** صفحات الإعدادات: المفتاح، العنوان، الأيقونة، لون الأيقونة، والمجموعة. */
const SETTINGS = [
  {k:'security', t:'الأمان والتشفير',   i:'shield', c:'#2D6A4F', g:'الأمان'},
  {k:'alert',    t:'التنبيه',           i:'bell',   c:'#A23B3B', g:'التطبيق'},
  {k:'font',     t:'المظهر والخط',      i:'font',   c:'#2F5D8A', g:'التطبيق'},
  {k:'photos',   t:'مساحة الصور',       i:'image',  c:'#6A4C93', g:'التطبيق'},
  {k:'about',    t:'عن التطبيق',        i:'info',   c:'#4A5A54', g:'حول'},
];
const VERSION = '2.40';
const FONT_SIZES = [['0.9','صغير'],['1','عادي'],['1.15','كبير'],['1.3','كبير جداً']];

async function settingsScreen(){
  const cp = await DB.meta('checkpoint','');
  const seq = await sequenceOf(DB.meta);
  const rec = await hasRecovery(DB.meta);
  const st = await Reg.state(DB.meta);
  const bioOn = await Bio.enabled(DB.meta);
  const wipeOn = await DB.meta('wipeOnFails', false);
  const plain = await DB.plainCount();
  const sound = await DB.meta('alarmSound', true);
  const fs = String(await DB.meta('fontScale', 1));
  const use = await DB.photoUsage();
  const subs = {
    security: [plain ? 'بعض البيانات غير مشفّرة ⚠️' : 'البيانات مشفّرة',
      bioOn ? 'البصمة مفعّلة' : 'البصمة متوقفة', wipeOn ? 'المسح التلقائي مفعّل' : ''].filter(Boolean).join(' · '),
    alert: sound ? 'صوت الإنذار يعمل' : 'صوت الإنذار متوقف · إنذار مرئي',
    font: 'حجم الخط: ' + (FONT_SIZES.find(f => f[0] === fs)?.[1] || 'عادي'),
    photos: `${use.count} صورة محفوظة`,
    about: `الإصدار ${VERSION} · سياسة الاستخدام`,
  };
  const row = s => `<button class="mRow" data-p="${s.k}">
      <span class="mIco" style="background:${s.c}">${ICO[s.k === 'security' && plain ? 'warn' : s.i]}</span>
      <span class="mTxt"><b>${s.t}</b><small>${esc(subs[s.k])}</small></span>
      <span class="chev">${ICO.chev}</span></button>`;
  const groups = [...new Set(SETTINGS.map(s => s.g))];
  const state = st === 'current'
    ? `سيطرة معتمدة ✅ رمزها يحدّده المطوّر${rec ? '<br>رمز الاسترجاع جاهز' : ''}`
    : st === 'renew' ? '⚠️ تغيّر رمز السيطرة — اضغط لإدخال الرمز الجديد'
    : st === 'nofile' ? '⚠️ لم يُستورد ملف تهيئة السيطرة — اضغط لاستيراده'
    : '⚠️ لم تُفعَّل برمز المطوّر بعد — اضغط للتفعيل';
  const body = screen('الإعدادات', `
    <button class="profile${st === 'current' ? '' : ' warn'}" id="prof" aria-label="بطاقة السيطرة وملف التهيئة">
      <span class="pRadar"><span class="sweep"></span><span class="pring"></span>${ICO.shield}</span>
      <span class="pTxt"><span class="pName">${esc(cp)}</span>
        <span class="pSeq">${seq ? `تسلسل السيطرة&nbsp; ${seq}` : 'التسلسل غير محدّد'}</span>
        <span class="pState">${state}</span></span>
    </button>
    ${groups.map(g => `<div class="mLbl">${g}</div>
      <div class="mGroup">${SETTINGS.filter(s => s.g === g).map(row).join('')}</div>`).join('')}
    ${CREDIT}`);
  const prof = body.querySelector('#prof');
  // سيطرة مُعدّة: النقر يستورد ملف التهيئة (أول مرة، أو ملفاً أحدث بعد تغيير الرمز)
  prof.onclick = () => (st === 'current' || st === 'nofile') ? (pop(prof.querySelector('.pRadar')), importSetupForBound())
    : go(setupScreen, st);
  body.querySelectorAll('[data-p]').forEach(b => b.onclick = () => go(settingsPage, b.dataset.p));
  stagger(body.children, 45);
  stagger(body.querySelectorAll('.mIco'), 40, 160);
}

const CREDIT = `<div class="credit">تم صنع التطبيق وتطويره بواسطة<br>
  <b>شرطي أول احمد محمد سعيد</b><br>شعبة استخبارات شرطة الطاقة — اللواء الأول</div>`;

/** صفحة واحدة من الإعدادات. */
async function settingsPage(k){
  const s = SETTINGS.find(x => x.k === k) || SETTINGS[0];
  const html = await PAGES[s.k].html();
  const body = screen(s.t, html);
  await PAGES[s.k].wire?.(body);
  stagger(body.children, 60, 120);
}

const toggleCard = (id, title, note, on, o = {}) => `<div class="card swc">
  ${o.icon ? `<span class="swi">${ICO[o.icon]}</span>` : ''}
  <div style="flex:1"><b ${o.red ? 'style="color:var(--watch-red)"' : ''}>${title}</b>
    <div class="hint" ${o.noteId ? `id="${o.noteId}"` : ''} style="margin:2px 0 0">${note}</div></div>
  <label class="sw"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${o.disabled ? 'disabled' : ''} /><span></span></label>
</div>`;

const PAGES = {
  security: {
    async html(){
      const wipeOn = await DB.meta('wipeOnFails', false);
      const bound = await isBound(DB.meta);
      const plain = await DB.plainCount();
      return `<div class="card secCard">
        <span class="secIco${plain ? ' bad' : ''}">${ICO[plain ? 'warn' : 'verified']}</span>
        <div style="flex:1"><b>${plain ? 'بعض البيانات غير مشفّرة ⚠️' : 'البيانات مشفّرة داخل الهاتف ✅'}</b>
        <div class="hint" style="margin:2px 0 0">${plain
          ? `بقي <b>${plain}</b> سجلاً أو صورة من نسخة سابقة بلا تشفير. اضغط لتشفيرها الآن.`
          : 'كل السجلات والصور محفوظة مشفّرة بمفتاح يفتحه رمز الدخول، فلا تُقرأ من مخزن المتصفح بغيره.'}${bound
          ? '<br>الرمز ممزوج بمفتاح يحفظه هذا الهاتف ولا يُخرجه، فلا يُخمَّن بنسخ بياناته إلى جهاز آخر.' : ''}</div>
        ${plain ? '<button class="btn sm" id="encOld">تشفير ما تبقّى</button><div class="fname" id="encMsg"></div>' : ''}</div></div>` +
        toggleCard('bioSw', 'الدخول بالبصمة أو بصمة الوجه', 'جارٍ الفحص…', false,
          {icon:'finger', noteId:'bioNote', disabled:true}) +
        toggleCard('wipeSw', `مسح البيانات بعد ${WIPE_AT} محاولات خاطئة`,
          'لهاتف قد يقع في يد غير أمينة. المسح نهائي، ولا يعيد البيانات بعده أي رمز.', wipeOn, {icon:'warn', red:true});
    },
    async wire(){
      $('#encOld')?.addEventListener('click', async () => {
        $('#encMsg').textContent = 'جارٍ التشفير…';
        const n = await DB.encryptOld(d => { $('#encMsg').textContent = `جارٍ التشفير… ${d}`; });
        toast(`شُفّر ${n} عنصراً`);
        replaceScreen(settingsPage, 'security');
      });
      await showBio();
      $('#bioSw').onchange = async e => {
        const on = e.target.checked;
        $('#bioSw').disabled = true;
        try {
          if (on){
            if (await Bio.enable(...META, await DB.meta('checkpoint','راصد'))) toast('تم تفعيل الدخول بالبصمة');
          } else {
            await Bio.disable(META[2]);
            toast('تم إيقاف الدخول بالبصمة');
          }
        } catch (err){ toast(err.message || 'تعذّر تفعيل البصمة'); }
        await showBio();
      };
      $('#wipeSw').onchange = async e => {
        if (!e.target.checked){ await DB.setMeta('wipeOnFails', false); toast('أُوقف المسح التلقائي'); return; }
        e.target.checked = false;
        const yes = await confirmBox('تفعيل المسح التلقائي؟',
          `بعد ${WIPE_AT} محاولات خاطئة متتالية تُمسح كل السجلات والصور والحصص والتعهّدات من هذا الهاتف نهائياً.\n\n` +
          'لا يعيدها بعد ذلك رمز الاسترجاع ولا المطوّر.\n\n' +
          'فعّله فقط إن كان خطر وقوع الهاتف في يد غير أمينة أكبر عندك من خطر فقد البيانات.', 'تفعيل');
        if (!yes) return;
        await DB.setMeta('wipeOnFails', true);
        $('#wipeSw').checked = true;
        toast(`فُعّل المسح بعد ${WIPE_AT} محاولات خاطئة`);
      };
    },
  },

  alert: {
    async html(){
      return toggleCard('snd', 'صوت الإنذار عند المطابقة', 'عند الإيقاف يبقى الإنذار مرئياً بدون صوت',
        await DB.meta('alarmSound', true), {icon:'bell'});
    },
    wire(){
      $('#snd').onchange = async e => { await DB.setMeta('alarmSound', e.target.checked); if (e.target.checked) alarmBeep(1); };
    },
  },

  font: {
    async html(){
      const fs = String(await DB.meta('fontScale', 1));
      return `<div class="card"><b>حجم الخط</b>
        <div class="hint">اختر الأوضح لك، ويُطبّق على كل الشاشات فوراً</div>
        ${chipRow('fs', FONT_SIZES, fs)}
        <div class="fontDemo">راصد&nbsp; ١٢٣٤٥&nbsp; 12345</div></div>`;
    },
    wire(){ onChips('fs', async k => { await DB.setMeta('fontScale', +k); applyFont(+k); }); },
  },

  photos: {
    async html(){
      const use = await DB.photoUsage();
      const mb = x => (x / 1048576).toFixed(1);
      return `<div class="card">
        <b>الصور المحفوظة: ${use.count}</b>
        <div class="hint">تشغل ${mb(use.bytes)} ميغابايت من الهاتف.</div>
        ${use.big
          ? `<div class="hint">منها <b>${use.big}</b> صورة محفوظة بحجمها الأصلي من إصدار قديم.
               تصغيرها يوفّر مساحة كبيرة ولا يمس السجلات.</div>
             <button class="btn sm" id="shrink">ضغط الصور القديمة (${use.big})</button>`
          : '<div class="hint">كل الصور مصغّرة — لا حاجة لإجراء.</div>'}
        <div class="fname" id="shmsg"></div></div>`;
    },
    wire(){
      $('#shrink')?.addEventListener('click', async () => {
        const btn = $('#shrink'); btn.disabled = true;
        const r = await DB.shrinkOldPhotos(shrinkImage,
          (i, t) => { $('#shmsg').textContent = `جارٍ الضغط… ${i} من ${t}`; });
        $('#shmsg').textContent = `✔ ضُغطت ${r.done} صورة وتوفّر ${(r.saved / 1048576).toFixed(1)} ميغابايت`;
        toast('تم تصغير الصور');
        setTimeout(() => replaceScreen(settingsPage, 'photos'), 1800);
      });
    },
  },

  about: {
    async html(){
      const n = (await DB.visits()).length;
      return `<div class="card">
        <b>سياسة الاستخدام</b>
        <div class="hint" style="white-space:pre-line;margin-top:6px;line-height:1.7">١) هذا التطبيق أداة عمل رسمية مخصّصة لمنتسبي السيطرة للمساعدة في رصد وتوثيق المركبات، ويُستخدم ضمن المهام المصرّح بها فقط.
٢) جميع البيانات والصور تُحفظ داخل هذا الهاتف فقط ولا تُرسل إلى الإنترنت ولا إلى أي جهة خارجية.
٣) قراءة الأرقام وسيلة مساعِدة، والمسؤولية في التحقق النهائي من رقم المركبة وبياناتها تقع على المنتسب قبل اتخاذ أي إجراء.
٤) الحفاظ على سرية رمز الدخول ورمز الاسترجاع مسؤولية المستخدم، ولا يجوز مشاركتهما مع غير المخوّلين.
٥) تُستخدم المعلومات لأغراض العمل الرسمي، ويُمنع استعمالها للإضرار بالأشخاص أو لأي غرض شخصي أو غير قانوني.
٦) عند مشاركة ملفات الرصد بين السيطرات، يتحمّل من يشاركها مسؤولية حمايتها والتعامل معها بسرّية.</div>
        <hr class="sep">
        <div class="hint">راصد — نسخة الويب ${VERSION}<br>جميع البيانات والصور محفوظة داخل هذا الهاتف فقط ولا تُرسل إلى الإنترنت.<br>تحديث التطبيق يتم تلقائياً ولا يمسّ البيانات.<br>عدد سجلات المركبات: ${n}</div>
      </div>${CREDIT}`;
    },
  },
};

/** حالة البصمة: مفعّلة؟ متاحة في هذا الجهاز أصلاً؟ */
async function showBio(){
  const sw = $('#bioSw'), note = $('#bioNote');
  if (!sw) return;
  const on = await Bio.enabled(DB.meta);
  const can = await Bio.available();
  sw.checked = on;
  sw.disabled = !(on || can);
  note.innerHTML = on
    ? 'مفعّل. بصمة صاحب الجهاز وحدها تفتح السجلات، ورمز الدخول يبقى يعمل.'
    : can
      ? 'بدل كتابة رمز الدخول في كل مرة. الرمز يبقى يعمل دائماً. يحتاج Safari على iOS 18 أو أحدث.'
      : await Bio.reason();
}

function applyFont(scale){ document.documentElement.style.setProperty('--fs', scale); }

/* ===================== إرسال واستلام البيانات ===================== */
/** علامة «بلا صور» عند اختيار نطاق صور الإرسال. */
const PH_NONE = Number.MAX_SAFE_INTEGER;

/** سطر قائمة: أيقونة ملوّنة، عنوان، وصف، وسهم. */
const menuRow = (id, icon, color, title, sub, o = {}) => `<button class="mRow${o.flat ? ' flat' : ''}" ${id ? `id="${id}"` : ''} ${o.data || ''}
    ${o.flat ? 'disabled' : ''}>
    <span class="mIco" style="background:${color}">${ICO[icon]}</span>
    <span class="mTxt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>
    ${o.flat ? '' : `<span class="chev">${ICO.chev}</span>`}</button>`;

async function dataScreen(){
  const mine = await DB.visits('mine');
  const watchN = (await DB.all('watch')).filter(x => !Number(x.source||0)).length;
  const quotaN = (await DB.all('quota')).filter(x => !Number(x.source||0)).length;
  const body = screen('المشاركة', `
    <div class="profile shareHero">
      <span class="pRadar"><span class="sweep"></span><span class="pring"></span>${ICO.share}</span>
      <span class="pTxt"><span class="pName">نسختي</span>
        <span class="pSeq">${mine.length} عجلة</span>
        <span class="pState">توصيات ${watchN} • حصص وتعهدات ${quotaN}</span></span>
    </div>

    <div class="mLbl">إرسال</div>
    <div class="mGroup">
      ${menuRow('exp', 'up', '#1B4332', 'إرسال ملف رصد', 'ملف لهاتف آخر فيه تطبيق راصد، مع الصور المصغّرة')}
      ${menuRow('pdf', 'doc', '#8A6D1A', 'تقرير PDF', 'للقراءة والطباعة')}
    </div>
    <div class="fname" id="ename"></div>

    <div class="mLbl">استلام</div>
    <div class="mGroup">
      ${menuRow('pick', 'down', '#2F5D8A', 'استلام ملف رصد', 'ملفات .rasd و.json من الأندرويد والآيفون')}
    </div>
    <div class="hint waHint"><b>من واتساب على الآيفون:</b> انقر الملف في المحادثة ← زر المشاركة ⬆️
      ← «حفظ في الملفات»، ثم عد إلى هنا واختره. نظام الآيفون لا يسمح لتطبيق من المتصفح بفتح الملف مباشرة من واتساب.</div>
    <input type="file" id="imp" hidden />
    <div class="fname" id="fname"></div>

    <div class="mLbl" id="setsTitle">النسخ المستلمة</div>
    <div class="mGroup" id="sets"></div>
    <div class="hint" style="margin:8px 8px 0">النسخة المستلمة تبقى <b>منفصلة باسم صاحبها</b> ولا تختلط بسجلك.</div>`,
    'var(--tile-data)');
  stagger(body.querySelectorAll('.mIco'), 40, 160);

  /** قائمة نسخة مستلمة: عرض، تقرير، تغيير الاسم، حذف. */
  const datasetMenu = (d, n) => {
    const m = modal(`<div class="sHead"><span class="sIcoBig" style="background:#6A4C93">${ICO.folder}</span>
      <div><h2>${esc(d.name)}</h2>
      <div class="hint">${n} سجل • استُلمت ${esc(T.dateOnly(d.importedAt))}${d.origin ? ' • من: ' + esc(d.origin) : ''}</div></div></div>
      <div class="mGroup sheet">
        ${menuRow('dView', 'list', '#1B4332', 'عرض السجلات', '')}
        ${menuRow('dPdf', 'doc', '#8A6D1A', 'تقرير PDF', '')}
        ${menuRow('dRen', 'pen', '#2F5D8A', 'تغيير الاسم', '')}
        ${menuRow('dDel', 'trash', '#A23B3B', 'حذف النسخة', '')}
      </div>
      <button class="btn grey" id="dNo" style="width:100%;margin-top:12px">إغلاق</button>`, {sheet: true, cancel: () => m.close()});
    const q = sel => m.card.querySelector(sel);
    stagger(m.card.querySelectorAll('.mIco'), 40, 60);
    q('#dNo').onclick = () => m.close();
    q('#dView').onclick = () => { m.close(); go(historyScreen, d.id); };
    q('#dPdf').onclick = () => { m.close(); go(reportScreen, d.id); };
    q('#dRen').onclick = () => {
      m.card.innerHTML = `<h2>تغيير اسم النسخة</h2>
        ${field('اسم النسخة', 'dName', {value: d.name})}
        <div class="row" style="margin-top:14px">
          <button class="btn grey" id="rNo">إلغاء</button><button class="btn" id="rYes">حفظ</button></div>`;
      q('#rNo').onclick = () => m.close();
      q('#rYes').onclick = async () => {
        const v = q('#dName').value.trim().replace(/\s+/g, ' ');
        if (v.length < 2){ shake(q('#dName')); return; }
        await DB.put('datasets', {...d, name: v});
        m.close(); toast('تم تغيير الاسم'); drawSets();
      };
    };
    q('#dDel').onclick = async () => {
      m.close();
      if (await confirmBox('حذف النسخة المستلمة',
        `${d.name}\n\nتُحذف النسخة وكل سجلاتها. سجلك أنت لا يتأثر.`)){
        const k = await DB.deleteDataset(d.id);
        toast(`حُذفت النسخة و${k} سجلاً`); drawSets();
      }
    };
  };

  const drawSets = async () => {
    const list = await DB.datasets();
    const c = {};
    for (const v of await DB.visits()) { const k = Number(v.source || 0); c[k] = (c[k] || 0) + 1; }
    $('#setsTitle').textContent = list.length ? `النسخ المستلمة (${list.length})` : 'النسخ المستلمة';
    $('#sets').innerHTML = list.length ? list.map(d => menuRow('', 'folder', 'var(--tile-data)', esc(d.name),
        `${c[d.id] || 0} سجل • ${esc(T.dateOnly(d.importedAt))}${d.origin ? ' • من: ' + esc(d.origin) : ''}`,
        {data: `data-id="${d.id}"`})).join('')
      : menuRow('', 'folder', '#9AA7A0', 'لم تستلم أي نسخة بعد', 'ما تستلمه يظهر هنا باسم صاحبه', {flat: true});
    $$('#sets [data-id]').forEach(el => {
      const d = list.find(x => x.id === +el.dataset.id);
      el.onclick = () => datasetMenu(d, c[d.id] || 0);
    });
  };
  await drawSets();

  $('#pdf').onclick = () => go(reportScreen, 0);

  $('#exp').onclick = async () => {
    const visits = await DB.visits('mine');
    if (!visits.length){ toast('لا توجد سجلات في نسختك'); return; }
    // السجلات تُرسل كلها دائماً؛ الاختيار للصور وحدها لأنها هي الحجم
    const pick = await askExport(visits);
    if (!pick) return;
    const {since, code} = pick;
    const prog = progressSheet(ICO.up, '#2D6A4F', 'جارٍ تجهيز ملف رصد');
    const say = t => { $('#ename').textContent = t; };
    try{
      // توقيع الهاتف: يعرف به المستلم أن الملف منك ولم يُعدَّل
      const signer = await deviceSigner(DB.meta, DB.setMeta).catch(() => null);
      const {bytes, photos: pics} = await writeRasd({
        exportId: await myExportId(),
        checkpoint: await DB.meta('checkpoint',''),
        visits,
        watch: (await DB.all('watch')).filter(x => !Number(x.source||0)),
        quota: (await DB.all('quota')).filter(x => !Number(x.source||0)),
        // تُرسل صور كل العجلات مصغّرة، وعجلات التوصيات ذات
        // الخطورة العالية بجودة أعلى لأنها الأهم عند التدقيق
        photoOf: async v => {
          if (!Number(v.photo)) return null;
          const blob = await DB.photo(Number(v.photo));
          if (!blob) return null;
          if (since === PH_NONE || v.createdAt < since) return null;
          const hits = await DB.findWatch(v.number, v.driver);
          const high = hits.some(x => Number(x.w.priority) === 1);
          return shrinkImage(blob, high ? 1400 : 1000, high ? 0.80 : 0.62);
        },
      }, code || null, (i, n) => { if (i % 5 === 0 || i === n) prog.step(i, n, `تجهيز السجل ${i} من ${n}`); }, signer);

      const name = `rasd-${new Date().toISOString().slice(0,10)}.rasd`;
      const blob = new Blob([bytes], {type:'application/octet-stream'});
      const mb = (blob.size / 1048576).toFixed(1);
      const shown = code ? formatCode(code) : '';
      $('#ename').innerHTML = `✔ جُهّز الملف: <bdi dir="ltr">${esc(name)}</bdi><br>` +
        `${visits.length} سجلاً • ${mb} ميغابايت • ` + (pics ? `مع ${pics} صورة` : 'بلا صور') +
        (code ? `<br><b>رمز الملف: <bdi dir="ltr">${esc(shown)}</bdi></b>` : '<br>الملف بلا تشفير: يفتحه أي جهاز فيه تطبيق راصد.') +
        (signer ? '<br>🔏 موقّع بتوقيع هذا الهاتف.' : '<br>⚠️ تعذّر توقيع الملف في هذا المتصفح.');
      prog.close();
      shareFile(blob, name, shown, `${visits.length} سجل · ` + (pics ? `${pics} صورة` : 'بلا صور') + ` · ${mb} م.ب`, !!signer);
    }catch(err){
      prog.close();
      say('✗ تعذّر تجهيز الملف: ' + (err.message || ''));
    }
  };

  $('#pick').onclick = () => $('#imp').click();
  $('#imp').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    e.target.value = '';                       // حتى يمكن اختيار الملف نفسه ثانية
    const say = html => { $('#fname').innerHTML = html; };
    say('الملف: <bdi dir="ltr">' + esc(f.name) + '</bdi> — جارٍ القراءة…');
    try{
      const bytes = new Uint8Array(await f.arrayBuffer());
      const d = (isRasdZip(bytes) || isEncrypted(bytes))
        ? await readAndroidFile(bytes, f.name)   // ملف أندرويد
        : readJsonFile(bytes);                   // ملف آيفون
      if (!d) return;                            // أُلغي إدخال كلمة المرور
      await storeDataset(d, say);
    }catch(err){
      say('✗ ' + esc(importMessage(err)));
    }
  };

  /** ملف الآيفون: JSON بسيط بلا صور. */
  function readJsonFile(bytes){
    let d;
    try { d = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new RasdError('not-rasd', 'الملف ليس ملف نسخة من راصد'); }
    if (!d || d.app !== 'rasd') throw new RasdError('not-rasd', 'الملف ليس ملف نسخة من راصد');
    return {
      exportId: d.exportId || ('f' + (d.exportedAt || 0) + '-' + (d.visits || []).length),
      checkpoint: (d.checkpoint || '').trim(),
      exportedAt: d.exportedAt || 0,
      visits: d.visits || [], watch: d.watch || [], quota: d.quota || [],
      photos: new Map(),
    };
  }

  /**
   * نافذة الملف الجاهز: الرمز (إن وُجد) ثم زر المشاركة. المشاركة تحتاج
   * ضغطة من المنتسب نفسه، فلا تُستدعى بعد التجهيز الطويل مباشرة.
   */
  function shareFile(blob, name, shown, info = '', signed = true){
    const m = modal(`
      <div class="sOk">${ICO.ok}</div>
      <h2 class="sTitle">ملف الرصد جاهز</h2>
      <div class="sFile"><span class="sIcoSm" style="background:#2D6A4F">${ICO.share}</span>
        <div><b dir="ltr">${esc(name)}</b><small>${esc(info)}</small></div></div>
      ${shown ? `<div class="sCode"><div class="sCodeT">🔒 رمز هذا الملف</div>
        <div class="fpBox" dir="ltr">${esc(shown)}</div>
        <div class="hint">أمْلِه على المستلم باتصال هاتفي، ولا ترسله مع الملف في المحادثة نفسها. بدونه لا يُفتح الملف.</div>
        <button class="btn out" id="shCopy">نسخ الرمز</button></div>`
        : '<div class="hint" style="text-align:center">الملف بلا تشفير: يفتحه أي جهاز فيه تطبيق راصد.</div>'}
      <div class="hint" style="text-align:center">${signed ? '🔏 مختوم بتوقيع هذا الهاتف: يُكشف أي تعديل عليه.' : '⚠️ تعذّر توقيع الملف في هذا المتصفح.'}</div>
      <button class="btn" id="shGo">إرسال الملف</button>
      <button class="btn out" id="shNo">إغلاق</button>`, {sheet: true, cancel: () => m.close()});
    const q = sel => m.card.querySelector(sel);
    pop(q('.sOk'));
    q('#shNo').onclick = () => m.close();
    if (shown) q('#shCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(shown); q('#shCopy').textContent = 'نُسخ الرمز ✓'; } catch { toast('تعذّر النسخ'); }
    };
    // تبقى النافذة مفتوحة بعد الإرسال، فيُرسل الملف نفسه إلى أكثر من سيطرة
    q('#shGo').onclick = async () => {
      const file = new File([blob], name, {type:'application/octet-stream'});
      if (navigator.canShare?.({files:[file]})){
        try { await navigator.share({files:[file], title:'نسخة راصد'}); return; }
        catch (e){ if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('حُفظت النسخة');
    };
  }

  /** نافذة التجهيز: رادار يدور حول أيقونة العمل، وشريط بالعدد الفعلي. */
  function progressSheet(icon, color, title){
    const m = modal(`
      <div class="pRadar sProg"><span class="sweep"></span><span class="sIcoBig" style="background:${color}">${icon}</span></div>
      <h2 class="sTitle">${esc(title)}</h2>
      <div class="sBarP"><i id="pFill"></i></div>
      <div class="hint" id="pStep" style="text-align:center">لحظة…</div>`, {sheet: true});
    const fill = m.card.querySelector('#pFill'), st = m.card.querySelector('#pStep');
    return {
      step(i, n, t){ if (n) { fill.classList.add('det'); fill.style.width = `${Math.round(i * 100 / n)}%`; } st.textContent = t; },
      close(){ m.close(); },
    };
  }

  /** ملف نسخة: قد يكون مشفّراً برمز وضعه المرسل. */
  async function readAndroidFile(bytes, fileName){
    const needsCode = e => e instanceof RasdError &&
      (e.code === 'needs-password' || e.code === 'bad-password');
    try {
      // الملفات التي أُرسلت قبل التحديث كانت تُشفَّر بمفتاح التطبيق
      return await readRasd(bytes, APP_KEY);
    } catch (err) {
      if (!needsCode(err)) throw err;
    }
    // ملف شفّره المرسل برمز اختاره: يُطلب الرمز، ويُعاد السؤال عند الخطأ
    let error = null;
    for (let tries = 0; tries < 5; tries++){
      const pw = await askPassword(fileName, error);
      if (pw === null) { $('#fname').innerHTML = 'أُلغي الاستلام.'; return null; }
      $('#fname').innerHTML = 'جارٍ فكّ التشفير…';
      // رمز من 16 رقماً قد يُكتب بمسافات أو شرطات أو بأرقام عربية
      const tries = [...new Set([pw, normalizeDigits(pw)])].filter(Boolean);
      for (const t of tries){
        try {
          return await readRasd(bytes, t);
        } catch (err) {
          if (!needsCode(err)) throw err;
        }
      }
      error = '❌ الرمز غير صحيح. اطلب من المرسل الرمز الذي وضعه.';
    }
    $('#fname').innerHTML = '✗ الرمز غير صحيح.';
    return null;
  }

  /**
   * تحذير قبل الحفظ إن لم يطابق الملف ما استُلم من المرسل نفسه سابقاً.
   * الزر الموصى به هو الإلغاء. يُرجع true للمتابعة.
   */
  function trustOk(trust, checkpoint, sig){
    const who = (checkpoint || '').trim() || 'المرسل';
    const warn = {
      'changed': ['⛔ ملف مريب',
        `هذا الملف يحمل اسم هاتف سيطرة ${esc(who)} الذي استلمت منه سابقاً، لكنه لم يُرسل من ذلك الهاتف.<br><br>` +
        'قد يكون الملف مزوّراً. لا تستورده قبل أن تتصل بالمرسل وتتأكد أنه أرسله.'],
      'dropped': ['⛔ ملف بلا توقيع',
        `ملفات سيطرة ${esc(who)} السابقة كانت موقّعة، وهذا الملف بلا توقيع.<br><br>` +
        'قد يكون مزوّراً، أو أُرسل من نسخة قديمة من التطبيق. تأكد من المرسل قبل الاستيراد.'],
      'other-device': ['⚠️ هاتف آخر بالاسم نفسه',
        `استلمت سابقاً من سيطرة ${esc(who)} من هاتف آخر.<br><br>` +
        'قد يكون هاتفاً ثانياً في السيطرة نفسها، أو ملفاً مزوّراً. اتصل بالمرسل وتأكد قبل الاستيراد.'],
    }[trust];
    if (!warn) return Promise.resolve(true);
    return new Promise(res => {
      const m = modal(`<h2 style="color:var(--watch-red)">${warn[0]}</h2>
        <div class="hint" style="line-height:1.7">${warn[1]}</div>
        <button class="btn gold" id="tNo" style="width:100%;margin-top:14px">إلغاء (موصى به)</button>
        <button class="btn out" id="tYes" style="width:100%;margin-top:8px">استيراد رغم ذلك</button>`);
      m.card.querySelector('#tNo').onclick = () => { m.close(); res(false); };
      m.card.querySelector('#tYes').onclick = () => { m.close(); res(true); };
    });
  }

  /** يحفظ النسخة المقروءة كنسخة مستلمة مستقلة. */
  async function storeDataset(d, say){
    if (d.exportId && d.exportId === await myExportId()){
      say('✗ هذا الملف صادر من هذا الهاتف نفسه.'); return;
    }
    const sig = d.sig || {state: 'unsigned'};
    const trust = await trustOf(DB.meta, d.exportId, d.checkpoint, sig);
    if (!(await trustOk(trust, d.checkpoint, sig))){ say('أُلغي الاستلام. لم يُحفظ شيء من الملف.'); return; }
    const already = await DB.datasetByExportId(d.exportId);
    if (already){
      const old = (await DB.visits('all')).filter(v => Number(v.source||0) === already.id).length;
      const ok = await confirmBox('نسخة أحدث من نفس السيطرة',
        `عندك نسخة سابقة باسم «${already.name}» فيها ${old} سجلاً.\n` +
        `هل تستبدلها بالنسخة الجديدة (${d.visits.length} سجلاً)؟\n\nسجلاتك أنت لا تتأثر.`,
        'استبدال');
      if (!ok){ say('بقيت النسخة السابقة كما هي.'); return; }
      await DB.deleteDataset(already.id);
    }

    const origin = (d.checkpoint || '').trim();
    const when = T.dateOnly(d.exportedAt || Date.now()).split(' ')[1];
    const name = (origin ? `سيطرة ${origin}` : 'نسخة مستلمة') + ' - ' + when;
    const sid = await DB.put('datasets', {
      name, exportId: d.exportId, origin,
      exportedAt: d.exportedAt || 0, importedAt: Date.now(),
    });

    let n = 0, pics = 0;
    for (const v of d.visits){
      const rec = Object.assign({}, v);
      delete rec.id;
      const entry = rec.photoEntry; delete rec.photoEntry;
      const blob = entry ? d.photos.get(entry) : null;
      rec.photo = blob ? await DB.putPhoto(blob) : 0;
      if (blob) pics++;
      rec.source = sid;
      await DB.put('visits', DB.normVisit(rec));
      n++;
      if (n % 10 === 0) say(`جارٍ الحفظ… ${n} من ${d.visits.length}`);
    }
    for (const w of (d.watch || [])){ const x = Object.assign({}, w); delete x.id; x.source = sid; await DB.put('watch', x); }
    for (const q of (d.quota || [])){ const x = Object.assign({}, q); delete x.id; x.source = sid; await DB.put('quota', x); }

    await rememberSender(DB.meta, DB.setMeta, d.exportId, d.checkpoint, sig);

    // يُعاد رسم الشاشة أولاً، ثم تُكتب النتيجة، وإلا مسحها الرسم
    await render();
    $('#fname').innerHTML =
      `✔ استُلمت النسخة «${esc(name)}»: ${n} سجلاً` + (pics ? ` و${pics} صورة` : ' بلا صور') +
      (sig.state === 'signed'
        ? '<br>🔏 الملف سليم ولم يُعدَّل بعد إرساله.'
        : '<br>⚠️ الملف غير موقّع (من نسخة قديمة)، فلا يمكن التأكد من مصدره.');
    toast(`استُلمت النسخة: ${n} سجلاً`);
  }

  /**
   * نافذة الإرسال: صور أي الأيام تُرفق (السجلات تُرسل كلها دائماً، والصور
   * هي التي تحدّد الحجم)، وهل يُشفَّر الملف برمز من 16 رقماً، مع خلاصة
   * حيّة لما سيُرسل. يُرجع {since, code} أو null عند الإلغاء.
   */
  function askExport(visits){
    const day = 86400000, t0 = T.startOfDay(Date.now());
    const opts = [
      ['0', 'كل الصور', 0], ['1', 'صور اليوم', t0], ['3', 'صور آخر 3 أيام', t0 - 2 * day],
      ['7', 'صور آخر أسبوع', t0 - 6 * day], ['n', 'بلا صور', PH_NONE],
    ].map(([k, lbl, from]) => ({k, lbl, from,
      c: from === PH_NONE ? 0 : visits.filter(v => Number(v.photo) && v.createdAt >= from).length}));
    const mb = c => (c * 82 / 1024).toFixed(1);
    return new Promise(resolve => {
      const done = r => { m.close(); resolve(r); };
      const m = modal(`
        <div class="sHead"><span class="sIcoBig" style="background:#2D6A4F">${ICO.up}</span>
          <div><h2>إرسال ملف رصد</h2><div class="hint">${visits.length} سجل · لأي هاتف فيه تطبيق راصد</div></div></div>
        <div class="sLbl">الصور المرفقة</div>
        ${opts.map((o, i) => `<label class="opt"><input type="radio" name="ph" value="${o.k}" ${i ? '' : 'checked'}>
          <span><b>${o.lbl}</b><small>${o.from === PH_NONE ? 'أصغر ملف، والسجلات كاملة'
            : o.c ? `${o.c} صورة · نحو ${mb(o.c)} م.ب` : 'لا توجد صور في هذه المدة'}</small></span></label>`).join('')}
        <div class="sLbl">الحماية</div>
        <label class="opt enc"><span class="sIcoSm" style="background:#8A6D1F">${ICO.lock}</span>
          <span><b>تشفير برمز من 16 رقماً</b><small>لا يُفتح الملف إلا بالرمز، فإن مرّ على واتساب أو ضاع الهاتف لم يقرأه أحد</small></span>
          <input type="checkbox" class="sw" id="encSw" checked></label>
        <div class="sSum" id="sSum"></div>
        <button class="btn gold" id="eGo">تجهيز وإرسال</button>
        <button class="btn out" id="eNo">إلغاء</button>`, {sheet: true, cancel: () => done(null)});
      const q = sel => m.card.querySelector(sel);
      const cur = () => opts.find(o => o.k === q('input[name=ph]:checked').value);
      const sum = () => {
        const o = cur(), enc = q('#encSw').checked;
        q('#sSum').innerHTML = `📦 ${visits.length} سجل` +
          (o.c ? ` و${o.c} صورة · نحو ${mb(o.c)} م.ب` : ' بلا صور · ملف صغير') +
          `<br>${enc ? '🔒 مشفّر: يُفتح برمز تمليه على المستلم' : '🔓 بلا تشفير: يفتحه أي هاتف فيه راصد'}` +
          '<br>🔏 مختوم: يُكشف أي تعديل عليه بعد إرساله';
      };
      m.card.querySelectorAll('input').forEach(i => i.onchange = sum);
      sum();
      q('#eNo').onclick = () => done(null);
      q('#eGo').onclick = () => done({since: cur().from, code: q('#encSw').checked ? newFileCode() : ''});
    });
  }

  /** معرّف ثابت لهذا الهاتف: يميّز نسخه عن نسخ غيره ويسمح باستبدال نسخته القديمة. */
  async function myExportId(){
    let id = await DB.meta('exportId', '');
    if (!id){
      id = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      await DB.setMeta('exportId', id);
    }
    return id;
  }

  /** رسالة واحدة واضحة لكل سبب فشل. */
  function importMessage(err){
    // سبب تقني مختصر في آخر الرسالة: يكفي لقطة شاشة واحدة لمعرفة العلّة
    if (!(err instanceof RasdError)) return 'تعذّرت قراءة الملف — تأكد أنه ملف نسخة من راصد' +
      ` (${String(err && (err.name || '') + ': ' + (err.message || err)).slice(0, 90)})`;
    switch (err.code){
      case 'bad-password': return 'كلمة المرور غير صحيحة، أو الملف تغيّر أثناء الإرسال. اطلب إرساله ثانية.';
      case 'tampered':     return err.message;
      case 'old-safari':   return 'نظام هذا الآيفون قديم ولا يفك ضغط ملفات الأندرويد. حدّثه، أو اطلب ملف آيفون بدل ملف الأندرويد.';
      case 'not-rasd':     return 'هذا ليس ملف نسخة من راصد. تأكد أنك أرسلت الملف نفسه لا صورة عنه.';
      default:             return err.message || 'تعذّرت قراءة الملف';
    }
  }

  /** نافذة إدخال كلمة مرور الملف؛ تُرجع null عند الإلغاء. */
  function askPassword(fileName, error){
    return new Promise(resolve => {
      const m = modal(`
        <h2>الملف مشفّر</h2>
        <div class="hint"><bdi dir="ltr">${esc(fileName)}</bdi><br>
          ${error ? `<b style="color:var(--red,#c0392b)">${esc(error)}</b>`
                  : 'هذا الملف شفّره المرسل برمز.<br>اكتب الرمز الذي أخبرك به (16 رقماً، أو 4 أرقام للملفات القديمة).'}</div>
        <input class="inp codeIn" type="text" id="fpw" dir="ltr" inputmode="numeric" autocomplete="off"
               autocorrect="off" spellcheck="false" placeholder="0000 0000 0000 0000" />
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn" id="fok" style="flex:1">فتح</button>
          <button class="btn out" id="fno" style="flex:1">إلغاء</button>
        </div>`);
      const done = v => { m.close(); resolve(v); };
      $('#fok').onclick = () => done($('#fpw').value);
      $('#fno').onclick = () => done(null);
      $('#fpw').onkeydown = ev => { if (ev.key === 'Enter') done($('#fpw').value); };
      setTimeout(() => $('#fpw').focus(), 60);
    });
  }
}

/* ===================== تقرير PDF ===================== */
/** @param src 0 = نسختي، وإلا رقم النسخة المستلمة. */
async function reportScreen(src = 0){
  const names = await DB.datasetNames();
  const label = names[src] || 'نسخة مستلمة';
  const cp = await DB.meta('checkpoint','');
  const all = await DB.visits();
  const list = all.filter(v => Number(v.source || 0) === Number(src));
  const keys = all.map(v => v.plateKey);
  const repeat = k => keys.filter(x => x === k).length;

  const body = screen('تقرير ' + label, `
    <div class="note grey noprint">
      <b>كيف تحفظه PDF على الآيفون:</b><br>
      اضغط «طباعة / حفظ PDF» ← تظهر معاينة الطباعة ← اضغط زر المشاركة ⬆ في أعلاها
      ← اختر <b>«حفظ في الملفات»</b>. وفي الأندرويد: اختر «حفظ بصيغة PDF» من قائمة الطابعة.
    </div>
    <div class="row noprint" style="margin-bottom:12px">
      <button class="btn sm" id="prt">🖨️ طباعة / حفظ PDF</button>
      <button class="btn sm grey" id="ph">الصور: مخفية</button>
    </div>
    <div id="rep" class="report"></div>`, 'var(--tile-data)');

  let withPhotos = false;
  const urls = [];

  const draw = async () => {
    const rows = [];
    for (const v of list){
      let img = '';
      if (withPhotos && v.photo){
        const b = await DB.photo(v.photo);
        if (b){ const u = URL.createObjectURL(b); urls.push(u); img = `<img class="rimg" src="${u}" alt="" />`; }
      }
      const r = repeat(v.plateKey);
      rows.push(`<div class="rrow">
        <div class="rhd"><span class="plate">${esc(v.plate)}</span>
          <b>${esc(v.driver || '—')}</b>
          ${r > 1 ? `<span class="rrep">تكرّرت ${r} مرات</span>` : ''}</div>
        <div class="rgrid">
          <span>اللون: <b>${esc(v.color || '—')}</b></span>
          <span>النوع: <b>${esc(v.carType || '—')}</b></span>
          <span>الموديل: <b>${esc(v.carModel || '—')}</b></span>
          <span>المادة: <b>${esc(v.material || '—')}</b></span>
          <span>الكمية: <b>${esc(v.quantity || '—')}</b></span>
          <span>المنتسب: <b>${esc(v.officer || '—')}</b></span>
        </div>
        <div class="rtime">${esc(T.dateTime(v.createdAt))}</div>
        ${v.notes ? `<div class="rnote">${esc(v.notes)}</div>` : ''}
        ${img}
      </div>`);
    }
    const uniq = new Set(list.map(v => v.plateKey)).size;
    const rep = new Set(list.map(v => v.plateKey).filter((k,i,a) => a.indexOf(k) !== i)).size;
    $('#rep').innerHTML = `
      <div class="rhead">
        <div class="rt">تقرير رصد العجلات</div>
        <div class="rs">${esc(src ? label : 'سيطرة ' + cp)}</div>
        <div class="rs">حُرّر في ${esc(T.dateTime(Date.now()))}</div>
      </div>
      <div class="rsum">
        <span>عدد السجلات: <b>${list.length}</b></span>
        <span>لوحات مختلفة: <b>${uniq}</b></span>
        <span>لوحات متكررة: <b>${rep}</b></span>
      </div>
      ${rows.length ? rows.join('') : '<div class="empty">لا توجد سجلات في هذه النسخة.</div>'}
      <div class="rfoot">راصد — صنعه وطوّره شرطي أول احمد محمد سعيد — شعبة استخبارات شرطة الطاقة، اللواء الأول</div>`;
  };
  await draw();

  $('#prt').onclick = () => window.print();
  $('#ph').onclick = async () => {
    withPhotos = !withPhotos;
    $('#ph').textContent = withPhotos ? 'الصور: ظاهرة' : 'الصور: مخفية';
    await draw();
  };
  void body;
}

/* ===================== الإقلاع ===================== */
(async function boot(){
  applyFont(await DB.meta('fontScale', 1));
  if ('serviceWorker' in navigator)
    navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('popstate', () => { if (stack.length > 1) back(); });
  await Reg.load(DB.meta);
  reset(lockScreen);
})();
