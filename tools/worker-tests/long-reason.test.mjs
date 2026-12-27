// Why a layout or map changed can be as long as it needs to be, and its post on Discord always fits in what Discord takes
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, PLAYER, RUNS, course, makeSite, run } from "./harness.mjs";

const line = (site) => site.read(COURSES).courses.find((c) => c.n === 100);
const edit = (site, who, more) => site.post("/api/courses/edit", who, { id: "100", name: "Hundred", author: "Someone", map: "rialto", difficulty: "", description: "", video: "", ...more });
const post = (site) => site.posts.filter((p) => p.channel === "edits").at(-1).embeds[0];
const size = (e) => [e.title, e.description, ...e.fields.flatMap((f) => [f.name, f.value])].join("").length;

test("a reason of 3,000 characters is saved and posted whole", async () => {
  const site = makeSite(), reason = "Moved an orb. ".repeat(300).slice(0, 2999) + "x";
  const { status, body } = await edit(site, PLAYER, { reason });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(line(site).edits.at(-1).reason, reason);
  assert.equal(post(site).description, `**Why the map changed**\n>>> ${reason}`);
});

test("one too long for a Discord post is cut there, and one that's far too long is turned down", async () => {
  const site = makeSite(), reason = "x".repeat(5000);
  assert.deepEqual((await edit(site, PLAYER, { reason: `${reason}x` })).body, { error: "reason" });
  assert.equal(site.posts.length, 0);
  assert.equal((await edit(site, PLAYER, { reason })).status, 200);
  assert.equal(line(site).edits.at(-1).reason, reason);
  assert.match(post(site).description, /^\*\*Why the map changed\*\*\n>>> x+…$/);
  assert.equal(post(site).description.length, 4096);
});

test("a post that would be too long for Discord has its reason cut, and the course keeps all of it", async () => {
  // Symbols take two letters each on Discord, and every field that can change does
  const hintTexts = (s) => Array.from({ length: 9 }, (_, i) => ({ cp: i + 1, text: `Go ${s.repeat(25)}` }));
  const video = (s) => `https://youtu.be/${s.repeat(270)}`, lobby = (at) => ({ spot: [at, at, at], angle: 123.45, tilt: 12.34 });
  const was = course(100, "Hundred", { description: "_".repeat(200), author: `A${"-".repeat(98)}A`, video: video("a"), difficulty: "easy-medium", lobby: lobby(-1234.56), hintTexts: hintTexts("-") });
  const runs = { runs: { 100: [run(PLAYER, "1:00.00", 7)] }, pending: {}, declined: {}, removed: {}, archived: {}, lastId: 100 };
  const site = makeSite({ files: { [COURSES]: { lastId: 200, courses: [was] }, [RUNS]: runs } });
  const reason = "*".repeat(1000);
  const { status, body } = await edit(site, ADMIN, { reason, name: `B${"-".repeat(23)}B`, description: "~".repeat(200), author: `B${"(".repeat(98)}B`, video: video("b"), difficulty: "medium-expert", lobby: lobby(-6543.21),
    hintTexts: hintTexts("("), archive: true, broken: true, brokenReason: "_".repeat(300) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(line(site).edits.at(-1).reason, reason);
  const e = post(site);
  assert.ok(size(e) <= 6000 && size(e) > 5900, `${size(e)} letters`);
  assert.match(e.description, /^\*\*Why the map changed\*\*\n> (\\\*)+…\n\*\*Why it's broken\*\*\n> (\\_){300}$/);
});
