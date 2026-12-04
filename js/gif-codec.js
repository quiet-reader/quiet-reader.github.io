// Small, dependency-free GIF89a encoder used by the local Video tools.
// Uses a fixed RGB palette so the encoder stays deterministic and offline.
export function encodeGif(frames, width, height, fps, paletteBits = 8) {
  if (!frames.length) throw new Error('No frames were supplied.');
  const bits = Math.max(6, Math.min(8, paletteBits));
  const paletteSize = 1 << bits;
  const rBits = bits === 6 ? 2 : 3;
  const gBits = bits === 8 ? 3 : bits === 7 ? 2 : 2;
  const bBits = bits - rBits - gBits;
  const rMax = (1 << rBits) - 1, gMax = (1 << gBits) - 1, bMax = (1 << bBits) - 1;
  const palette = new Uint8Array(paletteSize * 3);
  for (let i = 0; i < paletteSize; i++) {
    const r = (i >> (gBits + bBits)) & rMax;
    const g = (i >> bBits) & gMax;
    const b = i & bMax;
    const p = i * 3;
    palette[p] = Math.round(r * 255 / rMax);
    palette[p + 1] = Math.round(g * 255 / gMax);
    palette[p + 2] = Math.round(b * 255 / bMax);
  }
  const bytes = [];
  const push = (...values) => bytes.push(...values);
  const word = value => push(value & 255, (value >> 8) & 255);
  const text = value => { for (let i = 0; i < value.length; i++) push(value.charCodeAt(i)); };
  const subBlocks = data => {
    for (let i = 0; i < data.length; i += 255) {
      const part = data.subarray(i, Math.min(i + 255, data.length));
      push(part.length); for (const value of part) push(value);
    }
    push(0);
  };
  const lzw = pixels => {
    const clear = 1 << bits, end = clear + 1;
    let codeSize = bits + 1, nextCode = end + 1;
    let dictionary = new Map();
    const output = [];
    let accumulator = 0, accumulatorBits = 0;
    const emit = code => {
      accumulator |= code << accumulatorBits;
      accumulatorBits += codeSize;
      while (accumulatorBits >= 8) {
        output.push(accumulator & 255);
        accumulator >>>= 8; accumulatorBits -= 8;
      }
    };
    const reset = () => {
      dictionary = new Map();
      codeSize = bits + 1;
      nextCode = end + 1;
    };
    emit(clear);
    if (!pixels.length) { emit(end); if (accumulatorBits) output.push(accumulator & 255); return new Uint8Array(output); }
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const value = pixels[i], key = prefix * 256 + value;
      const found = dictionary.get(key);
      if (found !== undefined) { prefix = found; continue; }
      emit(prefix);
      if (nextCode < 4096) {
        dictionary.set(key, nextCode++);
        // The decoder builds its dictionary one emitted code behind the encoder.
        // Delay the width increase by one entry so both sides read the next code
        // with the same bit width (otherwise the image corrupts after ~256 pixels).
        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clear); reset();
      }
      prefix = value;
    }
    emit(prefix); emit(end);
    if (accumulatorBits) output.push(accumulator & 255);
    return new Uint8Array(output);
  };
  text('GIF89a'); word(width); word(height);
  push(0x80 | 0x70 | (bits - 1), 0, 0);
  for (const value of palette) push(value);
  // Infinite loop extension.
  push(0x21, 0xff, 0x0b); text('NETSCAPE2.0'); push(3, 1, 0, 0, 0);
  const delay = Math.max(1, Math.round(100 / Math.max(1, fps)));
  for (const frame of frames) {
    push(0x21, 0xf9, 4, 4); word(frame.delay ?? delay); push(0, 0);
    push(0x2c); word(0); word(0); word(width); word(height); push(0);
    const rgba = frame.data;
    const indexed = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < indexed.length; i++, p += 4) {
      const r = Math.round(rgba[p] * rMax / 255);
      const g = Math.round(rgba[p + 1] * gMax / 255);
      const b = Math.round(rgba[p + 2] * bMax / 255);
      indexed[i] = (r << (gBits + bBits)) | (g << bBits) | b;
    }
    push(bits);
    subBlocks(lzw(indexed));
  }
  push(0x3b);
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
}
