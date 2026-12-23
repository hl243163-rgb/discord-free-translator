import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const outDir = path.resolve(import.meta.dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

// Signed distance helpers in normalized [-1, 1] coordinates
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

// Crisp translation glyph: "A" on top-left + "文" strokes on bottom-right + chat bubble badge
function sampleIcon(nx, ny) {
  // Background rounded square (Discord Blurple gradient)
  const bgDist = sdRoundedBox(nx, ny, 0.92, 0.92, 0.28);
  if (bgDist > 0.02) return [0, 0, 0, 0];

  const t = Math.max(0, Math.min(1, (nx + ny + 1.8) / 3.6));
  // #5865F2 -> #7289DA -> #4752C4 sleek gradient
  let r = 88 * (1 - t) + 65 * t;
  let g = 101 * (1 - t) + 82 * t;
  let b = 242 * (1 - t) + 216 * t;
  let a = bgDist < 0 ? 255 : Math.max(0, 255 * (1 - bgDist / 0.02));

  // Subtle top-left highlight card (light translucent bubble)
  const bubble1 = sdRoundedBox(nx + 0.24, ny + 0.22, 0.42, 0.36, 0.14);
  if (bubble1 < 0) {
    r = r * 0.8 + 255 * 0.2;
    g = g * 0.8 + 255 * 0.2;
    b = b * 0.8 + 255 * 0.2;
  }

  // Bottom-right vibrant mint/white speech tile
  const bubble2 = sdRoundedBox(nx - 0.22, ny - 0.24, 0.43, 0.37, 0.14);
  if (bubble2 < 0) {
    // Crisp white tile
    r = 245;
    g = 247;
    b = 255;
  }

  // Draw crisp white "A" inside top-left bubble
  const strokeA = 0.068;
  const dA = Math.min(
    sdSegment(nx, ny, -0.24, -0.44, -0.44, -0.02),
    sdSegment(nx, ny, -0.24, -0.44, -0.04, -0.02),
    sdSegment(nx, ny, -0.37, -0.17, -0.11, -0.17)
  );
  if (dA < strokeA) {
    r = 255;
    g = 255;
    b = 255;
  }

  // Draw crisp blurple "文" inside bottom-right white tile
  const strokeW = 0.064;
  const dWen = Math.min(
    sdSegment(nx, ny, 0.22, -0.04, 0.22, 0.04),      // top dot
    sdSegment(nx, ny, -0.02, 0.09, 0.46, 0.09),      // horizontal bar
    sdSegment(nx, ny, 0.36, 0.09, 0.04, 0.47),       // left sweeping stroke
    sdSegment(nx, ny, 0.10, 0.13, 0.42, 0.47)        // right sweeping stroke
  );
  if (dWen < strokeW && bubble2 < 0.02) {
    r = 71;
    g = 82;
    b = 196;
  }

  return [r, g, b, a];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling for smooth edges
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = ((x + (sx + 0.5) / ss) / size) * 2 - 1;
          const ny = ((y + (sy + 0.5) / ss) / size) * 2 - 1;
          const [sr, sg, sb, sa] = sampleIcon(nx, ny);
          r += sr * sa;
          g += sg * sa;
          b += sb * sa;
          a += sa;
        }
      }
      const idx = (y * size + x) * 4;
      const avgA = a / (ss * ss);
      if (avgA > 0) {
        rgba[idx] = Math.round(r / a);
        rgba[idx + 1] = Math.round(g / a);
        rgba[idx + 2] = Math.round(b / a);
        rgba[idx + 3] = Math.round(avgA);
      }
    }
  }
  return encodePng(size, size, rgba);
}

for (const size of [16, 48, 128]) {
  const png = renderIcon(size);
  const filePath = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(filePath, png);
  console.log(`Generated ${filePath} (${png.length} bytes)`);
}
