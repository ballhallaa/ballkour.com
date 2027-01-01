/* The compiler for ballkour.com's Workshop codes, a Web Worker so the page stays responsive (compiling takes a few
   seconds) and OverPy's many globals stay out of the page. OverPy (overpy.js, its own build as it is, GPL-3.0: see
   OVERPY-LICENSE.txt) reads included files and translations with Node's fs, so it gets a small stand-in here: a disk in
   memory holding the game's engine, from /data/engine.json (the game repo's main branch, see cloudflare/worker.js),
   and the course's files: from import.js for the course maker's courses, or from /data/course/<n>.json for one of Ballkour's.

   Messages in: { type: "maps" }, answered with { type: "maps", maps: [{ key, names: { "en-US": …, … }, deathmatch, points }] },
   { type: "read", code, id }: a course's Workshop code, read (readCode), answered with { type: "read", id, course } (the
   course, as BallkourImport.parseCode gives it, with its map's and game mode's English names in map and mode) or { type: "read", id, error },
   and { type: "compile", kind, ... }:
     kind "import": { log or code, name? (else the course's own), author, makers? (who that is, a name each, or { id, name } for one tagged, for the course maker's log), lobby?, language?, only? }: an Export Course from a Workshop Inspector log (or
       course data, see "Course data" in import.js), or a course's Workshop code to compile again with the newest engine, to play, to keep editing,
       and to find where its lobby goes (the lobby finder, +lobby-finder), with the lobby the finder set (lobby, from
       BallkourImport.latestLobby) or else the export's, the finder in the host's language (language, see
       hostSettings), or just one of the three (only: "play", "editor", or "lobby")
     kind "new": { name? (else New Course), map, team, point, author, makers? }: a blank course on a map (a settings key from OverPy's mapKw), on a Control
       map's point (1 to 3), to edit
     kind "course": { course, host, build?, preview? }: one of Ballkour's courses (its number), to play with the host's settings
       (see hostSettings), or with build "editor" to edit it (the course maker's own build, as tools/course_import.py
       compile_builds makes it, with only their language, as the lobby and runs use the rest), or with build "lobby"
       to find where its lobby goes (the lobby finder, in the host's language), whose log moves it in its Edit form; with preview
       ({ log?, lobby?, name, author, map, hintTexts? }), to play it (or with build "editor", to edit it) as its Edit form would save it (see previewFiles)
   Messages out: { type: "step", step } as it goes ("engine", "overpy", "course", "play", "editor", "lobby"), then
   { type: "done", course, builds: { play?, editor?, lobby? }: { text, elements } } or { type: "error", error }, error being a
   key the page translates (ed.err.<error>) or a message from OverPy. */
"use strict";
// importScripts() runs overpy.js in this file's own global scope, so a name declared here can't also be one of its
// top-level names (it has a compile() and a scriptCache, for one): tools/check.py can't see that, but a browser stops.

const disk = new Map();
const norm = (p) => {
  const out = [];
  for (const part of String(p).replace(/\\/g, "/").split("/")) {
    if (part === "..") out.pop();
    else if (part !== "." && part !== "") out.push(part);
  }
  return "/" + out.join("/");
};
const missing = (p) => Object.assign(new Error(`ENOENT: no such file '${p}'`), { code: "ENOENT" });
const isDir = (p) => { const prefix = p === "/" ? "/" : p + "/"; for (const k of disk.keys()) if (k.startsWith(prefix)) return true; return false; };
const fs = {
  readFileSync(p) { p = norm(p); if (!disk.has(p)) throw missing(p); return disk.get(p); },
  existsSync: (p) => disk.has(norm(p)) || isDir(norm(p)),
  lstatSync(p) {
    p = norm(p);
    const file = disk.has(p), dir = !file && isDir(p);
    if (!file && !dir) throw missing(p);
    return { isFile: () => file, isDirectory: () => dir };
  },
  statSync: (p) => fs.lstatSync(p),
  readdirSync(p) {
    const prefix = norm(p) === "/" ? "/" : norm(p) + "/";
    return [...new Set([...disk.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length).split("/")[0]))];
  },
  writeFileSync(p, data) { disk.set(norm(p), String(data)); },
  writeFile(p, data, cb) { disk.set(norm(p), String(data)); if (cb) cb(null); },
  readFile(p, enc, cb) { if (typeof enc === "function") cb = enc; try { cb(null, fs.readFileSync(p)); } catch (e) { cb(e); } },
};
const path = {
  sep: "/",
  normalize: (p) => norm(p),
  isAbsolute: (p) => String(p).startsWith("/"),
  join: (...parts) => norm(parts.join("/")),
  resolve: (...parts) => norm(parts.reduce((all, p) => (String(p).startsWith("/") ? p : `${all}/${p}`), "/")),
  dirname: (p) => { const n = norm(p); return n.slice(0, n.lastIndexOf("/")) || "/"; },
  basename: (p, ext) => { const b = norm(p).split("/").pop(); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; },
  extname: (p) => { const b = norm(p).split("/").pop(); const i = b.lastIndexOf("."); return i > 0 ? b.slice(i) : ""; },
  parse(p) {
    const base = path.basename(p), ext = path.extname(p);
    return { root: "/", dir: path.dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base };
  },
  relative(from, to) {
    const a = norm(from).split("/").filter(Boolean), b = norm(to).split("/").filter(Boolean);
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
  },
};
path.posix = path;

// OverPy takes a window to mean a browser, and then skips QuickJS, which runs JavaScript macros but whose bundled
// loader only works in Node. The engine's one JavaScript macro (run-info.js) is for leaderboards' run info, which
// these courses don't have. The host is vscode.dev's, the one browser OverPy doesn't print its debugging in.
self.window = { location: { host: "vscode.dev" } };
// OverPy's bundle is CommonJS: module, exports, and require are its own stand-ins here
self.module = { exports: {} };
self.exports = self.module.exports;
self.require = (name) => {
  if (name === "fs" || name === "node:fs") return fs;
  if (name === "path" || name === "node:path") return path;
  throw new Error(`OverPy asked for '${name}', which the importer doesn't have`);
};
importScripts("overpy.js");
const overpy = self.module.exports;
importScripts("import.js");
importScripts("premade.js");

const post = (message) => self.postMessage(message);

// The engine's files, { "src/…": text }, from the Worker, which reads them from the game repo's main branch
async function engine() {
  const r = await fetch("/data/engine.json");
  if (!r.ok) throw new Error("engine");
  const data = await r.json();
  if (!data || !data.files || !data.files["src/ballkour.opy"]) throw new Error("engine");
  return data.files;
}
// One of Ballkour's courses: { main, files: { "src/courses/…" or "leaderboards/…": text } }, from the Worker too, live
// (its in-game top 10 and its files from the live-data branch, the engine from main)
async function officialCourse(n) {
  const r = await fetch(`/data/course/${encodeURIComponent(n)}.json`);
  // A course that was just sent, whose files aren't added yet (see "Courses" in cloudflare/worker.js)
  if (r.status === 409) throw new Error("adding");
  if (!r.ok) throw new Error("engine");
  const data = await r.json();
  if (!data || !data.main || !data.files || !data.files[data.main]) throw new Error("engine");
  return data;
}

/* ---------- JavaScript macros ----------
   OverPy runs a #!define's __script__ (hintPack, the leaderboards' lbRunInfo) with QuickJS, which it only has in Node,
   so in a browser it stops at the first one. Each call is worked out here instead, before OverPy reads the files, as
   OverPy does it (resolveMacro): the script, after "var <parameter> = <argument>;" for each, with the call's arguments
   as they're written, and OverPy's vect(), evaluated; what it ends on replaces the call, its new lines indented like
   the call's line. The scripts are the engine's own, from the game repo. */
const MACRO_HELPERS = 'function vect(x, y, z) { return { x: x, y: y, z: z, toString: function () { return "vect(" + this.x + "," + this.y + "," + this.z + ")"; } }; }\n';
const macroResults = new Map();
function runScript(source) {
  if (!macroResults.has(source)) macroResults.set(source, String(new Function("source", "return eval(source);")(source)));
  return macroResults.get(source);
}
// The arguments of the call whose "(" is at text[open]: [[argument text…], index just past its ")"]. Strings and
// /* */ comments are skipped over, and commas only split at the call's own level.
function callArgs(text, open) {
  const args = [];
  let depth = 0, start = open + 1, i = open;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
      if (i === 0) break;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) { args.push(text.slice(start, i)); return [args.filter((a, k) => a.trim() || k > 0 || args.length > 1), i + 1]; }
    } else if (c === "," && depth === 1) { args.push(text.slice(start, i)); start = i + 1; }
  }
  throw new Error("A JavaScript macro's call has no closing bracket");
}
function expandScriptMacros() {
  const macros = [];
  for (const [file, text] of disk) {
    if (!file.endsWith(".opy")) continue;
    for (const m of text.matchAll(/^#!define (\w+)\(([^)]*)\) __script__\("([^"]+)"\)\s*$/gm)) {
      const script = disk.get(path.join(path.dirname(file), m[3]));
      if (script === undefined) throw new Error(`${m[3]}, ${m[1]}'s script, isn't in the engine`);
      macros.push({ name: m[1], params: m[2].split(",").map((p) => p.trim()).filter(Boolean), script });
    }
  }
  if (!macros.length) return;
  const callRe = new RegExp(`\\b(${macros.map((m) => m.name).join("|")})\\(`, "g");
  for (const [file, text] of [...disk]) {
    if (!file.endsWith(".opy") || !callRe.test(text)) continue;
    let out = "", at = 0;
    callRe.lastIndex = 0;
    for (let m; (m = callRe.exec(text));) {
      const lineStart = text.lastIndexOf("\n", m.index) + 1;
      // Not in a comment or a #!define line
      if (text.slice(lineStart, m.index).includes("#")) continue;
      const macro = macros.find((x) => x.name === m[1]);
      const [args, end] = callArgs(text, m.index + m[1].length);
      if (args.length !== macro.params.length) throw new Error(`Wrong number of arguments for macro ${macro.name} in ${file}`);
      const vars = macro.params.map((p, k) => `var ${p}=${args[k]};`).join("");
      const indent = /^[ \t]*/.exec(text.slice(lineStart))[0];
      out += text.slice(at, m.index) + runScript(MACRO_HELPERS + vars + "\n" + macro.script).replace(/\n/g, "\n" + indent);
      at = end;
      callRe.lastIndex = end;
    }
    disk.set(file, out + text.slice(at));
  }
}

/* ---------- The host's settings ----------
   One of Ballkour's courses compiled with the host's picks from the page: the engine's src/host-settings.opy written
   again, which Player: Joins reads for hostPlayer. host: { colors: [CP ring, end ring, end ring's light shaft]
   (ringColors indexes, 17 the course's), resetPress: [Reset CP, Reset Run] (true for Press, false for Hold), hud: [the HUD_ numbers turned off], language (an index of ballkour.opy's
   #!translations, -1 their game's), hints, assist (true or false), start (0 the lobby, 1 a run, 2 Freemode, 3 Practice
   Mode, 4 spectating) }. Only whole numbers in range get in (hostPicks in premade.js), as they're written into the code. */
function hostSettings(host) {
  const h = BallkourPremade.hostPicks(host);
  if (!h) return null;
  return [
    "# Written by ballkour.com's course compiler, with the host's settings (see the game repo's src/host-settings.opy)",
    "#!define HOST_SETTINGS 1",
    `#!define HOST_RING_COLORS [${h.colors.join(", ")}]`,
    `#!define HOST_HUD_HIDDEN [${h.hud.join(", ")}]`,
    `#!define HOST_LANGUAGE ${h.language}`,
    `#!define HOST_HINTS ${h.hints}`,
    `#!define HOST_ASSIST ${h.assist}`,
    `#!define HOST_START ${h.start}`,
    `#!define HOST_RESET_PRESS [${h.resetPress.join(", ")}]`,
    "",
  ].join("\n");
}

// Compiles the course whose main file is at `main` on the disk, once per build kind ("play", "editor", "lobby"),
// each with its tag on the end of VERSION (BUILD_TAGS) and its own host's settings, if it has some (settings[kind],
// see hostSettings). OverPy only runs the course's #!postCompileHook (src/minify.js) in Node, so the line
// is blanked (kept, for OverPy's line numbers) and the hook run here instead, on each build.
// The course maker's tag was +editor until 2026-12-31: the game's engine says which one it knows.
const BUILD_TAGS = { play: "", editor: "+course-maker", lobby: "+lobby-finder" };
const OLD_EDITOR_TAG = "+editor";
async function compileBuilds(engineFiles, main, kinds, settings = {}, extraTag = "") {
  const folder = path.dirname(main) + "/", name = path.basename(main);
  // OverPy reads a course's translations beside it, as <course>.<language>.po
  for (const file of Object.keys(engineFiles)) {
    const m = /^src\/translations\/(\w+)\.po$/.exec(file);
    if (m) disk.set(`${folder}${name.replace(/\.opy$/, "")}.${m[1]}.po`, engineFiles[file]);
  }
  expandScriptMacros();
  const version = disk.get("/src/VERSION"), noSettings = disk.get("/src/host-settings.opy");
  const source = disk.get(main).replace(/^#!postCompileHook .*$/m, "");
  const isNewTag = disk.get("/src/declarations.opy").includes(`"${BUILD_TAGS.editor}"`);
  const builds = {};
  for (const kind of kinds) {
    post({ type: "step", step: kind });
    const tags = (kind === "editor" && !isNewTag ? OLD_EDITOR_TAG : BUILD_TAGS[kind]) + extraTag;
    disk.set("/src/VERSION", version.replace(/"([^"+]*)[^"]*"/, `"$1${tags}"`));
    if (settings[kind] || noSettings !== undefined) disk.set("/src/host-settings.opy", settings[kind] || noSettings);
    const result = await overpy.compile(source, "en-US", folder, name);
    builds[kind] = { text: postCompile(result.result, engineFiles["src/minify.js"]), elements: result.nbElements };
  }
  return builds;
}

async function compileRequest(msg) {
  post({ type: "step", step: "engine" });
  const [engineFiles, official] = await Promise.all([engine(), msg.kind === "course" ? officialCourse(msg.course) : null]);
  post({ type: "step", step: "overpy" });
  await overpy.readyPromise;
  post({ type: "step", step: "course" });
  disk.clear();
  for (const [file, text] of Object.entries(engineFiles)) disk.set(norm(file), text);
  if (official) {
    if (msg.preview) previewFiles(official, msg.preview);
    for (const [file, text] of Object.entries(official.files)) disk.set(norm(file), text);
    const kind = msg.build === "editor" || (msg.build === "lobby" && !msg.preview) ? msg.build : "play";
    const settings = { [kind]: hostSettings(kind === "play" ? msg.host : { language: (msg.host || {}).language }) };
    // A preview says so after the version in its description (v2026.12.12-beta.01+preview), as it's not saved yet
    const builds = await compileBuilds(engineFiles, norm(official.main), [kind], settings, msg.preview ? "+preview" : "");
    return { course: { n: msg.course }, builds };
  }
  const gamemodes = overpy.customGameSettingsSchema.gamemodes.values;
  // Text hints only show in the code to play, and their checkpoints' numbers change in the course maker's
  const hintTexts = msg.only === "play" && Array.isArray(msg.hintTexts) ? msg.hintTexts : [];
  const course = msg.kind === "new"
    ? BallkourImport.newCourseFiles({ name: msg.name, mapKey: overpy.mapKw[msg.map] ? msg.map : null, mapKw: overpy.mapKw, team: msg.team === 2 ? 2 : 1, point: hasPoints(msg.map) ? msg.point : 0, author: msg.author, makers: msg.makers })
    : msg.code ? BallkourImport.codeFiles(readCode(msg.code).opy, { name: msg.name, author: msg.author, makers: msg.makers, lobby: lobbyOf(msg.lobby), hintTexts, mapKw: overpy.mapKw, gamemodes })
    : BallkourImport.courseFiles(msg.log, { name: msg.name, author: msg.author, makers: msg.makers, lobby: lobbyOf(msg.lobby), hintTexts, mapKw: overpy.mapKw, gamemodes });
  const folder = `/my-courses/${course.slug}`;
  for (const [file, text] of Object.entries(course.files)) disk.set(`${folder}/${file}`, text);
  // A blank course has nothing to play
  const kinds = msg.kind === "new" ? ["editor"] : ["play", "editor", "lobby"].filter((kind) => !msg.only || kind === msg.only);
  const builds = await compileBuilds(engineFiles, `${folder}/${course.slug}.opy`, kinds, { lobby: hostSettings({ language: msg.language }) });
  return { course, builds };
}

/* ---------- A preview of a change ----------
   A course's files (officialCourse's) as its Edit form on the site would change them, the way the game repo's
   tools/course.py update writes a change: a new export's checkpoints and hints in
   checkpoints.opy and hints.opy, and the form's name, Made by, and
   map in the main file (COURSE_NAME, COURSE_AUTHOR, and courseSettings, on the map's own mode, only where the map is
   another one), the team players start on, with a new export, and its text hints in hint-texts.opy (see withHintTexts
   in import.js). Its control point stays as the file has it. preview: { log?, lobby? (one the lobby finder set, over log's own), name, author, map, hintTexts? ([{ cp, text }], the form's) }. */
const PREVIEW_SETTINGS = /^settings courseSettings\((.*)\)$/m;
function previewFiles(official, preview) {
  const files = official.files, main = official.main;
  const folder = main.slice(0, main.lastIndexOf("/") + 1);
  let text = files[main];
  if (preview.log) {
    const made = BallkourImport.courseFiles(String(preview.log), { lobby: lobbyOf(preview.lobby), mapKw: overpy.mapKw, gamemodes: overpy.customGameSettingsSchema.gamemodes.values });
    const own = (file) => made.files[file].replace(/^#!mainFile .*$/m, `#!mainFile "${main.slice(folder.length)}"`);
    files[`${folder}checkpoints.opy`] = own("checkpoints.opy");
    files[`${folder}hints.opy`] = own("hints.opy");
    text = BallkourImport.withTeam(text, made.team);
  }
  const define = (macro, value) => { text = text.replace(new RegExp(`^#!define ${macro} .*$`, "m"), () => `#!define ${macro} ${BallkourImport.opyString(value)}`); };
  if (preview.name) define("COURSE_NAME", preview.name);
  if (preview.author) define("COURSE_AUTHOR", preview.author);
  const settings = PREVIEW_SETTINGS.exec(text), map = String(preview.map || "");
  if (settings && overpy.mapKw[map]) {
    const named = /"enabledMaps": \[\{?"(\w+)"/.exec(settings[1]);
    if (!named || named[1] !== map) {
      const point = Number((/^#!define CONTROL_POINT (\d+)$/m.exec(text) || [])[1]) || 0;
      const mode = BallkourImport.gamemodeSetting(map, BallkourImport.defaultMode(overpy.mapKw, map), point);
      text = text.slice(0, settings.index) + `settings courseSettings(${mode})` + text.slice(settings.index + settings[0].length);
    }
  }
  if (Array.isArray(preview.hintTexts)) {
    const hinted = BallkourImport.withHintTexts(text, main.slice(folder.length), preview.hintTexts);
    text = hinted.main;
    if (hinted.file) files[`${folder}hint-texts.opy`] = hinted.file;
    else delete files[`${folder}hint-texts.opy`];
  }
  files[main] = text;
}

/* ---------- A course's Workshop code ----------
   Decompiled by OverPy, in the language it was copied in (from the game, each word is in the game's language), then read
   by BallkourImport.parseCode. The language is the one whose word for "settings" the code starts with, English first
   (Korean and Russian codes start with "settings" too). Only the rules the course is in are decompiled (courseRules):
   the whole code took 3.3 s for Eichenwalde, those 0.1 s; the whole code is the fallback. The last one read is kept, as
   Make reads it again. */
let lastRead = null;
function readCode(code) {
  if (lastRead && lastRead.code === code) return lastRead;
  const first = (/^\s*(\S+?)\s*\{/.exec(code) || [])[1];
  const words = overpy.ruleKw.__settings__;
  const langs = Object.keys(words).filter((l) => /^\w\w-\w\w$/.test(l) && words[l] === first)
    .sort((a, b) => (b === "en-US") - (a === "en-US"));
  // Without the maps' numbers ("Neon Junction 972777519512068154"), which the decompiler only knows for older maps,
  // and the course only needs the map
  const text = code.replace(/^(\s*\S.*?) \d{15,}\s*$/gm, "$1");
  for (const whole of [courseRules(text), text]) {
    for (const lang of langs) {
      try {
        const opy = overpy.decompileAllRules(whole, lang);
        const course = BallkourImport.parseCode(opy);
        lastRead = { code, opy, course };
        return lastRead;
      } catch (e) { /* another language, or not a course */ }
    }
  }
  throw new Error("code");
}
// The code with only the rules BallkourImport.parseCode reads (the course's own, "Course: …", and Checkpoint: Expand
// Data), and everything outside rules (the settings, variables, and subroutines). A rule starts with a line like
// rule ("Name") { or, as the game copies it, rule("Name") with its { on the next line, its keyword in the game's
// language, and ends where its brackets close (not counting those in strings, like "{0}").
const KEPT_RULE = /^(?:\w+: )?(?:Checkpoints|Hint (?:Routes|Texts)\b.*|Expand Data)$/;
function courseRules(text) {
  const out = [];
  let rule = null, depth = 0, opened = false;
  for (const line of text.split("\n")) {
    const head = !rule && /^\s*(?:\S+\s+)?\S+?\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*\{?\s*$/.exec(line);
    if (head) { rule = { keep: KEPT_RULE.test(head[1]) }; depth = 0; opened = false; }
    if (!rule) { out.push(line); continue; }
    if (rule.keep) out.push(line);
    const brackets = line.replace(/"(?:[^"\\]|\\.)*"/g, "");
    depth += (brackets.match(/\{/g) || []).length - (brackets.match(/\}/g) || []).length;
    if (depth > 0) opened = true;
    if (opened && depth <= 0) rule = null;
  }
  return out.join("\n");
}

// The page's lobby, { spot: [x, y, z] or null, angle, tilt }, as only numbers get into the code, or null for the
// export's
function lobbyOf(lobby) {
  if (!lobby || !Number.isFinite(lobby.angle)) return null;
  const spot = Array.isArray(lobby.spot) && lobby.spot.length === 3 && lobby.spot.every(Number.isFinite) ? lobby.spot : null;
  return { spot, angle: lobby.angle, tilt: Number.isFinite(lobby.tilt) ? lobby.tilt : 0 };
}

// Runs a #!postCompileHook script as OverPy does: the compiled script in `content`, and back what the script ends on.
// Evaluated in a function of its own, so the script's variables stay out of this worker's (and OverPy's) globals.
// An engine from before the hook (without src/minify.js) gives the script as compiled.
function postCompile(content, script) {
  return script ? String(new Function("content", "script", "return eval(script);")(content, script)) : content;
}

// The maps a course can be started on: every one Skirmish has, which the courses use, the deathmatch maps
// (Kanezaka, Petra, …), whose courses are made in Team Deathmatch (import.js defaultMode), and the Practice Range, each
// with its name in every language OverPy has (mapKw). deathmatch: its course is in Team Deathmatch, where players
// spawn all over the map, not in a team's spawn room. points: a Control map's, whose course is on one of them.
// Skirmish has Midtown too, but OverPy only lists it in Hybrid.
const modesOf = (key) => [...((overpy.mapKw[key] && overpy.mapKw[key].gamemodes) || []), ...(key === "midtown" ? ["skirmish"] : [])];
const isDeathmatch = (key) => !modesOf(key).includes("skirmish") && modesOf(key).includes("tdm");
const hasPoints = (key) => modesOf(key).includes("skirmish") && modesOf(key).includes("control");
async function mapList() {
  await overpy.readyPromise;
  return Object.entries(overpy.mapKw)
    .filter(([key]) => key === "practiceRange" || ["skirmish", "tdm"].some((mode) => modesOf(key).includes(mode)))
    .map(([key, m]) => ({
      key,
      names: Object.fromEntries(Object.entries(m).filter(([k]) => /^\w\w-\w\w$/.test(k))),
      deathmatch: isDeathmatch(key),
      points: hasPoints(key) ? 3 : 0,
    }));
}

// One message at a time, as a code read while a course compiles would use OverPy at the same time
let queue = Promise.resolve();
self.onmessage = (e) => { queue = queue.then(() => handle(e.data || {})).catch(() => {}); };
async function handle(msg) {
  if (msg.type === "maps") return post({ type: "maps", maps: await mapList() });
  if (msg.type === "read") {
    await overpy.readyPromise;
    try {
      const { course } = readCode(String(msg.code || ""));
      const map = overpy.mapKw[course.mapKey], mode = overpy.customGameSettingsSchema.gamemodes.values[course.modeKey];
      const english = (names) => (names && names["en-US"] ? String(names["en-US"]).replace(/<\/?en>/g, "") : "");
      return post({ type: "read", id: msg.id, course: { ...course, map: english(map), mode: english(mode) } });
    } catch (err) {
      return post({ type: "read", id: msg.id, error: "code" });
    }
  }
  if (msg.type !== "compile") return;
  try {
    const { course, builds } = await compileRequest(msg);
    post({ type: "done", course, builds });
  } catch (err) {
    const known = ["engine", "no-export", "export-incomplete", "export-blank", "adding", "code", "data"];
    const message = (err && err.message) || String(err);
    // Course data that's wrong says what (see "Course data" in import.js)
    post({ type: "error", error: known.includes(message) ? message : "overpy", detail: known.includes(message) ? (err && err.detail) || "" : message });
  }
}
