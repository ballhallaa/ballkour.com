// How many of each kind of object a course has (course-maker/import.js objectCounts), as the course maker and Submit your
// course show it: goal orbs first, then the course maker's order, without kinds that are gone from the game
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const I = createRequire(import.meta.url)("../../course-maker/import.js");

test("objects are counted by kind, goal orbs included", () => {
  const cps = [
    { orbs: [[[0, 1, 2], 0], [[3, 4, 5], 0]], objects: [[0, 1, [0, 0, 0], 1], [13, 1, [0, 0, 0], 1]] },
    { orbs: [[[6, 7, 8], 2]], objects: [[10, 1, [0, 0, 0], 1], [11, 1, [0, 0, 0], 1], [0, 1, [0, 0, 0], 1], [4, 1, [0, 0, 0], 1]] },
  ];
  assert.deepEqual(I.objectCounts({ cps }), [
    ["ed.objGoalOrb", 3], ["ed.objAntiOrb", 2], ["ed.objGrapple", 1], ["ed.objAntiGrapple", 1], ["ed.objFreewalkCloud", 1],
  ]);
});
