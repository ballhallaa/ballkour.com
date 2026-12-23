// Players taking back and fixing their own runs, and moderators taking runs off.
import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY, MOD, OTHER, PLAYER, RUNS, SITE, makeSite, run } from "./harness.mjs";

const BOARD = "leaderboards/1-remake.opy";
const opy = `#!mainFile "../src/courses/1-remake/1-remake.opy"

rule "Leaderboard":
    @Condition isEditorOn == false
    lb = []
    lb[1] = "PLAYER, 3:00.00, 0"  # discord: ${PLAYER.id}
    lb[2] = "OTHER, 3:10.00, 0"  # discord: ${OTHER.id}
    assistedLb = []


def loadRunInfo():
    @Name "Leaderboard Run Info"

    lbRunInfo(1, "2026-06-02", "youtu.be/aaaaaaaaaaa")
    lbRunInfo(2, "2026-06-02", "youtu.be/aaaaaaaaaaa")
`;
const site2 = (more = {}) => makeSite({ files: { [BOARD]: opy, [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, lastId: 6 }, ...more } });
const at = { course: 1, id: "5" };
const ids = (site, group) => (site.read(RUNS)[group][1] || []).map((r) => r.id);

test("a player takes their own run back, off the in-game board too, and puts it back", async () => {
  const site = site2();
  assert.deepEqual((await site.post("/api/run/remove", OTHER, at)).body, { error: "bad" });
  assert.equal((await site.post("/api/run/remove", null, at)).status, 401);
  const { status, body } = await site.post("/api/run/remove", PLAYER, at);
  assert.equal(status, 200);
  assert.equal(body.run.takenBack, true);
  assert.deepEqual([ids(site, "runs"), ids(site, "removed")], [["6"], ["5"]]);
  const board = site.read(BOARD);
  assert.match(board, /lb\[1\] = "OTHER, 3:10\.00, 0" {2}# discord/);
  assert.ok(!board.includes("lb[2]") && !board.includes("PLAYER") && !board.includes("lbRunInfo(2"));
  assert.deepEqual((await site.post("/api/run/remove", PLAYER, at)).body, { error: "gone" });
  assert.deepEqual((await site.post("/api/run/restore", OTHER, at)).body, { error: "bad" });
  assert.deepEqual((await site.post("/api/run/restore", MOD, at)).body, { error: "bad" });
  assert.equal((await site.post("/api/run/restore", PLAYER, at)).status, 200);
  assert.equal(site.read(RUNS).removed[1]?.length ?? 0, 0);
  const all = [...site.read(RUNS).runs[1], ...(site.read(RUNS).pending[1] || [])].find((r) => r.id === "5");
  assert.ok(all && !("takenBack" in all) && !("at" in all));
});

test("a run a moderator checked goes back on the board, not into the queue", async () => {
  const site = site2({ [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5, { checkedBy: MOD.id, checkedAt: "2026-06-02T01:00:00Z" })] }, lastId: 6 } });
  await site.post("/api/run/remove", PLAYER, at);
  assert.equal((await site.post("/api/run/restore", PLAYER, at)).body.pending, false);
  assert.deepEqual(ids(site, "runs"), ["5"]);
});

test("a moderator needs a reason, the player hears it, and only a moderator can put it back", async () => {
  const site = site2();
  assert.deepEqual((await site.post("/api/run/remove", MOD, at)).body, { error: "reason" });
  assert.equal((await site.post("/api/run/remove", MOD, { ...at, reason: "Wrong course" })).status, 200);
  const [ping, ...rest] = site.posts.filter((p) => p.channel === "verifications");
  assert.deepEqual([rest.length, site.dms.length], [0, 0]);
  assert.equal(ping.content, `<@${PLAYER.id}>`);
  assert.match(ping.embeds[0].title, /^Your 3:00\.00 .* was taken off the board$/);
  assert.match(ping.embeds[0].description, /Wrong course/);
  assert.deepEqual((await site.post("/api/run/restore", PLAYER, at)).body, { error: "bad" });
  assert.equal((await site.post("/api/run/restore", MOD, at)).status, 200);
});

test("a run waiting for a check can be taken back, but a moderator turns it down instead", async () => {
  const site = site2({ [RUNS]: { pending: { 1: [run(PLAYER, "2:50.00", 5)] }, lastId: 6 } });
  assert.deepEqual((await site.post("/api/run/remove", MOD, { ...at, reason: "No" })).body, { error: "pending" });
  await site.post("/api/run/remove", PLAYER, at);
  assert.equal((await site.post("/api/run/restore", PLAYER, at)).body.pending, true);
  assert.deepEqual(ids(site, "pending"), ["5"]);
});

test("its post on Discord says so, without the picture", async () => {
  const site = makeSite();
  await site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "3:00.00", mistakes: 2, video: "https://youtu.be/bbbbbbbbbbb" });
  await site.post("/api/run/remove", PLAYER, { course: 1, id: "101" });
  const [edit] = site.edits;
  assert.equal(edit.embeds[0].url, `${SITE}/runs/101`);
  assert.match(edit.embeds[0].title, /^~~.*~~$/);
  assert.equal(edit.embeds[0].footer.text, "Taken back by its player");
  assert.deepEqual(edit.attachments, []);
  assert.equal(edit.embeds[0].fields, undefined);
});

test("the pings about it are struck through too, but not the one saying it was taken off", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 6)] }, lastId: 6 } } });
  await site.post("/api/beaten", OTHER, { on: true });
  await site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "3:00.00", mistakes: 2, video: "https://youtu.be/bbbbbbbbbbb" });
  await site.post("/api/review", MOD, { course: 1, id: "7", approve: true });
  await site.post("/api/run/remove", MOD, { course: 1, id: "7", reason: "Wrong course" });
  const of = (channel) => site.posts.filter((p) => p.channel === channel).map((p) => p.embeds[0]);
  const [beaten] = of("beaten"), [approved, off] = of("verifications");
  for (const e of [of("runs")[0], beaten, approved]) {
    assert.match(e.title, /^~~.*~~$/);
    assert.equal(e.footer.text, "Taken off by Mod");
  }
  assert.ok(!/3:00|3:10/.test(beaten.description) && !approved.fields);
  assert.match(off.title, /^Your 3:00\.00 .* was taken off the board$/);
});

test("sending a run again after taking it back works, and keeps its page", async () => {
  const site = site2();
  await site.post("/api/run/remove", PLAYER, at);
  const { body } = await site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "3:00.00", mistakes: 0, video: "https://youtu.be/ccccccccccc" });
  assert.equal(body.run.id, "5");
  assert.equal(site.read(RUNS).removed[1]?.length ?? 0, 0);
  assert.deepEqual(ids(site, "pending"), ["5"]);
});

test("a run a moderator took off comes back only through a moderator", async () => {
  const site = site2({ [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(PLAYER, "4:00.00", 7)] }, lastId: 7 } });
  await site.post("/api/run/remove", MOD, { course: 1, id: "7", reason: "No" });
  const slow = { course: 1, name: "Player", time: "4:00.00", mistakes: 0, video: "https://youtu.be/ccccccccccc" };
  assert.deepEqual((await site.post("/api/submit", PLAYER, slow)).body, { error: "removed" });
  await site.post("/api/run/remove", MOD, { ...at, reason: "No" });
  assert.equal((await site.post("/api/submit", PLAYER, { ...slow, time: "3:00.00" })).body.pending, true);
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: true });
  assert.deepEqual(site.read(RUNS).removed[1].map((r) => r.id), ["7"]);
  assert.deepEqual(ids(site, "runs"), ["8"]);
});

test("fixing a top-10 run sends it back for a check, and its old time stays off", async () => {
  const site = site2({ [HISTORY]: { 1: { course: "Remake", boards: [[{ name: "PLAYER", discord: PLAYER.id, time: "3:00.00", mistakes: 0, date: "2026-06-02" }]] } } });
  const fix = { ...at, time: "3:05.00", mistakes: 1, video: "https://youtu.be/aaaaaaaaaaa" };
  assert.deepEqual((await site.post("/api/run/fix", OTHER, fix)).body, { error: "bad" });
  assert.deepEqual((await site.post("/api/run/fix", MOD, fix)).body, { error: "bad" });
  assert.deepEqual((await site.post("/api/run/fix", PLAYER, { ...fix, time: "3:00.00", mistakes: 0 })).body, { error: "nothing" });
  assert.deepEqual((await site.post("/api/run/fix", PLAYER, { ...fix, video: "" })).body, { error: "video" });
  const { body } = await site.post("/api/run/fix", PLAYER, fix);
  assert.equal(body.pending, true);
  assert.equal(body.run.id, "5");
  const runs = site.read(RUNS);
  assert.deepEqual([runs.pending[1][0].time, runs.pending[1][0].mistakes], ["3:05.00", 1]);
  assert.deepEqual(runs.removed[1].map((r) => [r.time, r.fixed, r.id]), [["3:00.00", true, undefined]]);
  assert.ok(!site.read(BOARD).includes("PLAYER"));
  assert.equal(site.posts.length, 1);
  // Fixed back to what it was
  const back = await site.post("/api/run/fix", PLAYER, { ...fix, time: "3:00.00", mistakes: 0 });
  assert.equal(back.status, 200);
  assert.equal(site.read(RUNS).removed[1]?.length ?? 0, 0);
});

test("fixing a slower run keeps it on the board", async () => {
  const site = site2({ [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(PLAYER, "4:00.00", 7)] }, lastId: 7 } });
  const { body } = await site.post("/api/run/fix", PLAYER, { course: 1, id: "7", time: "4:00.00", mistakes: 6, video: "" });
  assert.equal(body.pending, false);
  assert.equal(site.read(RUNS).runs[1].find((r) => r.id === "7").mistakes, 6);
  assert.equal(site.read(RUNS).removed[1]?.length ?? 0, 0);
});

test("a run from before the website's form can be taken off by the link to its page", async () => {
  const site = site2({ [RUNS]: { runs: {}, lastId: 0 } });
  // The same id as the page makes (pastId): its course and video, or its player, time, and mistakes
  const h = (key) => { let x = 0x811c9dc5; for (const ch of key) x = Math.imul(x ^ ch.codePointAt(0), 0x01000193) >>> 0; return `1-${x.toString(36)}`; };
  const id = h(`https://youtu.be/aaaaaaaaaaa d:${PLAYER.id} 3:00.00 0`);
  const { status } = await site.post("/api/run/remove", MOD, { course: 1, id, reason: "No" });
  assert.equal(status, 200);
  assert.equal(site.read(RUNS).removed[1][0].id, id);
  assert.ok(!site.read(BOARD).includes("PLAYER"));
});
