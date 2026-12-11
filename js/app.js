/* راصد — نسخة الويب التي تُثبَّت على شاشة الآيفون.
   تعمل بدون إنترنت، وكل البيانات والصور تبقى داخل الهاتف. */
import {T, DB, visitPattern, $, $$, h, esc, toast, modal, confirmBox, hashPin, newSalt, alarmBeep, shrinkImage} from './core.js';
import {COLORS, MATERIALS, CAR_TYPES, GOVS} from './lists.js';
import {readRasd, writeRasd, isRasdZip, isEncrypted, RasdError, APP_KEY} from './rasd.js';
import {Vault, setPin as vaultSetPin, unlock as vaultUnlock, hasPin as vaultHasPin,
        setUnitKey, unitKey, hasUnitKey, unlockWithUnitKey, suggestUnitKey} from './vault.js';

/** مفتاح تشفير الملفات المرسلة: مفتاح الوحدة، وإلا المفتاح القديم. */
async function fileKey(){ return (await unitKey(DB.meta)) || APP_KEY; }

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
function go(fn, ...args){ stack.push([fn, args]); render(); }
function back(){ if (stack.length > 1){ stack.pop(); render(); } }
function reset(fn, ...args){ stack = [[fn, args]]; render(); }
async function render(){
  const [fn, args] = stack[stack.length - 1];
  app.innerHTML = '';
  await fn(...args);
  app.scrollTop = 0;
}

function screen(title, bodyHtml, color){
  const wrap = h(`<div style="flex:1;display:flex;flex-direction:column;min-height:100%">
    <div class="topbar" ${color ? `style="background:${color}"` : ''}>
      <button id="_back" aria-label="رجوع">&#8594;</button>
      <h1>${esc(title)}</h1>
      <button id="_share" aria-label="مشاركة">&#8679;</button>
    </div>
    <div class="scroll" id="_body"></div>
  </div>`);
  wrap.querySelector('#_body').innerHTML = bodyHtml;
  app.appendChild(wrap);
  wrap.querySelector('#_back').onclick = back;
  wrap.querySelector('#_share').onclick = () => shareText(title);
  return wrap.querySelector('#_body');
}

function shareText(title){
  const txt = (app.innerText || '').replace(/\n{3,}/g,'\n\n').trim();
  if (navigator.share) navigator.share({title: 'راصد — ' + title, text: txt}).catch(() => {});
  else { navigator.clipboard?.writeText(txt); toast('نُسخت الشاشة'); }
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
  sett:`<svg class="ico" viewBox="0 0 48 48"><path d="M4 11h40v4H4zM4 22h40v4H4zM4 33h40v4H4z"/><circle cx="32" cy="13" r="7"/><circle cx="16" cy="24" r="7"/><circle cx="34" cy="35" r="7"/></svg>`,
  star:`<svg class="ico" viewBox="0 0 48 48"><path d="M24 3l6.5 13.5L45 18.5 34.5 29 37 44l-13-7-13 7 2.5-15L3 18.5l14.5-2z"/></svg>`,
  share:`<svg class="ico" viewBox="0 0 48 48"><circle cx="37" cy="10" r="6"/><circle cx="11" cy="24" r="6"/><circle cx="37" cy="38" r="6"/><path d="M15 21l19-9 2 4-19 9zM15 27l19 9-2 4-19-9z"/></svg>`,
};

/* ===================== شاشة القفل والإعداد ===================== */
async function lockScreen(){
  const has = await vaultHasPin(DB.meta);
  const checkpoint = await DB.meta('checkpoint');
  if (!checkpoint) return setupScreen();
  if (!has) return setPinScreen(true);
  const w = h(`<div class="lock">
    <img src="icons/icon-192.png" alt="راصد" />
    <h1>راصد</h1><p>سيطرة ${esc(checkpoint)}</p>
    <input class="pin" id="pin" type="password" inputmode="numeric" maxlength="12" placeholder="••••••" />
    <div class="err" id="e"></div>
    <button class="btn gold" id="ok">دخول</button>
    <button class="btn" id="forgot" style="margin-top:10px;background:transparent;color:#9aa">نسيت الرمز؟</button>
  </div>`);
  app.appendChild(w);
  const err = w.querySelector('#e'), box = w.querySelector('#pin'), btn = w.querySelector('#ok');
  let busy = false;

  const tryIn = async () => {
    if (busy) return;
    const pin = box.value;
    if (!pin) return;

    // حماية من التخمين: بعد 5 محاولات خاطئة يُقفل الإدخال 30 ثانية،
    // وتتضاعف المدة إن تكرر، حتى لا تُجرَّب كل الاحتمالات بالآلة.
    const until = Number(await DB.meta('lockUntil', 0));
    if (Date.now() < until){
      err.textContent = `محاولات كثيرة خاطئة. انتظر ${Math.ceil((until - Date.now())/1000)} ثانية`;
      box.value = ''; return;
    }

    busy = true; btn.disabled = true;
    err.textContent = 'جارٍ التحقق…';
    // مهلة قصيرة ليُرسم النص قبل الاشتقاق البطيء
    await new Promise(r => setTimeout(r, 30));
    const ok = await vaultUnlock(...META, pin);
    if (ok){
      await DB.setMeta('fails', 0);
      await DB.setMeta('lockUntil', 0);
      await afterUnlock(m => { err.textContent = m; });
      reset(mainScreen);
      return;
    }
    busy = false; btn.disabled = false;
    box.value = '';
    const fails = Number(await DB.meta('fails', 0)) + 1;
    await DB.setMeta('fails', fails);
    if (fails >= 5){
      const steps = Math.min(Math.floor(fails / 5), 5);        // 30 ث، دقيقة، دقيقتان…
      const wait = 30000 * Math.pow(2, steps - 1);
      await DB.setMeta('lockUntil', Date.now() + wait);
      err.textContent = `تم إيقاف الإدخال ${Math.round(wait/1000)} ثانية بسبب كثرة المحاولات`;
    } else {
      err.textContent = `الرمز غير صحيح (${5 - fails} محاولات متبقية)`;
    }
  };
  btn.onclick = tryIn;
  box.onkeydown = e => { if (e.key === 'Enter') tryIn(); };

  w.querySelector('#forgot').onclick = async () => {
    if (!(await hasUnitKey(DB.meta))) return toast('لا يوجد مفتاح وحدة محفوظ على هذا الجهاز');
    const k = prompt('اكتب مفتاح الوحدة لفتح بياناتك:');
    if (!k) return;
    err.textContent = 'جارٍ التحقق…';
    await new Promise(r => setTimeout(r, 30));
    if (await unlockWithUnitKey(DB.meta, k.trim())){
      await afterUnlock(m => { err.textContent = m; });
      toast('فُتحت البيانات بمفتاح الوحدة — غيّر رمزك من الإعدادات');
      reset(mainScreen);
    } else err.textContent = 'مفتاح الوحدة غير صحيح';
  };
}

/** مفتاح الوحدة المُدخل في الإعداد الأول، يُحفظ بعد اختيار الرمز. */
let pendingUnitKey = null;

async function setupScreen(){
  const w = h(`<div class="lock">
    <img src="icons/icon-192.png" alt="راصد" />
    <h1>راصد</h1><p>الإعداد الأول</p>
    <input class="pin" id="cp" style="letter-spacing:normal;font-size:1.15em" placeholder="اسم السيطرة" />
    <p style="font-size:.9em;line-height:1.6;margin:14px 0 6px">مفتاح الوحدة: تُشفَّر به النسخ المرسلة بين سيطرات وحدتك.
      اكتب المفتاح نفسه في كل أجهزة الوحدة. حروف وأرقام إنجليزية، ٦ خانات على الأقل.</p>
    <input class="pin" id="uk" style="letter-spacing:normal;font-size:1.05em" placeholder="مفتاح الوحدة" />
    <button class="btn" id="gen" style="margin-top:8px;background:transparent;color:#9aa">توليد مفتاح قوي</button>
    <div class="err" id="e"></div>
    <button class="btn gold" id="ok">متابعة</button>
  </div>`);
  app.appendChild(w);
  w.querySelector('#gen').onclick = () => { w.querySelector('#uk').value = suggestUnitKey(); };
  w.querySelector('#ok').onclick = async () => {
    const v = w.querySelector('#cp').value.trim();
    const k = w.querySelector('#uk').value.trim();
    if (v.length < 2){ w.querySelector('#e').textContent = 'اكتب اسم السيطرة'; return; }
    if (k.length < 6){ w.querySelector('#e').textContent = 'مفتاح الوحدة ٦ خانات على الأقل'; return; }
    // اشتقاق المفتاح من حروف عربية يختلف بين المتصفح وأندرويد فلا يُفتح الملف
    if (![...k].every(c => c.charCodeAt(0) > 31 && c.charCodeAt(0) < 127)){
      w.querySelector('#e').textContent = 'حروف وأرقام إنجليزية فقط'; return;
    }
    await DB.setMeta('checkpoint', v);
    pendingUnitKey = k;
    reset(setPinScreen, true);
  };
}

async function setPinScreen(first){
  const w = h(`<div class="lock">
    <img src="icons/icon-192.png" alt="راصد" />
    <h1>رمز الدخول</h1><p>اختر رمزاً تتذكّره — أي رمز تريده</p>
    <input class="pin" id="p1" type="password" inputmode="numeric" maxlength="12" placeholder="الرمز" />
    <div style="height:10px"></div>
    <input class="pin" id="p2" type="password" inputmode="numeric" maxlength="12" placeholder="تأكيد الرمز" />
    <div class="err" id="e"></div>
    <button class="btn gold" id="ok">حفظ ودخول</button>
  </div>`);
  app.appendChild(w);
  w.querySelector('#ok').onclick = async () => {
    const a = w.querySelector('#p1').value, b = w.querySelector('#p2').value;
    if (a.length < 4){ w.querySelector('#e').textContent = 'الرمز 4 أرقام فأكثر'; return; }
    if (a !== b){ w.querySelector('#e').textContent = 'الرمزان غير متطابقين'; return; }
    w.querySelector('#e').textContent = 'جارٍ حفظ الرمز…';
    await new Promise(r => setTimeout(r, 30));
    await vaultSetPin(DB.meta, DB.setMeta, a);
    if (pendingUnitKey){ await setUnitKey(DB.meta, DB.setMeta, pendingUnitKey); pendingUnitKey = null; }
    await afterUnlock(m => { w.querySelector('#e').textContent = m; });
    toast('تم حفظ الرمز');
    reset(mainScreen);
  };
}

/* ===================== الشاشة الرئيسية ===================== */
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
      <button class="share" id="sh">&#8679;</button>
      <div class="lbl">سيطرة</div>
      <div class="name">${esc(cp)}</div>
      <div class="day">${esc(T.dateOnly(Date.now()))}</div>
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
        <div class="stat"><b style="color:var(--primary)">${today}</b><span>عجلات اليوم (الكلي ${visits.length})</span></div>
        <div class="stat"><b style="color:var(--danger)">${repeated}</b><span>عجلات متكررة</span></div>
      </div>
      <button class="tile name" id="bName">${ICO.name}
        <span class="txt"><span class="t">فحص الاسم</span>
        <span class="s">اعرف سجل السائق قبل فحص العجلة</span></span></button>
      <button class="tile reg" id="bReg">${ICO.truck}
        <span class="txt"><span class="t">فحص العجلة</span>
        <span class="s">تصوير • تسجيل اللوحة • كشف التكرار</span></span></button>
      <button class="tile quota" id="bQuota">${ICO.quota}
        <span class="txt"><span class="t">الحصص النفطية والتعهدات</span>
        <span class="s">${qc ? `حصص: ${q1} • تعهدات: ${q2}` : '◀ سجّل الحصص المقررة والتعهدات'}</span></span>
        <span class="n">${qc}</span></button>
      <div class="half">
        <button class="tile hist" id="bHist">${ICO.hist}<span class="t">سجل العجلات</span></button>
        <button class="tile sett" id="bSett">${ICO.sett}<span class="t">الإعدادات</span></button>
      </div>
      <button class="tile watch" id="bWatch">${ICO.star}
        <span class="txt"><span class="t">قائمة المتابعة والتوصيات</span>
        <span class="s">${wc ? 'مركبات مطلوب التركيز عليها' : '◀ أضف مركبات يجب التركيز عليها'}</span></span>
        <span class="n">${wc}</span></button>
      <button class="tile data" id="bData">${ICO.share}
        <span class="txt"><span class="t">إرسال واستلام البيانات</span>
        <span class="s">${ds ? `النسخ المستلمة: ${ds}` : 'حفظ نسخة أو استلام نسخة من هاتف آخر'}</span></span></button>
    </div></div>`);
  app.appendChild(w);
  w.querySelector('#sh').onclick = () => shareText('الشاشة الرئيسية');
  w.querySelector('#tipX')?.addEventListener('click', async () => {
    await DB.setMeta('hideInstallTip', true); render();
  });
  w.querySelector('#bName').onclick = () => go(nameCheckScreen);
  w.querySelector('#bReg').onclick = () => go(registerScreen);
  w.querySelector('#bQuota').onclick = () => go(quotaScreen);
  w.querySelector('#bHist').onclick = () => go(historyScreen);
  w.querySelector('#bSett').onclick = () => go(settingsScreen);
  w.querySelector('#bWatch').onclick = () => go(watchScreen);
  w.querySelector('#bData').onclick = () => go(dataScreen);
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
    <button class="btn light" id="bOnly">فحص بدون حفظ</button>
    <button class="btn w2" id="bSave">🔍 فحص وحفظ</button></div>`);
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
  $('#bOnly').onclick = () => start(false);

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

/* ===================== فحص الاسم ===================== */
async function nameCheckScreen(){
  const body = screen('فحص الاسم', `
    ${field('اسم السائق','nm',{ph:'الاسم الثلاثي'})}
    ${chipRow('rng',[['all','السجل الكامل'],['today','سجل اليوم']],'all')}
    <button class="btn" id="go">🔍 فحص الاسم</button>
    <div id="out" style="margin-top:14px"></div>`);
  let rng = 'all';
  onChips('rng', k => rng = k);
  const run = async () => {
    const nm = val('nm');
    if (T.name(nm).length < 2){ toast('اكتب الاسم'); return; }
    const since = rng === 'today' ? T.startOfDay() : 0;
    const list = (await DB.searchDriver(nm)).filter(v => v.createdAt >= since);
    const hits = await DB.findWatch('', nm);
    const plates = new Set(list.map(v => v.plateKey));
    let html = '';
    if (hits.length) html += hits.map(({w:x}) =>
      `<div class="note orange"><b>⭐ مطلوب للمتابعة</b><br>${esc(x.reason)}</div>`).join('');
    if (!list.length) html += `<div class="note grey">لا يوجد سجل بهذا الاسم في ${rng==='today'?'سجل اليوم':'السجل الكامل'}.</div>`;
    else {
      html += `<div class="note teal"><b>عدد السجلات: ${list.length}</b><br>
        عدد اللوحات المختلفة: ${plates.size}<br>آخر مرور: ${esc(T.dateTime(list[0].createdAt))}</div>`;
      if (plates.size > 1) html += `<div class="note orange"><b>⚠ هذا الاسم ظهر على ${plates.size} لوحات مختلفة</b></div>`;
      html += list.map(v => visitItem(v)).join('');
    }
    $('#out').innerHTML = html;
    $$('#out .item').forEach((el,i) => el.onclick = () => go(detailScreen, list[i].id));
  };
  $('#go').onclick = run;
  $('#nm').onkeydown = e => { if (e.key === 'Enter') run(); };
  body.parentElement.querySelector('.topbar').style.background = 'var(--tile-name)';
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
async function historyScreen(){
  const body = screen('سجل العجلات', `
    ${field('بحث: رقم لوحة، اسم سائق، لون، مادة...','q')}
    ${chipRow('rng',[['all','السجل الكامل'],['today','اليوم'],['day','يوم محدّد']],'all')}
    <div id="srcRow"></div>
    <button class="btn sm grey" id="calBtn" style="margin-bottom:10px">📅 التقويم</button>
    <div id="calBox" style="display:none"></div>
    <div class="count" id="cnt"></div>
    <div id="list"></div>`, 'var(--tile-history)');
  let rng = 'all', picked = null, cal = new Date(), src = 'all';
  const all = await DB.visits();
  const names = await DB.datasetNames();
  const hasReceived = all.some(v => Number(v.source || 0) > 0);
  if (hasReceived){
    $('#srcRow').innerHTML = chipRow('src',
      [['all','الكل'],['mine','نسختي'],['received','النسخ المستلمة']],'all');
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
    const q = val('q');
    if (q){
      const p = T.plate(q), n = T.name(q);
      list = list.filter(v => (p && (v.plateKey||'').includes(p)) || (n && (v.driverNorm||'').includes(n)) ||
        [v.color,v.carType,v.material,v.officer,v.notes].some(x => (x||'').includes(q)));
    }
    $('#cnt').textContent = (rng === 'day' && picked ? `يوم ${T.dateOnly(picked)} — ` : '') +
      `عدد السجلات: ${list.length}`;
    $('#list').innerHTML = list.length ? list.map(v => visitItem(v, names)).join('')
      : '<div class="empty">لا توجد سجلات مطابقة.</div>';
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
  $('#q').oninput = refresh;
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
async function watchScreen(){
  const body = screen('قائمة المتابعة والتوصيات', `
    <div class="note orange">المركبات المطلوب التركيز عليها. عند فحص أي عجلة يطابق رقمها أو اسم سائقها توصية هنا، يظهر تنبيه مع نص التوصية.</div>
    ${field('بحث','q')}
    <div class="count" id="cnt"></div>
    <div id="list"></div>
    <button class="btn watch" id="add" style="margin-top:12px">+ إضافة توصية</button>`, 'var(--watch)');
  const draw = async () => {
    const q = val('q');
    let list = await DB.watches();
    if (q) list = list.filter(w => [w.number, w.extra, w.driver, w.reason, w.color, w.carType, w.addedBy]
      .some(x => (x || '').includes(q)));
    $('#cnt').textContent = `عدد التوصيات: ${list.length}`;
    const pc = p => p === 1 ? 'var(--danger)' : p === 2 ? 'var(--watch)' : 'var(--primary)';
    const pl = p => p === 1 ? 'عالية' : p === 2 ? 'متوسطة' : 'عادية';
    $('#list').innerHTML = list.length ? list.map(w => `
      <div class="item"><div class="stripe" style="background:${pc(w.priority)}"></div><div class="body">
        <div class="hd">${w.number ? `<span class="plate">${esc([w.number, w.extra].filter(Boolean).join(' '))}</span>` : ''}
          <span class="nm">${esc(w.driver || '')}</span>
          <span class="badge" style="background:${pc(w.priority)}">أهمية ${pl(w.priority)}</span></div>
        <div class="txt">⭐ ${esc(w.reason)}</div>
        <div class="meta">${esc(T.dateOnly(w.createdAt))}${w.addedBy ? ' • الموصي: ' + esc(w.addedBy) : ''}</div>
      </div></div>`).join('')
      : '<div class="empty">لا توجد توصيات بعد.\nاضغط «إضافة توصية» لإضافة مركبة يجب التركيز عليها.</div>';
    $$('#list .item').forEach((el,i) => el.onclick = () => go(watchEditScreen, list[i].id));
  };
  $('#q').oninput = draw;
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
    </div>`, 'var(--watch)');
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
function quotaStatus(q, now = Date.now()){
  if (!q.endAt) return {bad:false, txt:'سارية بلا تاريخ انتهاء'};
  const left = Math.floor((q.endAt - now) / 86400000);
  if (left < 0) return {bad:true, txt:`منتهية منذ ${T.days(-left)}`};
  if (left === 0) return {bad:false, txt:'تنتهي اليوم'};
  if (left <= 7) return {bad:false, txt:`تنتهي خلال ${T.days(left)}`};
  return {bad:false, txt:`سارية حتى ${T.dateOnly(q.endAt).split(' ')[1]}`};
}

async function quotaScreen(){
  screen('الحصص النفطية والتعهدات', `
    <div class="note teal">سجل الحصص النفطية المقررة والتعهدات الخطية. اكتب رقم العجلة أو اسم صاحب الحصة لتجدها بسرعة أثناء الفحص.</div>
    ${field('بحث: اسم، رقم عجلة، رقم كتاب، مادة...','q')}
    ${chipRow('kd',[['0','الكل'],['1','الحصص النفطية'],['2','التعهدات']],'0')}
    <div class="count" id="cnt"></div>
    <div id="list"></div>
    <button class="btn quota" id="add" style="margin-top:12px">+ إضافة حصة أو تعهّد</button>`, 'var(--quota)');
  let kd = '0';
  const draw = async () => {
    let list = await DB.quotas();
    if (kd !== '0') list = list.filter(q => String(q.kind || 1) === kd);
    const s = val('q');
    if (s) list = list.filter(q => [q.holder, q.number, q.extra, q.material, q.docNumber, q.issuer, q.notes, q.addedBy]
      .some(x => (x || '').includes(s)));
    const expired = list.filter(q => quotaStatus(q).bad).length;
    $('#cnt').textContent = list.length ? `عدد السجلات: ${list.length}` + (expired ? ` • منتهية: ${expired}` : '') : '';
    $('#list').innerHTML = list.length ? list.map(q => {
      const pledge = q.kind === 2, col = pledge ? 'var(--pledge)' : 'var(--quota)';
      const st = quotaStatus(q);
      const body = [q.material, q.amount && 'الكمية: ' + q.amount, q.docNumber && 'كتاب رقم: ' + q.docNumber,
        q.issuer, q.notes].filter(Boolean).join('\n');
      return `<div class="item"><div class="stripe" style="background:${col}"></div><div class="body">
        <div class="hd"><span class="nm">${esc(q.holder)}</span>
          <span class="badge" style="background:${col}">${pledge ? 'تعهّد' : 'حصة نفطية'}</span></div>
        ${q.number ? `<div style="margin-top:6px"><span class="plate">${esc([q.number,q.extra].filter(Boolean).join(' '))}</span></div>` : ''}
        ${body ? `<div class="txt">${esc(body)}</div>` : ''}
        <div style="margin-top:6px;font-weight:800;color:${st.bad ? 'var(--danger)' : 'var(--ok)'}">
          ${st.bad ? '⚠ ' : '✔ '}${esc(st.txt)}</div>
        <div class="meta">${esc(T.dateOnly(q.createdAt))}${q.addedBy ? ' • سجّلها: ' + esc(q.addedBy) : ''}</div>
      </div></div>`;
    }).join('') : '<div class="empty">لا توجد حصص أو تعهدات مسجّلة بعد.\nاضغط «إضافة» لتسجيل حصة نفطية أو تعهّد.</div>';
    $$('#list .item').forEach((el,i) => el.onclick = () => go(quotaEditScreen, list[i].id));
  };
  onChips('kd', k => { kd = k; draw(); });
  $('#q').oninput = draw;
  $('#add').onclick = () => go(quotaEditScreen, null);
  await draw();
}

async function quotaEditScreen(id){
  const q = id ? await DB.get('quota', id) : null;
  const d = q || {};
  const officer = await DB.meta('lastOfficer','');
  const dv = ms => ms ? new Date(ms - new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,10) : '';
  screen(q ? 'تعديل السجل' : 'إضافة حصة أو تعهّد', `
    <div class="sec">نوع السجل</div>
    ${chipRow('kd',[['1','حصة نفطية'],['2','تعهّد']], String(d.kind || 1))}
    <div class="sec">صاحب الحصة أو المتعهّد</div>
    ${field('الاسم الثلاثي أو اسم الجهة *','holder',{value: d.holder || ''})}
    ${field('الجهة المانحة / الجهة المستلمة للتعهّد','issuer',{value: d.issuer || ''})}
    <div class="sec">العجلة (اختياري)</div>
    <div class="row g2">
      <div class="w12">${field('رقم العجلة','number',{mode:'numeric', value: d.number || ''})}</div>
      <div>${field('المحافظة/الحرف','extra',{value: d.extra || ''})}</div>
    </div>
    <div class="sec">المادة والكمية</div>
    <div class="row">
      <div>${picker('نوع المادة','material',MATERIALS, d.material || '')}</div>
      <div>${field('الكمية المقررة (لتر)','amount',{value: d.amount || ''})}</div>
    </div>
    ${field('رقم الكتاب أو التعهّد','doc',{value: d.docNumber || ''})}
    <div class="sec">مدة السريان</div>
    <div class="row">
      <div>${field('من','start',{type:'date', value: dv(d.startAt)})}</div>
      <div>${field('إلى','end',{type:'date', value: dv(d.endAt)})}</div>
    </div>
    <div class="hint">اتركهما فارغين إن كانت سارية بلا تاريخ انتهاء</div>
    <div class="sec">ملاحظات</div>
    ${field('تفاصيل إضافية','notes',{area:true, value: d.notes || '',
      hint:'مثال: الحصة شهرية ولا تُصرف مرتين في نفس الشهر'})}
    ${field('المنتسب الذي سجّل','by',{value: d.addedBy || officer})}
    <div class="err" id="err"></div>
    <div class="row" style="margin-top:10px">
      ${q ? '<button class="btn red" id="del">حذف</button>' : ''}
      <button class="btn quota" id="save" style="flex:2">حفظ</button>
    </div>`, 'var(--quota)');
  await wirePicker('material','materials',MATERIALS);
  onChips('kd', () => {});
  $('#save').onclick = async () => {
    const holder = val('holder');
    if (holder.length < 2){ $('#err').textContent = 'اكتب اسم صاحب الحصة أو المتعهّد'; return; }
    const s = val('start') ? new Date(val('start')).getTime() : 0;
    const e = val('end') ? new Date(val('end')).getTime() : 0;
    if (s && e && e < s){ $('#err').textContent = 'تاريخ الانتهاء قبل تاريخ البداية'; return; }
    await DB.addQuota({
      id: q ? q.id : undefined, kind: +chipVal('kd'), holder, issuer: val('issuer'),
      number: val('number'), extra: val('extra'), material: val('material'),
      amount: val('amount'), docNumber: val('doc'), startAt: s, endAt: e,
      notes: val('notes'), addedBy: val('by'), createdAt: q ? q.createdAt : Date.now(),
    });
    toast('تم الحفظ'); back();
  };
  $('#del')?.addEventListener('click', async () => {
    if (await confirmBox('حذف السجل', `${q.kind === 2 ? 'تعهّد' : 'حصة نفطية'} — ${q.holder}`)){
      await DB.del('quota', q.id); toast('تم الحذف'); back();
    }
  });
}

/* ===================== الإعدادات ===================== */
async function settingsScreen(){
  const cp = await DB.meta('checkpoint','');
  const sound = await DB.meta('alarmSound', true);
  const fs = await DB.meta('fontScale', 1);
  const n = (await DB.visits()).length;
  const use = await DB.photoUsage();
  const plain = await DB.plainCount();
  const uk = await unitKey(DB.meta);
  const mb = x => (x / 1048576).toFixed(1);
  screen('الإعدادات', `
    <div class="sec">السيطرة</div>
    <div class="card">${field('اسم السيطرة','cp',{value: cp})}
      <button class="btn sm" id="saveCp">حفظ الاسم</button></div>

    <div class="sec">الأمان</div>
    <div class="card">
      <b>تغيير رمز الدخول</b>
      <div class="hint">بيانات العجلات لا تتأثر بتغيير الرمز</div>
      ${field('الرمز الحالي','op',{type:'password'})}
      ${field('الرمز الجديد','np',{type:'password'})}
      ${field('تأكيد الرمز الجديد','np2',{type:'password'})}
      <div class="err" id="pe"></div>
      <button class="btn sm" id="savePin">تغيير الرمز</button>
    </div>

    <div class="sec">التشفير</div>
    <div class="card">
      <b>${plain ? 'بعض البيانات غير مشفّرة ⚠️' : 'البيانات مشفّرة داخل الجهاز ✅'}</b>
      <div class="hint">${plain
        ? `بقي <b>${plain}</b> سجلاً أو صورة من نسخة سابقة بلا تشفير. اضغط لتشفيرها الآن.`
        : 'كل السجلات والصور محفوظة مشفّرة بمفتاح يفتحه رمزك، فلا تُقرأ من مخزن المتصفح بغيره.'}</div>
      ${plain ? '<button class="btn sm" id="encOld">تشفير ما تبقّى</button>' : ''}
      <div style="height:10px"></div>
      <b>مفتاح الوحدة</b>
      <div class="hint">${uk
        ? `مضبوط: <code style="direction:ltr;display:inline-block">${esc(uk)}</code> — النسخ المرسلة تُشفَّر به.
           اكتبه نفسه في كل أجهزة وحدتك.`
        : '⚠️ غير مضبوط: النسخ المرسلة تُشفَّر بمفتاح قديم معروف. اضبطه الآن.'}</div>
      ${field('مفتاح الوحدة','ukf',{value: uk || ''})}
      <div class="err" id="uke"></div>
      <button class="btn sm" id="saveUk">حفظ مفتاح الوحدة</button>
      <button class="btn sm" id="genUk" style="background:transparent;color:#9aa">توليد مفتاح قوي</button>
      <div class="fname" id="ukmsg"></div>
    </div>

    <div class="sec">التنبيه</div>
    <div class="card" style="display:flex;align-items:center;gap:12px">
      <div style="flex:1"><b>صوت الإنذار عند المطابقة</b>
        <div class="hint" style="margin:2px 0 0">عند الإيقاف يبقى الإنذار مرئياً بدون صوت</div></div>
      <input type="checkbox" id="snd" ${sound ? 'checked' : ''} style="width:28px;height:28px" />
    </div>

    <div class="sec">مساحة الصور</div>
    <div class="card">
      <b>الصور المحفوظة: ${use.count}</b>
      <div class="hint">تشغل ${mb(use.bytes)} ميغابايت من الهاتف.</div>
      ${use.big
        ? `<div class="hint">منها <b>${use.big}</b> صورة محفوظة بحجمها الأصلي من إصدار قديم.
             تصغيرها يوفّر مساحة كبيرة ولا يمس السجلات.</div>
           <button class="btn sm" id="shrink">ضغط الصور القديمة (${use.big})</button>`
        : '<div class="hint">كل الصور مصغّرة — لا حاجة لإجراء.</div>'}
      <div class="fname" id="shmsg"></div>
    </div>

    <div class="sec">المظهر</div>
    <div class="card">
      <b>حجم الخط</b>
      ${chipRow('fs',[['0.9','صغير'],['1','عادي'],['1.15','كبير'],['1.3','كبير جداً']], String(fs))}
    </div>

    <div class="sec">عن التطبيق</div>
    <div class="card">
      <b>سياسة الاستخدام</b>
      <div class="hint" style="white-space:pre-line;margin-top:6px">١) هذا التطبيق أداة عمل رسمية مخصّصة لمنتسبي السيطرة، ويُستخدم ضمن المهام المصرّح بها فقط.
٢) جميع البيانات والصور تُحفظ داخل هذا الهاتف فقط ولا تُرسل إلى الإنترنت.
٣) مراعاة الأرقام تبقى وسيلة مساعدة، والمسؤولية في التحقق النهائي تقع على المنتسب.
٤) الحفاظ على سرية رمز الدخول مسؤولية المستخدم.</div>
      <hr class="sep">
      <div class="hint">راصد — نسخة الويب 2.23<br>عدد سجلات العجلات: ${n}</div>
    </div>
    <div style="text-align:center;color:var(--primary);font-weight:800;margin:16px 0">
      تم صنع التطبيق وتطويره بواسطة أحمد أبو حياة</div>`);

  $('#shrink')?.addEventListener('click', async () => {
    const btn = $('#shrink'); btn.disabled = true;
    const r = await DB.shrinkOldPhotos(shrinkImage,
      (i, t) => { $('#shmsg').textContent = `جارٍ الضغط… ${i} من ${t}`; });
    $('#shmsg').textContent = `✔ ضُغطت ${r.done} صورة وتوفّر ${(r.saved / 1048576).toFixed(1)} ميغابايت`;
    toast('تم تصغير الصور');
    setTimeout(() => render(), 1800);
  });

  $('#saveCp').onclick = async () => {
    const v = val('cp'); if (v.length < 2){ toast('اكتب اسم السيطرة'); return; }
    await DB.setMeta('checkpoint', v); toast('تم الحفظ');
  };
  if ($('#encOld')) $('#encOld').onclick = async () => {
    $('#shmsg').textContent = 'جارٍ التشفير…';
    const n = await DB.encryptOld(d => { $('#shmsg').textContent = `جارٍ التشفير… ${d}`; });
    toast(`شُفّر ${n} عنصراً`);
    reset(settingsScreen);
  };
  $('#genUk').onclick = () => { $('#ukf').value = suggestUnitKey(); };
  $('#saveUk').onclick = async () => {
    const k = $('#ukf').value.trim();
    if (k.length < 6){ $('#uke').textContent = 'المفتاح ٦ خانات على الأقل'; return; }
    if (![...k].every(c => c.charCodeAt(0) > 31 && c.charCodeAt(0) < 127)){
      $('#uke').textContent = 'حروف وأرقام إنجليزية فقط، ليُفتح على الأندرويد أيضاً'; return;
    }
    if (!Vault.isOpen){ $('#uke').textContent = 'أدخل رمزك أولاً'; return; }
    $('#uke').textContent = '';
    $('#ukmsg').textContent = 'جارٍ الحفظ…';
    await new Promise(r => setTimeout(r, 30));
    await setUnitKey(DB.meta, DB.setMeta, k);
    $('#ukmsg').textContent = '';
    toast('حُفظ مفتاح الوحدة — اكتبه في كل أجهزة وحدتك');
    reset(settingsScreen);
  };
  $('#savePin').onclick = async () => {
    if (val('np').length < 4){ $('#pe').textContent = 'الرمز الجديد 4 أرقام فأكثر'; return; }
    if (val('np') !== val('np2')){ $('#pe').textContent = 'الرمزان غير متطابقين'; return; }
    $('#pe').textContent = 'جارٍ التحقق…';
    await new Promise(r => setTimeout(r, 30));
    if (!(await vaultUnlock(...META, val('op')))){
      $('#pe').textContent = 'الرمز الحالي غير صحيح'; return; }
    // الخزنة مفتوحة: يُعاد تغليف مفتاح البيانات نفسه، فلا تُمسّ أي سجلة
    await vaultSetPin(DB.meta, DB.setMeta, val('np'));
    $('#pe').textContent = ''; toast('تم تغيير الرمز — بياناتك كما هي');
  };
  $('#snd').onchange = async e => { await DB.setMeta('alarmSound', e.target.checked); if (e.target.checked) alarmBeep(1); };
  onChips('fs', async k => { await DB.setMeta('fontScale', +k); applyFont(+k); });
}

function applyFont(scale){ document.documentElement.style.setProperty('--fs', scale); }

/* ===================== إرسال واستلام البيانات ===================== */
/** علامة «بلا صور» عند اختيار نطاق صور الإرسال. */
const PH_NONE = Number.MAX_SAFE_INTEGER;

async function dataScreen(){
  const mine = await DB.visits('mine');
  const sets = await DB.datasets();
  const counts = {};
  for (const v of await DB.visits()) {
    const k = Number(v.source || 0); counts[k] = (counts[k] || 0) + 1;
  }
  screen('إرسال واستلام البيانات', `
    <div class="note grey">احفظ نسخة من سجلك في ملف وأرسلها لهاتف آخر بأي وسيلة.
النسخة المستلمة تبقى <b>منفصلة باسم صاحبها</b> ولا تختلط بسجلك.
الصور لا تدخل في الملف لتبقى النسخة خفيفة.</div>

    <div class="card">
      <b>نسختي</b>
      <div class="hint">عجلات: ${mine.length} • توصيات: ${(await DB.all('watch')).filter(x => !Number(x.source||0)).length} • حصص وتعهدات: ${(await DB.all('quota')).filter(x => !Number(x.source||0)).length}</div>
      <div class="hint">تُرسل صور كل العجلات مصغّرة، وصور عجلات الخطورة العالية بجودة أعلى.</div>
      <button class="btn sm" id="exp">💾 تجهيز ملف للإرسال</button>
      <button class="btn sm out" id="pdf" style="margin-top:8px">🖨️ تقرير PDF للقراءة والطباعة</button>
      <div class="fname" id="ename"></div>
    </div>

    <div class="card">
      <b>استلام نسخة</b>
      <div class="hint">يقبل ملفات <bdi dir="ltr">.rasd</bdi> و<bdi dir="ltr">.json</bdi> من الأندرويد والآيفون، مع الصور.</div>
      <div class="hint" style="background:#F1F6F3;border-radius:12px;padding:10px;margin-bottom:10px">
        <b>من واتساب على الآيفون:</b> انقر الملف في المحادثة ← زر المشاركة ⬆️
        ← «حفظ في الملفات»، ثم عد إلى هنا واختره.
        <br>نظام الآيفون لا يسمح لتطبيق من المتصفح بفتح الملف مباشرة من واتساب.
      </div>
      <input type="file" id="imp" hidden />
      <button class="filebtn" id="pick">📂 اختر ملف النسخة</button>
      <div class="fname" id="fname"></div>
    </div>

    <div class="sec">النسخ المستلمة</div>
    <div id="sets"></div>`, 'var(--tile-data)');

  const drawSets = async () => {
    const list = await DB.datasets();
    const c = {};
    for (const v of await DB.visits()) { const k = Number(v.source || 0); c[k] = (c[k] || 0) + 1; }
    $('#sets').innerHTML = list.length ? list.map(d => `
      <div class="item" data-id="${d.id}"><div class="stripe" style="background:var(--tile-data)"></div>
      <div class="body">
        <div class="hd"><span class="nm">📁 ${esc(d.name)}</span>
          <span class="badge" style="background:var(--tile-data)">${c[d.id] || 0} سجل</span></div>
        <div class="meta">استُلمت ${esc(T.dateOnly(d.importedAt))}${d.origin ? ' • من: ' + esc(d.origin) : ''}</div>
        <div class="row" style="margin-top:10px">
          <button class="btn sm grey" data-act="pdf">تقرير PDF</button>
          <button class="btn sm red" data-act="del">حذف النسخة</button>
        </div>
      </div></div>`).join('')
      : '<div class="empty">لم تستلم أي نسخة بعد.</div>';
    $$('#sets .item').forEach(el => {
      const id = +el.dataset.id;
      el.querySelector('[data-act="pdf"]').onclick = e => { e.stopPropagation(); go(reportScreen, id); };
      el.querySelector('[data-act="del"]').onclick = async e => {
        e.stopPropagation();
        const d = list.find(x => x.id === id);
        if (await confirmBox('حذف النسخة المستلمة',
          `${d.name}\n\nتُحذف النسخة وكل سجلاتها. سجلك أنت لا يتأثر.`)){
          const n = await DB.deleteDataset(id);
          toast(`حُذفت النسخة و${n} سجلاً`); render();
        }
      };
    });
  };
  await drawSets();

  $('#pdf').onclick = () => go(reportScreen, 0);

  $('#exp').onclick = async () => {
    const visits = await DB.visits('mine');
    if (!visits.length){ toast('لا توجد سجلات في نسختك'); return; }
    // السجلات تُرسل كلها دائماً؛ الاختيار للصور وحدها لأنها هي الحجم
    const since = await askPhotoRange(visits);
    if (since === null) return;
    const say = t => { $('#ename').textContent = t; };
    say('جارٍ تجهيز الملف…');
    try{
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
      }, await fileKey(), (i, n) => { if (i % 5 === 0 || i === n) say(`جارٍ تجهيز الملف… ${i} من ${n}`); });

      const name = `rasd-${new Date().toISOString().slice(0,10)}.rasd`;
      const blob = new Blob([bytes], {type:'application/octet-stream'});
      const file = new File([blob], name, {type:'application/octet-stream'});
      const mb = (blob.size / 1048576).toFixed(1);
      const done = `✔ جُهّز الملف: <bdi dir="ltr">${esc(name)}</bdi><br>` +
        `${visits.length} سجلاً • ${mb} ميغابايت<br>` +
        (pics ? `مع ${pics} صورة` : 'بلا صور') +
        '<br>الملف مُشفّر بمفتاح وحدتكم، ويفتحه تلقائياً كل جهاز ضُبط عليه المفتاح نفسه — بلا كلمة مرور.';

      if (navigator.canShare?.({files:[file]})){
        await navigator.share({files:[file], title:'نسخة راصد'}).catch(()=>{});
        $('#ename').innerHTML = done;
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      $('#ename').innerHTML = done;
      toast('حُفظت النسخة');
    }catch(err){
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

  /** ملف الأندرويد: أرشيف .rasd، قد يكون محمياً بكلمة مرور. */
  async function readAndroidFile(bytes, fileName){
    try {
      return await readRasd(bytes, await fileKey());
    } catch (err) {
      // ملف أُرسل قبل ضبط مفتاح الوحدة: يُجرَّب المفتاح القديم
      if (err instanceof RasdError && err.code === 'bad-password'){
        try { return await readRasd(bytes, APP_KEY); } catch { /* ليس هو أيضاً */ }
      }
      // نسخة قديمة شفّرها المرسل بكلمة مرور اختارها
      if (err instanceof RasdError && (err.code === 'needs-password' || err.code === 'bad-password')){
        const pw = await askPassword(fileName);
        if (pw === null) { $('#fname').innerHTML = 'أُلغي الاستلام.'; return null; }
        $('#fname').innerHTML = 'جارٍ فكّ التشفير…';
        return await readRasd(bytes, pw);
      }
      throw err;
    }
  }

  /** يحفظ النسخة المقروءة كنسخة مستلمة مستقلة. */
  async function storeDataset(d, say){
    if (d.exportId && d.exportId === await myExportId()){
      say('✗ هذا الملف صادر من هذا الهاتف نفسه.'); return;
    }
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

    // يُعاد رسم الشاشة أولاً، ثم تُكتب النتيجة، وإلا مسحها الرسم
    await render();
    $('#fname').innerHTML =
      `✔ استُلمت النسخة «${esc(name)}»: ${n} سجلاً` + (pics ? ` و${pics} صورة` : ' بلا صور');
    toast(`استُلمت النسخة: ${n} سجلاً`);
  }

  /**
   * يسأل عن صور أي الأيام تُرفع. يُرجع طابع الوقت الأدنى،
   * أو PH_NONE بلا صور، أو null عند الإلغاء.
   */
  function askPhotoRange(visits){
    const day = 86400000, t0 = T.startOfDay(Date.now());
    const opts = [
      ['0',   'كل الصور',        0],
      ['1',   'صور اليوم',      t0],
      ['3',   'صور آخر 3 أيام', t0 - 2 * day],
      ['7',   'صور آخر أسبوع', t0 - 6 * day],
      ['n',   'بلا صور',          PH_NONE],
    ];
    const rows = opts.map(([k, lbl, from]) => {
      const c = from === PH_NONE ? 0
        : visits.filter(v => Number(v.photo) && v.createdAt >= from).length;
      const size = c ? ` — ${c} صورة نحو ${(c * 82 / 1024).toFixed(1)} م.ب` : ' — أصغر ملف';
      return `<button class="chip" data-k="${k}" style="display:block;width:100%;text-align:right;margin-bottom:8px">
        <b>${lbl}</b><span style="color:var(--muted);font-weight:400">${esc(size)}</span></button>`;
    }).join('');

    return new Promise(resolve => {
      const m = modal(`
        <h2>صور أي الأيام تُرسل؟</h2>
        <div class="hint">سجلات العجلات كلها (${visits.length}) تُرسل على كل حال،
          وهذا الاختيار للصور وحدها لأنها تحدّد حجم الملف.</div>
        ${rows}
        <button class="btn out" id="pno" style="width:100%;margin-top:4px">إلغاء</button>`);
      m.card.querySelectorAll('.chip').forEach(b => b.onclick = () => {
        const o = opts.find(x => x[0] === b.dataset.k);
        m.close(); resolve(o[2]);
      });
      $('#pno').onclick = () => { m.close(); resolve(null); };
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
    if (!(err instanceof RasdError)) return 'تعذّرت قراءة الملف — تأكد أنه ملف نسخة من راصد';
    switch (err.code){
      case 'bad-password': return 'كلمة المرور غير صحيحة، أو الملف تغيّر أثناء الإرسال. اطلب إرساله ثانية.';
      case 'old-safari':   return 'نظام هذا الآيفون قديم ولا يفك ضغط ملفات الأندرويد. حدّثه، أو اطلب ملف آيفون بدل ملف الأندرويد.';
      case 'not-rasd':     return 'هذا ليس ملف نسخة من راصد. تأكد أنك أرسلت الملف نفسه لا صورة عنه.';
      default:             return err.message || 'تعذّرت قراءة الملف';
    }
  }

  /** نافذة إدخال كلمة مرور الملف؛ تُرجع null عند الإلغاء. */
  function askPassword(fileName){
    return new Promise(resolve => {
      const m = modal(`
        <h2>نسخة قديمة بكلمة مرور</h2>
        <div class="hint"><bdi dir="ltr">${esc(fileName)}</bdi><br>
          هذا الملف من إصدار قديم يضع له المرسل كلمة مرور.
          أدخلها، أو اطلب منه إرسالها من الإصدار الجديد.</div>
        <input class="inp" type="password" id="fpw" inputmode="text" autocomplete="off" placeholder="كلمة المرور" />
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
      <div class="rfoot">راصد — تم صنع التطبيق وتطويره بواسطة أحمد أبو حياة</div>`;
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
  reset(lockScreen);
})();
