// The comments under a YouTube video: only for the videos of runs and courses on the site, so nobody can spend the
// API's daily allowance on others (see "YouTube comments" in cloudflare/worker.js)
import test from "node:test";
import assert from "node:assert/strict";
import { COURSES, course, makeSite } from "./harness.mjs";

test("a course's own video has its comments, and a video the site doesn't have gets none", async () => {
  const video = (id) => ({ video: `https://youtu.be/${id}` });
  const site = makeSite({ env: { YOUTUBE_KEY: "x" }, files: { [COURSES]: { lastId: 3, courses: [
    course(1, "Remake", video("ccccccccccc")), course(2, "Old", { status: "deleted", ...video("ddddddddddd") }), course(3, "Gone", { status: "deleted", purged: true, ...video("eeeeeeeeeee") }),
  ] } } });
  const asked = [];
  site.intercept = (url) => {
    if (!url.hostname.endsWith("googleapis.com")) return null;
    asked.push(url.searchParams.get("videoId") || url.searchParams.get("id"));
    return new Response(JSON.stringify({ items: [] }));
  };
  const status = async (id) => (await site.ask("GET", `/api/comments?v=${id}`)).status;
  assert.deepEqual([await status("ccccccccccc"), await status("ddddddddddd")], [200, 200]);
  assert.deepEqual([await status("eeeeeeeeeee"), await status("fffffffffff")], [404, 404]);
  assert.deepEqual([...new Set(asked)], ["ccccccccccc", "ddddddddddd"]);
});
