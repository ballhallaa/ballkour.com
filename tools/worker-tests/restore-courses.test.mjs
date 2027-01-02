// Restoring a course: an archived one any time, and one deleted completely for 90 days, as it was. Whoever's course it is
// can, unless an admin took it down.
import assert from "node:assert/strict";
import test from "node:test";
import { ADMIN, COURSES, HISTORY, MOD, OTHER, PLAYER, RUNS, course, makeSite, quietly, run } from "./harness.mjs";

const EXPORT = `exports/${"a".repeat(32)}.txt`, BOARD = "leaderboards/1-remake.opy";
const top = `#!mainFile "../src/courses/1-remake/1-remake.opy"\n\nrule "Leaderboard":\n    @Condition isEditorOn == false\n    lb = []\n    lb[1] = "OLDIE, 2:00.00, 3"\n    assistedLb = []\n\n\ndef loadRunInfo():\n    @Name "Leaderboard Run Info"\n\n    lbRunInfo(1, "2026-05-01", "youtu.be/bbbbbbbbbbb")\n`;
const make = (more = {}, files = {}) => makeSite({ env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null }, files: {
  [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, pending: { 1: [run(OTHER, "2:50.00", 7)] }, archived: { 1: [run(MOD, "4:00.00", 4, { archive: 1 })] }, declined: {}, removed: {}, lastId: 7 },
  [HISTORY]: { 1: { course: "Remake", boards: [[{ name: "PLAYER", time: "3:00.00" }]], assisted: [], archives: [{ i: 1, from: "2026-01-01", to: "2026-03-01", at: "2026-03-01T00:00:00Z", name: "Remake", boards: [], assisted: [] }] } },
  [COURSES]: { lastId: 200, courses: [course(1, "Remake", more), course(100, "Hundred", { export: "b".repeat(32) })] },
  [EXPORT]: "a layout", [BOARD]: top, ...files,
} });
const down = (site, who, more) => site.post("/api/courses/delete", who, { id: "1", reason: "Why not", ...more });
const restore = (site, who) => site.post("/api/courses/restore", who, { id: "1" });
const line = (site) => site.read(COURSES).courses[0];
const state = (site) => {
  const { runs, pending, archived, removed } = site.read(RUNS), ids = (x) => (x[1] || []).map((r) => r.id || r.name), h = site.read(HISTORY)[1];
  return { runs: ids(runs).sort(), pending: ids(pending), archived: ids(archived), removed: ids(removed), archives: h.archives.map((a) => a.i), boards: h.boards, board: /OLDIE.*2:00/.test(site.read(BOARD)) };
};
const HAD = { runs: ["5", "6"], pending: ["7"], archived: ["4"], removed: [], archives: [1], boards: [[{ name: "PLAYER", time: "3:00.00" }]], board: true };
const age = (site, days) => { const list = site.read(COURSES); list.courses[0].downAt = new Date(Date.now() - days * 864e5).toISOString(); site.write(COURSES, list); };

test("an archived course comes back as it was, whenever it was archived", async () => {
  const site = make({ description: "Long" }), had = line(site);
  assert.deepEqual(state(site), HAD);
  assert.equal((await down(site, PLAYER)).status, 200);
  assert.deepEqual([line(site).status, state(site).archives, state(site).runs, state(site).board], ["deleted", [1, 2], [], false]);
  age(site, 2000);
  site.posts.length = site.workflows.length = 0;
  const { status, body } = await restore(site, PLAYER);
  assert.deepEqual([status, body.ok, body.runs], [200, true, 3]);
  assert.deepEqual(line(site), had);
  assert.deepEqual({ ...state(site), board: state(site).board }, HAD);
  assert.deepEqual(site.workflows.map((w) => w.inputs), [{ id: "1", update: "true" }]);
  assert.match(JSON.stringify(site.posts.find((p) => p.channel !== "log")), /Course 1 is back: Remake/);
  assert.deepEqual((await restore(site, PLAYER)).body, { error: "gone" });
  // And it takes runs and changes again
  assert.equal((await site.post("/api/courses/edit", PLAYER, { id: "1", name: "Remade", author: "Someone", map: "hanamura", difficulty: "" })).status, 200);
});

test("one deleted completely comes back as it was for 90 days", async () => {
  const site = make(), had = line(site);
  assert.equal((await down(site, ADMIN, { purge: true })).body.removed, 5);
  const gone = state(site);
  assert.deepEqual([gone.runs, gone.pending, gone.archived, gone.removed.length, gone.board], [[], [], [], 5, false]);
  age(site, 89.9);
  assert.equal((await restore(site, ADMIN)).body.runs, 5);
  assert.deepEqual(line(site), had);
  assert.deepEqual(state(site), HAD);
  assert.doesNotMatch(JSON.stringify(site.read(RUNS)), /purged/);
  await down(site, ADMIN, { purge: true });
  age(site, 90.1);
  assert.deepEqual((await restore(site, ADMIN)).body, { error: "gone" });
});

test("its role on Discord stays while it's only archived, and its posts say so", async () => {
  const site = make(), said = () => JSON.stringify(site.posts.find((p) => p.channel !== "log"));
  for (const purge of [false, true]) {
    site.posts.length = 0;
    await down(site, ADMIN, { purge });
    assert.match(said(), purge ? /Its role and Onboarding answer are gone/ : /Its Onboarding answer is gone, but its role stays/);
    site.posts.length = 0;
    await restore(site, ADMIN);
    assert.match(said(), purge ? /anyone who had the role has to pick it again/ : /anyone who had its role still has it/);
  }
});

test("its sender and the makers it tags can restore it, but not once an admin took it down", async () => {
  for (const purge of [false, true]) {
    const site = make({ author: "Other", makers: [{ id: OTHER.id, name: "Other" }] });
    await down(site, ADMIN, { purge });
    for (const who of [PLAYER, OTHER]) assert.deepEqual([(await restore(site, who)).status, (await restore(site, who)).body], [403, { error: "admin" }]);
    assert.deepEqual((await restore(site, MOD)).body, { error: "mine" });
    assert.equal(line(site).status, "deleted");
    assert.equal((await restore(site, ADMIN)).status, 200);
  }
  const site = make({ author: "Other", makers: [{ id: OTHER.id, name: "Other" }] });
  await down(site, PLAYER);
  assert.deepEqual((await restore(site, MOD)).body, { error: "mine" });
  assert.equal((await restore(site, OTHER)).status, 200);
  assert.equal((await site.ask("POST", "/api/courses/restore", { body: { id: "1" } })).status, 401);
});

test("an admin's own course, deleted completely by them, can be restored by the makers it tags", async () => {
  const site = makeSite({ sent: [], files: { [COURSES]: { lastId: 200, courses: [course(1, "Remake", { makers: [{ id: OTHER.id, name: "Other" }], status: "deleted", purged: true, downBy: "sender", downAt: new Date().toISOString(), back: { status: "approved" } })] }, [EXPORT]: "a layout" } });
  assert.equal((await restore(site, OTHER)).status, 200);
  assert.equal(line(site).status, "approved");
});

test("not while its layout is another course's, or its export is gone", async () => {
  const site = make();
  await down(site, PLAYER);
  const list = site.read(COURSES);
  list.courses[1].shape = "shape-1";
  site.write(COURSES, list);
  assert.deepEqual((await restore(site, PLAYER)).body, { error: "same", status: "approved", n: 100 });
  const lost = make({ export: "c".repeat(32) });
  await down(lost, PLAYER);
  assert.deepEqual((await restore(lost, PLAYER)).body, { error: "lost" });
  for (const s of [site, lost]) assert.deepEqual([line(s).status, state(s).runs], ["deleted", []]);
});

test("when it can't be saved, its runs stay where they were", async () => {
  for (const purge of [false, true]) {
    const site = make();
    await down(site, ADMIN, { purge });
    const was = state(site);
    site.intercept = (url, init) => (init.method === "PUT" && url.pathname.endsWith(`/ballkour/contents/${COURSES}`) ? new Response("down", { status: 503 }) : null);
    const { out } = await quietly(() => restore(site, ADMIN));
    assert.equal(out.status, 502);
    assert.deepEqual([line(site).status, { ...state(site), archived: state(site).archived.sort(), removed: state(site).removed.sort() }], ["deleted", { ...was, archived: was.archived.sort(), removed: was.removed.sort() }]);
    site.intercept = null;
    assert.equal((await restore(site, ADMIN)).status, 200);
    assert.deepEqual(state(site), HAD);
  }
});

test("one that was hidden is hidden again, and its files come back once it's put back", async () => {
  const site = make();
  assert.equal((await site.post("/api/courses/hide", ADMIN, { id: "1", reason: "Rude" })).status, 200);
  await down(site, ADMIN, { purge: true });
  site.posts.length = site.workflows.length = 0;
  assert.equal((await restore(site, ADMIN)).status, 200);
  assert.deepEqual([line(site).status, line(site).off, site.workflows.length, [...new Set(site.posts.map((p) => p.channel))]], ["hidden", true, 0, ["log"]]);
  const { courses } = (await site.ask("GET", "/api/courses/hidden", { as: ADMIN })).body;
  assert.deepEqual(courses.map((c) => [c.id, c.reason]), [["1", "Rude"]]);
  assert.equal((await site.post("/api/courses/hide", ADMIN, { id: "1", show: true })).status, 200);
  assert.deepEqual([line(site).status, line(site).off, line(site).back, site.workflows.map((w) => w.inputs)], ["approved", undefined, undefined, [{ id: "1", update: "true" }]]);
  assert.deepEqual(state(site), HAD);
});

test("one that was archived, then hidden, then deleted goes back through each", async () => {
  const site = make();
  await down(site, PLAYER);
  await site.post("/api/courses/hide", ADMIN, { id: "1", reason: "Rude" });
  await down(site, ADMIN, { purge: true });
  await restore(site, ADMIN);
  assert.deepEqual([line(site).status, line(site).was, line(site).off], ["hidden", "deleted", undefined]);
  await site.post("/api/courses/hide", ADMIN, { id: "1", show: true });
  assert.deepEqual([line(site).status, line(site).purged, line(site).downBy], ["deleted", undefined, "sender"]);
  assert.equal((await restore(site, PLAYER)).status, 200);
  assert.deepEqual([line(site).status, state(site)], ["approved", HAD]);
});

test("the daily run takes one's files off for good after 90 days, one course a day, and never an archived one's", async () => {
  const site = make();
  await site.post("/api/courses/delete", ADMIN, { id: "100", reason: "A test", purge: true });
  await down(site, ADMIN, { purge: true });
  const day = async () => { site.workflows.length = 0; await quietly(() => site.cron("0 0 * * *")); return site.workflows.filter((w) => w.workflow === "course.yml").map((w) => w.inputs); };
  assert.deepEqual(await day(), []);
  const list = site.read(COURSES);
  for (const c of list.courses) c.downAt = "2026-01-01T00:00:00Z";
  site.write(COURSES, list);
  assert.deepEqual(await day(), [{ id: "1", delete: "true" }]);
  assert.deepEqual(await day(), [{ id: "100", delete: "true" }]);
  assert.deepEqual(await day(), []);
  assert.equal(line(site).purged, true);
  const archived = make();
  await down(archived, PLAYER);
  age(archived, 2000);
  archived.workflows.length = 0;
  await quietly(() => archived.cron("0 0 * * *"));
  assert.deepEqual(archived.workflows.filter((w) => w.workflow === "course.yml"), []);
});
