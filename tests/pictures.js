// SPDX-License-Identifier: AGPL-3.0-or-later
// Pictures for the tests: real ones, as the server draws each one again before keeping it.
const crypto = require("node:crypto");
const zlib = require("node:zlib");

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG of [width] by [height], in noise (so it stays big) or in one color, with [extra] chunks. */
function png(width, height, { noise = true, extra = [] } = {}) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // 8 bits: RGB for noise, gray for one color.
  head[8] = 8;
  head[9] = noise ? 2 : 0;
  const row = 1 + width * (noise ? 3 : 1);
  const pixels = Buffer.alloc(row * height, 120);
  if (noise) crypto.randomFillSync(pixels);
  for (let y = 0; y < height; y++) pixels[y * row] = 0;
  return Buffer.concat([SIGNATURE, chunk("IHDR", head), ...extra,
    chunk("IDAT", zlib.deflateSync(pixels, { level: noise ? 0 : 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const NOTE = "Taken by Anna at 52.5200,13.4050";

module.exports = {
  png,
  chunk,
  NOTE,
  /** 24 by 16, to be shown turned (16 by 24), with NOTE in its EXIF. */
  jpeg: Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4QBQRXhpZgAATU0AKgAAAAgAAgEOAAIAAAAhAAAAJgESAAMAAAABAAYAAAAAAABUYWtlbiBieSBBbm5hIGF0IDUyLjUyMDAsMTMuNDA1MAAA/9sAQwADAgIDAgIDAwMDBAMDBAUIBQUEBAUKBwcGCAwKDAwLCgsLDQ4SEA0OEQ4LCxAWEBETFBUVFQwPFxgWFBgSFBUU/9sAQwEDBAQFBAUJBQUJFA0LDRQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU/8AAEQgAEAAYAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8A8Ery+iiv6L4H4H/1M+s/7T7X2vJ9jlty8396V783lax9F4g+IP8Ar39V/wBl9j7Hn+3z35+T+5G1uXzvfpYKKKK/Uj8gP//Z", "base64"),
  webp: Buffer.from("UklGRrIAAABXRUJQVlA4WAoAAAAIAAAAFwAADwAAVlA4IEQAAAAQAwCdASoYABAAPjEUiEKiISEYBAAgAwSgB2APwAAQigAA/vqP//Hv8Af/83S///1lf6FD+hQ/+hQ///vqj6fZpOwAAEVYSUZIAAAATU0AKgAAAAgAAgEOAAIAAAAhAAAAJgESAAMAAAABAAYAAAAAAABUYWtlbiBieSBBbm5hIGF0IDUyLjUyMDAsMTMuNDA1MAAA", "base64"),
  losslessWebp: Buffer.from("UklGRiwAAABXRUJQVlA4TB8AAAAvF8ADAA9wBY9r6F/Bd/5DC2LBJH/pvSFE9H8CYvoBAA==", "base64"),
};
