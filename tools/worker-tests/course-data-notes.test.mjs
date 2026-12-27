// The comments in a course's Course data (editor/import.js courseData): they're skipped when it's read back
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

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
