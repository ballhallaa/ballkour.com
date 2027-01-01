// What the Worker saves when players send runs and claims, moderators check them, and makers change their courses.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, HISTORY, MOD, OTHER, PLAYER, REPO, RUNS, cardOf, course, makeSite, quietly, run } from "./harness.mjs";

const sent = { course: 1, name: "Player", time: "3:00.00", mistakes: 2, video: "https://youtu.be/bbbbbbbbbbb" };

test("a top-10 run waits for a check, and everyone who should hears about it", async () => {
  const site = makeSite();
  const { status, body } = await site.post("/api/submit", PLAYER, sent);
  assert.equal(status, 200);
  assert.equal(body.pending, true);
  assert.equal(body.run.id, "101");
  const runs = site.read(RUNS);
  assert.equal(runs.pending[1].length, 1);
  assert.equal(runs.pending[1][0].name, "PLAYER");
  assert.equal(runs.pending[1][0].discord, PLAYER.id);
  assert.equal(runs.runs[1]?.length ?? 0, 0);
  assert.equal(runs.lastId, 101);
  assert.equal(site.posts.filter((p) => p.channel === "runs").length, 1);
});

test("the same run sent twice is saved once", async () => {
  const site = makeSite();
  await site.post("/api/submit", PLAYER, sent);
  const { body } = await site.post("/api/submit", PLAYER, sent);
  assert.equal(body.saved, false);
  assert.equal(site.read(RUNS).pending[1].length, 1);
});

test("a run that isn't its player's best goes straight on, without a video", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(PLAYER, "2:00.00", 5)] }, lastId: 5 } } });
  const { body } = await site.post("/api/submit", PLAYER, { ...sent, video: "" });
  assert.equal(body.pending, false);
  assert.equal(site.read(RUNS).runs[1].length, 2);
});

test("a run needs a sign-in, the site's own page, a real course, and a video for the top 10", async () => {
  const site = makeSite();
  assert.equal((await site.post("/api/submit", null, sent)).status, 401);
  assert.equal((await site.ask("POST", "/api/submit", { as: PLAYER, body: sent, headers: { Origin: "https://example.com" } })).status, 403);
  assert.deepEqual((await site.post("/api/submit", PLAYER, { ...sent, course: 7 })).body, { error: "course" });
  assert.deepEqual((await site.post("/api/submit", PLAYER, { ...sent, video: "" })).body, { error: "video" });
  assert.deepEqual((await site.post("/api/submit", PLAYER, { ...sent, time: "3:75.00" })).body, { error: "time" });
  assert.equal(site.commits.length, 0);
});

test("two people saving at once both get in", async () => {
  const site = makeSite();
  let once = true;
  site.intercept = (url, init) => {
    // Someone else's run lands between the Worker reading runs.json and saving it
    if (once && init.method === "PUT" && url.pathname.endsWith(RUNS)) {
      once = false;
      const runs = site.read(RUNS);
      runs.pending[1] = [run(OTHER, "2:59.00", 101)];
      runs.lastId = 101;
      site.write(RUNS, runs);
    }
    return null;
  };
  const { body } = await site.post("/api/submit", PLAYER, sent);
  assert.equal(body.run.id, "102");
  assert.deepEqual(site.read(RUNS).pending[1].map((r) => r.id), ["101", "102"]);
});

test("moderators approve a run onto the board or turn it down, and its player is pinged", async () => {
  const site = makeSite({ files: { [RUNS]: { pending: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, lastId: 6 } } });
  assert.equal((await site.post("/api/review", PLAYER, { course: 1, id: "5", approve: true })).status, 403);
  assert.equal((await site.post("/api/review", MOD, { course: 1, id: "5", approve: true })).status, 200);
  assert.equal((await site.post("/api/review", MOD, { course: 1, id: "6", approve: false, reason: "Cut video" })).status, 200);
  assert.deepEqual((await site.post("/api/review", MOD, { course: 1, id: "6", approve: true })).body, { error: "gone" });
  const runs = site.read(RUNS);
  assert.deepEqual(runs.runs[1].map((r) => [r.id, r.checkedBy]), [["5", MOD.id]]);
  assert.deepEqual(runs.declined[1].map((r) => r.id), ["6"]);
  assert.equal(runs.pending[1]?.length ?? 0, 0);
  const pings = site.posts.filter((p) => p.channel === "verifications");
  assert.deepEqual(pings.map((p) => [p.content, p.allowed_mentions.users]), [[`<@${PLAYER.id}>`, [PLAYER.id]], [`<@${OTHER.id}>`, [OTHER.id]]]);
  assert.match(pings[0].embeds[0].title, /is on the board!$/);
  assert.equal(site.dms.length, 0);
});

test("a claim to legacy runs waits, then links them once a moderator says so", async () => {
  const site = makeSite({ files: { [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "OLDNAME", time: "4:30.--", mistakes: 3 }], boards: [] } } } });
  assert.equal((await site.post("/api/claim", PLAYER, { name: "oldname" })).status, 200);
  assert.equal(site.read(RUNS).claims[0].status, "pending");
  assert.equal((await site.post("/api/claim/review", PLAYER, { name: "OLDNAME", discord: PLAYER.id, approve: true })).status, 403);
  assert.equal((await site.post("/api/claim/review", MOD, { name: "OLDNAME", discord: PLAYER.id, approve: true })).status, 200);
  assert.equal(site.read(HISTORY)[1].legacy[0].discord, PLAYER.id);
  assert.equal(site.read(RUNS).claims[0].status, "approved");
});

test("a new name goes on every run of theirs, and nobody else's", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, declined: { 100: [run(PLAYER, "9:00.00", 7)] }, lastId: 7 } } });
  const { body } = await site.post("/api/name", PLAYER, { name: "Newname" });
  assert.equal(body.changed, 2);
  const runs = site.read(RUNS);
  assert.deepEqual(runs.runs[1].map((r) => r.name), ["NEWNAME", "OTHER"]);
  assert.equal(runs.declined[100][0].name, "NEWNAME");
});

const details = (c) => ({ id: c.id, name: c.name, author: c.author, map: c.map, difficulty: c.difficulty });
test("a course's sender and admins can change it, and nobody else", async () => {
  const site = makeSite();
  const c = course(1, "Remake");
  assert.deepEqual((await site.post("/api/courses/edit", OTHER, { ...details(c), name: "Theirs" })).body, { error: "mine" });
  assert.equal((await site.post("/api/courses/edit", PLAYER, { ...details(c), name: "Mine" })).status, 200);
  assert.equal((await site.post("/api/courses/edit", ADMIN, { ...details(c), name: "Admins" })).status, 200);
  assert.equal(site.read(COURSES).courses[0].name, "Admins");
  assert.equal(site.read(COURSES).courses[0].edits.length, 2);
});

test("a new map can move the course's runs onto a legacy board, and undoing it brings them back", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5)] }, lastId: 5 } } });
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { ...details(course(1, "Remake")), map: "havana", reason: "Moved", archive: true });
  assert.equal(status, 200);
  assert.equal(body.archived.runs, 1);
  assert.equal(site.read(RUNS).runs[1]?.length ?? 0, 0);
  assert.equal(site.read(RUNS).archived[1][0].archive, 1);
  assert.equal(site.read(HISTORY)[1].archives.length, 1);
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "1", reason: "Back" })).status, 200);
  assert.equal(site.read(COURSES).courses[0].map, "hanamura");
  assert.deepEqual(site.read(RUNS).runs[1].map((r) => r.id), ["5"]);
  assert.equal(site.read(HISTORY)[1].archives?.length ?? 0, 0);
});

test("a legacy board of one day has just that day in the post, not the same date twice", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [{ ...run(PLAYER, "3:00.00", 5), date: "2026-06-01" }] }, lastId: 5 } } });
  const archive = (map) => site.post("/api/courses/edit", PLAYER, { ...details(course(1, "Remake")), map, reason: "Moved", archive: true });
  const said = () => cardOf(site.posts.filter((p) => p.channel === "edits").at(-1)).fields.find((f) => f.name === "Runs archived").value;
  const { to } = (await archive("havana")).body.archived;
  assert.ok(said().includes(`, 2026-06-01 to ${to}. The board`), said());
  // Again the same day, with a new run on it: it starts on the day the last one ended
  const runs = site.read(RUNS);
  runs.runs[1] = [{ ...run(PLAYER, "2:50.00", 6), date: to }];
  site.write(RUNS, runs);
  const { from, to: day } = (await archive("hanamura")).body.archived;
  assert.equal(from, day);
  assert.ok(said().includes(`, ${day}. The board`), said());
});

test("a course with no runs gets no empty legacy board, and its post doesn't mention one", async () => {
  const site = makeSite();
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { ...details(course(1, "Remake")), map: "havana", reason: "Moved", archive: true });
  assert.equal(status, 200);
  assert.equal(body.archived, undefined);
  assert.equal(site.read(COURSES).courses[0].map, "havana");
  assert.equal(site.read(HISTORY)?.[1]?.archives?.length ?? 0, 0);
  const fields = cardOf(site.posts.filter((p) => p.channel === "edits").at(-1)).fields;
  assert.ok(!fields.some((f) => f.name === "Runs archived"));
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "1", reason: "Back" })).status, 200);
  assert.equal(site.read(COURSES).courses[0].map, "hanamura");
});

test("with only a run waiting for a check, the legacy board starts on that run's day", async () => {
  const site = makeSite({ files: { [RUNS]: { pending: { 1: [{ ...run(PLAYER, "3:00.00", 5), date: "2026-06-01" }] }, lastId: 5 } } });
  const { body } = await site.post("/api/courses/edit", PLAYER, { ...details(course(1, "Remake")), map: "havana", reason: "Moved", archive: true });
  assert.equal(body.archived.from, "2026-06-01");
  assert.equal(body.archived.runs, 0);
});

test("a deleted course keeps its runs on a legacy board", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:00.00", 5)] }, lastId: 5 } } });
  assert.deepEqual((await site.post("/api/courses/delete", OTHER, { id: "1", reason: "No" })).body, { error: "mine" });
  assert.equal((await site.post("/api/courses/delete", PLAYER, { id: "1" })).status, 200);
  assert.equal(site.read(COURSES).courses[0].status, "deleted");
  assert.equal(site.read(RUNS).archived[1].length, 1);
});

test("nothing says it's saved when GitHub is down", async () => {
  const site = makeSite();
  site.intercept = (url, init) => (url.hostname === "api.github.com" && init.method === "PUT" ? new Response("down", { status: 503 }) : null);
  const { out, lines } = await quietly(() => site.post("/api/submit", PLAYER, sent));
  assert.equal(out.status, 502);
  assert.deepEqual(site.posts, []);
  assert.ok(lines.some((l) => l.includes("couldn't save it")));
});

test("with refs on, no Discord ID reaches the public repo's files or commit messages", async () => {
  const site = makeSite({ env: { DATA_REFS: "on", REF_SECRET: "another secret" } });
  await site.post("/api/submit", PLAYER, sent);
  assert.equal((await site.post("/api/review", MOD, { course: 1, id: "101", approve: true })).status, 200);
  const saved = JSON.stringify(site.read(RUNS));
  assert.ok(!/\d{17}/.test(saved), "an ID in runs.json");
  assert.match(saved, /"discord":"#[\w-]{27}"/);
  for (const c of site.commits.filter((x) => x.repo === REPO)) assert.ok(!/\d{17}/.test(c.message), c.message);
});

test("reading the site's data never shows a Discord ID", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5)] }, lastId: 5 } } });
  const { status, body } = await site.ask("GET", "/data/game.json");
  assert.equal(status, 200);
  assert.ok(!JSON.stringify(body).includes(PLAYER.id));
  assert.match(JSON.stringify(body), /#[\w-]{27}/);
});

test("an admin's change to a course only DMs its sender when the post doesn't ping them", async () => {
  // Tagged as a maker: the post pings them. Not tagged: the post says Anonymous and names nobody
  for (const makers of [[{ id: PLAYER.id, name: "Player" }], undefined]) {
    const c = course(1, "Remake", { author: "Player", ...(makers ? { makers } : {}) });
    const site = makeSite({ files: { [COURSES]: { lastId: 200, courses: [c, course(100, "Hundred")] } } });
    assert.equal((await site.post("/api/courses/delete", ADMIN, { id: "1", reason: "A test" })).status, 200);
    const [post] = site.posts.filter((p) => p.channel === "edits");
    assert.deepEqual(post.allowed_mentions.users, makers ? [PLAYER.id] : []);
    assert.equal(JSON.stringify(post).includes(PLAYER.id), !!makers);
    assert.deepEqual(site.dms.map((d) => d.to), makers ? [] : [PLAYER.id]);
  }
});
