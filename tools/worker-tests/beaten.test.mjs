// Ballkyrie's ping to players whose time someone beat, for those who asked for it.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, MOD, OTHER, PLAYER, RUNS, makeSite, quietly, run } from "./harness.mjs";

const send = (site, who, time, more = {}) => site.post("/api/submit", who, { course: 1, name: who.name, time, mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb", ...more });
const about = (site) => site.posts.filter((p) => p.channel === "beaten");

test("turning it on is kept, posts nothing, and /api/me says so", async () => {
  const site = makeSite();
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, false);
  assert.equal((await site.post("/api/beaten", null, { on: true })).status, 401);
  assert.equal((await site.post("/api/beaten", OTHER, { on: "yes" })).status, 400);
  assert.deepEqual((await site.post("/api/beaten", OTHER, { on: true })).body, { ok: true, on: true });
  assert.deepEqual([site.dms.length, site.posts.length], [0, 0]);
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, true);
  await site.post("/api/beaten", OTHER, { on: false });
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, false);
});

test("it stays off for someone who isn't on the Discord server, or when Discord can't say", async () => {
  const site = makeSite(), away = { id: "100000000000000007", name: "Away" };
  assert.deepEqual((await site.post("/api/beaten", away, { on: true })).body, { error: "join" });
  assert.equal(site.kept.has(`beaten:${away.id}`), false);
  site.intercept = (url) => (/\/members\/\d+$/.test(url.pathname) ? new Response("{}", { status: 500 }) : null);
  const { out } = await quietly(() => site.post("/api/beaten", OTHER, { on: true }));
  assert.deepEqual(out.body, { error: "off" });
  assert.equal(site.kept.has(`beaten:${OTHER.id}`), false);
});

test("without its channel, the switch isn't there", async () => {
  const site = makeSite({ env: { BEATEN_CHANNEL: "" } });
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, null);
});

test("a top-10 run pings them once it's approved, and only whoever it passed and asked", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 5), run(MOD, "3:20.00", 6)] }, lastId: 6 } } });
  await site.post("/api/beaten", OTHER, { on: true });
  await send(site, PLAYER, "3:05.00");
  assert.equal(about(site).length, 0);
  await site.post("/api/review", MOD, { course: 1, id: "7", approve: true });
  const [ping, ...rest] = about(site);
  assert.equal(rest.length, 0);
  assert.equal(ping.content, `<@${OTHER.id}>`);
  assert.deepEqual(ping.allowed_mentions, { parse: [], users: [OTHER.id] });
  assert.match(ping.embeds[0].title, /^PLAYER beat your time on Course 1 /);
  assert.match(ping.embeds[0].description, /\*\*3:05\.00\*\* beats your \*\*3:10\.00\*\* by 5\.00s\. You’re \*\*#2\*\* there now/);
  assert.match(ping.embeds[0].description, /turn these off in \[My profile\]\(https:\/\/ballkour\.com\/profile\)/);
  assert.equal(site.dms.length, 0);
  // Faster again: they were already ahead of OTHER
  await send(site, PLAYER, "3:01.00");
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: true });
  assert.equal(about(site).length, 1);
});

test("a run that passes several of them makes one post, with each one's time and place", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 5), run(ADMIN, "3:15.00", 6), run(MOD, "3:20.00", 7)] }, lastId: 7 } } });
  for (const who of [OTHER, MOD]) await site.post("/api/beaten", who, { on: true });
  await send(site, PLAYER, "3:05.00");
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: true });
  const [ping, ...rest] = about(site);
  assert.equal(rest.length, 0);
  assert.equal(ping.content, `<@${OTHER.id}> <@${MOD.id}>`);
  assert.deepEqual(ping.embeds[0].description.split("\n").slice(0, 3), ["Their **3:05.00** beats:",
    `- <@${OTHER.id}>’s **3:10.00** by 5.00s, now **#2**`, `- <@${MOD.id}>’s **3:20.00** by 15.00s, now **#4**`]);
});

test("a run that isn't its player's best, or is turned down, pings nobody", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 5), run(PLAYER, "3:00.00", 6)] }, lastId: 6 } } });
  await site.post("/api/beaten", OTHER, { on: true });
  await send(site, PLAYER, "3:05.00");
  await send(site, PLAYER, "2:50.00");
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: false, reason: "Cut video" });
  assert.equal(about(site).length, 0);
});
