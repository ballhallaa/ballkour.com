// What moderators and admins can change about a player: their name, link, whether they can change those, and their Discord name and picture.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, HISTORY, LINKS, MOD, OTHER, PLAYER, REPO, RUNS, makeSite, quietly, run } from "./harness.mjs";

const WHY = "Not a nice name"; // every change needs a reason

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

test("only moderators and admins can change a player, or see what's set", async () => {
  const site = makeSite({ files: files(), ...on });
  for (const who of [PLAYER, OTHER]) assert.equal((await site.post("/api/player", who, { discord: OTHER.id, plain: true, link: "", hidden: true })).status, 403);
  assert.equal((await site.post("/api/link", PLAYER, { discord: OTHER.id, link: "" })).status, 200); // only ever their own
  assert.equal(site.read(LINKS).players[OTHER.id].link, "theirs");
  assert.equal((await site.post("/api/player", null, { discord: PLAYER.id, name: "Better" })).status, 401);
  assert.equal((await site.ask("POST", "/api/player", { as: ADMIN, body: { discord: PLAYER.id, name: "Better" }, headers: { Origin: "https://example.com" } })).status, 403);
  const ref = (await refIn(site, "BADNAME")).slice(1);
  assert.equal((await site.ask("GET", `/api/player/${ref}`, { as: OTHER })).status, 403);
  assert.equal((await site.ask("GET", `/api/player/${ref}`, { as: MOD })).status, 200);
  assert.deepEqual((await site.ask("GET", `/api/player/${ref}`, { as: ADMIN })).body, { locked: false, hidden: false, blocked: false, rules: true, last: null, admin: [], staff: false });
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
  const ask = async (body) => (await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, ...body })).body.error;
  assert.equal(await ask({ name: "a b!" }), "name");
  assert.equal(await ask({ link: "12" }), "link");
  assert.equal(await ask({ link: "THEIRS" }), "taken");
  assert.equal(await ask({ link: "other", name: "Better" }), "taken"); // someone's in-game name
  assert.deepEqual([site.commits.length, site.dms.length], [0, 0]);
  // Nothing different: no DM
  assert.equal((await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "BADNAME", link: "badlink", locked: false })).status, 200);
  assert.deepEqual([site.commits.length, site.dms.length], [0, 0]);
});

test("a locked player keeps their name and link, on new runs too, until they're unlocked", async () => {
  const site = makeSite({ files: files(), ...on });
  await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "Better", link: "", locked: true });
  assert.deepEqual(site.read(LINKS).players[PLAYER.id], { n: 1 });
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.locked, "BETTER");
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.locked, null);
  assert.deepEqual((await site.post("/api/name", PLAYER, { name: "Badname" })).body, { error: "locked" });
  assert.deepEqual((await site.post("/api/link", PLAYER, { link: "badlink" })).body, { error: "locked" });
  const { body } = await site.post("/api/submit", PLAYER, { course: 1, name: "Badname", time: "4:00.00", mistakes: 0 });
  assert.equal(body.run.name, "BETTER");
  // A new name moves what they're kept on
  await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "Best" });
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.locked, "BEST");
  await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, locked: false });
  assert.equal((await site.post("/api/name", PLAYER, { name: "Mine" })).status, 200);
});

test("locking without a new name keeps the one on their newest run", async () => {
  const site = makeSite({ files: files(), ...on });
  await site.post("/api/player", ADMIN, { reason: WHY, discord: OTHER.id, locked: true });
  assert.equal((await site.ask("GET", "/api/me", { as: OTHER })).body.user.locked, "OTHER");
});

test("a hidden player's Discord name and picture stay off the players list until they're shown again", async () => {
  const site = makeSite({ files: files(), ...on });
  const list = async () => Object.values((await site.ask("GET", "/data/players.json")).body).map((p) => p.name).filter(Boolean).sort();
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 1));
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 2));
  assert.deepEqual(await list(), ["Other", "Player"]);
  assert.equal((await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, hidden: true })).status, 200);
  assert.deepEqual(await list(), ["Other"]);
  // Sending a run, and the next lookup, don't bring them back
  await site.post("/api/submit", PLAYER, { course: 1, name: "Badname", time: "4:00.00", mistakes: 0 });
  await site.cron("* * * * *", Date.UTC(2026, 5, 3, 0, 17));
  assert.deepEqual(await list(), ["Other"]);
  const { body } = await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, hidden: false });
  assert.equal(body.player.name, "Player");
  assert.deepEqual(await list(), ["Other", "Player"]);
});

test("a legacy name nobody has linked can change, with the claim to it, but not into another legacy player's", async () => {
  const site = makeSite({ files: files(), ...on });
  assert.deepEqual((await site.post("/api/player", ADMIN, { reason: WHY, legacy: "BADOLD", name: "Fine" })).body, { error: "taken" });
  assert.deepEqual((await site.post("/api/player", ADMIN, { reason: WHY, legacy: "NOBODY", name: "Someone" })).body, { error: "none" });
  assert.equal((await site.post("/api/player", ADMIN, { reason: WHY, legacy: "badold", name: "Goodold" })).status, 200);
  assert.deepEqual(site.read(HISTORY)[1].legacy.map((r) => r.name), ["GOODOLD", "FINE"]);
  assert.equal(site.read(RUNS).claims[0].name, "GOODOLD");
  assert.deepEqual(names(site), ["BADNAME", "OTHER"]);
  assert.equal(site.dms.length, 0);
  assert.equal((await site.post("/api/claim/review", MOD, { name: "GOODOLD", discord: OTHER.id, approve: true })).status, 200);
});

test("without the PROFILES storage, the name and link still change", async () => {
  const site = makeSite({ files: files(), env: { PROFILES: undefined } });
  const { status, body } = await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "Better", link: "better", locked: true });
  assert.equal(status, 200);
  assert.deepEqual([body.rules, body.locked, site.read(LINKS).players[PLAYER.id].link], [false, false, "better"]);
  assert.deepEqual(names(site), ["BETTER", "OTHER"]);
});

test("when the name can't be saved, it says so, and what the link is now", async () => {
  const site = makeSite({ files: files(), ...on });
  site.intercept = (url) => (url.pathname === "/graphql" ? new Response("down", { status: 503 }) : null);
  const { out } = await quietly(() => site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "Better", link: "better" }));
  assert.deepEqual([out.status, out.body.error, out.body.link], [502, "off", "better"]);
});

test("a moderator changes a name to BALLKOURER, not to anything else, and the rest like an admin", async () => {
  const site = makeSite({ files: files(), env: { SUBMIT_LIMIT: null, LOG_CHANNEL: "log" } });
  assert.equal((await site.post("/api/player", MOD, { reason: WHY, discord: PLAYER.id, name: "Whatever" })).status, 403);
  assert.equal((await site.post("/api/player", MOD, { reason: WHY, legacy: "BADOLD", name: "Whatever" })).status, 403);
  assert.deepEqual([site.commits.length, site.dms.length], [0, 0]);
  const { status, body } = await site.post("/api/player", MOD, { discord: PLAYER.id, plain: true, link: "", locked: true, hidden: true, reason: "Bad name" });
  assert.equal(status, 200);
  assert.deepEqual([body.name, body.link, body.locked, body.hidden, body.last.byName], ["BALLKOURER", "", true, true, "Mod"]);
  assert.deepEqual(names(site), ["BALLKOURER", "OTHER"]);
  assert.match(site.read(BOARD), /"BALLKOURER, 3:00/);
  assert.equal((await site.ask("GET", "/api/me", { as: PLAYER })).body.user.locked, "BALLKOURER");
  assert.equal(site.dms[0].embeds[0].title, "A moderator changed your profile on ballkour.com");
  const [log] = site.posts.filter((p) => p.channel === "log");
  assert.deepEqual([log.embeds[0].title, log.embeds[0].footer.text], ["A moderator changed a player", "By Mod"]);
  assert.match(log.embeds[0].description, /BADNAME\*\* → \*\*BALLKOURER/);
});

test("each player gets their own BALLKOURER, and keeps it", async () => {
  const site = makeSite({ files: files(), ...on });
  const plain = async (who) => (await site.post("/api/player", MOD, { reason: WHY, ...who, plain: true })).body.name;
  assert.equal(await plain({ discord: PLAYER.id }), "BALLKOURER");
  assert.equal(await plain({ discord: OTHER.id }), "BALLKOURER2");
  assert.equal(await plain({ legacy: "BADOLD" }), "BALLKOURER3");
  assert.equal(await plain({ discord: OTHER.id }), "BALLKOURER2");
  assert.equal(await plain({ legacy: "BALLKOURER3" }), "BALLKOURER3");
  assert.deepEqual(names(site), ["BALLKOURER", "BALLKOURER2"]);
  assert.equal(site.read(HISTORY)[1].legacy[0].name, "BALLKOURER3");
});

const change = (site, who, body) => site.post("/api/player", who, { reason: WHY, ...body }).then((r) => [r.status, r.body.error]);

test("a moderator can take a name off a link, but not give it one", async () => {
  const site = makeSite({ files: files(), ...on });
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, link: "nicer" }), [403, "bad"]);
  assert.equal(site.read(LINKS).players[PLAYER.id].link, "badlink");
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, link: "" }), [200, undefined]);
  assert.deepEqual(site.read(LINKS).players[PLAYER.id], { n: 1 });
});

test("a moderator can't change another moderator, an admin, themselves, or the owner, and an admin can", async () => {
  const site = makeSite({ files: files(), env: { SUBMIT_LIMIT: null, TAG_ROLES: "owner:100000000000000099" } });
  for (const who of [MOD, ADMIN]) for (const body of [{ plain: true }, { link: "" }, { locked: true }, { hidden: true }]) {
    assert.deepEqual(await change(site, MOD, { discord: who.id, ...body }), [403, "staff"]);
  }
  // The owner may have no other role
  site.intercept = (url) => (url.pathname.endsWith(`/members/${OTHER.id}`) ? Response.json({ user: { id: OTHER.id, username: "Other" }, roles: ["100000000000000099"] }) : null);
  assert.deepEqual(await change(site, MOD, { discord: OTHER.id, plain: true }), [403, "staff"]);
  assert.equal((await site.ask("GET", `/api/player/${(await refIn(site, "OTHER")).slice(1)}`, { as: MOD })).body.staff, true);
  assert.deepEqual(await change(site, ADMIN, { discord: OTHER.id, name: "Boss" }), [200, undefined]);
  assert.deepEqual(await change(site, ADMIN, { discord: MOD.id, hidden: true }), [200, undefined]);
  // Discord not saying who they are counts as no
  site.intercept = (url) => (url.pathname.endsWith(`/members/${PLAYER.id}`) ? new Response("down", { status: 500 }) : null);
  const { out } = await quietly(() => change(site, MOD, { discord: PLAYER.id, plain: true }));
  assert.deepEqual(out, [502, "off"]);
});

test("a moderator can't undo what an admin set", async () => {
  const site = makeSite({ files: files(), ...on });
  const shown = async (name) => (await site.ask("GET", `/api/player/${(await refIn(site, name)).slice(1)}`, { as: MOD })).body.admin;
  await change(site, ADMIN, { discord: PLAYER.id, name: "Better", link: "better" });
  assert.deepEqual(await shown("BETTER"), ["name", "link"]);
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, plain: true }), [403, "admin"]);
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, link: "" }), [403, "admin"]);
  // The player changes them since: a moderator can step in again
  await site.post("/api/name", PLAYER, { name: "Worse" });
  await site.post("/api/link", PLAYER, { link: "worse" });
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, plain: true, link: "", locked: true }), [200, undefined]);
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, locked: false }), [200, undefined]);
  // An admin's lock and hiding stay, and with the lock, the name and link do too
  await change(site, ADMIN, { discord: PLAYER.id, locked: true, hidden: true });
  assert.deepEqual(await shown("BALLKOURER"), ["name", "link", "locked", "hidden"]);
  for (const body of [{ locked: false }, { hidden: false }, { plain: true }, { link: "" }]) assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, ...body }), [403, "admin"]);
  await change(site, ADMIN, { discord: PLAYER.id, locked: false, hidden: false });
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, hidden: true }), [200, undefined]);
  // Hidden by a moderator, and left that way by an admin: the admin's now
  await change(site, ADMIN, { discord: PLAYER.id, link: "good" });
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, hidden: false }), [403, "admin"]);
});

test("a legacy name an admin gave stays too", async () => {
  const site = makeSite({ files: files(), ...on });
  await change(site, ADMIN, { legacy: "BADOLD", name: "Goodold" });
  assert.deepEqual(await change(site, MOD, { legacy: "GOODOLD", plain: true }), [403, "admin"]);
  assert.deepEqual(await change(site, MOD, { legacy: "FINE", plain: true }), [200, undefined]);
  assert.deepEqual(await change(site, ADMIN, { legacy: "GOODOLD", name: "Another" }), [200, undefined]);
});

test("a change needs a reason, a legacy name's too", async () => {
  const site = makeSite({ files: files(), env: { SUBMIT_LIMIT: null, LOG_CHANNEL: "log" } });
  for (const who of [ADMIN, MOD]) for (const body of [{ discord: PLAYER.id, plain: true, hidden: true }, { legacy: "BADOLD", plain: true }]) for (const reason of [undefined, "", "  \n "]) {
    assert.deepEqual(await change(site, who, { ...body, reason }), [400, "reason"]);
  }
  assert.equal(site.commits.length + site.dms.length + site.posts.length, 0);
  await change(site, MOD, { legacy: "BADOLD", plain: true, reason: "Rude" });
  assert.equal(site.posts.at(-1).embeds[0].fields[0].value, "Rude");
});

test("a name they change themselves goes on their previous names, newest first, and one a moderator or admin changes doesn't", async () => {
  const site = makeSite({ files: files(), ...on });
  const was = () => site.read(LINKS).players[PLAYER.id].was;
  const rename = async (name) => (await site.post("/api/name", PLAYER, { name })).body.was;
  assert.deepEqual(await rename("First"), ["BADNAME"]);
  assert.deepEqual(site.commits.at(-1).files.includes(LINKS), true); // the same commit as their runs
  await rename("Second");
  assert.deepEqual(was(), ["FIRST", "BADNAME"]);
  // Back to one from before: it's their name now, not a previous one
  assert.deepEqual(await rename("First"), ["SECOND", "BADNAME"]);
  assert.deepEqual(await rename("First"), ["SECOND", "BADNAME"]);
  assert.deepEqual(site.read(LINKS).players[PLAYER.id], { n: 1, link: "badlink", was: ["SECOND", "BADNAME"] });
  // A new link leaves them be, and the page gets them under a ref
  await site.post("/api/link", PLAYER, { link: "other" });
  assert.deepEqual(was(), ["SECOND", "BADNAME"]);
  const shown = JSON.parse((await site.ask("GET", "/data/game.json")).body.files[LINKS]).players;
  assert.deepEqual(shown[await refIn(site, "FIRST")].was, ["SECOND", "BADNAME"]);
  assert.equal(shown[PLAYER.id], undefined);
  await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, name: "Better" });
  assert.deepEqual(was(), ["SECOND", "BADNAME"]);
  // Nor does the one a moderator gives
  await site.post("/api/player", MOD, { reason: WHY, discord: OTHER.id, plain: true });
  await site.post("/api/name", OTHER, { name: "Mine" });
  assert.deepEqual(site.read(LINKS).players[OTHER.id], { n: 2, link: "theirs" });
});

test("a name only on a turned-down run isn't a previous name", async () => {
  const site = makeSite({ files: { ...files(), [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5, { name: "FIRST" })] }, declined: { 1: [run(PLAYER, "2:00.00", 7, { name: "TYPO" })] }, lastId: 7 }, [BOARD]: "", [LINKS]: { last: 0, players: {} } }, ...on });
  assert.deepEqual((await site.post("/api/name", PLAYER, { name: "Second" })).body.was, ["FIRST"]);
  assert.equal(site.read(RUNS).declined[1][0].name, "SECOND");
  assert.deepEqual(site.read(LINKS), { last: 1, players: { [PLAYER.id]: { n: 1, was: ["FIRST"] } } }); // a number too, without one yet
});

const withOld = () => {
  const f = { ...files(), [LINKS]: { last: 2, players: { [PLAYER.id]: { n: 1, was: ["WORSE", "GOOD"] }, [OTHER.id]: { n: 2, was: ["KEPT"] } } } };
  f[HISTORY][1].legacy[0].discord = PLAYER.id; // a claimed run, still under its old name
  return f;
};

test("moderators and admins can take any of someone's previous names off their profile", async () => {
  for (const [who, plus] of [[MOD, {}], [ADMIN, { name: "Better" }]]) {
    const site = makeSite({ files: withOld(), ...on });
    assert.deepEqual(await change(site, PLAYER, { discord: OTHER.id, forget: ["KEPT"] }), [403, "bad"]);
    assert.equal((await site.post("/api/player", who, { discord: PLAYER.id, forget: ["WORSE"] })).body.error, "reason");
    for (const forget of [true, "WORSE", [1], [""]]) assert.deepEqual(await change(site, who, { discord: PLAYER.id, forget }), [400, "bad"]);
    const { body } = await site.post("/api/player", who, { reason: WHY, discord: PLAYER.id, forget: ["WORSE"], now: "BADNAME", ...plus });
    assert.deepEqual(body.was, ["GOOD"]);
    assert.deepEqual(site.read(LINKS).players, { [PLAYER.id]: { n: 1, was: ["GOOD"] }, [OTHER.id]: { n: 2, was: ["KEPT"] } });
    // A run under a name that stays keeps it, unless they all get a new one
    assert.deepEqual([site.read(HISTORY)[1].legacy[0].name, names(site)[0]], plus.name ? ["BETTER", "BETTER"] : ["BADOLD", "BADNAME"]);
    assert.match(site.dms[0].embeds[0].description, /This previous name doesn’t show.*\*\*WORSE\*\*/);
    assert.ok(!/WORSE|GOOD/.test(JSON.stringify(site.commits)));
  }
});

test("players can take any of their own previous names off, also one that's still on a run", async () => {
  const site = makeSite({ files: withOld(), ...on });
  const forget = async (...list) => (await site.post("/api/name", PLAYER, { forget: list, now: "BADNAME" })).body;
  assert.equal((await site.post("/api/name", null, { forget: ["WORSE"] })).status, 401);
  assert.equal((await site.post("/api/name", PLAYER, { forget: "WORSE" })).status, 400);
  assert.deepEqual(await forget("badold"), { ok: true, name: "BADNAME", was: ["WORSE", "GOOD"] });
  assert.deepEqual([site.read(HISTORY)[1].legacy[0].name, names(site)[0]], ["BADNAME", "BADNAME"]);
  assert.deepEqual((await forget("GOOD")).was, ["WORSE"]);
  const commits = site.commits.length;
  assert.deepEqual((await forget("KEPT")).was, ["WORSE"]); // somebody else's: nothing to take off
  assert.equal(site.commits.length, commits);
  assert.deepEqual((await forget("WORSE")).was, []);
  assert.deepEqual(site.read(LINKS).players, { [PLAYER.id]: { n: 1 }, [OTHER.id]: { n: 2, was: ["KEPT"] } });
  assert.deepEqual(names(site), ["BADNAME", "OTHER"]);
  assert.ok(!/GOOD|WORSE|BADOLD/.test(JSON.stringify(site.commits)));
  assert.equal(site.dms.length, 0);
});

test("taking a name off is no way around the name someone's kept on, or one an admin gave", async () => {
  const site = makeSite({ files: withOld(), ...on });
  await site.post("/api/player", ADMIN, { reason: WHY, discord: PLAYER.id, locked: true });
  assert.equal((await site.post("/api/name", PLAYER, { forget: ["BADNAME"], now: "BADOLD" })).body.error, "locked");
  assert.deepEqual(await change(site, MOD, { discord: PLAYER.id, forget: ["BADNAME"], now: "BADOLD" }), [403, "admin"]);
  assert.equal((await site.post("/api/name", PLAYER, { forget: ["GOOD"], now: "BADNAME" })).status, 200);
  // And now can't be a name they've never had
  const { body } = await site.post("/api/name", PLAYER, { forget: ["BADOLD"], now: "MADEUP" });
  assert.equal(body.name, "BADNAME");
  assert.ok(!site.read(HISTORY)[1].legacy.some((r) => r.name === "MADEUP"));
});
