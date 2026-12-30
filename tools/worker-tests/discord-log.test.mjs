// The log on Discord: a copy of every post, without the pings, and lines for what has no post of its own.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, HISTORY, LINKS, MOD, OTHER, PLAYER, RUNS, cardOf, course, makeSite, quietly, run } from "./harness.mjs";

const WHY = "Not a nice name"; // every change needs a reason

const make = (more = {}) => makeSite({
  files: {
    [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, pending: { 100: [run(PLAYER, "2:00.00", 7)] }, lastId: 7 },
    [LINKS]: { last: 2, players: { [PLAYER.id]: { n: 1, link: "old" }, [OTHER.id]: { n: 2 } } },
    [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "OLDNAME", time: "4:30.--", mistakes: 3 }], boards: [] } },
    ...more,
  },
  env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null },
});
const logged = (site) => site.posts.filter((p) => p.channel === "log");
const others = (site) => site.posts.filter((p) => p.channel !== "log");
const pingsNobody = (site) => logged(site).forEach((p) => assert.deepEqual(p.allowed_mentions, { parse: [] }));
// Every post in another channel is in the log too
const titleOf = (p) => (p.embeds ? p.embeds[0] : cardOf(p)).title;
const allCopied = (site) => assert.deepEqual(logged(site).map(titleOf).sort(), others(site).map(titleOf).sort());

test("runs sent and checked are copied, without pinging anyone again", async () => {
  const site = make();
  await site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "2:50.00", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" });
  assert.equal(logged(site).length, 1);
  await site.post("/api/review", MOD, { course: 100, id: "7", approve: true });
  allCopied(site);
  pingsNobody(site);
  assert.match(logged(site).at(-1).embeds[0].footer.text, /Approved by Mod/);
});

test("courses changed, marked broken, and archived are copied", async () => {
  const site = make();
  const c = course(1, "Remake");
  assert.equal((await site.post("/api/courses/edit", PLAYER, { id: c.id, name: "Better", author: c.author, map: c.map, difficulty: "" })).status, 200);
  assert.equal((await site.post("/api/courses/delete", ADMIN, { id: "100", reason: "A test" })).status, 200);
  assert.equal(others(site).length, 2);
  allCopied(site);
  pingsNobody(site);
  // The DM to whoever sent it, who the posts call Anonymous, stays a DM
  assert.equal(site.dms.length, 1);
  assert.ok(!JSON.stringify(logged(site)).includes(PLAYER.id));
});

test("a course marked broken and fixed is said by its number and name, without a flag, which would break its link", async () => {
  const site = make(), c = course(1, "Remake"), said = () => cardOf(others(site).at(-1));
  const mark = (more) => site.post("/api/courses/edit", ADMIN, { id: c.id, name: c.name, author: c.author, map: c.map, difficulty: "", ...more });
  assert.equal((await mark({ broken: true, brokenReason: "A wall moved" })).status, 200);
  assert.deepEqual([said().title, said().url, said().description], ["Course 1 marked broken: Remake", "https://ballkour.com/courses/1", "**Why**\n>>> A wall moved"]);
  assert.equal((await mark({ broken: false })).status, 200);
  assert.equal(said().title, "Course 1 fixed: Remake");
  allCopied(site);
  // The DMs are still embeds, which take one
  assert.ok(site.dms.every((d) => /^Your course 1 🇯🇵 Remake was marked/.test(d.embeds[0].title)));
});

test("claims are copied, and who checked them is said", async () => {
  const site = make();
  await site.post("/api/claim", OTHER, { name: "OLDNAME" });
  await site.post("/api/claim/review", MOD, { name: "OLDNAME", discord: OTHER.id, approve: false, reason: "No proof" });
  allCopied(site);
  assert.equal(logged(site).at(-1).embeds[0].footer.text, "By Mod");
  assert.ok(!others(site).at(-1).embeds[0].footer);
});

test("a run taken back, put back, fixed, or taken off is logged once", async () => {
  const site = make();
  const at = { course: 1, id: "5" }, last = () => logged(site).at(-1).embeds[0];
  await site.post("/api/run/remove", PLAYER, at);
  assert.match(last().title, /^PLAYER’s 3:00\.00 .* was taken back by its player$/);
  await site.post("/api/run/restore", PLAYER, at);
  assert.match(last().title, /was put back by its player$/);
  await site.post("/api/run/fix", PLAYER, { ...at, time: "3:05.00", mistakes: 1, video: "https://youtu.be/aaaaaaaaaaa" });
  const fixed = logged(site).find((p) => / was fixed by its player$/.test(p.embeds[0].title)).embeds[0];
  assert.match(fixed.description, /3:00\\?\.00\*\* → \*\*3:05.*\n0 mistakes → \*\*1 mistake\*\*$/);
  const before = logged(site).length;
  await site.post("/api/run/remove", MOD, { course: 1, id: "6", reason: "Wrong course" });
  assert.equal(logged(site).length, before + 1);
  assert.equal(last().footer.text, "By Mod");
  assert.match(last().description, /Wrong course/);
  pingsNobody(site);
});

test("changed names and links are logged, with what they were and who did it", async () => {
  const site = make();
  const last = () => logged(site).at(-1).embeds[0];
  await site.post("/api/name", PLAYER, { name: "Newname" });
  assert.match(last().title, /^Player changed their name/);
  assert.match(last().description, /\*\*PLAYER\*\* → \*\*NEWNAME\*\*/);
  await site.post("/api/link", OTHER, { link: "mine" });
  assert.match(last().description, /Link: \*\*2\*\* → \*\*mine\*\*/);
  await site.post("/api/player", MOD, { reason: WHY, discord: PLAYER.id, link: "" });
  assert.match(last().description, /\*\*old\*\* → \*\*1\*\*/);
  assert.deepEqual([last().title, last().footer.text], ["A moderator changed a player", "By Mod"]);
  await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Better", link: "better", locked: true, hidden: true, reason: "Bad name" });
  assert.equal(last().description, `Player: <@${PLAYER.id}>\nLink: **1** → **better**\nName: **NEWNAME** → **BETTER**\nThey can’t change their name or link themselves any more\nTheir Discord name and picture are hidden on the site`);
  assert.deepEqual([last().footer.text, last().fields[0].value, last().url], ["By Admin", "Bad name", "https://ballkour.com/profile/better"]);
  await site.post("/api/player", ADMIN, { reason: WHY, legacy: "OLDNAME", name: "Fine" });
  assert.match(last().description, /^Name: \*\*OLDNAME\*\* → \*\*FINE\*\*$/);
  assert.equal(logged(site).length, 5);
  // Nothing changed: nothing logged
  await site.post("/api/link", OTHER, { link: "mine" });
  await site.post("/api/name", PLAYER, { name: "x" });
  assert.equal(logged(site).length, 5);
  pingsNobody(site);
});

const TEXT = '{\n  "courseDataVersion": 1, // mine\n  "name": "Sky"\n}';
test("a WIP course isn't logged", async () => {
  const site = make();
  assert.equal((await site.post("/api/wip-courses", PLAYER, { action: "save", name: "Secret", map: "rialto", author: "Player", makers: [], cps: 4, text: TEXT })).status, 200);
  assert.ok(site.dms.length > 0);
  assert.equal(logged(site).length, 0);
});

test("the log not working gets in the way of nothing, and without LOG_CHANNEL there's none", async () => {
  const site = make();
  site.intercept = (url) => (url.pathname.includes("/channels/log/") ? new Response("no", { status: 403 }) : null);
  const { out } = await quietly(() => site.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "4:00.00", mistakes: 0 }));
  assert.equal(out.status, 200);
  assert.equal(site.posts.filter((p) => p.channel === "runs").length, 1);
  const none = makeSite();
  await none.post("/api/submit", PLAYER, { course: 1, name: "Player", time: "4:00.00", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" });
  assert.deepEqual(none.posts.map((p) => p.channel), ["runs"]);
});
