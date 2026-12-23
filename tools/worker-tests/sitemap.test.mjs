// The sitemap has every course that's still in the game, and its boards.
import test from "node:test";
import assert from "node:assert/strict";
import { COURSES, course, makeSite } from "./harness.mjs";

test("the sitemap follows the course list", async () => {
  const site = makeSite({ files: { [COURSES]: { lastId: 3, courses: [course(1, "Remake"), course(8, "Classic", { code: "ABCDE" }), course(100, "Gone", { status: "deleted" })] } } });
  const { status, headers, body } = await site.ask("GET", "/sitemap.xml");
  assert.equal(status, 200);
  assert.match(headers.get("Content-Type"), /xml/);
  const at = [...body.matchAll(/<loc>https:\/\/ballkour\.com([^<]*)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(at, ["/", "/make-course", "/ratings", "/courses/1", "/courses/1/leaderboard", "/courses/1/leaderboard/assisted", "/courses/8", "/courses/8/leaderboard"]);
});
