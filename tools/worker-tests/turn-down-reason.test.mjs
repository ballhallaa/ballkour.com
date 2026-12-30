// Turning down a run or a claim needs a reason, which its player sees.
import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY, MOD, OTHER, PLAYER, RUNS, makeSite, run } from "./harness.mjs";

const VIDEO = "https://youtu.be/bbbbbbbbbbb";
const make = () => makeSite({
  files: {
    [RUNS]: { runs: {}, pending: { 1: [run(PLAYER, "3:00.00", 5)] }, lastId: 6 },
    [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "OLDNAME", time: "4:30.--", mistakes: 3 }], boards: [] } },
  },
  env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null },
});
const said = (site, channel) => site.posts.filter((p) => p.channel === channel).at(-1).embeds[0];
const BAD = [undefined, "", "  \n ", "x".repeat(301)];

test("a run isn't turned down without a reason, and approving one needs none", async () => {
  const site = make(), check = (more) => site.post("/api/review", MOD, { course: 1, id: "5", ...more }).then((r) => [r.status, r.body.error]);
  for (const reason of BAD) assert.deepEqual(await check({ approve: false, reason }), [400, "reason"]);
  assert.equal(site.read(RUNS).pending[1].length, 1);
  assert.equal(site.posts.length, 0);
  assert.deepEqual(await check({ approve: true, reason: "Ignored" }), [200, undefined]);
  assert.equal(site.read(RUNS).runs[1][0].reason, undefined);
});

test("the reason is kept with the run, and its player gets it in the ping", async () => {
  const site = make();
  assert.equal((await site.post("/api/review", MOD, { course: 1, id: "5", approve: false, reason: "The  *video*\nis cut" })).status, 200);
  assert.equal(site.read(RUNS).declined[1][0].reason, "The *video* is cut");
  for (const channel of ["verifications", "log"]) assert.match(said(site, channel).description, /\n\n\*\*Why\*\*\n> The \\\*video\\\* is cut\n\nYou can send it again/);
});

test("the run's own post says why too", async () => {
  const site = make();
  await site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "2:50.00", mistakes: 0, video: VIDEO });
  const id = site.read(RUNS).pending[1].at(-1).id;
  await site.post("/api/review", MOD, { course: 1, id, approve: false, reason: "Video is cut" });
  const changed = site.edits.filter((e) => /^~~/.test(e.embeds?.[0]?.title || ""));
  assert.ok(changed.length);
  assert.ok(changed.every((e) => /\*\*Why\*\*\n> Video is cut/.test(e.embeds[0].description)));
});

test("a claim isn't turned down without a reason either, and its ping has it", async () => {
  const site = make(), check = (reason) => site.post("/api/claim/review", MOD, { name: "OLDNAME", discord: OTHER.id, approve: false, reason }).then((r) => [r.status, r.body.error]);
  await site.post("/api/claim", OTHER, { name: "OLDNAME" });
  for (const reason of BAD) assert.deepEqual(await check(reason), [400, "reason"]);
  assert.equal(site.read(RUNS).claims[0].status, "pending");
  assert.deepEqual(await check("No proof"), [200, undefined]);
  assert.deepEqual([site.read(RUNS).claims[0].status, site.read(RUNS).claims[0].reason], ["declined", "No proof"]);
  assert.match(said(site, "verifications").description, /\*\*Why\*\*\n> No proof\n\nIf they are/);
});
