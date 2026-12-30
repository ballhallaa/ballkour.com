// Get code's Copy details: any course's line and layout, for anyone (see "A course's details, for anyone" in
// cloudflare/worker.js).
import assert from "node:assert/strict";
import test from "node:test";
import { COURSES, OTHER, PLAYER, PRIVATE_REPO, course, makeSite } from "./harness.mjs";

const HASH = "a".repeat(32), BASE = "b".repeat(32), LOG = "editor export start 1 (0, 0, 0) (0, 0, 0) 0\neditor export end 0\n";
const siteWith = (courses, env = {}) => makeSite({ env, files: { [COURSES]: { lastId: 200, courses }, [`exports/${HASH}.txt`]: LOG, [`exports/${BASE}.txt`]: LOG.replace("0\n", "1\n") } });
const HINTS = [{ cp: 0, text: "Jump" }];

test("signed out, a course's details are its line's, its layout's, and its makers' comments, and nothing else of it", async () => {
  const site = siteWith([course(1, "Remake", { makers: [{ id: PLAYER.id, name: "Player" }], description: "Hard", hintTexts: HINTS, undo: [{ was: {}, reason: "secret" }] })]);
  site.write(`course-data/${PLAYER.id}-${HASH}.txt`, "// jump early here", PRIVATE_REPO);
  const got = await site.ask("GET", "/data/details/1.json");
  assert.equal(got.status, 200);
  const { makers, ...rest } = got.body;
  assert.deepEqual(rest, { name: "Remake", author: "Someone", map: "hanamura", description: "Hard", hintTexts: HINTS, log: LOG, notes: "// jump early here" });
  assert.equal(makers[0].name, "Player");
  assert.ok(!JSON.stringify(got.body).includes("secret"));
});

test("a maker's Discord ID never comes with it", async () => {
  const site = siteWith([course(1, "Remake", { makers: [{ id: PLAYER.id, name: "Player" }] })], { REF_SECRET: "a secret for the refs", DATA_REFS: "on" });
  const got = await site.ask("GET", "/data/details/1.json");
  assert.match(got.body.makers[0].id, /^#[A-Za-z0-9_-]{27}$/);
  assert.ok(!JSON.stringify(got.body).includes(PLAYER.id));
});

test("one of the first courses has the layout it was made with", async () => {
  const site = siteWith([course(1, "Remake", { export: undefined, base: BASE, lobby: { spot: [1, 2, 3], angle: 0, tilt: 0 } })]);
  const { body } = await site.ask("GET", "/data/details/1.json");
  assert.equal(body.log, LOG.replace("0\n", "1\n"));
  assert.deepEqual(body.lobby.spot, [1, 2, 3]);
});

test("comments of another layout, or of the same one sent by someone else, aren't this course's", async () => {
  const site = siteWith([course(1, "Remake")]);
  site.write(`course-data/${PLAYER.id}-${BASE}.txt`, "// the layout before", PRIVATE_REPO);
  site.write(`course-data/${OTHER.id}-${HASH}.txt`, "// someone else's", PRIVATE_REPO);
  assert.equal((await site.ask("GET", "/data/details/1.json")).body.notes, undefined);
});

test("a hidden, deleted, or unknown course has none", async () => {
  const site = siteWith([course(1, "Hidden", { status: "hidden" }), course(2, "Deleted", { status: "deleted" })]);
  for (const n of [1, 2, 3]) assert.equal((await site.ask("GET", `/data/details/${n}.json`)).status, 404);
});
