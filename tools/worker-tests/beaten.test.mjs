// Ballkyrie's message to players whose time someone beat, for those who asked for it.
import test from "node:test";
import assert from "node:assert/strict";
import { MOD, OTHER, PLAYER, RUNS, makeSite, quietly, run } from "./harness.mjs";

const send = (site, who, time, more = {}) => site.post("/api/submit", who, { course: 1, name: who.name, time, mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb", ...more });
const about = (site) => site.dms.filter((d) => /beat your/.test(d.embeds[0].title));

test("turning it on sends a message first, and /api/me says so", async () => {
  const site = makeSite();
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, false);
  assert.equal((await site.post("/api/beaten", null, { on: true })).status, 401);
  assert.equal((await site.post("/api/beaten", OTHER, { on: "yes" })).status, 400);
  assert.deepEqual((await site.post("/api/beaten", OTHER, { on: true })).body, { ok: true, on: true });
  assert.equal(site.dms[0].to, OTHER.id);
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, true);
  await site.post("/api/beaten", OTHER, { on: false });
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.beaten, false);
});

test("it stays off when Discord won't let Ballkyrie message them", async () => {
  const site = makeSite();
  site.intercept = (url) => (url.pathname.endsWith("/users/@me/channels") ? new Response("{}", { status: 403 }) : null);
  const { out } = await quietly(() => site.post("/api/beaten", OTHER, { on: true }));
  assert.deepEqual(out.body, { error: "dm" });
  assert.equal(site.kept.has(`beaten:${OTHER.id}`), false);
});

test("a top-10 run tells them once it's approved, and only whoever it passed and asked", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 5), run(MOD, "3:20.00", 6)] }, lastId: 6 } } });
  await site.post("/api/beaten", OTHER, { on: true });
  await send(site, PLAYER, "3:05.00");
  assert.equal(about(site).length, 0);
  await site.post("/api/review", MOD, { course: 1, id: "7", approve: true });
  const [dm, ...rest] = about(site);
  assert.equal(rest.length, 0);
  assert.equal(dm.to, OTHER.id);
  assert.match(dm.embeds[0].title, /^PLAYER beat your time on 1/);
  assert.match(dm.embeds[0].description, /\*\*3:05\.00\*\* beats your \*\*3:10\.00\*\* by 5\.00s\. You’re \*\*#2\*\* there now/);
  assert.match(dm.embeds[0].description, /turn these off in \[My profile\]\(https:\/\/ballkour\.com\/profile\)/);
  // Faster again: they were already ahead of OTHER
  await send(site, PLAYER, "3:01.00");
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: true });
  assert.equal(about(site).length, 1);
});

test("a run that isn't its player's best, or is turned down, tells nobody", async () => {
  const site = makeSite({ files: { [RUNS]: { runs: { 1: [run(OTHER, "3:10.00", 5), run(PLAYER, "3:00.00", 6)] }, lastId: 6 } } });
  await site.post("/api/beaten", OTHER, { on: true });
  await send(site, PLAYER, "3:05.00");
  await send(site, PLAYER, "2:50.00");
  await site.post("/api/review", MOD, { course: 1, id: "8", approve: false });
  assert.equal(about(site).length, 0);
});
