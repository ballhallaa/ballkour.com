// The game's one-letter log lines (game builds from 2026-12-31 on), read as the lines older builds logged (course-maker/import.js
// oldLines)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const REF = `#${"B".repeat(27)}`, DIGITS = "01".repeat(27);
const at = (n) => `${n}.25 (${n}.00, 1.05, -2.00)`, tight = (n) => `${n}.25 ${n},1.05,-2`;
const points = (from, to, f) => Array.from({ length: to - from }, (_, i) => f(from + i)).join(" ");
// Each older line, or lines, with what a new build logs for them
const BOTH = [
  ["editor cleared none", "x"],
  ["editor export start 2 (2.50, 1.00, 1.00) (0.00, 16.00, 13.00) 0", "s 2 2.50,1,1 0,16,13 0"],
  ["editor export course -1 c 3 (1.00) editor export cp 3", "n -1 c 3 (1.00) editor export cp 3"],
  [`editor maker ${DIGITS} Bob`, `m ${DIGITS} Bob`],
  ["editor maker - Ann", "m - Ann"],
  ["editor export map Hanamura", "@ Hanamura"],
  ["editor export mode Skirmish", "g Skirmish"],
  ["editor export team 2", "t 2"],
  ["editor export point 0", "p 0"],
  ["editor export lobby (1.00, 2.00, -3.50) 180 0.50", "l 1,2,-3.50 180 0.50"],
  ["editor export cp 0 (100.00, 1.05, -0.00) (7.00, 1.00, 0.00) 2.50 1 (2.00, 1.00, 2.00) (0.00, 0.00, 0.00)", "c 0 100,1.05,-0 7,1,0 2.50 1 2,1,2 0,0,0"],
  ["editor export object 0 12 1.05 (3.00, 3.00, 3.00)", "o 0 12 1.05 3,3,3"],
  [`editor export hint 0 start 12\neditor export hint 0 points 0 (0.00, 1.05, -2.00) ${points(1, 5, at)}\neditor export hint 0 points ${points(5, 10, at)}
editor export hint 0 points ${points(10, 12, at)}\neditor export hint 0 action (0.38, 0.63, 4.00) 0\neditor export hint 0 action (1.00, 2.00, 1.00) (5.00, 6.10, 7.00)
editor export hint 0 end`, `h 0 12 2 0 0,1.05,-2 ${points(1, 8, tight)}\nh ${points(8, 12, tight)} 0.38,0.63,4 0\nh 1,2,1 5,6.10,7`],
  ["editor export cp 1 (5.00, 1.00, 2.00) (7.00, 1.00, 0.00) 2 1 (2.00, 1.00, 2.00) (0.00, 0.00, 0.00)", "c 1 5,1,2 7,1,0 2 1 2,1,2 0,0,0"],
  [`editor export hint 1 start 2\neditor export hint 1 points 0 (1.00, 1.00, 1.00) 0.50 (2.00, 1.00, 1.00)
editor export hint 1 action (0.37, 0.62, 4.00) (0.00, 0.00, 0.00)\neditor export hint 1 action (0.70, 0.90, 3.00) 0
editor export hint 1 end`, "h 1 2 2 0 1,1,1 0.50 2,1,1 0.37,0.62,4 0,0,0 0.70,0.90,3 0"],
  ["editor export hint 1 none", "h 1 0"],
  ["editor export last (9.00, 1.00, 2.00) 2 0 (0.00, 0.00, 0.00)", "f 9,1,2 2 0 0,0,0"],
  ["editor export end 0", "e 0"],
  ["editor cleared 0 False", "x 0"],
  ["editor cleared 1 False", "x 1"],
  ["editor export shift 1 1", "+ 1"],
  ["editor export shift 1 -1", "- 1"],
  ["editor export defaults 2 (2.50, 1.00, 1.00) (0.00, 16.00, 13.00) 0", "d 2 2.50,1,1 0,16,13 0"],
];
const timed = (lines) => lines.map((l) => `[00:00:01] ${l}`);
const old = BOTH.flatMap(([l]) => l.split("\n")), short = BOTH.flatMap(([, l]) => l.split("\n"));

test("each line is the older one to the letter", () => {
  assert.deepEqual(I.oldLines(short), old);
  assert.deepEqual(I.oldLines(timed(short)), timed(old));
  assert.deepEqual(I.oldLines(old), old);
});

test("a course's log reads the same", () => {
  const was = timed(old).join("\r\n");
  assert.ok(I.latestExport(was));
  for (const text of [timed(short).join("\r\n"), short.join("\n"), timed(short).reverse().join("\n")]) {
    assert.deepEqual(I.latestExport(text), I.latestExport(was));
    assert.deepEqual(I.clearedCps(text), I.clearedCps(was));
    assert.deepEqual(I.loggedMakers(text), [{ id: REF, name: "Bob" }]);
  }
  assert.deepEqual(I.clearedCps(short.join("\n")), { of: 2, cleared: [0, 1] });
  const ex = I.parseExport(I.latestExport(short.join("\n")));
  assert.deepEqual([ex.name, ex.author, ex.team, ex.hints.length, ex.hints[0][1].length], ["c 3 (1.00) editor export cp 3", "Bob & Ann", 2, 1, 12]);
});

test("a makers' line from an older code in a new log still counts", () => {
  const mixed = short.map((l) => (l.startsWith("m ") ? `editor maker ${l.slice(2)}` : l));
  assert.deepEqual(I.latestExport(mixed.join("\n")), I.latestExport(old.join("\n")));
});

test("a hint that was cut off isn't read, and the next one is", () => {
  const cut = I.oldLines(["h 3 2 0 0 1,1,1", "h 4 2 0 0 1,1,1 0.50 2,1,1"]);
  assert.deepEqual(cut, ["editor export hint 3 start 2", "editor export hint 4 start 2", "editor export hint 4 points 0 (1.00, 1.00, 1.00) 0.50 (2.00, 1.00, 1.00)",
    "editor export hint 4 end"]);
  assert.deepEqual(I.oldLines(["h 3 2 0 0 1,1,1 0.5", "h 0.50 2,1,1"]), ["editor export hint 3 start 2", "h 0.50 2,1,1"]);
});

test("the lobby finder's line reads the same, and isn't the course's own lobby line", () => {
  const was = "[00:01:00] editor lobby 6 (1.00, 2.00, 3.00) 90 10.50 Rialto";
  assert.ok(I.latestLobby(was));
  assert.deepEqual(I.latestLobby("[00:01:00] l 6 (1.00, 2.00, 3.00) 90 10.50 Rialto"), I.latestLobby(was));
  assert.equal(I.latestLobby(timed(short).join("\n")), null);
});

test("the lobby finder's n and l lines read as its one line did", () => {
  const was = ["[00:00:00] Welcome to Ballkour's course 6 (Rialto)! Code: ballkour.com/source-code", "[00:00:06] editor lobby 6 0 180 0 Rialto", "[00:01:00] editor lobby 6 (1.00, 2.50, -3.00) 90 10.50 Rialto"];
  const now = [was[0], "[00:00:06] n 6 Rialto", "[00:00:06] l 0 180 0", "[00:01:00] l 1,2.50,-3 90 10.50"];
  assert.deepEqual(I.oldLines(now), was);
  const lobby = { courseId: 6, spot: [1, 2.5, -3], angle: 90, tilt: 10.5, name: "Rialto" };
  assert.deepEqual(I.latestLobby(now.join("\n")), lobby);
  // Copied with the newest lines first
  assert.deepEqual(I.latestLobby(now.slice().reverse().join("\n")), lobby);
  // A course that isn't published, with spaces in its name, and the lobby put back
  assert.deepEqual(I.latestLobby("[00:00:06] n -1 My 2 0 1 Course\n[00:00:06] l 1,2,3 4 5\n[00:00:09] l 0 0 0"), { courseId: -1, spot: null, angle: 0, tilt: 0, name: "My 2 0 1 Course" });
  // Without the course's line there's no telling whose lobby it is
  assert.equal(I.latestLobby("[00:01:00] l 1,2,3 4 5"), null);
  assert.equal(I.latestExport(now.join("\n")), null);
});

test("the course maker's log and the lobby finder's, one after the other, read as each does alone", () => {
  // The first line games log now, and the one from before January 2027
  for (const first of ["ballkour.com/source-code", "Welcome to Rialto! Code: ballkour.com/source-code"]) {
    const maker = timed(short), finder = [`[00:00:00] ${first}`, "[00:00:06] n -1 Rialto", "[00:00:06] l 0 0 0", "[00:01:00] l 7,8,9 90 10"];
    for (const both of [[...maker, ...finder], [...finder, ...maker]]) {
      for (const lines of [both, both.slice().reverse()]) {
        assert.deepEqual(I.latestExport(lines.join("\n")), I.latestExport(maker.join("\n")));
        assert.deepEqual(I.latestLobby(lines.join("\n")), { courseId: -1, spot: [7, 8, 9], angle: 90, tilt: 10, name: "Rialto" });
      }
    }
  }
});

test("a log's first line starts a new log, so an s cut off before it doesn't change what comes after", () => {
  for (const first of ["ballkour.com/source-code", "Welcome to Rialto! Code: ballkour.com/source-code"]) {
    const log = ["[00:09:00] s 1 2.50,1,2.50 0,16,13 0", `[00:00:00] ${first}`, "[00:00:06] n 6 Rialto", "[00:00:06] l 1,2,3 4 5"];
    assert.equal(I.latestLobby(log.join("\n")).courseId, 6);
  }
});

test("makers are read from a code's strings too", () => {
  assert.deepEqual(I.loggedMakers(`Array(Custom String("m ${DIGITS} Bob"), Custom String("m - Ann"))`), [{ id: REF, name: "Bob" }]);
});

test("a letter only counts at the start of a line, with what goes after it", () => {
  const other = ["Someone says c 0 1,2,3", "c 0 hello", "SPIN t 4", "h 0 1,1,1", "h 1,2,3 0", "a 1,2,3 0", "h", "+ one", "", "[00:00:01] ring 2.50"];
  assert.deepEqual(I.oldLines(other), other);
});
