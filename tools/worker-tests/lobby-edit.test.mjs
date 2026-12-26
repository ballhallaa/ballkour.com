// A course's lobby moved, turned, or put back from its Edit form, and what the post about it on Discord says
import test from "node:test";
import assert from "node:assert/strict";
import { COURSES, PLAYER, course, makeSite } from "./harness.mjs";

const HAD = { spot: [70.44, 4.35, -132.56], angle: 95.88, tilt: 36.39 };
const HAD_TEXT = "Moved to (70.44, 4.35, -132.56), facing 95.88°, tilted down 36.39°";
const site2 = (more) => makeSite({ files: { [COURSES]: { lastId: 200, courses: [course(1, "Remake"), course(100, "Hundred", more)] } } });
async function change(site, lobby) {
  const { status, body } = await site.post("/api/courses/edit", PLAYER, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", lobby });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(site.read(COURSES).courses.find((c) => c.n === 100).lobby, lobby);
  return site.posts.find((p) => p.channel === "edits").embeds[0].fields.find((f) => f.name === "Lobby").value;
}

test("a lobby that's only turned says which way it looked and looks", async () => {
  assert.equal(await change(site2({ lobby: HAD }), { ...HAD, angle: 71.45, tilt: 43.55 }),
    `${HAD_TEXT} → **Moved to (70.44, 4.35, -132.56), facing 71.45°, tilted down 43.55°**`);
});

test("a lobby moved for the first time, and one put back", async () => {
  assert.equal(await change(site2({}), HAD), `As its layout has it → **${HAD_TEXT}**`);
  assert.equal(await change(site2({ lobby: HAD }), { spot: null, angle: 0, tilt: 0 }), `${HAD_TEXT} → **The usual spot, above CP 0**`);
});
