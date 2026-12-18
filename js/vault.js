/**
 * خزنة المفاتيح — نسخة الآيفون.
 *
 * نفس فكرة نسخة الأندرويد حرفياً: مفتاح عشوائي واحد اسمه «مفتاح
 * البيانات» تُشفَّر به كل السجلات والصور داخل المتصفح، ولا يُحفظ هذا
 * المفتاح عارياً أبداً بل مُغلّفاً برمز المنتسب. وتغيير الرمز يُعيد
 * تغليف المفتاح فقط فلا تُمَسّ السجلات ولا الصور.
 *
 * وللجهاز مفتاحان لا ثالث لهما:
 *  - كلمة مرور السيطرة، ممزوجة بمفتاح يحفظه المتصفح ولا يُخرجه (على
 *    الآيفون يحميه نظام الهاتف نفسه)، فلا تكفي نسخة من ملفات المتصفح
 *    لتجربة كلمات المرور على حاسوب.
 *  - رمز استرجاع السيطرة، خاص بها حسب تسلسلها ويحدّده المطوّر. لا يوجد
 *    الرمز في التطبيق: فيه نصفه العام فقط، ويأتي من ملف التهيئة.
 * فمن نسي كلمة مروره لا تضيع سجلاته، ومن لا يملك واحداً منهما لا يقرأ منها حرفاً.
 *
 * الاشتقاق والتغليف يطابقان الأندرويد بايتاً ببايت:
 * PBKDF2-HMAC-SHA256 بمئتي وعشرة آلاف دورة، ثم AES-256-GCM.
 */

export const ITER = 210000;
const KEY_LEN = 32;

let dek = null;                       // مفتاح البيانات وهو مفتوح

export const Vault = {
  get isOpen(){ return dek !== null; },
  key(){ if (!dek) throw new Error('الخزنة مقفلة'); return dek; },
  close(){ dek = null; },
  /**
   * يضع مفتاح بيانات فُتح بطريق آخر (البصمة / Face ID) في الذاكرة.
   * الغلاف الذي جاء منه مشروط بتحقّق الجهاز من صاحبه.
   */
  openWithKey(bytes){ dek = new Uint8Array(bytes); },
  /** للفحص فقط. */
  openForTest(bytes){ dek = new Uint8Array(bytes); },
};

/* ───────────────────────── أدوات التشفير ───────────────────────── */

export function randomBytes(n){ return crypto.getRandomValues(new Uint8Array(n)); }

export const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,'0')).join('');
export const unhex = s => new Uint8Array((s.match(/../g) || []).map(h => parseInt(h,16)));

/** PBKDF2-HMAC-SHA256: نفس ما تحسبه نسخة الأندرويد بايتاً ببايت. */
export async function pbkdf2(secret, salt, bytes = KEY_LEN, iter = ITER){
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    {name:'PBKDF2', salt, iterations: iter, hash:'SHA-256'}, base, bytes * 8));
}

/** مفتاح تغليف مشتق من نص سرّي. */
export async function kek(secret, salt){ return pbkdf2(secret, salt, KEY_LEN); }

function concat(...parts){
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts){ out.set(p, at); at += p.length; }
  return out;
}

async function aesKey(raw, use){
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, use);
}

/** يُشفّر: الناتج = متجه البدء (12) + النص المشفّر مع علامة التحقق. */
export async function seal(key, bytes){
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({name:'AES-GCM', iv}, await aesKey(key, ['encrypt']), bytes);
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0); out.set(new Uint8Array(ct), 12);
  return out;
}

/** يفكّ ما غلّفته seal. يُرجع null إذا كان المفتاح خاطئاً أو البيانات معطوبة. */
export async function unseal(key, blob){
  const b = new Uint8Array(blob);
  if (b.length < 12 + 16) return null;
  try {
    const out = await crypto.subtle.decrypt(
      {name:'AES-GCM', iv: b.slice(0,12)}, await aesKey(key, ['decrypt']), b.slice(12));
    return new Uint8Array(out);
  } catch { return null; }
}

const utf8 = t => new TextEncoder().encode(t);
const CURVE_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const sha256 = async b => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

const b64u = b => btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u = s => {
  const t = s.replace(/-/g,'+').replace(/_/g,'/');
  const bin = atob(t + '='.repeat((4 - t.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};

/* ─────────────── رمز الاسترجاع: خاص بكل سيطرة حسب تسلسلها ─────────────── */
/*
 * لكل سيطرة تسلسل (1 إلى 99) ورمز استرجاع خاص بها يحدّده المطوّر.
 * الرمز نفسه لا يوجد في التطبيق: يوجد «نصفه العام» على منحنى P-256 في
 * جدول SEQ_KEYS، مشتقاً من الرمز ببطء (210 آلاف دورة). يُغلّف الهاتف
 * مفتاح البيانات بنصف سيطرته العام، فلا يفتحه إلا من يعرف رمز تلك
 * السيطرة بعينها. مطابق لنسخة الأندرويد بايتاً ببايت.
 */
export const SEQ_MAX = 99;
const SEQ_SALT = 'rasd-seq-recovery-v1';

/* نسخة الآيفون لا تحمل جدول الأنصاف العامة: يأتي نصف سيطرة الهاتف وحدها
   من ملف التهيئة الموقّع (registry.js)، ويُسجَّل هنا عند تحميله. */
const SEQ_KEYS = new Map();
export function setSeqKey(seq, k){
  if (Number.isInteger(seq) && seq >= 1 && seq <= SEQ_MAX && /^[0-9a-f]{128}$/.test(k)) SEQ_KEYS.set(seq, k);
}

/** النصف العام لسيطرة تسلسلها seq بصيغة x:y، أو null إن لم يُحمَّل ملف تهيئتها. */
export function seqPub(seq){
  const k = SEQ_KEYS.get(seq);
  return k ? k.slice(0, 64) + ':' + k.slice(64) : null;
}

/* ── حساب النصف العام من الخاص على P-256 (لفتح الغلاف بلا جدول) ── */
const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;
const md = a => ((a % P) + P) % P;
function inv(a){
  let [r0, r1, s0, s1] = [md(a), P, 1n, 0n];
  while (r1){ const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
  return md(s0);
}
function addPt(A, B){
  if (!A) return B; if (!B) return A;
  if (A[0] === B[0]){
    if (md(A[1] + B[1]) === 0n) return null;
    const l = md(3n * A[0] * A[0] - 3n) * inv(2n * A[1]);
    const x = md(l * l - 2n * A[0]);
    return [x, md(l * (A[0] - x) - A[1])];
  }
  const l = md((B[1] - A[1]) * inv(B[0] - A[0]));
  const x = md(l * l - A[0] - B[0]);
  return [x, md(l * (A[0] - x) - A[1])];
}
function pubOf(scalar){
  let k = BigInt('0x' + hex(scalar)), R = null, Q = [GX, GY];
  while (k){ if (k & 1n) R = addPt(R, Q); Q = addPt(Q, Q); k >>= 1n; }
  return R[0].toString(16).padStart(64, '0') + ':' + R[1].toString(16).padStart(64, '0');
}

async function ecdhPublic(xy){
  const [x, y] = xy.split(':');
  return crypto.subtle.importKey('jwk',
    {kty:'EC', crv:'P-256', x: b64u(unhex(x)), y: b64u(unhex(y))},
    {name:'ECDH', namedCurve:'P-256'}, false, []);
}

/** يُغلّف مفتاح البيانات بنصف عام: مفتاح مؤقت + ECDH + AES-GCM. الناتج x‖y المؤقت ثم الغلاف. */
async function ecSeal(pub, d){
  const eph = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveBits']);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    {name:'ECDH', public: await ecdhPublic(pub)}, eph.privateKey, 256));
  const j = await crypto.subtle.exportKey('jwk', eph.publicKey);
  const ephBytes = concat(unb64u(j.x), unb64u(j.y));
  return concat(ephBytes, await seal(await sha256(concat(shared, ephBytes)), d));
}

/** يفكّ ما غلّفته ecSeal بالنصف الخاص scalar (32 بايت). */
async function ecOpen(scalar, blob){
  const b = new Uint8Array(blob);
  if (b.length < 64 + 12 + 16) return null;
  try {
    const [x, y] = pubOf(scalar).split(':');
    const ephBytes = b.slice(0, 64);
    const ephPub = await ecdhPublic(hex(ephBytes.slice(0, 32)) + ':' + hex(ephBytes.slice(32, 64)));
    const priv = await crypto.subtle.importKey('jwk',
      {kty:'EC', crv:'P-256', d: b64u(scalar), x: b64u(unhex(x)), y: b64u(unhex(y))},
      {name:'ECDH', namedCurve:'P-256'}, false, ['deriveBits']);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH', public: ephPub}, priv, 256));
    return await unseal(await sha256(concat(shared, ephBytes)), b.slice(64));
  } catch { return null; }
}

/** النصف الخاص من نص سرّي: PBKDF2 بـ48 بايتاً ثم باقي القسمة على رتبة المنحنى. */
async function scalarOf(secret, salt){
  const raw = await pbkdf2(secret, utf8(salt), 48);
  const v = BigInt('0x' + hex(raw)) % (CURVE_N - 1n) + 1n;
  return unhex(v.toString(16).padStart(64, '0'));
}

/** غلاف الاسترجاع لسيطرة تسلسلها seq. */
export async function seqSeal(seq, d){
  const pub = seqPub(seq);
  if (!pub) throw new Error('تسلسل خارج المدى');
  return ecSeal(pub, d);
}

/** يفتح غلاف الاسترجاع برمز الاسترجاع كما كُتب. null إن كان خاطئاً. */
export async function seqOpen(code, blob){
  if (!code || code.length > 64) return null;
  return ecOpen(await scalarOf(code, SEQ_SALT), blob);
}

/** يوحّد رمزاً رقمياً كما يُكتب: أرقام عربية أو غربية، بمسافات أو شرطات. */
export function normalizeDigits(s){
  return String(s || '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[^0-9]/g, '');
}

/* ─────────────── مزج الرمز بمفتاح الجهاز (لا يُخرجه المتصفح) ─────────────── */
/*
 * مفتاح HMAC يولّده المتصفح «غير قابل للإخراج» ويحفظه في مخزنه: لا
 * يقرؤه أي كود، ولا يُستعمل إلا داخل هذا المتصفح. وعلى الآيفون يُغلّفه
 * Safari نفسه بمفتاح في سلسلة مفاتيح الهاتف. فمن نسخ ملفات المتصفح لا
 * يستطيع تجربة الرموز على حاسوبه.
 */
const K_BIND = 'pinBind';

async function bindMac(meta, setMeta, data, create){
  try {
    let k = await meta(K_BIND);
    if (!k){
      if (!create) return null;
      await setMeta(K_BIND, await crypto.subtle.generateKey(
        {name:'HMAC', hash:'SHA-256', length: 256}, false, ['sign']));
      k = await meta(K_BIND);                 // يُقرأ من المخزن للتأكد أنه حُفظ فعلاً
      if (!k) return null;
    }
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
  } catch { return null; }
}

/* ───────────────────── التغليف وفتح الخزنة ───────────────────── */
/*
 * الأغلفة تُحفظ في مخزن «meta» وتبقى غير مشفّرة بطبيعتها: هي نفسها
 * الأقفال. لا يُقرأ منها مفتاح البيانات بغير كلمة المرور أو رمز الاسترجاع.
 */

export const VAULT_KEYS = ['dekPin','saltPin','pinV','pinLen','dekMaster','masterTag',
  'seq','seqOf','seqPubOf','dekSeq', K_BIND, 'cpTag', 'cpRev', 'cpSetup'];

/** تسلسل السيطرة (1 إلى 99)، أو 0 إن لم يُحدَّد بعد. */
export async function sequenceOf(meta){ return Number(await meta('seq', 0)) || 0; }

/** هل لهذا الهاتف غلاف استرجاع (حُدّد تسلسله والخزنة فُتحت بعدها)؟ */
export async function hasRecovery(meta){ return !!(await meta('dekSeq')); }

/**
 * يتأكد أن غلاف الاسترجاع موجود ومطابق لتسلسل السيطرة الحالي.
 * ويحذف بقايا الاستعادة الخاصة بكل هاتف (2.34) التي لم تعد مستعملة.
 */
export async function ensureRecovery(meta, setMeta, delMeta){
  for (const k of ['dekRec','recSalt','recEph','recTag']) await delMeta(k);
  const seq = await sequenceOf(meta);
  const pub = seqPub(seq);
  if (!pub) return;                  // لم يُحمَّل ملف التهيئة بعد: يبقى الغلاف السابق
  // يُعاد التغليف أيضاً إذا تغيّر رمز استرجاع السيطرة (تغيّر نصفه العام)
  if (await meta('dekSeq') && Number(await meta('seqOf', 0)) === seq && (await meta('seqPubOf')) === pub) return;
  await setMeta('dekSeq', hex(await seqSeal(seq, Vault.key())));
  await setMeta('seqOf', seq);
  await setMeta('seqPubOf', pub);
}

/** يحدّد تسلسل السيطرة ويُغلّف مفتاح البيانات برمز استرجاعها (والخزنة مفتوحة). */
export async function setSequence(meta, setMeta, delMeta, seq){
  if (!seqPub(seq)) throw new Error('لا يوجد ملف تهيئة لهذا التسلسل');
  await setMeta('seq', seq);
  await delMeta('dekSeq');
  await ensureRecovery(meta, setMeta, delMeta);
}

/** هل ما زال على هذا الهاتف غلاف الرمز الرئيسي القديم (لم يُفتح منذ التحديث)؟ */
export async function hasLegacyMaster(meta){ return !!(await meta('dekMaster')); }

async function dropLegacyMaster(delMeta){
  await delMeta('dekMaster'); await delMeta('masterTag');
}

async function wrapForPin(meta, setMeta, delMeta, pin){
  const salt = randomBytes(16);
  const k = await kek(pin, salt);
  const hk = await bindMac(meta, setMeta, k, true);
  await setMeta('saltPin', hex(salt));
  await setMeta('dekPin', hex(await seal(hk || k, dek)));
  await setMeta('pinV', hk ? 2 : 1);
  await setMeta('pinLen', pin.length);
  await delMeta('pinHash'); await delMeta('pinSalt');
  await dropLegacyMaster(delMeta);
  await ensureRecovery(meta, setMeta, delMeta);
}

/** كلمة المرور تُقارن بعد توحيد الأرقام: ١٢٣ العربية و123 سواء. مطابق للأندرويد. */
export function westernDigits(s){
  return String(s ?? '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * يحفظ رمزاً جديداً. إن كانت الخزنة مفتوحة أُعيد تغليف مفتاح البيانات
 * نفسه فتبقى كل السجلات والصور، وإلا (أول تشغيل) يُولَّد مفتاح جديد.
 */
export async function setPin(meta, setMeta, delMeta, pin){
  if (!dek) dek = randomBytes(KEY_LEN);
  await wrapForPin(meta, setMeta, delMeta, westernDigits(pin));
  return dek;
}

/** هل اختار المنتسب رمزاً؟ (تشمل النسخة القديمة التي كانت تحفظ تجزئة). */
export async function hasPin(meta){
  return !!(await meta('dekPin')) || !!(await meta('pinHash'));
}

/** هل الرمز ممزوج بمفتاح الجهاز؟ */
export async function isBound(meta){ return Number(await meta('pinV', 1)) >= 2; }

/**
 * يفتح الخزنة بالرمز. يُرجع:
 *   'pin'     فُتحت برمز المنتسب
 *   'hwlost'  مفتاح الجهاز مفقود: الطريق هو رمز الاستعادة
 *   ''        رمز خاطئ
 */
export async function unlock(meta, setMeta, delMeta, pin){
  pin = westernDigits(pin);
  if (!pin) return '';
  const wrap = await meta('dekPin'), salt = await meta('saltPin');
  if (wrap && salt){
    const k = await kek(pin, unhex(salt));
    const bound = Number(await meta('pinV', 1)) >= 2;
    const key = bound ? await bindMac(meta, setMeta, k, false) : k;
    if (!key) return 'hwlost';
    const d = await unseal(key, unhex(wrap));
    if (d){
      dek = d;
      if (!bound){
        // جهاز من نسخة سابقة: يُمزج غلافه بمفتاح الجهاز الآن
        const hk = await bindMac(meta, setMeta, k, true);
        if (hk){ await setMeta('dekPin', hex(await seal(hk, d))); await setMeta('pinV', 2); }
      }
      await dropLegacyMaster(delMeta);
      await ensureRecovery(meta, setMeta, delMeta);
      return 'pin';
    }
  } else {
    // نسخة قديمة جداً: الرمز محفوظ بتجزئة واحدة. تُقبل مرة أخيرة ثم
    // يُنقل الرمز فوراً إلى الاشتقاق البطيء الممزوج بمفتاح الجهاز
    const oldHash = await meta('pinHash');
    if (oldHash){
      const s = await meta('pinSalt', '');
      const h = hex(await sha256(utf8(s + '|' + pin)));
      if (h !== oldHash) return '';
      dek = randomBytes(KEY_LEN);
      await wrapForPin(meta, setMeta, delMeta, pin);
      return 'pin';
    }
  }
  return '';
}

/**
 * يفتح الخزنة برمز استرجاع السيطرة. لا يتغيّر رمز الاسترجاع ولا رمز
 * الدخول بعد استعماله: يفتح الهاتف هذه المرة فقط. يُرجع 'recovery' أو ''.
 */
export async function unlockRecovery(meta, setMeta, delMeta, code){
  const c = String(code ?? '').trim();
  if (!c) return '';
  const wrap = await meta('dekSeq');
  if (!wrap) return '';
  const d = await seqOpen(c, unhex(wrap));
  if (!d) return '';
  dek = d;
  return 'recovery';
}

/* ───────────── إيقاف الإدخال بعد المحاولات الخاطئة (مطابق للأندرويد) ───────────── */

/** المحاولة الخامسة: 30 ثانية، ثم دقيقة، 5، 15، 30 دقيقة، ثم ساعة لكل محاولة. */
export function lockDelay(fails){
  if (fails < 5) return 0;
  return [30e3, 60e3, 300e3, 900e3, 1800e3][fails - 5] ?? 3600e3;
}

/** المدة بصيغة ساعة رقمية (04:32) حتى لا تُربك صيغ العدد في العربية. */
export function lockClock(ms){
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  const p = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
}

/** عدد المحاولات الخاطئة الذي يُمسح عنده كل شيء إن فعّله صاحب الهاتف. */
export const WIPE_AT = 10;

/**
 * الوقت الباقي من الإيقاف. إن أُرجعت ساعة الهاتف إلى الوراء بدأ الباقي
 * من الآن، فلا يُختصر الإيقاف بتغيير الساعة.
 */
export async function lockRemaining(meta, setMeta, now = Date.now()){
  const until = Number(await meta('lockUntil', 0));
  if (until <= 0) return 0;
  const set = Number(await meta('lockSet', 0));
  if (set > now){
    const d = Math.max(0, until - set);
    await setMeta('lockSet', now); await setMeta('lockUntil', now + d);
    return d;
  }
  return Math.max(0, until - now);
}

/** يسجّل محاولة خاطئة ويضع الإيقاف المناسب لعددها. يُرجع العدد. */
export async function registerFailure(meta, setMeta, now = Date.now()){
  const f = Number(await meta('fails', 0)) + 1;
  await setMeta('fails', f);
  const d = lockDelay(f);
  if (d > 0){ await setMeta('lockSet', now); await setMeta('lockUntil', now + d); }
  return f;
}

export async function registerSuccess(setMeta, delMeta){
  await setMeta('fails', 0); await setMeta('lockUntil', 0); await delMeta('lockSet');
}
