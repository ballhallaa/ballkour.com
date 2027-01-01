#!/usr/bin/env node
/* Makes the courses' Workshop codes ahead of time, so Get code on ballkour.com doesn't have to (see "Codes made ahead"
   in cloudflare/worker.js). The game repo's course-codes.yml runs it.

       node tools/course-codes.mjs <folder>    (makes the codes in <folder>, from what ballkour.com has now)
       node tools/course-codes.mjs --stamp     (writes this copy's compiler into cloudflare/compiler.js, for a deploy)

   The first one's three steps on their own, so course-codes.yml can make each course on a machine of its own, all at
   the same time:

       node tools/course-codes.mjs --plan <folder> <plan>             (gets the files, and finds which aren't in <folder>)
       node tools/course-codes.mjs --make <plan> <n> <made>           (makes course n's, in <made>)
       node tools/course-codes.mjs --collect <plan> <made> <folder>   (puts them all in <folder>)

   Each code is compiled by the site's own compiler (course-maker/compile-worker.js), run here in Node, from the same engine
   and course files a visitor's browser would get (/data/engine.json and /data/course/<n>.json, with ?new for the newest). It's compiled a few
   times with different host settings, to find the lines each setting changes (learn), then a few more times to check
   that putting the settings in (fillCode in course-maker/premade.js) gives what compiling them does (check). One that doesn't
   match isn't kept, and Get code compiles that course in the browser. Each course has two: its code to play, and its code
   to edit it (To edit), which only takes the host's language.

   now.json in <folder> says which codes are the newest, for the site to find them (see codesNow in cloudflare/worker.js).
   A code's file is named after a fingerprint of all it was made from: the compiler, the engine, the course, and which of the two it is. So one
   already in <folder> for the same files isn't made again. The ones from before are kept for an hour (old.json has since
   when), as the site can go by the now.json from before for a few minutes, then deleted the next time this runs.

   Needs Node 20 or newer, and no packages. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(ROOT, "course-maker");
const SITE = "https://ballkour.com";

/* ---------- Fingerprints ---------- */
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
// The compiler's scripts, as they are in the repo (the deploy takes their comments out after --stamp)
export const compilerOf = (dir = SCRIPTS) => sha256(["overpy.js", "import.js", "premade.js", "compile-worker.js"].map((f) => sha256(fs.readFileSync(path.join(dir, f)))).join("\n")).slice(0, 32);
// course-maker/premade.js's alone (PREMADE in cloudflare/compiler.js)
export const premadeOf = (dir = SCRIPTS) => sha256(fs.readFileSync(path.join(dir, "premade.js"))).slice(0, 32);
// The same as sha32 in cloudflare/worker.js
export const courseOf = (course) => sha256(course).slice(0, 32);
export const codeName = (compiler, engine, course, build = "play") => sha256(`${compiler}\n${engine}\n${course}${build === "play" ? "" : `\n${build}`}`).slice(0, 32);

/* ---------- The site's compiler, in Node ----------
   compile-worker.js is a Web Worker, so it gets stand-ins for what those have: importScripts, postMessage, and a fetch
   that only knows the engine and the course. build is "play" or "editor". → compile(host): { text, elements } */
export function siteCompiler(n, engine, course, build = "play") {
  const files = { "/data/engine.json": engine, [`/data/course/${n}.json`]: course };
  let waiting = null;
  Object.assign(globalThis, {
    self: globalThis,
    importScripts: (f) => vm.runInThisContext(fs.readFileSync(path.join(SCRIPTS, f), "utf8"), { filename: f }),
    fetch: async (url) => (files[url] === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => JSON.parse(files[url]) }),
    postMessage: (m) => {
      if (!waiting || (m.type !== "done" && m.type !== "error")) return;
      const { ok, no } = waiting;
      waiting = null;
      if (m.type === "done") ok(m.builds[build]); else no(new Error(`${m.error} ${m.detail || ""}`.trim()));
    },
  });
  globalThis.importScripts("compile-worker.js");
  return (host) => new Promise((ok, no) => {
    waiting = { ok, no };
    globalThis.onmessage({ data: { type: "compile", kind: "course", course: n, host, build } });
  });
}

/* ---------- Finding what the settings change ---------- */
// The variables' and subroutines' names, in the order they're declared
const DECLARATION = /^\s*\d+: (\S+)\s*$/;
const STRING_OR_NAME = /"(?:[^"\\]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*/g;
function declarations(lines) {
  const start = lines.indexOf("variables {"), subs = lines.indexOf("subroutines {");
  const end = lines.indexOf("}", subs >= 0 ? subs : start);
  return { start, end, names: lines.slice(start, end).map((l) => (DECLARATION.exec(l) || [])[1]).filter(Boolean) };
}
/* src/minify.js gives the names used the most the shortest ones, so a code with other settings can have other names for
   the same variables. This writes it with the names of `like` instead, which declares the same ones in the same order.
   A short name can be a word of the Workshop's too (ID, in Last Text ID, or X, in X Component Of), but never beside
   another word when it's a variable's. */
export function renamed(text, like) {
  const lines = text.split("\n");
  const from = declarations(lines), to = declarations(like.split("\n"));
  if (from.names.length !== to.names.length) throw new Error("it has other variables");
  const names = new Map();
  from.names.forEach((name, i) => {
    if (names.has(name) && names.get(name) !== to.names[i]) throw new Error(`${name} is two variables`);
    names.set(name, to.names[i]);
  });
  if (new Set(names.values()).size !== names.size) throw new Error("two variables would get one name");
  return lines.map((l, i) => (i < from.start ? l : l.replace(STRING_OR_NAME, (token, at) => (!names.has(token) || /[A-Za-z] $/.test(l.slice(0, at)) || /^ [A-Za-z]/.test(l.slice(at + token.length)) ? token : names.get(token))))).join("\n");
}
// The blocks of lines `text` has that `base` doesn't: [{ at, lines }]. It has to have all of base's, in order.
export function added(base, text) {
  const a = base.split("\n"), b = text.split("\n"), blocks = [];
  let i = 0, open = null;
  for (const line of b) {
    if (line === a[i]) { i++; open = null; continue; }
    if (!open) blocks.push((open = { at: i, lines: [] }));
    open.lines.push(line);
  }
  if (i !== a.length) throw new Error("a setting changes more than it adds");
  return blocks;
}
// The one line of `block` that's another in `other`, or -1 for none
function changedLine(block, other) {
  if (block.at !== other.at || block.lines.length !== other.lines.length) throw new Error("a setting changes how many lines there are");
  const at = block.lines.flatMap((l, i) => (l === other.lines[i] ? [] : [i]));
  if (at.length > 1) throw new Error("a setting changes more than one line");
  return at.length ? at[0] : -1;
}
// A line with <0>, <1>… where `values` are, each of which is in it once
function slots(line, values) {
  values.forEach((v, k) => {
    const parts = line.split(v);
    if (parts.length !== 2) throw new Error(`${v} isn't in "${line}" once`);
    line = parts.join(`<${k}>`);
  });
  return line;
}

// Every setting's lines, from compiling the course with them (what comes back is in course-maker/premade.js)
const REF = { colors: [11, 12, 13], hud: [21, 22], hints: true, assist: true, resetPress: [true, true] };
export async function learn(compile) {
  const base = await compile(null);
  // off: how many settings are off that REF has on, as each is one element less (see fillCode)
  const get = async (host, blocks, off = 0) => {
    const made = await compile(host);
    const found = added(base.text, renamed(made.text, base.text));
    if (found.length !== blocks) throw new Error(`${JSON.stringify(host)} adds ${found.length} blocks, not ${blocks}`);
    return { blocks: found, elements: made.elements - base.elements + off };
  };
  const ref = await get(REF, 1);
  const picks = ref.blocks[0];
  const lines = [...picks.lines];
  const taken = new Set();
  // Which line a setting changes, from the same settings with that one other
  const put = (other, make, needed = true) => {
    const i = changedLine(picks, other);
    if (i < 0) { if (needed) throw new Error("a setting changes nothing"); return; }
    if (taken.has(i)) throw new Error("two settings change the same line");
    taken.add(i);
    lines[i] = make(picks.lines[i], other.lines[i]);
  };
  const one = await get({ ...REF, hud: [21] }, 1), none = await get({ ...REF, hud: [] }, 1), three = await get({ ...REF, hud: [21, 22, 23] }, 1);
  put(three.blocks[0], (l) => {
    const i = changedLine(picks, one.blocks[0]);
    if (changedLine(picks, none.blocks[0]) !== i) throw new Error("the HUD's line moves");
    return { hud: [none.blocks[0].lines[i], slots(one.blocks[0].lines[i], ["21"]), slots(l, ["21, 22"])] };
  });
  const language = await get({ ...REF, hints: false, language: 31 }, 2, 1);
  put(language.blocks[0], (on, off) => ({ hints: [off, on] }));
  const starts = {};
  // One start each, with another setting changed in three of them
  starts[1] = await get({ ...REF, assist: false, start: 1 }, 2, 1);
  put(starts[1].blocks[0], (on, off) => ({ assist: [off, on] }));
  starts[2] = await get({ ...REF, resetPress: [false, true], start: 2 }, 2);
  // A course without a Settings page in its lobby has no line for these
  put(starts[2].blocks[0], (on) => { starts[2].elements++; return { reset: slots(on, ["Array(1, 1)"]).replace("<0>", "Array(<0>, <1>)") }; }, false);
  starts[3] = await get({ ...REF, colors: [14, 12, 13], start: 3 }, 2);
  put(starts[3].blocks[0], (l) => ({ colors: slots(l, ["11", "12", "13"]) }));
  starts[4] = await get({ ...REF, start: 4 }, 2);
  // The HUD's part of the elements is counted apart from the block's: none adds none
  const each = three.elements - ref.elements;
  const elements = none.elements;
  return {
    text: base.text, elements: base.elements,
    picks: { at: picks.at, elements, lines },
    hud: { one: one.elements - elements, more: ref.elements - elements - 2 * each, each },
    language: { at: language.blocks[1].at, elements: language.elements - ref.elements, lines: language.blocks[1].lines.map((l) => (l.includes("31") ? slots(l, ["31"]) : l)) },
    start: Object.fromEntries(Object.entries(starts).map(([k, s]) => [k, { at: s.blocks[1].at, elements: s.elements - ref.elements, lines: s.blocks[1].lines }])),
  };
}
// The same for a course's code to edit, which only takes the language
export async function learnEditor(compile) {
  const base = await compile(null), made = await compile({ language: 31 });
  const blocks = added(base.text, renamed(made.text, base.text));
  if (blocks.length !== 2) throw new Error(`the language adds ${blocks.length} blocks, not 2`);
  // The first is the host's other settings, none of them picked
  blocks[1].lines = blocks[1].lines.map((l) => (l.includes("31") ? slots(l, ["31"]) : l));
  return { text: base.text, elements: base.elements, language: { elements: made.elements - base.elements, blocks } };
}
// Settings unlike the ones it learned from: a 0 in each list, everything at once, and one thing alone
const CHECKS = [
  { colors: [0, 17, 5], hud: [0], language: 0, resetPress: [true, false], start: 3 },
  { colors: [16, 0, 1], hud: [0, 1, 4, 9, 12], language: 12, hints: true, resetPress: [false, false], start: 1 },
  { assist: true, language: 5, start: 4 },
  { hints: true },
];
export async function check(code, compile, fillCode) {
  for (const host of CHECKS) {
    const filled = fillCode(code, host), made = await compile(host);
    const what = JSON.stringify(host);
    if (renamed(made.text, code.text) !== filled.text) throw new Error(`${what} isn't what compiling it gives`);
    if (made.elements !== filled.elements) throw new Error(`${what} has ${made.elements} elements, not ${filled.elements}`);
  }
}

/* ---------- All of them ---------- */
async function get(where) {
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetch(SITE + where, { headers: { "User-Agent": "ballkour.com course codes" }, signal: AbortSignal.timeout(30000) });
      if (r.ok) return await r.text();
      if (r.status === 404 || r.status === 409) return null; // not a course that's compiled, or one still being added
      throw new Error(String(r.status));
    } catch (e) {
      if (tries === 3) throw new Error(`${where}: ${e.message}`);
      await new Promise((ok) => setTimeout(ok, 3000 * tries));
    }
  }
}
const read = (...at) => fs.readFileSync(path.join(...at), "utf8");
const planOf = (dir) => JSON.parse(read(dir, "plan.json"));
/* What there is to make: the engine and the courses' files as they are now, kept in `dir`, so every course is made from
   the same ones, with plan.json: { compiler, now: what now.json will be, make: { n: [{ build, file }] } }, make only
   having the courses with a code that isn't in `folder` yet. */
export async function plan(folder, dir, getFile = get) {
  fs.mkdirSync(dir, { recursive: true });
  // From before the files are read, so a change after that is newer than the codes
  const now = { at: Date.now(), premade: premadeOf(), courses: {} };
  const compiler = compilerOf(), engine = await getFile("/data/engine.json?new");
  if (!engine) throw new Error("the site has no engine");
  fs.writeFileSync(path.join(dir, "engine.json"), engine);
  const make = {};
  // The ones Get code compiles (compilable in index.html), Paraíso (8) too, whose runs are in a .json file but whose
  // in-game board is OverPy
  const courses = JSON.parse(await getFile("/data/game.json")).courses.filter((x) => /\.(?:opy|json)$/.test(x.file || ""));
  // Four at a time, as the site puts each one together when it's asked for
  const files = new Map(), left = [...courses];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let c; (c = left.shift());) files.set(c.n, await getFile(`/data/course/${c.n}.json?new`)); }));
  for (const c of courses) {
    const course = files.get(c.n);
    if (!course) { console.log(`course ${c.n}: not there yet`); continue; }
    const codes = ["play", "editor"].map((build) => ({ build, file: `${codeName(compiler, engine, course, build)}.json` }));
    now.courses[c.n] = { course: courseOf(course), ...Object.fromEntries(codes.map((x) => [x.build, x.file])) };
    const missing = codes.filter((x) => !fs.existsSync(path.join(folder, x.file)));
    console.log(`course ${c.n}: ${missing.length ? `${missing.map((x) => x.build).join(" and ")} to make` : "already made"}`);
    if (!missing.length) continue;
    make[c.n] = missing;
    fs.writeFileSync(path.join(dir, `course-${c.n}.json`), course);
  }
  const made = { compiler, now, make };
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(made));
  return made;
}
// Makes the codes of these courses that are in the plan, in `out`. → how many couldn't be
async function make(dir, courses, out) {
  const { compiler, make: missing } = planOf(dir);
  // Their names say which compiler they're from
  if (compiler !== compilerOf()) throw new Error("the plan is for another version of the compiler");
  fs.mkdirSync(out, { recursive: true });
  const engine = read(dir, "engine.json");
  const jobs = courses.flatMap((n) => (missing[n] || []).map(({ build, file }) => ({ n: Number(n), build, course: read(dir, `course-${n}.json`), file: path.join(out, file) })));
  let failed = 0;
  // Each in a thread of its own, as the compiler is all globals, a few at a time
  const run = (job) => new Promise((ok) => {
    const t = Date.now();
    const thread = new Worker(fileURLToPath(import.meta.url), { workerData: { ...job, engine } });
    let said = "it stopped";
    thread.on("message", (m) => { said = m; });
    thread.on("error", (e) => { said = e.message; });
    thread.on("exit", () => {
      if (said) failed++;
      console.log(said ? `::error::course ${job.n}, ${job.build}: no code, as ${said}` : `course ${job.n}, ${job.build}: made in ${((Date.now() - t) / 1000).toFixed(1)} s`);
      ok();
    });
  });
  await Promise.all(Array.from({ length: Math.min(4, os.availableParallelism(), jobs.length) }, async () => { while (jobs.length) await run(jobs.shift()); }));
  return failed;
}
// Puts the codes from `made` that the plan has in `folder`, and nothing else that's there, with now.json, which leaves
// out the ones that couldn't be made
export function collect(dir, made, folder, at = Date.now()) {
  const { now } = planOf(dir);
  const wanted = Object.values(now.courses).flatMap((c) => [c.play, c.editor]);
  fs.mkdirSync(folder, { recursive: true });
  for (const f of wanted) if (/^[0-9a-f]{32}\.json$/.test(f) && fs.existsSync(path.join(made, f))) fs.copyFileSync(path.join(made, f), path.join(folder, f));
  for (const c of Object.values(now.courses)) for (const build of ["play", "editor"]) if (!fs.existsSync(path.join(folder, c[build]))) delete c[build];
  fs.writeFileSync(path.join(folder, "now.json"), JSON.stringify(now));
  tidy(folder, new Set(wanted), at);
}
async function main(folder) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ballkour-codes-")), made = path.join(dir, "made");
  try {
    const { make: missing } = await plan(folder, dir);
    if (await make(dir, Object.keys(missing), made)) process.exitCode = 1;
    collect(dir, made, folder);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Deletes the codes that haven't been wanted for an hour, and notes since when the others haven't
export function tidy(folder, wanted, now = Date.now()) {
  const list = path.join(folder, "old.json");
  const before = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, "utf8")) : {}, old = {};
  for (const f of fs.readdirSync(folder).filter((x) => /^[0-9a-f]{32}\.json$/.test(x) && !wanted.has(x)).sort()) {
    const since = before[f] || now;
    if (now - since > 60 * 60 * 1000) fs.rmSync(path.join(folder, f)); else old[f] = since;
  }
  if (Object.keys(old).length) fs.writeFileSync(list, JSON.stringify(old)); else fs.rmSync(list, { force: true });
}
async function makeOne({ n, build, engine, course, file }) {
  const compile = siteCompiler(n, engine, course, build);
  const code = await (build === "editor" ? learnEditor : learn)(compile);
  await check(code, compile, globalThis.BallkourPremade.fillCode);
  fs.writeFileSync(file, JSON.stringify(code));
}

if (!isMainThread && workerData && workerData.file) {
  makeOne(workerData).then(() => parentPort.postMessage(""), (e) => parentPort.postMessage(e.message)).finally(() => process.exit());
} else if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2], rest = process.argv.slice(3);
  if (arg === "--stamp") {
    const file = path.join(ROOT, "cloudflare/compiler.js");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/COMPILER = "[^"]*"/, `COMPILER = "${compilerOf()}"`).replace(/PREMADE = "[^"]*"/, `PREMADE = "${premadeOf()}"`));
  } else if (arg === "--plan" && rest.length === 2) await plan(...rest);
  else if (arg === "--make" && rest.length === 3) { if (await make(rest[0], [rest[1]], rest[2])) process.exitCode = 1; }
  else if (arg === "--collect" && rest.length === 3) collect(...rest);
  else if (arg && !arg.startsWith("-")) await main(path.resolve(arg));
  else { console.error("node tools/course-codes.mjs <folder>, or --stamp, --plan <folder> <plan>, --make <plan> <n> <made>, --collect <plan> <made> <folder>"); process.exitCode = 1; }
}
