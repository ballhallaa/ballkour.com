// The comments a maker types in their course's Course data: kept privately, and given back only to whoever can change
// the course (see "Comments in the course data" in cloudflare/worker.js)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ADMIN, COURSES, OTHER, PLAYER, PRIVATE_REPO, REPO, makeSite, quietly } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const layout = (x) => I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 1, name: "Hundred", author: "Someone", map: "Hanamura", mode: "Skirmish",
  lobby: { spot: [1, 2, 3], angle: 4, tilt: 5 },
  checkpoints: [{ at: [0, 1, 2], abilities: [7, 1], goalOrbs: [{ at: [1.23, 4, 5], size: 1.5 }] }, { at: [x, 1, 2], abilities: [0, 1], colors: [1, 2, 3], rules: 10 }, { at: [20, 1, 2] }],
  hints: [{ cp: 0, points: [[0, 1, 2], [3, 1.5, 2]], times: [0, 0.11], actions: [[0.3, 0.55, 4], [0.6, 1, 1]], anchors: [null, [1, 2, 3]] }] })));
const noted = (text, said) => text.replace('"team": 1,', `"team": 1, // ${said}`);
const lines = (text) => I.latestExport(text).map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const edit = (site, who, more) => site.post("/api/courses/edit", who, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", ...more });
const get = async (site, who) => (await site.ask("GET", "/api/courses/data?id=100", { as: who })).body;
const line = (site) => site.read(COURSES).courses.find((c) => c.n === 100);
const A = layout(10), B = layout(11);

test("a new layout's comments are kept privately, and come back as the same layout", async () => {
  const site = makeSite(), text = noted(A, "the far spawn");
  const { status, body } = await edit(site, PLAYER, { log: lines(text), notes: text, reason: "new" });
  assert.equal(status, 200, JSON.stringify(body));
  for (const c of site.commits) if (c.repo === REPO) for (const f of c.files) assert.ok(!JSON.stringify(site.read(f)).includes("the far spawn"), f);
  assert.ok(!JSON.stringify(site.posts).includes("the far spawn"));
  const got = await get(site, PLAYER);
  assert.equal(got.notes, text.trim());
  assert.equal(got.export, line(site).export);
  // The export kept on the data branch and the course data it was made from are one layout to the form
  assert.equal(I.layoutKey(I.courseData(I.parseExport(I.latestExport(got.log)))), I.layoutKey(got.notes));
  assert.notEqual(I.layoutKey(B), I.layoutKey(A));
});

test("only whoever can change the course gets them", async () => {
  const site = makeSite(), text = noted(A, "secret");
  await edit(site, PLAYER, { log: lines(text), notes: text, reason: "new" });
  assert.equal((await get(site, null)).error, "login");
  assert.equal((await get(site, OTHER)).error, "mine");
  assert.equal((await get(site, ADMIN)).notes, text.trim());
  assert.equal((await edit(site, OTHER, { notes: "mine now" })).body.error, "mine");
  assert.equal((await get(site, PLAYER)).notes, text.trim());
});

test("changing just the comments saves them, with no reason, post, or change to the course", async () => {
  const site = makeSite();
  await edit(site, PLAYER, { log: lines(A), reason: "new" });
  const before = JSON.stringify(line(site)), posts = site.posts.length, runs = site.workflows.length;
  const one = noted(A, "one");
  assert.deepEqual((await edit(site, PLAYER, { notes: one })).body.changed, []);
  assert.equal((await get(site, PLAYER)).notes, one.trim());
  assert.equal((await edit(site, PLAYER, { notes: one })).body.error, "nothing");
  assert.equal((await edit(site, PLAYER, { notes: "" })).status, 200);
  assert.equal((await get(site, PLAYER)).notes, "");
  assert.deepEqual([JSON.stringify(line(site)), site.posts.length, site.workflows.length], [before, posts, runs]);
});

test("each layout has its own, so undoing one brings its comments back", async () => {
  const site = makeSite(), a = noted(A, "on A"), b = noted(B, "on B");
  await edit(site, PLAYER, { log: lines(a), notes: a, reason: "A" });
  await edit(site, PLAYER, { log: lines(b), notes: b, reason: "B" });
  assert.equal((await get(site, PLAYER)).notes, b.trim());
  const undone = await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "back" });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal((await get(site, PLAYER)).notes, a.trim());
});

test("when they can't be kept, nothing is saved", async () => {
  const site = makeSite(), text = noted(A, "x"), before = JSON.stringify(line(site));
  site.intercept = (url, init) => (init.method === "PUT" && url.pathname.includes("/course-data/") ? new Response("{}", { status: 500 }) : null);
  const { out } = await quietly(() => edit(site, PLAYER, { log: lines(text), notes: text, reason: "new" }));
  assert.deepEqual([out.status, out.body.error, JSON.stringify(line(site))], [502, "notes", before]);
  site.intercept = null;
  const big = await edit(site, PLAYER, { log: lines(text), notes: `${text}// ${"x".repeat(950 * 1024)}`, reason: "new" });
  assert.deepEqual([big.body.error, JSON.stringify(line(site))], ["notes", before]);
});

test("a new course's comments are kept too, and a layout with no export has none", async () => {
  const site = makeSite(), text = noted(B, "first try").replace(/\n/g, "\r\n");
  const sent = await site.post("/api/courses/submit", OTHER, { log: lines(text), notes: text, name: "Fresh", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const got = await site.ask("GET", `/api/courses/data?id=${sent.body.course.id}`, { as: OTHER });
  assert.equal(got.body.notes, noted(B, "first try").trim());
  const old = makeSite({ files: { [COURSES]: { lastId: 200, courses: [{ ...line(makeSite()), export: undefined }] } } });
  assert.deepEqual(await get(old, PLAYER), { ok: true });
  assert.ok(site.commits.some((c) => c.repo === PRIVATE_REPO && c.files[0].startsWith("course-data/")));
});

test("the layout one of the first courses was made with has comments too, and isn't a new one", async () => {
  const made = makeSite();
  await edit(made, PLAYER, { log: lines(A), reason: "to get its export" });
  const hash = line(made).export, { export: _, ...first } = line(makeSite());
  const site = makeSite({ files: { [COURSES]: { lastId: 200, courses: [{ ...first, base: hash }] }, [`exports/${hash}.txt`]: made.read(`exports/${hash}.txt`) } });
  const text = noted(A, "from the start"), before = JSON.stringify(line(site));
  assert.equal((await get(site, PLAYER)).export, hash);
  // Its own layout again, with comments: they're kept, and it still has no export of its own
  assert.deepEqual((await edit(site, PLAYER, { log: lines(text), notes: text })).body.changed, []);
  assert.deepEqual([(await get(site, PLAYER)).notes, JSON.stringify(line(site)), site.workflows.length], [text.trim(), before, 0]);
  // A new layout, and back
  await edit(site, PLAYER, { log: lines(B), reason: "B" });
  assert.notEqual((await get(site, PLAYER)).export, hash);
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "back" })).status, 200);
  assert.deepEqual([line(site).export, (await get(site, PLAYER)).notes], [undefined, text.trim()]);
});

test("a lobby can be changed in the text, with the comments left as they are", () => {
  const text = noted(A, 'not "lobby": 1 {'), moved = I.dataWithLobby(text, { spot: null, angle: 0, tilt: 0 });
  assert.ok(moved.includes('// not "lobby": 1 {'));
  assert.deepEqual(I.readCourseData(moved).lobby, { spot: null, angle: 0, tilt: 0 });
  const without = '{ // mine\n  "courseDataVersion": 1, "checkpoints": [{ "at": [0, 0, 0], "abilities": [7, 1] }, { "at": [1, 0, 0] }] }';
  assert.deepEqual(I.readCourseData(I.dataWithLobby(without, { spot: [1, 2, 3], angle: 4, tilt: 5 })).lobby, { spot: [1, 2, 3], angle: 4, tilt: 5 });
});
