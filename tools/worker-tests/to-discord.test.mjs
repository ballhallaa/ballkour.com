// A player's profile on Discord, whose address has their ID in it, only opens for someone signed in.
import test from "node:test";
import assert from "node:assert/strict";
import { OTHER, PLAYER, RUNS, makeSite, run } from "./harness.mjs";

const files = { [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5)] }, lastId: 5 } };
const refIn = async (site) => /"discord\\*":\s*\\*"#([\w-]{27})/.exec(JSON.stringify((await site.ask("GET", "/data/game.json")).body))[1];

test("signed out, it asks for a sign-in and doesn't give the ID away", async () => {
  const site = makeSite({ files });
  const ref = await refIn(site);
  const { status, headers, body } = await site.ask("GET", `/to-discord/${ref}`);
  assert.equal(status, 302);
  assert.equal(headers.get("Location"), `/api/login?to=/to-discord/${ref}`);
  assert.ok(!(JSON.stringify([...headers]) + body).includes(PLAYER.id));
  // Signing in remembers where to come back to
  const login = await site.ask("GET", `/api/login?to=/to-discord/${ref}`);
  assert.match(new URL(login.headers.get("Location")).hostname, /discord\.com$/);
});

test("cancelling the sign-in goes home, not round again", async () => {
  const site = makeSite({ files });
  const ref = await refIn(site);
  const login = await site.ask("GET", `/api/login?to=/to-discord/${ref}`);
  const back = await site.ask("GET", "/api/login/callback?error=access_denied", { headers: { Cookie: login.headers.get("Set-Cookie").split(";")[0] } });
  assert.equal(back.headers.get("Location"), "https://ballkour.com/");
});

test("signed in, it goes on to their profile, and a made-up one is a 404", async () => {
  const site = makeSite({ files });
  const ref = await refIn(site);
  assert.equal((await site.ask("GET", `/to-discord/${ref}`, { as: OTHER })).headers.get("Location"), `https://discord.com/users/${PLAYER.id}`);
  assert.equal((await site.ask("GET", `/to-discord/${"A".repeat(27)}`, { as: OTHER })).status, 404);
});
