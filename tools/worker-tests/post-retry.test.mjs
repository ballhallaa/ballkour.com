// Ballkyrie's posts get through Discord being busy or down for a moment, and are never posted twice.
import test from "node:test";
import assert from "node:assert/strict";
import { PLAYER, makeSite, quietly } from "./harness.mjs";

const sent = { course: 1, name: "Player", time: "3:00.00", mistakes: 2, video: "https://youtu.be/bbbbbbbbbbb" };
// Discord answers the first posts with these, then works
const flaky = (...answers) => {
  const site = makeSite();
  site.nonces = [];
  site.intercept = (url, init) => {
    if (url.hostname !== "discord.com" || init.method !== "POST" || !url.pathname.endsWith("/runs/messages")) return null;
    site.nonces.push(JSON.parse(init.body).nonce);
    const next = answers.shift();
    return next ? next() : null;
  };
  return site;
};
const busy = (seconds) => () => new Response(JSON.stringify({ retry_after: seconds }), { status: 429, headers: { "Retry-After": String(seconds) } });

test("busy, then down, then through", async () => {
  const site = flaky(busy(0.2), () => new Response("", { status: 502 }));
  assert.equal((await site.post("/api/submit", PLAYER, sent)).status, 200);
  assert.equal(site.posts.length, 1);
  assert.equal(site.nonces.length, 3);
  assert.equal(new Set(site.nonces).size, 1);
});

test("a long wait, or a plain no, isn't tried again", async () => {
  for (const answer of [busy(60), () => new Response("{}", { status: 403 })]) {
    const site = flaky(answer);
    const { out } = await quietly(() => site.post("/api/submit", PLAYER, sent));
    assert.equal(out.status, 200);
    assert.equal(site.nonces.length, 1);
    assert.equal(site.posts.length, 0);
  }
});
