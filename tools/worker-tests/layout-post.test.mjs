// What the post about a new layout on Discord says changed in it, checkpoint by checkpoint, and that it always fits
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { COURSES, OTHER, PLAYER, cardOf, course, makeSite, quietly } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const cps = (n, more = () => ({})) => Array.from({ length: n }, (_, i) => ({ at: [i * 10, 1, 2], ...(i < n - 1 ? { grapples: 1, piledriver: true } : {}), ...more(i) }));
const lines = (checkpoints, more = {}) => I.latestExport(I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 2, name: "Hundred", author: "Someone", map: "Hanamura", mode: "Skirmish", checkpoints, hintEffects: [], ...more }))))
  .map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const edit = async (site, more) => {
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", reason: "why", ...more });
  assert.equal(status, 200, JSON.stringify(body));
};
const post = (site) => cardOf(site.posts.filter((p) => p.channel === "edits").at(-1));
const fields = (site) => post(site).fields.map((f) => [f.name, f.value]);
const diff = (...l) => `\`\`\`diff\n${l.join("\n")}\n\`\`\``;

test("a new layout with the same counts says them once, and what's different, and so does its undo", async () => {
  const site = makeSite(), by = ["Changed by", `<@${PLAYER.id}>`];
  await edit(site, { log: lines(cps(5)), elements: 900 });
  await edit(site, { log: lines(cps(5, (i) => (i === 2 ? { bhops: 2 } : {}))), elements: 900 });
  const [layout, log, who, ...rest] = fields(site);
  assert.deepEqual([layout, log, rest], [["Layout", "4 checkpoints, 0 hints"], ["Checkpoints", diff("CP 2: bhops 1 → 2")], []]);
  assert.equal(who[0], by[0]);
  await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "back" });
  assert.deepEqual(fields(site)[1], ["Checkpoints", diff("CP 2: bhops 2 → 1")]);
  await site.post("/api/courses/undo", PLAYER, { id: "100", redo: true, reason: "again" });
  assert.deepEqual(fields(site)[1], ["Checkpoints", diff("CP 2: bhops 1 → 2")]);
});

test("its lists come after its counts and the lobby, the course's settings first", async () => {
  const site = makeSite();
  await edit(site, { log: lines(cps(5)) });
  await edit(site, { log: lines(cps(6), { defaultSizes: { ring: 3 } }), lobby: { spot: [1, 2, 3], angle: 4, tilt: 5 }, difficulty: "hard" });
  assert.deepEqual(fields(site).map(([name]) => name), ["Layout", "Lobby", "Start ring size", "Checkpoints", "Difficulty", "Changed by"]);
  assert.equal(fields(site)[2][1], diff("- 2.5 m", "+ 3 m"));
});

test("a long list is said whole, and one that's too long for a post says how many more there are", async () => {
  // Something else at each checkpoint, as those with the same share a line
  const own = (n) => lines(cps(n, (i) => (i < n - 1 ? { at: [i * 10, 2, 2], grapples: (i + 2) % 6, bhops: 1 + Math.floor((i + 2) / 6) % 5, freewalk: i + 2 < 30 ? "Off" : "On" } : {})));
  const site = makeSite();
  await edit(site, { log: lines(cps(46)) });
  await edit(site, { log: own(46) });
  const list = () => post(site).fields.filter((f) => f.value.startsWith("```diff"));
  assert.deepEqual(list().map((f) => f.name), ["Checkpoints"]);
  assert.equal(list().flatMap((f) => f.value.split("\n").slice(1, -1)).length, 45);
  // With a reason that takes up most of the post, and one that takes up all of it
  for (const reason of ["x".repeat(2400), "*".repeat(5000)]) {
    await edit(site, { log: lines(cps(46)), reason });
    assert.ok(post(site).size <= 4000);
    assert.match(list().at(-1).value, /\n…and \d+ more\n```$/);
    assert.ok(list().map((f) => f.value).join("").length > 900);
    await edit(site, { log: own(46) });
  }
});

test("checkpoints with the same change share a line, however far each moved and whatever size its rings are", async () => {
  const site = makeSite();
  await edit(site, { log: lines(cps(9)) });
  await edit(site, { log: lines(cps(9, (i) => (i < 4 ? { at: [i * 10, 2 + i, 2] } : i === 5 || i === 7 ? { ringSize: 1 + i / 10, endRingSize: i } : {}))) });
  assert.deepEqual(fields(site)[1], ["Checkpoints", diff("CPs 0–3: moved", "CPs 5, 7: start ring resized, end ring resized")]);
});

test("a cooldown that changed on its own says so, with no grapples too", async () => {
  const site = makeSite(), held = (...list) => lines(cps(5, (i) => (i < 4 ? { grapples: list[i][0], grappleCooldown: list[i][1] } : {})));
  await edit(site, { log: held([0, 0], ["Unlimited", 0], [0, 0], [1, 0]) });
  await edit(site, { log: held([0, 5], [0, 5], [1, 5], [1, 5]) });
  assert.deepEqual(fields(site)[1], ["Checkpoints", diff("CPs 0, 3: grapple cooldown 0 s → 5 s", "CP 1: grapples unlimited → 0 (5 s cooldown)", "CP 2: grapples 0 → 1 (5 s cooldown)")]);
});

test("a layout that can't be compared still gets its post", async () => {
  const site = makeSite();
  await edit(site, { log: lines(cps(5)) });
  site.intercept = (url, init) => (url.pathname.includes("/contents/exports/") && (!init || !init.method || init.method === "GET") ? new Response("no", { status: 500 }) : null);
  const { lines: said } = await quietly(() => edit(site, { log: lines(cps(6)) }));
  assert.deepEqual(fields(site).map(([name]) => name), ["Layout", "Changed by"]);
  assert.match(said.join("\n"), /couldn't tell what changed in its layout/);
});

test("everything else that changed is git-style too, as it's typed, and nothing in it ends the block", async () => {
  const site = makeSite({ files: { [COURSES]: { lastId: 200, courses: [course(1, "Remake"), course(100, "Hundred", { description: "Old *one*", hintTexts: [{ cp: 1, text: "Jump" }, { cp: 2, text: "Swing" }] })] } } });
  await edit(site, { name: "New-one", author: "@Other & Spiz", makers: [{ id: OTHER.id, name: "Other" }], map: "rialto", difficulty: "hard", description: "```New``` _one_", video: "https://youtu.be/bbbbbbbbbbb", hintTexts: [{ cp: 1, text: "Jump!" }, { cp: 3, text: "Go" }] });
  assert.deepEqual(fields(site).slice(0, -1), [
    ["Name", diff("- Hundred", "+ New-one")],
    ["Made by", diff("- Someone", "+ @Other & Spiz")],
    ["Map", diff("- 🇯🇵 Hanamura", "+ 🇮🇹 Rialto")],
    ["Text hints", diff("- CP 1: Jump", "+ CP 1: Jump!", "- CP 2: Swing", "+ CP 3: Go")],
    ["Difficulty", diff("- Not given", "+ Hard")],
    ["Description", diff("- Old *one*", "+ '''New''' _one_")],
    ["Video", diff("+ https://youtu.be/bbbbbbbbbbb")],
  ]);
});
