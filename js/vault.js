/**
 * خزنة المفاتيح — نسخة الآيفون.
 *
 * نفس فكرة نسخة الأندرويد حرفياً: مفتاح عشوائي واحد اسمه «مفتاح
 * البيانات» تُشفَّر به كل السجلات والصور داخل المتصفح، ولا يُحفظ هذا
 * المفتاح عارياً أبداً بل مُغلّفاً برمز المنتسب. وتغيير الرمز يُعيد
 * تغليف المفتاح فقط فلا تُمَسّ السجلات ولا الصور.
 *
 * تنبيه: لا يوجد في نسخة المتصفح طريق آخر لفتح البيانات. من ينسى
 * رمزه يفقد سجلاته، وهذا ثمن أن تكون مشفّرة فعلاً.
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
  /** للفحص فقط. */
  openForTest(bytes){ dek = new Uint8Array(bytes); },
};

/* ───────────────────────── أدوات التشفير ───────────────────────── */

export function randomBytes(n){ return crypto.getRandomValues(new Uint8Array(n)); }

export const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,'0')).join('');
export const unhex = s => new Uint8Array((s.match(/../g) || []).map(h => parseInt(h,16)));

/** مفتاح تغليف مشتق من نص سرّي. */
export async function kek(secret, salt){
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {name:'PBKDF2', salt, iterations: ITER, hash:'SHA-256'}, base, KEY_LEN * 8);
  return new Uint8Array(bits);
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

/* ───────────────────── التغليف وفتح الخزنة ───────────────────── */
/*
 * الأغلفة تُحفظ في مخزن «meta» وتبقى غير مشفّرة بطبيعتها: هي نفسها
 * الأقفال. لا يُقرأ منها مفتاح البيانات بغير الرمز أو مفتاح الوحدة.
 */

export const VAULT_KEYS = ['dekPin','saltPin','pinLen'];

/** يُنشئ مفتاح بيانات جديداً إن لم يوجد، ويُغلّفه بالرمز. */
export async function setPin(meta, setMeta, pin){
  if (!dek) dek = randomBytes(KEY_LEN);
  const salt = randomBytes(16);
  await setMeta('saltPin', hex(salt));
  await setMeta('dekPin', hex(await seal(await kek(pin, salt), dek)));
  await setMeta('pinLen', pin.length);
  return dek;
}

/** هل اختار المنتسب رمزاً؟ (تشمل النسخة القديمة التي كانت تحفظ تجزئة). */
export async function hasPin(meta){
  return !!(await meta('dekPin')) || !!(await meta('pinHash'));
}

/**
 * يفتح الخزنة بالرمز. يُرجع 'pin' عند النجاح و'' عند الفشل.
 * النسخة القديمة كانت تحفظ تجزئة SHA-256 واحدة؛ تُقبل مرة أخيرة
 * ثم يُنقل الرمز فوراً إلى الاشتقاق البطيء وتُحذف التجزئة.
 */
export async function unlock(meta, setMeta, delMeta, pin){
  if (!pin) return '';
  const wrap = await meta('dekPin'), salt = await meta('saltPin');
  if (wrap && salt){
    const d = await unseal(await kek(pin, unhex(salt)), unhex(wrap));
    if (d){ dek = d; return 'pin'; }
    return '';
  }
  const oldHash = await meta('pinHash');
  if (oldHash){
    const s = await meta('pinSalt', '');
    const h = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s + '|' + pin)));
    if (h !== oldHash) return '';
    dek = randomBytes(KEY_LEN);
    await setPin(meta, setMeta, pin);
    await delMeta('pinHash');
    return 'pin';
  }
  return '';
}
