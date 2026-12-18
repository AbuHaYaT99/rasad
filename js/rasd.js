/**
 * قراءة ملفات «رصد» (.rasd) الصادرة من تطبيق الأندرويد.
 *
 * الملف أرشيف ZIP فيه manifest.json و visits.json و watch.json ومجلد photos/،
 * وقد يكون مشفّراً بكلمة مرور. صيغة التشفير نفسها التي يكتبها الأندرويد:
 *   "RASDENC1" (8) + ملح (16) + متجه تهيئة (16) + نص مشفّر + ختم HMAC-SHA256 (32)
 *   المفتاح = PBKDF2-HMAC-SHA1(كلمة المرور، الملح، 120000، 512 بت)
 *            أول 32 بايت للتشفير والباقي للختم.
 *
 * ومن الإصدار 2.34 يحمل كل ملف «sign.json» في آخره: بصمة SHA-256 لكل
 * ملف في الأرشيف، موقّعة بمفتاح ECDSA P-256 خاص بالهاتف المرسل. فيعرف
 * المستلم أن الملف من ذلك الهاتف بعينه وأنه لم يتغيّر فيه حرف.
 */

import {inflateRaw} from './inflate.js';

const MAGIC = 'RASDENC1';

/**
 * المفتاح الموحّد القديم: كانت الملفات قبل الإصدار 2.30 تُشفَّر به.
 * يبقى للقراءة فقط، فلا يُشفَّر به شيء جديد.
 */
export const APP_KEY = '1999';
const ITER = 120000, HEAD = 8 + 16 + 16, MAC = 32;

/** أخطاء يفهمها المستخدم: كل واحد منها له رسالة واضحة في الشاشة. */
export class RasdError extends Error {
  constructor(code, msg){ super(msg); this.code = code; }
}

const ascii = (u8, a, b) => String.fromCharCode(...u8.subarray(a, b));

export const isRasdZip = u8 => u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B;
export const isEncrypted = u8 => u8.length > HEAD + MAC && ascii(u8, 0, 8) === MAGIC;

/* ---------------------- فكّ التشفير ---------------------- */

async function deriveKeys(password, salt){
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    {name:'PBKDF2', hash:'SHA-1', salt, iterations: ITER}, base, 512));
  return {enc: bits.slice(0, 32), mac: bits.slice(32, 64)};
}

export async function decrypt(u8, password){
  if (!password) throw new RasdError('needs-password', 'الملف محمي بكلمة مرور');
  const salt = u8.slice(8, 24), iv = u8.slice(24, 40);
  const body = u8.subarray(0, u8.length - MAC);      // كل ما قبل الختم داخلٌ في الحساب
  const tag  = u8.subarray(u8.length - MAC);
  const {enc, mac} = await deriveKeys(password, salt);

  const macKey = await crypto.subtle.importKey('raw', mac, {name:'HMAC', hash:'SHA-256'}, false, ['verify']);
  if (!await crypto.subtle.verify('HMAC', macKey, tag, body))
    throw new RasdError('bad-password', 'كلمة المرور غير صحيحة أو الملف تالف');

  const encKey = await crypto.subtle.importKey('raw', enc, 'AES-CBC', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({name:'AES-CBC', iv}, encKey, body.subarray(HEAD));
  return new Uint8Array(plain);
}

/* ------------------------- ZIP ------------------------- */

/**
 * يفكّ أرشيف ZIP بسيطاً (مخزَّن أو مضغوط deflate).
 * تُقرأ الأحجام من الفهرس المركزي لا من ترويسة كل ملف، لأن الأندرويد
 * يكتب الأرشيف تدفّقياً فيترك أحجام الترويسات أصفاراً.
 */
export async function unzip(u8){
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 70000; i--)
    if (dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
  if (eocd < 0) throw new RasdError('not-rasd', 'الملف ليس أرشيف رصد');

  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();

  for (let i = 0; i < count; i++){
    const p0 = p;
    if (dv.getUint32(p, true) !== 0x02014b50) throw new RasdError('not-rasd', 'أرشيف تالف');
    const method = dv.getUint16(p + 10, true);
    const csize  = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    const local  = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + cmtLen;
    // اسم مكرّر لا يكتبه أي تطبيق راصد: قد يكون محاولة لإخفاء ملف عن التوقيع
    if (out.has(name)) throw new RasdError('not-rasd', 'أرشيف تالف');

    if (dv.getUint32(local, true) !== 0x04034b50) throw new RasdError('not-rasd', 'أرشيف تالف');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(start, start + csize);

    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, await inflate(raw, dv.getUint32(p0 + 24, true)));
    else throw new RasdError('not-rasd', 'طريقة ضغط غير مدعومة');
  }
  return out;
}

/**
 * فكّ الضغط: بأداة المتصفح إن وُجدت ونجحت، وإلا بالبديل المكتوب هنا.
 * بعض نسخ سفاري تعجز عن ملفات الأندرويد، فلا يُعتمد عليها وحدها.
 */
async function inflate(raw, size){
  if (typeof DecompressionStream !== 'undefined'){
    try {
      const s = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const u = new Uint8Array(await new Response(s).arrayBuffer());
      if (!size || u.length === size) return u;
    } catch {}
  }
  try { return inflateRaw(raw, size); }
  catch { throw new RasdError('not-rasd', 'أرشيف تالف'); }
}

/* ---------------------- قراءة النسخة ---------------------- */

const text = u8 => new TextDecoder().decode(u8);
const hexOf = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
function unhexStrict(h){
  if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('hex');
  return new Uint8Array(h.match(/../g)?.map(x => parseInt(x, 16)) || []);
}
const sha256 = async u8 => new Uint8Array(await crypto.subtle.digest('SHA-256', u8));

/* ======================== التوقيع ======================== */

export const SIGN_ENTRY = 'sign.json';
const K_SIGN = 'signKey', K_TRUST = 'trust_v1';

/** النص الذي يُوقَّع: بصمة كل ملف في الأرشيف مرتبة بالاسم. مطابق للأندرويد. */
export function signedText(files){
  return new TextEncoder().encode('rasd-sign-v1\n' +
    Object.keys(files).sort().map(n => `${n}\t${files[n]}\n`).join(''));
}

/** بصمة مفتاح التوقيع: 16 حرفاً في أربع مجموعات، يقارنها المنتسبان هاتفياً. */
export async function fingerprint(pub){
  return hexOf((await sha256(pub)).slice(0, 8)).toUpperCase().match(/.{4}/g).join('-');
}

/**
 * مفتاح التوقيع الخاص بهذا الهاتف: يولّده المتصفح «غير قابل للإخراج»
 * ويحفظه في مخزنه، فلا يقرؤه أي كود ولا يخرج من الهاتف.
 */
export async function deviceSigner(meta, setMeta, create = true){
  let kp = await meta(K_SIGN);
  if (!kp){
    if (!create) return null;
    const g = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, false, ['sign', 'verify']);
    await setMeta(K_SIGN, {privateKey: g.privateKey, publicKey: g.publicKey});
    kp = await meta(K_SIGN);
    if (!kp) throw new Error('تعذّر حفظ مفتاح التوقيع في هذا المتصفح');
  }
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return {
    pub, fp: await fingerprint(pub),
    sign: async d => new Uint8Array(await crypto.subtle.sign({name:'ECDSA', hash:'SHA-256'}, kp.privateKey, d)),
  };
}

/**
 * يفحص توقيع الأرشيف: كل ملف فيه مذكور في التوقيع ببصمته نفسها، ولا
 * ملف زائد ولا ناقص، والتوقيع صحيح بالمفتاح المرفق.
 * @returns {{state:'unsigned'}|{state:'signed', pub, fp}|{state:'tampered'}}
 */
export async function verifySig(files){
  const se = files.get(SIGN_ENTRY);
  if (!se) return {state: 'unsigned'};
  const bad = {state: 'tampered'};
  try {
    const j = JSON.parse(text(se));
    const pub = unhexStrict(j.pub), sig = unhexStrict(j.sig);
    const listed = j.files;
    if (!listed || typeof listed !== 'object') return bad;
    const names = [...files.keys()].filter(n => n !== SIGN_ENTRY && !n.endsWith('/'));
    const keys = Object.keys(listed);
    if (names.length !== keys.length || names.some(n => !Object.prototype.hasOwnProperty.call(listed, n))) return bad;
    for (const n of names) if (hexOf(await sha256(files.get(n))) !== listed[n]) return bad;
    if (pub.length !== 65 || pub[0] !== 4 || sig.length !== 64) return bad;
    const key = await crypto.subtle.importKey('raw', pub, {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']);
    const ok = await crypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, key, sig, signedText(listed));
    return ok ? {state: 'signed', pub, fp: await fingerprint(pub)} : bad;
  } catch { return bad; }
}

/* ── الثقة عند أول استلام: من أرسل ماذا من قبل (مطابق للأندرويد) ── */

/**
 * حكم الثقة على ملف مستلم مقارنةً بما استُلم من قبل:
 *  new           أول ملف موقّع من هذا الهاتف
 *  known         موقّع ببصمة الهاتف نفسه في المرات السابقة
 *  changed       معرّف هاتف معروف بتوقيع آخر: مزوّر غالباً
 *  dropped       ملفات هذا الهاتف السابقة موقّعة، وهذا بلا توقيع
 *  other-device  اسم سيطرة معروف ببصمة أخرى
 *  unsigned      بلا توقيع ولا سابقة: ملف من نسخة قديمة
 */
export async function trustOf(meta, exportId, checkpoint, sig){
  const all = (await meta(K_TRUST, [])) || [];
  const byId = all.find(x => x.id === exportId);
  const name = (checkpoint || '').trim();
  if (sig.state !== 'signed') return byId ? 'dropped' : 'unsigned';
  const fp = sig.fp;
  if (byId) return byId.fp === fp ? 'known' : 'changed';
  if (name && all.some(x => x.name === name && x.fp !== fp) && !all.some(x => x.name === name && x.fp === fp))
    return 'other-device';
  return all.some(x => x.fp === fp) ? 'known' : 'new';
}

/** يحفظ بصمة المرسل بعد الاستلام، فتُقارن بها ملفاته القادمة. */
export async function rememberSender(meta, setMeta, exportId, checkpoint, sig){
  if (sig.state !== 'signed') return;
  const all = ((await meta(K_TRUST, [])) || []).filter(x => x.id !== exportId);
  all.push({id: exportId, name: (checkpoint || '').trim(), fp: sig.fp});
  await setMeta(K_TRUST, all);
}

/* ── رمز الملف: 16 رقماً عشوائياً يولّده التطبيق، لا يُخمَّن ولو تسرّب الملف ── */

export function newFileCode(){
  let s = '';
  while (s.length < 16){
    for (const b of crypto.getRandomValues(new Uint8Array(24))){
      if (b < 250 && s.length < 16) s += String(b % 10);      // بلا انحياز
    }
  }
  return s;
}

/** الرمز في أربع مجموعات ليسهل إملاؤه هاتفياً. */
export const formatCode = c => (c.match(/.{1,4}/g) || []).join(' ');

/**
 * يقرأ ملف رصد كاملاً ويُرجعه بصيغة نسخة الويب.
 * @returns {{exportId, checkpoint, exportedAt, visits, watch, photos: Map<string,Blob>}}
 */
export async function readRasd(bytes, password){
  let u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (isEncrypted(u8)) u8 = await decrypt(u8, password);
  else if (!isRasdZip(u8)) throw new RasdError('not-rasd', 'الملف ليس ملف رصد');

  const files = await unzip(u8);
  const mf = files.get('manifest.json');
  if (!mf) throw new RasdError('not-rasd', 'الملف ليس ملف رصد');
  const m = JSON.parse(text(mf));
  if (m.format !== 'rasd') throw new RasdError('not-rasd', 'الملف ليس ملف رصد');
  const sig = await verifySig(files);
  if (sig.state === 'tampered') throw new RasdError('tampered',
    '⛔ هذا الملف عُدِّل بعد توقيعه، أو توقيعه مزوّر. لم يُستورد منه شيء. اتصل بالمرسل واطلب منه إرسال الملف من جديد.');

  const photos = new Map();
  for (const [name, data] of files)
    if (/^photos\/\d+\.jpg$/.test(name)) photos.set(name, new Blob([data], {type:'image/jpeg'}));

  const visits = JSON.parse(text(files.get('visits.json') || new Uint8Array([0x5b, 0x5d])))
    .map(j => ({
      kind: j.plateKind || 'new',
      number: j.plateNumber || '', letter: j.plateLetter || '',
      code: j.govCode || '', gov: j.govName || '',
      driver: j.driver || '', color: j.color || '',
      carType: j.carType || '', carModel: j.carModel || '',
      material: j.material || '', quantity: j.quantity || '',
      officer: j.officer || '', notes: j.notes || '',
      checkpoint: j.checkpoint || m.checkpoint || '',
      createdAt: Number(j.createdAt) || 0,
      photoEntry: typeof j.photo === 'string' ? j.photo : '',
      photo: 0,
    }));

  const wf = files.get('watch.json');
  const watch = wf ? JSON.parse(text(wf)).filter(w => (w.reason || '').trim()).map(w => ({
    number: w.plateNumber || '', extra: w.plateExtra || '',
    driver: w.driver || '', color: w.color || '', carType: w.carType || '',
    reason: w.reason || '', priority: Number(w.priority) || 3,
    addedBy: w.addedBy || '', createdAt: Number(w.createdAt) || 0,
  })) : [];

  const qf = files.get('quota.json');
  const quota = qf ? JSON.parse(text(qf)) : [];

  return {
    exportId: String(m.exportId || ''), checkpoint: String(m.checkpoint || ''),
    exportedAt: Number(m.exportedAt) || 0, visits, watch, quota, photos, sig,
  };
}

/* ===================== كتابة ملف .rasd ===================== */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++){
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(u8){
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/**
 * يبني أرشيف ZIP بطريقة «مخزَّن» (بلا ضغط).
 * الصور JPEG مضغوطة أصلاً، وملفات النص صغيرة، فالضغط لا يوفّر شيئاً يُذكر
 * ويُبقي الكود بسيطاً وسريعاً على الهاتف.
 * @param entries [اسم, بايتات][]
 */
function zipStored(entries){
  const enc = new TextEncoder();
  const parts = [], dir = [];
  let offset = 0;

  for (const [name, data] of entries){
    const nb = enc.encode(name), crc = crc32(data);
    const local = new Uint8Array(30 + nb.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);                       // أقل إصدار يفك الأرشيف
    dv.setUint16(6, 0x0800, true);                   // الأسماء بترميز UTF-8
    dv.setUint16(8, 0, true);                        // مخزَّن
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nb.length, true);
    local.set(nb, 30);
    parts.push(local, data);

    const cen = new Uint8Array(46 + nb.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nb, 46);
    dir.push(cen);

    offset += local.length + data.length;
  }

  const dirSize = dir.reduce((a, d) => a + d.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);

  const all = [...parts, ...dir, end];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of all){ out.set(p, at); at += p.length; }
  return out;
}

/** يشفّر بنفس صيغة الأندرويد تماماً، فيفتحه الأندرويد بكلمة المرور نفسها. */
export async function encryptRasd(u8, password){
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const {enc, mac} = await deriveKeys(password, salt);
  const encKey = await crypto.subtle.importKey('raw', enc, 'AES-CBC', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC', iv}, encKey, u8));

  const body = new Uint8Array(HEAD + ct.length);
  body.set(new TextEncoder().encode(MAGIC), 0);
  body.set(salt, 8); body.set(iv, 24); body.set(ct, HEAD);

  const macKey = await crypto.subtle.importKey('raw', mac, {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const tag = new Uint8Array(await crypto.subtle.sign('HMAC', macKey, body));

  const out = new Uint8Array(body.length + tag.length);
  out.set(body, 0); out.set(tag, body.length);
  return out;
}

/**
 * يكتب نسخة بصيغة الأندرويد نفسها (.rasd) حتى يقرأها أي هاتف، مع الصور.
 * @param data {exportId, checkpoint, visits, watch, quota, photoOf}
 *        photoOf(visit) يُرجع Blob للصورة أو null.
 * @param password كلمة مرور اختيارية، أو فارغة لملف بلا تشفير.
 * @param onProgress (done, total)
 * @param signer مفتاح توقيع الهاتف من deviceSigner، فيُضاف sign.json في آخر الأرشيف.
 */
export async function writeRasd(data, password, onProgress = () => {}, signer = null){
  const enc = new TextEncoder();
  const json = o => enc.encode(JSON.stringify(o));
  const exportedAt = Date.now();
  const entries = [];
  const out = [];

  for (let i = 0; i < data.visits.length; i++){
    const v = data.visits[i];
    let entry = '';
    const blob = await data.photoOf(v);
    if (blob){
      entry = `photos/${i}.jpg`;
      entries.push([entry, new Uint8Array(await blob.arrayBuffer())]);
    }
    out.push({
      plate: v.plate || '', plateKey: v.plateKey || '',
      plateKind: v.kind || 'new', plateNumber: v.number || '', plateLetter: v.letter || '',
      govCode: v.code || '', govName: v.gov || '',
      driver: v.driver || '', color: v.color || '',
      carType: v.carType || '', carModel: v.carModel || '',
      material: v.material || '', quantity: v.quantity || '',
      officer: v.officer || '', notes: v.notes || '',
      checkpoint: v.checkpoint || data.checkpoint || '',
      createdAt: v.createdAt || 0, photo: entry,
    });
    onProgress(i + 1, data.visits.length);
  }

  entries.unshift(['manifest.json', json({
    format: 'rasd', version: 1, exportId: data.exportId,
    checkpoint: data.checkpoint || '', exportedAt, count: out.length,
  })]);
  entries.push(['visits.json', json(out)]);
  entries.push(['watch.json', json((data.watch || []).map(w => ({
    plateNumber: w.number || '', plateExtra: w.extra || '',
    driver: w.driver || '', color: w.color || '', carType: w.carType || '',
    reason: w.reason || '', priority: Number(w.priority) || 3,
    addedBy: w.addedBy || '', createdAt: w.createdAt || 0,
  })))]);
  // الحصص والتعهدات: يقرؤها الآيفون، ويتجاهلها الأندرويد بلا ضرر
  entries.push(['quota.json', json(data.quota || [])]);

  if (signer){
    const files = {};
    for (const [name, b] of entries) files[name] = hexOf(await sha256(b));
    const sorted = Object.fromEntries(Object.keys(files).sort().map(k => [k, files[k]]));
    entries.push([SIGN_ENTRY, json({
      v: 1, alg: 'ES256', pub: hexOf(signer.pub),
      sig: hexOf(await signer.sign(signedText(files))), files: sorted,
    })]);
  }

  let bytes = zipStored(entries);
  if (password) bytes = await encryptRasd(bytes, password);
  return {bytes, exportedAt, photos: out.filter(v => v.photo).length};
}
