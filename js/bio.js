/**
 * فتح التطبيق بالبصمة أو بصمة الوجه — نسخة الآيفون.
 *
 * البصمة لا تخرج من الهاتف ولا يراها التطبيق أبداً: الذي يجري هو أن
 * الهاتف نفسه يحفظ مفتاحاً سرّياً لا يُطلعنا عليه إلا بعد أن يتحقّق
 * من صاحبه (Face ID أو Touch ID)، فنشتق منه مفتاحاً نُغلّف به «مفتاح
 * البيانات». هذا هو معيار WebAuthn مع إضافة PRF.
 *
 * فلا يُحفظ الرمز ولا مفتاح البيانات عارياً، ومن لا يملك وجه صاحب
 * الهاتف ولا رمزه لا يقرأ من السجلات حرفاً. ورمز الدخول يبقى هو
 * الأصل: البصمة اختصار له لا بديل عنه.
 *
 * تحتاج Safari على iOS 18 أو أحدث (إضافة PRF). وإن لم تتوفّر يُقال
 * ذلك صريحاً ولا يُفعّل شيء ناقص الأمان.
 */

import { Vault, randomBytes, hex, unhex, seal, unseal } from './vault.js';

const SALT = new TextEncoder().encode('rasd-bio-prf-v1');
const K_ID = 'bioId';        // رقم بطاقة الاعتماد عند الهاتف
const K_WRAP = 'bioWrap';    // مفتاح البيانات مُغلّفاً بمفتاح البصمة

const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b)))
  .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u = s => Uint8Array.from(
  atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));

/** هل يدعم هذا المتصفّح WebAuthn أصلاً؟ */
export function supported(){
  return !!(window.PublicKeyCredential && navigator.credentials?.create);
}

/** هل في الجهاز نفسه بصمة أو بصمة وجه صالحة للاستعمال؟ */
export async function available(){
  if (!supported()) return false;
  if (!window.isSecureContext) return false;
  try {
    return !!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch { return false; }
}

/** سبب عدم توفّر البصمة، بكلام يفهمه المنتسب. */
export async function reason(){
  if (!window.isSecureContext) return 'البصمة تحتاج اتصالاً مُؤمّناً (https)';
  if (!supported()) return 'هذا المتصفّح لا يدعم فتح التطبيق بالبصمة';
  if (!(await available())) return 'لا توجد بصمة أو بصمة وجه مسجّلة في هذا الجهاز';
  return 'يحتاج Safari على iOS 18 أو أحدث. حدّث نظام الهاتف ثم أعد المحاولة';
}

/** هل فعّل المنتسب الدخول بالبصمة على هذا الجهاز؟ */
export async function enabled(meta){
  return !!(await meta(K_ID)) && !!(await meta(K_WRAP));
}

/** يُلغي الدخول بالبصمة (الغلاف يُمحى، فلا يفتح شيء بعدها). */
export async function disable(delMeta){
  await delMeta(K_ID);
  await delMeta(K_WRAP);
}

/**
 * يشتق مفتاح تغليف من سرّ الجهاز، لا من الرمز. يُرجع 32 بايتاً خاماً
 * لأن seal / unseal في الخزنة تأخذ المفتاح خاماً.
 */
async function keyFrom(secret){
  const raw = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name:'HKDF', hash:'SHA-256', salt: SALT, info: new TextEncoder().encode('rasd-bio-wrap') },
    raw, 256));
}

/**
 * يفعّل البصمة: يُسجّل مفتاحاً عند الهاتف، ثم يطلب تحقّقاً واحداً
 * ليستخرج السرّ ويُغلّف به مفتاح البيانات. يُستدعى والخزنة مفتوحة فقط.
 */
export async function enable(meta, setMeta, delMeta, checkpoint = 'راصد'){
  if (!Vault.isOpen) throw new Error('يجب فتح التطبيق بكلمة المرور أولاً');
  if (!(await available())) throw new Error(await reason());
  let cred;
  try {
    cred = await navigator.credentials.create({ publicKey: {
      rp: { name: 'راصد', id: location.hostname },
      user: { id: randomBytes(16), name: 'rasd', displayName: checkpoint },
      challenge: randomBytes(32),
      pubKeyCredParams: [{ type:'public-key', alg:-7 }, { type:'public-key', alg:-257 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'required',
      },
      timeout: 60000,
      extensions: { prf: {} },
    }});
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return false;  // ألغى هو
    throw new Error('تعذّر تسجيل البصمة في هذا الجهاز');
  }
  if (!cred) return false;
  if (!cred.getClientExtensionResults?.().prf?.enabled){
    throw new Error('هذا المتصفّح لا يدعم اشتقاق مفتاح من البصمة (PRF). يحتاج iOS 18 أو أحدث');
  }
  const id = b64u(cred.rawId);
  const secret = await evaluate(id);
  if (!secret) return false;
  const wrap = await seal(await keyFrom(secret), Vault.key());
  await setMeta(K_ID, id);
  await setMeta(K_WRAP, hex(wrap));
  return true;
}

/** يطلب من الجهاز سرّ هذه البطاقة بعد تحقّقه من صاحبه. */
async function evaluate(id){
  let a;
  try {
    a = await navigator.credentials.get({ publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ type:'public-key', id: unb64u(id) }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: SALT } } },
    }});
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return null;  // ألغى هو
    throw new Error('تعذّر التحقّق من البصمة');
  }
  const r = a?.getClientExtensionResults?.().prf?.results?.first;
  if (!r) throw new Error('لم يُعطِ الجهاز مفتاح البصمة. يحتاج iOS 18 أو أحدث');
  return r;
}

/**
 * يفتح الخزنة بالبصمة. يُرجع true عند الفتح، وfalse إن ألغى المنتسب.
 * عند النجاح يصبح مفتاح البيانات جاهزاً كما لو أُدخل الرمز.
 */
export async function unlock(meta, setMeta, delMeta){
  const id = await meta(K_ID), w = await meta(K_WRAP);
  if (!id || !w) throw new Error('الدخول بالبصمة غير مفعّل');
  const secret = await evaluate(id);
  if (!secret) return false;
  const dek = await unseal(await keyFrom(secret), unhex(w));
  if (!dek){
    await disable(delMeta);
    throw new Error('غلاف البصمة لم يُفتح. ادخل بكلمة المرور ثم أعد تفعيل البصمة');
  }
  Vault.openWithKey(dek);
  return true;
}

export const BIO_KEYS = [K_ID, K_WRAP];
