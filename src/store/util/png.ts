// Decodes the 8-bit RGB and RGBA PNGs of the terrain tiles, without a canvas:
// DecompressionStream inflates in browsers and node alike, so the app and the
// command line read the same exact elevations, untouched by colour
// management.

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export interface Png {
  width: number;
  height: number;
  rgba: Uint8Array;
}

async function inflate(data: Uint8Array) {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function decodePng(bytes: Uint8Array): Promise<Png> {
  if (SIGNATURE.some((b, i) => bytes[i] != b)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  for (let at = SIGNATURE.length; at + 8 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type == "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [depth, color, , , interlace] = data.subarray(8, 13);
      channels = color == 2 ? 3 : color == 6 ? 4 : 0;
      if (depth != 8 || !channels || interlace)
        throw new Error("unsupported PNG: only 8-bit RGB(A), not interlaced");
    } else if (type == "IDAT") {
      idat.push(data);
    } else if (type == "IEND") {
      break;
    }
    at += 12 + length;
  }
  if (!channels || !idat.length) throw new Error("PNG without image data");

  const raw = await inflate(
    idat.length == 1
      ? idat[0]
      : new Uint8Array(await new Blob(idat as BlobPart[]).arrayBuffer()),
  );
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error("PNG data too short");

  // Undo each row's filter in place, against the row above.
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const up = y ? pixels.subarray((y - 1) * stride, y * stride) : undefined;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= channels ? up[x - channels] : 0;
      let predict = 0;
      if (filter == 1) predict = a;
      else if (filter == 2) predict = b;
      else if (filter == 3) predict = (a + b) >> 1;
      else if (filter == 4) predict = paeth(a, b, c);
      else if (filter != 0) throw new Error(`unknown PNG filter ${filter}`);
      row[x] = (src[x] + predict) & 0xff;
    }
  }
  if (channels == 4) return { width, height, rgba: pixels };

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = pixels[i];
    rgba[j + 1] = pixels[i + 1];
    rgba[j + 2] = pixels[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}
