// WIP courses (see "WIP courses" in cloudflare/worker.js): only their owner and the makers they tag can see, open, or save
// them, and a save never overwrites one someone else saved meanwhile without saying so
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { ADMIN, MOD, OTHER, PLAYER, PRIVATE_REPO, REPO, makeSite, quietly } from "./harness.mjs";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
const API = "/api/wip-courses";
// Where the Worker keeps its copy of the list
const KEPT = `https://ballkour.com/__cache/v${/const CACHE_VERSION = (\d+)/.exec(readFileSync(new URL("../../cloudflare/worker.js", import.meta.url), "utf8"))[1]}/wip-courses`;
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
  // The text before it stays for Undo, and they're still its owner's
  assert.equal(texts(site).length, 2);
  assert.ok(texts(site).every((f) => f.startsWith(`wip-courses/${PLAYER.id}/`)));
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
  assert.equal(texts(site).length, 2);
  const over = await save(site, PLAYER, { ...tagged, id: c.id, v: 1, name: "Sky 3", over: true });
  assert.deepEqual([over.v, over.name], [3, "Sky 3"]);
});

test("a deleted one can be restored by its owner and the makers it tags, whole", async () => {
  const site = makeSite(), a = await save(site, PLAYER, tagged), b = await save(site, PLAYER, { name: "Sea" });
  await save(site, OTHER, { ...tagged, id: a.id, v: 1, name: "Sky 2", text: TEXT.replace("mine", "newer") });
  const [had] = await list(site, OTHER), key = `${API}?key=${had.key}`;
  const { body } = await site.post(API, PLAYER, { action: "delete", id: a.id });
  assert.deepEqual([body.courses.map((c) => c.id), body.deleted.map((c) => [c.id, c.name, c.mine, c.key])], [[b.id], [[a.id, "Sky 2", true, undefined]]]);
  const { at, until } = body.deleted[0].gone;
  assert.equal(Date.parse(until) - Date.parse(at), 90 * 864e5);
  // Meanwhile it can't be opened, saved, or looked at, and only its makers know of it
  assert.deepEqual([(await open(site, PLAYER, a.id)).status, (await site.ask("GET", key)).status, (await site.post(API, OTHER, wip({ ...tagged, id: a.id, v: 2 }))).body], [404, 404, { error: "gone" }]);
  for (const who of [MOD, ADMIN]) {
    assert.deepEqual((await site.ask("GET", API, { as: who })).body, { courses: [] });
    assert.deepEqual((await site.post(API, who, { action: "restore", id: a.id })).body, { error: "gone" });
  }
  const seen = (await site.ask("GET", API, { as: OTHER })).body;
  assert.deepEqual([seen.courses, seen.deleted.map((c) => [c.id, c.mine, c.from.name])], [[], [[a.id, false, "Player"]]]);
  assert.doesNotMatch(JSON.stringify(seen), /\d{17}/);
  const back = await site.post(API, OTHER, { action: "restore", id: a.id });
  assert.deepEqual([back.status, back.body], [200, { courses: [had] }]);
  assert.match((await open(site, PLAYER, a.id)).body.text, /newer/);
  assert.equal((await site.ask("GET", key)).status, 200);
  assert.equal((await step(site, PLAYER, a.id, 2)).body.text, TEXT);
  assert.deepEqual((await site.post(API, PLAYER, { action: "restore", id: a.id })).body, { error: "gone" });
  assert.doesNotMatch(JSON.stringify(site.read("wip-courses.json", PRIVATE_REPO)), /deletedAt/);
});

test("after 90 days a deleted one can't be restored, and the daily run takes it and its texts out", async () => {
  const site = makeSite(), DAY = 864e5, old = await save(site, PLAYER), newer = await save(site, PLAYER, { name: "Sea" });
  await save(site, PLAYER, { id: old.id, v: 1, name: "Sky 2", text: TEXT.replace("mine", "newer") });
  await site.post(API, PLAYER, { action: "delete", ids: [old.id, newer.id] });
  assert.equal(texts(site).length, 3);
  const ago = (days) => new Date(Date.now() - days * DAY).toISOString(), deletedAt = { [old.id]: ago(90.01), [newer.id]: ago(89.9) };
  const data = site.read("wip-courses.json", PRIVATE_REPO);
  for (const c of data.deleted) c.deletedAt = deletedAt[c.id];
  site.write("wip-courses.json", data, PRIVATE_REPO);
  site.remember(KEPT, JSON.stringify(data));
  assert.deepEqual((await site.ask("GET", API, { as: PLAYER })).body.deleted.map((c) => c.id), [newer.id]);
  assert.deepEqual((await site.post(API, PLAYER, { action: "restore", id: old.id })).body, { error: "gone" });
  // When its texts can't be taken out, it's left for the next day
  site.intercept = (url, init) => (url.pathname === "/graphql" && init.body.includes("createCommitOnBranch") ? new Response("no", { status: 500 }) : null);
  await quietly(() => site.cron("0 0 * * *"));
  assert.equal(site.read("wip-courses.json", PRIVATE_REPO).deleted.length, 2);
  site.intercept = null;
  await quietly(() => site.cron("0 0 * * *"));
  assert.deepEqual(site.read("wip-courses.json", PRIVATE_REPO).deleted.map((c) => c.id), [newer.id]);
  assert.equal(texts(site).length, 1);
  // Nothing to clear out, nothing saved
  const commits = site.commits.length;
  await quietly(() => site.cron("0 0 * * *"));
  assert.equal(site.commits.length, commits);
  assert.deepEqual((await site.post(API, PLAYER, { action: "restore", id: newer.id })).body.courses.map((c) => c.id), [newer.id]);
});

test("one can't be restored while its owner has as many as there can be, and only their last 100 deleted ones are kept", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged), extra = await save(site, PLAYER, { name: "Sea" });
  await site.post(API, PLAYER, { action: "delete", id: c.id });
  const data = site.read("wip-courses.json", PRIVATE_REPO), [gone] = data.deleted;
  data.courses = Array.from({ length: 50 }, (_, i) => ({ ...data.courses[0], id: i ? `x${i}` : extra.id }));
  data.deleted = [gone, { ...gone, id: "theirs", owner: MOD.id }, ...Array.from({ length: 99 }, (_, i) => ({ ...gone, id: `y${i}`, file: `y${i}` }))];
  site.write("wip-courses.json", data, PRIVATE_REPO);
  for (const who of [PLAYER, OTHER]) assert.deepEqual((await site.post(API, who, { action: "restore", id: c.id })).body, { error: "full" });
  assert.equal(texts(site).length, 2);
  await site.post(API, PLAYER, { action: "delete", ids: [extra.id] });
  const ids = site.read("wip-courses.json", PRIVATE_REPO).deleted.map((x) => x.id);
  assert.deepEqual([ids.length, ids.includes(c.id), ids.includes("theirs"), ids.at(-1)], [101, false, true, extra.id]);
  assert.equal(texts(site).length, 1);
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

test("the list says where a moved lobby is, for one saved before its line had it too", async () => {
  const site = makeSite(), lobby = { spot: [-15.03, 38.71, 1.87], angle: -65.51, tilt: 12.5 };
  const text = (l) => JSON.stringify({ detailsVersion: 1, lobby: l, courseData: { courseDataVersion: 1, checkpoints: [] } });
  const c = await save(site, PLAYER, { ...tagged, text: text(lobby) });
  assert.deepEqual(c.lobby, lobby);
  for (const who of [PLAYER, OTHER]) assert.deepEqual((await list(site, who))[0].lobby, lobby);
  // The usual one isn't said, and Undo brings the moved one back
  for (const [v, l] of [[1, "Default"], [2, { at: "Default", angle: 0, tilt: 0 }]]) assert.equal((await save(site, PLAYER, { ...tagged, id: c.id, v, text: text(l) })).lobby, undefined);
  await step(site, PLAYER, c.id, 3);
  const { body } = await step(site, PLAYER, c.id, 4);
  assert.deepEqual([body.course.lobby, body.courses[0].lobby], [lobby, lobby]);
  // Without it on its line: read from its text, once
  const data = site.read("wip-courses.json", PRIVATE_REPO);
  for (const x of data.courses) delete x.lobby;
  site.write("wip-courses.json", data, PRIVATE_REPO);
  site.remember(KEPT, JSON.stringify(data));
  let reads = 0;
  site.intercept = (url) => { if (url.pathname.endsWith(".txt")) reads++; return null; };
  for (let i = 0; i < 2; i++) assert.deepEqual((await list(site, PLAYER))[0].lobby, lobby);
  assert.equal(reads, 1);
});

test("several can be deleted at once, in one commit, and keep their texts", async () => {
  const site = makeSite(), a = await save(site, PLAYER), b = await save(site, PLAYER, { name: "Sea" }), kept = await save(site, PLAYER, { name: "Kept" });
  await save(site, PLAYER, { id: a.id, v: 1, name: "Sky 2", text: TEXT.replace("mine", "newer") });
  assert.equal(texts(site).length, 4);
  // One that's gone already doesn't stop the rest
  const before = site.commits.length;
  const { status, body } = await site.post(API, PLAYER, { action: "delete", ids: [a.id, b.id, a.id, "0".repeat(12)] });
  assert.deepEqual([status, body.courses.map((c) => c.id), body.deleted.map((c) => c.id).sort()], [200, [kept.id], [a.id, b.id].sort()]);
  assert.equal(texts(site).length, 4);
  assert.deepEqual(site.commits.slice(before).map((c) => [c.message, c.files.length]), [["chore: delete 2 WIP courses", 1]]);
});

test("deleting several takes all of them being yours", async () => {
  const site = makeSite(), theirs = await save(site, PLAYER, tagged), own = await save(site, OTHER, { name: "Own" });
  assert.deepEqual((await site.post(API, OTHER, { action: "delete", ids: [own.id, theirs.id] })).body, { error: "mine" });
  assert.equal((await list(site, OTHER)).length, 2);
  // One they can't see is the same as one that was never there
  assert.deepEqual((await site.post(API, MOD, { action: "delete", ids: [theirs.id] })).body, { error: "gone" });
  for (const ids of [[], "x", [1], Array.from({ length: 51 }, (_, i) => String(i))]) assert.deepEqual((await site.post(API, OTHER, { action: "delete", ids })).body, { error: "bad" });
  assert.equal(texts(site).length, 2);
});

test("a published one only leaves the list when nobody saved it since", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged);
  await save(site, OTHER, { ...tagged, id: c.id, v: 1 });
  assert.deepEqual((await site.post(API, PLAYER, { action: "delete", id: c.id, v: 1 })).body, { error: "changed" });
  assert.equal((await list(site, PLAYER)).length, 1);
  assert.deepEqual((await site.post(API, PLAYER, { action: "delete", id: c.id, v: 2 })).body, { courses: [] });
  // It's a course now, so it isn't kept to restore
  assert.deepEqual(texts(site), []);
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
  site.dms.length = 0;
  await save(site, PLAYER, { ...tagged, id: c.id, v: 1 });
  // And its owner, one with what changed
  assert.deepEqual(site.dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id]);
  site.dms.splice(0, 2, site.dms.find((d) => d.to === OTHER.id));
  const [{ embeds: [embed], components }] = site.dms, [mine] = await list(site, PLAYER);
  assert.equal(embed.title, "You're tagged in a WIP course: 🇮🇹 Sky");
  assert.equal(embed.fields[0].value, `<@${PLAYER.id}>`);
  assert.deepEqual(embed.fields.slice(1).map((f) => [f.name, f.value]), [["Made by", `<@${OTHER.id}> & Player`], ["Map", "Rialto"]]);
  assert.match(embed.description, /\[ballkour\.com\]\(https:\/\/ballkour\.com\/make-course\)/);
  assert.equal(components[0].components[0].url, `https://ballkour.com/courses/wip/${mine.key}`);
  // Not for their own save, the next one, or a tag that was off for a while. Whoever they add gets one, not the owner.
  await save(site, OTHER, { ...tagged, id: c.id, v: 2 });
  await save(site, PLAYER, { id: c.id, v: 3 });
  await save(site, PLAYER, { ...tagged, id: c.id, v: 4 });
  assert.ok(site.dms.slice(1).every((d) => /^WIP course changed/.test(d.embeds[0].title)));
  site.dms.length = 0;
  await save(site, OTHER, { author: "@Other, @Player, & @Mod", makers: [...tagged.makers, { id: PLAYER.id, name: "Player" }, { id: MOD.id, name: "Mod" }], id: c.id, v: 5 });
  assert.deepEqual(site.dms.filter((d) => /tagged/.test(d.embeds[0].title)).map((d) => [d.to, d.embeds[0].fields[0].value]), [[MOD.id, `<@${OTHER.id}>`]]);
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
  const text = I.blankDetails({ map: "Rialto", team: 1, point: 0, makers: ["Player"] });
  const site = makeSite(), c = await save(site, PLAYER, { name: "New Course", cps: 0, hints: 0, objects: [], text });
  assert.deepEqual([c.name, c.map, c.cps, c.hints, c.objects], ["New Course", "rialto", 0, 0, []]);
  assert.deepEqual(I.blankCourse((await open(site, PLAYER, c.id)).body.text), { name: "", map: "Rialto", team: 1, point: 0, makers: ["Player"], difficulty: "", description: "", video: "", hintTexts: [] });
  // Even with nothing picked
  const none = await save(site, PLAYER, { name: "New Course", map: "", author: "", cps: 0, hints: 0, objects: [], text: I.blankDetails({ map: "", team: 1, point: 0, makers: ["Anonymous"] }) });
  assert.deepEqual([none.map, none.author, none.cps], ["", "Anonymous", 0]);
  await site.post(API, PLAYER, { action: "delete", id: none.id });
  const built = await save(site, PLAYER, { id: c.id, v: 1 });
  assert.deepEqual([built.id, built.name, built.cps, (await list(site, PLAYER)).length], [c.id, "Sky", 4, 1]);
});

// Course data as Make a course writes it, from its checkpoints and more of its keys
const cp = (x, more = {}) => ({ at: [x, 10, 0], abilities: [7, 1], ...more });
const made = (checkpoints, more = {}) => JSON.stringify({ courseDataVersion: 1, name: "Sky", checkpoints: checkpoints.map((c, i) => ({ cp: i, ...c })), hintEffects: [], ...more });
const hint = (n, x = 1) => ({ cp: n, points: [[x, 0, 0], [2, 0, 0]], times: [0, 1], actions: [], anchors: [] });
const line = [0, 100, 200, 300, 400].map((x) => cp(x));
// What a save from one text to another says, by field
async function changes(from, to, more = {}) {
  const site = makeSite(), c = await save(site, PLAYER, { ...tagged, text: from });
  site.dms.length = 0;
  await save(site, OTHER, { ...tagged, id: c.id, v: 1, text: to, ...more });
  return { site, dms: site.dms, said: site.dms.length ? Object.fromEntries(site.dms[0].embeds[0].fields.map((f) => [f.name, f.value.replace(/^```diff\n|\n```$/g, "")])) : null };
}

test("whoever saves a new one gets a DM with its private link", async () => {
  const site = makeSite();
  await save(site, PLAYER, tagged);
  assert.deepEqual(site.dms.map((d) => [d.to, d.embeds[0].title]).sort(), [[PLAYER.id, "New WIP course: 🇮🇹 Sky"], [OTHER.id, "You're tagged in a WIP course: 🇮🇹 Sky"]]);
  const mine = site.dms.find((d) => d.to === PLAYER.id), [{ key }] = await list(site, PLAYER);
  assert.equal(mine.components[0].components[0].url, `https://ballkour.com/courses/wip/${key}`);
  assert.deepEqual(mine.embeds[0].fields.map((f) => f.name), ["Made by", "Map"]);
  // Tagging themselves doesn't get them another
  const own = makeSite();
  await save(own, PLAYER, { author: "@Player", makers: [{ id: PLAYER.id, name: "Player" }] });
  assert.equal(own.dms.length, 1);
});

test("each save tells its owner and makers what changed, whoever saved it included, but only when something did", async () => {
  const { site, dms, said } = await changes(made(line), made([...line.slice(0, 2), cp(150), ...line.slice(2)]), { name: "Sky 2", cps: 5 });
  assert.deepEqual(dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id]);
  assert.equal(dms[0].embeds[0].title, "WIP course changed: 🇮🇹 Sky 2");
  assert.deepEqual(said, { Name: "- Sky\n+ Sky 2", Checkpoints: "- 4 checkpoints\n+ 5 checkpoints\n+ CP 2", "Changed by": `<@${OTHER.id}>` });
  assert.deepEqual(site.posts, []);
  // Not for the same course again, however it's spaced
  assert.equal((await changes(made(line), made(line))).said, null);
  assert.equal((await changes(made(line), JSON.stringify(JSON.parse(made(line)), null, 2))).said, null);
});

test("its log says what happened at each checkpoint, by its number now, and to the hints and the rest", async () => {
  const from = [...line.slice(0, 3), cp(300, { goalOrbs: [{ at: [1, 1, 1] }], objects: [{ kind: 10, size: 1, at: [1, 1, 1], value: 1 }] }), cp(400)];
  const to = [line[0], line[2], cp(303, { ringSize: 3, abilities: [17, 0], rules: 12, colors: [12, 0, 0], goalOrbs: [{ at: [1, 1, 2] }, { at: [2, 2, 2] }] }), cp(400), cp(500)];
  const { said } = await changes(made(from, { hintEffects: [hint(1), hint(2), hint(3)] }), made(to, { hintEffects: [hint(0), hint(1), hint(2, 5)], team: 2, defaultSizes: { ring: 4 }, lobby: { at: [1, 2, 3], angle: 90, tilt: 5 } }));
  assert.equal(said.Checkpoints, "- CP 1\n+ CP 4\nCP 2: moved, grapples unlimited → 1 (2 s cooldown), piledriver on → off, start ring resized, start ring color White → Red, freewalk Off → On, bhops 1 → 2, 1 Goal Orb added, 1 Goal Orb moved, 1 Grapple Orb removed");
  assert.equal(said.Hints, "- CP 1\n+ CP 0\nCP 2: changed");
  assert.deepEqual([said.Spawn, said["Start ring size"]], ["- Team 1\n+ Team 2", "- 2.5 m\n+ 4 m"]);
  assert.equal(said.Lobby, "- The usual spot, above CP 0 (0, 510, 0), facing 0°, tilted down 0°\n+ At (1, 2, 3), facing 90°, tilted down 5°");
});

test("its log has the Submit form's fields, text hints, and comments too", async () => {
  const form = (more, data) => JSON.stringify({ detailsVersion: 1, name: "Sky", difficulty: "", description: "", video: "", ...more, courseData: "DATA" }).replace('"DATA"', data);
  const { said } = await changes(form({ hintTexts: [{ cp: 1, text: "Go" }] }, `${made(line)} // old\n`),
    form({ hintTexts: [{ cp: 1, text: "Go *up*" }, { cp: 2, text: "Jump" }], difficulty: "hard", description: "Fun", video: "https://youtu.be/aaaaaaaaaaa" }, `${made(line)} /* ask\n Other // about */`));
  assert.deepEqual(said, { "Text hints": "- CP 1: Go\n+ CP 1: Go *up*\n+ CP 2: Jump", Difficulty: "- Not given\n+ Hard", Description: "+ Fun",
    Video: "+ https://youtu.be/aaaaaaaaaaa", Comments: "- old\n+ ask Other // about", "Changed by": `<@${OTHER.id}>` });
});

test("the log names tagged makers with an @, and nothing in it can end its code block", async () => {
  const site = makeSite(), c = await save(site, PLAYER, { text: made(line) });
  await save(site, PLAYER, { ...tagged, id: c.id, v: 1, name: "```x", text: made(line) });
  const { fields } = site.dms.find((d) => /changed/.test(d.embeds[0].title)).embeds[0];
  assert.deepEqual(fields.map((f) => f.value), ["```diff\n- Sky\n+ '''x\n```", "```diff\n- Player\n+ @Other & Player\n```", `<@${PLAYER.id}>`]);
});

test("a big change is cut to what Discord takes, and odd text never stops a save", async () => {
  const far = (d) => Array.from({ length: 200 }, (_, i) => cp(i * 60 + d * (i % 7 + 1), { ringSize: 1 + d, colors: d ? [1 + i % 16, 1 + Math.floor(i / 16), 0] : [0, 0, 0] })); // other colors at each, as those with the same change share a line
  const more = (d) => ({ hintEffects: Array.from({ length: 199 }, (_, i) => hint(i, i % 2 ? d : 0)) });
  const notes = (c) => `\n${Array.from({ length: 50 }, (_, i) => `// ${c}${i}${"*".repeat(300)}`).join("\n")}`;
  const { dms, said } = await changes(made(far(0), more(0)) + notes("a"), made(far(1), more(1)) + notes("b"));
  assert.match(said.Checkpoints, /\n…and \d+ more$/);
  for (const { embeds: [e] } of dms) {
    assert.ok(e.fields.every((f) => f.value && f.value.length <= 1024));
    assert.ok(e.title.length + e.fields.reduce((n, f) => n + f.name.length + f.value.length, 0) <= 6000);
  }
  for (const odd of ['{ "courseDataVersion": 1, oops', '{ "courseDataVersion": 1, "checkpoints": [1, null, { "at": "x", "objects": { } }], "lobby": 3, "hintEffects": "no", "sizes": [] }']) {
    assert.ok((await changes(made(line), odd)).said, odd);
    assert.ok((await changes(odd, made(line))).said, odd);
  }
});

test("why it changed is quoted at the top of the DM, only when they said, and saved nowhere", async () => {
  const { site, dms, said } = await changes(made(line), made(line.slice(1)), { why: " Too *long*,\n @everyone said " });
  assert.deepEqual(dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id]);
  for (const d of dms) assert.equal(d.embeds[0].description, "**Why**\n>>> Too \\*long\\*,\n@everyone said");
  assert.ok(said.Checkpoints);
  assert.doesNotMatch(JSON.stringify([site.read("wip-courses.json", PRIVATE_REPO), await list(site, PLAYER)]), /everyone/);
  for (const why of [undefined, "", " \n "]) assert.equal((await changes(made(line), made(line.slice(1)), { why })).dms[0].embeds[0].description, undefined);
  // On its own too, but a new one has nothing to say it about
  const alone = await changes(made(line), made(line), { why: "Forgot to say" });
  assert.deepEqual([alone.dms.length, alone.dms[0].embeds[0].description, Object.keys(alone.said)], [2, "**Why**\n>>> Forgot to say", ["Changed by"]]);
  const first = makeSite();
  await save(first, PLAYER, { why: "Forgot to say" });
  assert.doesNotMatch(JSON.stringify(first.dms), /Forgot/);
});

test("the longest why still fits in a DM, with everything changed", async () => {
  const long = (c) => c.repeat(300), n = 60;
  const text = (c, more, data) => JSON.stringify({ detailsVersion: 1, name: "Sky", description: long(c), video: `https://youtu.be/${long(c)}`, hintTexts: Array.from({ length: n }, (_, i) => ({ cp: i, text: long(c) })), ...more, courseData: "DATA" })
    .replace('"DATA"', `${made(Array.from({ length: n }, (_, i) => cp(i * (c === "a" ? 60 : 70))), data)} /* ${long(c)} */`);
  const { dms } = await changes(text("a", {}, { hintEffects: [hint(0)] }), text("b", { difficulty: "hard", lobby: { spot: [1, 2, 3], angle: 0, tilt: 0 } },
    { team: 2, controlPoint: 1, mode: "Skirmish", defaultSizes: { ring: 3, goalOrb: 2, endRing: 3 }, defaultColors: { ring: 4, endRing: 4, lightShaft: 4 } }), { name: "*".repeat(60), map: "ilios", author: "@Other, Player, & Boo", why: "*".repeat(3000) });
  assert.equal(dms.length, 2);
  const [e] = dms[0].embeds;
  assert.equal(e.description.length, "**Why**\n>>> ".length + 4000);
  assert.ok(e.fields.length > 15);
  assert.ok(e.title.length + e.description.length + e.fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0) <= 6000);
});

test("when the text before can't be read, the DM still goes out with what the list knows", async () => {
  const site = makeSite(), c = await save(site, PLAYER, { ...tagged, text: made(line) });
  site.dms.length = 0;
  const [had] = texts(site);
  site.intercept = (url, init) => ((init.method || "GET") === "GET" && url.pathname.endsWith(had) ? new Response("no", { status: 500 }) : null);
  await quietly(() => save(site, OTHER, { ...tagged, id: c.id, v: 1, cps: 9, text: made(line.slice(1)) }));
  assert.deepEqual(site.dms.map((d) => d.embeds[0].fields.map((f) => f.name)), Array(2).fill(["Checkpoints", "Layout", "Changed by"]));
});

test("its log is in the same order as the Edit form's last change", async () => {
  const text = (more, xs) => JSON.stringify({ detailsVersion: 1, name: "Sky", ...more, courseData: JSON.parse(made(xs.map((x) => cp(x)), more.data)) });
  const { dms } = await changes(text({ data: { hintEffects: [hint(0)] } }, [0, 100, 200]), text({ difficulty: "hard", description: "Fun", video: "https://youtu.be/aaaaaaaaaaa", hintTexts: [{ cp: 0, text: "Go" }],
    lobby: { spot: [1, 2, 3], angle: 0, tilt: 0 }, data: { team: 2, controlPoint: 1, mode: "Skirmish", defaultSizes: { ring: 3, goalOrb: 2, endRing: 3 }, defaultColors: { ring: 4, endRing: 4, lightShaft: 4 } } }, [0, 100]), { name: "Sea", map: "ilios", author: "@Other, Player, & Boo" });
  assert.deepEqual(dms[0].embeds[0].fields.map((f) => f.name), ["Name", "Made by", "Map", "Mode", "Lobby", "Spawn", "Control point", "Start ring size", "Start ring color", "End ring size", "End ring color",
    "Goal orb size", "Light shaft color", "Checkpoints", "Hints", "Text hints", "Difficulty", "Description", "Video", "Changed by"]);
});

test("opening one asks GitHub for one key, and for its text along with the list", async () => {
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" });
  const site = makeSite({ env: { GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: key } });
  let asked = [], textAsked = null;
  site.intercept = async (url, init) => {
    if (url.hostname !== "api.github.com") return null;
    const path = url.pathname, get = (init.method || "GET") === "GET";
    if (path.endsWith("/installation")) { asked.push("app"); return Response.json({ id: 1 }); }
    if (path.endsWith("/access_tokens")) { asked.push("key"); return Response.json({ token: "x" }, { status: 201 }); }
    if (get && path.endsWith(".txt")) { asked.push("text"); if (textAsked) textAsked.now(); }
    // The list only comes once the text's been asked for too, or it says so
    if (get && path.endsWith("/wip-courses.json")) { asked.push("list"); if (textAsked) await textAsked.wait; }
    return null;
  };
  const c = await save(site, PLAYER), [{ key: link }] = await list(site, PLAYER);
  for (const [where, who] of [[`id=${c.id}`, PLAYER], [`key=${link}`, null]]) {
    asked = [];
    let now, late;
    textAsked = { wait: Promise.race([new Promise((r) => { now = r; }), new Promise((r, no) => { late = setTimeout(() => no(new Error("the text waited for the list")), 2000); })]), now: () => now() };
    const got = await site.ask("GET", `${API}?${where}`, { as: who });
    clearTimeout(late);
    assert.deepEqual([got.status, got.body.text], [200, TEXT]);
    assert.deepEqual(asked.sort(), ["app", "key", "list", "text"]);
  }
});

test("a list kept from before never opens an older text, or one they can't see anymore", async () => {
  const site = makeSite(), c = await save(site, PLAYER, tagged), [{ key }] = await list(site, PLAYER);
  const had = site.read("wip-courses.json", PRIVATE_REPO), hadText = texts(site)[0];
  const newer = JSON.stringify({ ...had, courses: had.courses.map((x) => ({ ...x, v: 2, file: "f".repeat(12) })) });
  const at = (who, where = `id=${c.id}`) => site.ask("GET", `${API}?${where}`, { as: who });
  // Saved somewhere else since, with the older text still there, and then gone
  const kept = (text) => { for (const stale of ["", "?stale"]) site.remember(`${KEPT}${stale}`, text); };
  site.write(`wip-courses/${PLAYER.id}/${"f".repeat(12)}.txt`, TEXT.replace("mine", "newer"), PRIVATE_REPO);
  for (const there of [true, false]) {
    site.intercept = (url) => (!there && url.pathname.endsWith(hadText) ? new Response("{}", { status: 404 }) : null);
    site.write("wip-courses.json", newer, PRIVATE_REPO);
    for (const ask of [() => at(OTHER), () => at(null, `key=${key}`)]) {
      kept(JSON.stringify(had));
      site.calls.length = 0;
      assert.match((await ask()).body.text, /newer/);
      assert.ok(site.calls.some((x) => x.includes(hadText))); // it did try the older one
    }
  }
  // Their tag's off, and it has a new link
  const off = JSON.parse(newer);
  Object.assign(off.courses[0], { makers: [], author: "Player", links: 1 });
  site.write("wip-courses.json", off, PRIVATE_REPO);
  for (const ask of [() => at(OTHER), () => at(null, `key=${key}`)]) {
    kept(newer);
    const got = await ask();
    assert.deepEqual([got.status, got.body], [404, { error: "gone" }]);
  }
});

test("when the early try at its text fails, it's asked for again", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  let failed = 0;
  site.intercept = (url, init) => ((init.method || "GET") === "GET" && url.pathname.endsWith(".txt") && !failed++ ? new Response("no", { status: 500 }) : null);
  const got = await open(site, PLAYER, c.id);
  assert.deepEqual([got.status, got.body.text, failed], [200, TEXT, 2]);
});

const steps = async (site, who, id) => (await site.ask("GET", `${API}?id=${id}&steps=1`, { as: who })).body;
const step = (site, who, id, v, action = "undo", more = {}) => site.post(API, who, { action, id, v, ...more });

test("comparing says what a save would change, and saves nothing", async () => {
  const site = makeSite(), c = await save(site, PLAYER, { ...tagged, text: made(line), cps: 5, hints: 0, objects: [] });
  const commits = site.commits.length, files = texts(site);
  site.dms.length = 0;
  const ask = (who, more) => site.post(API, who, { ...wip({ ...tagged, id: c.id, v: 1, cps: 5, hints: 0, text: made(line) }), action: "compare", ...more });
  const { status, body } = await ask(OTHER, { name: "Sky 2", cps: 4, text: made(line.slice(1)) });
  assert.equal(status, 200);
  assert.deepEqual([body.course.name, body.course.v, body.next, body.same], ["Sky", 1, { name: "Sky 2", map: "rialto", author: "Other & Player", makers: ["Other"], cps: 4, hints: 0 }, false]);
  assert.deepEqual(body.changes.cps, { gone: ["0"], added: [], changed: [] });
  // The same again, and one that's only written another way
  assert.deepEqual((({ same, changes }) => [same, changes])((await ask(PLAYER)).body), [true, null]);
  const spaced = (await ask(PLAYER, { text: JSON.stringify(JSON.parse(made(line)), null, 2) })).body;
  assert.deepEqual([spaced.same, spaced.changes.cps.changed, spaced.changes.settings], [false, [], []]);
  // It's turned down like the save would be
  assert.deepEqual([(await ask(MOD)).body, (await ask(PLAYER, { id: undefined })).body], [{ error: "gone" }, { error: "gone" }]);
  assert.deepEqual((await ask(OTHER, { author: "@Other" })).body, { error: "makers", names: ["Player"] });
  assert.equal((await ask(PLAYER, { v: 7 })).body.error, "changed");
  assert.equal((await ask(PLAYER, { v: 7, over: true })).status, 200);
  assert.equal((await ask(PLAYER, { text: "no" })).status, 400);
  assert.deepEqual([site.commits.length, texts(site), site.dms], [commits, files, []]);
  // Even when the one before can't be read, so it can still be saved
  site.intercept = (url) => (url.pathname.endsWith(".txt") ? new Response("no", { status: 500 }) : null);
  const { out } = await quietly(() => ask(PLAYER, { text: made(line.slice(1)) }));
  assert.deepEqual([out.status, out.body.same, out.body.changes], [200, false, null]);
});

test("undo and redo go back and forth through its versions, whoever's allowed to save it", async () => {
  const site = makeSite(), c = await save(site, PLAYER, { ...tagged, text: made(line), cps: 5, hints: 1, objects: [["ed.objGoalOrb", 2]] });
  assert.deepEqual([c.undo, c.redo, await steps(site, PLAYER, c.id)], [undefined, undefined, { v: 1 }]);
  await save(site, OTHER, { ...tagged, id: c.id, v: 1, name: "Sky 2", text: made(line.slice(1)), cps: 4 });
  await save(site, PLAYER, { ...tagged, id: c.id, v: 2, name: "Sky 3", map: "ilios", text: made(line.slice(2)), cps: 3 });
  const last = await steps(site, OTHER, c.id);
  assert.deepEqual([last.v, last.undo.was.name, last.undo.was.map, last.undo.changes.cps.gone, last.redo], [3, "Sky 2", "rialto", ["0"], undefined]);
  assert.doesNotMatch(JSON.stringify(last), /\d{17}/);
  site.dms.length = 0;
  const back = await step(site, OTHER, c.id, 3, "undo", { why: "Too short" });
  assert.deepEqual([back.status, back.body.course.name, back.body.course.map, back.body.course.cps, back.body.course.v, back.body.text], [200, "Sky 2", "rialto", 4, 4, made(line.slice(1))]);
  assert.deepEqual([back.body.course.undo, back.body.course.redo], [true, true]);
  assert.deepEqual(site.dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id]);
  const [{ embeds: [dm] }] = site.dms;
  assert.deepEqual([dm.title, dm.description, dm.fields[0].value, dm.fields.at(-1)], ["WIP course change undone: 🇮🇹 Sky 2", "**Why**\n>>> Too short", "```diff\n- Sky 3\n+ Sky 2\n```", { name: "Undone by", value: `<@${OTHER.id}>`, inline: true }]);
  const mid = await steps(site, PLAYER, c.id);
  assert.deepEqual([mid.undo.was.name, mid.redo.next.name, mid.redo.changes.cps.gone], ["Sky", "Sky 3", ["0"]]);
  // To the first one, with the counts it had
  const first = (await step(site, PLAYER, c.id, 4)).body.course;
  assert.deepEqual([first.name, first.cps, first.hints, first.objects, first.undo, first.redo], ["Sky", 5, 1, [["ed.objGoalOrb", 2]], undefined, true]);
  assert.deepEqual((await step(site, PLAYER, c.id, 5)).body, { error: "step" });
  assert.equal((await open(site, OTHER, c.id)).body.text, made(line));
  // And forward again
  for (const [v, name] of [[5, "Sky 2"], [6, "Sky 3"]]) assert.equal((await step(site, OTHER, c.id, v, "redo")).body.course.name, name);
  assert.match(site.dms.at(-1).embeds[0].title, /^WIP course change redone/);
  assert.deepEqual((await step(site, PLAYER, c.id, 7, "redo")).body, { error: "step" });
  assert.equal(texts(site).length, 3);
  // A new save clears what could be redone, and its text goes
  await step(site, PLAYER, c.id, 7);
  const next = await save(site, PLAYER, { ...tagged, id: c.id, v: 8, name: "Sky 4" });
  assert.deepEqual([next.undo, next.redo, texts(site).length], [true, undefined, 3]);
  // Once it's published, all of them go
  await site.post(API, PLAYER, { action: "delete", id: c.id, v: 9 });
  assert.deepEqual(texts(site), []);
});

test("nobody else can undo, nor over a newer save, nor take other makers out with it", async () => {
  const site = makeSite(), c = await save(site, PLAYER, { author: "@Other", makers: tagged.makers });
  await save(site, OTHER, { ...tagged, author: "@Other & Boo", id: c.id, v: 1 });
  for (const action of ["undo", "redo"]) assert.deepEqual((await step(site, MOD, c.id, 2, action)).body, { error: "gone" });
  assert.deepEqual((await site.ask("GET", `${API}?id=${c.id}&steps=1`, { as: MOD })).body, { error: "gone" });
  assert.equal((await step(site, PLAYER, c.id, 1)).body.error, "changed");
  // Boo came in with it, so only its owner can undo it
  assert.deepEqual((await step(site, OTHER, c.id, 2)).body, { error: "makers", names: ["Boo"] });
  assert.equal((await step(site, PLAYER, c.id, 2)).status, 200);
});

test("a save that changes nothing isn't a step, and only the last 10 are kept", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  for (let v = 1; v <= 12; v++) await save(site, PLAYER, { id: c.id, v, name: `Sky ${v}` });
  assert.equal(texts(site).length, 11);
  await step(site, PLAYER, c.id, 13);
  const { undo, redo } = await save(site, PLAYER, { id: c.id, v: 14, name: "Sky 11", why: "Forgot to say" });
  assert.deepEqual([undo, redo, texts(site).length], [true, true, 11]);
  for (let v = 15; v < 24; v++) assert.equal((await step(site, PLAYER, c.id, v)).status, 200);
  assert.deepEqual((await step(site, PLAYER, c.id, 24)).body, { error: "step" });
  assert.equal((await list(site, PLAYER))[0].name, "Sky 2");
});

test("when an undo doesn't go through, everything stays", async () => {
  const site = makeSite(), c = await save(site, PLAYER);
  await save(site, PLAYER, { id: c.id, v: 1, name: "Sky 2" });
  site.dms.length = 0;
  site.intercept = (url, init) => (init.method === "PUT" ? new Response("no", { status: 500 }) : null);
  const { out } = await quietly(() => step(site, PLAYER, c.id, 2));
  assert.deepEqual([out.status, out.body], [502, { error: "off" }]);
  site.intercept = null;
  assert.deepEqual([(await list(site, PLAYER))[0].name, texts(site).length, site.dms.length], ["Sky 2", 2, 0]);
});
