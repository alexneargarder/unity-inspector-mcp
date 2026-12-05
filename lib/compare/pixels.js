export function diffPixels(a, b, width, height, channels, delta) {
  const result = { differing: 0, maxDelta: 0, bbox: null, beyond: 0 };
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b)) return result;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += channels) {
      let largest = 0;
      for (let c = 0; c < channels; c++) {
        const d = Math.abs(a[i + c] - b[i + c]);
        if (d > largest) largest = d;
      }
      if (largest === 0) continue;
      result.differing++;
      if (largest > result.maxDelta) result.maxDelta = largest;
      if (largest > delta) result.beyond++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (result.differing > 0) result.bbox = [left, top, right - left + 1, bottom - top + 1];
  return result;
}
