// The picture next to "Signed in as" is the one they have on Discord now, not the one from when they signed in.
import test from "node:test";
import assert from "node:assert/strict";
import { PLAYER, makeSite } from "./harness.mjs";

const NOW = "a_" + "1".repeat(32), HERE = "2".repeat(32);
const member = (more) => (url) => (url.pathname.endsWith(`/members/${PLAYER.id}`) ? Response.json({ user: { id: PLAYER.id, username: "player", avatar: NOW }, roles: [], ...more }) : null);
const pic = async (site) => (await site.ask("GET", "/api/me", { as: PLAYER })).body.user.avatar;

test("their Discord picture now, or their own one for our server", async () => {
  const site = makeSite();
  site.intercept = member({});
  assert.ok((await pic(site)).includes(NOW));
  const other = makeSite();
  other.intercept = member({ avatar: HERE });
  assert.ok((await pic(other)).includes(HERE));
});

test("someone who isn't on our server keeps the one from when they signed in", async () => {
  const site = makeSite();
  site.intercept = (url) => (url.pathname.endsWith(`/members/${PLAYER.id}`) ? new Response("{}", { status: 404 }) : null);
  assert.equal(await pic(site), "");
});
