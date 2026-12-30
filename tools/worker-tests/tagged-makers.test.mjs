// The makers a course's Made by tags can change it, like whoever sent it, but not archive or delete it (see editorOf
// in cloudflare/worker.js).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ADMIN, BROKEN, COURSES, MOD, OTHER, PLAYER, REPO, cardOf, course, makeSite } from "./harness.mjs";

const I = createRequire(import.meta.url)("../../editor/import.js");
// A new course's export, as the page sends it
const LOG = I.latestExport(I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 1, name: "Fresh", author: "Someone", map: "Hanamura", mode: "Skirmish",
  checkpoints: [{ at: [0, 1, 2], grapples: 1, piledriver: true }, { at: [10, 1, 2], grapples: 0, piledriver: true }, { at: [20, 1, 2] }] }))))
  .map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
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

const AS_IS = { author: "@Other, Spiz, & @Mod", makers: [...MAKERS, { id: MOD.id, name: "Mod" }] };
const three = () => makeSite({ files: { [COURSES]: { lastId: 1, courses: [course(1, "Remake", { author: "Other, Spiz, & Mod", makers: AS_IS.makers })] } } });
const others = (names) => ({ error: "makers", names });

test("a tagged maker can add makers and take themselves out, but nobody else", async () => {
  const site = three();
  assert.deepEqual((await edit(site, OTHER, { author: "@Other & Spiz" })).body, others(["Mod"]));
  assert.deepEqual((await edit(site, OTHER, { ...AS_IS, author: "@Other & @Mod" })).body, others(["Spiz"]));
  assert.deepEqual((await edit(site, OTHER, { author: "", makers: [] })).body, others(["Mod", "Spiz"]));
  // Leaving the tag off is taking it out too
  assert.deepEqual((await edit(site, OTHER, { ...AS_IS, author: "@Other, Spiz, & Mod" })).body, others(["Mod"]));
  assert.equal(line(site).edits, undefined);
  assert.equal((await edit(site, OTHER, { ...AS_IS, name: "Theirs" })).status, 200);
  // Nor can they change the name someone else goes by
  assert.deepEqual((await edit(site, OTHER, { author: "@Other, Spiz, & @Moddy", makers: [...MAKERS, { id: MOD.id, name: "Moddy" }] })).body, others(["Mod"]));
  // Another name for themselves, a tag for a name without one, and one more maker
  const more = { author: "@Me, @Spiz, @Mod, & Boo", makers: [{ id: OTHER.id, name: "Me" }, { id: PLAYER.id, name: "Spiz" }, { id: MOD.id, name: "Mod" }] };
  assert.equal((await edit(site, OTHER, more)).status, 200);
  assert.equal(line(site).author, "Me, Spiz, Mod, & Boo");
  assert.equal((await edit(site, OTHER, { author: "@Spiz, @Mod, & Boo", makers: more.makers.slice(1) })).status, 200);
  assert.deepEqual(line(site).makers.map((m) => m.name), ["Spiz", "Mod"]);
});

test("its sender and admins can take makers out, an admin who's tagged too", async () => {
  for (const who of [PLAYER, ADMIN]) assert.equal((await edit(three(), who, { author: "", makers: [] })).status, 200);
  const site = three(), all = { author: `${AS_IS.author} & @Admin`, makers: [...AS_IS.makers, { id: ADMIN.id, name: "Admin" }] };
  assert.equal((await edit(site, PLAYER, all)).status, 200);
  assert.equal((await edit(site, ADMIN, { author: "@Admin", makers: [{ id: ADMIN.id, name: "Admin" }] })).status, 200);
});

test("a tagged maker can't take others out with undo or redo either", async () => {
  const site = tagged(), step = (who, more = {}) => site.post("/api/courses/undo", who, { id: "1", reason: "Back", ...more });
  assert.equal((await edit(site, PLAYER, { author: "@Other & Spiz" })).status, 200);
  assert.deepEqual((await step(OTHER)).body, others(["Spiz"]));
  assert.equal((await step(PLAYER)).status, 200);
  // Redoing it puts Spiz back, which is fine, and so is undoing a change to anything else
  assert.equal((await step(OTHER, { redo: true })).status, 200);
  assert.equal((await edit(site, OTHER, { author: "@Other & Spiz", name: "Theirs" })).status, 200);
  assert.equal((await step(OTHER)).status, 200);
  assert.equal(line(site).author, "Other & Spiz");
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

test("the line under a post names its course makers", async () => {
  const said = async (site, more) => {
    assert.equal((await edit(site, PLAYER, { ...more, name: "Renamed" })).status, 200);
    return site.posts.filter((p) => p.channel === "edits").map(cardOf).at(-1).makers;
  };
  assert.equal(await said(tagged()), `Course Maker: <@${OTHER.id}>`);
  assert.equal(await said(three(), AS_IS), `Course Makers: <@${OTHER.id}>, Spiz, & <@${MOD.id}>`);
  // With nobody tagged, or nobody entered, too
  assert.equal(await said(tagged(), { author: "Spiz & Boo", makers: [] }), "Course Makers: Spiz & Boo");
  assert.equal(await said(tagged(), { author: "", makers: [] }), "Course Maker: Anonymous");
});

test("a new course's post has its name beside its map, and its makers once", async () => {
  const post = async (author, makers) => {
    const site = tagged();
    const { status, body } = await site.post("/api/courses/submit", PLAYER, { log: LOG, name: "Fresh-one", author, makers, map: "hanamura", difficulty: "", description: "", video: "" });
    assert.equal(status, 200, JSON.stringify(body));
    const [p] = site.posts.filter((x) => x.channel === "courses");
    const card = cardOf(p);
    assert.deepEqual(card.under, [10, 1]); // the makers, then the button
    assert.deepEqual(card.fields.map((f) => f.name), ["Course name", "Map", "Difficulty", "Checkpoints", "Hints", "Elements", "Sent by", "Video"]);
    assert.equal(card.fields[0].value, "Fresh\\-one");
    return [card.makers, p.allowed_mentions.users];
  };
  assert.deepEqual(await post("@Other", MAKERS), [`Course Maker: <@${OTHER.id}>`, [OTHER.id]]);
  assert.deepEqual(await post("Someone", []), ["Course Maker: Someone", []]);
  assert.deepEqual(await post("", []), ["Course Maker: Anonymous", []]);
});
