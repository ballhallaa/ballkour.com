// A log with a line that's cut off or changed is said to be, by its line, not read without what was on it (course-maker/import.js
// latestExport)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const WHOLE = ["x", "s 2 2.50,1,1 0,16,13 0", "n -1 A", "m - Ann", "@ Rialto", "g Skirmish", "t 1", "p 0", "l 0 0 0",
  "c 0 1,1,2 7,1,0 2.50 1 2,1,2 0,0,0", "o 0 12 1.05 3,3,3", "h 0 2 1 0 0,1,-2 0.50 1,1,-2 0.38,0.63,4 0",
  "c 1 5,1,2 7,1,0 2 1 9,1,2 0,0,0", "h 1 0", "f 9,1,2 2 0 0,0,0", "e 0"];
const EDIT = ["x 1", "d 2 2.50,1,1 0,16,13 0", "c 1 5,1,3 7,1,0 2 1 9,1,2 0,0,0", "h 1 3 1 0 5,1,3 0.50 6,1,2", "h 0.90 9,1,2 0.38,0.63,4 0"];
const LOG = ["Welcome to Ballkour", ...WHOLE, ...EDIT].map((l) => `[00:09:13] ${l}`);
const read = (lines) => { try { return I.latestExport(lines.join("\n")); } catch (e) { return [e.message, e.line, e.lobby]; } };
// The log with line n (from 1) as text
const withLine = (n, text) => LOG.map((l, i) => (i === n - 1 ? text : l));

test("a whole log reads, either way round", () => {
  assert.equal(read(LOG)[0][0], "start");
  assert.deepEqual(read([...LOG].reverse()), read(LOG));
});

test("a cut or changed line is said, by its place in the log", () => {
  const cut = (n, text) => assert.deepEqual(read(withLine(n, text)), ["export-broken", n, false], text);
  cut(21, "[00:09:12,9.05,12.84 1.23 19.90,8.82,13.47 0.42,0.67,4 0"); // the one from the report (2027-01-01)
  cut(21, "9.05,12.84 1.23 19.90,8.82,13.47 0.42,0.67,4 0");
  for (const time of ["[", "[0", "[00:09:1", "[00:09:13", "[00:09:13]", "[00:09:13] "]) cut(21, time);
  cut(20, "[00:09:13] c 1 5,1,3 7,1,0 2 1 9,1");
  cut(21, "[00:09:13] h 1 3 1 0 5,1,3 0.5");
  cut(12, "[00:09:13] o 0 12 1.05");
  cut(19, "[00:09:13] d 2 2.50");
  cut(11, "[00:09:13] c 0 1,1,2 7,1,0 2.50 1 2,1,2");
});

test("a log cut in its last line's time is too, with everything before it whole", () => {
  for (const time of ["[", "[00:09:1", "[00:09:13]", "[00:09:13] "]) assert.deepEqual(read([...LOG.slice(0, 19), time]), ["export-broken", 20, false], time);
});

test("so is a hint that ends too soon, at its last line", () => {
  assert.deepEqual(read(LOG.slice(0, -1)), ["export-broken", 21, false]);
  assert.deepEqual(read([...LOG.slice(0, -1), "[00:09:14] h 0 0", "[00:09:14] x 0"]), ["export-broken", 21, false]);
});

test("newest first, it's still the line's place as it came", () => {
  const back = LOG.slice(0, -2).concat("[00:09:13] o 1 12 1").reverse();
  assert.deepEqual(read(back), ["export-broken", 1, false]);
});

test("lines that aren't the game's, or came before the newest whole course, don't matter", () => {
  const same = JSON.stringify(read(LOG));
  const more = [...LOG];
  more.splice(19, 0, "[00:09:13] q 1,2", "[00:09:13] someone said hi", "", "Log copied 2027-01-01");
  assert.equal(JSON.stringify(read(more)), same);
  assert.equal(JSON.stringify(read(["[00:00:01] c 0 1,1", "[00:00:0", ...LOG])), same);
  for (const text of ["hello", "- 5 apples", "h hello", "1,2 3,4"]) assert.equal(I.latestExport(text), null);
});

test("without a whole course, a broken line is why, in a lobby finder's log too", () => {
  assert.deepEqual(read(withLine(3, "[00:09:13] s 2 2.50,1")), ["export-broken", 3, true]);
  const lobby = ["[00:00:01] n 5 A", "[00:00:02] l 1,2,3 90 10"];
  assert.equal(read(lobby), null);
  assert.deepEqual(read([...lobby, "[00:00:09] l 4,5"]), ["export-broken", 3, true]);
});
