// The course maker's log since 2026-12-29 has no numbers nothing uses: a CP's line has (grapples, piledriver, rules) together, the
// last one's ring color is on its own, and an object has its size once. course-maker/import.js reads both, and gives the lines
// of the older one for either, as the Worker tells whether a course has changed by its lines.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
const log = (lines) => lines.map((l, i) => `[00:00:${String(i).padStart(2, "0")}] editor ${l}`).join("\n");
const course = (cp0, orbs, cp1, last) => ["cleared none", "export start 2 (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0", "export course -1 A", "export author A", "export map Rialto", "export mode Skirmish", "export team 1", "export point 0", "export lobby 0 0 0",
  cp0, ...orbs, "export hint 0 none", cp1, "export hint 1 none", last, "export end 0"];
const OLD = course("export cp 0 (0.00, 1.00, -2.00) (41.00, 0.00, 1.00) 1.10 2.85 (10.00, 1.00, 2.00) 2 (12.00, 0.00, 16.00)",
  ["export object 0 12 0.40 0.40 (1.00, 2.00, 3.00)", "export object 0 0 7 7 (45.73, 8.12, -67.86)", "export object 0 13 2.10 2.10 (4.00, 5.00, 6.00)"],
  "export cp 1 (10.00, 1.00, 2.00) (7.00, 0.00, 0.00) 2.85 2.50 (21.00, 1.00, 2.00) 56 (0.00, 0.00, 0.00)",
  "export last (20.00, 1.00, 2.00) 1.60 (3.00, 0.00, 0.00) (7.00, 0.00, 1.00) 58");
const NEW = course("export cp 0 (0.00, 1.00, -2.00) (41.00, 1.00, 2.00) 1.10 2.85 (10.00, 1.00, 2.00) (12.00, 0.00, 16.00)",
  ["export object 0 12 0.40 (1.00, 2.00, 3.00)", "export object 0 0 7 (45.73, 8.12, -67.86)", "export object 0 13 2.10 (4.00, 5.00, 6.00)"],
  "export cp 1 (10.00, 1.00, 2.00) (7.00, 0.00, 56.00) 2.85 2.50 (21.00, 1.00, 2.00) (0.00, 0.00, 0.00)",
  "export last (20.00, 1.00, 2.00) 1.60 3 (7.00, 1.00, 58.00)");

test("the newer lines give the same course as the older ones, line for line", () => {
  const lines = I.latestExport(log(NEW)), ex = I.parseExport(lines);
  assert.deepEqual(lines, I.latestExport(log(OLD)));
  assert.deepEqual(ex.cps.map((cp) => [cp.abilities, cp.rules, cp.colors]), [[[41, 0, 1], 2, [12, 0, 16]], [[7, 0, 0], 56, [0, 0, 0]], [[7, 0, 1], 58, [3, 0]]]);
  assert.deepEqual(ex.cps[0].orbs, [[[1, 2, 3], 0.4]]);
  assert.deepEqual(ex.cps[0].objects, [[0, 7, [45.73, 8.12, -67.86], 7], [13, 2.1, [4, 5, 6], 2.1]]);
  assert.deepEqual([ex.cps[1].landing, ex.cps[2].size], [[21, 1, 2], 1.6]);
});

test("the finish's color as a word is the course's", () => {
  const lines = (color) => I.latestExport(log(NEW.map((l) => l.replace(" 1.60 3 ", ` 1.60 ${color} `))));
  for (const word of ["Null", "False"]) assert.deepEqual(lines(word), lines("0"));
  assert.notDeepEqual(lines("3"), lines("0"));
});

test("so do edits, with one that makes the finish a checkpoint, or a checkpoint the finish", () => {
  const defaults = (n) => `export defaults ${n} (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0`;
  const longer = (row, last) => ["export shift 3 1", defaults(3), row, "export hint 2 none", last];
  const added = [[OLD, longer("export cp 2 (20.00, 1.00, 2.00) (7.00, 0.00, 1.00) 1.60 2.50 (30.00, 1.00, 2.00) 58 (3.00, 0.00, 0.00)", "export last (30.00, 1.00, 2.00) 2.50 (0.00, 0.00, 0.00) (41.00, 0.00, 1.00) 0")],
    [NEW, longer("export cp 2 (20.00, 1.00, 2.00) (7.00, 1.00, 58.00) 1.60 2.50 (30.00, 1.00, 2.00) (3.00, 0.00, 0.00)", "export last (30.00, 1.00, 2.00) 2.50 0 (41.00, 1.00, 0.00)")]];
  const [a, b] = added.map(([all, edit]) => I.latestExport(log([...all, ...edit])));
  assert.equal(b.filter(([kind]) => kind === "cp").length, 3);
  assert.deepEqual(b, a);
  // Without lines of their own: the one before is the finish now, or the finish has a jump
  for (const edit of [["export shift 2 -1", defaults(1)], ["export shift 3 1", defaults(3), "export last (30.00, 1.00, 2.00) 2.50 0 (41.00, 1.00, 0.00)"]])
    assert.deepEqual(I.latestExport(log([...NEW, ...edit])), I.latestExport(log([...OLD, ...edit])));
});

test("which checkpoints were cleared is the same too", () => {
  const cleared = (all, orb) => I.clearedCps(log([...all, "cleared 0 0", "cleared 1 0", "export defaults 2 (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0", all.find((l) => l.startsWith("export cp 1")), orb]));
  assert.deepEqual(I.clearedCps(log([...NEW, "cleared 0 0"])), { of: 2, cleared: [0] });
  assert.deepEqual(cleared(NEW, "export object 1 0 1 (1.00, 2.00, 3.00)"), { of: 2, cleared: [0] });
  assert.deepEqual(cleared(OLD, "export object 1 0 1 1 (1.00, 2.00, 3.00)"), { of: 2, cleared: [0] });
});
