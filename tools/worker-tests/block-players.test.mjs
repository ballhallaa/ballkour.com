// Blocking a player: nothing they send goes through, moderators and admins see who's blocked, and only an admin undoes an admin's.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, HISTORY, LINKS, MOD, OTHER, PLAYER, RUNS, course, makeSite, run } from "./harness.mjs";

const make = () => makeSite({
  files: {
    [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, removed: { 1: [run(PLAYER, "2:55.00", 4, { takenBack: true, at: "2026-06-03T00:00:00Z" })] }, lastId: 6 },
    [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "OLDNAME", time: "4:30.--", mistakes: 3 }], boards: [] } },
    [LINKS]: { last: 2, players: { [PLAYER.id]: { n: 1 }, [OTHER.id]: { n: 2 } } },
  },
  env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null },
});
const change = (site, who, body) => site.post("/api/player", who, { reason: "Spam", ...body }).then((r) => [r.status, r.body.error]);
const c = course(1, "Remake");
// Everything that puts something up, or changes a course
const SENDS = [
  ["/api/submit", { course: 1, name: "Player", time: "2:50.00", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" }],
  ["/api/run/fix", { course: 1, id: "5", time: "2:59.00", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" }],
  ["/api/run/restore", { course: 1, id: "4" }],
  ["/api/claim", { name: "OLDNAME" }],
  ["/api/courses/submit", { name: "Spam", map: "hanamura", log: "" }],
  ["/api/courses/edit", { id: "1", name: "Spam", author: c.author, map: c.map, difficulty: "" }],
  ["/api/courses/undo", { id: "1", reason: "Because" }],
  ["/api/courses/delete", { id: "1" }],
  ["/api/wip-courses", { action: "save", name: "Spam" }],
];

test("someone blocked can't send or change anything, but can take a run back, and can again once they're unblocked", async () => {
  const site = make();
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, blocked: true }), [200, undefined]);
  const was = site.commits.length;
  for (const [where, body] of SENDS) {
    const r = await site.post(where, PLAYER, body);
    assert.deepEqual([where, r.status, r.body.error], [where, 403, "blocked"]);
  }
  assert.equal(site.commits.length, was);
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.blocked, true);
  // Nobody else is
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.blocked, false);
  assert.equal((await site.post("/api/submit", OTHER, SENDS[0][1])).status, 200);
  assert.equal((await site.post("/api/run/remove", PLAYER, { course: 1, id: "5" })).status, 200);
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, blocked: false }), [200, undefined]);
  assert.equal((await site.post("/api/run/restore", PLAYER, { course: 1, id: "5" })).status, 200);
});

test("they get a DM with the reason, and it's in the log", async () => {
  const site = make();
  await change(site, MOD, { discord: PLAYER.id, blocked: true });
  assert.equal(site.dms.length, 1);
  assert.match(site.dms[0].embeds[0].description, /You can’t send runs, courses, or legacy run claims any more\./);
  assert.equal(site.dms[0].embeds[0].fields[0].value, "Spam");
  const log = site.posts.filter((p) => p.channel === "log");
  assert.equal(log.length, 1);
  assert.match(log[0].embeds[0].description, /They can’t send runs, courses, or legacy run claims any more/);
  assert.deepEqual(log[0].allowed_mentions, { parse: [] });
});

test("a moderator can't block other moderators or admins, or unblock who an admin blocked", async () => {
  const site = make();
  for (const who of [MOD, ADMIN]) assert.deepEqual(await change(site, MOD, { discord: who.id, blocked: true }), [403, "staff"]);
  await change(site, ADMIN, { discord: PLAYER.id, blocked: true });
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, blocked: false }), [403, "admin"]);
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, locked: true }), [200, undefined]); // the rest is still theirs to set
  assert.equal((await site.post("/api/submit", PLAYER, SENDS[0][1])).body.error, "blocked");
  assert.deepEqual(await change(site, ADMIN, { discord: PLAYER.id, blocked: false }), [200, undefined]);
  assert.equal((await site.post("/api/submit", PLAYER, SENDS[0][1])).status, 200);
});

test("moderators and admins see who's blocked, by whom, and why, without anyone's Discord ID", async () => {
  const site = make();
  await change(site, MOD, { discord: PLAYER.id, blocked: true });
  await change(site, ADMIN, { discord: PLAYER.id, hidden: true, reason: "Bad picture" });
  await change(site, MOD, { discord: OTHER.id, locked: true });
  for (const who of [null, PLAYER]) assert.equal((await site.ask("GET", "/api/blocked", { as: who })).status, 403);
  for (const who of [MOD, ADMIN]) {
    const { body } = await site.ask("GET", "/api/blocked", { as: who });
    assert.equal(body.players.length, 1);
    assert.deepEqual([body.players[0].last.byName, body.players[0].last.reason], ["Mod", "Spam"]);
    assert.ok(body.players[0].name);
    assert.ok(!JSON.stringify(body).includes(PLAYER.id));
  }
  await change(site, ADMIN, { discord: PLAYER.id, blocked: false });
  assert.deepEqual((await site.ask("GET", "/api/blocked", { as: MOD })).body.players, []);
});
