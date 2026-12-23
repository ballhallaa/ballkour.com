// Linking someone's legacy runs doesn't put their Discord ID in the public repo's history.
import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY, MOD, PLAYER, makeSite } from "./harness.mjs";

test("no commit for a claim names a Discord ID", async () => {
  const site = makeSite({ env: { DATA_REFS: "on", REF_SECRET: "another secret" }, files: { [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "OLDNAME", time: "4:30.--", mistakes: 3 }], boards: [] } } } });
  await site.post("/api/claim", PLAYER, { name: "OLDNAME" });
  assert.equal((await site.post("/api/claim/review", MOD, { name: "OLDNAME", discord: PLAYER.id, approve: true })).status, 200);
  assert.equal(site.commits.length, 3);
  for (const c of site.commits) assert.ok(!/\d{17}/.test(c.message), c.message);
});
