// SPDX-License-Identifier: AGPL-3.0-or-later
// The server's build codes against codes the patches made: node --test tests/
// vectors.tsv holds builds written by BuildCode.java, as JSON values, a tab, then the code.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { FIELDS, encode, decode, canonical, find } = require("../pb_hooks/buildcode.js");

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
