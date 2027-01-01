// The comments in a course's Course data (course-maker/import.js courseData): they're skipped when it's read back. And what a
// course's Edit form gets with its data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { cpsInWords, layoutChanges, textChanges } from "../../course-maker/course-log.js";
import { PLAYER, course, makeSite } from "./harness.mjs";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
const log = [
  "start 1 (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0", "course 3 A // B /* C */", "author A", "map Rialto", "team 1", "point 0",
  "cp 0 (0.00, 1.00, 2.00) (7.00, 0.00, 1.00) 2.50 2.50 (10.00, 1.00, 2.00) 0 (0.00, 0.00, 0.00)",
  "last (10.00, 1.00, 2.00) 2.50 (0.00, 0.00, 0.00) (7.00, 0.00, 1.00) 0", "end 0",
].map((l) => `[00:01:00] editor export ${l}`).join("\n");
const ex = I.parseExport(I.latestExport(log)), text = I.courseData(ex);

test("course data says what the colors are, and reads back the same", () => {
  assert.match(text, /\/\/ Colors: White, Yellow/);
  assert.ok(I.isCourseData(text));
  const back = I.readCourseData(text);
  assert.equal(back.name, "A // B /* C */");
  assert.equal(I.courseData(back), text);
  assert.deepEqual(I.latestExport(text), I.latestExport(I.withoutNotes(text)));
});

test("a color changed by hand is read, with or without the comments", () => {
  const red = text.replace('"ring": "White", "endRing"', '"ring": "red", /* 11 */ "endRing"');
  assert.notEqual(red, text);
  assert.equal(I.readCourseData(red).defaults[3], 11);
  assert.equal(I.readCourseData(I.withoutNotes(red)).defaults[3], 11);
});

// Course data as it is in a form's details, with its map but no name or author
const withMap = (text) => I.withoutAuthor(text).replace('  "name": "A",\n', "");

// The same course data as it was written until 2026-12-29, with numbers for its abilities, rules, and colors
const NUMBERS = `{
  "courseDataVersion": 1,
  "name": "A",
  "author": "A",
  "map": "Rialto",
  "point": 0,
  "team": 1,
  "lobby": null,
  "sizes": { "ring": 2.5, "goalOrb": 1, "endRing": 2.5 },
  // Colors: 0 White, 1 Yellow, 2 Lime Green, 3 Green, 4 Turquoise, 5 Aqua,
  // 6 Sky Blue, 7 Blue, 8 Violet, 9 Purple, 10 Rose, 11 Red, 12 Orange,
  // 13 Gray, 14 Black, 15 Rainbow (no light shaft for lightShaft), 16 Color Cycle
  "colors": { "ring": 0, "endRing": 16, "lightShaft": 15 },
  // cp: the checkpoint's number, to find it by. Its place in the list is what counts,
  //   so after adding, moving, or taking out a line, the numbers put themselves right
  // abilities: [grapples, piledriver]
  //   grapples: 0 to 5, or 7 for unlimited, + 8 for each second of cooldown (up to 5)
  //   piledriver: 1 on, 0 off
  // colors: [ring, endRing, lightShaft], each a color's number above + 1,
  //   or 0 for the course's (White is 1, Yellow is 2)
  // rules: freewalk + bhops, left out for no freewalk and 1 bhop
  //   freewalk, when touching the ground isn't a missed checkpoint: 0 never (Off),
  //     2 while grappling or at fireball speed (Grapple/Fireball), 4 always (On),
  //     6 only at fireball speed (Fireball)
  //   bhops: 0 for 1, 8 for 2, 16 for 3, 24 for 4, 32 for 5, 48 for unlimited, 56 for none
  //   So 2 is Grapple/Fireball with 1 bhop, and 10 (2 + 8) is the same with 2 bhops
  // objects' kind: 0 Anti-Orb, 10 Grapple Orb, 11 Anti-Grapple Orb, 13 Freewalk Cloud
  "checkpoints": [
    { "cp": 0, "at": [0, 1, 2], "abilities": [41, 1], "ring": 3, "rules": 2, "colors": [12, 0, 16] },
    { "cp": 1, "at": [10, 1, 2], "abilities": [7, 0], "rules": 56, "objects": [{ "kind": 0, "size": 8, "at": [1, 2, 3], "value": 8 }, { "kind": 13, "size": 2, "at": [4, 5, 6], "value": 2 }] },
    { "cp": 2, "at": [20, 1, 2], "abilities": [0, 1], "rules": 58 },
    { "cp": 3, "at": [30, 1, 2], "colors": [2, 0] }
  ],
  "hintEffects": []
}
`;
// Each checkpoint on one line, however many it's on
const cpLines = (t) => [...t.slice(t.indexOf('"checkpoints"')).matchAll(/^ {4}\{(?:.*\},?$|\n[^]*?^ {4}\},?$)/gm)].map(([m]) => m.trim().replace(/,$/, "").replace(/\n */g, " ").replace(/\[ \{/g, "[{").replace(/\} \]/g, "}]"));

// Course data with each checkpoint and recorded hint on one line, as they were until 2026-12-29
const oneLine = (t) => t.replace(/^( +)\{\n[^]*?^\1\}(?=,?$)/gm, (m) => m.replace(/\n */g, " ").replace(/\[ \{/g, "[{").replace(/\} \]/g, "}]"));

test("a checkpoint is a few short lines, with its orbs and objects one to a line, and a hint has a line for each part", () => {
  const rows = NUMBERS.replace('"at": [30, 1, 2]', '"at": [30, 1, 2], "goalOrbs": [{ "at": [1, 2, 3] }]')
    .replace('"hintEffects": []', '"hintEffects": [\n    { "cp": 0, "points": [[0, 1, 2], [3, 1, 2]], "times": [0, 1], "actions": [], "anchors": [] }\n  ]');
  const now = I.numberCps(rows);
  assert.ok(now.includes(`    {
      "cp": 0, "at": [0, 1, 2],
      "grapples": 1,
      "piledriver": true,
      "ringSize": 3,
      "freewalk": "Grapple/Fireball",
      "colors": { "ring": "Red", "lightShaft": "None" }
    },
    {
      "cp": 1, "at": [10, 1, 2],
      "grapples": "Unlimited", "grappleCooldown": 0,
      "piledriver": false,
      "bhops": 0,
      "antiOrbs": [{ "at": [1, 2, 3], "size": 8 }],
      "freewalkClouds": [{ "at": [4, 5, 6], "size": 2 }]
    },
`), now);
  assert.ok(now.endsWith(`    {
      "cp": 3, "at": [30, 1, 2],
      "colors": { "ring": "Yellow" },
      "goalOrbs": [{ "at": [1, 2, 3] }]
    }
  ],
  "hintEffects": [
    {
      "cp": 0,
      "points": [[0, 1, 2], [3, 1, 2]],
      "times": [0, 1],
      "actions": [],
      "anchors": []
    }
  ]
}
`), now);
  assert.equal(I.courseData(I.readCourseData(rows)), now);
});

test("one-line checkpoints and hints are put over a few lines, and only when all of them are on one", () => {
  const now = I.numberCps(NUMBERS), was = oneLine(now);
  assert.equal(was.split("\n").filter((l) => /^ {4}\{ "cp": \d.*\},?$/.test(l)).length, 4);
  assert.deepEqual([I.isOldFormat(was), I.numberCps(was), I.isOldFormat(now)], [true, now, false]);
  // Comments stay where they were, and a line with one in it is left as it is
  const noted = was.replace(/(\{ "cp": 1,.*\},)/, "$1 // mine").replace('{ "cp": 2,', '{ /* me */ "cp": 2,'), out = I.numberCps(noted);
  assert.match(out, /\n    \}, \/\/ mine\n    \{ \/\* me \*\/ "cp": 2, .*\},\n    \{\n      "cp": 3,/);
  assert.deepEqual([I.numberCps(out), I.isOldFormat(out), I.layoutKey(out)], [out, false, I.layoutKey(was)]);
  assert.deepEqual(textChanges(noted, out).notes, null);
  // What nobody's setting is still there, for its mistake to be said
  assert.match(I.numberCps(was.replace('"cp": 0,', '"cp": 0, "grapple": 1,')), /\n      "grapple": 1,?\n/);
  // All on one line, it stays that way
  const all = JSON.stringify(JSON.parse(I.withoutNotes(now)));
  assert.equal(I.numberCps(all), all);
});

test("piledriver and endRingAt each have their own line, and checkpoints from when they didn't get them", () => {
  const now = I.courseData(I.readCourseData(NUMBERS.replace('"at": [0, 1, 2]', '"at": [0, 1, 2], "landing": [5, 1, 2]').replace("[41, 1]", "[33, 1]")));
  assert.match(now, /\n      "grapples": 1, "grappleCooldown": 4,\n      "piledriver": true,\n      "ringSize": 3,\n      "endRingAt": \[5, 1, 2\],\n/);
  const was = now.replace(/\n +("piledriver"|"endRingAt")/g, " $1");
  assert.match(was, /\n      "grapples": 1, "grappleCooldown": 4, "piledriver": true,\n      "ringSize": 3, "endRingAt": \[5, 1, 2\],\n/);
  assert.deepEqual([I.numberCps(was), I.isOldFormat(was), I.isOldFormat(now)], [now, true, false]);
  assert.equal(I.numberCps(was.replace(/\n/g, "\r\n")), now.replace(/\n/g, "\r\n"));
  // One written another way by hand, or with a comment in it, stays, and the others don't
  for (const mine of [was.replace('"cp": 0, "at"', '"cp": 0,  "at"'), was.replace('"grappleCooldown": 4,', '"grappleCooldown": 4, /* me */')]) {
    const row = /    \{\n      "cp": 0,[^]*?\n    \},/;
    assert.equal(I.numberCps(mine), now.replace(row, () => row.exec(mine)[0]));
  }
});

test("a checkpoint's abilities, freewalk, bhops, colors, and objects are in words, and numbers still work", () => {
  const words = I.courseData(I.readCourseData(NUMBERS));
  assert.deepEqual(cpLines(words), [
    '{ "cp": 0, "at": [0, 1, 2], "grapples": 1, "piledriver": true, "ringSize": 3, "freewalk": "Grapple/Fireball", "colors": { "ring": "Red", "lightShaft": "None" } }',
    '{ "cp": 1, "at": [10, 1, 2], "grapples": "Unlimited", "grappleCooldown": 0, "piledriver": false, "bhops": 0, "antiOrbs": [{ "at": [1, 2, 3], "size": 8 }], "freewalkClouds": [{ "at": [4, 5, 6], "size": 2 }] }',
    '{ "cp": 2, "at": [20, 1, 2], "grapples": 0, "grappleCooldown": 0, "piledriver": true, "freewalk": "Grapple/Fireball", "bhops": 0 }',
    '{ "cp": 3, "at": [30, 1, 2], "colors": { "ring": "Yellow" } }',
  ]);
  assert.match(words, /"defaultColors": \{ "ring": "White", "endRing": "Color Cycle", "lightShaft": "None" \},/);
  assert.deepEqual(I.readCourseData(words), I.readCourseData(NUMBERS));
  assert.equal(I.layoutKey(words), I.layoutKey(NUMBERS));
  // Text with numbers gets the words when it's loaded or pasted, its comments too, however far in it is
  assert.equal(I.numberCps(NUMBERS), words);
  assert.equal(I.numberCps(words), words);
  const inside = (t) => `{\n  "detailsVersion": 1,\n  "name": "A",\n  "makers": ["A"],\n  "courseData": ${withMap(t).trim().replace(/\n(?=.)/g, "\n  ")}\n}\n`;
  assert.equal(I.tidyText(inside(NUMBERS)), inside(words));
  assert.equal(I.numberCps(NUMBERS.replace(/\n/g, "\r\n")), words.replace(/\n/g, "\r\n"));
});

test("older text is told from new text, however its checkpoints are numbered", () => {
  const words = I.numberCps(NUMBERS), inside = (t, top = '"detailsVersion": 1,\n  "name": "A",\n  "makers": ["A"]') => `{\n  ${top},\n  "courseData": ${withMap(t).trim()}\n}\n`;
  const added = words.replace('    { "cp": 1,', '    { "cp": 7, "at": [5, 5, 5], "grapples": 1, "piledriver": true }, // mine\n    { "cp": 1,');
  for (const now of [words, added, inside(words), inside(added), I.withoutNotes(words)]) assert.equal(I.isOldFormat(now), false, now);
  const older = [NUMBERS, I.withoutNotes(NUMBERS), inside(NUMBERS), words.replace('"courseDataVersion"', '"ballkourCourse"'), words.replace('"hintEffects"', '"hints"'), words.replace('"team": 1,', '"team": 1, "course": 3,'),
    words.replace('"cp": 0, ', ""), words.replace(/"grapples": 1,\n +"piledriver": true/, '"abilities": [41, 1]'), inside(words, '"ballkourDetails": 1,\n  "makers": ["A"]'), inside(words, '"detailsVersion": 1,\n  "author": "A"'),
    // With the map in the details, as it was for a day
    `{\n  "detailsVersion": 1,\n  "name": "A",\n  "makers": ["A"],\n  "map": "Rialto",\n  "courseData": ${I.bareData(words).trim()}\n}\n`,
    // With the name and map in the course data, there only or in both places
    ...['"detailsVersion": 1', '"detailsVersion": 1,\n  "name": "A",\n  "map": "rialto"'].map((top) => `{\n  ${top},\n  "makers": ["A"],\n  "courseData": ${I.withoutAuthor(words).trim()}\n}\n`)];
  for (const old of older) {
    const now = I.tidyText(old);
    assert.equal(I.isOldFormat(old), true, old);
    assert.equal(I.isOldFormat(now), false, now);
    assert.deepEqual(I.readCourseData(now), I.readCourseData(old));
  }
  for (const none of ["", "[00:00:00] editor export start", "{ not course data", '{ "courseDataVersion": 1, oops']) assert.equal(I.isOldFormat(none), false);
});

test("a form's older details get makers for their author, with whoever's tagged still tagged", () => {
  const tag = '{ "id": "123456789012345678", "name": "B" }', tidy = (top) => I.tidyText(`{\n  ${top},\n  "map": "rialto", // "author": "Z"\n  "courseData": ${NUMBERS.trim()}\n}\n`).replace(/ {2}"courseData"[^]*/, "");
  assert.equal(tidy('"ballkourDetails": 1,\n  "author": "A, B, & C"'), '{\n  "detailsVersion": 1,\n  "name": "A",\n  "makers": [\n    "A",\n    "B",\n    "C"\n  ],\n  // "author": "Z"\n');
  assert.equal(tidy(`"detailsVersion": 1, "author": "A & B",\n  "makers": [${tag}]`), `{\n  "detailsVersion": 1, "name": "A",\n  "makers": [\n    "A",\n    ${tag}\n  ],\n  // "author": "Z"\n`);
  assert.equal(tidy('"detailsVersion": 1,\n  "author": ""'), '{\n  "detailsVersion": 1,\n  "name": "A",\n  "makers": [],\n  // "author": "Z"\n');
});

test("every number the game has for them comes back the same from its words", () => {
  const ex = (more) => ({ ...I.readCourseData(NUMBERS), ...more }), [first, ...rest] = ex().cps;
  const back = (cp) => { const t = I.courseData(ex({ cps: [{ ...first, ...cp }, ...rest] })), [c] = I.readCourseData(t).cps; return [cpLines(t)[0], c]; };
  for (let n = 0; n < 48; n++) for (const pile of [0, 1]) {
    const [text, cp] = back({ abilities: [n, 0, pile] });
    assert.deepEqual(cp.abilities, [n, 0, pile]);
    assert.equal(/"abilities"/.test(text), n % 8 === 6, text); // 6 grapples isn't one the game can set
  }
  for (let rules = 0; rules < 70; rules++) {
    const [text, cp] = back({ rules });
    assert.equal(cp.rules, rules);
    assert.equal(/"rules"/.test(text), rules % 2 === 1 || rules >= 64 || (rules >= 40 && rules < 48), text);
  }
  for (let c = 0; c < 20; c++) for (const colors of [[c, 0, 0], [0, c, 0], [0, 0, c], [c, c, c]]) {
    const [text, cp] = back({ colors });
    assert.deepEqual(cp.colors, colors);
    assert.equal(/"colors": \[/.test(text), c > 17, text);
  }
  for (let kind = 0; kind < 14; kind++) {
    if (kind === 9) continue; // a bounce pad, which is left out
    const objects = [[kind, 1.5, [1, 2, 3], 1.5]], [text, cp] = back({ objects });
    assert.deepEqual(cp.objects, objects);
    assert.equal(/"kind": \d/.test(text), ![0, 10, 11, 13].includes(kind), text);
  }
  for (let c = 0; c < 20; c++) for (const i of [3, 4, 5]) assert.equal(I.readCourseData(I.courseData(ex({ defaults: { ...ex().defaults, [i]: c } }))).defaults[i], c);
});

test("what's typed around the numbers stays, and so do numbers the words can't say", () => {
  const line = (cp) => cpLines(I.numberCps(NUMBERS.replace(/\{ "cp": 0,.*\},\n/, `${cp},\n`)))[0];
  assert.equal(line('{ "cp": 0, "at": [0, 1, 2], /* a "rules": 9 */ "abilities": [7, 0, 1], "rules": 0 /* b */ }'), '{ "cp": 0, "at": [0, 1, 2], /* a "rules": 9 */ "grapples": "Unlimited", "grappleCooldown": 0, "piledriver": true, "freewalk": "Off" /* b */ }');
  for (const as of ['{ "cp": 0, "at": [0, 1, 2], "abilities": [7, /* c */ 1], "colors": [99, 0, 0] }', '{ "cp": 0, "at": [0, 1, 2], "abilities": [6, 1], "rules": 1 }'])
    assert.equal(line(as), as);
  const objects = (a, b) => `{ "cp": 0, "at": [0, 1, 2], "grapples": 1, "grappleCooldown": 2, "piledriver": true, "objects": [ /* { "kind": 0 } */ { "size": 1, "kind": ${a}, "at": [1, 2, 3] }, { "kind": 9, "size": 1, "at": [1, 2, 3] }, { "kind": /* d */ ${b}, "size": 1, "at": [1, 2, 3] }] }`;
  assert.equal(line(objects(10, 11)), objects('"Grapple Orb"', '"Anti-Grapple Orb"'));
  assert.equal(line(objects('"grapple orb"', 5)), objects('"grapple orb"', 5));
  // Comments that aren't the site's own, word for word
  const mine = NUMBERS.replace("piledriver: 1 on, 0 off", "piledriver: 1 on, 0 off, mine");
  assert.match(I.numberCps(mine), /\/\/ abilities: \[grapples, piledriver\]\n[^\n]+\n[^\n]+, mine\n/);
});

test("an object's size is only its size: the value it had again until 2026-12-29 is taken out, and does nothing", () => {
  const lists = (put) => I.numberCps(NUMBERS).replace(/"antiOrbs": .*\n.*"freewalkClouds": .*/, put), objects = (list) => lists(`"objects": [${list}]`);
  const now = lists('"antiOrbs": [{ "at": [1, 2, 3], "size": 9 }]');
  for (const was of ['{ "kind": "Anti-Orb", "size": 9, "at": [1, 2, 3], "value": 8 }', '{ "value": 8, "kind": "Anti-Orb", "size": 9, "at": [1, 2, 3] }', '{ "kind": "Anti-Orb", "size": 9, "value": 9, "at": [1, 2, 3] }']) {
    const old = objects(was), log = textChanges(old, now);
    assert.deepEqual([I.isOldFormat(old), I.numberCps(old), I.isOldFormat(now)], [true, now, false]);
    assert.deepEqual(I.readCourseData(old), I.readCourseData(now));
    assert.equal(I.layoutKey(old), I.layoutKey(now));
    assert.deepEqual([log.settings, log.cps, log.notes], [[], { gone: [], added: [], changed: [] }, null]);
  }
  // One with a comment in it stays as it's written
  const noted = objects('{ "kind": "Anti-Orb", "size": 9, "at": [1, 2, 3], "value": /* mine */ 9 }');
  assert.deepEqual([I.numberCps(noted), I.isOldFormat(noted)], [noted, false]);
  assert.throws(() => I.readCourseData(objects('{ "kind": "Anti-Orb", "sise": 9, "at": [1, 2, 3] }')), (e) => /has "sise", which isn't one of "kind", "size", "at"$/.test(e.detail));
});

test("each kind of object has its own list, and the one list they shared until 2026-12-29 is split into them", () => {
  const cp = (lists) => I.numberCps(NUMBERS).replace(/"antiOrbs": .*\n.*"freewalkClouds": .*/, lists);
  const old = cp(`"objects": [
        { "kind": "Freewalk Cloud", "size": 2, "at": [4, 5, 6] },
        { "kind": "anti-orb", "size": 8, "at": [1, 2, 3] },
        { "kind": "Anti-Grapple Orb", "size": 3, "at": [7, 8, 9] },
        { "kind": 10, "size": 4, "at": [7, 7, 7] },
        { "kind": "Anti-Orb", "size": 5, "at": [3, 2, 1] }
      ]`);
  const now = cp(`"antiOrbs": [
        { "at": [1, 2, 3], "size": 8 },
        { "at": [3, 2, 1], "size": 5 }
      ],
      "grappleOrbs": [{ "at": [7, 7, 7], "size": 4 }],
      "antiGrappleOrbs": [{ "at": [7, 8, 9], "size": 3 }],
      "freewalkClouds": [{ "at": [4, 5, 6], "size": 2 }]`);
  assert.deepEqual([I.isOldFormat(old), I.numberCps(old), I.isOldFormat(now)], [true, now, false]);
  assert.equal(I.numberCps(old.replace(/\n/g, "\r\n")), now.replace(/\n/g, "\r\n"));
  // The same course, whatever order they were in
  assert.deepEqual(I.readCourseData(old), I.readCourseData(now));
  assert.deepEqual([I.layoutKey(old), I.courseData(I.readCourseData(old))], [I.layoutKey(now), now]);
  const log = textChanges(old, now);
  assert.deepEqual([log.settings, log.cps, log.notes], [[], { gone: [], added: [], changed: [] }, null]);
  // The comment they had says the new lists instead, and isn't a maker's
  const kinds = '  // objects\' kind: "Anti-Orb", "Grapple Orb", "Anti-Grapple Orb", or "Freewalk Cloud"';
  const noted = old.replace(/ {2}\/\/ goalOrbs, antiOrbs.*\n.*/, kinds);
  assert.ok(noted.includes(kinds));
  assert.equal(I.numberCps(noted), now);
  assert.equal(textChanges(noted, now).notes, null);
  // A kind that's gone stays in "objects", and so does a wrong one, for its mistake to be said
  const gone = I.numberCps(cp('"objects": [{ "kind": 5, "size": 1, "at": [1, 1, 1] }, { "kind": 0, "size": 8, "at": [1, 2, 3] }, { "kind": "Orb", "size": 1, "at": [1, 1, 1] }]'));
  assert.ok(gone.includes(`      "antiOrbs": [{ "at": [1, 2, 3], "size": 8 }],
      "objects": [
        { "kind": 5, "size": 1, "at": [1, 1, 1] },
        { "kind": "Orb", "size": 1, "at": [1, 1, 1] }
      ]
`), gone);
  assert.throws(() => I.readCourseData(gone), (e) => /object 1's "kind" should be/.test(e.detail));
  for (const [list, says] of [['[{ "at": [1, 2, 3] }]', /^Checkpoint 1's anti-orb 0's "size" should be a number of 0 or more$/], ['[{ "at": [1, 2, 3], "size": 1, "kind": 0 }]', /^Checkpoint 1's anti-orb 0 has "kind", which isn't one of "at", "size"$/], ["{}", /^Checkpoint 1's "antiOrbs" should be a list/]])
    assert.throws(() => I.readCourseData(cp(`"antiOrbs": ${list}`)), (e) => says.test(e.detail) || assert.fail(e.detail));
  assert.throws(() => I.readCourseData(cp('"antiOrb": []')), (e) => /has "antiOrb", which isn't one of .*"antiOrbs"/.test(e.detail) && !/"objects"/.test(e.detail));
});

test("a checkpoint's rings are ringSize and endRingSize, and older text that calls them ring and endRing still works", () => {
  const now = I.numberCps(NUMBERS).replace('"ringSize": 3,', '"ringSize": 3, "endRingSize": 4,');
  const older = (t) => t.replace('"ringSize"', '"ring"').replace('"endRingSize"', '"endRing"'), old = older(now);
  assert.match(old, /\n {6}"ring": 3, "endRing": 4,\n/);
  assert.deepEqual([I.isOldFormat(old), I.numberCps(old), I.isOldFormat(now)], [true, now, false]);
  assert.equal(I.numberCps(oneLine(old)), now);
  assert.deepEqual([I.readCourseData(old), I.layoutKey(old), I.courseData(I.readCourseData(old))], [I.readCourseData(now), I.layoutKey(now), now]);
  assert.deepEqual([I.readCourseData(now).cps[0].size, I.readCourseData(now).cps[0].endSize], [3, 4]);
  // What's typed around them stays, and the ones in the course's own sizes and colors keep their names
  const noted = now.replace('"ringSize": 3, "endRingSize": 4,', '/* "ring": 9 */ "ringSize" /* a */ : 3, "endRingSize": 4, // "endRing"');
  assert.equal(I.numberCps(noted.replace('"ringSize"', '"ring"').replace('"endRingSize"', '"endRing"')), noted);
  assert.match(now, /"defaultSizes": \{ "ring": 2.5, "goalOrb": 1, "endRing": 2.5 \}/);
  // The log of a change reads both, so only the new names aren't a change, and a new size is
  const { settings, cps, notes } = textChanges(old, now);
  assert.deepEqual([settings, cps, notes], [[], { gone: [], added: [], changed: [] }, null]);
  assert.deepEqual(textChanges(old, now.replace('"ringSize": 3, "endRingSize": 4', '"ringSize": 5, "endRingSize": 6')).cps.changed, [[["0"], [["ring", "Resized"], ["endRing", "Resized"]]]]);
  // With both, neither is lost without a word, and a mistake has the name that's there
  const row = (put) => now.replace('"ringSize": 3, "endRingSize": 4', put), both = row('"ringSize": 3, "ring": 4');
  assert.equal(I.numberCps(both), both);
  for (const [t, says] of [[both, /^Checkpoint 0 has both "ring" and "ringSize", which say the same thing$/], [row('"ringSize": "big"'), /^Checkpoint 0's "ringSize" should be a number/], [row('"endRing": "big"'), /^Checkpoint 0's "endRing" should be a number/],
    [row('"ringsize": 3'), /has "ringsize", which isn't one of (?!.*"(ring|endRing)").*"ringSize", "endRingSize"/], ...["endRing", "endRingSize"].map((k) => [now.replace('"cp": 3,', `"cp": 3, "${k}": 3,`), new RegExp(`^Checkpoint 3 is the finish, which has no "${k}"$`)])])
    assert.throws(() => I.readCourseData(t), (e) => says.test(e.detail) || assert.fail(e.detail));
});

// Every name that's changed on 2026-12-30, as it was: [now's, the old one, a wrong value for it, where it is]
const RENAMED = [["controlPoint", "point", "9"], ["defaultSizes", "sizes", "3"], ["defaultColors", "colors", '{ "ring": "Pink" }'], ["at", "spot", '"x"'],
  ["grappleCooldown", "cooldown", "9"], ["ringSize", "ring", '"x"'], ["endRingSize", "endRing", '"x"'], ["endRingAt", "landing", '"x"']];
const everyName = () => I.numberCps(NUMBERS.replace("[41, 1]", "[33, 1]")).replace('"controlPoint": 0', '"controlPoint": 2').replace('"lobby": "Default"', '"lobby": { "at": [1, 2, 3], "angle": 90, "tilt": 5 }')
  .replace('"ringSize": 3,', '"ringSize": 3, "endRingSize": 4,\n      "endRingAt": [5, 1, 2],').replace('"ring": "White"', '"ring": "Blue"').replace('"goalOrb": 1', '"goalOrb": 2');
// In a lobby, only: a checkpoint and its orbs have an "at" that was always that
const asOld = (t, [now, was]) => (now === "at" ? t.replace('"lobby": { "at"', '"lobby": { "spot"') : t.replace(`"${now}":`, `"${was}":`));

test("each name that says what it's for now is still read by its old one, on its own or with all the others", () => {
  const now = everyName(), read = I.readCourseData(now);
  assert.equal(I.courseData(read), now);
  assert.deepEqual([read.point, read.lobby, read.defaults[1], read.defaults[3], read.cps[0].abilities, read.cps[0].landing], [2, { spot: [1, 2, 3], angle: 90, tilt: 5 }, 2, 7, [33, 0, 1], [5, 1, 2]]);
  const note = (t) => t.replace("// grappleCooldown: seconds between grapples, 0 to 5, left out for 5", "// cooldown: seconds between grapples, 1 to 5, left out for none");
  const olds = [...RENAMED.map((names) => asOld(now, names)), RENAMED.reduce(asOld, now), note(RENAMED.reduce(asOld, now)), note(now)];
  for (const old of olds) {
    assert.notEqual(old, now);
    assert.deepEqual([I.numberCps(old), I.isOldFormat(old), I.isOldFormat(now)], [now, true, false]);
    assert.deepEqual([I.readCourseData(old), I.layoutKey(old)], [read, I.layoutKey(now)]);
    assert.equal(I.numberCps(oneLine(old).replace(/\n/g, "\r\n")), now.replace(/\n/g, "\r\n"));
    // Neither is a change, in Ballkyrie's DM about one
    const { settings, cps, notes, lobby } = textChanges(old, now);
    assert.deepEqual([settings, cps, notes, lobby], [[], { gone: [], added: [], changed: [] }, null, null]);
    // In a form's details, and what's typed around them stays
    const inForm = (t) => I.textWithMakers(t, [{ id: `#${"K".repeat(27)}`, name: "B" }]);
    assert.equal(I.tidyText(inForm(old)), inForm(now));
  }
  // And the DM about a real change says it, from old text or new
  const more = now.replace('"controlPoint": 2', '"controlPoint": 3').replace('"goalOrb": 2', '"goalOrb": 1').replace('"at": [1, 2, 3], "angle"', '"at": [9, 2, 3], "angle"').replace('"grappleCooldown": 4', '"grappleCooldown": 2').replace('"endRingAt": [5, 1, 2]', '"endRingAt": [6, 1, 2]');
  for (const was of olds) {
    const { settings, cps, lobby } = textChanges(was, more);
    assert.deepEqual([settings, cps.changed, lobby.map((l) => l.spot)], [[["point", 2, 3], ["goalOrbSize", 2, 1]], [[["0"], [["grappleCooldown", 4, 2], ["landing", "Moved"]]]], [[1, 2, 3], [9, 2, 3]]]);
  }
});

test("a wrong value says the name that's there, and both names at once are never one lost without a word", () => {
  const now = everyName(), says = (t) => { try { I.readCourseData(t); } catch (e) { return e.detail; } return ""; };
  for (const names of RENAMED) {
    const [key, was, bad] = names, put = (t, name) => t.replace(new RegExp(`(${key === "at" ? '"lobby": \\{ ' : ""}"${name}": )(\\[[^\\]]*\\]|\\{[^}]*\\}|[^,\\n]+)`), (m, start) => start + bad);
    // "ring" and "endRing" are in the course's sizes and colors too, before the checkpoints
    const from = RENAMED.indexOf(names) < 4 ? 0 : now.indexOf('"checkpoints"'), value = (t, name) => t.slice(0, from) + put(t.slice(from), name);
    for (const [t, name] of [[value(now, key), key], [value(asOld(now, names), was), was]]) assert.ok(says(t).includes(`"${name}"`), `${name}: ${says(t)}`);
    const both = key === "at" ? now.replace('"lobby": { "at"', '"lobby": { "spot": [7, 7, 7], "at"') : now.replace(`"${key}":`, `"${was}": 1, "${key}":`);
    assert.match(says(both), new RegExp(`has both "${was}" and "${key}", which say the same thing$`));
    assert.equal(I.numberCps(both), both);
    // The old one isn't suggested
    const typo = says(key === "at" ? now.replace('"lobby": { "at"', '"lobby": { "att"') : now.replace(`"${key}":`, `"${key}x":`));
    assert.ok(typo.includes(`"${key}"`) && !typo.split("isn't one of")[1].includes(`"${was}"`), typo);
  }
  for (const key of ["landing", "endRingAt"]) assert.equal(says(now.replace('"cp": 3,', `"cp": 3, "${key}": [1, 2, 3],`)), `Checkpoint 3 is the finish, which has no "${key}"`);
});

test("a change says where a checkpoint's end ring is, on the next checkpoint or not, in Discord like on the page", () => {
  const own = everyName(), none = own.replace(/\n *"endRingAt": .*/, ""), moved = own.replace('"endRingAt": [5, 1, 2]', '"endRingAt": [6, 1, 2]');
  const says = (was, now) => cpsInWords(textChanges(was, now).cps);
  const page = JSON.parse(readFileSync(new URL("../../locales/en.json", import.meta.url), "utf8"));
  for (const [was, now, how, words] of [[none, own, "Added", "end ring no longer on the next CP"], [own, none, "Removed", "end ring now on the next CP"], [own, moved, "Moved", "end ring moved"]]) {
    assert.deepEqual(says(was, now), [`CP 0: ${words}`]);
    assert.equal(page[`sc.step.landing${how}`], words);
  }
  // One that's the finish now has no end ring to say it about
  const list = (...cps) => JSON.stringify({ courseDataVersion: 1, checkpoints: cps }), cp = (x, more) => ({ at: [x, 0, 0], grapples: 1, piledriver: true, ...more });
  assert.deepEqual(says(list(cp(0), cp(9, { endRingAt: [15, 0, 0] }), { at: [20, 0, 0] }), list(cp(0), { at: [9, 0, 0] })), ["- CP 2"]);
});

test("words are read in any case, and a wrong one says what it should be", () => {
  const read = (cp, last = "") => I.readCourseData(NUMBERS.replace(/\{ "cp": 0,.*\},\n/, `{ "at": [0, 1, 2]${cp} },\n`).replace('"colors": [2, 0]', last || '"ringSize": 2')).cps;
  const all = ', "grapples": "unlimited", "cooldown": 2, "piledriver": false, "freewalk": "FIREBALL", "bhops": "unlimited", "colors": { "endRing": "color cycle", "lightShaft": 13 }';
  const [first] = read(all);
  assert.deepEqual([first.abilities, first.rules, first.colors], [[23, 0, 0], 54, [0, 17, 14]]);
  assert.deepEqual(read(all, '"grapples": 2, "piledriver": true, "freewalk": "On"').at(-1).abilities, [2, 0, 1]);
  const ok = ', "grapples": 1, "piledriver": true';
  for (const [cp, says, last] of [
    ["", /^Checkpoint 0 needs "grapples", from 0 to 5, or "Unlimited"$/], [', "grapples": 1', /needs "piledriver", true or false/],
    [', "grapples": 6, "piledriver": true', /"grapples" should be a whole number from 0 to 5, or "Unlimited"/], [', "grapples": 1, "piledriver": 1', /"piledriver" should be true or false/],
    [`${ok}, "cooldown": 6`, /"cooldown" should be a whole number from 0 to 5/], [`${ok}, "bhops": "lots"`, /"bhops" should be a whole number from 0 to 5, or "Unlimited"/],
    [`${ok}, "freewalk": "Yes"`, /"freewalk" should be "Off", "Grapple\/Fireball", "On", or "Fireball"$/], [`${ok}, "abilities": [7, 1]`, /both "abilities" and "grapples"/],
    [`${ok}, "rules": 2, "bhops": 2`, /both "rules" and "bhops"/], [`${ok}, "colors": { "ring": "Pink" }`, /"colors" "ring" should be a color, like "White" or "Rainbow"/],
    [`${ok}, "colors": { "lightShaft": "Rainbow" }`, /"lightShaft" should be a color, like "White" or "None"/], [`${ok}, "objects": [{ "kind": "Orb", "size": 1, "at": [1, 2, 3] }]`, /object 0's "kind" should be "Anti-Orb", "Grapple Orb", "Anti-Grapple Orb", or "Freewalk Cloud"$/],
    [`${ok}, "colors": [1]`, /"colors" should be like \{ "ring": "Red" \}/],
    [ok, /Checkpoint 3's "colors" has "endRing"/, '"colors": { "endRing": "Red" }'], [`${ok}, "grapple": 1`, /has "grapple", which isn't one of (?!.*"(abilities|rules|bot)")/],
  ]) assert.throws(() => read(cp, last), (e) => says.test(e.detail) || assert.fail(`${cp}: ${e.detail}`));
  // Three numbers for abilities, from before 2026-12-26
  assert.deepEqual(read(', "abilities": [7, 0, 1]')[0].abilities, [7, 0, 1]);
  assert.throws(() => read(', "abilities": [7]'), (e) => /2 numbers, like \[7, 1\]/.test(e.detail));
});

test("the log of a WIP course's change reads the words like the numbers, and leaves out the site's own comments", () => {
  const words = I.numberCps(NUMBERS), none = textChanges(NUMBERS, words);
  assert.deepEqual([none.settings, none.cps, none.notes], [[], { gone: [], added: [], changed: [] }, null]);
  assert.deepEqual(textChanges(NUMBERS, I.withoutNotes(words)).notes, null);
  assert.deepEqual(textChanges(words, I.withoutNotes(NUMBERS)).notes, null);
  const more = words.replace('"grapples": 1', '"grapples": "Unlimited", "grappleCooldown": 0').replace('"freewalk": "Grapple/Fireball",\n      "colors": { "ring": "Red"', '"freewalk": "On", "bhops": 3,\n      "colors": { "ring": "Blue"').replace('"antiOrbs"', '"grappleOrbs"')
    .replace('"lightShaft": "None" },\n  //', '"lightShaft": "Black" }, // mine\n  //');
  const { settings, cps, notes } = textChanges(NUMBERS, more);
  assert.deepEqual(settings, [["lightShaftColor", 15, 14]]);
  assert.deepEqual(cps.changed, [[["0"], [["grapples", 41, 7], ["ringColor", 11, 7], ["freewalk", 2, 4], ["bhops", 1, 3]]], [["1"], [["objects", 0, 1, "Removed"], ["objects", 10, 1, "Added"]]]]);
  assert.deepEqual(notes, [[], ["mine"]]);
});

test("the course's number is courseId, and older copies that call it course still work", () => {
  assert.match(text, /"courseId": 3,/);
  const older = text.replace('"courseId": 3', '"course": 3');
  assert.notEqual(older, text);
  assert.equal(I.readCourseData(older).courseId, 3);
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
});

test("the format's version is courseDataVersion, and older copies that call it ballkourCourse still work", () => {
  assert.match(text, /^\{\n  "courseDataVersion": 2,\n/);
  const old = (t) => t.replace('"courseDataVersion": 2', '"ballkourCourse": 1').replace(', "grappleCooldown": 0', "");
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
  for (const wrong of [text.replace('"courseDataVersion": 2', '"courseDataVersion": 3'), old(text).replace('"ballkourCourse": 1', '"ballkourCourse": 3')])
    assert.throws(() => I.readCourseData(wrong), (e) => e.detail === '"courseDataVersion" should be 2');
  for (const gone of [text.replace('"courseDataVersion": 2,', ""), text.replace('"courseDataVersion"', '""')]) {
    assert.ok(I.isCourseData(gone));
    assert.throws(() => I.latestExport(gone), (e) => e.detail === 'The course data needs "courseDataVersion": 2');
  }
});

// Until 2026-12-30, in the format's version 1, a checkpoint with no "grappleCooldown" had none. Now it has 5 s.
const cooldowns = (version, ...said) => `{\n  "courseDataVersion": ${version},\n  "checkpoints": [\n${said.map((s, i) => `    {\n      "at": [${i * 9}, 0, 0],\n      ${s},\n      "piledriver": true\n    },\n`).join("")}    { "at": [99, 0, 0] }\n  ]\n}\n`;
const read = (t) => I.readCourseData(t).cps.slice(0, -1).map((cp) => cp.abilities[0]);
const waits = (t) => [...t.matchAll(/"grapples": .*?(?=,\s+"piledriver")/g)].map(([m]) => m);

test("a cooldown that's left out is 5 s and none is 0, with 0 grapples too", () => {
  const said = ['"grapples": 1', '"grapples": "Unlimited"', '"grapples": 1, "grappleCooldown": 0', '"grapples": 1, "grappleCooldown": 2', '"grapples": 0', '"grapples": 0, "grappleCooldown": 0'];
  const now = cooldowns(2, ...said), numbers = [41, 47, 1, 17, 40, 0];
  assert.deepEqual(read(now), numbers);
  // It's written the same way, and one of 5 that's typed stays
  assert.deepEqual(waits(I.courseData(I.readCourseData(now))), said);
  assert.deepEqual(waits(I.numberCps(cooldowns(2, '"grapples": 1, "grappleCooldown": 5'))), ['"grapples": 1, "grappleCooldown": 5']);
  // Every number the game can have comes back as it was
  for (const count of [0, 1, 2, 3, 4, 5, 7]) for (let s = 0; s <= 5; s++) {
    const ex = I.readCourseData(now);
    ex.cps[0].abilities = [count + 8 * s, 0, 1];
    assert.equal(read(I.courseData(ex))[0], count + 8 * s);
  }
});

test("older text with no cooldown still has none, says so once it's updated, and that's no change to the course", () => {
  const was = cooldowns(1, '"grapples": 1', '"grapples": "Unlimited"', '"grapples": 1, "grappleCooldown": 5', '"grapples": 2, "cooldown": 5', '"grapples": 1, "grappleCooldown": 2', '"grapples": 0', '"grapples": 0, "grappleCooldown": 5', '"abilities": [41, 1]', '"abilities": [1, 1]')
    .replace(/("abilities": .*),\n +"piledriver": true/g, "$1");
  const numbers = [1, 7, 41, 42, 17, 0, 40, 41, 1];
  for (const old of [was, oneLine(was), was.replace(/\n/g, "\r\n"), was.replace('"courseDataVersion"', '"ballkourCourse"')]) {
    const now = I.numberCps(old);
    assert.deepEqual([read(old), read(now)], [numbers, numbers]);
    assert.deepEqual(waits(now.replace(/\r/g, "")), ['"grapples": 1, "grappleCooldown": 0', '"grapples": "Unlimited", "grappleCooldown": 0', '"grapples": 1', '"grapples": 2', '"grapples": 1, "grappleCooldown": 2', '"grapples": 0, "grappleCooldown": 0', '"grapples": 0', '"grapples": 1', '"grapples": 1, "grappleCooldown": 0']);
    assert.deepEqual([I.isOldFormat(old), I.isOldFormat(now), I.numberCps(now), I.layoutKey(now)], [true, false, now, I.layoutKey(old)]);
    assert.deepEqual(textChanges(old, now).cps, { gone: [], added: [], changed: [] });
  }
  // Comments around it stay
  const noted = I.numberCps(cooldowns(1, '"grapples": 1 /* one */', '"grapples": 1, /* why */ "grappleCooldown": 5'));
  assert.deepEqual([waits(noted), read(noted)], [['"grapples": 1, "grappleCooldown": 0 /* one */', '"grapples": 1, /* why */ "grappleCooldown": 5'], [1, 41]]);
  // The site's comment about it is the new one, and nobody's in the DM about a change
  const old = I.courseData(I.readCourseData(was)).replace("0 to 5, left out for 5", "1 to 5, left out for none");
  assert.match(I.numberCps(old), /\/\/ grappleCooldown: seconds between grapples, 0 to 5, left out for 5\n/);
  assert.equal(textChanges(old, I.numberCps(old)).notes, null);
  // A real change from older text to new is said
  assert.deepEqual(textChanges(was, I.numberCps(was).replace('"grapples": 1, "grappleCooldown": 0', '"grapples": 1')).cps.changed, [[["0"], [["grappleCooldown", 0, 5]]]]);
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
  assert.match(text, /\n    \{\n      "cp": 0, "at": \[0, 1, 2\],\n/);
  assert.match(text, /\n    \{\n      "cp": 1, "at": \[10, 1, 2\]\n    \}\n/);
  const older = oneLine(text).replace(/\{ "cp": \d+, "at"/g, '{ "at"');
  assert.notEqual(older, oneLine(text));
  assert.deepEqual(I.readCourseData(older), I.readCourseData(text));
  assert.equal(I.numberCps(older), text);
  assert.equal(I.numberCps(text), text);
});

test("the numbers are put right after a line's added, with the comments and the hints' numbers as they were", () => {
  const more = text.replace('    {\n      "cp": 0,', '    { "cp": 0, "at": [5, 5, 5], "grapples": "Unlimited", "piledriver": true }, // new { "cp": 9 }\n    { /* old */ "cp": 0,')
    .replace('"hintEffects": []', '"hintEffects": [{ "cp": 0, "points": [[0, 1, 2], [3, 1, 2]], "times": [0, 1] }]');
  const right = I.numberCps(more);
  assert.equal(right, more.replace('"cp": 1, "at": [10', '"cp": 2, "at": [10').replace('/* old */ "cp": 0', '/* old */ "cp": 1'));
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
  assert.deepEqual(body.steps.undo, { at: "2", settings: [], cps: { gone: [], added: ["1"], changed: [[["2"], [["objects", 12, 1, "Added"], ["objects", 12, 1, "Moved"]]], [["3"], [["moved"]]]] }, hints: { gone: [], added: [], changed: ["4"] } });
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
  assert.deepEqual((await said(orbs([1, 5], [1, 20]), orbs([1.45, 5], [1, 23], [1, 90]), 1)).cps.changed, [[["1"], [["objects", 12, 1, "Added"], ["objects", 12, 1, "Resized"], ["objects", 12, 1, "Moved"]]]]);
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

test("an action with no anchor says null, never [0, 0, 0], wherever its hint came from", () => {
  const hinted = (anchor) => log.replace("[00:01:00] editor export last", ["start 2", "points 0.00 (0.00, 1.00, 2.00) 1.00 (3.00, 1.00, 2.00)", `action (0.10, 0.35, 4.00) ${anchor}`, "action (0.40, 0.90, 1.00) (5.00, 0.00, 0.00)", "end"]
    .map((l) => `[00:01:00] editor export hint 0 ${l}\n`).join("") + "[00:01:00] editor export last");
  const none = hinted("0"), zeros = hinted("(0.00, 0.00, 0.00)");
  const now = I.courseData(I.parseExport(I.latestExport(none)));
  assert.match(now, /\n {6}"anchors": \[null, \[5, 0, 0\]\]\n/);
  assert.equal(I.courseData(I.parseExport(I.latestExport(zeros))), now);
  // Text from before
  const old = now.replace("[null, [5, 0, 0]]", "[[0, 0, 0], [5, 0, 0]]");
  assert.notEqual(old, now);
  assert.deepEqual(I.readCourseData(old), I.readCourseData(now));
  assert.deepEqual([I.isOldFormat(old), I.numberCps(old), I.isOldFormat(now), I.layoutKey(old)], [true, now, false, I.layoutKey(now)]);
  assert.equal(I.numberCps(oneLine(old)), now);
  const noted = now.replace("[null, [5, 0, 0]]", "[[0, 0, 0], /* mine */ [5, 0, 0]]");
  assert.equal(I.numberCps(noted), noted);
  // Only that isn't a change to the hint, and a moved anchor is
  const raw = (text) => text.split("\n").map((l) => l.replace(/^\[[^\]]*\] /, "")).join("\n");
  assert.deepEqual(textChanges(old, now).hints, textChanges(now, now).hints);
  assert.deepEqual(layoutChanges(raw(zeros), raw(none)).hints, layoutChanges(raw(none), raw(none)).hints);
  assert.notDeepEqual(textChanges(old, now.replace("[5, 0, 0]", "[9, 0, 0]")).hints, textChanges(now, now).hints);
  assert.notDeepEqual(layoutChanges(raw(none), raw(none.replace("(5.00, 0.00, 0.00)", "(9.00, 0.00, 0.00)"))).hints, layoutChanges(raw(none), raw(none)).hints);
});

test("a hint just recorded and the keyframes the game logs for it are the same hint", () => {
  const at = (k) => [k / 10, [k, k < 10 ? 1 : 1 + (k - 10) / 2, 2]];
  const hinted = (points, action = "(0.10, 0.35, 4.00) 0") => log.replace("[00:01:00] editor export last", [`start ${points.length}`, ...points.map(([t, p]) => `point ${t.toFixed(2)} (${p.join(", ")})`), `action ${action}`, "end"]
    .map((l) => `[00:01:00] editor export hint 0 ${l}\n`).join("") + "[00:01:00] editor export last");
  const all = Array.from({ length: 21 }, (_, k) => at(k)), [points, times] = I.simplify(all.map(([, p]) => p), all.map(([t]) => t));
  assert.ok(times.length < all.length);
  const kept = times.map((t, i) => [t, points[i]]), moved = kept.map(([t, p], i) => [t, i === 1 ? [p[0], p[1] + 3, p[2]] : p]);
  const data = (text) => I.courseData(I.parseExport(I.latestExport(text))), raw = (text) => text.split("\n").map((l) => l.replace(/^\[[^\]]*\] /, "")).join("\n");
  const changed = (was, now) => [textChanges(data(was), data(now)).hints.changed, layoutChanges(raw(was), raw(now)).hints.changed, I.layoutKey(data(was)) !== I.layoutKey(data(now))];
  assert.deepEqual(changed(hinted(all), hinted(kept)), [[], [], false]);
  assert.deepEqual(changed(hinted(kept), hinted(all)), [[], [], false]);
  // Another route, other buttons, or one cut short is a change
  assert.deepEqual(changed(hinted(all), hinted(moved)), [["0"], ["0"], true]);
  assert.deepEqual(changed(hinted(all), hinted(kept, "(0.10, 0.60, 4.00) 0")), [["0"], ["0"], true]);
  assert.deepEqual(changed(hinted(all), hinted(all.slice(0, 15))), [["0"], ["0"], true]);
});
