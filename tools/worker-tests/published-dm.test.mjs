// The DM that a course is live: to whoever published it, and to every maker it tags
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { MOD, OTHER, PLAYER, SITE, makeSite, quietly } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const text = I.courseData(I.readCourseData(JSON.stringify({ ballkourCourse: 1, name: "Fresh", author: "Someone", map: "Hanamura", mode: "Skirmish",
  checkpoints: [{ at: [0, 1, 2], abilities: [7, 1] }, { at: [10, 1, 2], abilities: [0, 1] }, { at: [20, 1, 2] }], hints: [] })));
const log = I.latestExport(text).map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const publish = (site, more) => site.post("/api/courses/submit", PLAYER, { log, name: "Fresh", author: "", map: "hanamura", difficulty: "", description: "", video: "", ...more });
const tag = (...who) => ({ author: who.map((p) => `@${p.name}`).join(" & "), makers: who.map((p) => ({ id: p.id, name: p.name })) });
const field = (dm, name) => (dm.embeds[0].fields.find((f) => f.name === name) || {}).value;

test("its sender and each tagged maker get one, once each, and its post still pings", async () => {
  const site = makeSite(), { status, body } = await publish(site, tag(PLAYER, OTHER));
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(site.dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id].sort());
  const link = `${SITE}/courses/${body.course.n}`;
  for (const dm of site.dms) {
    assert.equal(dm.embeds[0].title, "Your course is live: 🇯🇵 Fresh");
    assert.ok(dm.embeds[0].description.startsWith(`It's course ${body.course.n} on `));
    assert.equal(dm.components[0].components[0].url, link);
    assert.deepEqual([field(dm, "Made by"), field(dm, "Map")], [`<@${PLAYER.id}> & <@${OTHER.id}>`, "Hanamura"]);
  }
  const to = (who) => site.dms.find((d) => d.to === who.id);
  assert.equal(field(to(PLAYER), "Sent by"), undefined);
  assert.equal(field(to(OTHER), "Sent by"), `<@${PLAYER.id}>`);
  assert.deepEqual(site.posts.filter((p) => p.channel === "courses").map((p) => p.allowed_mentions.users), [[PLAYER.id, OTHER.id]]);
});

test("an anonymous sender gets one", async () => {
  const site = makeSite();
  assert.equal((await publish(site)).status, 200);
  assert.deepEqual(site.dms.map((d) => [d.to, field(d, "Made by")]), [[PLAYER.id, "Anonymous"]]);
});

test("a sender who isn't tagged isn't named to the makers", async () => {
  const site = makeSite();
  assert.equal((await publish(site, tag(OTHER))).status, 200);
  assert.deepEqual(site.dms.map((d) => d.to).sort(), [PLAYER.id, OTHER.id].sort());
  const dm = site.dms.find((d) => d.to === OTHER.id);
  assert.equal(field(dm, "Sent by"), "Anonymous");
  assert.ok(!JSON.stringify([dm.embeds, dm.components]).includes(PLAYER.id));
});

test("one that can't be sent leaves the rest as it was", async () => {
  const site = makeSite();
  site.intercept = (url, init) => (url.pathname.endsWith("/users/@me/channels") && JSON.parse(init.body).recipient_id === OTHER.id ? new Response("{}", { status: 403 }) : null);
  const { out } = await quietly(() => publish(site, tag(PLAYER, OTHER, MOD)));
  assert.equal(out.status, 200);
  assert.deepEqual(site.dms.map((d) => d.to).sort(), [PLAYER.id, MOD.id].sort());
  assert.equal(site.posts.filter((p) => p.channel === "courses").length, 1);
});

test("the test copy sends none", async () => {
  const site = makeSite({ env: { NOTIFY_PLAYERS: "" } });
  assert.equal((await publish(site)).status, 200);
  assert.deepEqual(site.dms, []);
});
