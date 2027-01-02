// Why a layout or map changed can be as long as it needs to be, and its post on Discord always fits in what Discord takes
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, PLAYER, RUNS, cardOf, course, makeSite, run } from "./harness.mjs";

const line = (site) => site.read(COURSES).courses.find((c) => c.n === 100);
const edit = (site, who, more) => site.post("/api/courses/edit", who, { id: "100", name: "Hundred", author: "Someone", map: "rialto", difficulty: "", description: "", video: "", ...more });
const post = (site) => cardOf(site.posts.filter((p) => p.channel === "edits").at(-1));

test("a reason of 3,000 characters is saved and posted whole", async () => {
  const site = makeSite(), reason = "Moved an orb. ".repeat(300).slice(0, 2999) + "x";
  const { status, body } = await edit(site, PLAYER, { reason });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(line(site).edits.at(-1).reason, reason);
  assert.equal(post(site).description, `**Why the map changed**\n>>> ${reason}`);
});

test("one too long for a Discord post is cut there, and one that's far too long is turned down", async () => {
  const site = makeSite(), reason = "x".repeat(5000);
  site.roles = [{ id: "300000000000000001", name: "100 🇯🇵 Hundred" }]; // it pings its own role too, which takes room
  assert.deepEqual((await edit(site, PLAYER, { reason: `${reason}x` })).body, { error: "reason" });
  assert.equal(site.posts.length, 0);
  assert.equal((await edit(site, PLAYER, { reason })).status, 200);
  assert.equal(line(site).edits.at(-1).reason, reason);
  assert.match(post(site).description, /^\*\*Why the map changed\*\*\n>>> x+…$/);
  assert.ok(post(site).size <= 4000 && post(site).size > 3990, `${post(site).size} letters`);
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
  assert.ok(e.size <= 4000 && e.size > 3900, `${e.size} letters`);
  assert.match(e.description, /^\*\*Why the map changed\*\*\n> (\\\*)+…\n\*\*Why it's broken\*\*\n> (\\_){300}$/);
});

test("a reason keeps its line breaks, saved and posted", async () => {
  const site = makeSite(), kept = "* Fixed CP 4\n* New hints\n\nMore soon";
  assert.equal((await edit(site, PLAYER, { reason: "  * Fixed  CP 4 \r\n* New\thints\n\n \n\nMore soon\n" })).status, 200);
  assert.equal(line(site).edits.at(-1).reason, kept);
  assert.equal(post(site).description, "**Why the map changed**\n>>> \\* Fixed CP 4\n\\* New hints\n\nMore soon");
  // An undo's too
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "One\nTwo" })).status, 200);
  assert.equal(line(site).edits.at(-1).reason, "One\nTwo");
  assert.equal(post(site).description, "**Why it was undone**\n>>> One\nTwo");
  // Beside why it's broken, each line is in the quote
  await edit(site, PLAYER, { reason: "One\n\nTwo", broken: true, brokenReason: "Stuck" });
  assert.equal(post(site).description, "**Why the map changed**\n> One\n> \n> Two\n**Why it's broken**\n> Stuck");
  // Only line breaks isn't a reason
  assert.deepEqual((await edit(site, PLAYER, { map: "ilios", reason: "\n \n" })).body, { error: "reason" });
});
