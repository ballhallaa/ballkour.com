// A new course's text hints: in its details from the start (course-maker/import.js), in its code, and saved as it's submitted
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { COURSES, OTHER, makeSite } from "./harness.mjs";
import { textChanges } from "../../course-maker/course-log.js";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const text = I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 2, name: "Fresh", author: "Someone", map: "Hanamura", mode: "Skirmish",
  checkpoints: [{ at: [0, 1, 2], grapples: 1, piledriver: true }, { at: [10, 1, 2], grapples: 0, piledriver: true }, { at: [20, 1, 2] }] })));
const log = I.latestExport(text).map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const submit = (site, more) => site.post("/api/courses/submit", OTHER, { log, name: "Fresh", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", ...more });
const saved = (site) => site.read(COURSES).courses.at(-1);
const read = (t) => JSON.parse(I.withoutNotes(t));

test("a new course is published with its text hints, by checkpoint and tidied", async () => {
  const site = makeSite(), { status, body } = await submit(site, { hintTexts: [{ cp: 1, text: "  Then   jump\n\n now" }, { cp: 0, text: "Swing" }] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(saved(site).hintTexts, [{ cp: 0, text: "Swing" }, { cp: 1, text: "Then jump\nnow" }]);
  assert.deepEqual(body.course.hintTexts, saved(site).hintTexts);
});

test("without any, or from a page from before it had them, its line has none", async () => {
  for (const more of [{}, { hintTexts: [] }]) {
    const site = makeSite();
    assert.equal((await submit(site, more)).status, 200);
    assert.equal("hintTexts" in saved(site), false);
  }
});

test("one it can't have stops it, and nothing is saved", async () => {
  for (const hintTexts of ["no", [{ cp: 2, text: "On the finish" }], [{ cp: null, text: "Nowhere" }], [{ cp: 0, text: "" }], [{ cp: 0, text: "{0}" }], [{ cp: 0, text: "a" }, { cp: 0, text: "b" }]]) {
    const site = makeSite(), before = JSON.stringify(site.read(COURSES)), { status, body } = await submit(site, { hintTexts });
    assert.deepEqual([status, body.error, JSON.stringify(site.read(COURSES))], [400, "hintTexts", before]);
  }
});

test("a course that's only been started has them before its hintEffects, even when there are none", () => {
  const none = I.blankDetails({ name: "X", map: "Rialto", team: 1, point: 0, makers: ["A"] }), hintTexts = [{ cp: 0, text: 'Say "go"' }, { cp: null, text: "" }];
  assert.deepEqual([Object.keys(read(none).courseData).at(-2), read(none).courseData.hintTexts, I.blankCourse(none).hintTexts], ["hintTexts", [], []]);
  const some = I.blankDetails({ name: "X", map: "Rialto", team: 1, point: 0, makers: ["A"], hintTexts });
  assert.deepEqual([read(some).courseData.hintTexts, I.blankCourse(some).hintTexts, I.detailsHints(some)], [hintTexts, hintTexts, hintTexts]);
  assert.match(some, /\n {6}\{ "cp": 0, "text": "Say \\"go\\"" \},\n/);
});

const inForm = (data) => I.inDetails(data, ["Someone"], -1);
test("each is in its checkpoint, as its last line, and out again leaves the text as it was", () => {
  const hints = [{ cp: 0, text: 'Say "go"' }, { cp: 1, text: "Jump\nnow" }], noted = text.replace('"team": 1,', '"team": 1, // mine').replace(/"grapples": 1,\n +"piledriver": true/, "$& // the start").replace('"hintEffects"', "// recorded\n  $&");
  const oneRow = text.replace(/\{\n\s+"cp": 1, (.*)\n\s+(.*)\n\s+(.*)\n\s+\}/, '{ "cp": 1, $1 $2 $3 }'), bare = text.replace(/("at": \[10, 1, 2\]),\n.*\n.*\n/, "$1\n");
  for (const data of [text, noted, oneRow, bare]) for (const t of [data, inForm(data), data.replace(/\n/g, "\r\n")]) {
    const some = I.putHints(t, hints), rows = (I.isDetails(some) ? read(some).courseData : read(some)).checkpoints;
    assert.deepEqual([rows.map((r) => r.hintText), I.detailsHints(some)], [['Say "go"', "Jump\nnow", undefined], hints]);
    assert.deepEqual([I.takeHints(some), I.takeHints(I.putHints(t, [], true)), I.takeHints(t)], [t, t, t]);
    assert.equal(I.isOldFormat(some), I.isOldFormat(t));
  }
  assert.match(I.putHints(inForm(text), hints), /\n {8}"cp": 0, "at": \[0, 1, 2\],\n {8}"grapples": 1,\n {8}"piledriver": true,\n {8}"hintText": "Say \\"go\\""\n {6}\}/);
  // They're no part of the layout, and the log has none
  const some = I.putHints(text, hints);
  assert.deepEqual([I.layoutKey(some), I.latestExport(some), I.readCourseData(some)], [I.layoutKey(text), I.latestExport(text), I.readCourseData(text)]);
  assert.equal(I.plainData(I.putHints(inForm(text), hints), () => "").includes("Jump"), false);
});

test("one with no checkpoint to be in is in the course data's list, and goes in its checkpoint once it can", () => {
  const left = [{ cp: 0, text: "Second" }, { cp: 2, text: "Finish" }, { cp: 9, text: "Far" }, { cp: null, text: "None" }], hints = [{ cp: 0, text: "First" }, ...left];
  for (const t of [text, inForm(text)]) {
    const some = I.putHints(t, hints), data = I.isDetails(some) ? read(some).courseData : read(some);
    assert.deepEqual([data.checkpoints[0].hintText, data.hintTexts, Object.keys(data).slice(-3)], ["First", left, ["checkpoints", "hintTexts", "hintEffects"]]);
    assert.deepEqual([I.detailsHints(some), I.tidyText(some), I.isOldFormat(some)], [hints, some, false]);
    // Typed in the list, it's not an older format, and its number says which it goes in
    const typed = I.putHints(t, [{ cp: 9, text: "Jump" }]).replace('"cp": 9', '"cp": 1');
    assert.equal(I.isOldFormat(typed), false);
    assert.equal(I.tidyText(typed), I.putHints(t, [{ cp: 1, text: "Jump" }]));
  }
});

test("details from when they were in a list of their own are an older format, and read the same", () => {
  const list = (hints) => inForm(text).replace(/\n\}\n$/, `,\n  "hintTexts": ${JSON.stringify(hints)}\n}\n`), hints = [{ cp: 1, text: "Jump" }];
  assert.deepEqual([I.detailsHints(list(hints)), I.isOldFormat(list(hints)), I.tidyText(list(hints))], [hints, true, I.putHints(inForm(text), hints)]);
  assert.equal(I.tidyText(list([])), I.putHints(inForm(text), [], true));
  // With no course data to put them in, or in quotes, they stay there
  for (const t of ['{\n  "detailsVersion": 1,\n  "name": "X"\n}\n', '{\n  "detailsVersion": 1,\n  "courseData": "typed wrong"\n}\n']) {
    const some = I.putHints(t, hints, true);
    assert.deepEqual([read(some).hintTexts, I.detailsHints(some), I.tidyText(some), I.isOldFormat(some)], [hints, hints, some, false]);
  }
  // Text from before the comment about them gets it, and isn't an older format for that alone
  const before = text.replace(/ *\/\/ hintText: .*\n/, "");
  assert.notEqual(before, text);
  assert.deepEqual([I.tidyText(before), I.isOldFormat(before), I.isOldFormat(text)], [text, false, false]);
});

test("a WIP course's log says what changed in them, wherever they were written", () => {
  const list = inForm(text).replace(/\n\}\n$/, ',\n  "hintTexts": [{ "cp": 1, "text": "Jump" }]\n}\n'), some = I.tidyText(list);
  const none = textChanges(list, some);
  assert.deepEqual([none.hintTexts, none.notes, none.cps.changed], [null, null, []]);
  assert.deepEqual(textChanges(some, some.replace('"Jump"', '"Swing"')).hintTexts, [[{ cp: 1, text: "Jump" }], [{ cp: 1, text: "Swing" }]]);
});

test("they go in a course's details and come out again, with the rest as it's written", () => {
  const hintTexts = [{ cp: 1, text: "Jump" }], noted = text.replace('"team": 1,', '"team": 1, // mine');
  assert.equal(I.textWithSet(noted, { hintTexts: [] }, ["A"]), noted);
  const some = I.textWithSet(noted, { hintTexts, description: "Dry" }, ["A"]);
  assert.deepEqual([I.detailsHints(some), I.isOldFormat(some), I.tidyText(some)], [hintTexts, false, some]);
  assert.match(some, /\/\/ mine/);
  assert.deepEqual(read(I.textWithSet(some, { hintTexts: [] })).courseData.hintTexts, []);
  assert.deepEqual(I.detailsHints(I.textWithSet(some, { description: "Wet" })), hintTexts);
  // Course data on its own has room for them
  assert.equal(I.textWithSet(noted, { hintTexts }, ["A"]), I.putHints(noted, hintTexts));
  assert.equal(I.detailsHints(text), null);
  assert.equal(I.detailsHints(log), null);
});

test("what's wrong with one is said", () => {
  const said = (go) => { try { go(); } catch (e) { return e.detail; } return ""; };
  const wrong = (list) => said(() => I.detailsHints(`{ "detailsVersion": 1, "hintTexts": ${JSON.stringify(list)} }`));
  for (const list of ["x", {}, [1], [{ cp: "0", text: "a" }], [{ cp: 0 }]]) assert.match(wrong(list), /should be a list, like/);
  assert.match(wrong(Array(101).fill({ cp: 0, text: "a" })), /up to 100/);
  assert.match(wrong([{ cp: 0, text: "a" }, { cp: 1, text: "a".repeat(201) }]), /Text hint 1's "text"/);
  const typed = (cp, v) => text.replace(new RegExp(`("cp": ${cp}, "at": [^\\]]*\\])`), `$1, "hintText": ${JSON.stringify(v)}`);
  for (const [cp, v, what] of [[1, 5, /Checkpoint 1's "hintText" should be text in quotes/], [0, "a".repeat(201), /Checkpoint 0's "hintText" should be up to 200/], [2, "Done", /Checkpoint 2 is the finish/]])
    for (const go of [I.detailsHints, I.readCourseData]) assert.match(said(() => go(typed(cp, v))), what);
  // And the text stays as it's written until it's put right
  assert.equal(I.tidyText(typed(1, 5)).includes('"hintText": 5'), true);
});

test("its files have them, included right after its recorded hints, and only when there are any", () => {
  const files = (more) => { const c = I.courseFiles(log, more); return [c.files[`${c.slug}.opy`], c.files["hint-texts.opy"]]; };
  const [main, file] = files({ hintTexts: [{ cp: 1, text: "Jump" }, { cp: 0, text: `${"word ".repeat(20).trim()}\nEnd` }] });
  assert.match(main, /#!include "hints\.opy"\n#!include "hint-texts\.opy"\n/);
  assert.match(file, /hintTexts\[0\] = \[0, 1\]/);
  assert.match(file, /word\\nword|word\\nEnd/);
  for (const more of [{}, { hintTexts: [] }]) assert.deepEqual([files(more)[0].includes("hint-texts"), files(more)[1]], [false, undefined]);
});

/* A code to play, as OverPy decompiles it, with only what parseCode reads: 4 checkpoints 10 m apart, and these rules with
   its text hints */
function codeWith(...hintRules) {
  const chars = [[0x2190, 0x21ff], [0x2200, 0x22ff], [0x2500, 0x257f]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCharCode(a + i))), base = chars.length;
  const num = (n) => { const v = Math.round((n + Math.floor((base * base) / 200)) * 100); return chars[v % base] + chars[Math.floor(v / base)]; };
  const pack = (list) => JSON.stringify(list.map((v) => v.map(num).join("")).join("0"));
  const cps = [0, 1, 2, 3].flatMap((i) => (i < 3 ? [[i * 10, 1, 2], [1, 0, 1], [0, 0, 0]] : [[30, 1, 2]]));
  const settings = { main: { description: "Course [WIP] ● Fresh \nBy Someone \n\nv2026.12.29" }, lobby: { team1Slots: 1 }, gamemodes: { skirmish: { enabledMaps: ["hanamura"] } } };
  return `settings ${JSON.stringify(settings, null, 4)}\n
rule "Course: Checkpoints":
    D = []
    D[0] = 2.5
    F = ${pack(cps)}
${hintRules.map((lines, i) => `\nrule "Course: Hint Texts (CPs ${i})":\n${lines.map((l) => `    ${l}\n`).join("")}`).join("")}
rule "Checkpoint: Expand Data":
${["A", "B", "C", "F"].map((x) => `    S = ${x}\n    unpack()\n`).join("")}`;
}

test("a code to play gives its text hints back, with only the lines that were typed", () => {
  const long = `${"word ".repeat(30).trim()}\nEnd, "quoted", [1]`, broken = I.hintLines(long).join("\n");
  assert.equal(broken.split("\n").length, 4);
  // One over 128 characters is split, as the Workshop's strings are
  const split = `${JSON.stringify(broken.slice(0, 100)).slice(0, -1)}{0}".format(${JSON.stringify(broken.slice(100))})`;
  const first = ["BZ[false] = [null, 1]", `BZ[true] = ["Swing", ${split}]`];
  const ex = I.parseCode(codeWith(first, ["BZ[false].append([2])", 'BZ[true].append(["A\\nB"])']));
  assert.deepEqual([ex.cps.length, ex.name, ex.hintTexts], [4, "Fresh", [{ cp: 0, text: "Swing" }, { cp: 1, text: long }, { cp: 2, text: "A\nB" }]]);
  // Without any, or with ones that were changed by hand, the course is still read
  for (const code of [codeWith(), codeWith(["BZ[false] = [0, 1]", 'BZ[true] = ["Swing"]']), codeWith(["BZ[false] = x"])]) {
    const none = I.parseCode(code);
    assert.deepEqual([none.cps.length, "hintTexts" in none], [4, false]);
  }
});
