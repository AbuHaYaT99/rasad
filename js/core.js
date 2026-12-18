/* راصد — الأساس: توحيد النصوص، قاعدة البيانات داخل الهاتف، وأدوات الواجهة.
   كل البيانات تبقى داخل الجهاز ولا تُرسل إلى أي خادم. */

import { Vault, seal, unseal } from './vault.js';

/* ===================== توحيد النصوص (نفس منطق نسخة أندرويد) ===================== */
export const T = {
  westernDigits(s){
    return String(s ?? '').replace(/[٠-٩۰-۹]/g, c => {
      const code = c.charCodeAt(0);
      const base = code >= 0x06F0 ? 0x06F0 : 0x0660;
      return String(code - base);
    });
  },
  arabicDigits(s){
    return String(s ?? '').replace(/[0-9]/g, d => String.fromCharCode(0x0660 + (+d)));
  },
  letters(s){
    return String(s ?? '')
      .replace(/[ً-ْٰـ]/g,'')
      .replace(/[أإآٱ]/g,'ا')
      .replace(/ة/g,'ه')
      .replace(/ى/g,'ي')
      .replace(/ؤ/g,'و')
      .replace(/ئ/g,'ي')
      .replace(/ک/g,'ك')
      .replace(/ی/g,'ي');
  },
  plate(s){
    return T.letters(T.westernDigits(s)).toUpperCase()
      .replace(/[^0-9A-Z؀-ۿ]/g,'');
  },
  digits(s){ return T.westernDigits(s).replace(/[^0-9]/g,''); },
  name(s){
    return T.letters(String(s ?? '').trim()).toLowerCase()
      .replace(/\s+/g,' ').replace(/عبد\s+ال/g,'عبدال');
  },
  color(s){ return T.letters(String(s ?? '').trim()); },

  platePretty(kind, number, letter, code, gov){
    const n = T.digits(number);
    if (kind === 'old') return [n, (letter||'').trim(), (gov||'').trim()].filter(Boolean).join(' ');
    return [T.digits(code), (letter||'').trim().toUpperCase(), n].filter(Boolean).join(' ');
  },
  plateKey(kind, number, letter, code, gov){
    const n = T.digits(number);
    return kind === 'old'
      ? 'Q' + n + T.plate(letter) + T.plate(gov)
      : 'J' + T.digits(code) + T.plate(letter) + n;
  },

  GOV: {'11':'بغداد','12':'نينوى','13':'ميسان','14':'البصرة','15':'الأنبار','16':'القادسية',
        '19':'كربلاء','20':'ديالى','21':'السليمانية','22':'أربيل','23':'حلبجة','24':'دهوك',
        '25':'كركوك','26':'صلاح الدين','27':'ذي قار'},
  govForCode(c){ return T.GOV[T.digits(c)] || null; },

  DAYS: ['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'],
  MONTHS: ['كانون الثاني','شباط','آذار','نيسان','أيار','حزيران','تموز','آب','أيلول',
           'تشرين الأول','تشرين الثاني','كانون الأول'],
  two(n){ return String(n).padStart(2,'0'); },
  dateOnly(ms){
    const d = new Date(ms);
    return `${T.DAYS[d.getDay()]} ${d.getFullYear()}/${T.two(d.getMonth()+1)}/${T.two(d.getDate())}`;
  },
  dateTime(ms){
    const d = new Date(ms);
    let h = d.getHours(); const ampm = h < 12 ? 'ص' : 'م';
    h = h % 12; if (h === 0) h = 12;
    return `${T.dateOnly(ms)} - ${T.two(h)}:${T.two(d.getMinutes())} ${ampm}`;
  },
  ago(ms, now = Date.now()){
    const min = Math.floor((now - ms) / 60000);
    if (min < 1) return 'قبل لحظات';
    if (min < 60) return `قبل ${min} دقيقة`;
    if (min < 1440) return `قبل ${Math.floor(min/60)} ساعة`;
    return `قبل ${Math.floor(min/1440)} يوم`;
  },
  days(n){
    n = Number(n);
    if (n === 1) return 'يوم واحد';
    if (n === 2) return 'يومان';
    if (n >= 3 && n <= 10) return `${n} أيام`;
    return `${n} يوماً`;
  },
  startOfDay(ms = Date.now()){ const d = new Date(ms); d.setHours(0,0,0,0); return d.getTime(); },
};

/* ===================== قاعدة البيانات داخل الهاتف ===================== */
const DB_NAME = 'rasd', DB_VER = 2;
/** صورة أكبر من هذا تُعدّ غير مصغّرة: المصغّرة عندنا نحو 270 كيلوبايت. */
const BIG_PHOTO = 600 * 1024;
let _db = null;

function open(){
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('visits')){
        const s = d.createObjectStore('visits', {keyPath:'id', autoIncrement:true});
        s.createIndex('plateKey','plateKey'); s.createIndex('plateDigits','plateDigits');
        s.createIndex('driverNorm','driverNorm'); s.createIndex('createdAt','createdAt');
      }
      if (!d.objectStoreNames.contains('watch'))
        d.createObjectStore('watch', {keyPath:'id', autoIncrement:true});
      if (!d.objectStoreNames.contains('quota'))
        d.createObjectStore('quota', {keyPath:'id', autoIncrement:true});
      if (!d.objectStoreNames.contains('photos'))
        d.createObjectStore('photos', {keyPath:'id', autoIncrement:true});
      if (!d.objectStoreNames.contains('meta'))
        d.createObjectStore('meta', {keyPath:'k'});
      // النسخ المستلمة من سيطرات أخرى: تبقى منفصلة ولا تُدمج مع نسختي
      if (!d.objectStoreNames.contains('datasets'))
        d.createObjectStore('datasets', {keyPath:'id', autoIncrement:true});
    };
    r.onsuccess = () => { _db = r.result; res(_db); };
    r.onerror = () => rej(r.error);
  });
}

function tx(store, mode = 'readonly'){
  return open().then(d => d.transaction(store, mode).objectStore(store));
}
function req(r){
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

/*
 * كل ما يُحفظ في المتصفح يُحفظ مشفّراً: السجلات والصور والإعدادات.
 * الصف المحفوظ لا يحمل إلا رقمه و«الحمولة» المشفّرة، فلو فُتح مخزن
 * المتصفح لم يُقرأ منه رقم لوحة ولا اسم سائق ولا ملاحظة.
 *
 * تُستثنى أقفال الخزنة نفسها (أغلفة مفتاح البيانات): هي الأقفال، ولا
 * يُقرأ منها شيء بغير الرمز أو مفتاح الوحدة.
 */
const SEALED = ['visits','watch','quota','datasets'];

async function sealRow(store, o){
  if (!SEALED.includes(store) || !Vault.isOpen) return o;
  const {id, ...rest} = o;
  const e = await seal(Vault.key(), new TextEncoder().encode(JSON.stringify(rest)));
  return id === undefined || id === null ? {e} : {id, e};
}

async function openRow(store, o){
  if (!o || !o.e) return o;                 // سجل قديم غير مشفّر
  if (!Vault.isOpen) return null;
  const raw = await unseal(Vault.key(), o.e);
  if (!raw) return null;
  return Object.assign({id: o.id}, JSON.parse(new TextDecoder().decode(raw)));
}

export const DB = {
  async all(store){
    const rows = (await req((await tx(store)).getAll())) || [];
    if (!SEALED.includes(store)) return rows;
    const out = [];
    for (const r of rows){ const o = await openRow(store, r); if (o) out.push(o); }
    return out;
  },
  async get(store, id){
    const r = await req((await tx(store)).get(id));
    return SEALED.includes(store) ? await openRow(store, r) : r;
  },
  async put(store, obj){
    // مفتاح غير معرّف يعني سجلاً جديداً: يُحذف ليولّده المتصفح بنفسه
    const o = Object.assign({}, obj);
    if (o.id === undefined || o.id === null) delete o.id;
    // يُشفَّر الصف قبل فتح المعاملة: سفاري يغلق المعاملة إن انتظرت التشفير داخلها
    const row = await sealRow(store, o);
    return await req((await tx(store, 'readwrite')).put(row));
  },
  async del(store, id){ return await req((await tx(store, 'readwrite')).delete(id)); },
  async clear(store){ return await req((await tx(store, 'readwrite')).clear()); },

  /* ---- الإعدادات ---- */
  async meta(k, def = null){ const v = await DB.get('meta', k); return v === undefined || v === null ? def : v.v; },
  async setMeta(k, v){ return DB.put('meta', {k, v}); },
  /** مسح كامل: تُحذف قاعدة المتصفح كلها، بسجلاتها وصورها وأقفالها. */
  async destroy(){
    if (_db){ _db.close(); _db = null; }
    await new Promise(res => {
      const r = indexedDB.deleteDatabase(DB_NAME);
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  },

  /* ---- الصور ---- */
  async putPhoto(blob){
    if (!Vault.isOpen) return await req((await tx('photos','readwrite')).add({blob}));
    const e = await seal(Vault.key(), new Uint8Array(await blob.arrayBuffer()));
    return await req((await tx('photos','readwrite')).add({e, n: e.length}));
  },
  async photo(id){
    const p = await req((await tx('photos')).get(id));
    if (!p) return null;
    if (p.blob) return p.blob;                     // صورة قديمة غير مشفّرة
    if (!Vault.isOpen) return null;
    const raw = await unseal(Vault.key(), p.e);
    return raw ? new Blob([raw], {type:'image/jpeg'}) : null;
  },

  /**
   * يُشفّر ما بقي من صور وسجلات نسخة سابقة غير مشفّرة.
   * يُستدعى بعد فتح القفل. يُرجع عدد ما شُفّر.
   */
  async encryptOld(onProgress = () => {}){
    if (!Vault.isOpen) return 0;
    let done = 0;
    for (const store of SEALED){
      const rows = (await req((await tx(store)).getAll())) || [];
      for (const r of rows){
        if (r.e) continue;
        const row = await sealRow(store, r);
        await req((await tx(store, 'readwrite')).put(row));
        done++; onProgress(done);
      }
    }
    const photos = (await req((await tx('photos')).getAll())) || [];
    for (const p of photos){
      if (!p.blob) continue;
      const e = await seal(Vault.key(), new Uint8Array(await p.blob.arrayBuffer()));
      await req((await tx('photos','readwrite')).put({id: p.id, e, n: e.length}));
      done++; onProgress(done);
    }
    return done;
  },

  /** كم بقي غير مشفّر؟ */
  async plainCount(){
    let n = 0;
    for (const store of SEALED){
      const rows = (await req((await tx(store)).getAll())) || [];
      n += rows.filter(r => !r.e).length;
    }
    const photos = (await req((await tx('photos')).getAll())) || [];
    n += photos.filter(p => p.blob).length;
    return n;
  },

  /** حجم كل الصور المحفوظة، وعدد ما بقي منها كبيراً. */
  async photoUsage(){
    const all = (await req((await tx('photos')).getAll())) || [];
    let bytes = 0, big = 0, plain = 0;
    for (const p of all){
      const n = p.blob?.size || p.n || 0;
      bytes += n;
      if (n > BIG_PHOTO) big++;
      if (p.blob) plain++;
    }
    return {count: all.length, bytes, big, plain};
  },

  /**
   * يصغّر الصور القديمة المحفوظة بحجمها الأصلي.
   * الإصدارات الأولى كانت تحفظ ملف الكاميرا كاملاً (2–4 ميغابايت للصورة)،
   * فيمتلئ الهاتف. يعمل على دفعات ويُكمل من حيث توقّف إن قُطع.
   */
  async shrinkOldPhotos(shrink, onProgress = () => {}){
    const rows = (await req((await tx('photos')).getAll())) || [];
    const all = rows.filter(p => (p.blob?.size || p.n || 0) > BIG_PHOTO);
    let done = 0, saved = 0;
    for (const p of all){
      try{
        const before = p.blob?.size || p.n || 0;
        const blob = await DB.photo(p.id);
        if (!blob) { onProgress(++done, all.length); continue; }
        const small = await shrink(blob, 1600, 0.88);
        if (small && small.size < blob.size){
          const e = Vault.isOpen
            ? await seal(Vault.key(), new Uint8Array(await small.arrayBuffer())) : null;
          await req((await tx('photos','readwrite')).put(
            e ? {id: p.id, e, n: e.length} : {id: p.id, blob: small}));
          saved += before - (e ? e.length : small.size);
        }
      }catch{ /* صورة تالفة: تُترك كما هي ولا يتوقف الباقي */ }
      onProgress(++done, all.length);
    }
    return {done, saved};
  },

  /* ---- النسخ المستلمة ---- */
  /** 0 = نسختي، وأي رقم آخر = رقم النسخة المستلمة. */
  async datasets(){ return (await DB.all('datasets')).sort((a,b) => b.importedAt - a.importedAt); },
  async datasetNames(){
    const m = {0:'نسختي'};
    (await DB.datasets()).forEach(d => m[d.id] = d.name);
    return m;
  },
  async datasetByExportId(x){ return (await DB.datasets()).find(d => d.exportId === x) || null; },
  /** يحذف النسخة المستلمة وكل سجلاتها. يُرجع عدد ما حُذف. */
  async deleteDataset(id){
    let n = 0;
    for (const st of ['visits','watch','quota']){
      for (const r of await DB.all(st))
        if (Number(r.source || 0) === Number(id)){ await DB.del(st, r.id); n++; }
    }
    await DB.del('datasets', id);
    return n;
  },

  /* ---- العجلات ---- */
  async visits(scope = 'all'){
    const list = (await DB.all('visits')).sort((a,b) => b.createdAt - a.createdAt);
    if (scope === 'mine') return list.filter(v => !Number(v.source || 0));
    if (scope === 'received') return list.filter(v => Number(v.source || 0) > 0);
    return list;
  },

  /** يضيف الحقول المشتقّة قبل الحفظ حتى تكون المطابقة دقيقة. */
  normVisit(v){
    return Object.assign({}, v, {
      plate: T.platePretty(v.kind, v.number, v.letter, v.code, v.gov),
      plateKey: T.plateKey(v.kind, v.number, v.letter, v.code, v.gov),
      plateDigits: T.digits(v.number),
      driverNorm: T.name(v.driver),
      colorNorm: T.color(v.color),
    });
  },

  async addVisit(v){ return DB.put('visits', DB.normVisit(v)); },

  /**
   * الفحص: تطابق مؤكّد (نفس اللوحة) واشتباه (نفس الرقم بمحافظة/حرف مختلف،
   * أو نفس السائق واللون بلوحة أخرى).
   * @param since صفر = بحث كامل، وإلا لا يُفحص إلا ما بعد هذا الوقت.
   */
  async findMatches(v, since = 0, excludeId = -1){
    const n = DB.normVisit(v);
    const all = (await DB.all('visits')).filter(x => x.id !== excludeId && x.createdAt >= since);
    const confirmed = all.filter(x => x.plateKey === n.plateKey).sort((a,b) => a.createdAt - b.createdAt);
    const sus = new Map();
    if (n.plateDigits.length >= 3)
      all.filter(x => x.plateDigits === n.plateDigits && x.plateKey !== n.plateKey)
         .forEach(x => sus.set(x.id, x));
    if (n.driverNorm.length >= 3 && n.colorNorm)
      all.filter(x => x.driverNorm === n.driverNorm && x.colorNorm === n.colorNorm && x.plateKey !== n.plateKey)
         .forEach(x => sus.set(x.id, x));
    return {confirmed, suspected: [...sus.values()].sort((a,b) => a.createdAt - b.createdAt)};
  },

  async searchVisits(text, since = 0){
    const t = (text || '').trim();
    let list = (await DB.visits()).filter(v => v.createdAt >= since);
    if (!t) return list;
    const p = T.plate(t), n = T.name(t), raw = t;
    return list.filter(v =>
      (p && (v.plateKey || '').includes(p)) ||
      (p && (v.plate || '').replace(/\s/g,'').includes(p)) ||
      (n && (v.driverNorm || '').includes(n)) ||
      [v.color, v.carType, v.material, v.officer, v.notes, v.quantity]
        .some(x => (x || '').includes(raw)));
  },

  async searchDriver(name){
    const n = T.name(name);
    if (n.length < 2) return [];
    return (await DB.visits()).filter(v => (v.driverNorm || '').includes(n));
  },

  /* ---- قائمة المتابعة ---- */
  async watches(){
    return (await DB.all('watch')).sort((a,b) => (a.priority - b.priority) || (b.createdAt - a.createdAt));
  },
  async addWatch(w){
    return DB.put('watch', Object.assign({}, w, {
      number: T.digits(w.number), driverNorm: T.name(w.driver)}));
  },
  async findWatch(number, driver){
    const d = T.digits(number), n = T.name(driver);
    if (d.length < 3 && n.length < 3) return [];
    return (await DB.watches()).filter(w =>
      (w.number && w.number === d) || (w.driverNorm && w.driverNorm === n))
      .map(w => ({w, byPlate: !!w.number && w.number === d, byDriver: !!w.driverNorm && w.driverNorm === n}));
  },

  /* ---- الحصص والتعهدات ---- */
  async quotas(){ return (await DB.all('quota')).sort((a,b) => b.createdAt - a.createdAt); },
  async addQuota(q){
    return DB.put('quota', Object.assign({}, q, {
      number: T.digits(q.number), holderNorm: T.name(q.holder)}));
  },
  async findQuota(number, name){
    const d = T.digits(number), n = T.name(name);
    if (d.length < 3 && n.length < 3) return [];
    return (await DB.quotas()).filter(q =>
      (q.number && q.number === d) || (q.holderNorm && q.holderNorm === n));
  },
};

/* ===================== أنماط التكرار ===================== */
export function visitPattern(times, materials){
  const out = [];
  if (times.length < 2) return out;
  const ds = times.map(t => new Date(t));
  if (times.length >= 3){
    const wd = ds[0].getDay();
    if (ds.every(d => d.getDay() === wd)) out.push(`كل المرات يوم ${T.DAYS[wd]}`);
    const hs = ds.map(d => d.getHours());
    if (hs.every(h => h >= 0 && h < 5)) out.push('كل المرات بين منتصف الليل والفجر');
    else if (hs.every(h => h >= 20 || h < 5)) out.push('كل المرات ليلاً');
    else {
      const avg = hs.reduce((a,b) => a+b,0) / hs.length;
      if (hs.every(h => Math.abs(h - avg) <= 1)) out.push(`دائماً قرب الساعة ${Math.round(avg)}`);
    }
    const sorted = [...times].sort((a,b) => a-b);
    const gaps = sorted.slice(1).map((t,i) => t - sorted[i]);
    const avgGap = gaps.reduce((a,b) => a+b,0) / gaps.length;
    if (avgGap > 0 && gaps.every(g => Math.abs(g - avgGap) <= avgGap * 0.25)){
      const d = Math.round(avgGap / 86400000);
      if (d === 7) out.push('كل أسبوع تقريباً');
      else if (d >= 1) out.push(`كل ${d} يوم تقريباً`);
    }
  }
  const mats = (materials || []).map(m => (m || '').trim()).filter(Boolean);
  if (mats.length >= 2 && mats.every(m => m === mats[0])) out.push(`نفس المادة في كل مرة: ${mats[0]}`);
  return out;
}

/* ===================== أدوات الواجهة ===================== */
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(html){
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
/** يمنع تنفيذ أي وسم داخل نص كتبه المنتسب. */
export function esc(s){
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

let toastTimer = null;
export function toast(msg){
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/** نافذة وسط الشاشة، أو نافذة سفلية تصعد من الأسفل بمقبض ({sheet:true}). */
export function modal(html, opts = {}){
  const m = $('#modal'), c = $('#modalCard');
  m.classList.toggle('sheet', !!opts.sheet);
  c.innerHTML = (opts.sheet ? '<div class="sHandle" aria-hidden="true"></div>' : '') + html;
  m.hidden = false;
  if (opts.sheet && opts.cancel) m.onclick = e => { if (e.target === m) opts.cancel(); };
  else m.onclick = null;
  return {card: c, close(){ m.hidden = true; m.onclick = null; m.classList.remove('sheet'); c.innerHTML = ''; }};
}
export function confirmBox(title, msg, okText = 'حذف'){
  return new Promise(res => {
    const m = modal(`<h2>${esc(title)}</h2><p style="white-space:pre-line">${esc(msg)}</p>
      <div class="row" style="margin-top:16px">
        <button class="btn grey" id="mNo">إلغاء</button>
        <button class="btn red" id="mYes">${esc(okText)}</button></div>`);
    m.card.querySelector('#mNo').onclick = () => { m.close(); res(false); };
    m.card.querySelector('#mYes').onclick = () => { m.close(); res(true); };
  });
}

/* ===================== الصور ===================== */

/**
 * يصغّر صورة ويعيد ترميزها JPEG: الضلع الأطول [maxSide] وجودة [quality].
 * صورة الآيفون الأصلية 2–4 ميغابايت، وهذا ينزل بها إلى نحو 80 كيلوبايت
 * عند 1000/62 مع بقاء رقم اللوحة ووجه السائق واضحين.
 * يُرجع الأصل كما هو إن تعذّر التصغير، فلا تضيع الصورة أبداً.
 */
export function shrinkImage(blob, maxSide, quality){
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try{
        const big = Math.max(img.naturalWidth, img.naturalHeight) || 1;
        const r = Math.min(1, maxSide / big);
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(img.naturalWidth * r));
        cv.height = Math.max(1, Math.round(img.naturalHeight * r));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        cv.toBlob(out => {
          URL.revokeObjectURL(url);
          resolve(out && out.size < blob.size ? out : blob);
        }, 'image/jpeg', quality);
      }catch{
        URL.revokeObjectURL(url); resolve(blob);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(blob); };
    img.src = url;
  });
}

/* ===================== الرمز السري ===================== */
export async function hashPin(pin, salt){
  const data = new TextEncoder().encode(salt + '|' + pin);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}
export function newSalt(){
  return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2,'0')).join('');
}

/* ===================== صوت الإنذار ===================== */
let actx = null;
export function alarmBeep(times = 3){
  try{
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    for (let i = 0; i < times; i++){
      const t0 = actx.currentTime + i * 0.42;
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'square'; o.frequency.setValueAtTime(880, t0);
      o.frequency.setValueAtTime(620, t0 + 0.18);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
      o.connect(g); g.connect(actx.destination);
      o.start(t0); o.stop(t0 + 0.36);
    }
  }catch(e){ /* الصوت غير متاح — الإنذار يبقى مرئياً */ }
}
