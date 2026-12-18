/* سجل السيطرات المعتمدة — مطابق لنسخة الأندرويد (Registry.kt) وأداة المطوّر (tools/registry.py).

   المطوّر وحده يحدّد لكل سيطرة: اسمها، وتسلسلها، ورمز دخولها الثابت. لا
   يستطيع أحد غيره أن يُعدّ هاتفاً لسيطرة غير مسجلة، ولا أن يختار تسلسلها
   أو رمزها.

   نسخة الآيفون لا تحمل أي سجل: يأتيها «ملف تهيئة» لسيطرتها وحدها، فيه
   بصمة اسمها وبصمة رمزها ونصف رمز استرجاعها العام، بتوقيع المطوّر. يُحفظ
   في الهاتف عند الإعداد، فلا يوجد على الموقع (GitHub) أي بصمة ولا رمز.

   تغيير رمز سيطرة (بطلب من المراجع) يأتي بنسخة جديدة يُرفع فيها رقم إصدار
   رمزها: الهاتف المُعدّ بالرمز القديم يُفتح به مرة أخيرة ثم يُطلب الجديد،
   ويُعاد تغليف مفتاح البيانات به فلا تُمسّ البيانات. */
import {pbkdf2, hex, unhex, ITER, westernDigits, setPin, setSequence, sequenceOf, ensureRecovery, setSeqKey} from './vault.js';

/** السجل الحالي من ملف التهيئة. كل عنصر: {t: بصمة الاسم، s: التسلسل، r: إصدار الرمز، v: بصمة الرمز}. */
export const Registry = {entries: [], text: ''};

/* ───────────── ملف التهيئة الموقّع ───────────── */

/** مفتاح التحقق العام للمطوّر (P-256): يثبت أن الملف منه. ليس فيه رمز ولا بصمة. */
export const SETUP_PUB = 'b3cfb264d6a27c2551d7d7a9c8753d6b15666273fabcf0ac57ab9093df1cd97c3f60c17be45c760420bed616bd01235f4fbcd2f7b2b235a6fa4b43e9fbd51907';
const SETUP_PREFIX = 'RASDCP1.';

export class SetupError extends Error {}

/**
 * يقرأ نص ملف التهيئة ويتحقق من توقيع المطوّر. يُرجع
 * {s, r, k, entries, text} أو يرمي SetupError برسالة عربية.
 */
export async function parseSetup(raw){
  const text = String(raw ?? '').replace(/\s+/g, '');
  const at = text.indexOf(SETUP_PREFIX);
  if (at < 0) throw new SetupError('هذا ليس ملف تهيئة راصد');
  const t = text.slice(at).match(/^RASDCP1\.[A-Za-z0-9_-]+/)?.[0] || '';
  let j;
  try {
    const b = t.slice(SETUP_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    j = JSON.parse(atob(b + '='.repeat((4 - b.length % 4) % 4)));
  } catch { throw new SetupError('ملف التهيئة تالف أو ناقص'); }
  const ok = j && Number.isInteger(j.s) && j.s >= 1 && j.s <= 99 && Number.isInteger(j.r) && j.r >= 1
    && /^[0-9a-f]{128}$/.test(j.k) && /^[0-9a-f]{128}$/.test(j.g) && Array.isArray(j.e) && j.e.length
    && j.e.every(x => Array.isArray(x) && /^[0-9a-f]{32}$/.test(x[0]) && /^[0-9a-f]{64}$/.test(x[1]));
  if (!ok) throw new SetupError('ملف التهيئة تالف أو ناقص');
  const msg = `rasd-cp-setup-v1|${j.s}|${j.r}|${j.k}|` + j.e.map(x => x[0] + ':' + x[1]).join(',');
  let good = false;
  try {
    const key = await crypto.subtle.importKey('raw', unhex('04' + SETUP_PUB),
      {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
    good = await crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, key, unhex(j.g), new TextEncoder().encode(msg));
  } catch {}
  if (!good) throw new SetupError('ملف التهيئة غير موقّع من المطوّر. اطلب الملف الصحيح');
  return {s: j.s, r: j.r, k: j.k, text: t, entries: j.e.map(x => ({t: x[0], s: j.s, r: j.r, v: x[1]}))};
}

/** يعتمد ملف تهيئة في هذه الجلسة (قبل الحفظ). */
export function use(setup){
  Registry.entries = setup ? setup.entries : [];
  Registry.text = setup ? setup.text : '';
  if (setup) setSeqKey(setup.s, setup.k);
}

/** يحمّل ملف التهيئة المحفوظ في الهاتف (عند فتح التطبيق). */
export async function load(meta){
  const t = await meta('cpSetup', '');
  if (!t){ use(null); return null; }
  try { const st = await parseSetup(t); use(st); return st; }
  catch { use(null); return null; }
}

/** يحفظ ملف التهيئة المعتمد حالياً. */
export async function saveSetup(setMeta){ if (Registry.text) await setMeta('cpSetup', Registry.text); }

/** ملف التهيئة المحفوظ: {s, r} أو null. */
export const loaded = () => Registry.entries.length ? {s: Registry.entries[0].s, r: Registry.entries[0].r} : null;

const NAME_SALT = new TextEncoder().encode('rasd-cp-name-v1');
const NAME_ITER = 20000;
export const MAX_CODE = 32;

/** توحيد كتابة اسم السيطرة: الهمزات والتاء المربوطة والتشكيل والتطويل والأرقام والمسافات و«سيطرة» في أوله. */
export function norm(name){
  let s = westernDigits(name)
    .replace(/[ً-ٰٕ]/g, '').replace(/ـ/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/چ/g, 'ج').replace(/ڤ/g, 'ف').replace(/پ/g, 'ب')
    .replace(/[گک]/g, 'ك').replace(/ی/g, 'ي').replace(/[ەھ]/g, 'ه')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  s = s.replace(/^سيطره /, '');
  return s.replace(/ /g, '');
}

/** الاسم كما يُعرض: بلا مسافات زائدة ولا كلمة «سيطرة» في أوله. */
export const display = name => String(name ?? '').trim().replace(/\s+/g, ' ').replace(/^سيطر[ةه]\s+/, '').trim();

/** الرمز بعد توحيد الأرقام وحذف المسافات في طرفيه. الحروف الكبيرة والصغيرة مختلفة. */
export const cleanCode = code => westernDigits(String(code ?? '')).trim();

export async function tag(name){
  return hex(await pbkdf2(norm(name), NAME_SALT, 16, NAME_ITER));
}

async function codeHash(t, seq, rev, code){
  return hex(await pbkdf2(cleanCode(code), new TextEncoder().encode(`rasd-cp-code-v1|${t}|${seq}|${rev}`), 32, ITER));
}

export const byTag = t => (t && Registry.entries.find(e => e.t === t)) || null;

/** مقارنة بزمن ثابت. */
function same(a, b){
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function codeOk(e, code){
  const c = cleanCode(code);
  if (!c || c.length > MAX_CODE) return false;
  return same(await codeHash(e.t, e.s, e.r, c), e.v);
}

/** يتحقق من الاسم والرمز معاً: {ok, entry} أو {why: 'name' | 'code'}. */
export async function check(name, code){
  const e = byTag(await tag(name));
  if (!e) return {why: 'name'};
  return (await codeOk(e, code)) ? {ok: true, entry: e} : {why: 'code'};
}

/** للفحوص: سيطرة من اسم وتسلسل ورمز. */
export async function make(name, s, r, code){
  const t = await tag(name);
  return {t, s, r, v: await codeHash(t, s, r, code)};
}

/* ───────────── ارتباط هذا الهاتف ───────────── */

/** السيطرة التي أُعدّ بها الهاتف، إن كانت ما زالت في السجل. */
export async function current(meta){ return byTag(await meta('cpTag', '')); }

/**
 * 'current' أو 'renew' (تغيّر الرمز) أو 'unbound' (هاتف أُعدّ قبل السجل)
 * أو 'nofile' (هاتف مُعدّ لم يُحفظ فيه ملف تهيئة بعد: يعمل كما هو حتى يُستورد).
 */
export async function state(meta){
  if (!(await meta('cpTag', ''))) return 'unbound';
  const e = await current(meta);
  if (!e) return 'nofile';
  return e.r > Number(await meta('cpRev', 0)) ? 'renew' : 'current';
}

/** هل الاسم المكتوب اسمُ سيطرة هذا الهاتف (أو اسم بديل لها في السجل)؟ */
export async function sameCheckpoint(meta, typed, stored){
  if (norm(typed) === norm(stored)) return true;
  if (!norm(typed)) return false;
  const cur = await current(meta), e = cur && byTag(await tag(typed));
  return !!(e && e.s === cur.s);
}

export async function isBound(meta){ return !!(await meta('cpTag', '')); }

/**
 * يربط الهاتف بسيطرة معتمدة بعد أن صحّ رمزها: يصير الرمز رمز الدخول،
 * ويُضبط التسلسل ورمز الاسترجاع حسب السجل، والاسم كما كتبه.
 */
export async function bind(meta, setMeta, delMeta, e, code, name){
  await setPin(meta, setMeta, delMeta, cleanCode(code));
  if ((await sequenceOf(meta)) !== e.s) await setSequence(meta, setMeta, delMeta, e.s);
  else await ensureRecovery(meta, setMeta, delMeta);
  await saveSetup(setMeta);
  await setMeta('cpTag', e.t);
  await setMeta('cpRev', e.r);
  await setMeta('checkpoint', display(name));
}
