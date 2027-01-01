// Bounce pads, boop-practice bots, and shield bounces are gone from the game (2026-12-20), so the course importer
// (course-maker/import.js) leaves an older log's, or older course data's, out, as the game's tools/course_import.py does
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
const log = [
  "start 1 (2.50, 1.00, 2.50) (0.00, 16.00, 13.00) 0", "course -1 Old", "author A", "map Rialto", "team 1", "point 0",
  "cp 0 (0.00, 1.00, 2.00) (7.00, 1.00, 1.00) 2.50 2.50 (10.00, 1.00, 2.00) 0 (0.00, 0.00, 0.00)",
  "object 0 9 2.00 15.00 (6.00, 3.00, 2.00)", "object 0 10 1.50 1.50 (7.00, 3.00, 2.00)", "bot 0 (8.00, 3.00, 2.00)",
  "last (10.00, 1.00, 2.00) 2.50 (0.00, 0.00, 0.00) (7.00, 1.00, 1.00) 0", "end 0",
].map((l) => `[00:01:00] editor export ${l}`).join("\n");

test("an older log keeps its grapple orb, without its bounce pad, bot, and shield bounces", () => {
  const ex = I.parseExport(I.latestExport(log));
  assert.deepEqual(ex.cps.map((cp) => cp.abilities), [[7, 0, 1], [7, 0, 1]]);
  assert.deepEqual(ex.cps[0].objects.map(([kind]) => kind), [10]);
  const { files } = I.courseFiles(log);
  assert.match(files["checkpoints.opy"], /vect\(0, 1\.5, 4\.3\), vect\(7, 3, 2\)\n/);
  assert.doesNotMatch(files["old.opy"], /BOTS|spawnMoreDummyBots/);
});

test("older course data with them can still be pasted", () => {
  const ex = I.parseExport(I.latestExport(log)), data = JSON.parse(I.withoutNotes(I.courseData(ex)));
  const { grapples, grappleCooldown, piledriver, ...first } = data.checkpoints[0];
  assert.deepEqual([grapples, grappleCooldown, piledriver], ["Unlimited", 0, true]);
  data.checkpoints[0] = { ...first, bot: [8, 3, 2], abilities: [7, 1, 1] };
  data.checkpoints[0].objects = [{ kind: 9, size: 2, at: [6, 3, 2], value: 15 }];
  assert.equal(I.courseData(I.readCourseData(JSON.stringify(data))), I.courseData(ex));
});
