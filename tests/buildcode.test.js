// SPDX-License-Identifier: AGPL-3.0-or-later
// The server's build codes against codes the patches made: node --test tests/
// vectors.tsv holds builds written by BuildCode.java, as JSON values, a tab, then the code.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { FIELDS, encode, decode, parse, canonical, find, look } = require("../pb_hooks/buildcode.js");

const file = process.env.VECTORS || path.join(__dirname, "vectors.tsv");
const vectors = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => {
  const [json, code] = line.split("\t");
  return { values: JSON.parse(json), code };
});

/** What a code keeps of a build: the custom color only with the Custom tint. */
function kept(values) {
  const out = Object.assign({}, values);
  if (out.tint !== 8) delete out.tint_custom;
  else if (out.tint_custom === FIELDS[FIELDS.length - 1].base) delete out.tint_custom;
  return out;
}

test("writes the same codes as the patches", () => {
  for (const v of vectors) assert.strictEqual(encode(v.values), v.code);
});

test("reads the patches' codes back to the same build", () => {
  for (const v of vectors) assert.deepStrictEqual(decode(v.code), kept(v.values));
});

test("reads codes typed loosely", () => {
  for (const v of vectors.slice(0, 50)) {
    const body = v.code.slice(8).toLowerCase().replace(/-/g, "").replace(/0/g, "o").replace(/1/g, "l");
    const loose = "ss21-g1-" + body;
    assert.strictEqual(canonical(loose), v.code);
    assert.strictEqual(canonical("My glass bar build “X”: " + v.code + "\nTo try it"), v.code);
  }
});

test("catches every single-letter typo", () => {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const v of vectors.slice(0, 40)) {
    for (let i = 8; i < v.code.length; i++) {
      if (v.code[i] === "-") continue;
      for (const c of alphabet) {
        if (c === v.code[i]) continue;
        const typo = v.code.slice(0, i) + c + v.code.slice(i + 1);
        assert.throws(() => decode(typo), /typo|cut short/, typo);
      }
    }
  }
});

test("says why a code doesn't read", () => {
  const code = vectors[0].code;
  assert.throws(() => decode("hello"), /isn't a build code/);
  assert.throws(() => decode("SS21 Gold"), /isn't a build code/);
  assert.throws(() => decode("SS21-G2-ABCD"), /newer version/);
  assert.throws(() => decode(code.slice(0, 14)), /cut short|typo/);
  assert.strictEqual(find("xSS21-G1-AAAA"), null);
});

test("the stock look is the shortest code", () => {
  assert.strictEqual(encode({}), "SS21-G1-0000-1K4W");
  assert.strictEqual(canonical("SS21-G1-0000-1K4W"), "SS21-G1-0000-1K4W");
});

// look-codes.tsv: codes written by every app's own Java (BuildCode.java for Instagram,
// LookCode.java with each app's letter, and LookCode with the YouTube Music garage's fields), as
// app, code and the values the Java side reads back.
const rows = fs.readFileSync(path.join(__dirname, "look-codes.tsv"), "utf8").trim().split("\n").map((line) => {
  const [app, code, json] = line.split("\t");
  return { app, code, values: JSON.parse(json) };
});
const glass = rows.filter((r) => r.app !== "expressive");

/** As this server names them: Instagram's without its settings' common start. */
const keys = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k.replace(/^liquid_glass_/, ""), v]));

test("reads and writes every app's codes as the patches do", () => {
  assert.deepStrictEqual([...new Set(glass.map((r) => r.app))].sort(),
    ["instagram", "pinterest", "reddit", "x", "youtube", "youtubemusic"]);
  for (const r of glass) {
    const build = parse(r.code);
    assert.strictEqual(build.app, r.app, r.code);
    assert.deepStrictEqual(build.values, keys(r.values), r.code);
    assert.strictEqual(encode(build.values, build.app), r.code);
    assert.strictEqual(canonical(r.code.toLowerCase().replace(/-/g, "")), r.code);
    assert.strictEqual(canonical("My build “X”: " + r.code + "\nTo try it"), r.code);
  }
  // Some of them carry what came later.
  assert.ok(glass.some((r) => r.values.glass_look_edge_only === 1));
  assert.ok(glass.some((r) => r.values.liquid_glass_frosted_edges === 0));
});

test("catches a typo in every app's codes", () => {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const app of ["reddit", "youtubemusic"]) {
    for (const r of glass.filter((g) => g.app === app).slice(1, 9)) {
      // The last letters: past the presence bits, where a typo can't move the fields.
      for (let i = r.code.length - 14; i < r.code.length; i++) {
        if (r.code[i] === "-") continue;
        for (const c of alphabet) {
          if (c === r.code[i]) continue;
          assert.throws(() => decode(r.code.slice(0, i) + c + r.code.slice(i + 1)), /typo|cut short/);
        }
      }
    }
  }
});

test("Expressive codes are refused", () => {
  const refused = rows.filter((r) => r.app === "expressive");
  assert.strictEqual(refused.length, 5);
  for (const r of refused) assert.throws(() => decode(r.code), /isn't a build code/, r.code);
});

test("the same glass from two apps looks the same", () => {
  for (const r of glass.filter((g) => g.app === "instagram")) {
    const build = parse(r.code);
    for (const app of ["reddit", "x", "youtube", "pinterest"]) {
      assert.strictEqual(look(parse(encode(build.values, app))), look(build));
    }
  }
  // What Instagram's codes don't hold counts as its base.
  const later = parse(encode({ frosted_edges: 0 }, "reddit"));
  assert.notStrictEqual(look(later), look(parse(encode({}, "instagram"))));
  assert.notStrictEqual(look(parse(encode({}, "youtubemusic"))), look(parse(encode({}, "instagram"))));
});
