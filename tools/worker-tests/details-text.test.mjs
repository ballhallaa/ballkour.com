// A course form's whole details as Make a course reads and changes them (course-maker/import.js isDetails, withData,
// textWith, plainData)
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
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

test("a lobby taken out of the course data comes back as Default, and that doesn't make the text an older one", () => {
  const now = I.courseData(I.readCourseData(data)), spot = '"lobby": { "at": [1, 2, 3], "angle": 90, "tilt": 0 }';
  assert.match(now, /\n {2}"team": 1,\n {2}"lobby": "Default",\n {2}"defaultSizes"/);
  const inForm = I.textWithMakers(now, [TAGGED]);
  for (const text of [now, inForm, now.replace(/\n/g, "\r\n")]) {
    const gone = text.replace(/ *"lobby": "Default",\r?\n/, "");
    assert.notEqual(gone, text);
    assert.deepEqual([I.tidyText(gone), I.isOldFormat(gone), I.isOldFormat(text)], [I.tidyText(text), false, false]);
    // One that's there stays as it is
    const moved = I.tidyText(text.replace('"lobby": "Default"', spot));
    assert.ok(moved.includes(spot));
    assert.equal(I.readCourseData(moved).lobby.angle, 90);
  }
  // A comment after the line before it stays there
  assert.match(I.numberCps(now.replace('"team": 1,\n  "lobby": "Default",', '"team": 1, // mine')), /"team": 1, \/\/ mine\n {2}"lobby": "Default",\n {2}"defaultSizes"/);
});

test("a course that isn't on the site yet says Unpublished, and null in older text does too", () => {
  const now = I.inDetails(I.courseData(I.readCourseData(data)), [TAGGED], -1), put = (course) => now.replace('"course": "Unpublished"', `"course": ${course}`);
  assert.match(now, /^\{\n {2}"detailsVersion": 1,\n {2}"course": "Unpublished",\n/);
  assert.match(I.inDetails(data, [TAGGED], 8), /\n {2}"course": 8,\n/);
  assert.match(I.blankDetails({ map: "Rialto", makers: [] }), /\n {2}"course": "Unpublished",\n/);
  assert.equal(I.tidyText(put("null")), now);
  assert.equal(I.tidyText(put("null").replace(/\n/g, "\r\n")), now.replace(/\n/g, "\r\n"));
  assert.deepEqual([now, put("null"), put("8"), put('"unpublished"')].map(I.isOldFormat), [false, true, false, false]);
  for (const course of ["null", "0", "8", '"Unpublished"', '" unpublished "']) assert.equal(I.readCourseData(put(course)).name, "Old");
  for (const course of ['"abc"', '"8"', '""', "-1", "1.5", "true", "[]", "{}"])
    assert.throws(() => I.readCourseData(put(course)), (e) => e.detail === '"course" should be a course\'s number, or "Unpublished"', course);
  // Taken out, it's never in the way
  const gone = now.replace('  "course": "Unpublished",\n', "");
  assert.deepEqual([I.readCourseData(gone).name, I.isOldFormat(gone)], ["Old", false]);
});

test("a lobby that's null in older text says Default, and so does its spot", () => {
  const now = I.courseData(I.readCourseData(data)), put = (lobby) => now.replace('"lobby": "Default"', `"lobby": ${lobby}`);
  const turned = '{ "at": "Default", "angle": 90, "tilt": 0 }', lobby = { spot: null, angle: 90, tilt: 0 };
  for (const [was, to] of [["null", '"Default"'], ['{ "spot": null, "angle": 90, "tilt": 0 }', turned]]) {
    assert.deepEqual([I.numberCps(put(was)), I.isOldFormat(put(was)), I.isOldFormat(put(to))], [put(to), true, false]);
    assert.deepEqual([I.readCourseData(put(was)), I.layoutKey(put(was))], [I.readCourseData(put(to)), I.layoutKey(put(to))]);
  }
  // However it's put there, and read in any case
  assert.equal(I.dataWithLobby(now, lobby), put(turned));
  assert.equal(I.dataWithLobby(put(turned), null), now);
  assert.equal(I.textWith(now, "lobby", lobby), put(turned));
  assert.equal(I.courseData(I.readCourseData(put(turned))), put(turned));
  assert.deepEqual([I.readCourseData(put('"default"')).lobby, I.readCourseData(put(turned.replace("Default", "DEFAULT"))).lobby], [null, lobby]);
  assert.throws(() => I.readCourseData(put('"Usual"')), (e) => e.detail.startsWith('"lobby" should be "Default", or like {'));
  // A form's details with its own, as the Edit form has a lobby that's moved
  const inForm = I.textWithMakers(now, [TAGGED]).replace('"makers"', `"lobby": ${turned},\n  "makers"`);
  assert.deepEqual(I.readCourseData(I.plainData(inForm, () => "")).lobby, lobby);
  // By its name until 2026-12-30, there too, which the page reads with readLobby
  const was = inForm.replace(turned, '{ "spot": null, "angle": 90, "tilt": 0 }');
  assert.deepEqual([I.tidyText(was), I.isOldFormat(was), I.isOldFormat(inForm)], [inForm, true, false]);
  assert.deepEqual(I.readCourseData(I.plainData(was, () => "")).lobby, lobby);
  assert.deepEqual([I.readLobby(JSON.parse(turned)), I.readLobby({ spot: null, angle: 90 }), I.readLobby("default"), I.lobbyWords(lobby)], [lobby, lobby, null, JSON.parse(turned)]);
  for (const [wrong, says] of [[{ att: [1, 2, 3] }, /has "att", which isn't one of "at", "angle", "tilt"$/], [{ at: [1, 2] }, /"lobby" "at" should be 3 numbers/], [{ spot: 1 }, /"lobby" "spot" should be 3 numbers/], [{ at: [1, 2, 3], angle: "x" }, /"lobby" "angle" should be a number/], [3, /"lobby" should be "Default"/]])
    assert.throws(() => I.readLobby(wrong), (e) => says.test(e.detail) || assert.fail(e.detail));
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

test("details whose own mark is missing or wrong say so, not that their course data's is", () => {
  const says = (text) => { try { I.readCourseData(text); } catch (e) { return e.detail; } return "reads"; };
  const need = 'The details need "detailsVersion": 1', should = '"detailsVersion" should be 1';
  for (const now of [details, I.tidyText(details)]) {
    assert.equal(says(now), "reads");
    assert.equal(says(now.replace('"detailsVersion"', '"ballkourDetails"')), "reads");
    for (const [was, to, said] of [['"detailsVersion"', '""', need], ['"detailsVersion"', '"detailVersion"', need], ['"detailsVersion": 1,', "", need], ['"detailsVersion": 1', '"detailsVersion": 2', should],
      ['"courseDataVersion"', '""', 'The course data needs "courseDataVersion": 2'], [/"courseDataVersion": \d/, '"courseDataVersion": 3', '"courseDataVersion" should be 2']])
      assert.equal(says(now.replace(was, to)), said);
  }
  assert.equal(I.detailsWrong(JSON.parse(I.withoutNotes(data))), "");
});

test("a key that's blank or misspelled is never left out without a word, and it's the one that gets the blame", () => {
  const course = I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 1, name: "R", map: "Rialto", mode: "Skirmish", team: 2, lobby: { at: [1, 2, 3], angle: 9, tilt: 1 },
    checkpoints: [{ at: [0, 1, 2], grapples: 1, grappleCooldown: 2, piledriver: true, ringSize: 2, endRingSize: 3, endRingAt: [1, 2, 3], freewalk: "On", bhops: 2, colors: { ring: "Red" }, goalOrbs: [{ at: [1, 2, 3], size: 4 }], antiOrbs: [{ at: [1, 2, 3], size: 4 }] }, { at: [20, 1, 2] }],
    hintEffects: [{ cp: 0, points: [[0, 1, 2], [3, 1, 2]], times: [0, 1], actions: [], anchors: [] }] })));
  const whole = I.withoutNotes(I.textWithSet(I.textWithMakers(course, [TAGGED, "C"]), { difficulty: "easy-hard", description: "Hey", video: "https://youtu.be/x", hintTexts: [{ cp: 0, text: "Jump" }, { cp: 1, text: "Last" }] }, []));
  // As Make a course reads it, and as the Submit form reads its Export
  const ways = [(text) => I.latestExport(I.plainData(text, () => "")), (text) => I.latestExport(text)];
  const said = (text, way) => { try { I.detailsHints(text); way(text); } catch (e) { return e.detail; } return ""; };
  let keys = 0;
  for (const way of ways) {
    assert.equal(said(whole, way), "");
    for (const m of whole.matchAll(/"([A-Za-z]+)"(?=\s*:)/g)) for (const to of ["", `${m[1]}x`]) {
      const why = said(whole.slice(0, m.index) + JSON.stringify(to) + whole.slice(m.index + m[0].length), way), where = `${m[1]} → "${to}": ${why}`;
      // It names the key as it's typed, or what it should be, or what it's in
      assert.ok(why && [`"${to}"`, `"${m[1]}"`, ...(m[1] === "id" || m[1] === "name" ? ['"makers"'] : []), ...(m[1] === "cp" || m[1] === "text" ? ['"hintTexts"'] : [])].some((k) => why.includes(k)), where);
      if (!m[1].endsWith("Version")) assert.doesNotMatch(why, /needs? "\w+Version"|Version" should/, where);
      keys++;
    }
  }
  assert.ok(keys > 150, String(keys));
});

test("a wrong value in the details themselves is said too, and older ones' keys still work", () => {
  const says = (more) => I.detailsWrong({ detailsVersion: 1, ...more });
  for (const [more, said] of [[{ name: 5 }, /"name" should be text/], [{ makers: "A" }, /"makers" should be a list/], [{ makers: [{ id: "#K" }] }, /"makers" should be a list/], [{ difficulty: "Eazy" }, /"difficulty" should be "easy"/],
    [{ difficulty: "hard-easy" }, /"difficulty" should be/], [{ courseData: { courseDataVersion: 1, "": 2, checkpoints: [] } }, /The course has ""/]]) assert.match(says(more), said);
  for (const more of [{}, { name: null, difficulty: "", makers: ["A", TAGGED] }, { difficulty: "medium-expert", author: "A", hintTexts: [], course: null, lobby: { spot: null, angle: 0, tilt: 0 } },
    { courseData: { ballkourCourse: 1, course: 3, hints: [], checkpoints: [] } }, { courseData: "editor export start" }]) assert.equal(says(more), "");
  assert.throws(() => I.readCourseData('{ "detailsVersion": 1, "name": "A" }'), (e) => e.detail === 'The details need "courseData"');
});

test("the checkpoints are numbered inside the details too", () => {
  const out = I.withData(details, I.numberCps);
  assert.deepEqual(JSON.parse(I.withoutNotes(out)).courseData.checkpoints.map((c) => c.cp), [0, 1]);
  assert.match(out, /its name in the game/);
  assert.equal(I.withData("not details", () => "changed"), "not details");
});

test("the course data in the details has no name or author, and is read with theirs", () => {
  const now = I.tidyText(details), without = JSON.parse(I.withoutNotes(now)).courseData;
  const numbered = (text) => I.withData(text, I.numberCps).replace('"name": "Old", ', "").replace(/,\n {2}"hintTexts": .*/, "").replace(/"makers": .*,/, `"makers": [\n    ${JSON.stringify(TAGGED).replace(/[:,]/g, "$& ").replace("{", "{ ").replace("}", " }")},\n    "C",\n    "D"\n  ],`).replace(/"grapples": "Unlimited", "grappleCooldown": 0,\n +"piledriver": true/, '$&,\n        "hintText": "Kept too"');
  assert.equal(now, numbered(details).replace('    "author": "A",\n', ""));
  assert.deepEqual([without.author, without.name, I.readCourseData(now).name], [undefined, undefined, "New"]);
  assert.equal(I.tidyText(now), now);
  for (const read of [I.readCourseData(now), I.readCourseData(I.plainData(now, () => ""))]) assert.equal(read.author, "B, C, & D");
  assert.ok(I.latestExport(now).some(([kind, rest]) => kind === "author" && rest === "B, C, & D"));
  assert.equal(I.readCourseData(now.replace(/"makers": [^\]]*\],/, '"makers": [],')).author, "");
  // With nobody else saying it, it stays: course data on its own, and details with no makers
  assert.equal(I.tidyText(data), I.numberCps(data));
  const unsaid = details.replace(/"makers": .*,\n {2}/, "");
  assert.equal(I.tidyText(unsaid), numbered(unsaid));
  assert.equal(JSON.parse(I.withoutNotes(I.textWith(unsaid, "author", "C"))).courseData.author, "C");
});

test("a course's name is only in its details and its map only in its course data, as the map's name and not its settings key", () => {
  const read = (text) => { const { name, map, courseData: c } = JSON.parse(I.withoutNotes(text)); return [name, map, c.name, c.map]; };
  const inner = (map) => `{\n  "detailsVersion": 1,\n  "name": "New",\n  "map": ${JSON.stringify(map)},\n  "courseData": ${data}\n}\n`;
  const with_ = (key, name) => read(I.tidyText(inner(key).replace('"map": "Rialto"', `"map": ${JSON.stringify(name)}`)));
  for (const [key, name] of [["rialto", "Rialto"], ["volskaya", "Volskaya Industries"], ["blizzWorldHalloween", "Blizzard World Halloween"], ["lijiangTowerLny", "Lijiang Tower Lunar New Year"], ["watchpointGibraltar", "Watchpoint: Gibraltar"], ["", "Rialto"], ["rialto", ""]])
    assert.deepEqual(with_(key, name), ["New", undefined, undefined, name || key]);
  // From the day it was only in the details, it goes where courseData writes it, further in, and a blank one too
  for (const map of ["Rialto", ""]) {
    const was = `{\n  "detailsVersion": 1,\n  "name": "New",\n  "map": ${JSON.stringify(map)},\n  "difficulty": "easy",\n  "courseData": ${I.bareData(I.numberCps(data))}\n}\n`;
    assert.equal(I.isOldFormat(was), true);
    assert.deepEqual(read(I.tidyText(was)), ["New", undefined, undefined, map]);
    assert.match(I.tidyText(was), new RegExp(`"name": "New",\\n {2}"difficulty": "easy",\\n {2}"courseData": \\{\\n {4}"courseDataVersion": 2,\\n {4}(// .*\\n {4})?"map": "${map}",\\n`));
    assert.equal(I.readCourseData(was).map, map);
  }
  // The key of another map, whose name isn't known here: the page puts it right
  assert.deepEqual(with_("hanamura", "Rialto"), ["New", "hanamura", undefined, "Rialto"]);
  assert.equal(I.readCourseData(I.plainData(inner("hanamura"), (key) => ({ hanamura: "Hanamura" })[key] || "")).map, "Hanamura");
  // With no course data to be in yet, it stays
  const none = '{\n  "detailsVersion": 1,\n  "map": "Rialto"\n}\n';
  assert.deepEqual([I.tidyText(none), I.isOldFormat(none)], [none, false]);
  // As it's written now, one typed in is the course's, by its settings key too
  const now = I.tidyText(inner("rialto")), typed = now.replace('"Rialto"', '"Hanamura"');
  for (const text of [now, typed]) assert.equal(I.isOldFormat(text), false);
  for (const c of [I.readCourseData(typed), I.readCourseData(I.plainData(typed, () => ""))]) assert.deepEqual([c.name, c.map], ["New", "Hanamura"]);
  assert.equal(I.readCourseData(I.plainData(now.replace('"Rialto"', '"hanamura"'), (key) => ({ hanamura: "Hanamura" })[key] || "")).map, "Hanamura");
  // Taken out and put back, course data is as it was, comments and all
  const whole = data.replace(/,\n {4}"checkpoints"/, ',\n    "team": 1, // red\n    "checkpoints"');
  const bare = I.bareData(whole);
  assert.deepEqual(["name", "author", "map"].filter((k) => I.valueAt(bare, k)), []);
  assert.deepEqual(I.readCourseData(I.wholeData(bare, { name: "Old", author: "A", map: "Rialto" })), I.readCourseData(whole));
  const plain = I.courseData(I.readCourseData(data));
  assert.equal(I.wholeData(I.bareData(plain), { name: "Old", author: "A", map: "Rialto" }), plain);
  assert.equal(I.wholeData(plain, { name: "X", author: "X", map: "X" }), plain);
  assert.equal(I.withoutMap(I.dataWithMap(bare, "Rialto")), bare);
  assert.equal(I.readCourseData(I.dataWithMap(plain, "Hanamura")).map, "Hanamura");
  // Another name is only in the details
  assert.deepEqual(read(I.textWith(details, "name", "Newer")), ["Newer", "hanamura", undefined, "Rialto"]);
});

test("a course's mode is right under its map, and older text's goes there", () => {
  const keys = (text) => { const d = JSON.parse(I.withoutNotes(text)); return Object.keys(d.courseData || d).slice(0, 6).join(); };
  const now = I.numberCps(I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 2, name: "R", author: "A", map: "Rialto", mode: "Skirmish", courseId: 3, checkpoints: [{ at: [0, 1, 2], grapples: 1, piledriver: true }, { at: [20, 1, 2] }] }))));
  assert.equal(keys(now), "courseDataVersion,name,author,map,mode,controlPoint");
  const was = now.replace('  "mode": "Skirmish",\n', "").replace('  "team": 1,\n', '  "team": 1,\n  "mode": "Skirmish",\n');
  assert.notEqual(was, now);
  for (const [a, b] of [[was, now], [was.replace(/\n/g, "\r\n"), now.replace(/\n/g, "\r\n")], [now, now]]) assert.equal(I.numberCps(a), b);
  // Where it is alone doesn't make text old
  assert.equal(I.isOldFormat(was), false);
  // In a form's details, with the map there or, as it was for a day, with the name
  const inside = (data, top = "") => `{\n  "detailsVersion": 1,\n  "name": "R",\n  "makers": ["A"],\n${top}  "courseData": ${data.trim().replace(/\n(?=.)/g, "\n  ")}\n}\n`;
  const good = I.tidyText(inside(now));
  assert.equal(keys(good), "courseDataVersion,map,mode,controlPoint,team,courseId");
  for (const text of [inside(was), inside(I.bareData(was), '  "map": "Rialto",\n'), inside(I.bareData(now), '  "map": "Rialto",\n')]) assert.equal(I.tidyText(text), good);
  // A comment about it keeps it where it is
  for (const noted of [was.replace('"Skirmish",', '"Skirmish", // not Escort'), was.replace('  "mode"', '  // not Escort\n  "mode"')]) assert.equal(I.numberCps(noted), noted);
  // A lobby put back in goes after the rest of them
  const bare = now.replace(/ {2}"lobby": .*\n/, "");
  assert.equal(I.numberCps(bare), now);
  assert.equal(I.numberCps(bare.replace('  "courseId": 3,\n', "")), now.replace('  "courseId": 3,\n', ""));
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
  assert.equal(JSON.parse(I.withoutNotes(I.textWithMakers(data, [TAGGED]))).course, "Unpublished");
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

test("the course maker's code logs its makers, and they're read back from its log", () => {
  const A = { id: `#${"a-_".repeat(9)}`, name: "Jakob (On) Edge" }, B = { id: `#${"B".repeat(27)}`, name: "봄.b" };
  const main = (options) => { const { slug, files } = I.newCourseFiles({ author: "A & B", ...options }); return files[`${slug}.opy`]; };
  const file = main({ makers: [A, B] });
  assert.ok(file.indexOf("game-settings.opy") < file.indexOf("#!define MAKER_LINES [") && file.indexOf("#!define MAKER_LINES [") < file.indexOf("ballkour.opy"));
  assert.ok(!file.includes("COURSE_AUTHOR)"));
  assert.deepEqual(I.loggedMakers(file), [A, B]);
  // As digits, so Overwatch's word filter has no word to put **** in
  assert.ok(!file.includes(A.id) && /"m \d{54} Jakob/.test(file));
  assert.deepEqual(I.loggedMakers(`editor maker ${"99".repeat(27)} C`), []);
  // As the log had them before that, logged twice (Log Course), with Windows' line ends
  const log = [A, B, A].map((m) => `[00:00:02] editor maker ${m.id} ${m.name}`).join("\r\n");
  assert.deepEqual(I.loggedMakers(log), [A, B]);
  assert.equal(I.latestExport(log), null);
  assert.deepEqual(I.loggedMakers("[00:00:02] editor export author A & B"), []);
  // Nobody named leaves the file as it was
  for (const makers of [undefined, [], [null]]) assert.equal(main({ makers }), main({}));
  // A name without a tag has a line too, and a real Discord ID stays out
  const lined = (makers) => /^#!define MAKER_LINES (.*)$/m.exec(main({ makers }))[1];
  assert.equal(lined(["C", TAGGED]), '["m - C", "m - B"]');
  // A name with anything else in it can't break out of the text, and the others keep their lines
  assert.match(lined(["D{0}", "{}", "C", A]), /^\["m - D0", "m - C", "m \d{54} Jakob \(On\) Edge"\]$/);
  assert.equal(lined([{ ...A, name: 'x") \n y_z' }]), '["m - x\\") y_z"]');
  const course = I.courseFiles(data, { makers: [A] });
  assert.deepEqual(I.loggedMakers(course.files[`${course.slug}.opy`]), [A]);
});

test("the makers' lines in a log are its export's author", () => {
  const D = `editor maker ${"01".repeat(27)}`;
  const log = (makers, before = []) => [...before, "editor export start 1 (2, 1, 1) (0, 16, 13) 0", "editor export course -1 X", ...makers, "editor export map Hanamura",
    "editor export cp 0 (1, 1, 2) (7, 1, 1) 2 1 (2, 1, 2) 0 (0, 0, 0)", "editor export last (9, 1, 2) 2 (0, 0, 0) (0, 0, 0) 0", "editor export end 0"].map((l) => `[00:00:02] ${l}`);
  const author = (lines) => I.parseExport(I.latestExport(lines.join("\r\n"))).author;
  assert.equal(author(log([`${D} A`])), "A");
  assert.equal(author(log([`${D} A`, "editor maker - B"])), "A & B");
  // A whole Made by in one line, as the game's own codes have it, with what a name alone can't have
  for (const made of ["A & B", "A, B_b, & C", "Spiz, ballhallaa", "x".repeat(100)]) {
    for (const line of [`m - ${made}`, `b ${made}`]) assert.equal(author(log([line])), made);
  }
  const three = log(["editor maker - A", `${D} B b`, "editor maker - C"]);
  assert.equal(author(three), "A, B b, & C");
  // Copied from the Inspector, newest first
  assert.equal(author(three.slice().reverse()), "A, B b, & C");
  // Its lines are an author line in what's sent, so nothing about who's tagged is saved with it
  assert.deepEqual(I.latestExport(three.join("\n")).map(([k]) => k), ["start", "course", "author", "map", "cp", "last", "end"]);
  // An edit after it keeps it
  assert.equal(author([...three, "editor export defaults 1 (2, 1, 1) (0, 16, 13) 0"]), "A, B b, & C");
  // Older codes logged only the tagged ones, ahead of the export, and the author line in it, again with each Log Course
  const old = log(["editor export author A & B"], [`${D} A`]);
  assert.equal(author(old), "A & B");
  assert.equal(author([...old, `${D} A`, "editor cleared none"]), "A & B");
});

test("a course that's only been started keeps its picks as details, which nothing else reads as a course", () => {
  const fields = { difficulty: "", description: "", video: "", hintTexts: [] };
  const picks = { name: "", map: "Ilios", team: 2, point: 3, makers: [TAGGED, "C"], ...fields };
  const text = I.blankDetails(picks);
  assert.deepEqual(Object.keys(JSON.parse(I.withoutNotes(text))), ["detailsVersion", "course", "name", "makers", "difficulty", "description", "video", "courseData"]);
  assert.equal(JSON.parse(I.withoutNotes(text)).courseData.map, "Ilios");
  // From before 2026-12-29, with the map's settings key in the details too, and from the day it was only there
  const top = (map, from = text) => from.replace('"difficulty"', `"map": ${JSON.stringify(map)},\n  "difficulty"`);
  assert.equal(I.blankCourse(top("ilios")).map, "ilios");
  assert.deepEqual(I.blankCourse(top("Ilios", I.withData(text, I.bareData))), picks);
  assert.deepEqual(I.blankCourse(text), picks);
  assert.ok(I.isDetails(text));
  assert.throws(() => I.latestExport(text), /data/);
  // With nothing picked yet
  const none = { name: "", map: "", team: 1, point: 0, makers: ["Anonymous"], ...fields };
  assert.deepEqual(I.blankCourse(I.blankDetails(none)), none);
  // With a name and the rest of its details, as both forms save it, and in their order whatever's filled in
  const full = { ...picks, name: "Canal", difficulty: "easy-hard", description: "Wet // \"and\" long", video: "https://youtu.be/a" };
  assert.deepEqual(I.blankCourse(I.blankDetails(full)), full);
  const named = I.blankDetails({ ...picks, name: "Canal", description: "Wet" }), all = JSON.parse(I.withoutNotes(named));
  assert.deepEqual([all.name, all.difficulty, all.description, all.video, all.courseData.name], ["Canal", "", "Wet", "", undefined]);
  assert.deepEqual(Object.keys(all), Object.keys(JSON.parse(I.withoutNotes(text))));
  // Off a Control map, and with nobody in Made by
  const plain = { name: "", map: "Rialto", team: 1, point: 0, makers: ["Anonymous"], ...fields };
  assert.deepEqual(I.blankCourse(I.blankDetails(plain)), plain);
  for (const other of [details, data, "", "[00:00:00] Welcome", '{ "detailsVersion": 1 }', '{ "detailsVersion": 1, "courseData": { "checkpoints": [']) assert.equal(I.blankCourse(other), null);
});

test("a course's difficulty, description, and video go in its details, and come out again", () => {
  const fields = { difficulty: "hard", description: "Wet", video: "https://youtu.be/a" }, none = { difficulty: "", description: "", video: "" };
  assert.equal(I.textWithSet(data, none, ["A"]), data);
  assert.deepEqual(I.detailsFields(data), none);
  // Course data on its own goes in a form's details for them
  const text = I.textWithSet(data, fields, [TAGGED], 9), all = JSON.parse(I.withoutNotes(text));
  assert.deepEqual([I.detailsFields(text), all.course, all.makers, Object.keys(all)], [fields, 9, [TAGGED], ["detailsVersion", "course", "name", "makers", "difficulty", "description", "video", "courseData"]]);
  assert.deepEqual(I.latestExport(text).filter(([k]) => k !== "author"), I.latestExport(data).filter(([k]) => k !== "author"));
  // Emptied, each stays as an empty one, so the published course's goes too
  assert.deepEqual([I.detailsFields(I.textWithSet(text, none)), JSON.parse(I.withoutNotes(I.textWithSet(text, none))).video], [none, ""]);
  // With none before, an empty one isn't written
  assert.equal(I.textWithSet(details, { ...I.detailsFields(details) }), details);
});

test("a course's name can be another one than its log or code has", () => {
  const define = ({ slug, files }) => /^#!define COURSE_NAME (.*)$/m.exec(files[`${slug}.opy`])[1];
  assert.equal(define(I.newCourseFiles({ name: "Canal" })), '"Canal"');
  assert.equal(define(I.newCourseFiles({ name: "" })), '"New Course"');
  assert.equal(define(I.courseFiles(data, { name: "Canal" })), '"Canal"');
  assert.equal(define(I.courseFiles(data)), JSON.stringify(I.readCourseData(data).name));
});

test("each maker is on a line of its own, and a list of only one on its own line", () => {
  const list = (text) => /\n  "makers": ([^]*?\]),\n/.exec(text)[1], more = ["C", TAGGED];
  const two = '[\n    "C",\n    { "id": "123456789012345678", "name": "B" }\n  ]';
  const made = I.textWithMakers(data, more);
  assert.deepEqual([list(made), list(I.textWithMakers(made, more)), list(I.textWith(made, "author", "C & B"))], [two, two, two]);
  assert.equal(list(I.textWithMakers(made, [TAGGED])), '[{ "id": "123456789012345678", "name": "B" }]');
  // However they were laid out
  for (const was of [JSON.stringify(more), JSON.stringify(more, null, 2).replace(/\n/g, "\n  ")]) {
    const old = made.replace(two, was);
    assert.deepEqual([I.tidyText(old), I.isOldFormat(old)], [I.tidyText(made), true]);
    assert.equal(I.tidyText(old.replace(/\n/g, "\r\n")), I.tidyText(made).replace(/\n/g, "\r\n"));
  }
  assert.equal(I.isOldFormat(I.tidyText(made)), false);
  // One with a comment stays
  const noted = made.replace(two, '["C", /* me */ "B"]');
  assert.equal(list(I.tidyText(noted)), '["C", /* me */ "B"]');
});
