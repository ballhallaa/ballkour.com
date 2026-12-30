// Submit a run is at /submit-run, and its older address, /submit, goes there
import test from "node:test";
import assert from "node:assert/strict";
import { makeSite, PLAYER } from "./harness.mjs";

test("/submit goes to /submit-run, with the language and an old run's link", async () => {
  const site = makeSite();
  for (const [from, to] of [["/submit", "/submit-run"], ["/submit/?lang=de", "/submit-run?lang=de"], ["/submit?check=abc123", "/submit-run?check=abc123"]]) {
    const { status, headers } = await site.ask("GET", from);
    assert.deepEqual([status, new URL(headers.get("Location")).href], [301, `https://ballkour.com${to}`], from);
  }
});

test("/submit-run is the home page, and sending a run is still at /api/submit", async () => {
  const site = makeSite(), asked = [];
  site.env.ASSETS = { fetch: async (r) => { asked.push(new URL(r.url).pathname); return new Response("the page"); } };
  assert.equal((await site.ask("GET", "/submit-run")).status, 200);
  assert.deepEqual(asked, ["/"]);
  assert.notEqual((await site.post("/api/submit", PLAYER, {})).status, 301);
});
