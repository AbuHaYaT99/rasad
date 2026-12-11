/**
 * قراءة ملفات «رصد» (.rasd) الصادرة من تطبيق الأندرويد.
 *
 * الملف أرشيف ZIP فيه manifest.json و visits.json و watch.json ومجلد photos/،
 * وقد يكون مشفّراً بكلمة مرور. صيغة التشفير نفسها التي يكتبها الأندرويد:
 *   "RASDENC1" (8) + ملح (16) + متجه تهيئة (16) + نص مشفّر + ختم HMAC-SHA256 (32)
 *   المفتاح = PBKDF2-HMAC-SHA1(كلمة المرور، الملح، 120000، 512 بت)
 *            أول 32 بايت للتشفير والباقي للختم.
 */

const MAGIC = 'RASDENC1';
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
    if (dv.getUint32(p, true) !== 0x02014b50) throw new RasdError('not-rasd', 'أرشيف تالف');
    const method = dv.getUint16(p + 10, true);
    const csize  = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    const local  = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + cmtLen;

    if (dv.getUint32(local, true) !== 0x04034b50) throw new RasdError('not-rasd', 'أرشيف تالف');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(start, start + csize);

    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, await inflate(raw));
    else throw new RasdError('not-rasd', 'طريقة ضغط غير مدعومة');
  }
  return out;
}

async function inflate(raw){
  if (typeof DecompressionStream === 'undefined')
    throw new RasdError('old-safari', 'هذا الآيفون قديم ولا يستطيع فكّ ضغط الملف');
  const s = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/* ---------------------- قراءة النسخة ---------------------- */

const text = u8 => new TextDecoder().decode(u8);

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

  return {
    exportId: String(m.exportId || ''), checkpoint: String(m.checkpoint || ''),
    exportedAt: Number(m.exportedAt) || 0, visits, watch, photos,
  };
}
