// Courses go up to number 999, and every one of them takes runs.
import test from "node:test";
import assert from "node:assert/strict";
import { PLAYER, RUNS, makeSite } from "./harness.mjs";

test("a run on course 100 goes in", async () => {
  const site = makeSite();
  const { status } = await site.post("/api/submit", PLAYER, { course: 100, name: "Player", time: "3:00.00", mistakes: 2, video: "https://youtu.be/bbbbbbbbbbb" });
  assert.equal(status, 200);
  assert.equal(site.read(RUNS).pending[100].length, 1);
});
