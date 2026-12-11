/**
 * خزنة المفاتيح — نسخة الآيفون.
 *
 * نفس فكرة نسخة الأندرويد حرفياً: مفتاح عشوائي واحد اسمه «مفتاح
 * البيانات» تُشفَّر به كل السجلات والصور داخل المتصفح، ولا يُحفظ هذا
 * المفتاح عارياً أبداً بل مُغلّفاً برمز المنتسب. وتغيير الرمز يُعيد
 * تغليف المفتاح فقط فلا تُمَسّ السجلات ولا الصور.
 *
 * وللجهاز مفتاحان لا ثالث لهما: رمز المنتسب، والمفتاح الرئيسي الذي
 * عند الآمر وحده. فمن نُسي رمزه لا تضيع سجلاته، ومن لا يملك واحداً
 * منهما لا يقرأ منها حرفاً.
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

/* ──────────────── المفتاح الرئيسي: تشفير بمفتاح عام ──────────────── */
/*
 * نصف المفتاح العام فقط، مشتق من الرمز الرئيسي على منحنى P-256،
 * ومطابق تماماً لما في نسخة الأندرويد. من يقرأ هذا الملف لا يجد
 * الرمز ولا يستطيع أن يستنتجه، ولا أن يفتح به أي بيانات: وظيفته
 * تغليف مفتاح البيانات فقط. والرمز الصحيح وحده يشتقّ النصف الخاص
 * فيفتح ما غُلّف به، فتُسترجع بيانات أي جهاز نُسي رمزه.
 */
const MASTER_X = 'd7ae0fb74360c79964305eeac70c427859e844e65a5bb75773398b072aa155c4';
const MASTER_Y = 'b0382abbb8f1ad8a627967f1314ed8daafebf280930f0eafaedea972a793cece';
const MASTER_SALT = 'rasd-master-ec-v1';
/** بصمة قصيرة تميّز هذا المفتاح العام، فيُعاد التغليف إن تغيّر. */
export async function masterTag(){
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(MASTER_X + ':' + MASTER_Y))).slice(0,8);
}
const CURVE_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

const b64u = b => btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u = s => {
  const t = s.replace(/-/g,'+').replace(/_/g,'/');
  const bin = atob(t + '='.repeat((4 - t.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};

/** يشتقّ النصف الخاص من الرمز الرئيسي: اشتقاق ثابت يُطابق الأندرويد. */
async function masterScalar(pin){
  // 48 بايت ثم باقي القسمة: يمنع انحياز التوزيع
  const raw = await pbkdf2(pin, new TextEncoder().encode(MASTER_SALT), 48);
  const v = BigInt('0x' + hex(raw)) % (CURVE_N - 1n) + 1n;
  return unhex(v.toString(16).padStart(64, '0'));
}

async function masterPublicKey(){
  return crypto.subtle.importKey('jwk',
    {kty:'EC', crv:'P-256', x: b64u(unhex(MASTER_X)), y: b64u(unhex(MASTER_Y))},
    {name:'ECDH', namedCurve:'P-256'}, false, []);
}

/** يُغلّف مفتاح البيانات بالمفتاح العام الرئيسي. */
export async function masterSeal(dek){
  const pub = await masterPublicKey();
  const eph = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveBits']);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    {name:'ECDH', public: pub}, eph.privateKey, 256));
  const jwk = await crypto.subtle.exportKey('jwk', eph.publicKey);
  const ephBytes = concat(unb64u(jwk.x), unb64u(jwk.y));
  const key = new Uint8Array(await crypto.subtle.digest('SHA-256', concat(shared, ephBytes)));
  return concat(ephBytes, await seal(key, dek));
}

/** يفكّ ما غلّفته masterSeal بالرمز الرئيسي. null إن كان الرمز خاطئاً. */
export async function masterOpen(pin, blob){
  const b = new Uint8Array(blob);
  if (b.length < 64 + 12 + 16) return null;
  try {
    const ephBytes = b.slice(0, 64);
    const ephPub = await crypto.subtle.importKey('jwk',
      {kty:'EC', crv:'P-256', x: b64u(ephBytes.slice(0,32)), y: b64u(ephBytes.slice(32,64))},
      {name:'ECDH', namedCurve:'P-256'}, false, []);
    const d = await masterScalar(pin);
    const priv = await crypto.subtle.importKey('jwk',
      {kty:'EC', crv:'P-256', d: b64u(d), x: b64u(unhex(MASTER_X)), y: b64u(unhex(MASTER_Y))},
      {name:'ECDH', namedCurve:'P-256'}, false, ['deriveBits']);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH', public: ephPub}, priv, 256));
    const key = new Uint8Array(await crypto.subtle.digest('SHA-256', concat(shared, ephBytes)));
    return await unseal(key, b.slice(64));
  } catch { return null; }
}

/* ───────────────────── التغليف وفتح الخزنة ───────────────────── */
/*
 * الأغلفة تُحفظ في مخزن «meta» وتبقى غير مشفّرة بطبيعتها: هي نفسها
 * الأقفال. لا يُقرأ منها مفتاح البيانات بغير الرمز أو مفتاح الوحدة.
 */

export const VAULT_KEYS = ['dekPin','saltPin','dekMaster','masterTag','pinLen'];

/** يُنشئ مفتاح بيانات جديداً إن لم يوجد، ويُغلّفه بالرمز. */
export async function setPin(meta, setMeta, pin){
  if (!dek) dek = randomBytes(KEY_LEN);
  const salt = randomBytes(16);
  await setMeta('saltPin', hex(salt));
  await setMeta('dekPin', hex(await seal(await kek(pin, salt), dek)));
  await setMeta('pinLen', pin.length);
  // غلاف المفتاح الرئيسي، ليفتح الآمر الجهاز إن نُسي الرمز
  await setMeta('dekMaster', hex(await masterSeal(dek)));
  await setMeta('masterTag', await masterTag());
  return dek;
}

/** هل اختار المنتسب رمزاً؟ (تشمل النسخة القديمة التي كانت تحفظ تجزئة). */
export async function hasPin(meta){
  return !!(await meta('dekPin')) || !!(await meta('pinHash'));
}

/**
 * يفتح الخزنة بالرمز. يُرجع 'pin' أو 'master' عند النجاح و'' عند الفشل.
 * النسخة القديمة كانت تحفظ تجزئة SHA-256 واحدة؛ تُقبل مرة أخيرة
 * ثم يُنقل الرمز فوراً إلى الاشتقاق البطيء وتُحذف التجزئة.
 */
export async function unlock(meta, setMeta, delMeta, pin){
  if (!pin) return '';
  const wrap = await meta('dekPin'), salt = await meta('saltPin');
  if (wrap && salt){
    const d = await unseal(await kek(pin, unhex(salt)), unhex(wrap));
    if (d){
      dek = d;
      // أجهزة حُفظ رمزها قبل إضافة المفتاح الرئيسي، أو قبل تغييره
      if (!(await meta('dekMaster')) || (await meta('masterTag')) !== (await masterTag())){
        await setMeta('dekMaster', hex(await masterSeal(dek)));
        await setMeta('masterTag', await masterTag());
      }
      return 'pin';
    }
    // الرمز الرئيسي: يفتح أي جهاز مهما كان رمز المنتسب
    const m = await meta('dekMaster');
    if (m){
      const md = await masterOpen(pin, unhex(m));
      if (md){ dek = md; return 'master'; }
    }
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
