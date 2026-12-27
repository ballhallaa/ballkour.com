// A course form's whole details as Make a course reads and changes them (editor/import.js isDetails, withData,
// textWith, plainData)
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const I = createRequire(import.meta.url)("../../editor/import.js");
const data = `{
    "courseDataVersion": 1,
    "name": "Old", // its name in the game
    "author": "A",
    "map": "Rialto",
    "checkpoints": [
      { "at": [0, 1, 2], "abilities": [7, 1] },
      { "at": [10, 1, 2] }
    ]
  }`;
const details = `{\n  "detailsVersion": 1,\n  "name": "New",\n  "author": "B",\n  "map": "hanamura",\n  "description": "Kept",\n  "courseData": ${data},\n  "hintTexts": [{ "cp": 0, "text": "Kept too" }]\n}\n`;

test("the details' own name, maker, map, and lobby are the course's", () => {
  const read = (text) => I.readCourseData(I.plainData(text, (key) => (key === "hanamura" ? "Hanamura" : "")));
  const c = read(details);
  assert.deepEqual([c.name, c.author, c.map, c.lobby], ["New", "B", "Hanamura", null]);
  assert.deepEqual(read(I.dataWithLobby(details, { spot: [1, 2, 3], angle: 90, tilt: 0 })).lobby, { spot: [1, 2, 3], angle: 90, tilt: 0 });
  assert.equal(I.plainData(data, () => "Hanamura"), data);
});

test("another maker goes in both places, and the rest stays as it's written", () => {
  const out = I.textWith(details, "author", 'C "x"'), all = JSON.parse(I.withoutNotes(out));
  assert.deepEqual([all.author, all.courseData.author], ['C "x"', 'C "x"']);
  assert.equal(out.replaceAll('"C \\"x\\""', "?"), details.replace('"author": "B"', '"author": ?').replace('"author": "A"', '"author": ?'));
  assert.equal(JSON.parse(I.withoutNotes(I.textWith(data, "author", "C"))).author, "C");
});

test("the checkpoints are numbered inside the details too", () => {
  const out = I.withData(details, I.numberCps);
  assert.deepEqual(JSON.parse(I.withoutNotes(out)).courseData.checkpoints.map((c) => c.cp), [0, 1]);
  assert.match(out, /its name in the game/);
  assert.equal(I.withData("not details", () => "changed"), "not details");
});
