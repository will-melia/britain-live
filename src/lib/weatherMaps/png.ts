import { deflateSync } from "node:zlib";

// Minimal RGBA PNG writer (8 bits per channel, no interlace). Enough for map overlays and keeps
// the project free of an image dependency.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error("PNG buffer size does not match width x height");
  const stride = width * 4;
  // Each row starts with a filter byte. Filter 1 (Sub) stores each byte minus the pixel to its left,
  // which suits smooth fields; filter 0 suits sparse pictures. Whole picture both ways, keep the smaller.
  const build = (sub: boolean) => {
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
      const row = y * (stride + 1);
      raw[row] = sub ? 1 : 0;
      for (let i = 0; i < stride; i++) {
        const v = rgba[y * stride + i];
        raw[row + 1 + i] = sub ? (v - (i >= 4 ? rgba[y * stride + i - 4] : 0)) & 0xff : v;
      }
    }
    return deflateSync(raw, { level: 6 });
  };
  const plain = build(false);
  const sub = build(true);
  const compressed = sub.length < plain.length ? sub : plain;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
