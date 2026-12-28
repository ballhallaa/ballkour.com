// The makers a course's Made by tags can change it, like whoever sent it, but not archive or delete it (see editorOf
// in cloudflare/worker.js).
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, BROKEN, COURSES, OTHER, PLAYER, REPO, course, makeSite } from "./harness.mjs";

const MAKERS = [{ id: OTHER.id, name: OTHER.name }];
const tagged = () => makeSite({ files: { [COURSES]: { lastId: 1, courses: [course(1, "Remake", { author: "Other", makers: MAKERS })] } } });
const edit = (site, who, more) => site.post("/api/courses/edit", who, { id: "1", name: "Remake", author: "@Other", makers: MAKERS, map: "hanamura", difficulty: "", description: "", video: "", ...more });
const line = (site) => site.read(COURSES).courses[0];

test("a tagged maker can change the course, undo it, and mark it broken", async () => {
  const site = tagged();
  assert.equal((await edit(site, OTHER, { name: "Theirs" })).status, 200);
  assert.equal(line(site).name, "Theirs");
  assert.equal(line(site).edits.at(-1).by, "maker");
  assert.equal((await site.post("/api/courses/undo", OTHER, { id: "1", reason: "Back" })).status, 200);
  assert.equal(line(site).name, "Remake");
  assert.equal(line(site).edits.at(-1).by, "maker");
  assert.equal((await edit(site, OTHER, { broken: true, brokenReason: "A wall" })).status, 200);
  assert.equal(site.read(BROKEN).courses[1].by, "maker");
  assert.equal((await site.ask("GET", "/api/courses/data?id=1", { as: OTHER })).status, 200);
  // The posts say who, not as an admin, and the public commits don't
  const posts = JSON.stringify(site.posts.filter((p) => p.channel === "edits"));
  assert.ok(posts.includes(`<@${OTHER.id}>`));
  assert.ok(!posts.includes("(admin)"));
  // Nor is whoever sent it, who isn't tagged, named
  assert.ok(!posts.includes(PLAYER.id));
  const said = site.commits.filter((c) => c.repo === REPO).map((c) => c.message);
  assert.ok(said.length >= 3 && said.every((m) => m.endsWith("by one of its makers")), said.join("\n"));
});

test("a tagged maker can't archive or delete the course", async () => {
  const site = tagged();
  for (const purge of [false, true]) {
    assert.deepEqual((await site.post("/api/courses/delete", OTHER, { id: "1", reason: "No", purge })).body, { error: "mine" });
  }
  assert.equal(line(site).status, "approved");
});

test("taking the tag off takes it away again, and whoever sent it still can", async () => {
  const site = tagged();
  assert.equal((await edit(site, PLAYER, { author: "Someone", makers: [] })).status, 200);
  assert.deepEqual((await edit(site, OTHER, { name: "Theirs" })).body, { error: "mine" });
  assert.deepEqual((await site.post("/api/courses/undo", OTHER, { id: "1", reason: "Back" })).body, { error: "mine" });
  assert.equal((await site.ask("GET", "/api/courses/data?id=1", { as: OTHER })).status, 403);
  // Asking to be tagged isn't enough: it goes by the course as it's saved
  assert.deepEqual((await edit(site, OTHER, {})).body, { error: "mine" });
  assert.equal((await edit(site, PLAYER, { name: "Mine", author: "Someone", makers: [] })).status, 200);
});

test("an admin who isn't tagged still changes it as an admin", async () => {
  const site = tagged();
  assert.equal((await edit(site, ADMIN, { name: "Admins" })).status, 200);
  assert.equal(line(site).edits.at(-1).by, "admin");
  assert.ok(JSON.stringify(site.posts).includes("(admin)"));
});

test("a tagged maker can go by another name than their Discord one", async () => {
  const site = tagged();
  const posts = () => JSON.stringify(site.posts.filter((p) => p.channel === "edits"));
  assert.equal((await edit(site, PLAYER, { author: "@In-game", makers: [{ id: OTHER.id, name: "In-game" }] })).status, 200);
  assert.equal(line(site).author, "In-game");
  assert.deepEqual(line(site).makers.map((m) => m.name), ["In-game"]);
  // Still them: they can change it, and the posts mention them
  assert.ok(posts().includes(`<@${OTHER.id}>`));
  assert.equal((await edit(site, OTHER, { name: "Theirs", author: "@In-game", makers: [{ id: OTHER.id, name: "In-game" }] })).status, 200);
  assert.equal(line(site).edits.at(-1).by, "maker");
});
