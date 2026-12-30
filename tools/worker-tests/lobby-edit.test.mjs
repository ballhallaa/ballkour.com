// A course's lobby moved, turned, or put back from its Edit form, and what the post about it on Discord says
import test from "node:test";
import assert from "node:assert/strict";
import { COURSES, PLAYER, cardOf, course, makeSite, quietly } from "./harness.mjs";

const HAD = { spot: [70.44, 4.35, -132.56], angle: 95.88, tilt: 36.39 };
const HAD_TEXT = "Moved to (70.44, 4.35, -132.56), facing 95.88°, tilted down 36.39°";
// Its layout's export: its first checkpoint, and its lobby, when it logs one
const layout = (lobby) => ["start 1 (2.5, 1, 2.5) (0, 16, 13) 0", "team 1", ...(lobby ? [`lobby ${lobby}`] : []), "cp 0 (3.02, 0.15, -7.06) (0, 0, 1) 2 2.5 (3.17, -2.1, -15.2) 0 (0, 0, 0)", "cp 1 (9, 9, 9)"].map((l) => `editor export ${l}\n`).join("");
const USUAL = "The usual spot, above CP 0 (3.02, 500.15, -7.06), facing";
const site2 = (more, lobby = "0 0 0") => makeSite({ files: { [`exports/${"a".repeat(32)}.txt`]: layout(lobby), [COURSES]: { lastId: 200, courses: [course(1, "Remake"), course(100, "Hundred", more)] } } });
async function change(site, lobby) {
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", lobby });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(site.read(COURSES).courses.find((c) => c.n === 100).lobby, lobby);
  return cardOf(site.posts.find((p) => p.channel === "edits")).fields.find((f) => f.name === "Lobby").value;
}

test("a lobby that's only turned says which way it looked and looks", async () => {
  assert.equal(await change(site2({ lobby: HAD }), { ...HAD, angle: 71.45, tilt: 43.55 }),
    `${HAD_TEXT} → **Moved to (70.44, 4.35, -132.56), facing 71.45°, tilted down 43.55°**`);
});

test("a lobby moved for the first time says where its layout had it", async () => {
  assert.equal(await change(site2({}), HAD), `${USUAL} 0°, tilted down 0° → **${HAD_TEXT}**`);
  // One turned at the usual spot, one with a spot of its own, and an export from before the editor logged the lobby
  assert.equal(await change(site2({}, "0 180 0"), HAD), `${USUAL} 180°, tilted down 0° → **${HAD_TEXT}**`);
  assert.equal(await change(site2({}, "(1.5, -2, 3.25) -71.4 43.5"), HAD), `At (1.5, -2, 3.25), facing -71.4°, tilted down 43.5° → **${HAD_TEXT}**`);
  assert.equal(await change(site2({}, null), HAD), `${USUAL} 0°, tilted down 0° → **${HAD_TEXT}**`);
});

test("one of 1–15's first layouts is read from its base", async () => {
  assert.equal(await change(site2({ export: undefined, base: "a".repeat(32) }), HAD), `${USUAL} 0°, tilted down 0° → **${HAD_TEXT}**`);
});

test("a lobby put back says where the usual spot is", async () => {
  assert.equal(await change(site2({ lobby: HAD }), { spot: null, angle: 0, tilt: 0 }), `${HAD_TEXT} → **${USUAL} 0°, tilted down 0°**`);
});

test("undoing a move says where the lobby went back to", async () => {
  const site = site2({});
  await change(site, HAD);
  const { status, body } = await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "It was better there" });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(cardOf(site.posts.filter((p) => p.channel === "edits").pop()).fields.find((f) => f.name === "Lobby").value,
    `${HAD_TEXT} → **${USUAL} 0°, tilted down 0°**`);
});

test("a layout that can't be read still gets its post", async () => {
  const site = site2({});
  site.intercept = (url) => (url.pathname.includes("/contents/exports/") ? new Response("no", { status: 500 }) : null);
  const { out, lines } = await quietly(() => change(site, HAD));
  assert.equal(out, `As its layout has it → **${HAD_TEXT}**`);
  assert.match(lines.join("\n"), /couldn't read its layout's lobby/);
});

test("the Edit form gets where the lobby was and is, as the post says it", async () => {
  const site = site2({});
  await change(site, HAD);
  const lobbies = async () => (await site.ask("GET", "/api/courses/data?id=100", { as: PLAYER })).body.lobbies;
  const usual = { spot: null, angle: 0, tilt: 0, usual: [3.02, 500.15, -7.06], moved: false }, moved = { ...HAD, usual: [3.02, 500.15, -7.06], moved: true };
  const { undo } = await lobbies();
  assert.deepEqual([undo.then, undo.now], [usual, moved]);
  assert.equal(undo.at, site.read(COURSES).courses.find((c) => c.n === 100).undo.at(-1).at);
  await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "It was better there" });
  const after = await lobbies();
  assert.deepEqual([after.undo, after.redo.then, after.redo.now], [undefined, moved, usual]);
});
