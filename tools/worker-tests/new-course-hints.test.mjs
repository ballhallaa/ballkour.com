// A new course's text hints: in its details from the start (editor/import.js), in its code, and saved as it's submitted
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { COURSES, OTHER, makeSite } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../editor/import.js");

const text = I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 1, name: "Fresh", author: "Someone", map: "Hanamura", mode: "Skirmish",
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

test("a course that's only been started has them in its details, last, even when there are none", () => {
  const none = I.blankDetails({ name: "X", map: "Rialto", team: 1, point: 0, makers: ["A"] }), hintTexts = [{ cp: 0, text: 'Say "go"' }, { cp: null, text: "" }];
  assert.deepEqual([Object.keys(read(none)).at(-1), read(none).hintTexts, I.blankCourse(none).hintTexts], ["hintTexts", [], []]);
  const some = I.blankDetails({ name: "X", map: "Rialto", team: 1, point: 0, makers: ["A"], hintTexts });
  assert.deepEqual([read(some).hintTexts, I.blankCourse(some).hintTexts, I.detailsHints(some)], [hintTexts, hintTexts, hintTexts]);
  assert.match(some, /\n {4}\{ "cp": 0, "text": "Say \\"go\\"" \},\n/);
});

test("they go in a course's details and come out again, with the rest as it's written", () => {
  const hintTexts = [{ cp: 1, text: "Jump" }], noted = text.replace('"team": 1,', '"team": 1, // mine');
  assert.equal(I.textWithSet(noted, { hintTexts: [] }, ["A"]), noted);
  const some = I.textWithSet(noted, { hintTexts }, ["A"]);
  assert.deepEqual([I.detailsHints(some), I.isOldFormat(some), I.tidyText(some)], [hintTexts, false, some]);
  assert.match(some, /\/\/ mine/);
  assert.deepEqual(read(I.textWithSet(some, { hintTexts: [] })).hintTexts, []);
  assert.deepEqual(I.detailsHints(I.textWithSet(some, { description: "Wet" })), hintTexts);
  assert.equal(I.detailsHints(text), null);
  const wrong = (list) => { try { I.detailsHints(`{ "detailsVersion": 1, "hintTexts": ${JSON.stringify(list)} }`); } catch (e) { return e.detail; } return ""; };
  for (const list of ["x", {}, [1], [{ cp: "0", text: "a" }], [{ cp: 0 }]]) assert.match(wrong(list), /should be a list, like/);
  assert.match(wrong(Array(101).fill({ cp: 0, text: "a" })), /up to 100/);
  assert.match(wrong([{ cp: 0, text: "a" }, { cp: 1, text: "a".repeat(201) }]), /Text hint 1's "text"/);
});

test("its files have them, included right after its recorded hints, and only when there are any", () => {
  const files = (more) => { const c = I.courseFiles(log, more); return [c.files[`${c.slug}.opy`], c.files["hint-texts.opy"]]; };
  const [main, file] = files({ hintTexts: [{ cp: 1, text: "Jump" }, { cp: 0, text: `${"word ".repeat(20).trim()}\nEnd` }] });
  assert.match(main, /#!include "hints\.opy"\n#!include "hint-texts\.opy"\n/);
  assert.match(file, /hintTexts\[0\] = \[0, 1\]/);
  assert.match(file, /word\\nword|word\\nEnd/);
  for (const more of [{}, { hintTexts: [] }]) assert.deepEqual([files(more)[0].includes("hint-texts"), files(more)[1]], [false, undefined]);
});
