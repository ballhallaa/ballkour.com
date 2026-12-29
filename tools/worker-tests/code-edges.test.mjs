// The texts of a Workshop code are kept off the edges Overwatch can break them at as it's pasted (offEdges in index.html)
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const page = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const [source] = /^ {2}function offEdges\(code\) \{\n[^]*?^ {2}\}$/m.exec(page);
const offEdges = new Function(`${source}\nreturn offEdges;`)();
const TEXT = /"(?:[^"\\]|\\.)*"/g;
// How many of its texts are across an edge, going by the bytes themselves, with a line's end as one of them or two
const across = (code) => ["\n", "\r\n"].map((end) => {
  const all = code.replace(/\n/g, end);
  return [...all.matchAll(TEXT)].filter((m) => {
    const from = Buffer.byteLength(all.slice(0, m.index));
    return Math.floor(from / 2048) !== Math.floor((from + Buffer.byteLength(m[0]) - 1) / 2048);
  }).length;
});
// Texts of every size and kind, with escaped quotes, other alphabets, and emoji in them
const code = "settings {\n}\nvariables {\n}\n" + Array.from({ length: 900 }, (_, i) => `${i % 6 ? "" : `rule ("Rule ${i}, a name of some length") {\n`}Set Global Variable(A, Custom String("${["{0}fgFFFFFFFF>{1}{0}/fg>", "a \\\" b\\n", "갈고리 발사 중이거나", "Скорость: @0 м/с", "🏁 é"][i % 5].repeat(1 + (i % 7))}", Global.B));`).join("\n");

test("no text is across an edge, and only spaces before texts are added", () => {
  const out = offEdges(code), rest = (t) => t.replace(/ +(?=")|^ +/gm, "");
  assert.ok(across(code).every((n) => n > 10), across(code).join());
  assert.deepEqual(across(out), [0, 0]);
  assert.deepEqual(out.match(TEXT), code.match(TEXT));
  assert.equal(rest(out), rest(code));
  assert.equal(offEdges(out), out);
  // A rule's name stays right after its bracket, where OverPy reads it
  assert.ok(/^ +rule \("/m.test(out));
  assert.doesNotMatch(out, /rule \( /);
});

test("a short code, and a text too long to fit between edges, stay as they are", () => {
  for (const t of ["", 'rule("a")', `x\n"${"y".repeat(5000)}"`, `settings {\n${'"a setting" '.repeat(900)}\n}\nvariables {\n}`]) assert.equal(offEdges(t), t);
});

test("every code that's copied or downloaded goes through it", () => {
  const uses = page.split("\n").filter((l) => /(?:build|builds\[kind\])\.text\b/.test(l) && /copyCode|Blob|downloadText/.test(l));
  assert.equal(uses.length, 4);
  for (const l of uses) assert.match(l, /offEdges\(|copyCode\(/);
  assert.match(page, /function copyCode[^]{0,600}writeText\(offEdges\(text\)\)/);
});
