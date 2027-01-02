// Hiding a course: moderators and admins take it off the site with a reason, and only an admin puts it back or deletes it.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, COURSES, GUILD, LINKS, MOD, OTHER, PLAYER, PRIVATE_REPO, REPO, RUNS, cardOf, course, makeSite, quietly, run } from "./harness.mjs";
const ROLE_1 = "300000000000000077"; // course 1's own, on Discord

const make = (first = {}, more = {}) => makeSite({
  files: {
    [COURSES]: { lastId: 200, courses: [course(1, "Badname", first), course(100, "Hundred")] },
    [RUNS]: { runs: { 1: [run(PLAYER, "3:00.00", 5)] }, lastId: 6 },
    [LINKS]: { last: 2, players: { [PLAYER.id]: { n: 1 }, [OTHER.id]: { n: 2 } } },
  },
  env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null },
  ...more,
});
const send = (site, who, body, where = "hide") => site.post(`/api/courses/${where}`, who, body).then((r) => [r.status, r.body.error]);
const hide = (site, who = MOD, more = {}) => send(site, who, { id: "1", reason: "Rude name", ...more });
const line = (site) => site.read(COURSES).courses.find((c) => c.id === "1");
const kept = (site) => site.read("courses.json", PRIVATE_REPO).courses["1"];
const listed = async (site) => JSON.stringify((await site.ask("GET", "/data/game.json")).body);
const OK = [200, undefined];

test("a moderator hides a course with a reason: it's off the site, and its runs are kept", async () => {
  const site = make();
  for (const who of [null, PLAYER, OTHER]) assert.equal((await hide(site, who))[0], who ? 403 : 401);
  for (const reason of ["", "  ", "x".repeat(301)]) assert.deepEqual(await hide(site, MOD, { reason }), [400, "reason"]);
  assert.match(await listed(site), /Badname/);
  assert.deepEqual(await hide(site), OK);
  assert.equal(line(site).status, "hidden");
  const files = JSON.parse(await listed(site)).files;
  assert.equal(JSON.parse(files[COURSES]).courses.filter((c) => c.status === "approved").length, 1);
  assert.equal(site.read(RUNS).runs[1].length, 1);
  assert.deepEqual(await hide(site), [404, "gone"]);
});

test("why, and who did it, stay out of the public data", async () => {
  const site = make();
  await hide(site);
  const all = site.commits.filter((c) => !c.repo || c.repo === REPO);
  assert.doesNotMatch(JSON.stringify(line(site)), /Rude name|100000000000000003/);
  assert.ok(all.every((c) => !/Rude name|Badname/.test(JSON.stringify(c.message || ""))));
  assert.deepEqual([kept(site).sender, kept(site).hidden.byName, kept(site).hidden.reason], [PLAYER.id, "Mod", "Rude name"]);
});

test("whoever sent it gets a DM with the reason, and it's only in the log, not with the other course posts", async () => {
  const site = make();
  await hide(site);
  assert.deepEqual(site.dms.map((d) => d.to), [PLAYER.id]);
  assert.match(site.dms[0].embeds[0].title, /was hidden/);
  assert.equal(site.dms[0].embeds[0].fields[0].value, "Rude name");
  assert.deepEqual(site.posts.map((p) => p.channel), ["log"]);
  assert.match(site.posts[0].embeds[0].title, /^Course 1 hidden: Badname$/);
});

test("nothing can be sent for it or changed on it while it's hidden", async () => {
  const site = make();
  await hide(site);
  const run1 = { course: 1, name: "Player", time: "2:50.00", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" };
  assert.notEqual((await site.post("/api/submit", PLAYER, run1)).status, 200);
  assert.notEqual((await send(site, PLAYER, { id: "1", name: "Other", author: "Someone", map: "hanamura", difficulty: "" }, "edit"))[0], 200);
  assert.notEqual((await send(site, PLAYER, { id: "1" }, "delete"))[0], 200);
  assert.equal(line(site).status, "hidden");
});

test("a moderator can't hide one that staff sent or are tagged in, or that nobody sent, but an admin can", async () => {
  const none = makeSite({ files: { [COURSES]: { lastId: 200, courses: [course(3, "Old")] } }, env: { SUBMIT_LIMIT: null } });
  assert.deepEqual(await hide(none, MOD, { id: "3" }), [403, "admin"]);
  assert.deepEqual(await hide(none, ADMIN, { id: "3" }), OK);
  const tagged = make({ makers: [{ id: ADMIN.id, name: "Admin" }] });
  assert.deepEqual(await hide(tagged), [403, "admin"]);
  assert.deepEqual(await hide(tagged, ADMIN), OK);
});

test("only an admin puts it back, and a moderator can't hide it again until it's changed", async () => {
  const site = make();
  await hide(site);
  assert.deepEqual(await send(site, MOD, { id: "1", show: true }), [403, "admin"]);
  assert.deepEqual(await send(site, ADMIN, { id: "1", show: true }), OK);
  assert.equal(line(site).status, "approved");
  assert.equal(line(site).hiddenAt, undefined);
  assert.equal(kept(site).hidden, undefined);
  assert.equal(kept(site).sender, PLAYER.id);
  assert.match(await listed(site), /Badname/);
  assert.match(site.dms.at(-1).embeds[0].title, /is back on ballkour\.com/);
  assert.deepEqual(await hide(site), [403, "admin"]);
  assert.deepEqual(await send(site, PLAYER, { id: "1", name: "Worse", author: "Someone", map: "hanamura", difficulty: "" }, "edit"), OK);
  assert.deepEqual(await hide(site), OK);
});

test("an archived one goes back to being archived", async () => {
  const site = make({ status: "deleted", downAt: "2026-06-05T00:00:00Z" });
  assert.deepEqual(await hide(site), OK);
  assert.deepEqual(await send(site, ADMIN, { id: "1", show: true }), OK);
  assert.deepEqual([line(site).status, line(site).was], ["deleted", undefined]);
});

test("the box can block whoever sent it too", async () => {
  const site = make();
  const { body } = await site.post("/api/courses/hide", MOD, { id: "1", reason: "Rude name", block: true });
  assert.deepEqual(body, { ok: true, blocked: true });
  assert.equal((await site.post("/api/courses/submit", PLAYER, { name: "Again", map: "hanamura", log: "" })).body.error, "blocked");
  assert.match(site.dms[0].embeds[0].description, /can’t send runs, courses, or legacy run claims any more/);
  assert.equal(site.dms.length, 1);
});

test("moderators and admins see the hidden ones, without anyone's Discord ID", async () => {
  const site = make();
  await hide(site);
  for (const who of [null, PLAYER]) assert.equal((await site.ask("GET", "/api/courses/hidden", { as: who })).status, 403);
  for (const who of [MOD, ADMIN]) {
    const { body } = await site.ask("GET", "/api/courses/hidden", { as: who });
    assert.deepEqual(body.courses.map((c) => [c.n, c.name, c.byName, c.reason, c.blocked]), [[1, "Badname", "Mod", "Rude name", false]]);
    assert.doesNotMatch(JSON.stringify(body), /10000000000000000\d/);
  }
});

test("an admin deletes a hidden one completely, with no public post", async () => {
  const site = make();
  await hide(site);
  site.posts.length = 0;
  assert.notEqual((await send(site, MOD, { id: "1", reason: "Rude", purge: true }, "delete"))[0], 200);
  assert.deepEqual(await send(site, ADMIN, { id: "1", reason: "Rude", purge: true }, "delete"), OK);
  assert.deepEqual([line(site).status, line(site).purged], ["deleted", true]);
  assert.deepEqual([...new Set(site.posts.map((p) => p.channel))], ["log"]);
  assert.equal(site.dms.at(-1).to, PLAYER.id);
  assert.deepEqual((await site.ask("GET", "/api/courses/hidden", { as: ADMIN })).body.courses, []);
});

test("the owner's to-do list has the hidden ones", async () => {
  const OWNER = "100000000000000008", site = make();
  await hide(site);
  site.dms.length = 0;
  site.intercept = (url) => {
    const json = (x) => new Response(JSON.stringify(x));
    if (/\/pulls$/.test(url.pathname)) return json([]);
    if (/\/actions\/runs$/.test(url.pathname)) return json({ workflow_runs: [] });
    return /\/guilds\/\d+$/.test(url.pathname) ? json({ owner_id: OWNER }) : null;
  };
  await quietly(() => site.cron("0 0 * * *", Date.now()));
  assert.deepEqual(site.dms.map((d) => d.to), [OWNER]);
  assert.match(JSON.stringify(site.dms[0].embeds[0].fields), /Hidden courses to put back or delete/);
});

const VIEW = 1024n, BOT = "100000000000000009";
// The server's channels: two courses' forums, one of them with its course's role let in, and one that isn't a course's
const channels = () => {
  const forum = (id, parent_id, name, permission_overwrites = []) => ({ id, type: 15, parent_id, name, permission_overwrites });
  return [
    { id: "c1", type: 4, name: "🏆 Leaderboards" }, { id: "c2", type: 4, name: "🗺️ Courses" }, { id: "c3", type: 4, name: "Other" },
    forum("f1", "c1", "1│🇯🇵-badname", [{ id: GUILD, type: 0, allow: "0", deny: "2048" }]),
    forum("f2", "c2", "1│🇯🇵-badname", [{ id: ROLE_1, type: 0, allow: "3072", deny: "0" }]),
    forum("f3", "c1", "100│🇯🇵-hundred"), forum("f4", "c3", "1│not-a-course"),
  ];
};
const sees = (f, id) => {
  const o = f.permission_overwrites.find((x) => x.id === id);
  return o && BigInt(o.allow) & VIEW ? true : o && BigInt(o.deny) & VIEW ? false : null; // null: as @everyone
};
const logged = (site) => site.posts.filter((p) => p.channel === "log").at(-1).embeds[0].description;

test("its two forums go private while it's hidden, and back to just what they were", async () => {
  const site = make();
  site.channels = channels();
  assert.deepEqual(await hide(site), OK);
  const [f1, f2, f3, f4] = site.channels.slice(3);
  for (const f of [f1, f2]) {
    assert.equal(sees(f, GUILD), false);
    for (const id of ["1", "2", BOT]) assert.equal(sees(f, id), true); // moderators, admins, and Ballkyrie
  }
  assert.equal(sees(f2, ROLE_1), null); // the course's role
  assert.equal(f2.permission_overwrites.find((o) => o.id === ROLE_1).allow, "2048"); // the rest of what it had stays
  assert.equal(f2.permission_overwrites.find((o) => o.id === BOT).type, 1);
  assert.deepEqual([f3, f4], channels().slice(5));
  assert.match(logged(site), /forums on Discord are private/);
  await send(site, ADMIN, { id: "1", show: true });
  assert.deepEqual(site.channels, channels());
  assert.equal(kept(site).discord, undefined);
  assert.match(logged(site), /Back as they were on Discord: its forums$/);
});

// The every-minute cron, at the minutes it works on this, for as many minutes, with the clock going along
const later = async (t, site, minutes, start = Date.UTC(2026, 11, 30, 12, 0)) => {
  if (!later.on.has(t)) { t.mock.timers.enable({ apis: ["Date"], now: start }); later.on.set(t, start); }
  for (let i = 0; i < minutes; i++) {
    const now = later.on.get(t) + 60e3;
    later.on.set(t, now);
    t.mock.timers.setTime(now);
    if (site.kept.has("hiding") && new Date(now).getUTCMinutes() % 3 === 1) await site.cron("* * * * *", now);
  }
};
later.on = new Map();
const no = (url, init) => (init?.method === "PATCH" && /\/channels\/f\d$/.test(url.pathname) ? new Response("{}", { status: 403 }) : null);

test("what Discord won't change is tried again until it does", async (t) => {
  await later(t, make(), 0);
  const site = make();
  site.channels = channels();
  site.intercept = no;
  await quietly(() => hide(site));
  assert.equal(line(site).status, "hidden");
  assert.match(logged(site), /Still working on the rest/);
  await quietly(() => later(t, site, 10));
  assert.equal(sees(site.channels[3], GUILD), null);
  site.intercept = null;
  await later(t, site, 9);
  assert.equal(sees(site.channels[3], GUILD), false);
  assert.match(site.posts.at(-1).embeds[0].title, /^Course 1 hidden on Discord: Badname$/);
  assert.match(logged(site), /^Its forums on Discord are private/);
  assert.equal(site.kept.has("hiding"), false);
  // The same for putting it back, from what they were
  site.intercept = no;
  await quietly(() => send(site, ADMIN, { id: "1", show: true }));
  await quietly(() => later(t, site, 4));
  site.intercept = null;
  await later(t, site, 9);
  assert.deepEqual(site.channels, channels());
  assert.match(site.posts.at(-1).embeds[0].title, /^Course 1 put back on Discord: Badname$/);
  assert.equal(kept(site).discord, undefined);
  assert.equal(site.kept.has("hiding"), false);
});

test("after an hour, the log says what to do by hand", async (t) => {
  await later(t, make(), 0);
  const site = make();
  site.channels = channels();
  site.posts.push({ channel: "runs", id: "555", embeds: [{ title: "New course 1: Badname" }] });
  site.intercept = (url, init) => no(url, init) || (init?.method === "PATCH" && url.pathname.endsWith("/555") ? new Response("{}", { status: 403 }) : null);
  await quietly(() => hide(site));
  await quietly(() => later(t, site, 65));
  assert.match(site.posts.at(-1).embeds[0].title, /, but not all of it: Badname$/);
  assert.match(logged(site), /do it by hand: its forums and these posts\nhttps:\/\/discord\.com\/channels\/\d+\/runs\/555$/);
  assert.equal(site.kept.has("hiding"), false);
});

test("every post about it changes, however many there are, and goes back", async (t) => {
  await later(t, make(), 0);
  const site = make();
  const post = (i) => ({ channel: "runs", id: String(1000 + i), content: "", embeds: [{ title: `Run ${i}`, description: i % 3 ? "**Course 1 🇯🇵 Badname**" : "**Course 100 🇯🇵 Hundred**", ...(i % 5 ? {} : { image: { url: "https://cdn.discordapp.com/run.png" } }) }] });
  site.posts.push(...Array.from({ length: 230 }, (_, i) => post(i)));
  const texts = () => site.posts.filter((p) => p.channel === "runs").map((p) => p.embeds[0].description);
  const was = texts();
  site.intercept = (url) => {
    if (url.hostname === "cdn.discordapp.com") return new Response("a picture");
    // Discord's pages: 100 at a time, before a message
    if (/\/channels\/runs\/messages$/.test(url.pathname)) {
      const before = Number(url.searchParams.get("before")) || Infinity;
      return new Response(JSON.stringify(site.posts.filter((p) => p.channel === "runs" && Number(p.id) < before).reverse().slice(0, 100).map((p) => ({ author: { id: BOT }, timestamp: "2026-12-30T11:00:00Z", ...p }))));
    }
    return null;
  };
  await hide(site);
  assert.match(logged(site), /Still working on the rest/);
  assert.ok(texts().some((x) => /Badname/.test(x)));
  await later(t, site, 60);
  assert.equal(texts().filter((x) => /Badname/.test(x)).length, 0);
  assert.equal(texts().filter((x) => /Hundred/.test(x)).length, 77);
  assert.match(logged(site), /now: 153 posts$/);
  assert.equal(site.kept.has("hiding"), false);
  await send(site, ADMIN, { id: "1", show: true });
  await later(t, site, 60);
  assert.deepEqual(texts(), was);
  assert.match(logged(site), /Back as they were on Discord: 153 posts$/);
  assert.deepEqual([...site.kept.keys()].filter((k) => /^hid/.test(k)), []);
});

test("a run's picture that went in its post just after is found too", async (t) => {
  await later(t, make(), 0);
  const site = make();
  const { id } = (await site.post("/api/submit", PLAYER, { ...RUN, course: 1, time: "2:50.00" })).body.run;
  assert.ok(id);
  const post = () => site.posts.find((p) => p.channel === "runs"), text = post().embeds[0].description;
  await hide(site);
  assert.doesNotMatch(post().embeds[0].description, /Badname/);
  post().embeds[0].description = text;
  await later(t, site, 12);
  assert.doesNotMatch(post().embeds[0].description, /Badname/);
});

test("the test copy leaves the forums alone", async () => {
  const site = make({}, { env: { LOG_CHANNEL: "log", SUBMIT_LIMIT: null, NOTIFY_PLAYERS: "" } });
  site.channels = channels();
  await hide(site);
  assert.deepEqual(site.channels, channels());
});

// Its role and Onboarding answer beside another course's, and Ballkyrie's posts about both
const onDiscord = (site) => {
  site.roles = [{ id: ROLE_1, name: "1 🇯🇵 Badname" }, { id: "78", name: "100 🇯🇵 Hundred" }, { id: "79", name: "Mod" }];
  const emoji = { id: null, name: "🇯🇵", animated: false };
  site.onboarding = { enabled: true, mode: 1, default_channel_ids: ["5"], prompts: [
    { id: "p1", title: "Which maps?", options: [{ id: "o1", title: "Badname (Course 1)", description: "By Someone", role_ids: [ROLE_1], channel_ids: [], emoji }, { id: "o2", title: "Hundred (Course 100)", description: "By Someone", role_ids: ["78"], channel_ids: [], emoji }] },
    { id: "p2", title: "Other", options: [{ id: "o3", title: "Badname fans", description: "", role_ids: ["79"], channel_ids: ["5"], emoji: { id: "9", name: "ball", animated: true } }] },
  ] };
};
const RUN = { name: "Player", mistakes: 0, video: "https://youtu.be/bbbbbbbbbbb" };

test("its name comes off its role, Onboarding answer, and posts while it's hidden, and goes back after", async () => {
  const site = make();
  onDiscord(site);
  await site.post("/api/submit", PLAYER, { ...RUN, course: 1, time: "2:50.00" });
  await site.post("/api/submit", OTHER, { ...RUN, name: "Other", course: 100, time: "2:50.00" });
  await send(site, PLAYER, { id: "1", name: "Badname", author: "Rudemaker", map: "hanamura", difficulty: "hard", description: "Rude words" }, "edit");
  const shown = () => structuredClone({ roles: site.roles, onboarding: site.onboarding, posts: site.posts.filter((p) => p.channel !== "log").map(({ content = "", embeds, components }) => (embeds ? { content, embeds } : { components })) });
  const was = shown(), logs = site.posts.filter((p) => p.channel === "log").length;
  assert.ok(was.posts.length >= 3);
  assert.deepEqual(await hide(site), OK);
  assert.deepEqual(site.roles.map((r) => r.name), ["1 🇯🇵 Invalid Name", "100 🇯🇵 Hundred", "Mod"]);
  const [a, b] = site.onboarding.prompts[0].options;
  assert.deepEqual([a.title, a.description, a.emoji.name, a.role_ids], ["Invalid Name (Course 1)", "By Invalid", "🇯🇵", [ROLE_1]]);
  assert.deepEqual([b, site.onboarding.prompts[1]], [was.onboarding.prompts[0].options[1], was.onboarding.prompts[1]]);
  const now = shown();
  assert.doesNotMatch(JSON.stringify(now.posts), /Badname|Rudemaker|Rude words/);
  const about = now.posts.filter((p) => /Invalid Name/.test(JSON.stringify(p)));
  assert.ok(about.some((p) => p.components && cardOf(p).makers === "Course Maker: Invalid" && cardOf(p).title === "Course 1 changed: Invalid Name" && cardOf(p).role === ROLE_1));
  assert.ok(about.some((p) => p.embeds && /\*\*Course 1 🇯🇵 Invalid Name\*\*/.test(p.embeds[0].description)));
  assert.ok(now.posts.some((p) => /Hundred/.test(JSON.stringify(p))));
  assert.match(logged(site), /“Invalid Name” now: its role, its Onboarding answer, and 2 posts/);
  assert.match(JSON.stringify(site.posts.filter((p) => p.channel === "log").slice(0, logs)), /Badname/); // the log keeps it
  await send(site, ADMIN, { id: "1", show: true });
  assert.deepEqual(shown(), was);
  assert.deepEqual([...site.kept.keys()].filter((k) => k.startsWith("hidden-")), []);
  assert.match(logged(site), /Back as they were on Discord: its role, its Onboarding answer, and 2 posts/);
});

test("a course's own posts keep only its numbers and picks while it's hidden, the ones from before they were cards too", async () => {
  const site = make(), url = "https://ballkour.com/courses/1", row = { type: 1, id: 9, components: [{ type: 2, id: 10, style: 5, label: "Open course", url }] };
  // As Discord gives them back: a new one, and one with an embed, from before 2026-12-30
  site.posts.push({ channel: "courses", id: "801", flags: 1 << 15, components: [{ type: 17, id: 1, accent_color: 5, spoiler: false, components: [`### [New course 1: Badname](${url})`, "Rude words",
    "**Course name:** Badname\n**Map:** 🇯🇵 Hanamura\n**Hints:** 3\n**Sent by:** Rudemaker"].map((content, i) => ({ type: 10, id: i + 2, content })) }, { type: 10, id: 8, content: "Course Maker: Rudemaker" }, row] });
  site.posts.push({ channel: "courses", id: "802", content: "Course Maker: Rudemaker", components: [row], embeds: [{ title: "New course 1: Badname", url, description: "Rude words",
    fields: [{ name: "Course name", value: "Badname", inline: true }, { name: "Map", value: "🇯🇵 Hanamura", inline: true }] }] });
  const post = (id) => site.posts.find((p) => p.id === id), was = [cardOf(post("801")), structuredClone(post("802").embeds)];
  await hide(site);
  const { size, ...card } = cardOf(post("801"));
  assert.deepEqual(card, { title: "New course 1: Invalid Name", url, color: 5, description: undefined, fields: [{ name: "Map", value: "🇯🇵 Hanamura" }, { name: "Hints", value: "3" }], makers: "Course Maker: Invalid", under: [10, 1] });
  assert.equal(post("802").content, "Course Maker: Invalid");
  assert.doesNotMatch(JSON.stringify(site.posts.filter((p) => p.channel !== "log")), /Badname|Rudemaker|Rude words/);
  await send(site, ADMIN, { id: "1", show: true });
  assert.deepEqual(cardOf(post("801")), was[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(post("802").embeds)), was[1]);
  assert.equal(post("802").content, "Course Maker: Rudemaker");
});

test("a course deleted while it's hidden stays without its name on Discord", async () => {
  const site = make();
  onDiscord(site);
  const open = [{ id: GUILD, type: 0, allow: "0", deny: "2048" }];
  site.channels = [{ id: "9001", type: 4, name: "🏁 Courses" }, { id: "9002", type: 15, name: "1│🇯🇵-badname", parent_id: "9001", permission_overwrites: open }];
  await site.post("/api/submit", PLAYER, { ...RUN, course: 1, time: "2:50.00" });
  await hide(site);
  assert.notDeepEqual(site.channels[1].permission_overwrites, open);
  await send(site, ADMIN, { id: "1", reason: "Rude", purge: true }, "delete");
  assert.doesNotMatch(JSON.stringify([site.roles, site.onboarding.prompts[0], site.posts.filter((p) => p.channel !== "log")]), /Badname/);
  // What its forums were and its posts said is kept while it can be restored, but not its role, which goes
  assert.deepEqual(Object.keys(kept(site).discord), ["forums"]);
  assert.ok([...site.kept.keys()].some((k) => k.startsWith("hidden-posts:1:")));
  // Restored, it's still hidden there, until an admin puts it back
  site.write(`exports/${"a".repeat(32)}.txt`, "a layout");
  assert.deepEqual(await send(site, ADMIN, { id: "1" }, "restore"), OK);
  assert.notDeepEqual(site.channels[1].permission_overwrites, open);
  await send(site, ADMIN, { id: "1", show: true });
  assert.deepEqual(site.channels[1].permission_overwrites, open);
  assert.match(JSON.stringify(site.posts.filter((p) => p.channel === "runs")), /Badname/);
  assert.equal(kept(site).discord, undefined);
});

test("the picture in a run's post comes off with the name, and goes back with it", async () => {
  const site = make(), bytes = "a picture with Badname in it";
  await site.post("/api/submit", PLAYER, { ...RUN, course: 1, time: "2:50.00" });
  const post = () => site.posts.find((p) => p.channel === "runs");
  post().attachments = [{ id: "1", filename: "run.png", content_type: "image/png", description: "A run", url: "https://cdn.discordapp.com/run.png" }];
  post().embeds[0].image = { url: "https://cdn.discordapp.com/run.png" };
  site.intercept = (url) => (url.hostname === "cdn.discordapp.com" ? new Response(bytes) : null);
  await hide(site);
  assert.deepEqual([post().attachments, post().embeds[0].image], [[], undefined]);
  await send(site, ADMIN, { id: "1", show: true });
  const [picture] = post().attachments;
  assert.deepEqual([picture.filename, picture.description, await picture.file.text()], ["run.png", "A run", bytes]);
  assert.equal(post().embeds[0].image.url, "attachment://run.png");
  assert.match(post().embeds[0].description, /Badname/);
  assert.deepEqual([...site.kept.keys()].filter((k) => k.startsWith("hidden-")), []);
  // Deleted instead, it's kept until it can't be restored. This time the picture's only in the embed, with the rest of Discord's address.
  post().attachments = [];
  post().embeds[0].image = { url: "https://cdn.discordapp.com/attachments/1/2/run.png?ex=1&hm=2" };
  await hide(site, ADMIN);
  assert.ok(site.kept.has(`hidden-picture:${post().id}`));
  assert.equal(JSON.parse(site.kept.get(`hidden-posts:1:${post().id}`))[0].picture.filename, "run.png");
  await send(site, ADMIN, { id: "1", reason: "Rude", purge: true }, "delete");
  assert.ok(site.kept.has(`hidden-picture:${post().id}`));
  const list = site.read(COURSES);
  list.courses[0].downAt = "2026-01-01T00:00:00Z";
  site.write(COURSES, list);
  await quietly(() => site.cron("0 0 * * *"));
  assert.deepEqual([...site.kept.keys()].filter((k) => k.startsWith("hidden-")), []);
  assert.deepEqual([kept(site).hidden, kept(site).discord, line(site).back], [undefined, undefined, undefined]);
});

test("one archived before it was hidden is taken off Discord once it's deleted, as it still has its role", async () => {
  const site = make();
  await send(site, ADMIN, { id: "1", reason: "Old" }, "delete");
  assert.deepEqual(await hide(site), OK);
  site.workflows.length = 0;
  assert.deepEqual(await send(site, ADMIN, { id: "1", reason: "Rude", purge: true }, "delete"), OK);
  assert.deepEqual(site.workflows.map((w) => w.inputs), [{ id: "1", delete: "true" }]);
});
