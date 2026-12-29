// The comments in a course's Course data (editor/import.js courseData): they're skipped when it's read back. And what a
// course's Edit form gets with its data.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { PLAYER, course, makeSite } from "./harness.mjs";

const I = createRequire(import.meta.url)("../../editor/import.js");
const log = [
  "start 1 (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0", "course 3 A // B /* C */", "author A", "map Rialto", "team 1", "point 0",
  "cp 0 (0.00, 1.00, 2.00) (7.00, 0.00, 1.00) 2.50 2.50 (10.00, 1.00, 2.00) 0 (0.00, 0.00, 0.00)",
  "last (10.00, 1.00, 2.00) 2.50 (0.00, 0.00, 0.00) (7.00, 0.00, 1.00) 0", "end 0",
].map((l) => `[00:01:00] editor export ${l}`).join("\n");
const ex = I.parseExport(I.latestExport(log)), text = I.courseData(ex);

test("course data says what the colors are, and reads back the same", () => {
  assert.match(text, /\/\/ Colors: 0 White, 1 Yellow/);
  assert.ok(I.isCourseData(text));
  const back = I.readCourseData(text);
  assert.equal(back.name, "A // B /* C */");
  assert.equal(I.courseData(back), text);
  assert.deepEqual(I.latestExport(text), I.latestExport(I.withoutNotes(text)));
});

test("a color changed by hand is read, with or without the comments", () => {
  const red = text.replace('"ring": 0, "endRing": 16', '"ring": 11, /* red */ "endRing": 16');
  assert.notEqual(red, text);
  assert.equal(I.readCourseData(red).defaults[3], 11);
  assert.equal(I.readCourseData(I.withoutNotes(red)).defaults[3], 11);
});

test("abilities are grapples and piledriver, and older copies with shield bounces between them still work", () => {
  assert.match(text, /"abilities": \[7, 1\]/);
  const older = text.replace('"abilities": [7, 1]', '"abilities": [7, 0, 1]');
  assert.notEqual(older, text);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
  assert.deepEqual(I.readCourseData(text).cps[0].abilities, [7, 0, 1]);
  assert.throws(() => I.readCourseData(text.replace('"abilities": [7, 1]', '"abilities": [7]')), (e) => /2 numbers, like \[7, 1\]/.test(e.detail));
});

test("the course's number is courseId, and older copies that call it course still work", () => {
  assert.match(text, /"courseId": 3,/);
  const older = text.replace('"courseId": 3', '"course": 3');
  assert.notEqual(older, text);
  assert.equal(I.readCourseData(older).courseId, 3);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
});

test("the format's version is courseDataVersion, and older copies that call it ballkourCourse still work", () => {
  assert.match(text, /^\{\n  "courseDataVersion": 1,\n/);
  const old = (t) => t.replace('"courseDataVersion": 1', '"ballkourCourse": 1');
  const noted = text.replace("{\n", '{ // was "ballkourCourse": 1\n').replace('"team": 1,', '"team": 1, // mine');
  for (const now of [text, noted, text.replace('"author": "A"', '"author": "ballkourCourse"')]) {
    const older = old(now);
    assert.notEqual(older, now);
    assert.ok(I.isCourseData(older));
    assert.deepEqual(I.readCourseData(older), I.readCourseData(now));
    assert.equal(I.layoutKey(older), I.layoutKey(now));
    // It gets the new name when it's loaded or pasted, and the rest stays as it's written
    assert.equal(I.numberCps(older), now);
  }
  const details = `{\n  "ballkourDetails": 1,\n  "courseData": ${old(text).trim()}\n}\n`;
  assert.ok(I.isCourseData(details));
  assert.deepEqual(I.readCourseData(details), I.readCourseData(text));
  for (const wrong of [text.replace('"courseDataVersion": 1', '"courseDataVersion": 2'), old(text).replace('"ballkourCourse": 1', '"ballkourCourse": 2'), text.replace('"courseDataVersion": 1,', "")])
    assert.throws(() => I.readCourseData(wrong), (e) => e.detail === '"courseDataVersion" should be 1');
});

test("the recorded hints are hintEffects, and older copies that call them hints still work", () => {
  const now = text.replace('"hintEffects": []', '"hintEffects": [{ "cp": 0, "points": [[0, 1, 2], [3, 1, 2]], "times": [0, 1] }] // was "hints": []')
    .replace('"author": "A"', '"author": "hints"');
  const older = now.replace('"hintEffects":', '"hints":');
  assert.notEqual(older, now);
  assert.equal(I.readCourseData(older).hints.length, 1);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(now));
  assert.equal(I.layoutKey(older), I.layoutKey(now));
  // They get the new name when it's loaded or pasted, and the rest stays as it's written
  assert.equal(I.numberCps(older), now);
  assert.equal(I.numberCps(now), now);
  const both = now.replace('"checkpoints":', '"hints": [], "checkpoints":');
  assert.throws(() => I.readCourseData(both), (e) => /has "hints", which isn't one of/.test(e.detail));
});

test("a comment keeps every other character where it was, for the errors that say where", () => {
  const plain = I.withoutNotes(text);
  assert.equal(plain.length, text.length);
  assert.equal(plain.indexOf('"checkpoints": ['), text.indexOf('"checkpoints": ['));
});

test("each checkpoint's line says its number, which is only its place in the list", () => {
  assert.match(text, /\n    \{ "cp": 0, "at": \[0, 1, 2\]/);
  assert.match(text, /\n    \{ "cp": 1, "at": \[10, 1, 2\]/);
  const older = text.replace(/\{ "cp": \d+, "at"/g, '{ "at"');
  assert.notEqual(older, text);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
  assert.equal(I.numberCps(older), text);
  assert.equal(I.numberCps(text), text);
});

test("the numbers are put right after a line's added, with the comments and the hints' numbers as they were", () => {
  const more = text.replace('    { "cp": 0,', '    { "cp": 0, "at": [5, 5, 5], "abilities": [7, 1] }, // new { "cp": 9 }\n    { /* old */ "cp": 0,')
    .replace('"hintEffects": []', '"hintEffects": [{ "cp": 0, "points": [[0, 1, 2], [3, 1, 2]], "times": [0, 1] }]');
  const right = I.numberCps(more);
  assert.equal(right, more.replace('{ "cp": 1, "at": [10', '{ "cp": 2, "at": [10').replace('/* old */ "cp": 0', '/* old */ "cp": 1'));
  assert.deepEqual(I.readCourseData(right), I.readCourseData(more));
  assert.equal(I.layoutKey(right), I.layoutKey(more));
  assert.equal(I.numberCps(more.slice(0, -3)), more.slice(0, -3)); // can't be read
});

test("a course form's copied details, with the course data in them, are read as that course data", () => {
  const details = `{\n  "detailsVersion": 1,\n  "name": "B",\n  "courseData": ${text.trim().replace(/\n(?=.)/g, "\n  ")}\n}\n`;
  assert.ok(I.isCourseData(details));
  assert.deepEqual(I.readCourseData(details), I.readCourseData(text));
  // What it was called until 2026-12-26
  const older = details.replace('"detailsVersion"', '"ballkourDetails"');
  assert.notEqual(older, details);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
});

// What a course's last change did to its layout, which its Edit form says (see stepLayouts in cloudflare/worker.js)
const H = { now: "a".repeat(32), was: "b".repeat(32), base: "c".repeat(32) };
const layout = (xs, more = {}) => [
  "start 0 (2.5, 1, 2.5) (0, 16, 13) 0", "course -1 Remake", "author Someone", "map Hanamura", "team 1", "point 0",
  ...xs.slice(0, -1).flatMap((x, i) => [`cp ${i} (${x}, 0, 0) (${(more.grapples || {})[x] ?? 7}, 0, 1) 2.5 2.5 (${xs[i + 1]}, 0, 0) 0 (0, 0, 0)`, ...((more.lines || {})[x] || []).map((l) => l.replace("#", i))]),
  `last (${xs.at(-1)}, 0, 0) 2.5 (0, 0, 0) (7, 0, 1) 0`, "end 0",
].map((l) => `editor export ${l}`).join("\n") + "\n";
const step = (at, was, changed = ["layout"]) => ({ at, changed, was });
const formData = async (more, files = {}) => {
  const site = makeSite({ files: { "courses.json": { lastId: 200, courses: [course(1, "Remake", { export: H.now, ...more })] }, ...Object.fromEntries(Object.entries(files).map(([h, text]) => [`exports/${h}.txt`, text])) } });
  return { site, body: (await site.ask("GET", "/api/courses/data?id=1", { as: PLAYER })).body };
};

test("a course's form gets what its last change did to its layout, and what a redo would", async () => {
  const hint = (x) => ["hint # start 2", `hint # points 0 (0, 0, 0) 1 (${x}, 0, 0)`, "hint # end"];
  const was = layout([0, 100, 200, 300, 400], { lines: { 100: ["object # 12 1 1 (5, 5, 5)", ...hint(1)], 300: hint(2) } });
  const now = layout([0, 50, 100, 203, 300, 400], { grapples: { 50: 17, 200: 7 }, lines: { 100: ["object # 12 1 1 (5, 5, 6)", "object # 12 1 1 (6, 5, 5)", ...hint(1)], 300: hint(3) } });
  const { body } = await formData({ undo: [step("1", {}, ["name"]), step("2", { export: H.was })], redo: [step("3", { export: H.was })] }, { [H.now]: now, [H.was]: was });
  assert.equal(body.log, now);
  assert.deepEqual(body.steps.undo, { at: "2", settings: [], cps: { gone: [], added: ["1"], changed: [[["2"], [["objects", 12, 1, "Added"], ["objects", 12, 1, "Moved", 1]]], [["3"], [["moved", 3]]]] }, hints: { gone: [], added: [], changed: ["4"] } });
  assert.deepEqual([body.steps.redo.at, body.steps.redo.cps.gone, body.steps.redo.cps.added], ["3", ["1"], []]);
});

test("a course's first new layout is compared with the one it was made with, and one that can't be is left out", async () => {
  const first = await formData({ base: H.base, undo: [step("2", {})] }, { [H.now]: layout([0, 100]), [H.base]: layout([0, 100, 200]) });
  assert.deepEqual(first.body.steps.undo.cps, { gone: ["2"], added: [], changed: [] });
  for (const [more, files] of [[{ undo: [step("2", { export: H.was })] }, {}], [{ undo: [step("2", { export: H.was })] }, { [H.was]: "editor export start" }], [{ undo: [step("2", { name: "Old" }, ["name"])] }, {}], [{}, {}]]) {
    const { body } = await formData(more, { [H.now]: layout([0, 100]), ...files });
    assert.deepEqual([body.ok, body.export, body.steps], [true, H.now, {}]);
  }
});

test("a goal orb says whether it moved or was resized, and nothing when only the course's size changed around it", async () => {
  const orbs = (...list) => ({ lines: { 100: list.map(([size, x]) => `object # 12 ${size} ${size} (${x}, 5, 5)`) } });
  const said = async (from, to, size) => (await formData({ undo: [step("2", { export: H.was })] },
    { [H.now]: layout([0, 100, 200], to), [H.was]: layout([0, 100, 200], from).replace("(2.5, 1, 2.5)", `(2.5, ${size}, 2.5)`) })).body.steps.undo;
  assert.deepEqual((await said(orbs([1, 5], [1, 20]), orbs([1.45, 5], [1, 23], [1, 90]), 1)).cps.changed, [[["1"], [["objects", 12, 1, "Added"], ["objects", 12, 1, "Resized", 1, 1.45], ["objects", 12, 1, "Moved", 3]]]]);
  // At 1 m before and after, whatever the course's is
  const same = await said(orbs([1, 5]), orbs([1, 5]), 1.5);
  assert.deepEqual([same.cps.changed, same.settings], [[], [["goalOrbSize", 1.5, 1]]]);
  // And with the course's before and after, its settings say it
  assert.deepEqual((await said(orbs([1.5, 5]), orbs([1, 5]), 1.5)).cps.changed, []);
});

test("the team whose spawn a layout is at is one of its settings", async () => {
  const team2 = (text) => text.replace("export team 1", "export team 2");
  const { body } = await formData({ undo: [step("2", { export: H.was })] }, { [H.now]: layout([0, 100]), [H.was]: team2(layout([0, 100])) });
  assert.deepEqual(body.steps.undo.settings, [["team", 2, 1]]);
});
