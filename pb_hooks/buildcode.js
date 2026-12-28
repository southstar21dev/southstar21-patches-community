// SPDX-License-Identifier: AGPL-3.0-or-later
// Build codes, as the patches write them: SS21, the app's letter (none for Instagram), G1, and
// then, in Crockford base32, which settings differ from the stock look, their values and a
// CRC-16. The same formats as BuildCode.java (Instagram), LookCode.java (Reddit, X, YouTube,
// Pinterest) and the YouTube Music garage's codes() in the patches; the fields, their order,
// ranges and base values are fixed for format 1 and must match them exactly. Glass only: the
// Expressive bars' codes aren't taken.
//
// Plain JavaScript with no PocketBase globals, so the tests can run it in Node too.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CUSTOM_TINT = 8;

function field(key, min, max, base) {
  let bits = 0;
  while (Math.pow(2, bits) <= max - min) bits++;
  return { key: key, min: min, max: max, base: base, bits: Math.max(1, bits) };
}

/** Format 1. Never change, reorder or remove these: shared codes depend on them. */
const FIELDS = [
  field("southstar21_style", 0, 1, 0),
  field("blur_radius", 0, 40, 4),
  field("refraction", 0, 100, 60),
  field("opacity", 0, 100, 86),
  field("vibrancy", 50, 200, 125),
  field("edge_clarity", 0, 100, 55),
  field("rim", 0, 200, 100),
  field("glare", 0, 100, 30),
  field("shadow", 0, 100, 50),
  field("tint", 0, 15, 0),
  field("tilt_light", 0, 1, 0),
  field("height", 48, 84, 64),
  field("side_margin", 0, 60, 22),
  field("bottom_gap", 0, 40, 8),
  field("roundness", 10, 100, 100),
  field("tab_inset", 0, 40, 10),
  field("selection_shade", 0, 300, 100),
  field("selection_width", 0, 30, 10),
  field("selection_inset", 0, 14, 4),
  field("glassy_pill", 0, 1, 0),
  field("glass_while_dragging", 0, 1, 0),
  field("edge_colors", 0, 100, 50),
  field("drop_size", 100, 170, 130),
  // The custom tint's color (RGB), only there when the tint is Custom.
  field("tint_custom", 0, 0xffffff, 0x5e5ce6),
];

/**
 * LookCode's later additions: after everything else, only in a code where one of them isn't at
 * its base value, and then marked in the checksum. Instagram's codes don't have them.
 */
const LATER = [
  field("frosted_edges", 0, 1, 1),
  field("glass_look_edge_only", 0, 1, 0),
];
const LATER_MARK = 0xa5a5;

/** YouTube Music's glass has settings of its own. */
const MUSIC = [
  field("southstar21_style", 0, 1, 1),
  field("blur", 0, 40, 4),
  field("refraction", 0, 100, 60),
  field("opacity", 0, 100, 55),
  field("vibrancy", 50, 200, 125),
  field("edge_clarity", 0, 100, 55),
  field("edge_colors", 0, 100, 50),
  field("shadow", 0, 100, 50),
  field("height", 56, 80, 64),
  field("side_margin", 0, 24, 8),
  field("bottom_gap", 4, 24, 8),
  field("roundness", 10, 100, 100),
  field("tab_inset", 9, 24, 9),
  field("selection_shade", 0, 300, 100),
  field("selection_width", 0, 18, 10),
  field("selection_inset", 0, 10, 4),
  field("drop_size", 100, 150, 130),
  field("song_opacity", 0, 100, 55),
  field("song_height", 48, 64, 48),
  field("ring", 0, 7, 0),
];

/** Each app's codes: the letter after SS21, and what they hold. */
const FORMATS = {
  instagram: { letter: "", fields: FIELDS, later: [] },
  youtubemusic: { letter: "M", fields: MUSIC, later: [] },
  reddit: { letter: "R", fields: FIELDS, later: LATER },
  x: { letter: "X", fields: FIELDS, later: LATER },
  youtube: { letter: "Y", fields: FIELDS, later: LATER },
  pinterest: { letter: "P", fields: FIELDS, later: LATER },
};

const NOT_A_CODE = "That isn't a build code. They start with SS21-G1.";
const NEWER = "This build is from a newer version of the patches. Update to load it.";
const TYPO = "This code has a typo in it: check it against the original.";
const SHORT = "This code is cut short: copy the whole of it.";

/** Why a code didn't read, worded for the person who sent it. */
class BadCode extends Error {}

class Bits {
  constructor() {
    this.data = [];
    this.cursor = 0;
  }

  add(value, count) {
    for (let i = count - 1; i >= 0; i--) this.data.push(Math.floor(value / Math.pow(2, i)) % 2);
  }

  read(count) {
    let v = 0;
    for (let i = 0; i < count; i++) {
      if (this.cursor >= this.data.length) throw new BadCode(SHORT);
      v = v * 2 + this.data[this.cursor++];
    }
    return v;
  }

  /** CRC-16 (CCITT, polynomial 0x1021, starting at 0xFFFF) over the first `count` bits, a bit at a time. */
  crc16(count) {
    let crc = 0xffff;
    for (let i = 0; i < count; i++) {
      const top = ((crc >> 15) & 1) ^ this.data[i];
      crc = (crc << 1) & 0xffff;
      if (top) crc ^= 0x1021;
    }
    return crc;
  }

  toBase32() {
    let s = "";
    for (let i = 0; i < this.data.length; i += 5) {
      let v = 0;
      for (let k = 0; k < 5; k++) v = (v << 1) | (i + k < this.data.length ? this.data[i + k] : 0);
      s += ALPHABET.charAt(v);
    }
    return s;
  }

  static fromBase32(s) {
    const b = new Bits();
    for (let i = 0; i < s.length; i++) {
      let c = s.charAt(i);
      // Crockford's look-alikes.
      if (c === "O") c = "0";
      else if (c === "I" || c === "L") c = "1";
      const v = ALPHABET.indexOf(c);
      if (v < 0) return null;
      b.add(v, 5);
    }
    return b;
  }
}

/** Which of `fields` differ from their base values, and then what those are. */
function write(bits, fields, values, custom) {
  const present = [];
  const value = [];
  fields.forEach((f, i) => {
    let v = values[f.key];
    if (typeof v !== "number" || !isFinite(v)) return;
    if (f.key === "tint_custom" && !custom) return;
    v = Math.max(f.min, Math.min(f.max, Math.round(v)));
    if (v === f.base) return;
    present[i] = true;
    value[i] = v;
  });
  fields.forEach((f, i) => bits.add(present[i] ? 1 : 0, 1));
  fields.forEach((f, i) => {
    if (present[i]) bits.add(value[i] - f.min, f.bits);
  });
}

/** `values` by field key, in `app`'s format; missing ones are taken as their base value. */
function encode(values, app) {
  const format = FORMATS[app || "instagram"];
  const custom = values.tint === CUSTOM_TINT;
  const bits = new Bits();
  write(bits, format.fields, values, custom);
  let mark = 0;
  if (format.later.some((f) => typeof values[f.key] === "number" && values[f.key] !== f.base)) {
    write(bits, format.later, values, custom);
    mark = LATER_MARK;
  }
  bits.add(bits.crc16(bits.data.length) ^ mark, 16);
  const body = bits.toBase32();
  let out = `SS21-${format.letter}G1-`;
  for (let i = 0; i < body.length; i++) {
    if (i > 0 && i % 4 === 0) out += "-";
    out += body.charAt(i);
  }
  return out;
}

/** The values of `fields` next in `bits`, into `values`. */
function take(bits, fields, values) {
  const present = fields.map(() => bits.read(1) === 1);
  fields.forEach((f, i) => {
    if (present[i]) {
      const v = bits.read(f.bits) + f.min;
      if (v > f.max) throw new BadCode(TYPO);
      values[f.key] = v;
    } else if (f.key !== "tint_custom") {
      values[f.key] = f.base;
    }
  });
}

/** Whether the checksum of the first `payload` bits is next, and nothing after it. */
function endsAt(bits, payload, mark) {
  const crc = bits.read(16);
  const rest = bits.data.slice(bits.cursor);
  return crc === (bits.crc16(payload) ^ mark) && rest.length < 5 && rest.indexOf(1) < 0;
}

/**
 * The build in `text`, a code alone or in a message: whose it is, and every field's value (its
 * base value where the code leaves it out), tint_custom only when the code has one. Throws a
 * BadCode.
 */
function parse(text) {
  const found = find(text);
  if (found === null) throw new BadCode(NOT_A_CODE);
  const clean = found.toUpperCase().replace(/[\s-]/g, "");
  if (!/^SS21[RXYPM]?G/.test(clean)) throw new BadCode(NOT_A_CODE);
  const letter = clean.charAt(4) === "G" ? "" : clean.charAt(4);
  const app = Object.keys(FORMATS).find((a) => FORMATS[a].letter === letter);
  const format = FORMATS[app];
  const at = 5 + letter.length;
  let version = clean.length > at ? clean.charAt(at) : " ";
  if (version === "I" || version === "L") version = "1";
  if (version !== "1") throw new BadCode(ALPHABET.indexOf(version) > 1 ? NEWER : NOT_A_CODE);
  const bits = Bits.fromBase32(clean.substring(at + 1));
  if (bits === null) throw new BadCode(TYPO);
  const values = {};
  take(bits, format.fields, values);
  const end = bits.cursor;
  let whole = endsAt(bits, end, 0);
  for (const f of format.later) values[f.key] = f.base;
  if (!whole && format.later.length) {
    bits.cursor = end;
    try {
      take(bits, format.later, values);
      whole = endsAt(bits, bits.cursor, LATER_MARK);
    } catch (_) {
      // It doesn't have those, then: the checksum is wrong.
    }
  }
  if (!whole) throw new BadCode(TYPO);
  return { app: app, values: values };
}

/** Only the build's values. */
function decode(text) {
  return parse(text).values;
}

/** The first thing in `text` that looks like a code (SS21, then G and the format), or null. */
function find(text) {
  if (typeof text !== "string") return null;
  const upper = text.toUpperCase();
  const word = /[A-Z0-9]/;
  for (let start = upper.indexOf("SS21"); start >= 0; start = upper.indexOf("SS21", start + 1)) {
    let at = start + 4;
    while (at < upper.length && (upper.charAt(at) === "-" || upper.charAt(at) === " ")) at++;
    // The app's letter, when the code has one, then G and the format.
    const g = "RXYPM".indexOf(upper.charAt(at)) >= 0 && upper.charAt(at + 1) === "G" ? at + 1 : at;
    if (g + 1 >= upper.length || upper.charAt(g) !== "G") continue;
    if (!/[0-9IL]/.test(upper.charAt(g + 1))) continue;
    if (start > 0 && word.test(upper.charAt(start - 1))) continue;
    let end = at;
    while (end < upper.length && (word.test(upper.charAt(end)) || upper.charAt(end) === "-")) end++;
    return text.substring(start, end);
  }
  return null;
}

/** The one way a build is written, so the same build always has the same code. */
function canonical(text) {
  const build = parse(text);
  return encode(build.values, build.app);
}

/**
 * What a build looks like, to tell copies apart: the same glass shared from two apps is the same
 * theme. Instagram, Reddit, X, YouTube and Pinterest have the same settings (what Instagram's
 * codes lack counts as its base); YouTube Music has its own.
 */
function look(build) {
  return encode(build.values, build.app === "youtubemusic" ? "youtubemusic" : "reddit");
}

module.exports = { FIELDS, LATER, MUSIC, FORMATS, BadCode, encode, decode, parse, find, canonical, look };
