#!/usr/bin/env node
/* Checks that the three copies of the boards and ratings agree, on the real boards:
     - the page (index.html, under "Every run, and the ratings"),
     - the Worker (cloudflare/ratings.js, for the stats on Discord profiles and Ballkyrie's posts),
     - and Ballkyrie's leaderboard code (tools/ballkyrie/ratings.mjs and boards.mjs in the game repo, for the Top % roles).
   Each works out every course's board and the player ratings from the same files (the course list, courses.json, the
   in-game top 10s, runs.json, history.json, and the courses marked broken, all on live-data), and
   every board, place, rating, and
   Top % has to come out the same. .github/workflows/check.yml runs it on every pull request and once a day, since the
   bot's copy can change in the other repo.

       node tools/check-ratings.mjs

   Needs Node 20 or newer, and no packages. The page's own script runs as it is, in a stand-in for the browser with
   nothing on screen, so what's checked is the page's code, not a copy of it. */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RAW = "https://raw.githubusercontent.com/ballhallaa/ballkour";
const CODE = "main", DATA = "live-data";
// How long to wait before each new try, when GitHub has a server error (a 503, say) or the connection drops
const WAITS = [2000, 5000, 10000];
// A file, or null if the branch doesn't have it
const tryGet = async (branch, file) => {
  for (let tries = 0; ; tries++) {
    let problem;
    try {
      const r = await fetch(`${RAW}/${branch}/${encodeURI(file)}`);
      if (r.status === 404) return null;
      if (r.ok) return await r.text();
      problem = new Error(`${file} (${branch}): GitHub said ${r.status}`);
      if (r.status < 500) tries = WAITS.length; // trying again wouldn't help
    } catch (e) {
      problem = new Error(`${file} (${branch}): couldn't reach GitHub (${e.cause?.code || e.message})`, { cause: e });
    }
    if (tries >= WAITS.length) throw problem;
    console.warn(`${problem.message}, trying again in ${WAITS[tries] / 1000} seconds`);
    await new Promise((done) => setTimeout(done, WAITS[tries]));
  }
};
const get = async (branch, file) => {
  const text = await tryGet(branch, file);
  if (text === null) throw new Error(`${file} (${branch}): GitHub said 404`);
  return text;
};
// A live file (an in-game top 10, as the Worker's isLive): live-data's, or else main's
const live = async (file) => (await tryGet(DATA, file)) ?? (await get(CODE, file));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ballkour-ratings-"));

// ---------- The files, as GitHub has them now ----------
// The bot's own settings (its Discord roles), and the course list on live-data ("Courses" in cloudflare/worker.js)
// Ballkyrie's folder there, or its old name, for as long as main still has that (renamed in January 2027)
const BOT = (await tryGet(CODE, "tools/ballkyrie/courses.json")) !== null ? "tools/ballkyrie" : "tools/leaderboard-bot";
const coursesJson = await get(CODE, `${BOT}/courses.json`);
const listJson = await get(DATA, "courses.json");
const files = {
  "courses.json": listJson,
  "leaderboards/runs.json": await get(DATA, "leaderboards/runs.json"),
  "leaderboards/history.json": await get(DATA, "leaderboards/history.json"),
};
// Every published course, as the Worker's withList() has them (a deleted one is out of the game, and of this check)
const boardOf = (c) => (typeof c.file === "string" && /^leaderboards\/[^/]+\.(opy|json)$/u.test(c.file) ? c.file : `leaderboards/${c.slug}.opy`);
const list = JSON.parse(listJson).courses
  .filter((c) => c && c.status === "approved" && Number.isInteger(c.n) && c.slug)
  .sort((a, b) => a.n - b.n);
// Their top 10s (an empty one before their files are added, the Worker's boardStub)
const stub = (slug) => `#!mainFile "../src/courses/${slug}/${slug}.opy"\n\nrule "Leaderboard":\n    @Condition isEditorOn == false\n    lb = []\n    assistedLb = []\n`;
const added = new Set();
for (const c of list) {
  const file = boardOf(c);
  const text = (await tryGet(DATA, file)) ?? (await tryGet(CODE, file));
  if (text !== null) added.add(file);
  files[file] = text ?? stub(c.slug);
}
// The courses marked broken on the site ("Marking a course broken" in cloudflare/worker.js), which none of the three rate
const brokenJson = await tryGet(DATA, "leaderboards/broken.json");
if (brokenJson !== null) files["leaderboards/broken.json"] = brokenJson;
const marks = brokenJson ? JSON.parse(brokenJson).courses || {} : {};
// The data keeps players as refs, not Discord IDs ("Discord IDs stay here" in cloudflare/worker.js), which only
// REF_SECRET reads back, and that isn't here. The Worker and the bot read them as IDs, so each ref is a stand-in ID
// here, the same one everywhere it's found: whose it is doesn't matter, only that it's the same player.
const standIns = new Map();
for (const f of Object.keys(files)) {
  if (typeof files[f] !== "string") continue;
  files[f] = files[f].replace(/#([A-Za-z0-9_-]{27})(?![A-Za-z0-9_-])/g, (all, token) => {
    if (!standIns.has(token)) standIns.set(token, String(900000000000000000n + BigInt("0x" + crypto.createHash("sha256").update(token).digest("hex").slice(0, 14))));
    return standIns.get(token);
  });
}
// The game data the way the Worker hands it to the page (buildGame() in cloudflare/worker.js)
const game = {
  files,
  names: Object.fromEntries(list.map((c) => [c.n, c.name])),
  flags: Object.fromEntries(list.filter((c) => c.flag).map((c) => [c.n, c.flag])),
  courses: list.map((c) => ({ n: c.n, file: boardOf(c), broken: !!c.broken, remake: !c.code }))
    // and withBroken()'s brokenMark on each course marked broken
    .map((c) => (marks[c.n] && typeof marks[c.n].reason === "string" ? { ...c, brokenMark: { reason: marks[c.n].reason, at: String(marks[c.n].at || "") } } : c)),
};

// Every board as [player, time, mistakes], and the ratings as [player, place, rating, Top %, courses run]
const boardRows = (b) => [...b.top, ...b.rest].map((r) => `${r.discord ? "d:" + r.discord : "n:" + r.name.toUpperCase()} ${r.time} ${r.mistakes ?? r.miss}`);
const ratingRows = (r) => r.players.map((p) => `${p.key} #${p.rank} ${p.rating.toFixed(2)} ${p.tier ?? "Rated"} ${p.courses}`);

// ---------- The Worker's ----------
async function worker() {
  const copy = path.join(tmp, "worker-ratings.mjs");
  fs.copyFileSync(path.join(ROOT, "cloudflare/ratings.js"), copy);
  const { loadCourses, standings, rate, combine } = await import(pathToFileURL(copy).href);
  const courses = loadCourses(files, game.courses);
  const global = combine([rate(courses), rate(loadCourses(files, game.courses, { assisted: true }))]);
  return { boards: Object.fromEntries(courses.map((c) => [c.n, boardRows(standings(c))])), ratings: ratingRows(rate(courses)), counted: rate(courses).counted, global: ratingRows(global) };
}

// ---------- The bot's: its own files, reading the same course files and data from folders, like its workflow ----------
async function bot() {
  const dir = path.join(tmp, "bot");
  const repo = path.join(tmp, "repo");
  const data = path.join(tmp, "data");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ["ratings.mjs", "boards.mjs"]) fs.writeFileSync(path.join(dir, f), await get(CODE, `${BOT}/${f}`));
  // What boards.mjs reads refs with (there's none to read here: see standIns)
  const refs = await tryGet(CODE, `${BOT}/refs.mjs`);
  if (refs !== null) fs.writeFileSync(path.join(dir, "refs.mjs"), refs);
  fs.writeFileSync(path.join(dir, "courses.json"), coursesJson);
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(path.join(data, "leaderboards"), { recursive: true });
  // The data branch's files, and the top 10s that are there (the bot makes its own empty ones)
  for (const f of ["courses.json", "leaderboards/runs.json", "leaderboards/history.json", "leaderboards/broken.json", ...added]) {
    if (files[f] !== undefined) fs.writeFileSync(path.join(data, f), files[f]);
  }
  process.env.REPO_ROOT = repo;
  process.env.DATA_ROOT = data;
  const { loadCourses } = await import(pathToFileURL(path.join(dir, "boards.mjs")).href);
  const { standings, rate, combine } = await import(pathToFileURL(path.join(dir, "ratings.mjs")).href);
  const courses = loadCourses();
  // The Global rating, once the bot has it (combine)
  const global = combine ? ratingRows(combine([rate(courses), rate(loadCourses({ assisted: true }))])) : null;
  return { boards: Object.fromEntries(courses.map((c) => [c.n, boardRows(standings(c))])), ratings: ratingRows(rate(courses)), counted: rate(courses).counted, global };
}

// ---------- The page's: its script, in a stand-in for the browser ----------
// Anything the script reaches for on the page is a stand-in that takes any call, and remembers what's set on it (so
// el.hidden = true reads back true), except the few things it reads: its English text, and the game data the
// Worker bakes in.
function standIn() {
  const fn = function () {};
  const props = {};
  return new Proxy(fn, {
    get(_, prop) {
      if (prop in props) return props[prop];
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === Symbol.iterator) return function* () {};
      if (prop === "then") return undefined;
      if (["textContent", "innerHTML", "outerHTML", "value", "id", "title", "href"].includes(prop)) return "";
      if (["open", "hidden", "isComposing"].includes(prop)) return false;
      if (prop === "dataset") return {};
      if (prop === "classList") return { add() {}, remove() {}, toggle() {}, contains: () => false };
      if (prop === "children" || prop === "length") return 0;
      return standIn();
    },
    set: (_, prop, value) => { props[prop] = value; return true; },
    apply: () => standIn(),
    construct: () => standIn(),
  });
}
async function page() {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const english = /<script type="application\/json" id="i18n-dynamic">([\s\S]*?)<\/script>/.exec(html)[1];
  const start = html.indexOf("<script>\n(() => {");
  const end = html.indexOf("</script>", start);
  let code = html.slice(start + "<script>".length, end);
  const last = code.lastIndexOf("})();");
  if (!code.trimStart().startsWith("(() => {") || last < 0) throw new Error("index.html's script isn't one (() => { … })(); any more: update tools/check-ratings.mjs");
  // What's checked, handed out at the end of the script
  code = "globalThis.__page = " + code.slice(0, last) + "  return { ratings, standingsOf, COURSES, LOADS };\n" + code.slice(last);
  // The Worker hands the page refs, not Discord IDs (refsOut() in cloudflare/worker.js): a stand-in ref for each ID
  // the Worker's boards found, swapped back below
  const refs = new Map();
  for (const rows of [...Object.values(theWorker.boards), theWorker.ratings, theWorker.global]) {
    for (const row of rows) {
      const id = /^d:(\d{17,20}) /.exec(row)?.[1];
      if (id && !refs.has(id)) refs.set(id, "#" + crypto.createHash("sha256").update(id).digest("base64url").slice(0, 27));
    }
  }
  const ids = new Map([...refs].map(([id, ref]) => [ref, id]));
  const backToIds = (rows) => rows.map((row) => row.replace(/^d:(#[A-Za-z0-9_-]{27}) /, (m, ref) => `d:${ids.get(ref) || ref} `));
  const sent = JSON.stringify(game).replace(/\d{17,20}/g, (n) => refs.get(n) || n);
  const blocks = { "#i18n-dynamic": english, "#game-data": sent };
  const element = (sel) => (sel in blocks ? { textContent: blocks[sel], dataset: {} } : standIn());
  const document = new Proxy({}, {
    get(_, prop) {
      if (prop === "querySelector") return (sel) => element(sel);
      if (prop === "querySelectorAll") return () => [];
      if (prop === "getElementById") return () => null; // nothing is drawn, so every redraw is skipped
      if (prop === "hidden") return false;
      if (prop === "cookie") return "";
      if (prop === "fonts") return undefined; // the page waits for fonts only when there's a way to
      return standIn();
    },
    set: () => true,
  });
  const context = {
    document,
    location: { pathname: "/", search: "", hash: "", href: "https://ballkour.com/", hostname: "ballkour.com", origin: "https://ballkour.com" },
    history: { state: null, replaceState() {}, pushState() {} },
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: () => Promise.reject(new Error("no network here")),
    requestAnimationFrame() {}, setInterval() {}, setTimeout: () => 0, clearTimeout() {}, getSelection: () => standIn(),
    addEventListener() {}, innerWidth: 1200, innerHeight: 900, devicePixelRatio: 1, scrollY: 0,
    CSS: { escape: (s) => s },
    HTMLTextAreaElement: class { get value() { return ""; } set value(text) {} }, ResizeObserver: class { observe() {} },
    HTMLInputElement: class {}, HTMLDetailsElement: class {}, Element: class {}, Node: { TEXT_NODE: 3 },
    performance, queueMicrotask, structuredClone, TextEncoder, TextDecoder, atob, btoa, Intl, URL, URLSearchParams, console,
  };
  context.window = context;
  vm.createContext(context);
  try {
    vm.runInContext(code, context, { filename: "index.html" });
  } catch (e) {
    console.error(e);
    process.exit(2);
  }
  const { ratings, standingsOf, COURSES, LOADS } = context.__page;
  await Promise.allSettled(LOADS);
  await new Promise((r) => setImmediate(r)); // the redraws queued as the boards loaded
  const rated = ratings();
  return {
    boards: Object.fromEntries(COURSES.map((c) => [c.n, backToIds(boardRows(standingsOf(c)))])),
    ratings: backToIds(ratingRows(rated)),
    counted: rated.counted.map((c) => c.n),
    global: backToIds(ratingRows(ratings(null, "global"))),
  };
}

// ---------- Compare ----------
const theWorker = await worker();
const copies = { "the Worker": theWorker, "the bot": await bot(), "the page": await page() };
fs.rmSync(tmp, { recursive: true, force: true });
const [baseName, base] = Object.entries(copies)[0];
const problems = [];
for (const [name, c] of Object.entries(copies).slice(1)) {
  if (JSON.stringify(c.counted) !== JSON.stringify(base.counted)) problems.push(`${name} counts courses ${c.counted.join(", ")} in the ratings, ${baseName} counts ${base.counted.join(", ")}`);
  for (const n of Object.keys(base.boards)) {
    const a = base.boards[n], b = c.boards[n] || [];
    const at = a.findIndex((row, i) => row !== b[i]);
    if (at >= 0 || a.length !== b.length) {
      const i = at >= 0 ? at : Math.min(a.length, b.length);
      problems.push(`course ${n}'s board: at #${i + 1}, ${baseName} has ${a[i] || "nobody"} and ${name} has ${b[i] || "nobody"} (${a.length} and ${b.length} players)`);
    }
  }
  // The Player ratings, and the Global rating (the unassisted and assisted ratings added up, for the Global roles)
  for (const [what, rows] of [["the Player ratings", "ratings"], ["the Global rating", "global"]]) {
    const a = base[rows], b = c[rows];
    if (!b) continue; // the bot's copy has no Global rating yet
    const at = a.findIndex((row, i) => row !== b[i]);
    if (at >= 0 || a.length !== b.length) {
      const i = at >= 0 ? at : Math.min(a.length, b.length);
      problems.push(`${what}: at #${i + 1}, ${baseName} has ${a[i] || "nobody"} and ${name} has ${b[i] || "nobody"}`);
    }
  }
}
const players = base.ratings.length;
const runs = Object.values(base.boards).reduce((sum, b) => sum + b.length, 0);
if (problems.length) {
  console.log(`The boards or ratings don't agree (keep the page, the Worker, and the bot in step):`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(1);
}
console.log(`The page, the Worker, and the bot agree: ${list.length} courses' boards (${runs} players' best runs) and ${players} players' ratings, places, and Top %.`);
