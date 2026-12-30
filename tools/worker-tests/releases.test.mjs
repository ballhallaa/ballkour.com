// The versions the page shows: the newest release of the game, and of the website.
import test from "node:test";
import assert from "node:assert/strict";
import { REPO, makeSite } from "./harness.mjs";

const release = (tag_name, published_at, more = {}) => ({ tag_name, published_at, html_url: `https://github.com/${REPO}/releases/tag/${tag_name}`, prerelease: false, draft: false, ...more });
const shown = async (releases) => {
  const site = makeSite();
  site.releases[REPO] = releases;
  return (await site.ask("GET", "/data/game.json")).body.releases.map((x) => x.tag_name);
};

test("a release of only Discord changes isn't shown as the game's version", async () => {
  assert.deepEqual(await shown([
    release("discord-v2026.12.30.00", "2026-12-30T07:00:00Z"),
    release("v2026.12.30-beta.00", "2026-12-30T04:11:50Z"),
    release("v2026.12.29-beta.03", "2026-12-29T22:57:25Z"),
  ]), ["v2026.12.30-beta.00"]);
  // Marked as a pre-release too
  assert.deepEqual(await shown([
    release("discord-v2026.12.30.01", "2026-12-30T08:00:00Z", { prerelease: true }),
    release("v2026.12.30-beta.00", "2026-12-30T04:11:50Z"),
  ]), ["v2026.12.30-beta.00"]);
});

test("the game's newest release is shown, but not a draft", async () => {
  assert.deepEqual(await shown([
    release("v2026.12.31-beta.00", null, { draft: true }),
    release("v2026.12.29-beta.03", "2026-12-29T22:57:25Z"),
    release("v2026.12.30-beta.00", "2026-12-30T04:11:50Z"),
  ]), ["v2026.12.30-beta.00"]);
});
