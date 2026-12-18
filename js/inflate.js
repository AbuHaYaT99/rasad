/**
 * فكّ ضغط deflate (RFC 1951) بلغة جافاسكربت وحدها.
 * بعض نسخ سفاري في الآيفون لا تفكّ ضغط ملفات الأندرويد بأداتها المدمجة،
 * فيُستعمل هذا بديلاً مضموناً يعمل على كل آيفون.
 */
const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

/** جدول هوفمان: عدد الرموز لكل طول، والرموز مرتبة. */
function build(lens){
  const counts = new Uint16Array(16), syms = new Uint16Array(lens.length), offs = new Uint16Array(16);
  for (const l of lens) counts[l]++;
  counts[0] = 0;
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  for (let i = 0; i < lens.length; i++) if (lens[i]) syms[offs[lens[i]]++] = i;
  return {counts, syms};
}

export function inflateRaw(src, sizeHint = 0){
  let pos = 0, bit = 0, bits = 0;
  let out = new Uint8Array(Math.max(sizeHint, src.length * 3, 1024)), n = 0;
  const need = k => { if (n + k > out.length){ const o = new Uint8Array(Math.max(out.length * 2, n + k)); o.set(out.subarray(0, n)); out = o; } };
  const get = k => {
    while (bits < k){
      if (pos >= src.length) throw new Error('inflate: نهاية غير متوقعة');
      bit |= src[pos++] << bits; bits += 8;
    }
    const v = bit & ((1 << k) - 1); bit >>>= k; bits -= k; return v;
  };
  const decode = t => {
    let code = 0, first = 0, idx = 0;
    for (let len = 1; len < 16; len++){
      code |= get(1);
      const c = t.counts[len];
      if (code - first < c) return t.syms[idx + code - first];
      idx += c; first = (first + c) << 1; code <<= 1;
    }
    throw new Error('inflate: رمز غير صالح');
  };
  let fixedL = null, fixedD = null;
  let last = 0;
  while (!last){
    last = get(1);
    const type = get(2);
    if (type === 0){
      bit = 0; bits = 0;
      if (pos + 4 > src.length) throw new Error('inflate: كتلة ناقصة');
      const len = src[pos] | (src[pos + 1] << 8); pos += 4;
      if (pos + len > src.length) throw new Error('inflate: كتلة ناقصة');
      need(len); out.set(src.subarray(pos, pos + len), n); n += len; pos += len;
      continue;
    }
    let lt, dt;
    if (type === 1){
      if (!fixedL){
        const l = new Uint8Array(288);
        l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
        fixedL = build(l); fixedD = build(new Uint8Array(30).fill(5));
      }
      lt = fixedL; dt = fixedD;
    } else if (type === 2){
      const hl = get(5) + 257, hd = get(5) + 1, hc = get(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hc; i++) cl[ORDER[i]] = get(3);
      const ct = build(cl);
      const lens = new Uint8Array(hl + hd);
      for (let i = 0; i < hl + hd;){
        const s = decode(ct);
        if (s < 16) lens[i++] = s;
        else {
          let rep, val = 0;
          if (s === 16){ if (!i) throw new Error('inflate'); val = lens[i - 1]; rep = 3 + get(2); }
          else if (s === 17) rep = 3 + get(3);
          else rep = 11 + get(7);
          if (i + rep > hl + hd) throw new Error('inflate');
          lens.fill(val, i, i + rep); i += rep;
        }
      }
      lt = build(lens.subarray(0, hl)); dt = build(lens.subarray(hl));
    } else throw new Error('inflate: نوع كتلة غير صالح');

    for (;;){
      const s = decode(lt);
      if (s < 256){ need(1); out[n++] = s; }
      else if (s === 256) break;
      else {
        const li = s - 257; if (li >= 29) throw new Error('inflate');
        const len = LBASE[li] + get(LEXT[li]);
        const di = decode(dt); if (di >= 30) throw new Error('inflate');
        const dist = DBASE[di] + get(DEXT[di]);
        if (dist > n) throw new Error('inflate: مسافة غير صالحة');
        need(len);
        for (let k = 0; k < len; k++, n++) out[n] = out[n - dist];
      }
    }
  }
  return out.slice(0, n);
}
