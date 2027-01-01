// SPDX-License-Identifier: AGPL-3.0-or-later
// Screenshots, drawn again before they're kept: what comes out has the pixels and nothing else. No
// place, phone or time, nothing hidden behind the picture, and the name is ours.

/** The most pixels a picture may have: a small file can hold a huge one. */
const MAX_PIXELS = 50e6;
const MAX_BYTES = 10 * 1024 * 1024;
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const BAD = "Screenshots must be PNG, JPEG or WebP images.";

/** Width and height, from the first bytes of a picture of [type], or null. */
function dimensions(b, type) {
  const be = (i) => (b[i] << 8) | b[i + 1];
  if (type === "image/png") return b.length < 24 ? null : [be(16) * 65536 + be(18), be(20) * 65536 + be(22)];
  if (type === "image/webp") {
    if (b.length < 30) return null;
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8X") return [1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16))];
    if (kind === "VP8L") return [1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | (b[22] >> 6))];
    if (kind === "VP8 ") return [(b[26] | (b[27] << 8)) & 0x3fff, (b[28] | (b[29] << 8)) & 0x3fff];
    return null;
  }
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [be(at + 7), be(at + 5)];
    at += 2 + be(at + 2);
  }
  return null;
}

/** One at a time: drawing a big picture takes a lot of memory. */
function inTurn(app, work) {
  const store = app.store();
  const mark = $security.randomString(16);
  for (let i = 0; store.getOrSet("pictures:turn", () => mark) !== mark; i++) {
    if (i > 200) throw new TooManyRequestsError("A lot of screenshots are coming in right now. Try again in a minute.");
    sleep(50);
  }
  try {
    return work();
  } finally {
    store.remove("pictures:turn");
  }
}

function read(fsys, key, max) {
  const reader = fsys.getReader(key);
  try {
    return toBytes(reader, max);
  } finally {
    reader.close();
  }
}

/** [files] as sent, drawn again: files to keep, called screenshot-1 and so on. */
function redraw(app, files) {
  if (!files.length) return [];
  return inTurn(app, () => {
    const type = require(`${__hooks}/bugs.js`).imageType;
    const fsys = app.newFilesystem();
    const dir = "redraw_" + $security.randomStringWithAlphabet(12, "abcdefghijklmnopqrstuvwxyz0123456789");
    try {
      return files.map((file, i) => {
        const key = `${dir}/${i}`;
        fsys.uploadFile(file, key);
        const head = read(fsys, key, 1 << 20);
        const size = dimensions(head, type(head));
        if (!size || !(size[0] > 0 && size[1] > 0)) throw new BadRequestError(BAD);
        if (size[0] * size[1] > MAX_PIXELS) throw new BadRequestError("A screenshot has too many pixels: 50 million at most.");
        // Its own size first; smaller if it comes out over the limit (a photo sent as WebP can).
        for (let side = Math.max(size[0], size[1]), n = 0; n < 4; side = Math.ceil(Math.min(side, 4096) / (n ? 2 : 1)), n++) {
          try {
            fsys.createThumb(key, `${key}-${n}`, `${side}x${side}f`);
          } catch (_) {
            throw new BadRequestError(BAD);
          }
          const drawn = read(fsys, `${key}-${n}`, MAX_BYTES + 1);
          if (drawn.length > MAX_BYTES) continue;
          return $filesystem.fileFromBytes(drawn, `screenshot-${i + 1}.${EXTENSIONS[type(drawn)] || "png"}`);
        }
        throw new BadRequestError("Each screenshot can be 10 MB at most.");
      });
    } finally {
      fsys.deletePrefix(dir + "/");
      fsys.close();
    }
  });
}

module.exports = { redraw, dimensions };
