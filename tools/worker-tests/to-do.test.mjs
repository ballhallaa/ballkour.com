// The owner's daily to-do list from Ballkyrie.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { OTHER, PLAYER, RUNS, makeSite, quietly, run } from "./harness.mjs";

const OWNER = "100000000000000008", CRON = "0 0 * * *", AT = Date.parse("2026-12-23T00:00:00Z");
const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
// GitHub's and Discord's answers that only this needs
const world = (site, { pulls = [], runs = [], fail = false } = {}) => {
  site.intercept = (url) => {
    if (/\/pulls$/.test(url.pathname)) return fail ? json({}, 500) : json(url.pathname.includes("ballkour.com") ? pulls : []);
    if (/\/actions\/runs$/.test(url.pathname)) return json({ workflow_runs: url.pathname.includes("ballkour.com") ? [] : runs.filter((r) => r.head_branch === url.searchParams.get("branch")) });
    if (/\/guilds\/\d+$/.test(url.pathname)) return json({ owner_id: OWNER });
    return null;
  };
  return site;
};
const claim = (name, status) => ({ name, discord: OTHER.id, sentAt: "2026-12-22T00:00:00Z", status });
const waiting = { [RUNS]: {
  pending: { 1: [run(PLAYER, "3:00.00", 5, { sentAt: "2026-12-21T00:00:00Z" })], 100: [run(OTHER, "4:00.00", 6, { sentAt: "2026-12-22T23:00:00Z", mode: "assisted", ground: 5 })] },
  claims: [claim("Old", "pending"), claim("Done", "approved")], lastId: 6,
} };

test("the owner hears what's waiting: runs, claims, pull requests, and failed workflows", async () => {
  const flow = (workflow_id, name, conclusion, more = {}) => ({ workflow_id, id: 90, name, head_branch: "main", conclusion, updated_at: "2026-12-22T09:00:00Z", ...more });
  const site = world(makeSite({ files: waiting }), {
    pulls: [{ number: 12, title: "fix: [a] thing", created_at: "2026-12-20T00:00:00Z" }, { number: 13, title: "Not yet", draft: true, created_at: "2026-12-20T00:00:00Z" }],
    runs: [flow(1, "Daily", "failure"), flow(2, "Fixed since", "success"), flow(2, "Fixed since", "failure"), flow(3, "A branch", "failure", { head_branch: "feat/x" }), flow(4, "New runs", "failure", { head_branch: "live-data" })],
  });
  await quietly(() => site.cron(CRON, AT));
  assert.equal(site.dms.length, 1);
  assert.equal(site.dms[0].to, OWNER);
  const [e] = site.dms[0].embeds;
  assert.equal(e.title, "6 things waiting for you");
  assert.deepEqual(e.fields.map((f) => f.name), ["Runs to check (2)", "Legacy claims to check (1)", "Site pull requests (1)", "Game workflows that failed (2)"]);
  assert.equal(e.fields[0].value, "- [PLAYER, 3:00.00](https://ballkour.com/runs/5) on Course 1 Remake, sent 2 days ago\n- [OTHER, 4:00.00 (Assisted)](https://ballkour.com/runs/6) on Course 100 Hundred, sent 1 hour ago");
  assert.match(e.fields[2].value, /pull\/12\) fix: \\\[a\\\] thing, opened 3 days ago/);
});

test("the leaderboard bot's daily run starts first, and the message still goes out if it can't", async () => {
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" });
  const site = world(makeSite({ files: waiting, env: { GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: key } }));
  const answer = site.intercept;
  let asked = null; // whether the bot had been started when the owner was looked up
  site.intercept = (url) => {
    if (/\/installation$/.test(url.pathname)) return json({ id: 2 });
    if (/\/access_tokens$/.test(url.pathname)) return json({ token: "t", expires_at: new Date(Date.now() + 36e5).toISOString() }, 201);
    if (/\/guilds\/\d+$/.test(url.pathname)) asked = site.workflows.length;
    return answer(url);
  };
  await site.cron(CRON, AT);
  assert.deepEqual(site.workflows, [{ workflow: "leaderboard-daily.yml", ref: "main" }]);
  assert.equal(asked, 1);
  assert.equal(site.dms.length, 1);
  const without = world(makeSite({ files: waiting }));
  await quietly(() => without.cron(CRON, AT));
  assert.deepEqual([without.workflows.length, without.dms.length], [0, 1]);
});

test("nothing goes out with nothing waiting, at another time, or from the test copy", async () => {
  for (const [site, cron] of [[makeSite(), CRON], [makeSite({ files: waiting }), "15,45 * * * *"], [makeSite({ files: waiting, env: { NOTIFY_PLAYERS: "" } }), CRON]]) {
    await quietly(() => world(site).cron(cron, AT));
    assert.equal(site.dms.length, 0);
  }
});

test("a long list is cut short, and what couldn't be read is named", async () => {
  const many = Array.from({ length: 8 }, (_, i) => run(PLAYER, `3:0${i}.00`, i + 1));
  const site = world(makeSite({ files: { [RUNS]: { pending: { 1: many }, lastId: 9 } } }), { fail: true });
  await quietly(() => site.cron(CRON, AT));
  const [e] = site.dms[0].embeds;
  assert.match(e.fields[0].value, /and 3 more/);
  assert.equal(e.footer.text, "Couldn’t look at: site pull requests, game pull requests");
});
