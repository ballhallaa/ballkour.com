// A change or deletion that moves a course's runs first, then can't be saved, leaves the runs where they were.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, HISTORY, OTHER, PLAYER, RUNS, course, makeSite, quietly, run } from "./harness.mjs";

const files = { [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5), run(OTHER, "3:10.00", 6)] }, pending: { 1: [run(OTHER, "2:50.00", 7)] }, archived: {}, declined: {}, removed: {}, lastId: 7 } };
const c = course(1, "Remake");
const change = { id: "1", name: c.name, author: c.author, map: "havana", difficulty: "", reason: "Moved", archive: true };
const failing = (how) => {
  const site = makeSite({ files });
  site.intercept = (url, init) => (init.method === "PUT" && url.pathname.endsWith(`/ballkour/contents/${COURSES}`) ? how(site, url, init) : null);
  return site;
};
const down = () => new Response("down", { status: 503 });
const asItWas = (site) => {
  const runs = site.read(RUNS);
  assert.deepEqual(runs.runs[1].map((r) => r.id), ["5", "6"]);
  assert.deepEqual(runs.pending[1].map((r) => r.id), ["7"]);
  assert.equal(runs.archived[1]?.length ?? 0, 0);
  assert.equal(runs.removed[1]?.length ?? 0, 0);
  assert.ok(!JSON.stringify(runs).includes("purged"));
  assert.equal(site.read(HISTORY)[1]?.archives?.length ?? 0, 0);
  assert.equal(site.read(COURSES).courses[0].status, "approved");
  assert.equal(site.read(COURSES).courses[0].map, "hanamura");
};

test("a change of map that can't be saved", async () => {
  const site = failing(down);
  const { out } = await quietly(() => site.post("/api/courses/edit", PLAYER, change));
  assert.equal(out.status, 502);
  asItWas(site);
});

test("a deletion that can't be saved", async () => {
  const site = failing(down);
  const { out } = await quietly(() => site.post("/api/courses/delete", PLAYER, { id: "1" }));
  assert.equal(out.status, 502);
  asItWas(site);
});

test("a complete deletion that can't be saved", async () => {
  const site = failing(down);
  const { out } = await quietly(() => site.post("/api/courses/delete", ADMIN, { id: "1", reason: "A test", purge: true }));
  assert.equal(out.status, 502);
  asItWas(site);
});

test("GitHub never answering counts as not saved", async () => {
  const site = failing(() => { throw new Error("timed out"); });
  const { out } = await quietly(() => site.post("/api/courses/edit", PLAYER, change));
  assert.equal(out.status, 502);
  asItWas(site);
});

test("GitHub saving it but never answering counts as saved", async () => {
  const site = failing((s, url, init) => { s.write(COURSES, Buffer.from(JSON.parse(init.body).content, "base64").toString()); throw new Error("timed out"); });
  const { status } = await site.post("/api/courses/edit", PLAYER, change);
  assert.equal(status, 200);
  assert.equal(site.read(COURSES).courses[0].map, "havana");
  assert.equal(site.read(RUNS).archived[1].length, 2);
});

test("a complete deletion that works says how many runs came off", async () => {
  const site = makeSite({ files });
  const { body } = await site.post("/api/courses/delete", ADMIN, { id: "1", reason: "A test", purge: true });
  assert.equal(body.removed, 3);
  assert.equal(site.read(RUNS).removed[1].length, 3);
});
