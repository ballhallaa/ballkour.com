// Who has each course's role, saved to the private repo once a day, as Discord can't say once a role is deleted
import test from "node:test";
import assert from "node:assert/strict";
import { GUILD, OTHER, PLAYER, PRIVATE_REPO, REPO, makeSite, quietly } from "./harness.mjs";

const ONE = "300000000000000001", TEN = "300000000000000010", FIRST = "300000000000000003";
const member = (id, ...roles) => ({ user: { id }, roles });
const make = () => Object.assign(makeSite({ env: { NOTIFY_PLAYERS: "" } }), {
  roles: [{ id: TEN, name: "10 🌙 Moon" }, { id: ONE, name: "1 🇯🇵 Remake" }, { id: FIRST, name: "1st place" }],
  members: [member(PLAYER.id, ONE, FIRST), member(OTHER.id, TEN, ONE)],
});
const DAY = Date.parse("2027-01-03T00:00:00Z"), day = (site, n = 0) => site.cron("0 0 * * *", DAY + n * 864e5);
const saved = (site) => site.read("role-members.json", PRIVATE_REPO);
const saves = (site) => site.commits.filter((c) => c.files.includes("role-members.json"));

test("who has each course's role is saved privately, and only when it changed", async () => {
  const site = make();
  await day(site);
  const at = "2027-01-03T00:00:00Z";
  assert.deepEqual(saved(site), { roles: { [ONE]: { name: "1 🇯🇵 Remake", members: [PLAYER.id, OTHER.id], at }, [TEN]: { name: "10 🌙 Moon", members: [OTHER.id], at } } });
  assert.deepEqual(saves(site).map((c) => c.repo), [PRIVATE_REPO]);
  assert.ok(!site.files(REPO).includes("role-members.json"));
  await day(site, 1);
  assert.equal(saves(site).length, 1);
  site.members[0].roles = [];
  await day(site, 2);
  assert.deepEqual([saved(site).roles[ONE].members, saved(site).roles[ONE].at, saved(site).roles[TEN].at], [[OTHER.id], "2027-01-05T00:00:00Z", at]);
});

test("a deleted role keeps who had it, beside the new one a restored course gets", async () => {
  const site = make(), NEW = "300000000000000099";
  await day(site);
  site.roles = site.roles.filter((r) => r.id !== ONE);
  site.members.forEach((m) => { m.roles = m.roles.filter((r) => r !== ONE); });
  await day(site, 1);
  await day(site, 2);
  assert.equal(saves(site).length, 2);
  site.roles.push({ id: NEW, name: "1 🇯🇵 Remake" });
  await day(site, 3);
  const { roles } = saved(site);
  assert.deepEqual([roles[ONE].members, roles[ONE].gone, roles[NEW].members], [[PLAYER.id, OTHER.id], "2027-01-04T00:00:00Z", []]);
});

test("everyone is looked at on a server with over 1,000 members", async () => {
  const site = make();
  site.members = Array.from({ length: 2300 }, (_, i) => member(String(400000000000000000n + BigInt(i)), ONE));
  await day(site);
  assert.equal(saved(site).roles[ONE].members.length, 2300);
});

test("nothing is saved when Discord doesn't list everyone, so no one is lost from it", async () => {
  for (const [status, at] of [[403, "0"], [500, "0"], [500, "400000000000000999"]]) {
    const site = make();
    await day(site);
    const was = saved(site);
    site.members = Array.from({ length: 1500 }, (_, i) => member(String(400000000000000000n + BigInt(i))));
    site.intercept = (url) => (url.pathname.endsWith(`/guilds/${GUILD}/members`) && url.searchParams.get("after") === at ? new Response("{}", { status }) : null);
    const { lines } = await quietly(() => day(site, 1));
    assert.ok(lines.some((l) => l.startsWith("course roles' members:")), lines.join("\n"));
    assert.deepEqual(saved(site), was);
  }
});
