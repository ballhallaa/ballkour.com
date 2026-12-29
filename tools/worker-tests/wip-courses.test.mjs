// WIP courses (see "WIP courses" in cloudflare/worker.js): only their owner and the makers they tag can see, open, or save
// them, and a save never overwrites one someone else saved meanwhile without saying so
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { ADMIN, MOD, OTHER, PLAYER, PRIVATE_REPO, REPO, makeSite, quietly } from "./harness.mjs";

const I = createRequire(import.meta.url)("../../editor/import.js");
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

test("the list says who made each one, and how many hints and objects it has when the page counted them", async () => {
  const site = makeSite(), objects = [["ed.objGoalOrb", 90], ["ed.objAntiOrb", 26]];
  const c = await save(site, PLAYER, { ...tagged, hints: 12, objects });
  for (const who of [PLAYER, OTHER]) {
    const [x] = await list(site, who);
    assert.deepEqual([x.hints, x.objects, x.author, x.makers.map((m) => m.name)], [12, objects, "Other & Player", ["Other"]]);
  }
  for (const bad of [{ hints: 12 }, { hints: -1, objects }, { hints: 1, objects: [["<b>", 1]] }, { hints: 1, objects: [["ed.objGoalOrb", "9"]] }, { hints: 1, objects: {} }]) {
    const [{ v }] = await list(site, PLAYER), x = await save(site, PLAYER, { ...tagged, ...bad, id: c.id, v });
    assert.deepEqual([x.hints, x.objects], [undefined, undefined], JSON.stringify(bad));
  }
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

test("someone newly tagged gets one DM, with the course's private link", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  assert.deepEqual(site.dms, []);
  await save(site, PLAYER, { ...tagged, id: c.id, v: 1 });
  assert.deepEqual(site.dms.map((d) => d.to), [OTHER.id]);
  const [{ embeds: [embed], components }] = site.dms, [mine] = await list(site, PLAYER);
  assert.equal(embed.title, "You're tagged in a WIP course: 🇮🇹 Sky");
  assert.equal(embed.fields[0].value, `<@${PLAYER.id}>`);
  assert.deepEqual(embed.fields.slice(1).map((f) => [f.name, f.value]), [["Map", "Rialto"], ["Made by", `<@${OTHER.id}> & Player`]]);
  assert.match(embed.description, /\[ballkour\.com\]\(https:\/\/ballkour\.com\/make-course\)/);
  assert.equal(components[0].components[0].url, `https://ballkour.com/courses/wip/${mine.key}`);
  // Not for their own save, the next one, or a tag that was off for a while. Whoever they add gets one, not the owner.
  await save(site, OTHER, { ...tagged, id: c.id, v: 2 });
  await save(site, PLAYER, { id: c.id, v: 3 });
  await save(site, PLAYER, { ...tagged, id: c.id, v: 4 });
  assert.equal(site.dms.length, 1);
  await save(site, OTHER, { author: "@Other, @Player, & @Mod", makers: [...tagged.makers, { id: PLAYER.id, name: "Player" }, { id: MOD.id, name: "Mod" }], id: c.id, v: 5 });
  assert.deepEqual(site.dms.slice(1).map((d) => [d.to, d.embeds[0].fields[0].value]), [[MOD.id, `<@${OTHER.id}>`]]);
  assert.deepEqual(site.posts, []);
  assert.doesNotMatch(JSON.stringify(await list(site, PLAYER)), /told/);
});

test("nobody gets a DM when the save didn't go through, or on the test copy", async () => {
  const site = makeSite();
  site.intercept = (url, init) => (init.method === "PUT" && url.pathname.endsWith("/wip-courses.json") ? new Response("no", { status: 500 }) : null);
  await quietly(() => site.post(API, PLAYER, wip(tagged)));
  const copy = makeSite({ env: { NOTIFY_PLAYERS: "" } });
  await save(copy, PLAYER, tagged);
  assert.deepEqual([site.dms, copy.dms], [[], []]);
});

test("its private link shows it to anyone, comments and all, but not who saved it, and changes nothing", async () => {
  const site = makeSite(), text = TEXT.replace('"Sky"', '"Sky" /* a secret\n spot */,\n  "video": "https://youtu.be/x"');
  const c = await save(site, PLAYER, { author: "@Other", makers: tagged.makers, text }), [{ key }] = await list(site, PLAYER);
  assert.match(key, new RegExp(`^${c.id}[\\w-]{16}$`));
  const at = (who) => site.ask("GET", `${API}?key=${key}`, { as: who });
  const { status, body } = await at(null);
  assert.equal(status, 200);
  assert.deepEqual([body.course.name, body.course.map, body.course.cps, body.course.author, body.course.makers.map((m) => m.name), body.course.id], ["Sky", "rialto", 4, "Other", ["Other"], undefined]);
  assert.doesNotMatch(JSON.stringify(body), /Player|\d{17}/);
  assert.equal(body.text, text);
  assert.equal((await at(MOD)).body.course.id, undefined);
  for (const who of [PLAYER, OTHER]) assert.deepEqual([(await at(who)).body.course.id, (await at(who)).body.text], [c.id, text]);
  // The key isn't a way to change it
  assert.equal((await site.ask("POST", `${API}?key=${key}`, { body: wip({ id: c.id, v: 1 }) })).status, 401);
  // The same link has the newest save, and stops working once the course is off the list
  await save(site, PLAYER, { id: c.id, v: 1, name: "Sea" });
  assert.deepEqual([(await at(null)).body.course.name, (await list(site, PLAYER))[0].key], ["Sea", key]);
  await site.post(API, PLAYER, { action: "delete", id: c.id });
  assert.deepEqual([(await at(null)).status, (await at(null)).body], [404, { error: "gone" }]);
});

test("a private link can't be guessed from a course's id, and its page stays out of search engines", async () => {
  const site = makeSite(), c = await save(site, PLAYER), [{ key }] = await list(site, PLAYER);
  for (const k of ["", c.id, `${c.id}${"A".repeat(16)}`, `${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`, `${"0".repeat(12)}${key.slice(12)}`])
    assert.deepEqual((await site.ask("GET", `${API}?key=${k}`)).body, { error: "gone" });
  const busy = makeSite({ env: { MEMBERS_LIMIT: { limit: async () => ({ success: false }) } } });
  assert.equal((await busy.ask("GET", `${API}?key=${key}`)).status, 429);
});

test("its owner can give it a new private link, and the old one stops working right away", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged), [{ key: old }] = await list(site, PLAYER);
  const status = async (key) => (await site.ask("GET", `${API}?key=${key}`)).status;
  assert.equal(await status(old), 200);
  assert.deepEqual((await site.post(API, OTHER, { action: "link", id: c.id })).body, { error: "mine" });
  assert.deepEqual((await site.post(API, MOD, { action: "link", id: c.id })).body, { error: "gone" });
  assert.equal(await status(old), 200);
  const { body } = await site.post(API, PLAYER, { action: "link", id: c.id }), key = body.courses[0].key;
  assert.notEqual(key, old);
  assert.deepEqual([await status(old), await status(key), (await list(site, OTHER))[0].key], [404, 200, key]);
  // A save keeps the new one, and nobody's told they saved an older course
  await save(site, OTHER, { ...tagged, id: c.id, v: 1 });
  assert.deepEqual([await status(old), await status(key), (await list(site, PLAYER))[0].key], [404, 200, key]);
  const again = (await site.post(API, PLAYER, { action: "link", id: c.id })).body.courses[0].key;
  assert.equal(new Set([old, key, again]).size, 3);
});

test("a course that's only been started can be saved, and then gets what was built", async () => {
  const text = I.blankDetails({ map: "rialto", mapName: "Rialto", team: 1, point: 0, makers: ["Player"] });
  const site = makeSite(), c = await save(site, PLAYER, { name: "New Course", cps: 0, hints: 0, objects: [], text });
  assert.deepEqual([c.name, c.map, c.cps, c.hints, c.objects], ["New Course", "rialto", 0, 0, []]);
  assert.deepEqual(I.blankCourse((await open(site, PLAYER, c.id)).body.text), { map: "rialto", team: 1, point: 0, makers: ["Player"] });
  // Even with nothing picked
  const none = await save(site, PLAYER, { name: "New Course", map: "", author: "", cps: 0, hints: 0, objects: [], text: I.blankDetails({ map: "", mapName: "", team: 1, point: 0, makers: ["Anonymous"] }) });
  assert.deepEqual([none.map, none.author, none.cps], ["", "Anonymous", 0]);
  await site.post(API, PLAYER, { action: "delete", id: none.id });
  const built = await save(site, PLAYER, { id: c.id, v: 1 });
  assert.deepEqual([built.id, built.name, built.cps, (await list(site, PLAYER)).length], [c.id, "Sky", 4, 1]);
});
