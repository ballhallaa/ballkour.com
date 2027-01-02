// The roles members pick to be told about courses: New Courses for a new one, and Course Updates and the course's own for anything after that
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ADMIN, COURSES, COURSE_UPDATES_ROLE, NEW_COURSE_ROLE, OTHER, PLAYER, cardOf, course, makeSite, quietly } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const TEXT = I.courseData(I.readCourseData(JSON.stringify({ ballkourCourse: 1, name: "Fresh", author: "Other", map: "Hanamura", mode: "Skirmish",
  checkpoints: [{ at: [0, 1, 2], abilities: [7, 1] }, { at: [10, 1, 2], abilities: [0, 1] }, { at: [20, 1, 2] }], hints: [] })));
const LOG = I.latestExport(TEXT).map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const MAKERS = { author: "Other", makers: [{ id: OTHER.id, name: "Other" }] };
const make = (env = {}) => makeSite({ env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null, ...env }, files: { [COURSES]: { lastId: 200, courses: [course(1, "Remake", MAKERS), course(100, "Hundred", { export: "b".repeat(32) })] },
  [`exports/${"a".repeat(32)}.txt`]: "a layout" } });
const edit = (site, more) => site.post("/api/courses/edit", PLAYER, { id: "1", name: "Remake", author: "@Other", makers: MAKERS.makers, map: "hanamura", difficulty: "", description: "", video: "", ...more });
const STEPS = [
  ["changed", (site) => edit(site, { description: "Long" })],
  ["undone", (site) => site.post("/api/courses/undo", PLAYER, { id: "1", reason: "No" })],
  ["redone", (site) => site.post("/api/courses/undo", PLAYER, { id: "1", redo: true, reason: "Yes" })],
  ["marked broken", (site) => edit(site, { description: "Long", broken: true, brokenReason: "Stuck" })],
  ["fixed", (site) => edit(site, { description: "Long", broken: false })],
  ["archived", (site) => site.post("/api/courses/delete", ADMIN, { id: "1", reason: "Old" })],
  ["restored", (site) => site.post("/api/courses/restore", ADMIN, { id: "1" })],
  ["deleted", (site) => site.post("/api/courses/delete", ADMIN, { id: "1", reason: "Old", purge: true })],
];

const OWN = "300000000000000001";
const withRoles = (site) => Object.assign(site, { roles: [{ id: "300000000000000010", name: "10 🌙 Moon" }, { id: OWN, name: "1 🇯🇵 Remake" }, { id: "300000000000000003", name: "1st place" }] });
const sentTo = (site) => site.posts.filter((p) => p.channel !== "log");

test("everything that happens to a course pings Course Updates, its own role, and its makers, once", async () => {
  const site = withRoles(make());
  const pinged = []; // as each was posted, before any change to it
  site.intercept = (url, init) => { if (/\/channels\/edits\/messages$/.test(url.pathname) && init.method === "POST") pinged.push(JSON.parse(init.body).allowed_mentions); return null; };
  for (const [what, go] of STEPS) {
    site.posts.length = pinged.length = 0;
    const { status, body } = await go(site);
    assert.equal(status, 200, `${what}: ${JSON.stringify(body)}`);
    const [post, ...more] = sentTo(site), goes = /archived|deleted/.test(what), stays = goes ? [COURSE_UPDATES_ROLE] : [COURSE_UPDATES_ROLE, OWN];
    assert.deepEqual([post.channel, more], ["edits", []], what);
    assert.deepEqual(pinged, [{ parse: [], users: [OTHER.id], roles: [COURSE_UPDATES_ROLE, OWN] }], what);
    // Over the box, without the role that's deleted soon after
    assert.equal(post.components[0].content, stays.map((id) => `<@&${id}>`).join(" "), what);
    assert.deepEqual([cardOf(post).makers, cardOf(post).roles], [`Course Maker: <@${OTHER.id}>`, stays], what);
    // The log's copy pings nobody
    assert.deepEqual(site.posts.filter((p) => p.channel === "log").map((p) => [p.allowed_mentions, cardOf(p).roles]), [[{ parse: [] }, stays]], what);
  }
});

test("a course without a role of its own, or when Discord doesn't say, still pings Course Updates", async () => {
  const none = make(), down = withRoles(make());
  down.intercept = (url) => (url.pathname.endsWith("/roles") ? new Response("{}", { status: 500 }) : null);
  for (const site of [none, down]) {
    await quietly(() => edit(site, { description: "Long" }));
    assert.deepEqual(sentTo(site).map((p) => p.allowed_mentions.roles), [[COURSE_UPDATES_ROLE]]);
  }
});

const publish = (site) => site.post("/api/courses/submit", PLAYER, { log: LOG, name: "Fresh", ...MAKERS, author: "@Other", map: "hanamura", difficulty: "", description: "", video: "" });

test("a new course pings New Courses, and its makers", async () => {
  const site = make(), { status, body } = await publish(site);
  assert.equal(status, 200, JSON.stringify(body));
  const posts = site.posts.filter((p) => p.channel !== "log");
  assert.deepEqual(posts.map((p) => [p.channel, p.allowed_mentions, cardOf(p).roles]), [["courses", { parse: [], users: [OTHER.id], roles: [NEW_COURSE_ROLE] }, [NEW_COURSE_ROLE]]]);
});

test("a hidden course that's deleted pings nobody", async () => {
  const site = make();
  assert.equal((await site.post("/api/courses/hide", ADMIN, { id: "1", reason: "Rude" })).status, 200);
  site.posts.length = 0;
  assert.equal((await site.post("/api/courses/delete", ADMIN, { id: "1", reason: "Rude", purge: true })).status, 200);
  assert.deepEqual(site.posts.map((p) => [p.channel, p.allowed_mentions]), [["log", { parse: [] }]]);
});

test("without the roles, only the makers are pinged", async () => {
  const site = make({ COURSE_UPDATES_ROLE: "", NEW_COURSE_ROLE: "" });
  await publish(site);
  await edit(site, { description: "Long" });
  const posts = site.posts.filter((p) => p.channel !== "log");
  assert.deepEqual(posts.map((p) => [p.channel, p.allowed_mentions, cardOf(p).roles]), ["courses", "edits"].map((ch) => [ch, { parse: [], users: [OTHER.id] }, undefined]));
});
