// Get code's codes made ahead: found by a fingerprint of what the site has now, made when they aren't there, and filled
// in with the host's settings (see "Codes made ahead" in cloudflare/worker.js, and course-maker/premade.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SITE, makeSite, quietly } from "./harness.mjs";
import { added, check, codeName, collect, compilerOf, courseOf, learn, learnEditor, plan, premadeOf, renamed, tidy } from "../course-codes.mjs";
await import("../../course-maker/premade.js");
const { fillCode, hostPicks } = globalThis.BallkourPremade;

const ENGINE = JSON.stringify({ files: { "src/ballkour.opy": "the engine" } });
const COURSE = JSON.stringify({ main: "src/courses/1.opy", files: { "src/courses/1.opy": "a course" } });
const cacheOf = (name) => `${SITE}/__cache/v6/${name}`;
const MINUTE = 60000;
const fileOf = (letter) => `${letter.repeat(32)}.json`;
// made: the codes on the course-codes branch. now: its now.json, or null for none
const NOW = () => ({ at: Date.now(), premade: "test", courses: { 1: { course: courseOf(COURSE), play: fileOf("a"), editor: fileOf("b") } } });
const MADE = { [fileOf("a")]: '{"text":"to play"}', [fileOf("b")]: '{"text":"to edit"}' };
async function siteWith({ made = MADE, now = NOW(), env = {} } = {}) {
  const site = makeSite({ env });
  site.remember(cacheOf("course-1-main"), COURSE);
  site.remember(cacheOf("course-1-new-main"), COURSE);
  Object.assign(site, { made, now });
  site.intercept = (url, init) => {
    if (url.pathname === "/graphql" && init.body.includes("course-codes:now.json")) return Response.json({ data: { repository: { f0_0: site.now && { text: JSON.stringify(site.now), isTruncated: false } } } });
    const m = /^\/ballhallaa\/ballkour\/course-codes\/(.+)$/.exec(url.pathname);
    const text = m && (m[1] === "now.json" ? site.now && JSON.stringify(site.now) : site.made[m[1]]);
    return m ? new Response(text || "404", { status: text ? 200 : 404 }) : null;
  };
  // A minute later, when the copy of now.json runs out
  site.forget = () => site.remember(cacheOf("codes-now"), JSON.stringify({ ...site.now, changed: (JSON.parse(site.kept.get("course-codes-asked") || "{}")).changed || 0 }));
  return site;
}

test("the newest code is served, to play and to edit", async () => {
  // Its map's long number isn't a Discord ID, so it stays as it is
  const long = '{"text":"Neon Junction 972777519512068154"}';
  const site = await siteWith({ made: { ...MADE, [fileOf("a")]: long }, env: { REF_SECRET: "a secret for the refs", DATA_REFS: "on" } });
  const got = await site.ask("GET", "/data/code/1.json");
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, JSON.parse(long));
  assert.deepEqual((await site.ask("GET", "/data/code/1.json")).body, got.body, "from the cache");
  // And its older address
  for (const name of ["1-course-maker", "1-editor"]) assert.deepEqual((await site.ask("GET", `/data/code/${name}.json`)).body, { text: "to edit" });
  assert.deepEqual(site.workflows, []);
});

test("after a release, the code from before is served until the new one is made, then the new one straight away", async () => {
  const site = await siteWith();
  const text = async () => { const r = await site.ask("GET", "/data/code/1.json"); return r.status === 200 ? r.body.text : r.status; };
  // The release: this location's copy of the engine doesn't matter, whichever it is
  for (const engine of [ENGINE, ENGINE.replace("the engine", "the new engine")]) {
    site.remember(cacheOf("engine-main"), engine);
    assert.equal(await text(), "to play");
  }
  // The cron finds it, and the codes aren't there yet
  const asked = (minutes) => site.kept.set("course-codes-asked", JSON.stringify({ changed: Date.now() - minutes * MINUTE }));
  site.now.at = Date.now() - 60 * MINUTE;
  asked(5); site.forget();
  assert.equal(await text(), "to play");
  asked(21); site.forget();
  assert.equal(await text(), 404, "they should've been made by now");
  // Made
  site.made[fileOf("c")] = '{"text":"the new one"}';
  site.now = { ...NOW(), courses: { 1: { ...NOW().courses[1], play: fileOf("c") } } };
  site.forget();
  assert.equal(await text(), "the new one");
});

test("a course that changed doesn't get its code from before", async () => {
  const site = await siteWith(), status = async () => (await site.ask("GET", "/data/code/1.json")).status;
  const changed = COURSE.replace("a course", "a course with a new run");
  site.remember(cacheOf("course-1-main"), changed);
  site.remember(cacheOf("course-1-new-main"), changed);
  assert.equal(await status(), 404);
  assert.equal(site.workflows.length, 1);
  // Its new code is made, and another location still has the course from before
  site.now.courses[1].course = courseOf(changed);
  site.forget();
  assert.equal(await status(), 200);
  site.remember(cacheOf("course-1-main"), COURSE);
  assert.equal(await status(), 200);
});

test("without a code for it, or with one for another version of the page, there's none", async () => {
  const cases = { "no list": { now: null }, "another premade.js": { now: { ...NOW(), premade: "other" } }, "not on the list": { now: { ...NOW(), courses: {} } },
    "couldn't be made": { now: { ...NOW(), courses: { 1: { course: courseOf(COURSE), editor: fileOf("b") } } } }, "an odd name": { now: { ...NOW(), courses: { 1: { ...NOW().courses[1], play: "../main/x.json" } } } } };
  for (const [what, given] of Object.entries(cases)) {
    const site = await siteWith(given);
    assert.equal((await quietly(() => site.ask("GET", "/data/code/1.json"))).out.status, 404, what);
    assert.deepEqual(site.workflows, [{ workflow: "course-codes.yml", ref: "main" }], what);
  }
});

test("a course with no files has no code, and asks for none", async () => {
  const site = await siteWith();
  site.remember(cacheOf("course-7-main"), "null");
  assert.equal((await site.ask("GET", "/data/code/7.json")).status, 404);
  assert.deepEqual(site.workflows, []);
});

test("one that's missing is asked for, but not over and over", async () => {
  const site = await siteWith({ now: { ...NOW(), courses: {} } });
  const asked = () => site.workflows.length;
  const ask = () => site.ask("GET", "/data/code/1.json");
  const later = (minutes) => { const x = JSON.parse(site.kept.get("course-codes-asked")); x.at -= minutes * 60000; site.kept.set("course-codes-asked", JSON.stringify(x)); };
  assert.equal((await ask()).status, 404);
  assert.deepEqual(site.workflows, [{ workflow: "course-codes.yml", ref: "main" }]);
  await ask();
  assert.equal(asked(), 1, "again straight away");
  for (const n of [2, 3, 3]) { later(11); await ask(); assert.equal(asked(), n); }
});

test("the test copy never starts the workflow", async () => {
  const site = await siteWith({ now: { ...NOW(), courses: {} }, env: { DATA_BRANCH: "test-data" } });
  assert.equal((await site.ask("GET", "/data/code/1.json")).status, 404);
  assert.deepEqual(site.workflows, []);
});

test("every 5 minutes, new codes are asked for when something they're made from changed", async () => {
  const site = await siteWith();
  const repo = { engine: { oid: "e1" }, courses: { oid: "c1" }, boards: { entries: [{ name: "1-remake.opy", oid: "b1" }, { name: "runs.json", oid: "r1" }] } };
  let fails = false;
  site.intercept = (url, init) => (fails && url.pathname.endsWith("/dispatches") ? new Response("no", { status: 500 })
    : url.pathname === "/graphql" && init.body.includes("boards:") ? Response.json({ data: { repository: repo } }) : null);
  const at = (minute) => quietly(() => site.cron("* * * * *", Date.UTC(2026, 0, 1, 12, minute)));
  const started = async (minute = 4) => { const n = site.workflows.length; await at(minute); return site.workflows.length - n; };
  assert.equal(await started(), 1, "the first time");
  assert.equal(await started(9), 0, "nothing changed");
  repo.boards.entries[1].oid = "r2";
  assert.equal(await started(), 0, "a run that isn't in an in-game top 10");
  repo.boards.entries[0].oid = "b2";
  assert.equal(await started(), 1, "an in-game top 10");
  repo.engine.oid = "e2";
  assert.equal(await started(), 1, "a release");
  repo.courses.oid = "c2";
  fails = true;
  assert.equal(await started(), 0);
  const kept = () => JSON.parse(site.kept.get("course-codes-asked"));
  const first = kept().changed;
  site.kept.set("course-codes-asked", JSON.stringify({ ...kept(), changed: first - 5 * MINUTE }));
  fails = false;
  assert.equal(await started(), 1, "tried again after it couldn't be started");
  assert.equal(kept().changed, first - 5 * MINUTE, "since it was first found");
  assert.equal(await started(), 0);
  repo.engine.oid = "e3";
  for (const minute of [0, 1, 2, 3, 5, 6, 7, 8]) assert.equal(await started(minute), 0, `minute ${minute} has another job`);
  const other = await siteWith({ env: { DATA_BRANCH: "test-data" } });
  await other.cron("* * * * *", Date.UTC(2026, 0, 1, 12, 4));
  assert.deepEqual(other.calls, [], "the test copy");
});
test("codes from before are kept for an hour", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ballkour-codes-"));
  try {
    const a = `${"a".repeat(32)}.json`, b = `${"b".repeat(32)}.json`, minutes = (n) => n * 60000 + 1;
    for (const f of [a, b]) fs.writeFileSync(path.join(folder, f), "{}");
    const there = () => fs.readdirSync(folder).sort();
    tidy(folder, new Set([a, b]), minutes(0));
    assert.deepEqual(there(), [a, b]);
    tidy(folder, new Set([b]), minutes(1));
    tidy(folder, new Set([b]), minutes(50));
    assert.deepEqual(there(), [a, b, "old.json"]);
    tidy(folder, new Set([b]), minutes(62));
    assert.deepEqual(there(), [b]);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test("only what's missing is planned, and only what's planned is kept", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ballkour-codes-")), at = (...p) => path.join(base, ...p);
  const site = {
    "/data/engine.json?new": ENGINE, "/data/course/1.json?new": COURSE, "/data/course/2.json?new": COURSE.replace("a course", "another"),
    "/data/game.json": JSON.stringify({ courses: [{ n: 1, file: "leaderboards/1.opy" }, { n: 2, file: "leaderboards/2.opy" }, { n: 3, file: "leaderboards/3.opy" }, { n: 8, file: "leaderboards/8.json" }] }),
  };
  const name = (n, build) => `${codeName(compilerOf(), ENGINE, site[`/data/course/${n}.json?new`], build)}.json`;
  const ask = async (where) => site[where] || null;
  const old = `${"c".repeat(32)}.json`, stray = `${"d".repeat(32)}.json`;
  try {
    for (const d of ["codes", "made"]) fs.mkdirSync(at(d));
    for (const f of [name(1, "play"), name(1, "editor"), name(2, "play"), old]) fs.writeFileSync(at("codes", f), "{}");
    await quietly(() => plan(at("codes"), at("plan"), ask));
    const made = (dir) => JSON.parse(fs.readFileSync(at(dir, "plan.json"), "utf8")).make;
    assert.deepEqual(made("plan"), { 2: [{ build: "editor", file: name(2, "editor") }] });
    assert.deepEqual(fs.readdirSync(at("plan")).sort(), ["course-2.json", "engine.json", "plan.json"]);
    const now = (dir) => JSON.parse(fs.readFileSync(at(dir, "now.json"), "utf8"));
    collect(at("plan"), at("made"), at("codes"));
    assert.deepEqual(now("codes").courses, {
      1: { course: courseOf(COURSE), play: name(1, "play"), editor: name(1, "editor") },
      2: { course: courseOf(site["/data/course/2.json?new"]), play: name(2, "play") },
    }, "without the one that couldn't be made");
    assert.equal(now("codes").premade, premadeOf());
    // One that isn't in the plan stays out, and one from before is kept for now
    for (const f of [name(2, "editor"), stray, "README.md"]) fs.writeFileSync(at("made", f), "{}");
    collect(at("plan"), at("made"), at("codes"));
    assert.deepEqual(fs.readdirSync(at("codes")).sort(), [name(1, "play"), name(1, "editor"), name(2, "play"), name(2, "editor"), old, "now.json", "old.json"].sort());
    assert.equal(now("codes").courses[2].editor, name(2, "editor"));
    await quietly(() => plan(at("codes"), at("plan2"), ask));
    assert.deepEqual(made("plan2"), {});
    // With none made, the ones there stay
    collect(at("plan2"), at("nothing"), at("codes"));
    assert.equal(fs.readdirSync(at("codes")).length, 7);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

/* A stand-in for the compiler: a code shaped like the game's, whose short names change with the settings, as
   src/minify.js's do. ID is a variable's name and one of the Workshop's own words. */
function standIn({ broken = false, resets = true } = {}) {
  return async (host) => {
    const p = hostPicks(host), n = (v) => (v ? String(v) : "Null");
    const [colors, hud, id] = p && p.start > 1 ? ["ID", "B", "A"] : ["A", "B", "ID"];
    const out = ["settings {", "}", "variables {", "player:", `0: ${colors}`, `1: ${hud}`, `2: ${id}`, "}", 'rule ("ID") {'];
    let elements = 100;
    if (p) {
      const list = p.hud.length > 1 ? `Array Contains(Array(${p.hud.map(n).join(", ")}))` : p.hud.length ? `Compare(${n(p.hud[0])})` : "False";
      out.push("If(Host);", `Set(${colors}, Array(${p.colors.map(n).join(", ")}));`, `Set(${hud}, ${list});`, `Hints(${n(p.hints)});`, `Assist(${n(p.assist)});`,
        ...(resets ? [`Set(Resets, Array(${p.resetPress.map(n).join(", ")}));`] : []), "End;");
      const values = [...p.colors, ...p.hud, p.hints, p.assist, ...(resets ? p.resetPress : [])];
      elements += 20 + 2 * values.length - values.filter((v) => !v).length + (p.hud.length > 1 ? 3 : p.hud.length);
    }
    out.push(`Set(${id}, Last Text ID);`);
    if (p && p.language >= 0) { out.push("If(Host);", `Language(${n(p.language)});`, "End;"); elements += p.language ? 7 : 6; }
    out.push(`Use(${hud});`);
    if (p && p.start) { out.push(`Start${broken && p.language >= 0 ? "Other" : ""}(${p.start});`, "Abort;"); elements += 3 + p.start; }
    out.push("}");
    return { text: out.join("\n"), elements };
  };
}
test("a code with the settings put in is what compiling them gives", async () => {
  for (const resets of [true, false]) {
    const compile = standIn({ resets }), code = await learn(compile);
    await check(code, compile, fillCode);
    assert.deepEqual(fillCode(code, null), await compile(null));
    for (const host of [{ start: 2 }, { hud: [3] }, { language: 0 }, { colors: [0, 0, 0], hud: [0, 28], resetPress: [true, false], hints: true, assist: true, language: 13, start: 4 }]) {
      const made = await compile(host), filled = fillCode(code, host);
      assert.equal(filled.text, renamed(made.text, code.text), JSON.stringify(host));
      assert.equal(filled.elements, made.elements, JSON.stringify(host));
    }
  }
});
test("a code to edit only takes the language", async () => {
  // As compile-worker.js does, which leaves the other settings out
  const compile = (host) => standIn()(host && { language: host.language }), code = await learnEditor(compile);
  await check(code, compile, fillCode);
  assert.deepEqual(fillCode(code, null), await compile(null));
  assert.deepEqual(fillCode(code, { colors: [1, 2, 3], hud: [3], hints: true, start: 2 }), await compile(null));
  for (const language of [0, 1, 13]) {
    const made = await compile({ language }), filled = fillCode(code, { language, assist: true });
    assert.deepEqual(filled, { text: renamed(made.text, code.text), elements: made.elements });
  }
  await assert.rejects(async () => learnEditor(async () => ({ text: "variables {\n}", elements: 1 })), /adds 0 blocks, not 2/);
});
test("a code that wouldn't match isn't kept", async () => {
  const compile = standIn({ broken: true });
  await assert.rejects(async () => check(await learn(compile), compile, fillCode), /isn't what compiling it gives/);
  assert.throws(() => added("a\nb", "a\nc"), /changes more than it adds/);
});
test("settings out of range never get into a code", () => {
  assert.equal(hostPicks({ colors: ["1); Abort(", 99, -1], hud: ["x", 64, 1.5], language: "2", start: 9, hints: "yes", resetPress: ["on"] }), null);
  assert.deepEqual(hostPicks({ hud: [5, 2, 5, "3"] }).hud, [2, 5]);
});
