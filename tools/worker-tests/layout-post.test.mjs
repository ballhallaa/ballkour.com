// What the post about a new layout on Discord says changed in it, checkpoint by checkpoint, and that it always fits
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { COURSES, PLAYER, makeSite, quietly } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../editor/import.js");

const cps = (n, more = () => ({})) => Array.from({ length: n }, (_, i) => ({ at: [i * 10, 1, 2], ...(i < n - 1 ? { grapples: 1, piledriver: true } : {}), ...more(i) }));
const lines = (checkpoints, more = {}) => I.latestExport(I.courseData(I.readCourseData(JSON.stringify({ courseDataVersion: 2, name: "Hundred", author: "Someone", map: "Hanamura", mode: "Skirmish", checkpoints, hintEffects: [], ...more }))))
  .map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const edit = async (site, more) => {
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", reason: "why", ...more });
  assert.equal(status, 200, JSON.stringify(body));
};
const post = (site) => site.posts.filter((p) => p.channel === "edits").at(-1).embeds[0];
const fields = (site) => post(site).fields.map((f) => [f.name, f.value]);
const diff = (...l) => `\`\`\`diff\n${l.join("\n")}\n\`\`\``;
const fits = (e) => {
  assert.ok([e.title, e.description, ...e.fields.flatMap((f) => [f.name, f.value])].join("").length <= 6000);
  assert.ok(e.fields.length <= 25 && e.fields.every((f) => f.name && f.value && f.value.length <= 1024));
};

test("a new layout with the same counts says them once, and what's different, and so does its undo", async () => {
  const site = makeSite(), by = ["Changed by", `<@${PLAYER.id}>`];
  await edit(site, { log: lines(cps(5)), elements: 900 });
  await edit(site, { log: lines(cps(5, (i) => (i === 2 ? { bhops: 2 } : {}))), elements: 900 });
  const [layout, log, who, ...rest] = fields(site);
  assert.deepEqual([layout, log, rest], [["Layout", "4 checkpoints, 0 hints, 900 elements"], ["Checkpoints", diff("CP 2: bhops 1 → 2")], []]);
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
  assert.deepEqual(fields(site).map(([name]) => name), ["Layout", "Lobby", "Ring size", "Checkpoints", "Difficulty", "Changed by"]);
  assert.equal(fields(site)[2][1], diff("- 2.5 m", "+ 3 m"));
});

test("a long list goes on in more fields, and one that's too long for a post says how many more there are", async () => {
  const moved = (n) => lines(cps(n, (i) => ({ at: [i * 10, 1 + (i + 1) / 10, 2] })));
  const site = makeSite();
  await edit(site, { log: lines(cps(100)) });
  await edit(site, { log: moved(100) });
  const list = () => post(site).fields.filter((f) => f.value.startsWith("```diff"));
  assert.deepEqual(list().map((f) => f.name), ["Checkpoints", "\u200b"]);
  assert.equal(list().flatMap((f) => f.value.split("\n").slice(1, -1)).length, 100);
  fits(post(site));
  // With a reason that takes up most of the post, and one that takes up all of it
  for (const reason of ["x".repeat(4070), "*".repeat(5000)]) {
    await edit(site, { log: lines(cps(100)), reason });
    fits(post(site));
    assert.match(list().at(-1).value, /\n…and \d+ more\n```$/);
    assert.ok(list().map((f) => f.value).join("").length > 900);
    await edit(site, { log: moved(100) });
  }
});

test("a layout that can't be compared still gets its post", async () => {
  const site = makeSite();
  await edit(site, { log: lines(cps(5)) });
  site.intercept = (url, init) => (url.pathname.includes("/contents/exports/") && (!init || !init.method || init.method === "GET") ? new Response("no", { status: 500 }) : null);
  const { lines: said } = await quietly(() => edit(site, { log: lines(cps(6)) }));
  assert.deepEqual(fields(site).map(([name]) => name), ["Layout", "Changed by"]);
  assert.match(said.join("\n"), /couldn't tell what changed in its layout/);
});
