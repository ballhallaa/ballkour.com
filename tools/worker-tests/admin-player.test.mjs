// What admins can change about a player: their name, link, whether they can change those, and their Discord name and picture.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, HISTORY, LINKS, MOD, OTHER, PLAYER, REPO, RUNS, makeSite, quietly, run } from "./harness.mjs";

const BOARD = "leaderboards/1-remake.opy";
const files = () => ({
  [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5, { name: "BADNAME" }), run(OTHER, "3:10.00", 6)] }, claims: [{ name: "BADOLD", discord: OTHER.id, sentAt: "2026-06-01T00:00:00Z", status: "pending" }], lastId: 6 },
  [HISTORY]: { 1: { course: "Remake", legacy: [{ name: "BADOLD", time: "4:30.--", mistakes: 3 }, { name: "FINE", time: "4:40.--", mistakes: 3 }], boards: [] } },
  [LINKS]: { last: 2, players: { [PLAYER.id]: { n: 1, link: "badlink" }, [OTHER.id]: { n: 2, link: "theirs" } } },
  [BOARD]: `rule "Leaderboard":\n    lb = []\n    lb[1] = "BADNAME, 3:00.00, 0"  # discord: ${PLAYER.id}\n    lb[2] = "OTHER, 3:10.00, 0"  # discord: ${OTHER.id}\n`,
});
const on = { env: { SUBMIT_LIMIT: null } };
const names = (site) => site.read(RUNS).runs[1].map((r) => r.name);
const refIn = async (site, name) => JSON.parse((await site.ask("GET", "/data/game.json")).body.files[RUNS]).runs[1].find((r) => r.name === name).discord;

test("only admins can change a player, or see what's set", async () => {
  const site = makeSite({ files: files(), ...on });
  for (const who of [PLAYER, OTHER, MOD]) assert.equal((await site.post("/api/player", who, { discord: PLAYER.id, name: "Better" })).status, 403);
  assert.equal((await site.post("/api/player", null, { discord: PLAYER.id, name: "Better" })).status, 401);
  assert.equal((await site.ask("POST", "/api/player", { as: ADMIN, body: { discord: PLAYER.id, name: "Better" }, headers: { Origin: "https://example.com" } })).status, 403);
  const ref = (await refIn(site, "BADNAME")).slice(1);
  assert.equal((await site.ask("GET", `/api/player/${ref}`, { as: MOD })).status, 403);
  assert.deepEqual((await site.ask("GET", `/api/player/${ref}`, { as: ADMIN })).body, { locked: false, hidden: false, rules: true, last: null });
  assert.deepEqual(names(site), ["BADNAME", "OTHER"]);
});

test("an admin changes a name and link together, and the player gets a DM with the reason", async () => {
  const site = makeSite({ files: files(), ...on });
  const { status, body } = await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Better", link: "better", reason: "Not a nice name" });
  assert.equal(status, 200);
  assert.deepEqual([body.name, body.link, body.n], ["BETTER", "better", 1]);
  assert.ok(!JSON.stringify(body).includes(ADMIN.id));
  assert.deepEqual(names(site), ["BETTER", "OTHER"]);
  assert.match(site.read(BOARD), /"BETTER, 3:00\.00, 0" {2}# discord/);
  assert.match(site.read(BOARD), /"OTHER, 3:10\.00, 0" {2}# discord/);
  assert.deepEqual(site.read(LINKS).players[PLAYER.id], { n: 1, link: "better" });
  assert.deepEqual(site.dms.map((d) => d.to), [PLAYER.id]);
  assert.match(site.dms[0].embeds[0].description, /BETTER.*\n.*profile\/better/);
  assert.equal(site.dms[0].embeds[0].fields[0].value, "Not a nice name");
  for (const c of site.commits.filter((x) => x.repo === REPO)) assert.ok(!/bad|nice/i.test(c.message), c.message);
  const ref = (await refIn(site, "BETTER")).slice(1);
  const { last } = (await site.ask("GET", `/api/player/${ref}`, { as: ADMIN })).body;
  assert.deepEqual([last.byName, last.reason], ["Admin", "Not a nice name"]);
  // Not locked: they can still change it themselves
  assert.equal((await site.post("/api/name", PLAYER, { name: "Mine" })).status, 200);
});

test("names and links follow the same rules as everyone's, and nothing is saved when one doesn't", async () => {
  const site = makeSite({ files: files(), ...on });
  const ask = async (body) => (await site.post("/api/player", ADMIN, { discord: PLAYER.id, ...body })).body.error;
  assert.equal(await ask({ name: "a b!" }), "name");
  assert.equal(await ask({ link: "12" }), "link");
  assert.equal(await ask({ link: "THEIRS" }), "taken");
  assert.equal(await ask({ link: "other", name: "Better" }), "taken"); // someone's in-game name
  assert.deepEqual([site.commits.length, site.dms.length], [0, 0]);
  // Nothing different: no DM
  assert.equal((await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "BADNAME", link: "badlink", locked: false })).status, 200);
  assert.deepEqual([site.commits.length, site.dms.length], [0, 0]);
});

test("a locked player keeps their name and link, on new runs too, until they're unlocked", async () => {
  const site = makeSite({ files: files(), ...on });
  await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Better", link: "", locked: true });
  assert.deepEqual(site.read(LINKS).players[PLAYER.id], { n: 1 });
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.locked, "BETTER");
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.locked, null);
  assert.deepEqual((await site.post("/api/name", PLAYER, { name: "Badname" })).body, { error: "locked" });
  assert.deepEqual((await site.post("/api/link", PLAYER, { link: "badlink" })).body, { error: "locked" });
  const { body } = await site.post("/api/submit", PLAYER, { course: 1, name: "Badname", time: "4:00.00", mistakes: 0 });
  assert.equal(body.run.name, "BETTER");
  // A new name moves what they're kept on
  await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Best" });
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.locked, "BEST");
  await site.post("/api/player", ADMIN, { discord: PLAYER.id, locked: false });
  assert.equal((await site.post("/api/name", PLAYER, { name: "Mine" })).status, 200);
});

test("locking without a new name keeps the one on their newest run", async () => {
  const site = makeSite({ files: files(), ...on });
  await site.post("/api/player", ADMIN, { discord: OTHER.id, locked: true });
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.locked, "OTHER");
});

test("a hidden player's Discord name and picture stay off the players list until they're shown again", async () => {
  const site = makeSite({ files: files(), ...on });
  const list = async () => Object.values((await site.ask("GET", "/data/players.json")).body).map((p) => p.name).filter(Boolean).sort();
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 1));
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 2));
  assert.deepEqual(await list(), ["Other", "Player"]);
  assert.equal((await site.post("/api/player", ADMIN, { discord: PLAYER.id, hidden: true })).status, 200);
  assert.deepEqual(await list(), ["Other"]);
  // Sending a run, and the next lookup, don't bring them back
  await site.post("/api/submit", PLAYER, { course: 1, name: "Badname", time: "4:00.00", mistakes: 0 });
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 17));
  assert.deepEqual(await list(), ["Other"]);
  const { body } = await site.post("/api/player", ADMIN, { discord: PLAYER.id, hidden: false });
  assert.equal(body.player.name, "Player");
  assert.deepEqual(await list(), ["Other", "Player"]);
});

test("a legacy name nobody has linked can change, with the claim to it, but not into another legacy player's", async () => {
  const site = makeSite({ files: files(), ...on });
  assert.deepEqual((await site.post("/api/player", ADMIN, { legacy: "BADOLD", name: "Fine" })).body, { error: "taken" });
  assert.deepEqual((await site.post("/api/player", ADMIN, { legacy: "NOBODY", name: "Someone" })).body, { error: "none" });
  assert.equal((await site.post("/api/player", ADMIN, { legacy: "badold", name: "Goodold" })).status, 200);
  assert.deepEqual(site.read(HISTORY)[1].legacy.map((r) => r.name), ["GOODOLD", "FINE"]);
  assert.equal(site.read(RUNS).claims[0].name, "GOODOLD");
  assert.deepEqual(names(site), ["BADNAME", "OTHER"]);
  assert.equal(site.dms.length, 0);
  assert.equal((await site.post("/api/claim/review", MOD, { name: "GOODOLD", discord: OTHER.id, approve: true })).status, 200);
});

test("without the PROFILES storage, the name and link still change", async () => {
  const site = makeSite({ files: files(), env: { PROFILES: undefined } });
  const { status, body } = await site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Better", link: "better", locked: true });
  assert.equal(status, 200);
  assert.deepEqual([body.rules, body.locked, site.read(LINKS).players[PLAYER.id].link], [false, false, "better"]);
  assert.deepEqual(names(site), ["BETTER", "OTHER"]);
});

test("when the name can't be saved, it says so, and what the link is now", async () => {
  const site = makeSite({ files: files(), ...on });
  site.intercept = (url) => (url.pathname === "/graphql" ? new Response("down", { status: 503 }) : null);
  const { out } = await quietly(() => site.post("/api/player", ADMIN, { discord: PLAYER.id, name: "Better", link: "better" }));
  assert.deepEqual([out.status, out.body.error, out.body.link], [502, "off", "better"]);
});
