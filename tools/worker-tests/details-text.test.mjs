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
const TAGGED = { id: "123456789012345678", name: "B" };
const details = `{\n  "detailsVersion": 1,\n  "name": "New",\n  "makers": [${JSON.stringify(TAGGED)}, "C", "D"],\n  "map": "hanamura",\n  "description": "Kept",\n  "courseData": ${data},\n  "hintTexts": [{ "cp": 0, "text": "Kept too" }]\n}\n`;
// From before 2026-12-27, with the makers' names in "author" and only the tagged ones in "makers"
const old = `{\n  "detailsVersion": 1,\n  "name": "New",\n  "author": "B",\n  "map": "hanamura",\n  "description": "Kept",\n  "courseData": ${data},\n  "hintTexts": [{ "cp": 0, "text": "Kept too" }]\n}\n`;

test("the details' own name, maker, map, and lobby are the course's", () => {
  const read = (text) => I.readCourseData(I.plainData(text, (key) => (key === "hanamura" ? "Hanamura" : "")));
  const c = read(details);
  assert.deepEqual([c.name, c.author, c.map, c.lobby], ["New", "B, C, & D", "Hanamura", null]);
  assert.equal(read(old).author, "B");
  assert.equal(read(old.replace('"author": "B"', `"author": "B & C", "makers": [${JSON.stringify(TAGGED)}]`)).author, "B & C");
  // Nobody in the list is anonymous, not whoever the course data says; without a list, it's them
  assert.equal(read(details.replace(/"makers": .*,/, '"makers": [],')).author, "");
  assert.equal(read(old.replace('"author": "B"', '"author": ""')).author, "");
  assert.equal(read(details.replace(/"makers": .*,/, "")).author, "A");
  assert.deepEqual(read(I.dataWithLobby(details, { spot: [1, 2, 3], angle: 90, tilt: 0 })).lobby, { spot: [1, 2, 3], angle: 90, tilt: 0 });
  assert.equal(I.plainData(data, () => "Hanamura"), data);
});

test("another maker goes in the details, not their course data too, and the rest stays as it's written", () => {
  const out = I.textWith(old, "author", 'C "x"'), all = JSON.parse(I.withoutNotes(out));
  assert.deepEqual([all.author, all.courseData.author], ['C "x"', undefined]);
  assert.equal(out, old.replace('"author": "B"', '"author": "C \\"x\\""').replace('    "author": "A",\n', ""));
  assert.equal(JSON.parse(I.withoutNotes(I.textWith(data, "author", "C"))).author, "C");
});

test("another maker goes in the list of makers, where the tagged ones stay tagged", () => {
  const out = I.textWith(details, "author", "C, b, & E"), all = JSON.parse(I.withoutNotes(out));
  assert.deepEqual([all.makers, all.courseData.author, all.author], [["C", TAGGED, "E"], undefined, undefined]);
  assert.match(out, /its name in the game/);
  assert.deepEqual(JSON.parse(I.withoutNotes(I.textWith(details, "lobby", null))).makers, [TAGGED, "C", "D"]);
});

test("the checkpoints are numbered inside the details too", () => {
  const out = I.withData(details, I.numberCps);
  assert.deepEqual(JSON.parse(I.withoutNotes(out)).courseData.checkpoints.map((c) => c.cp), [0, 1]);
  assert.match(out, /its name in the game/);
  assert.equal(I.withData("not details", () => "changed"), "not details");
});

test("the course data in the details has no author, and is read with their makers", () => {
  const now = I.tidyText(details), without = JSON.parse(I.withoutNotes(now)).courseData;
  assert.equal(now, I.withData(details, I.numberCps).replace('    "author": "A",\n', ""));
  assert.equal(without.author, undefined);
  assert.equal(I.tidyText(now), now);
  for (const read of [I.readCourseData(now), I.readCourseData(I.plainData(now, () => ""))]) assert.equal(read.author, "B, C, & D");
  assert.ok(I.latestExport(now).some(([kind, rest]) => kind === "author" && rest === "B, C, & D"));
  assert.equal(I.readCourseData(now.replace(/"makers": .*,/, '"makers": [],')).author, "");
  // With nobody else saying it, it stays: course data on its own, and details with no makers
  assert.equal(I.tidyText(data), I.numberCps(data));
  const unsaid = details.replace(/"makers": .*,\n {2}/, "");
  assert.equal(I.tidyText(unsaid), I.withData(unsaid, I.numberCps));
  assert.equal(JSON.parse(I.withoutNotes(I.textWith(unsaid, "author", "C"))).courseData.author, "C");
});

test("the author comes out of course data and goes back in with every comment where it was", () => {
  const out = I.withoutAuthor(data);
  assert.equal(out, data.replace('    "author": "A",\n', ""));
  assert.equal(I.dataWithAuthor(out, "A"), data);
  assert.equal(I.withoutAuthor(out), out);
  assert.equal(I.dataWithAuthor(data, "C"), data.replace('"author": "A"', '"author": "C"'));
  const read = (text) => JSON.parse(I.withoutNotes(text));
  for (const odd of ['{ "courseDataVersion": 1, "name": "X", "author": "A" }', '{ "author": "A", "courseDataVersion": 1, "name": "X" }', '{ "courseDataVersion": 1, "name": "X", "author": "A" /* me, "author": */, "map": "Y" }',
    '{\n  "courseDataVersion": 1,\n  "name": "X", // "author": "Z",\n  "author": "A" // me\n}']) {
    const { author, ...rest } = read(odd), gone = I.withoutAuthor(odd);
    assert.equal(author, "A");
    assert.deepEqual(read(gone), rest);
    assert.equal((gone.match(/me/g) || []).length, (odd.match(/me/g) || []).length);
    assert.deepEqual(read(I.dataWithAuthor(gone, "A & B")), { ...rest, author: "A & B" });
  }
});

test("someone tagged in Make a course is in the details, and the course reads the same", () => {
  // Course data has no room for a tag, so it goes in a form's details, comments and all
  const out = I.textWithMakers(data, [TAGGED, "C"], 16), all = JSON.parse(I.withoutNotes(out));
  assert.deepEqual([all.detailsVersion, all.course, all.makers, all.courseData.author], [1, 16, [TAGGED, "C"], undefined]);
  assert.match(out, /its name in the game/);
  assert.equal(JSON.parse(I.withoutNotes(I.textWithMakers(data, [TAGGED]))).course, null);
  const read = I.readCourseData(I.plainData(out, () => ""));
  assert.deepEqual([read.author, read.name, read.cps], ["B & C", "Old", I.readCourseData(data).cps]);
  assert.deepEqual(I.detailsMakers(out), [TAGGED, "C"]);
  // With nobody tagged, course data stays course data
  const plain = I.textWithMakers(data, ["C", "D"]);
  assert.deepEqual([I.isDetails(plain), I.readCourseData(plain).author, I.detailsMakers(plain)], [false, "C & D", null]);
});

test("the makers in a form's details are replaced, and the rest stays", () => {
  for (const text of [details, old]) {
    const all = JSON.parse(I.withoutNotes(I.textWithMakers(text, ["C", TAGGED])));
    assert.deepEqual([all.makers, all.author, all.courseData.author, all.description, all.hintTexts.length], [["C", TAGGED], undefined, undefined, "Kept", 1]);
  }
  assert.deepEqual(I.detailsMakers(old), []);
  assert.equal(I.detailsMakers("not details"), null);
});

test("the editor's code logs who's tagged, and they're read back from its log", () => {
  const A = { id: `#${"a-_".repeat(9)}`, name: "Jakob (On) Edge" }, B = { id: `#${"B".repeat(27)}`, name: "봄.b" };
  const main = (options) => { const { slug, files } = I.newCourseFiles({ author: "A & B", ...options }); return files[`${slug}.opy`]; };
  const file = main({ makers: [A, B] });
  assert.ok(file.indexOf('rule "Log Makers"') < file.indexOf("ballkour.opy"));
  assert.deepEqual(I.loggedMakers(file), [A, B]);
  // As digits, so Overwatch's word filter has no word to put **** in
  assert.ok(!file.includes(A.id) && /editor maker \d{54} Jakob/.test(file));
  assert.deepEqual(I.loggedMakers(`editor maker ${"99".repeat(27)} C`), []);
  // As the log had them before that, logged twice (Log Course), with Windows' line ends
  const log = [A, B, A].map((m) => `[00:00:02] editor maker ${m.id} ${m.name}`).join("\r\n");
  assert.deepEqual(I.loggedMakers(log), [A, B]);
  assert.equal(I.latestExport(log), null);
  assert.deepEqual(I.loggedMakers("[00:00:02] editor export author A & B"), []);
  // Nobody tagged leaves the file as it was, and so does a real Discord ID or a name that would break out of the text
  for (const makers of [undefined, [], [TAGGED], [{ ...A, name: 'x") \n' }], [null]]) assert.equal(main({ makers }), main({}));
  const course = I.courseFiles(data, { makers: [A] });
  assert.deepEqual(I.loggedMakers(course.files[`${course.slug}.opy`]), [A]);
});
