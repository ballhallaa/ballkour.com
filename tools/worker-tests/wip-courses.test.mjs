// WIP courses (see "WIP courses" in cloudflare/worker.js): only their owner and the makers they tag can see, open, or save
// them, and a save never overwrites one someone else saved meanwhile without saying so
import assert from "node:assert/strict";
import test from "node:test";
import { ADMIN, MOD, OTHER, PLAYER, PRIVATE_REPO, REPO, makeSite, quietly } from "./harness.mjs";

const API = "/api/wip-courses";
const TEXT = '{\n  "courseDataVersion": 1, // mine\n  "name": "Sky"\n}';
const wip = (more = {}) => ({ action: "save", name: "Sky", map: "rialto", author: "Player", makers: [], cps: 4, text: TEXT, ...more });
const tagged = { author: "@Other & Player", makers: [{ id: OTHER.id, name: "Other" }] };
const list = async (site, who) => (await site.ask("GET", API, { as: who })).body.courses;
const open = (site, who, id) => site.ask("GET", `${API}?id=${id}`, { as: who });
const texts = (site) => site.files(PRIVATE_REPO).filter((f) => f.startsWith("wip-courses/"));
const save = async (site, who, more) => {
  const { status, body } = await site.post(API, who, wip(more));
  assert.equal(status, 200, JSON.stringify(body));
  return body.course;
};

test("a WIP course is kept in the private repo, under its owner's Discord ID, and only they see it", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  assert.deepEqual([c.name, c.map, c.cps, c.v, c.mine], ["Sky", "rialto", 4, 1, true]);
  assert.equal(texts(site).length, 1);
  assert.match(texts(site)[0], new RegExp(`^wip-courses/${PLAYER.id}/[0-9a-f]{12}\\.txt$`));
  assert.ok(site.commits.every((x) => x.repo !== REPO));
  assert.deepEqual(site.posts, []);
  assert.deepEqual((await list(site, PLAYER)).map((x) => x.id), [c.id]);
  assert.equal((await open(site, PLAYER, c.id)).body.text, TEXT);
  // Not a moderator or an admin either
  for (const who of [OTHER, MOD, ADMIN]) {
    assert.deepEqual(await list(site, who), []);
    for (const got of [await open(site, who, c.id), await site.post(API, who, wip({ id: c.id, v: 1 })), await site.post(API, who, { action: "delete", id: c.id })])
      assert.deepEqual([got.status, got.body], [404, { error: "gone" }]);
  }
  for (const path of [API, `${API}?id=${c.id}`]) assert.equal((await site.ask("GET", path)).status, 401);
});

test("someone tagged can open and save it, but not delete it, and no longer once the tag's off", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged);
  assert.deepEqual(c.with.map((p) => p.name), ["Other"]);
  const [theirs] = await list(site, OTHER);
  assert.deepEqual([theirs.id, theirs.mine, theirs.from.name, theirs.by.name], [c.id, false, "Player", "Player"]);
  assert.doesNotMatch(JSON.stringify(theirs), /\d{17}/);
  const again = await save(site, OTHER, { ...tagged, id: c.id, v: 1, text: TEXT.replace("mine", "ours") });
  assert.equal(again.v, 2);
  assert.match((await open(site, PLAYER, c.id)).body.text, /ours/);
  const [mine] = await list(site, PLAYER);
  assert.deepEqual([mine.mine, mine.by.name], [true, "Other"]);
  // The text before it is off the branch, and it's still its owner's
  assert.equal(texts(site).length, 1);
  assert.ok(texts(site)[0].startsWith(`wip-courses/${PLAYER.id}/`));
  assert.deepEqual((await site.post(API, OTHER, { action: "delete", id: c.id })).body, { error: "mine" });
  await save(site, PLAYER, { id: c.id, v: 2 });
  assert.deepEqual(await list(site, OTHER), []);
  assert.equal((await open(site, OTHER, c.id)).status, 404);
});

test("a save over one that changed since it was opened is turned down, unless it's asked for", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged);
  await save(site, OTHER, { ...tagged, id: c.id, v: 1, name: "Sky 2" });
  const late = await site.post(API, PLAYER, wip({ ...tagged, id: c.id, v: 1, name: "Sky 3" }));
  assert.equal(late.status, 409);
  assert.deepEqual([late.body.error, late.body.course.name, late.body.course.by.name], ["changed", "Sky 2", "Other"]);
  assert.equal(texts(site).length, 1);
  const over = await save(site, PLAYER, { ...tagged, id: c.id, v: 1, name: "Sky 3", over: true });
  assert.deepEqual([over.v, over.name], [3, "Sky 3"]);
});

test("deleting it takes it off the list and its text off the branch", async () => {
  const site = makeSite(), a = await save(site, PLAYER), b = await save(site, PLAYER, { name: "Sea" });
  assert.deepEqual((await site.post(API, PLAYER, { action: "delete", id: a.id })).body.courses.map((c) => c.id), [b.id]);
  assert.equal(texts(site).length, 1);
  assert.equal((await open(site, PLAYER, a.id)).status, 404);
});

test("someone tagged can add makers and take themselves out, but nobody else", async () => {
  const site = makeSite(), mod = { id: MOD.id, name: "Mod" };
  const all = { author: "@Other, Player, & @Mod", makers: [...tagged.makers, mod] }, c = await save(site, PLAYER, all);
  for (const over of [false, true])
    assert.deepEqual((await site.post(API, OTHER, wip({ ...tagged, author: "@Other", id: c.id, v: 1, over }))).body, { error: "makers", names: ["Mod", "Player"] });
  assert.equal(texts(site).length, 1);
  assert.equal((await save(site, OTHER, { ...all, author: "@Other, Player, @Mod, & Boo", id: c.id, v: 1 })).v, 2);
  await save(site, OTHER, { author: "Player, @Mod, & Boo", makers: [mod], id: c.id, v: 2 });
  assert.deepEqual([(await list(site, OTHER)).length, (await list(site, MOD)).length], [0, 1]);
  await save(site, PLAYER, { id: c.id, v: 3 });
  assert.deepEqual(await list(site, MOD), []);
});

test("a published one only leaves the list when nobody saved it since", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged);
  await save(site, OTHER, { ...tagged, id: c.id, v: 1 });
  assert.deepEqual((await site.post(API, PLAYER, { action: "delete", id: c.id, v: 1 })).body, { error: "changed" });
  assert.equal((await list(site, PLAYER)).length, 1);
  assert.deepEqual((await site.post(API, PLAYER, { action: "delete", id: c.id, v: 2 })).body, { courses: [] });
});

test("when GitHub doesn't take the list, the save says so and leaves nothing behind", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  site.intercept = (url, init) => (init.method === "PUT" && url.pathname.endsWith("/wip-courses.json") ? new Response("no", { status: 500 }) : null);
  const { out } = await quietly(() => site.post(API, PLAYER, wip({ id: c.id, v: 1, text: TEXT.replace("mine", "new") })));
  assert.deepEqual([out.status, out.body], [502, { error: "off" }]);
  site.intercept = null;
  assert.equal(texts(site).length, 1);
  assert.equal((await open(site, PLAYER, c.id)).body.text, TEXT);
});

test("tags in the text stay the site's own tokens, never Discord IDs", async () => {
  const site = makeSite({ env: { REF_SECRET: "a secret for the refs", DATA_REFS: "on" } });
  const ref = (await site.ask("GET", "/api/me", { as: OTHER })).body.user.id;
  assert.match(ref, /^#[\w-]{27}$/);
  const text = `{ "detailsVersion": 1, "makers": [{ "id": "${ref}", "name": "Other" }], "courseData": { "courseDataVersion": 1 /* ${ref} */ } }`;
  const c = await save(site, PLAYER, { ...tagged, makers: [{ id: ref, name: "Other" }], text });
  assert.deepEqual((await list(site, OTHER)).map((x) => x.id), [c.id]);
  assert.equal((await open(site, OTHER, c.id)).body.text, text);
});

test("the people on the list come with their ref and their Discord picture, never their ID", async () => {
  const site = makeSite(), refs = {};
  for (const who of [PLAYER, OTHER]) refs[who.name] = (await site.ask("GET", "/api/me", { as: who })).body.user.id;
  const c = await save(site, PLAYER, tagged);
  const [theirs] = await list(site, OTHER), [mine] = await list(site, PLAYER);
  const isThem = (p, name) => { assert.deepEqual([p.id, p.name], [refs[name], name]); assert.match(p.avatar, /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/\d\.png$/); };
  isThem(theirs.from, "Player");
  isThem(theirs.by, "Player");
  assert.deepEqual([theirs.with, mine.from, mine.by, mine.with.length], [[], null, null, 1]);
  isThem(mine.with[0], "Other");
  assert.match(refs.Other, /^#[\w-]{27}$/);
  assert.doesNotMatch(JSON.stringify([theirs, mine]), /\d{17}/);
  // Discord not answering takes the pictures away, not the list
  const down = makeSite();
  down.intercept = (url) => (/\/members\/\d+$/.test(url.pathname) ? new Response("{}", { status: 404 }) : null);
  down.write("wip-courses.json", site.read("wip-courses.json", PRIVATE_REPO), PRIVATE_REPO);
  assert.deepEqual((await list(down, PLAYER)).map((x) => [x.with[0].name, x.with[0].avatar]), [["Other", ""]]);
});

test("what isn't a course, is too big, or is one too many is turned down", async () => {
  const site = makeSite();
  for (const [more, error] of [[{ text: "hello" }, "bad"], [{ text: "" }, "bad"], [{ name: " " }, "bad"], [{ text: `${TEXT}//${"x".repeat(900 * 1024)}` }, "big"], [{ action: "?" }, "bad"]])
    assert.deepEqual((await site.post(API, PLAYER, wip(more))).body, { error });
  assert.equal((await site.ask("POST", API, { as: PLAYER, body: wip(), headers: { Origin: "https://example.com" } })).status, 403);
  const c = await save(site, PLAYER), lines = site.read("wip-courses.json", PRIVATE_REPO);
  site.write("wip-courses.json", { courses: Array.from({ length: 50 }, (_, i) => ({ ...lines.courses[0], id: i ? `x${i}` : c.id })) }, PRIVATE_REPO);
  assert.deepEqual((await site.post(API, PLAYER, wip())).body, { error: "full" });
  assert.equal((await save(site, PLAYER, { id: c.id, v: 1 })).v, 2);
});
