/* The course importer (ballkour.com/make-course): turns the course the game's course maker logs, read from a Workshop Inspector
   log, into a course's OverPy files, the same ones the game's tools/course_maker.py import writes into my-courses/<name>/
   (tools/course_import.py, the cps blocks from tools/course_maker.py's write_cps, and the hints from tools/hints.py's
   write_hints). It also writes a blank course for a map, like tools/course_maker.py new. compile-worker.js then compiles
   them with the game's engine. A port of that Python, kept in step with it: a change to the export or to a course's
   files goes in both.
   Loaded by the worker (importScripts) and by Node (require) for tests, so it only defines BallkourImport. */
(function (root) {
  "use strict";
  const EXPORT_RE = /\beditor export (\w+)\b ?(.*?)\s*$/;
  // The lobby finder's Set and Reset (the game's src/engine/lobby-finder.opy): the course's number, the lobby's spot (a
  // vector, or 0 for the usual one), its angle, its tilt, then the course's name
  const LOBBY_RE = /\beditor lobby (-?\d+) (\([^()]*\)|0) (-?[\d.]+) (-?[\d.]+) ?(.*?)\s*$/;
  // An Inspector line's time in the match, [h:mm:ss] or [mm:ss]
  const TIME_RE = /^\s*\[(\d+(?::\d+)*)\]/;
  const NUMBER_RE = /-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g;
  const HINT_RE = /\bhint (\d+) (start|points?|action|end)\b(.*)/;
  // Values within this are the same: the log prints 2 decimals
  const SAME = 0.006;
  // How often the game's Hint Recorder takes a point, in seconds (Hint Recorder: Record Route)
  const RECORD_STEP = 0.1;
  // How a hint is simplified (tools/course_maker.py import's --tolerance and --max-gap defaults)
  const TOLERANCE = 0.5;
  const MAX_GAP = 1;
  // A goal orb's kind in the export, which keeps them with the objects (OBJECT_ORB)
  const OBJECT_ORB = 12;
  // A bounce pad's kind, gone from the game (2026-12-20): an older log's or code's are left out
  const OBJECT_BOUNCE_PAD = 9;
  // Objects' codes in cpObjects: kind and size in one number, (kind + OBJECT_CODE_KINDS * size * OBJECT_SIZE_STEPS) /
  // 100 (src/declarations.opy), and a boop-practice bot spot's code, gone too, which an older code can still have
  const OBJECT_CODE_KINDS = 14;
  const OBJECT_SIZE_STEPS = 20;
  const OBJECT_BOT = -1;
  const NO_ORB = [0, 0, 0];
  // The last CP's abilities when its cps line has none (Checkpoint: Expand Data). New CPs get 1 grapple, 5 s apart
  const LAST_ABILITIES = [7, 0, 1];
  const CPS_PER_RULE = 10;
  // cpDefaults[3] to [5]: a white ring and a Color Cycle end ring with a gray light shaft, for an export made before
  // them
  const DEFAULT_COLORS = [0, 16, 13];

  const numbers = (text) => (String(text).match(NUMBER_RE) || []).map(Number);
  // Python's round(n): halves to the even neighbour
  const roundHalfEven = (n) => {
    const r = Math.round(n);
    return Math.abs(n % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
  };
  const round2 = (n) => Math.round(n * 100) / 100 + 0;
  const roundVect = (v) => v.map(round2);
  const close = (a, b) => (Array.isArray(a) ? a.every((x, i) => Math.abs(x - b[i]) <= SAME) : Math.abs(a - b) <= SAME);
  const sameVect = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  // A CP's [grapples, 0, piledriver] from its logged abilities. The 0 was its shield bounces, gone from the game
  // (2026-12-20), which an older log, code, or course data can still have.
  const abilitiesOf = ([grapples, , piledriver]) => [roundHalfEven(grapples), 0, roundHalfEven(piledriver)];

  /* ---------- Reading the log ---------- */

  /* The game's builds from 2026-12-31 on log a letter in place of each line's first words, numbers without what they can
     be read without (14,4.88,-107.30 for (14.00, 4.88, -107.30)), and a hint on fewer lines (user: a smaller log; the
     game's src/engine/course-maker/export.opy lists them). oldLines writes those as older builds logged them, to the letter,
     before anything else here reads them: older logs and the courses' saved exports have them that way, and the
     Worker tells whether a course has changed by its lines (cleanExport). The other lines are left as they are. The
     game's tools/course_import.py does the same (old_lines). */
  const SHORT_RE = /^(\s*(?:\[[^\]]*\]\s*)*)([a-z@+-])(?: (.*?))?\s*$/;
  const N = "-?\\d+(?:\\.\\d+)?", V = `${N},${N},${N}`;
  // An older line written shorter: its first words, and what's after them
  const SHORT_LINES = {
    s: ["export start", `\\d+ ${V} ${V} \\d+`],
    d: ["export defaults", `\\d+ ${V} ${V} \\d+`],
    c: ["export cp", `\\d+ ${V} ${V} ${N} ${N} ${V} ${V}`],
    f: ["export last", `${V} ${N} ${N} ${V}`],
    o: ["export object", `\\d+ \\d+ ${N} ${V}`],
    l: ["export lobby", `(?:0|${V}) ${N} ${N}`],
    t: ["export team", N],
    p: ["export point", N],
    e: ["export end", N],
  };
  for (const kind of Object.values(SHORT_LINES)) kind[1] = new RegExp(`^${kind[1]}$`);
  // The ones with a name, which are the same but for their first word. The lobby finder's l had the course's number and
  // name too until January 2027 (user: a lot for one line). Now it logs the same n as the course maker, once, then an l
  // like the course's own above for each lobby. Its n doesn't come after an s, which tells the two apart (finder in
  // oldLines), and its l is put back together with it.
  const NAMED_LINES = { n: "export course", b: "export author", "@": "export map", g: "export mode", m: "maker", l: "lobby" };
  // A log's first line (the game's src/engine/match.opy), which started with "Welcome to" until January 2027
  const FIRST_LINE_RE = /^\s*(?:\[[^\]]*\]\s*)*(?:Welcome to |ballkour\.com\/source-code\s*$)/;
  const VECTORS_RE = new RegExp(V, "g");
  // A hint's first line has its CP and how many points and actions it has. A point is its time and location, and an
  // action its start, end, and kind, then where a grapple landed, or 0.
  const HINT_START_RE = /^(\d+) (\d+) (\d+) /;
  const HINT_ITEM = `(?:${N} ${V}|${V} (?:${V}|0))`;
  const HINT_ITEMS_RE = new RegExp(`^${HINT_ITEM}(?: ${HINT_ITEM})*$`), HINT_ITEM_RE = new RegExp(`(${V}|${N}) (${V}|0)`, "g");
  // How many points a hint's line had
  const OLD_LINE_POINTS = 5;
  const widen = (text) => text.replace(VECTORS_RE, (v) => `(${v.split(",").map((n) => (n.includes(".") ? n : `${n}.00`)).join(", ")})`);
  // A line that's only part of one: cut in its time or right after it, or the rest of a cut one, all numbers
  const CUT_RE = /^\s*(?:\[\s*$|\[\d+(?::\d+)+\]\s*$|\[\d(?!\d*(?::\d+)+\])|-?[\d.]+(?:,-?[\d.]+){1,2}(?: [-\d., ]*)?$)/;
  // seen, when it's given: { broken: the lines that are cut off or changed, by their place in lines, as the game writes
  // each one whole; from: the place in lines each line that comes out is from; known: whether any is the game's }
  function oldLines(lines, seen = { broken: [], from: [], known: false }) {
    const out = { push: (text) => { all.push(text); seen.from.push(at); } }, all = [];
    let at = -1, hintAt = -1; // the line being read, and the last one of the hint being logged
    const bad = (i = at) => seen.broken.push(i);
    let hint = null; // the one being logged: its CP, how many points and actions it has, and those so far
    let last = "", finder = null; // the letter before, and the lobby finder's course, [its number, its name], in its log
    for (const line of lines) {
      at++;
      const m = SHORT_RE.exec(line);
      if (!m) {
        if (CUT_RE.test(line)) bad();
        // Another game's log starts
        if (FIRST_LINE_RE.test(line)) { last = ""; finder = null; }
        out.push(line);
        continue;
      }
      const [, time, kind, rest = ""] = m, add = (text) => out.push(`${time}editor ${text}`);
      const course = kind === "n" && last !== "s" && /^(-?\d+) (.+)$/.exec(rest);
      last = kind;
      if (course) { finder = [course[1], course[2]]; continue; }
      if (kind !== "l") finder = null;
      if (Object.hasOwn(SHORT_LINES, kind) && SHORT_LINES[kind][1].test(rest)) {
        seen.known = true;
        add(finder && kind === "l" ? `lobby ${finder[0]} ${widen(rest)} ${finder[1]}` : `${SHORT_LINES[kind][0]} ${widen(rest)}`);
      } else if (Object.hasOwn(NAMED_LINES, kind) && rest) {
        if (kind === "l" && !LOBBY_RE.test(`editor lobby ${rest}`)) bad();
        add(`${NAMED_LINES[kind]} ${rest}`);
      }
      else if (kind === "x" && /^\d+$/.test(rest)) add(`cleared ${rest} False`);
      else if (kind === "x" && !rest) add("cleared none");
      else if ((kind === "+" || kind === "-") && /^\d+$/.test(rest)) add(`export shift ${rest} ${kind === "-" ? "-1" : "1"}`);
      else if (kind === "h" && /^\d+ 0$/.test(rest)) {
        if (hint) bad(hintAt);
        hint = null;
        add(`export hint ${rest.slice(0, -2)} none`);
      } else if (kind === "h" && (hint || HINT_START_RE.test(rest))) {
        const start = HINT_START_RE.exec(rest), items = start ? rest.slice(start[0].length) : rest;
        if (start && hint) bad(hintAt); // the one before never ended
        hintAt = at;
        if (start) {
          hint = { cp: start[1], points: Number(start[2]), actions: Number(start[3]), h: [], a: [] };
          add(`export hint ${hint.cp} start ${hint.points}`);
        }
        if (!HINT_ITEMS_RE.test(items)) { bad(); hint = null; continue; }
        for (const [, first, second] of items.matchAll(HINT_ITEM_RE)) hint[first.includes(",") ? "a" : "h"].push(`${widen(first)} ${widen(second)}`);
        const { cp, h, a } = hint;
        if (h.length > hint.points || a.length > hint.actions) { bad(); hint = null; continue; }
        if (h.length !== hint.points || a.length !== hint.actions) continue;
        for (let i = 0; i < h.length; i += OLD_LINE_POINTS) add(`export hint ${cp} points ${h.slice(i, i + OLD_LINE_POINTS).join(" ")}`);
        for (const action of a) add(`export hint ${cp} action ${action}`);
        add(`export hint ${cp} end`);
        hint = null;
      } else {
        // A line of the game's, by its letter, that isn't as the game writes it. A letter that's new here isn't broken.
        if ("xh+-".includes(kind) || Object.hasOwn(SHORT_LINES, kind) || Object.hasOwn(NAMED_LINES, kind)) bad();
        out.push(line);
      }
    }
    if (hint) bad(hintAt);
    return all;
  }

  // The lobby finder's newest Set or Reset in the log's text (tools/course_import.py set_lobby): { courseId, spot
  // ([x, y, z], or null for the usual one), angle, tilt, name }, or null. The newest by its time in the match, as a log
  // copied from the Workshop Inspector may list its newest lines first, else the last. In one of those, the course's
  // line comes after its lobbies', so it's read backwards too.
  function latestLobby(text) {
    const lines = String(text).split(/\r?\n/);
    return newestLobby(oldLines(lines)) || newestLobby(oldLines(lines.reverse()));
  }
  function newestLobby(lines) {
    let found = null, foundTime = -1;
    for (const line of lines) {
      const m = LOBBY_RE.exec(line);
      if (!m) continue;
      const t = TIME_RE.exec(line);
      const time = t ? t[1].split(":").reduce((all, n) => all * 60 + Number(n), 0) : foundTime;
      if (time < foundTime) continue;
      foundTime = time;
      found = { courseId: Math.trunc(Number(m[1])), spot: m[2] === "0" ? null : roundVect(numbers(m[2])), angle: round2(Number(m[3])), tilt: round2(Number(m[4])), name: m[5].trim() };
    }
    return found;
  }

  /* Who made a course from Make a course, as the game logs it: the course maker's code has a line for each maker
     (makerLines), "m <who> <name>" ("editor maker" until 2026-12-31), in place of the game's own line, so the tags come
     back with the log, in another browser too. The game's own is one of these too, "m - " and the course's whole Made by
     (MAKER_LINE_RE), where it was a line of another kind, "b <names>", until January 2027 (user: why two?). Who is "-"
     for a name without a tag, or the site's own token for someone tagged (a ref, "#" and 27 characters), never their
     Discord ID, as anyone can read a Workshop code. It's logged as digits, two for each of the 27: Overwatch's word
     filter puts **** in the log for a swear word, and a ref can spell one (December 2026). Codes from before that log the ref itself, and only the tagged makers, ahead of the export.
     The tags aren't saved with a course: its export has the names, as its author line (withAuthorLine). */
  const MAKER_RE = /\beditor maker (#[A-Za-z0-9_-]{27}|\d{54}|-) ([\p{L}\p{M}\p{N} .'’&()+-]{1,32})/u;
  // One line of a log, where the name is the rest of it: a whole Made by has commas, and can be longer
  const MAKER_LINE_RE = /\beditor maker (?:#[A-Za-z0-9_-]{27}|\d{54}|-) (.+?)\s*$/u;
  // In a whole log, or a code, where the lines are strings: an m line's m is right after its time or its quote (oldLines)
  const MAKERS_RE = new RegExp(MAKER_RE.source.replace("\\beditor maker", () => '(?:\\beditor maker|(?:^\\s*(?:\\[[^\\]]*\\]\\s*)*|")m)'), "gmu");
  const REF_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const REF_RE = /^#[A-Za-z0-9_-]{27}$/;
  const refDigits = (ref) => ref.slice(1).replace(/./g, (c) => String(REF_CHARS.indexOf(c)).padStart(2, "0"));
  // The ref in a line, or "" for none, or digits that aren't one's
  function digitsRef(who) {
    const ref = who[0] === "#" ? who : `#${who.replace(/../g, (n) => REF_CHARS[Number(n)] || "?")}`;
    return REF_RE.test(ref) ? ref : "";
  }
  // The tagged ones in a log, or a course maker code, which has the lines itself: [{ id, name }], or [] for none
  function loggedMakers(text) {
    const found = new Map();
    for (const [, who, name] of String(text).matchAll(MAKERS_RE)) {
      const id = digitsRef(who);
      if (id) found.set(id, { id, name: name.trim() });
    }
    return [...found.values()];
  }
  // The course file's MAKER_LINES, in place of the game's (its src/game-settings.opy): a line for each of makers (a name,
  // or { id, name } for one tagged). A name with anything else in it goes in without its tag, which couldn't be read
  // back with it, and without its { and }, which OverPy and the game take for a place to put something.
  function makerLines(makers) {
    const all = (Array.isArray(makers) ? makers : []).filter((m) => makerName(m));
    const reads = (line) => { const m = MAKER_RE.exec(line); return !!m && m[0] === line; };
    const lines = all.map((m) => {
      const line = `${REF_RE.test(m.id) ? refDigits(m.id) : "-"} ${makerName(m)}`;
      const plain = makerName(m).replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
      return reads(`editor maker ${line}`) ? opyString(`m ${line}`) : plain && opyString(`m - ${plain}`);
    }).filter(Boolean);
    if (!lines.length) return "";
    return `# Who made it, for the course maker's log (ballkour.com)
#!allowMacroRedeclaration
#!define MAKER_LINES [${lines.join(", ")}]
`;
  }
  // An export's lines ([kind, rest]) with an author line in place of its makers' (kind "maker"), which come after its
  // course line. Those anywhere else are an older code's, which logs the author line too.
  function withAuthorLine(all) {
    const out = [];
    let names = [];
    for (const line of all) {
      if (line[0] === "maker") {
        if (out.length && out[out.length - 1][0] === "course") names.push(line[1]);
        continue;
      }
      if (names.length) out.push(["author", joinNames(names)]);
      names = [];
      out.push(line);
    }
    return out;
  }

  /* A log's line as its [kind, rest], the way builds from before 2026-12-29 logged it, or null when it isn't an export's.
     Three kinds of line had numbers nothing used any more, which the game doesn't log now: a 0 between the grapples and
     the piledriver (shield bounces), with the rules on their own, two zeroes after the last CP's ring color (light
     shafts), and an object's size again (a bounce pad's strength). They're put back here, as the Worker tells whether a
     course has changed by its lines (cleanExport), and the saved ones have them. The game's tools/course_import.py does
     the same (full_line). */
  const NEW_LINES = {
    // location, (grapples, piledriver, rules), ring, end ring, landing, colors
    cp: /^(\d+ \([^()]*\)) \(([^\s(),]+), ([^\s(),]+), ([^\s(),]+)\) ([^\s()]+ [^\s()]+ \([^()]*\)) (\([^()]*\))$/,
    // location, ring, its color, (grapples, piledriver, rules)
    last: /^(\([^()]*\) [^\s()]+) ([^\s()]+) \(([^\s(),]+), ([^\s(),]+), ([^\s(),]+)\)$/,
    // kind, size, location
    object: /^(\d+ \d+) ([^\s()]+) (\([^()]*\))$/,
  };
  const FULL_LINES = {
    cp: ([, start, grapples, piledriver, rules, rings, colors]) => `${start} (${grapples}, 0.00, ${piledriver}) ${rings} ${Number(rules)} ${colors}`,
    // A color reset to the course's is null, should the log ever have it as a word
    last: ([, start, color, grapples, piledriver, rules]) => `${start} (${(Number(color) || 0).toFixed(2)}, 0.00, 0.00) (${grapples}, 0.00, ${piledriver}) ${Number(rules)}`,
    object: ([, start, size, location]) => `${start} ${size} ${size} ${location}`,
  };
  function exportLine(line) {
    const m = EXPORT_RE.exec(line);
    if (!m) return null;
    const short = Object.hasOwn(NEW_LINES, m[1]) && NEW_LINES[m[1]].exec(m[2]);
    return [m[1], short ? FULL_LINES[m[1]](short) : m[2]];
  }

  // The course as the log's text leaves it, as one export's lines' [kind, rest] from start to end, or null (the game's
  // tools/course_import.py latest_export). The course maker logs the whole course as the match starts, then each edit (the
  // game's src/engine/course-maker/export.opy): each edit's defaults line, the CPs it changed, and a shift line for a CP that
  // came in or went out, which are played onto the newest complete export. Builds from before 2026-12-19 logged the
  // whole course at each Export Course. A log copied from the Workshop Inspector instead of read from its file may
  // list its newest lines first, so that's tried too. Throws "export-blank" for a course with no start or finish placed
  // yet, "export-incomplete" for edits that don't add up, and "export-broken" for a line that's cut off or changed (its line, from 1, and its text), which
  // was left out without a word until January 2027 (user): what it said was lost, or the CP's orbs with it.
  function latestExport(text) {
    // Course data (see "Course data"), written out as the export it is
    if (isCourseData(text) || isDetails(text)) return exportLines(readCourseData(text));
    const lines = String(text).split(/\r?\n/), { length } = lines;
    const found = replayExport(lines, (i) => i) || replayExport(lines.slice().reverse(), (i) => length - 1 - i);
    if (found) return found;
    // No whole course, maybe as the line it starts or ends with is broken, or a lobby finder's log
    const seen = { broken: [], from: [], known: false };
    oldLines(lines, seen);
    if (seen.known && seen.broken.length) throw brokenLine(lines, seen.broken[0], seen.broken[0], true);
    return null;
  }
  // lobby: whether there's no course in the log
  function brokenLine(lines, i, place, lobby = false) {
    const text = lines[i].trim();
    return Object.assign(new Error("export-broken"), { line: place + 1, text: text.length > 60 ? `${text.slice(0, 60)}…` : text, lobby });
  }
  // place: where a line is in the log as it came
  function replayExport(lines, place) {
    const logged = [], seen = { broken: [], from: [], known: false }, from = new Map();
    oldLines(lines, seen).forEach((line, i) => {
      const found = exportLine(line), maker = !found && MAKER_LINE_RE.exec(line);
      if (found) { logged.push(found); from.set(found, seen.from[i]); } else if (maker) logged.push(["maker", maker[1]]);
    });
    const all = withAuthorLine(logged);
    let found = null, current = -1;
    all.forEach(([kind], i) => {
      if (kind === "start") current = i;
      // An export's course line follows its start, which keeps a log read backwards from joining one export's start
      // to another's end
      else if (current >= 0 && i === current + 1 && kind !== "course") current = -1;
      else if (current >= 0 && kind === "end") { found = [current, i]; current = -1; }
    });
    if (!found) return null;
    // Ones before it were another course, or this one as it was
    const broken = seen.broken.find((i) => i > from.get(all[found[0]]));
    if (broken !== undefined) throw brokenLine(lines, broken, place(broken));
    const edits = [];
    for (const line of all.slice(found[1] + 1)) {
      // The start of an export that never ended: what came before it is the course
      if (line[0] === "start") break;
      edits.push(line);
    }
    const course = liveCourse();
    try {
      for (const [kind, rest] of all.slice(found[0], found[1] + 1)) course.apply(kind, rest, true);
      for (const [kind, rest] of edits) course.apply(kind, rest, false);
    } catch (e) { throw new Error("export-incomplete"); }
    if (course.blank) throw new Error("export-blank");
    // With no edits, the export as it is, as older builds' exports have their own lines
    return edits.length ? course.lines() : all.slice(found[0], found[1] + 1);
  }

  /* Which checkpoints the maker has cleared in the course maker since each was last changed, from a log's text: { of (how many
     there are to clear), cleared: [CP numbers] }, or null when it can't tell (course data, a log from before the game
     logged clears, December 2026, or edits that don't add up). The game logs "editor cleared <cp> <whether goal orbs
     were being recorded>" for each one, and "editor cleared none" before each whole course (its
     src/engine/course-maker/export.opy). A CP counts while its spot, jump, rings, abilities, rules, and objects are what
     they were when it was cleared, so a new color or hint doesn't take it away. Goal orbs recorded on the clear are put on
     the CP just after it, so they don't either. The clears before a new whole course in the same log (a new host's, or
     Log Course's) still count for the CPs that are the same. */
  const CLEAR_RE = /\beditor cleared (\w+)\b ?(\w*)/;
  function clearedCps(text) {
    if (isCourseData(text)) return null;
    const lines = String(text).split(/\r?\n/);
    if (!oldLines(lines).some((line) => CLEAR_RE.test(line))) return null;
    return replayCleared(lines) || replayCleared(lines.slice().reverse());
  }
  function replayCleared(lines) {
    let course = null, next = null, early = []; // the course so far, a whole one being logged, and clears before there's one
    try {
      for (const line of oldLines(lines)) {
        const c = CLEAR_RE.exec(line);
        if (c) {
          if (!/^\d+$/.test(c[1])) continue;
          const clear = [Number(c[1]), /^true$/i.test(c[2])];
          if (course) course.clear(...clear); else early.push(clear);
          continue;
        }
        const [kind, rest] = exportLine(line) || [];
        if (!kind) continue;
        if (kind === "start") next = liveCourse();
        if (next) {
          next.apply(kind, rest, true);
          if (kind !== "end") continue;
          if (course) next.keepClears(course);
          course = next;
          next = null;
          for (const clear of early) course.clear(...clear);
          early = [];
        } else if (course) course.apply(kind, rest, false);
      }
    } catch (e) { return null; }
    return course && course.cleared();
  }

  // The course a log's newest export starts, with the edits logged after it played onto it (latestExport). Each CP:
  // its cp or last line, its objects' lines (with their kind, object or an older export's orb), and its hint's lines
  // (start to end), each without its CP number.
  const HEADER_KINDS = ["course", "author", "map", "mode", "team", "point", "lobby"];
  const VECTOR_RE = /\([^()]*\)/g;
  function liveCourse() {
    const header = {}, cps = [], open = {};
    const newCp = () => ({ row: null, objects: [], hint: null });
    const course = { blank: false };
    const cpOf = (rest) => {
      const space = rest.indexOf(" ");
      const i = Math.trunc(Number(space < 0 ? rest : rest.slice(0, space)));
      if (!(i >= 0 && i < cps.length)) throw new Error(`CP ${i} isn't in the course`);
      return [i, space < 0 ? "" : rest.slice(space + 1)];
    };
    course.apply = (kind, rest, whole) => {
      if (kind === "start" || kind === "defaults") {
        const v = numbers(rest);
        if (kind === "defaults" && Math.trunc(v[0]) !== cps.length - 1) throw new Error("the last CP");
        header.start = rest;
        // Whether it has no start or finish placed yet (blankCps), from the whole course's end line and each edit's
        // defaults line, as older builds' start lines had another number where blankCps goes
        if (kind === "defaults") course.blank = v.length > 7 && v[7] > 0;
      } else if (kind === "end") {
        const v = numbers(rest);
        course.blank = v.length > 0 && v[0] > 0;
      } else if (HEADER_KINDS.includes(kind)) header[kind] = rest;
      else if (kind === "cp") {
        // The whole course's CPs come in order, then the last
        if (whole) while (cps.length <= Math.trunc(numbers(rest)[0])) cps.push(newCp());
        const [i, tail] = cpOf(rest);
        Object.assign(cps[i], { row: ["cp", tail], objects: [] });
      } else if (kind === "last") {
        if (whole) cps.push(newCp());
        if (!cps.length) throw new Error("no CPs");
        Object.assign(cps[cps.length - 1], { row: ["last", rest], objects: [] });
      } else if (kind === "object" || kind === "orb") {
        const [i, tail] = cpOf(rest);
        cps[i].objects.push([kind, tail]);
      } else if (kind === "hint") {
        // By the number its lines carry, as a CP can come in or go out between them
        const [n, step = "", ...more] = rest.split(" ");
        const tail = more.join(" ");
        if (step === "start") open[n] = [cps[cpOf(rest)[0]], [`start ${tail}`]];
        else if ((step === "point" || step === "points" || step === "action") && open[n]) open[n][1].push(`${step} ${tail}`);
        else if (step === "end" && open[n]) {
          const [cp, hint] = open[n];
          delete open[n];
          cp.hint = hint.concat(["end"]);
        } else if (step === "none") {
          cps[cpOf(rest)[0]].hint = null;
          delete open[n];
        }
      } else if (kind === "shift") {
        const [at, step] = numbers(rest).map(Math.trunc);
        if (!(at >= 0 && at <= cps.length - (step < 0 ? 1 : 0))) throw new Error(`a shift at CP ${at}`);
        if (step > 0) cps.splice(at, 0, newCp());
        else cps.splice(at, 1);
      }
    };
    // What a CP's clear depends on (clearedCps): its line but its colors, and its objects, goal orbs aside for one cleared
    // while they were being recorded
    const goalOrb = ([kind, tail]) => kind === "orb" || Math.trunc(numbers(tail)[0]) === OBJECT_ORB;
    const jumpOf = (cp, orbs) => JSON.stringify([cp.row && cp.row[0] === "cp" ? cp.row[1].replace(/\([^()]*\)\s*$/, "").trim() : null,
      cp.objects.filter((o) => !orbs || !goalOrb(o)).map((o) => o.join(" ")).sort()]);
    course.clear = (i, orbs) => { if (cps[i] && cps[i].row && i < cps.length - 1) cps[i].clear = { orbs, jump: jumpOf(cps[i], orbs) }; };
    course.keepClears = (old) => old.clears().forEach((clear, i) => { if (clear && cps[i]) cps[i].clear = clear; });
    course.clears = () => cps.map((cp) => cp.clear);
    course.cleared = () => ({ of: Math.max(0, cps.length - 1),
      cleared: cps.map((cp, i) => (i < cps.length - 1 && cp.clear && cp.clear.jump === jumpOf(cp, cp.clear.orbs) ? i : -1)).filter((i) => i >= 0) });
    // The course as one export's lines, as Export Course logged it: a CP made the last or no longer the last by an
    // edit has its line written over as the other
    course.lines = () => {
      if (cps.length < 2 || header.start === undefined) throw new Error("export-incomplete");
      if (cps.some((cp) => !cp.row)) throw new Error("export-incomplete");
      const defaults = numbers(header.start);
      const start = header.start.slice(header.start.indexOf(" ") + 1);
      const out = [["start", `${cps.length - 1} ${start}`]];
      for (const k of HEADER_KINDS) if (k in header) out.push([k, header[k]]);
      cps.forEach((cp, i) => {
        const [kind, tail] = cp.row, isLast = i === cps.length - 1;
        const vectors = tail.match(VECTOR_RE) || [], scalars = tail.replace(VECTOR_RE, " ").trim().split(/\s+/);
        if ((kind === "last") === isLast) out.push(kind === "cp" ? ["cp", `${i} ${tail}`] : ["last", tail]);
        else if (kind === "cp") {
          // cp: location, abilities, ring, end ring, landing, rules, colors
          out.push(["last", `${vectors[0]} ${scalars[0]} (${numbers(vectors[3])[0]}, 0.00, 0.00) ${vectors[1]} ${scalars[2]}`]);
        } else {
          // last: location, ring, its ring color, abilities, rules. Its end ring at the course's size, and its jump
          // landing on the next CP's ring.
          const next = cps[i + 1].row[1].match(VECTOR_RE)[0];
          out.push(["cp", `${i} ${vectors[0]} ${vectors[2]} ${scalars[0]} ${defaults[3]} ${next} ${scalars[1]} (${numbers(vectors[1])[0]}, 0.00, 0.00)`]);
        }
        for (const [k, t] of cp.objects) out.push([k, `${i} ${t}`]);
        if (cp.hint && !isLast) for (const line of cp.hint) out.push(["hint", `${i} ${line}`]);
      });
      out.push(["end", ""]);
      return out;
    };
    return course;
  }

  // Where a hint's grapple landed, or null for an action with no such place (a jump or a piledrive). A code with a
  // grapple in the hint gives those vect(0, 0, 0), and so does the log of a course made from one.
  const anchorOf = (a) => (a && a.some((n) => n) ? a : null);
  // The hint recordings in "hint <cp> start/points/action/end" lines: [cp, points, times, actions, anchors] for each
  // CP's last complete one (tools/hints.py recordings_from_log). A points line has <time> <location> for each of
  // its points; builds before 2026-12-21's log one a line, as point lines
  function recordings(lines) {
    const done = {}, current = {};
    for (const line of lines) {
      const m = HINT_RE.exec(line);
      if (!m) continue;
      const cp = Number(m[1]), kind = m[2], values = numbers(m[3]);
      if (kind === "start") current[cp] = [values[0], [], [], [], []];
      else if (!current[cp]) continue;
      else if (kind === "point" || kind === "points") {
        if (!values.length || values.length % 4 || (kind === "point" && values.length !== 4)) { delete current[cp]; continue; }
        for (let i = 0; i < values.length; i += 4) {
          current[cp][2].push(values[i]);
          current[cp][1].push(values.slice(i + 1, i + 4));
        }
      } else if (kind === "action") {
        current[cp][3].push(values.slice(0, 3));
        current[cp][4].push(values.length >= 6 ? anchorOf(values.slice(3, 6)) : null);
      } else {
        const [count, points, times, actions, anchors] = current[cp];
        delete current[cp];
        if (points.length === count && count >= 2) done[cp] = [points, times, actions, anchors];
      }
    }
    return Object.keys(done).map(Number).sort((a, b) => a - b).map((cp) => [cp, ...done[cp]]);
  }

  // The export as a course (tools/course_import.py parse_export): cps as tools/course_maker.py's read_cps gives them, the
  // defaults, hint recordings, and what it says about itself
  function parseExport(lines) {
    const ex = { defaults: {}, courseId: -1, name: "", author: "", map: "", mode: "", team: 0, point: 0, lobby: null };
    const cpLines = {}, orbs = {}, objects = {}, hintLines = [];
    const push = (to, i, item) => (to[i] = to[i] || []).push(item);
    let last = null;
    for (const [kind, rest] of lines) {
      const v = numbers(rest);
      if (kind === "start") {
        // The sizes (cpDefaults[0] to [2]), then the ring colors ([3] and [4]) and the end ring's light shaft's ([5])
        ex.defaults = {};
        v.slice(1, 4).forEach((n, i) => { ex.defaults[i] = round2(n); });
        v.slice(4, 7).forEach((n, i) => { ex.defaults[3 + i] = Math.trunc(n); });
      } else if (kind === "course") {
        const space = rest.indexOf(" ");
        const id = space < 0 ? rest : rest.slice(0, space);
        ex.courseId = id ? Math.trunc(Number(id)) : -1;
        ex.name = space < 0 ? "" : rest.slice(space + 1).trim();
      } else if (kind === "author" || kind === "map" || kind === "mode") ex[kind] = rest.trim();
      else if (kind === "team") ex.team = Math.trunc(Number(rest));
      // The control point it's on (CONTROL_POINT), 0 for none
      else if (kind === "point") ex.point = Math.trunc(Number(rest)) || 0;
      // The lobby: its spot (a vector, or 0 for the usual one above CP 0), its angle, and its tilt
      else if (kind === "lobby") ex.lobby = { spot: v.length > 4 ? roundVect(v.slice(0, 3)) : null, angle: round2(v[v.length - 2] || 0), tilt: round2(v[v.length - 1] || 0) };
      else if (kind === "cp") cpLines[Math.trunc(v[0])] = v.slice(1);
      // A goal orb's line, as exports wrote them until 2026-11-26: location, size
      else if (kind === "orb") push(orbs, Math.trunc(v[0]), [roundVect(v.slice(1, 4)), round2(v[4])]);
      // One without a location, which no object is (an old undo step's CP number): left out
      else if (kind === "object" && v.length < 7) continue;
      // A goal orb, which the course maker keeps with the objects: kind, size, strength, location
      else if (kind === "object" && Math.trunc(v[1]) === OBJECT_ORB) push(orbs, Math.trunc(v[0]), [roundVect(v.slice(4, 7)), round2(v[2])]);
      else if (kind === "object" && Math.trunc(v[1]) === OBJECT_BOUNCE_PAD) continue;
      // kind, size, strength (its size again, once a bounce pad's), location
      else if (kind === "object") push(objects, Math.trunc(v[0]), [Math.trunc(v[1]), round2(v[2]), roundVect(v.slice(4, 7)), round2(v[3])]);
      else if (kind === "hint") hintLines.push("hint " + rest);
      else if (kind === "last") last = v;
    }
    const order = Object.keys(cpLines).map(Number).sort((a, b) => a - b);
    if (!last || !order.length) throw new Error("export-incomplete");
    const d = ex.defaults;
    const orbsOf = (i) => (orbs[i] || []).map(([pos, size]) => [pos, close(size, d[1] ?? 1) ? 0 : size]);
    const locs = order.map((i) => roundVect(cpLines[i].slice(0, 3)));
    locs.push(roundVect(last.slice(0, 3)));
    ex.cps = order.map((i) => {
      const v = cpLines[i];
      const size = round2(v[6]), endSize = round2(v[7]), landing = roundVect(v.slice(8, 11));
      return {
        loc: locs[i],
        abilities: abilitiesOf(v.slice(3, 6)),
        orbs: orbsOf(i),
        size: close(size, d[0] ?? 0) ? null : size,
        endSize: close(endSize, d[2] ?? 0) ? null : endSize,
        landing: close(landing, locs[i + 1]) ? null : landing,
        rules: v.length > 11 ? roundHalfEven(v[11]) : 0,
        objects: objects[i] || [],
        // Its own ring, end ring, and light shaft colors (CP_COLOR_SLOT), each a ringColors index + 1, 0 for the
        // course's
        colors: v.length > 14 ? v.slice(12, 15).map(roundHalfEven) : [0, 0, 0],
      };
    });
    const lastSize = round2(last[3]);
    ex.cps.push({
      loc: locs[locs.length - 1],
      size: close(lastSize, d[0] ?? 0) ? null : lastSize,
      endSize: null,
      // Its own ring color; it has no end
      colors: last.length > 4 ? [roundHalfEven(last[4]), 0] : [0, 0],
      // Orbs and objects placed for its next CP's jump before that CP exists, which only course maker builds load
      orbs: orbsOf(order.length),
      objects: objects[order.length] || [],
      // Its abilities and rules, for its next CP's jump, which only course maker builds load
      abilities: last.length > 9 ? abilitiesOf(last.slice(7, 10)) : null,
      rules: last.length > 10 ? roundHalfEven(last[10]) : 0,
    });
    ex.hints = recordings(hintLines);
    return ex;
  }

  /* ---------- Reading a course's Workshop code ----------
     A code the site or the game's tools compiled (To keep editing, To play, or To move the lobby, or one of Ballkour's
     courses), as OverPy's decompiler gives it back (compile-worker.js decompiles it first, in its language), read
     into the course an Export Course of it would give: the same object parseExport returns, so it can be compiled
     again with the newest engine. minify.js renames the variables by how often they're used, so each block is found
     by where it is: the course's Checkpoints rule sets cpDefaults first (X = [] then X[i] = …), then cps and the
     other blocks as hintPack strings; Checkpoint: Expand Data unpacks cpExtraOrbs, cpSizes, cpLandings, cps, then
     cpRules and cpObjects (when the course has them), each with "<scratch> = <block>" then a subroutine call;
     cpObjects is the one it reads in pairs. A code to play has the course's text hints too, as hintTexts (textHintsOf). */

  // hintPack's alphabet (the game's src/hint-pack.js): 2 symbols a number, 6 a vector, a "0" between vectors
  const PACK_ALPHABET = [[0x2190, 0x21ff], [0x2200, 0x22ff], [0x2500, 0x257f]]
    .map(([from, to]) => Array.from({ length: to - from + 1 }, (_, k) => String.fromCharCode(from + k)).join("")).join("");
  const PACK_BASE = PACK_ALPHABET.length;
  const PACK_OFFSET = Math.floor((PACK_BASE * PACK_BASE) / 200);
  function unpack(text) {
    if (!text) return [];
    const number = (s) => round2((PACK_ALPHABET.indexOf(s[0]) + PACK_ALPHABET.indexOf(s[1]) * PACK_BASE) / 100 - PACK_OFFSET);
    return String(text).split("0").map((v) => {
      if (v.length !== 6 || [...v].some((c) => PACK_ALPHABET.indexOf(c) < 0)) throw new Error("code");
      return [number(v.slice(0, 2)), number(v.slice(2, 4)), number(v.slice(4, 6))];
    });
  }

  // The decompiled script's rules, { name: [line, …] }, the lines being the rule's body
  function rulesOf(opy) {
    const rules = {};
    let body = null;
    for (const line of String(opy).split("\n")) {
      const m = /^rule "((?:[^"\\]|\\.)*)":\s*$/.exec(line);
      if (m) rules[m[1]] = body = [];
      else if (/^\S/.test(line)) body = null;
      else if (body) body.push(line);
    }
    return rules;
  }
  const ruleNamed = (rules, re) => rules[Object.keys(rules).find((name) => re.test(name))] || null;
  // A value as OverPy decompiles it: 0 and 1 can come back as null, false and true (#!optimizeForSize)
  const valueOf = (text) => {
    const t = String(text).trim();
    if (t === "null" || t === "false") return 0;
    if (t === "true") return 1;
    const v = /^vect\((.*)\)$/.exec(t);
    if (v) return v[1].split(",").map(valueOf);
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error("code");
    return n;
  };
  // A string as OverPy decompiles it: a long one is split, as "…{}".format("…{}".format("…")), from the Workshop's
  // 128-character Custom Strings
  function stringOf(text) {
    let at = 0;
    const expr = () => {
      const m = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(at));
      if (!m) throw new Error("code");
      at += m[0].length;
      let value = JSON.parse(m[0]);
      if (text.startsWith(".format(", at)) {
        at += ".format(".length;
        const args = [expr()];
        while (text.startsWith(", ", at)) { at += 2; args.push(expr()); }
        if (text[at++] !== ")") throw new Error("code");
        let next = 0;
        value = value.replace(/\{(\d*)\}/g, (all, k) => (k === "" ? args[next++] : args[Number(k)]) ?? all);
      }
      return value;
    };
    const value = expr();
    if (at !== text.length) throw new Error("code");
    return value;
  }

  // What's in a list as OverPy decompiles it, each as its text
  function listOf(text) {
    if (!/^\[.*\]$/.test(text)) throw new Error("code");
    const out = [""];
    let depth = 0;
    for (const [part] of text.slice(1, -1).matchAll(/"(?:[^"\\]|\\.)*"|[^"]/g)) {
      if (/^[[(]$/.test(part)) depth++; else if (/^[\])]$/.test(part)) depth--;
      if (part === "," && !depth) out.push(""); else out[out.length - 1] += part;
    }
    return out.map((x) => x.trim()).filter(Boolean);
  }
  // Which variable is which block (above): { cps: "F", cpExtraOrbs: "HB", … }
  function blockNames(expand, cps) {
    const reads = [];
    expand.forEach((line, k) => {
      const m = /^\s+(\w+) = (\w+)$/.exec(line);
      if (m && /^\s+\w+\(\)$/.test(expand[k + 1] || "")) reads.push({ name: m[2], scratch: m[1], at: k });
    });
    const at = reads.findIndex((r) => r.name === cps);
    if (at !== 3) throw new Error("code");
    const names = { cps, cpExtraOrbs: reads[0].name, cpSizes: reads[1].name, cpLandings: reads[2].name };
    reads.slice(at + 1).forEach((r, k, after) => {
      const until = k + 1 < after.length ? after[k + 1].at : expand.length;
      const pairs = expand.slice(r.at, until).some((line) => line.includes(`range(0, len(${r.scratch}), 2)`));
      names[pairs ? "cpObjects" : "cpRules"] = r.name;
    });
    return names;
  }

  // The course in a decompiled code (above), as parseExport gives an export, with the map's and mode's settings keys
  // (mapKey, modeKey) for its name, or an Error("code") when it isn't one of Ballkour's courses
  function parseCode(opy) {
    const text = String(opy);
    // The settings, which OverPy decompiles as JSON
    const end = text.indexOf("\n}\n");
    if (!/^settings \{/.test(text) || end < 0) throw new Error("code");
    let settings;
    try { settings = JSON.parse(text.slice("settings ".length, end + 2)); } catch (e) { throw new Error("code"); }
    const rules = rulesOf(text);
    const checkpoints = ruleNamed(rules, /^(?:\w+: )?Checkpoints$/), expand = ruleNamed(rules, /^(?:\w+: )?Expand Data$/);
    if (!checkpoints || !expand) throw new Error("code");

    // Its name, who made it, and its number, from the description (the game's courseSettings and editorCourseSettings). One
    // that isn't published has [WIP] for its number, or in codes from before 2026-12-28, only its name.
    const ex = { defaults: {}, courseId: -1, name: "", author: "", map: "", mode: "", team: 0, point: 0, lobby: null };
    const description = String((settings.main && settings.main.description) || "");
    const d = /^(?:Course (?:(\d+)|\[WIP\]) ● )?([\s\S]*?) \nBy ([\s\S]*?) \n\nv/.exec(description);
    if (!d) throw new Error("code");
    ex.courseId = d[1] ? Number(d[1]) : -1;
    ex.name = d[2].trim();
    ex.author = d[3].trim();
    // Its map and mode, and the control point it's on, if any
    const modes = Object.entries(settings.gamemodes || {}).filter(([key]) => key !== "general");
    if (modes.length) {
      const [modeKey, mode] = modes[0];
      ex.modeKey = modeKey;
      // A map can come with its variant's number, as { key: [number] }
      const map = (mode.enabledMaps || [])[0];
      ex.mapKey = (map && typeof map === "object" ? Object.keys(map)[0] : map) || null;
      ex.point = Math.max(0, CONTROL_POINTS.indexOf(mode.setValidControlPoints));
    }
    // The team players start on: team 2 has every slot on a course on the map's other spawn
    const lobby = settings.lobby || {};
    ex.team = !lobby.team1Slots && lobby.team2Slots ? 2 : 1;

    // cpDefaults and the blocks, in the Checkpoints rule
    let defaultsName = null;
    const defaults = {}, strings = [];
    for (const line of checkpoints) {
      let m;
      if (!defaultsName && (m = /^\s+(\w+) = \[\]$/.exec(line))) defaultsName = m[1];
      else if (defaultsName && (m = new RegExp(`^\\s+${defaultsName}\\[(\\w+)\\] = (.+)$`).exec(line))) defaults[valueOf(m[1])] = /^"/.test(m[2]) ? stringOf(m[2]) : valueOf(m[2]);
      else if ((m = /^\s+(\w+) = (".*)$/.exec(line))) strings.push([m[1], stringOf(m[2])]);
    }
    if (!defaultsName || !strings.length) throw new Error("code");
    const names = blockNames(expand, strings[0][0]);
    const block = (name) => { const s = strings.find(([n]) => n === names[name]); return s ? unpack(s[1]) : []; };
    // The sizes and colors ([0] to [5]). A code from before the light shafts (the game's v2026.12.01) had the lobby's
    // spot in [5].
    const oldLobby = Array.isArray(defaults[5]);
    for (let i = 0; i <= 5; i++) if (typeof defaults[i] === "number") ex.defaults[i] = i < 3 ? round2(defaults[i]) : Math.trunc(defaults[i]);
    if (oldLobby) delete ex.defaults[5];
    const spot = oldLobby ? defaults[5] : defaults[9];
    if (Array.isArray(spot) || defaults[6] || defaults[8]) {
      ex.lobby = { spot: Array.isArray(spot) ? roundVect(spot) : null, angle: round2(defaults[6] || 0), tilt: round2(defaults[8] || 0) };
    }

    // The checkpoints: each line's location, abilities and orb, the last one's location and abilities
    const cps = block("cps");
    const lastCp = Math.floor((cps.length - 1) / 3);
    if (lastCp < 1) throw new Error("code");
    ex.cps = [];
    for (let i = 0; i <= lastCp; i++) {
      const last = i === lastCp;
      const orb = !last && cps[i * 3 + 2];
      ex.cps.push({
        loc: cps[i * 3],
        abilities: last && !cps[i * 3 + 1] ? null : abilitiesOf(cps[i * 3 + 1]),
        orbs: orb && orb.some((c) => c) ? [[orb, 0]] : [],
        size: null,
        endSize: null,
        landing: null,
        rules: 0,
        objects: [],
        colors: last ? [0, 0] : [0, 0, 0],
      });
    }
    const cpAt = (n) => { const cp = ex.cps[Math.trunc(n)]; if (!cp) throw new Error("code"); return cp; };
    const pairs = (list) => { const out = []; for (let k = 0; k + 1 < list.length; k += 2) out.push([list[k], list[k + 1]]); return out; };
    for (const [[n, size], orb] of pairs(block("cpExtraOrbs"))) cpAt(n).orbs.push([orb, size]);
    for (const [n, size, end] of block("cpSizes")) Object.assign(cpAt(n), { size: size || null, endSize: end || null });
    // A landing is on the checkpoint whose jump lands there, the one before the CP it names
    for (const [[n], landing] of pairs(block("cpLandings"))) cpAt(n - 1).landing = landing;
    for (const [n, rules] of block("cpRules")) cpAt(n).rules = roundHalfEven(rules);
    for (const [[n, value, code], pos] of pairs(block("cpObjects"))) {
      if (code === OBJECT_BOT) continue;
      const packed = Math.round(code * 100);
      const kind = packed % OBJECT_CODE_KINDS, size = round2(Math.floor(packed / OBJECT_CODE_KINDS) / OBJECT_SIZE_STEPS);
      if (kind === OBJECT_BOUNCE_PAD) continue;
      cpAt(n).objects.push([kind, size, pos, value]);
    }
    if (typeof defaults[7] === "string") for (const [n, which, color] of unpack(defaults[7])) cpAt(n).colors[Math.trunc(which)] = roundHalfEven(color);

    // The hints: hintData[b] has CPs 10b to 10b + 9, each vect(keyframes, actions, anchors) then those, or
    // vect(0, 0, 0) for none (hintsOpy)
    ex.hints = [];
    for (const [name, body] of Object.entries(rules)) {
      if (!/^(?:\w+: )?Hint Routes\b/.test(name)) continue;
      for (const line of body) {
        const m = /^\s+\w+\[(\w+)\] = (".*)$/.exec(line);
        if (!m) continue;
        const data = unpack(stringOf(m[2]));
        let cp = valueOf(m[1]) * CPS_PER_RULE, k = 0;
        while (k < data.length) {
          const [count, actionCount, anchorCount] = data[k++].map(Math.trunc);
          if (count) {
            const points = data.slice(k, (k += count));
            const times = data.slice(k, (k += Math.ceil(count / 3))).flat().slice(0, count);
            const actions = data.slice(k, (k += actionCount));
            const anchors = data.slice(k, (k += anchorCount));
            ex.hints.push([cp, points, times, actions, actions.map((_, a) => anchorOf(anchors[a]))]);
          }
          cp++;
        }
      }
    }
    ex.hints.sort((a, b) => a[0] - b[0]);
    const texts = textHintsOf(rules).filter((h) => h.cp < lastCp);
    if (texts.length) ex.hintTexts = texts;
    return ex;
  }
  // Its text hints, [{ cp, text }], which only a code to play has (withHintTexts): each rule has the checkpoints' numbers, then
  // their texts. Rules that aren't like that were changed by hand, and the course is read without them.
  function textHintsOf(rules) {
    const out = [];
    try {
      for (const [name, body] of Object.entries(rules)) {
        if (!/^(?:\w+: )?Hint Texts\b/.test(name)) continue;
        const lists = body.map((line) => /^\s+\w+\[(\w+)\](?: = |\.(?:append|concat)\()(\[.*\])\)?$/.exec(line)).filter(Boolean);
        const [cps, texts] = [0, 1].map((k) => listOf(lists.find((m) => valueOf(m[1]) === k)[2]));
        if (cps.length !== texts.length) throw new Error("code");
        cps.forEach((cp, i) => out.push({ cp: valueOf(cp), text: unbroken(stringOf(texts[i])) }));
      }
    } catch (e) { return []; }
    return out;
  }

  /* ---------- Hints (tools/hints.py simplify) ---------- */

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // Where the game puts the hint's orb at time t between keyframes i and i + 1: a cubic Hermite spline whose
  // velocity at each keyframe comes from its neighbours
  function splinePoint(points, times, i, t) {
    const last = points.length - 1, h = times[i + 1] - times[i], s = (t - times[i]) / h;
    const velocity = (k) => {
      const a = Math.max(k - 1, 0), b = Math.min(k + 1, last);
      return points[a].map((pa, c) => ((points[b][c] - pa) * h) / (times[b] - times[a]));
    };
    const w = [2 * s ** 3 - 3 * s ** 2 + 1, 3 * s ** 2 - 2 * s ** 3, s ** 3 - 2 * s ** 2 + s, s ** 3 - s ** 2];
    const terms = [points[i], points[i + 1], velocity(i), velocity(i + 1)];
    return [0, 1, 2].map((c) => w.reduce((sum, wk, k) => sum + wk * terms[k][c], 0));
  }

  function worstMiss(points, times, kept) {
    const keys = kept.map((k) => points[k]), keyTimes = kept.map((k) => times[k]);
    let worst = 0, worstK = null, segment = 0;
    for (let k = 0; k < points.length; k++) {
      while (segment < kept.length - 2 && times[k] > keyTimes[segment + 1]) segment++;
      const miss = dist(points[k], splinePoint(keys, keyTimes, segment, times[k]));
      if (miss > worst) { worst = miss; worstK = k; }
    }
    return [worst, worstK];
  }

  function simplify(points, times) {
    const unique = times.map((_, k) => k).filter((k) => k + 1 === times.length || times[k + 1] > times[k]);
    points = unique.map((k) => points[k]);
    times = unique.map((k) => times[k]);
    let kept = [0];
    for (let k = 1; k < points.length; k++) {
      if (times[k] - times[kept[kept.length - 1]] > MAX_GAP && k - 1 > kept[kept.length - 1]) kept.push(k - 1);
    }
    if (kept[kept.length - 1] !== points.length - 1) kept.push(points.length - 1);
    for (;;) {
      const miss = worstMiss(points, times, kept);
      if (!(miss[0] > TOLERANCE) || kept.includes(miss[1])) break;
      kept = [...kept, miss[1]].sort((a, b) => a - b);
    }
    let dropped = true;
    while (dropped) {
      dropped = false;
      for (const k of kept.slice(1, -1)) {
        const i = kept.indexOf(k);
        const trial = [...kept.slice(0, i), ...kept.slice(i + 1)];
        if (times[trial[i]] - times[trial[i - 1]] <= MAX_GAP && worstMiss(points, times, trial)[0] <= TOLERANCE) {
          kept = trial;
          dropped = true;
        }
      }
    }
    return [kept.map((k) => roundVect(points[k])), kept.map((k) => round2(times[k]))];
  }

  // A hint's [points, times] as the course keeps them (tools/course_import.py write_course): one recorded this session (a
  // point every RECORD_STEP) simplified, one already keyframes (from the compiled course) as it is
  function keyframes(points, times) {
    const raw = times.every((t, k) => k === 0 || t - times[k - 1] <= RECORD_STEP * 1.5);
    return raw ? simplify(points, times) : [points.map(roundVect), times.map(round2)];
  }
  function courseHints(ex) {
    const hints = {};
    for (const [cp, points, times, actions, anchors] of ex.hints) {
      if (cp >= ex.cps.length - 1) continue;
      hints[cp] = [...keyframes(points, times), actions.map(roundVect), anchors.map((a) => (a ? roundVect(a) : null))];
    }
    return hints;
  }

  /* ---------- Writing the course's files ---------- */

  // A number as the course files write it: 2 decimals, trimmed (5, 2.5)
  function fmt(n) {
    let text = n.toFixed(2);
    text = text.replace(/0+$/, "").replace(/\.$/, "");
    return text === "-0" ? "0" : text;
  }
  const vect = (v) => `vect(${v.map(fmt).join(", ")})`;
  // Python's f"{n:g}", for cpDefaults' numbers
  const fmtG = (n) => String(Number(Number(n).toPrecision(6)));
  const opyString = (text) => `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  // A folder name for a course name: lowercase words joined by dashes
  const slug = (name) => String(name).toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "-").replace(/^-+|-+$/g, "") || "new-course";

  // A course made with the course maker: the files tools/course_import.py's templates start it with
  const MAIN_TEMPLATE = `#!include "../../src/VERSION"
#!include "../../src/game-settings.opy"
# Shrinks the compiled script, so it pastes faster (see minify.js)
#!postCompileHook "../../src/minify.js"

# Made with Ballkour's course maker (tools/course_maker.py import). The import rewrites the name,
# author, and settings below each time, from the export and what it's given.
# The grapple's cooldown, in %: none, as Movement: Grapple Use also clears what's left of it
#!define GRAPPLE_COOLDOWN 0
# Courses made with the course maker have no number of their own (-1, as 0 is a course)
#!define COURSE_ID -1
#!define COURSE_NAME "New Course"
# Who made the course, credited under BALLKOUR.COM and in the description
#!define COURSE_AUTHOR "Unknown"
# Its game mode and map
settings editorCourseSettings("skirmish": {"enablePerks": false})

#!include "../../src/declarations.opy"

#!optimizeStrict
# Fewer elements for a little more server work (OverPy)
#!optimizeForSize
#!rulePrefix "Course"
#!include "leaderboard.opy"
#!include "checkpoints.opy"
#!include "hints.opy"
#!include "../../src/ballkour.opy"
`;
  const ENGINE_INCLUDE = '#!include "../../src/ballkour.opy"\n';
  const leaderboardOpy = (main) => `#!mainFile "${main}"

rule "Leaderboard":
    # Not in course maker builds, which have no lobby or run end to show it
    @Condition isEditorOn == false

    # lb[i]: [0]name [1]time [2]mistakes
    lb = []
    # The assisted leaderboard, for runs played in Assist Mode, laid out the same way
    assistedLb = []
`;
  const checkpointsTemplate = (main) => `#!mainFile "${main}"
# Written by tools/course_maker.py import from the course the course maker logged.
# 1 once a checkpoint has other objects (cpObjects) or rules (cpRules:
# freewalk, bhops), which Expand Data then reads (HAS_OBJECTS, HAS_FREEWALK)
#!define CP_OBJECTS 0
#!define FREEWALK 0

rule "Checkpoints":
    # cpDefaults[i]: [0]cpSize [1]orbSize [2]nextCpSize [3]cpColor [4]nextCpColor [5]the end
    # ring's light shaft's color, the colors as indexes of ringColors (0 white, 13 gray, 15
    # Rainbow, None for the light shaft, 16 Color Cycle; Checkpoint: Load Objects)
    cpDefaults = []
    cpDefaults[0] = 2.5
    cpDefaults[1] = 1
    cpDefaults[2] = 2.5
    cpDefaults[3] = 0
    cpDefaults[4] = 16
    cpDefaults[5] = 13
    # cps is one compressed vector array, which Expand Data unpacks. Each line is a checkpoint:
    # its location, vect(grapples, 0, isPiledriverAllowed), and its
    # orb location, or vect(0, 0, 0) without an orb. The final checkpoint only has its location,
    # then its abilities for course maker builds unless they're vect(7, 0, 1).
    # Grapples: how many each attempt gets (0 to 5, 7 for any number), + 8 times the seconds
    # between them (0 to 5). The 0 was the shield bounces', gone.
    # Sizes come from cpDefaults. hintPack() keeps 2 decimals.
    cps = hintPack(
        [
            vect(0, 0, 0), vect(41, 0, 1), vect(0, 0, 0),
            vect(0, 0, 0), vect(41, 0, 1)
        ]
    )
`;
  const HINTS_TEMPLATE = 'rule "Hint Routes":\n    hintData = []\n';

  // The blocks Expand Data unpacks, in the order checkpoints.opy has them, with the comment each gets (tools/course_maker.py
  // BLOCKS)
  const BLOCKS = [
    ["cps", null],
    ["cpExtraOrbs", [
      "# More orbs, for checkpoints with several: the checkpoint's number, then the orb. All of a",
      "# checkpoint's orbs have to be grabbed, in any order.",
    ]],
    ["cpSizes", ["# Sizes past cpDefaults: vect(checkpoint, cpSize, nextCpSize), 0 keeps the default"]],
    ["cpLandings", [
      "# Landings away from a checkpoint, as pairs: vect(checkpoint, 0, 0), then where the jump to",
      "# it lands. Clearing it there teleports the player to the checkpoint.",
    ]],
    ["cpRules", [
      "# Checkpoint rules: vect(checkpoint, rules, 0), rules adding up the freewalk (2",
      "# Grapple/Fireball, 4 On, 6 Fireball) and 8 * ((bhops + 7) % 8) (0 to 5 bhops, 7 for any",
      "# number)",
    ]],
    ["cpObjects", [
      "# Other objects, as pairs: vect(checkpoint, value, code), then where it is. The code is",
      "# (kind + 14 * size * 20) / 100. Kinds: 0 anti-orb, 10 grapple orb, 11 anti-grapple orb,",
      "# 13 freewalk cloud. The value is its size.",
    ]],
    ["cpDefaults[7]", [
      "# Checkpoints' own colors: vect(checkpoint, which, color), which 0 its ring, 1 its end ring,",
      "# 2 its end ring's light shaft, and color the color's index in cpDefaults' + 1.",
    ]],
  ];

  // The lobby's lines in checkpoints.opy, right after cpDefaults[5] (tools/course_import.py write_lobby): the comment,
  // then cpDefaults[9] (its spot), [6] (its angle), and [8] (its tilt), each only when set
  const LOBBY_COMMENT =
    "    # The lobby (tools/course_maker.py lobby): [9] where it holds players' eyes, 0 for\n" +
    "    # 500 m above CP 0, [6] the horizontal angle they face, and [8] how many degrees\n" +
    "    # lower than usual they look\n";
  function withLobby(text, lobby) {
    const lines = (lobby.spot ? `    cpDefaults[9] = ${vect(lobby.spot)}\n` : "") + (lobby.angle ? `    cpDefaults[6] = ${fmtG(lobby.angle)}\n` : "") +
      (lobby.tilt ? `    cpDefaults[8] = ${fmtG(lobby.tilt)}\n` : "");
    return lines ? text.replace(/^\s*cpDefaults\[5\] = .*\n/m, (m) => m + LOBBY_COMMENT + lines) : text;
  }

  // checkpoints.opy for the export (tools/course_import.py write_defaults and write_lobby, then tools/course_maker.py
  // write_cps), into the template's file
  function checkpointsOpy(main, cps, defaults, lobby) {
    let text = checkpointsTemplate(main);
    for (const [i, value] of Object.entries(defaults)) {
      text = text.replace(new RegExp(`^(\\s*cpDefaults\\[${i}\\] = )[-\\d.]+\\s*$`, "m"), (m, head) => head + fmtG(value));
    }
    if (lobby) text = withLobby(text, lobby);
    const lines = text.replace(/\n$/, "").split("\n");
    const rows = Object.fromEntries(BLOCKS.map(([name]) => [name, []]));
    cps.forEach((cp, i) => {
      const last = i === cps.length - 1;
      // The line's orb has the default size, so a first orb with its own goes with the rest. The last CP's line has
      // no orb: its orbs (placed for its next CP's jump before that CP exists) all go with the rest.
      const orbs = cp.orbs || [];
      const sizedFirst = orbs.length && orbs[0][1];
      const inLine = orbs.length && !sizedFirst && !last;
      if (!last) rows.cps.push([cp.loc, cp.abilities, inLine ? orbs[0][0] : NO_ORB]);
      for (const [orb, size] of orbs.slice(inLine ? 1 : 0)) rows.cpExtraOrbs.push([[i, size, 0], orb]);
      if (last) {
        // Then its abilities, which only course maker builds load, unless they're the ones Expand Data gives it without them
        const a = cp.abilities;
        rows.cps.push(a && !sameVect(a, LAST_ABILITIES) ? [cp.loc, a] : [cp.loc]);
      } else if (cp.landing) rows.cpLandings.push([[i + 1, 0, 0], cp.landing]);
      if (cp.rules) rows.cpRules.push([[i, cp.rules, 0]]);
      for (const [kind, size, pos] of cp.objects || []) {
        const code = (kind + OBJECT_CODE_KINDS * roundHalfEven(size * OBJECT_SIZE_STEPS)) / 100;
        rows.cpObjects.push([[i, size, code], pos]);
      }
    });
    // cpSizes and the colors are 4 to a line, the rest a checkpoint or orb to a line
    const fours = (list) => { const out = []; for (let k = 0; k < list.length; k += 4) out.push(list.slice(k, k + 4)); return out; };
    const sizes = [];
    cps.forEach((cp, i) => {
      const size = cp.size !== null && cp.size !== defaults[0] ? cp.size : 0;
      const end = cp.endSize !== null && cp.endSize !== undefined && cp.endSize !== defaults[2] ? cp.endSize : 0;
      if (size || end) sizes.push([i, size, end]);
    });
    rows.cpSizes = fours(sizes);
    const colors = [];
    cps.forEach((cp, i) => (cp.colors || []).forEach((color, which) => { if (color) colors.push([i, which, color]); }));
    rows["cpDefaults[7]"] = fours(colors);
    // The template has only cps, which is rewritten in place; the others go in after it, in order, with their comments
    let after = null;
    for (const [name, comment] of BLOCKS) {
      if (!rows[name].length) continue;
      const body = [`    ${name} = hintPack(`, "        ["];
      rows[name].forEach((row, k) => body.push(`            ${row.map(vect).join(", ")}${k < rows[name].length - 1 ? "," : ""}`));
      body.push("        ]", "    )");
      if (name === "cps") {
        const start = lines.findIndex((l) => l.trim() === "cps = hintPack(");
        let end = start + 1;
        while (lines[end].trim() !== ")") end++;
        lines.splice(start, end + 1 - start, ...body);
        after = start + body.length;
      } else {
        const block = [...comment.map((c) => `    ${c}`), ...body];
        lines.splice(after, 0, ...block);
        after += block.length;
      }
    }
    // Expand Data only reads objects and rules when the course has them (HAS_OBJECTS, HAS_FREEWALK)
    const switches = { CP_OBJECTS: cps.slice(0, -1).some((cp) => (cp.objects || []).length), FREEWALK: cps.slice(0, -1).some((cp) => cp.rules) };
    lines.forEach((line, i) => {
      for (const [name, on] of Object.entries(switches)) if (line.startsWith(`#!define ${name} `)) lines[i] = `#!define ${name} ${on ? 1 : 0}`;
    });
    return lines.join("\n") + "\n";
  }

  // hints.opy (tools/hints.py write_hints): one rule per 10 CPs, each CP's route packed on one line with its number in
  // a /* */ comment, as hintPack's script reads what's in its brackets as JavaScript
  function hintsOpy(hints) {
    const name = "Hint Routes";
    const comments = [
      "    # Written by tools/course_maker.py import: record routes with the course maker instead of editing by hand.",
      "    # hintData[b]: the routes from cps[10b] to cps[10b + 10] as one vector array, which",
      "    # hintPack (src/hint-pack.js) packs into one string, 2 symbols a number, and Hints:",
      "    # Decompress Routes unpacks. One line per CP, its number in a /* */ comment, as",
      "    # the script reads what's inside hintPack's brackets as JavaScript, which a # comment",
      "    # breaks. Per CP, the route to the next one: vect(keyframe count,",
      "    # action count, anchor count), then its keyframe positions, interpolated in time during",
      "    # playback; seconds into the route of each keyframe, three to a vector; vect(startTime,",
      "    # endTime, action) in seconds into the route, action indexing hintColors; and where each",
      "    # action grappled to, or vect(0, 0, 0) if it isn't a grapple (none if nothing grapples).",
      "    # A CP without a hint is vect(0, 0, 0).",
    ];
    const pack = ([points, times, actions, anchors]) => {
      const anchored = anchors.some((a) => a) ? anchors.map((a) => a || [0, 0, 0]) : [];
      const padded = [...times, ...Array((3 - (times.length % 3)) % 3).fill(0)];
      const timeVects = [];
      for (let k = 0; k < padded.length; k += 3) timeVects.push(padded.slice(k, k + 3));
      return [[points.length, actions.length, anchored.length], ...points, ...timeVects, ...actions, ...anchored];
    };
    const cps = Object.keys(hints).map(Number).sort((a, b) => a - b);
    const lines = [];
    const top = cps.length ? cps[cps.length - 1] : 0;
    for (let first = 0; first <= top; first += CPS_PER_RULE) {
      const chunk = cps.filter((cp) => cp >= first && cp < first + CPS_PER_RULE);
      if (!chunk.length) continue;
      if (lines.length) lines.push("", "");
      lines.push(`rule "${name} (CPs ${first}-${first + CPS_PER_RULE - 1})":`);
      if (lines.length === 1) lines.push(...comments);
      lines.push(`    hintData[${first / CPS_PER_RULE}] = hintPack(`, "        [");
      // Up to the block's last hint: Decompress Routes reads the rest as having none
      const last = chunk[chunk.length - 1];
      for (let cp = first; cp <= last; cp++) {
        const route = hints[cp] ? pack(hints[cp]).map(vect).join(", ") : "vect(0, 0, 0)";
        lines.push(`            ${route}${cp < last ? "," : ""}  /* CP ${cp} */`);
      }
      lines.push("        ]", "    )");
    }
    if (!lines.length) return [`rule "${name}":`, ...comments, "    hintData = []"].join("\n") + "\n";
    return lines.join("\n") + "\n";
  }

  // The map's settings key from its name in any language (OverPy's mapKw) and the game mode's from its name
  // (OverPy's customGameSettingsSchema.gamemodes.values), as tools/course_import.py overpy_names finds them
  const keyByName = (table, name) => {
    const wanted = String(name || "").toLowerCase();
    if (!wanted) return null;
    return Object.keys(table || {}).find((k) => Object.entries(table[k]).some(([lang, n]) => /^\w\w-\w\w$/.test(lang) && String(n).toLowerCase() === wanted)) || null;
  };
  // The game mode a map's course is made in when no mode is given (a new course, or an export without one): Skirmish,
  // which the courses use, or Team Deathmatch on a map Skirmish doesn't have (Kanezaka, Petra, and the other deathmatch
  // maps), as its two teams keep each course's spawn and team slots. mapKw is OverPy's.
  const defaultMode = (mapKw, mapKey) => {
    const modes = (mapKw && mapKw[mapKey] && mapKw[mapKey].gamemodes) || [];
    return !modes.includes("skirmish") && modes.includes("tdm") ? "tdm" : "skirmish";
  };
  // Limit Valid Control Points' settings keys, by CONTROL_POINT: a Control map's three (tools/course_import.py
  // CONTROL_POINTS)
  const CONTROL_POINTS = ["all", "first", "second", "third"];
  const isPoint = (point) => Number.isInteger(point) && point > 0 && point < CONTROL_POINTS.length;
  // The course's game mode entry for its settings: the map and mode it was exported on, and the control point it's on,
  // if any (tools/course_import.py gamemode_setting). The Practice Range is only in its own mode. Perks are off in
  // every mode.
  function gamemodeSetting(mapKey, modeKey, point) {
    if (mapKey === "practiceRange") modeKey = "practiceRange";
    modeKey = modeKey || "skirmish";
    if (modeKey === "practiceRange") {
      return `"practiceRange": {"enabledMaps": ["${mapKey}"], "spawnTrainingBots": false, "enableTrainingPartner": false, "enablePerks": false}`;
    }
    const points = isPoint(point) ? `, "setValidControlPoints": "${CONTROL_POINTS[point]}"` : "";
    return `"${modeKey}": {"enabledMaps": ["${mapKey}"]${points}, "enablePerks": false}`;
  }

  // A course on team 2: PLAYER_TEAM, TEAM_NUMBER, and the slots defined again, right after game-settings.opy's team 1
  const TEAM_2 = `# Players start on team 2, the map's other spawn (tools/course_maker.py --team)
#!allowMacroRedeclaration
#!define PLAYER_TEAM Team.2
#!define TEAM_NUMBER 2
#!define TEAM_SLOTS "team1Slots": 0, "team2Slots": 12
`;
  const GAME_SETTINGS_INCLUDE = '#!include "../../src/game-settings.opy"\n';
  // A course on a Control map's point: CONTROL_POINT defined again, right after game-settings.opy's 0, which Export
  // Course logs (tools/course_import.py POINT_LINES)
  const pointLines = (point) => `# On the map's control point ${point} (tools/course_maker.py --point)
#!allowMacroRedeclaration
#!define CONTROL_POINT ${point}
`;

  // A course file's text with its players starting on that team (1 or 2), whichever tool wrote it (the game repo's
  // tools/course.py has a comment of its own, and the courses on the site include game-settings.opy from closer by)
  const TEAM_2_LINES = /^# Players start on team 2.*\n#!allowMacroRedeclaration\n#!define PLAYER_TEAM .*\n#!define TEAM_NUMBER .*\n#!define TEAM_SLOTS .*\n/m;
  function withTeam(text, team) {
    const one = text.replace(TEAM_2_LINES, "");
    return team === 2 ? one.replace(/^#!include "[^"\n]*game-settings\.opy"\n/m, (line) => line + TEAM_2) : one;
  }

  // The course file: its name, author, team, control point, and game mode (tools/course_import.py write_template and
  // update_main)
  function mainOpy({ name, author, makers, team, point, mapKey, modeKey }) {
    let text = MAIN_TEMPLATE.replace('"New Course"', opyString(name));
    if (author) text = text.replace(/^#!define COURSE_AUTHOR .*$/m, () => `#!define COURSE_AUTHOR ${opyString(author)}`);
    text = text.replace(GAME_SETTINGS_INCLUDE, () => GAME_SETTINGS_INCLUDE + makerLines(makers));
    if (team) text = withTeam(text, team);
    if (isPoint(point)) text = text.replace(GAME_SETTINGS_INCLUDE, GAME_SETTINGS_INCLUDE + pointLines(point));
    return text.replace(/^settings editorCourseSettings\((.*)\)$/m, (m, mode) =>
      `settings editorCourseSettings(${mapKey ? gamemodeSetting(mapKey, modeKey, point) : mode})`);
  }

  // A folder's files, as { "<slug>.opy": ..., "leaderboard.opy": ..., ... }
  const folderFiles = (s, main, checkpoints, hints) => ({
    [`${s}.opy`]: main,
    "leaderboard.opy": leaderboardOpy(`${s}.opy`),
    "checkpoints.opy": checkpoints,
    "hints.opy": hints,
  });

  // The course's files from a log's text (tools/course_maker.py import): { slug, name, author, map, cps, hints, files }, the
  // files being a course folder's, my-courses/<slug>/ in the game's repo. options: name and author (else the export's),
  // makers (a name each, or { id, name } for one tagged, for the course maker's log: makerLines), lobby
  // (else the export's, from the lobby finder: latestLobby, as tools/course_maker.py lobby), hintTexts (its text hints, see
  // withHintTexts), mapKw, and gamemodes (OverPy's
  // tables, to find the map's and mode's settings keys from their names).
  function courseFiles(logText, options = {}) {
    const lines = latestExport(logText);
    if (!lines) throw new Error("no-export");
    return exportFiles(parseExport(lines), options);
  }
  // The same from a course's code, decompiled (parseCode), to compile it again with the newest engine
  const codeFiles = (opy, options = {}) => exportFiles(parseCode(opy), options);
  function exportFiles(ex, options) {
    const defaults = { ...ex.defaults };
    DEFAULT_COLORS.forEach((c, i) => { if (!(3 + i in defaults)) defaults[3 + i] = c; });
    const name = String(options.name || "").trim() || ex.name || "New Course";
    const author = String(options.author || "").trim() || ex.author || "";
    const s = slug(name);
    // A code has the map's and mode's settings keys themselves, an export their names
    const mapKey = ex.mapKey || keyByName(options.mapKw, ex.map);
    const modeKey = ex.modeKey || keyByName(options.gamemodes, ex.mode) || defaultMode(options.mapKw, mapKey);
    const hints = courseHints(ex);
    const { main, file } = withHintTexts(mainOpy({ name, author, makers: options.makers, team: ex.team, point: ex.point, mapKey, modeKey }), `${s}.opy`, options.hintTexts);
    return {
      slug: s,
      name,
      author: author || "Unknown",
      map: mapKey,
      mapName: ex.map,
      team: ex.team === 2 ? 2 : 1,
      cps: ex.cps.length - 1,
      hints: Object.keys(hints).length,
      files: { ...folderFiles(s, main, checkpointsOpy(`${s}.opy`, ex.cps, defaults, options.lobby || ex.lobby), hintsOpy(hints)), ...(file ? { "hint-texts.opy": file } : {}) },
    };
  }

  // A blank course to start one with (tools/course_maker.py new): its folder's files, for the course maker build only. options:
  // mapKey (a settings key from OverPy's mapKw), mapKw (OverPy's, for the map's mode: defaultMode), team (1 or 2),
  // point (a Control map's control point, 1 to 3), author, makers (as courseFiles'), name.
  function newCourseFiles(options = {}) {
    const name = String(options.name || "").trim() || "New Course";
    const s = slug(name);
    const modeKey = defaultMode(options.mapKw, options.mapKey);
    const main = mainOpy({ name, author: String(options.author || "").trim(), makers: options.makers, team: options.team, point: options.point, mapKey: options.mapKey, modeKey });
    return {
      slug: s,
      name,
      map: options.mapKey || null,
      files: folderFiles(s, main, checkpointsTemplate(`${s}.opy`), HINTS_TEMPLATE),
    };
  }

  /* Text hints, which a course's maker writes in Make a course, Submit a course, or its Edit form on the site, a checkpoint each (the course's line's
     "hintTexts", see cleanHintTexts in cloudflare/worker.js): the game shows one at the top of the screen while hints
     are on, as a HUD text, which doesn't wrap, so its lines are broken here, at HINT_LINE characters (the game repo's
     tools/course.py hint_lines and write_hint_texts, kept in step). */
  const HINT_LINE = 70;
  const HINTS_PER_RULE = 25;
  const HINTS_INCLUDE = '#!include "hints.opy"\n';
  const HINT_TEXTS_INCLUDE = '#!include "hint-texts.opy"\n';
  // A hint's text as the game shows it: each of its lines' words, broken into lines of up to HINT_LINE characters, with
  // no blank lines (they make the text taller)
  function hintLines(text) {
    const lines = [];
    for (const line of String(text || "").split("\n")) {
      let row = "";
      for (const word of line.split(/\s+/).filter(Boolean)) {
        if (row && row.length + 1 + word.length > HINT_LINE) { lines.push(row); row = word; } else row = row ? `${row} ${word}` : word;
      }
      if (row) lines.push(row);
    }
    return lines;
  }
  // And back, from the lines in a code: one ends where it was typed to, unless the next line's first word wouldn't have fit on it
  const unbroken = (text) => text.split("\n").reduce((out, line, i, lines) => out + (lines[i - 1].length + 1 + line.split(" ")[0].length > HINT_LINE ? " " : "\n") + line);
  // The course's main file (its text) and its hint-texts.opy (or null for none), with these hints ([{ cp, text }]):
  // the main file includes it after hints.opy, or not at all without any
  function withHintTexts(mainText, mainName, hints) {
    const sorted = [...(hints || [])].sort((a, b) => a.cp - b.cp);
    const text = String(mainText).split(HINT_TEXTS_INCLUDE).join("");
    if (!sorted.length) return { main: text, file: null };
    const rules = [];
    for (let start = 0; start < sorted.length; start += HINTS_PER_RULE) {
      const block = sorted.slice(start, start + HINTS_PER_RULE);
      const to = (k) => (start === 0 ? `hintTexts[${k}] = ` : `hintTexts[${k}] = hintTexts[${k}].concat(`), end = start === 0 ? "" : ")";
      rules.push(`rule "Hint Texts (CPs ${block[0].cp}-${block[block.length - 1].cp})":\n` +
        (start === 0 ? "    # Written by tools/course.py from the course's Edit form on ballkour.com,\n" +
          "    # where its maker changes them. hintTexts[0]: the CPs with a text hint, and\n" +
          "    # hintTexts[1]: each one's text, its lines broken at 70 characters.\n" : "") +
        `    ${to(0)}[${block.map((h) => h.cp).join(", ")}]${end}\n` +
        `    ${to(1)}[\n${block.map((h) => `        "${hintLines(h.text).map((l) => opyString(l).slice(1, -1)).join("\\n")}",\n`).join("")}    ]${end}\n`);
    }
    return { main: text.replace(HINTS_INCLUDE, HINTS_INCLUDE + HINT_TEXTS_INCLUDE), file: `#!mainFile "${mainName}"\n\n\n${rules.join("\n\n")}` };
  }

  // Where each checkpoint is ([x, y, z], to 2 decimals, the last one's too), from a course's checkpoints.opy as the
  // game repo has it (its "cps = hintPack([...])": each checkpoint's location, abilities and orb, the last one's
  // location), or null when it has none. The page's Edit form keeps where each text hint's checkpoint is with it, so
  // a new layout can move it to the checkpoint at the same spot (see scMoveHints in index.html).
  function cpLocs(text) {
    const at = /^\s*cps = hintPack\(/m.exec(String(text || ""));
    if (!at) return null;
    const rest = text.slice(at.index + at[0].length);
    const end = rest.search(/^\s*\)\s*$/m);
    const num = "(-?\\d+(?:\\.\\d+)?)";
    const vects = [...(end < 0 ? rest : rest.slice(0, end)).matchAll(new RegExp(`vect\\(\\s*${num}\\s*,\\s*${num}\\s*,\\s*${num}\\s*\\)`, "g"))]
      .map((m) => [1, 2, 3].map((k) => Math.round(Number(m[k]) * 100) / 100));
    const lastCp = Math.floor((vects.length - 1) / 3);
    return lastCp < 1 ? null : Array.from({ length: lastCp + 1 }, (_, i) => vects[i * 3]);
  }
  // How many of each kind of object a course has, goal orbs included, as [ed.obj… key, count] in the course maker's Objects
  // page order (OBJECT_* in the game's src/declarations.opy; kinds 1–9 are gone), for the course maker and Submit your
  // course
  const OBJECT_KINDS = { 0: "ed.objAntiOrb", 10: "ed.objGrapple", 11: "ed.objAntiGrapple", 13: "ed.objFreewalkCloud" };
  function objectCounts(ex) {
    const counts = new Map([["ed.objGoalOrb", 0], ...Object.values(OBJECT_KINDS).map((k) => [k, 0])]);
    for (const cp of ex.cps) {
      counts.set("ed.objGoalOrb", counts.get("ed.objGoalOrb") + cp.orbs.length);
      for (const [kind] of cp.objects) if (OBJECT_KINDS[kind]) counts.set(OBJECT_KINDS[kind], counts.get(OBJECT_KINDS[kind]) + 1);
    }
    return [...counts];
  }

  /* ---------- Course data ----------
     A course as text to read, change by hand, copy, and paste back (ballkour.com/make-course's View or edit details): JSON,
     marked with "courseDataVersion", one checkpoint a line. courseData writes it from what parseExport or parseCode gives,
     readCourseData reads it back into the same, and exportLines writes that as one export's lines, so the text goes
     anywhere a log does (latestExport reads it): the course maker, Submit your course, and a course's Edit form, whose
     Worker keeps exports as lines. A checkpoint's keys past "at", "grapples", and "piledriver" are left out where they're
     the course's own, or the usual, and a key it doesn't know is an error, so a typo isn't lost without a word. Comments
     (// and slash-star) are skipped, and courseData writes a few, for what the words don't say. */
  const DATA_MARK = "courseDataVersion";
  const OLD_DATA_MARK = "ballkourCourse"; // its name until 2026-12-26, still read
  const HINTS_KEY = "hintEffects"; // the hints recorded in the game (the site's text hints are apart from these: see "Text hints in the text")
  const OLD_HINTS_KEY = "hints"; // its name until 2026-12-26, still read
  /* The text's format, not the course's version or the game's. In 1 (until 2026-12-30), still read, a checkpoint with no
     "grappleCooldown" has none. Since 2 it has USUAL_COOLDOWN, and none is 0 (see saidCooldown). */
  const DATA_VERSION = 2;
  // A new course's sizes and colors (checkpointsTemplate), for an export from before the colors
  const TEMPLATE_DEFAULTS = [2.5, 1, 2.5, 0, 16, 13];
  const SIZE_KEYS = ["ring", "goalOrb", "endRing"];
  const COLOR_KEYS = ["ring", "endRing", "lightShaft"];
  // "bot" is a boop-practice bot's spot, gone from the game (2026-12-20): course data from before then can have it, and
  // it's left out, like its bounce pads and shield bounces
  // "cp" is only there to read: a checkpoint's place in the list is its number, whatever it says (see numberCps)
  // "abilities" and "rules" are how its abilities, freewalk, and bhops were written until 2026-12-29, still read, like
  // its and the course's colors, and its objects' kinds, as numbers. So is "objects", from when all but the goal orbs
  // were in one list, each with its "kind" (see OBJECT_LISTS). And so are CP_RENAMES' old names.
  const CP_KEYS = ["cp", "at", "grapples", "grappleCooldown", "piledriver", "ringSize", "endRingSize", "endRingAt", "freewalk", "bhops", "colors", "goalOrbs", "antiOrbs", "grappleOrbs", "antiGrappleOrbs", "freewalkClouds", "hintText", "cooldown", "ring", "endRing", "landing", "objects", "abilities", "rules", "bot"];
  const DATA_KEYS = [DATA_MARK, "name", "author", "map", "mode", "controlPoint", "team", "courseId", "lobby", "defaultSizes", "defaultColors", "checkpoints", HINTS_KEY, "hintTexts", OLD_DATA_MARK, "course", OLD_HINTS_KEY, "point", "sizes", "colors"];
  const OLD_DATA_KEYS = [OLD_DATA_MARK, "course", OLD_HINTS_KEY, "point", "sizes", "colors"]; // not suggested either
  const DATA_UNMARKED = `The course data needs "${DATA_MARK}": ${DATA_VERSION}`;
  const OLD_CP_KEYS = ["cooldown", "ring", "endRing", "landing", "objects", "abilities", "rules", "bot"]; // not suggested when a key isn't one of them
  /* Names that didn't say what they're for, until 2026-12-30 (user), still read: [what it was, what it is now]. The
     course's own, then a checkpoint's. A lobby's "at" was "spot" too (readLobby). Only the text has the new ones: the
     code here, in the page, and in the Worker still calls them by the old ones. */
  const DATA_RENAMES = [["point", "controlPoint"], ["sizes", "defaultSizes"], ["colors", "defaultColors"]];
  const CP_RENAMES = [["cooldown", "grappleCooldown"], ["ring", "ringSize"], ["endRing", "endRingSize"], ["landing", "endRingAt"]];
  /* A checkpoint's abilities and rules in words, as the game has each as one number (ABILITY_ANY, ABILITY_COOLDOWN,
     CP_FREEWALK, CP_WALK, and CP_BHOPS in its src/declarations.opy): grapples + 8 for each second of cooldown, and
     freewalk + 8 * ((bhops + 7) % 8), where 7 grapples or bhops is any number. Both give null for a number the words
     can't say, which then stays a number. */
  const UNLIMITED = "Unlimited";
  const MOST_COUNT = 5, MOST_COOLDOWN = 5;
  // The cooldown a checkpoint has when its text doesn't say (user, 2026-12-30), the same as a new one's in the course maker
  // (NEW_CP_COOLDOWN in the game's src/engine/course-maker/course-maker.opy). With 0 grapples too, so it's
  // there once the course maker gives the checkpoint one (it said 0 s; user, 2026-12-30). 0 is always none, and always said.
  const USUAL_COOLDOWN = 5;
  const FREEWALKS = { Off: 0, "Grapple/Fireball": 2, On: 4, Fireball: 6 };
  const countWord = (n) => (n === 7 ? UNLIMITED : n <= MOST_COUNT ? n : null);
  function abilityWords(grapples, piledriver) {
    const count = countWord(grapples % 8), cooldown = Math.floor(grapples / 8);
    if (!Number.isInteger(grapples) || grapples < 0 || count === null || cooldown > MOST_COOLDOWN || (piledriver !== 0 && piledriver !== 1)) return null;
    return { grapples: count, ...(cooldown !== USUAL_COOLDOWN ? { grappleCooldown: cooldown } : {}), piledriver: piledriver === 1 };
  }
  // What's usual, no freewalk and 1 bhop, is left out
  function ruleWords(rules) {
    if (!Number.isInteger(rules) || rules < 0 || rules >= 64) return null;
    const freewalk = Object.keys(FREEWALKS).find((k) => FREEWALKS[k] === rules % 8), bhops = countWord((Math.floor(rules / 8) + 1) % 8);
    if (!freewalk || bhops === null) return null;
    return { ...(freewalk !== "Off" ? { freewalk } : {}), ...(bhops !== 1 ? { bhops } : {}) };
  }
  // The game's colors by number (ringColors in its src/engine/checkpoints.opy). A light shaft has no Rainbow: that
  // number is None for it (RING_NONE).
  const COLOR_WORDS = ["White", "Yellow", "Lime Green", "Green", "Turquoise", "Aqua", "Sky Blue", "Blue", "Violet", "Purple", "Rose", "Red", "Orange", "Gray", "Black", "Rainbow", "Color Cycle"];
  const colorWords = (part) => (part === "lightShaft" ? COLOR_WORDS.map((c) => (c === "Rainbow" ? "None" : c)) : COLOR_WORDS);
  // A checkpoint's own colors (each one's number + 1, or 0 for the course's) as { ring: "Red" }, only the ones it has, or
  // null when there's one with no name, or the finish has more than its ring's
  function ownColorWords(colors) {
    const own = colors.map((c, i) => [COLOR_KEYS[i], c && colorWords(COLOR_KEYS[i])[c - 1]]).filter(([, c]) => c !== 0);
    return own.some(([k, c]) => !k || !c || (colors.length < 3 && k !== "ring")) ? null : Object.fromEntries(own);
  }
  // An object's kind by its number (OBJECT_* in the game's src/declarations.opy), the ones there still are
  const KIND_WORDS = { 0: "Anti-Orb", 10: "Grapple Orb", 11: "Anti-Grapple Orb", 13: "Freewalk Cloud" };
  // Each kind's own list at a checkpoint, like its goalOrbs (user, 2026-12-29). One that's gone, with no word, stays in
  // "objects".
  const OBJECT_LISTS = { antiOrbs: 0, grappleOrbs: 10, antiGrappleOrbs: 11, freewalkClouds: 13 };
  // An object's kind as the text says it, by name in any case or by number → its number, or null for neither
  const kindNumber = (v) => {
    if (Number.isInteger(v)) return v >= 0 && v < OBJECT_CODE_KINDS ? v : null;
    const n = typeof v === "string" && Object.keys(KIND_WORDS).find((k) => KIND_WORDS[k].toLowerCase() === v.trim().toLowerCase());
    return n ? Number(n) : null;
  };
  // What the words can't say on their own. Short lines, as the box doesn't wrap. SITE_NOTES in course-maker/course-log.js
  // has all of these too.
  const COLOR_NOTES = [
    "Colors: White, Yellow, Lime Green, Green, Turquoise, Aqua, Sky Blue, Blue,",
    "Violet, Purple, Rose, Red, Orange, Gray, Black, Rainbow, or Color Cycle,",
    "and None in place of Rainbow for lightShaft",
  ];
  const ABILITY_NOTES = [
    "grapples: 0 to 5, or \"Unlimited\"",
    "grappleCooldown: seconds between grapples, 0 to 5, left out for 5",
    "piledriver: true for on, false for off",
  ];
  const RULE_NOTES = [
    "freewalk: when touching the ground isn't a missed checkpoint, left out for never",
    "  \"Grapple/Fireball\": while grappling or at fireball speed",
    "  \"Fireball\": only at fireball speed",
    "  \"On\": always",
    "bhops: 0 to 5, or \"Unlimited\", left out for 1",
  ];
  const OWN_COLOR_NOTES = ["colors: its own ring, endRing, and lightShaft, each left out for the course's"];
  const OBJECT_NOTES = [
    "goalOrbs, antiOrbs, grappleOrbs, antiGrappleOrbs, and freewalkClouds: where each one",
    "  is and its size, which a goal orb of the course's size leaves out",
  ];
  const MOVED_NOTE = "so after adding, moving, or taking out one, the numbers put themselves right";
  const HINT_NOTE = "hintText: its text hint, shown while hints are on, left out for none";
  // What they said until 2026-12-29, and what they say now (see numberCps)
  const OLD_NOTES = [
    // Until 2026-12-30
    [["grappleCooldown: seconds between grapples, 1 to 5, left out for none"], [ABILITY_NOTES[1]]],
    [["cooldown: seconds between grapples, 1 to 5, left out for none"], [ABILITY_NOTES[1]]],
    // From when each checkpoint was on one line
    [["  so after adding, moving, or taking out a line, the numbers put themselves right"], [`  ${MOVED_NOTE}`]],
    [["Colors: 0 White, 1 Yellow, 2 Lime Green, 3 Green, 4 Turquoise, 5 Aqua,",
      "6 Sky Blue, 7 Blue, 8 Violet, 9 Purple, 10 Rose, 11 Red, 12 Orange,",
      "13 Gray, 14 Black, 15 Rainbow (no light shaft for lightShaft), 16 Color Cycle"], COLOR_NOTES],
    [["colors: [ring, endRing, lightShaft], each a color's number above + 1,",
      "  or 0 for the course's (White is 1, Yellow is 2)"], OWN_COLOR_NOTES],
    [["objects' kind: 0 Anti-Orb, 10 Grapple Orb, 11 Anti-Grapple Orb, 13 Freewalk Cloud"], OBJECT_NOTES],
    [["objects' kind: \"Anti-Orb\", \"Grapple Orb\", \"Anti-Grapple Orb\", or \"Freewalk Cloud\""], OBJECT_NOTES],
    [["abilities: [grapples, piledriver]",
      "  grapples: 0 to 5, or 7 for unlimited, + 8 for each second of cooldown (up to 5)",
      "  piledriver: 1 on, 0 off"], ABILITY_NOTES],
    [["rules: freewalk + bhops, left out for no freewalk and 1 bhop",
      "  freewalk, when touching the ground isn't a missed checkpoint: 0 never (Off),",
      "    2 while grappling or at fireball speed (Grapple/Fireball), 4 always (On),",
      "    6 only at fireball speed (Fireball)",
      "  bhops: 0 for 1, 8 for 2, 16 for 3, 24 for 4, 32 for 5, 48 for unlimited, 56 for none",
      "  So 2 is Grapple/Fireball with 1 bhop, and 10 (2 + 8) is the same with 2 bhops"], RULE_NOTES],
  ];
  const CP_NOTES = [
    "cp: the checkpoint's number, to find it by. Its place in the list is what counts,",
    `  ${MOVED_NOTE}`,
    ...ABILITY_NOTES,
    ...OWN_COLOR_NOTES,
    ...RULE_NOTES,
    ...OBJECT_NOTES,
    HINT_NOTE,
  ];
  const notes = (lines) => lines.map((l) => `  // ${l}\n`).join("");
  // The text without its comments, each a space for every character, so JSON.parse's errors still say the right place.
  // Text in quotes is matched first, so a // in a name stays.
  const withoutNotes = (text) => String(text).replace(/"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : m.replace(/[^\r\n]/g, " ")));
  // By its mark, or by its checkpoints when that's missing, for its mistake to be said
  const isCourseData = (text) => /^\s*\{/.test(String(text)) && ([DATA_MARK, OLD_DATA_MARK].some((k) => String(text).includes(`"${k}"`)) || /"checkpoints"\s*:/.test(String(text)));
  // A value on one line, with a space after each comma and colon
  const inline = (v) => (Array.isArray(v) ? `[${v.map(inline).join(", ")}]`
    : v && typeof v === "object" ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(", ")} }`
    : JSON.stringify(v));
  // A list with each thing in it on its own line, or on the same one when there's only one. pad: the spaces its line starts with
  const stacked = (list, pad) => (Array.isArray(list) && list.length > 1 ? `[\n${list.map((v) => `${pad}  ${inline(v)}`).join(",\n")}\n${pad}]` : inline(list));
  // Which of a checkpoint's settings share a line. Its objects come after them, a list for each kind, one to a line.
  const CP_LINES = [["cp", "at"], ["grapples", "grappleCooldown", "abilities"], ["piledriver"], ["ringSize", "endRingSize"], ["endRingAt"], ["freewalk", "bhops", "rules"], ["colors"]];
  // Until later on 2026-12-29, piledriver and endRingAt were at the end of the line before theirs (see withBlocks)
  const OLD_CP_LINES = [["cp", "at"], ["grapples", "grappleCooldown", "piledriver", "abilities"], ["ringSize", "endRingSize", "endRingAt"], ["freewalk", "bhops", "rules"], ["colors"]];
  const CP_LISTS = ["goalOrbs", ...Object.keys(OBJECT_LISTS), "objects"];
  /* A checkpoint, or a recorded hint, over a few short lines (user, 2026-12-29: until then each was on one line, of up
     to 550 characters for a checkpoint). A hint has a line for each part of it. */
  const block = (lines, pad) => `{\n${lines.map((l) => `${pad}  ${l}`).join(",\n")}\n${pad}}`;
  const pairs = (row, keys) => keys.filter((k) => row[k] !== undefined).map((k) => `${JSON.stringify(k)}: ${inline(row[k])}`).join(", ");
  function cpBlock(row, pad, lines = CP_LINES) {
    const known = [...lines.flat(), ...CP_LISTS, "hintText"];
    // Its text hint is last
    return block([...lines.map((keys) => pairs(row, keys)), pairs(row, Object.keys(row).filter((k) => !known.includes(k))),
      ...CP_LISTS.map((k) => (row[k] === undefined ? "" : `${JSON.stringify(k)}: ${stacked(row[k], `${pad}  `)}`)), pairs(row, ["hintText"])].filter(Boolean), pad);
  }
  const oldCpBlock = (row, pad) => cpBlock(row, pad, OLD_CP_LINES);
  const hintBlock = (row, pad) => block(Object.keys(row).map((k) => pairs(row, [k])).filter(Boolean), pad);
  /* A lobby as the text says it: "Default" for the usual one, and for its spot when only the way it looks was changed
     (null until 2026-12-29, still read, in any case: user). lobby: { spot, angle, tilt }, null, or already in words.
     Its spot is "at" in the text, like every other place there. */
  const DEFAULT_WORD = "Default";
  const isDefault = (v) => v === undefined || v === null || (typeof v === "string" && v.trim().toLowerCase() === DEFAULT_WORD.toLowerCase());
  function lobbyWords(lobby) {
    if (isDefault(lobby)) return DEFAULT_WORD;
    // What isn't one, or has both names, stays, for readLobby to say so
    if (typeof lobby !== "object" || Array.isArray(lobby) || (lobby.spot !== undefined && lobby.at !== undefined)) return lobby;
    const { spot, at = spot, ...rest } = lobby;
    return { at: isDefault(at) ? DEFAULT_WORD : at, ...rest };
  }
  // And back, for course data's lobby and a form's details' own: { spot, angle, tilt }, null for the usual one, or an
  // Error("data") whose detail says what's wrong
  function readLobby(v) {
    const wrong = (what) => { throw Object.assign(new Error("data"), { detail: what }); };
    const isNum = (n) => typeof n === "number" && Number.isFinite(n);
    if (isDefault(v)) return null;
    if (typeof v !== "object" || Array.isArray(v)) wrong('"lobby" should be "Default", or like { "at": [1.5, 20, -3], "angle": 90, "tilt": 0 }');
    const extra = extraKey(v, '"lobby" has', ["at", "angle", "tilt", "spot"], ["spot"]);
    if (extra) wrong(extra);
    if (v.spot !== undefined && v.at !== undefined) wrong('"lobby" has both "spot" and "at", which say the same thing');
    const key = v.spot === undefined ? "at" : "spot", at = v[key], { angle, tilt } = { angle: v.angle ?? 0, tilt: v.tilt ?? 0 };
    if (!isDefault(at) && !(Array.isArray(at) && at.length === 3 && at.every(isNum))) wrong(`"lobby" "${key}" should be 3 numbers, like [1.5, 20, -3]`);
    for (const [k, n] of Object.entries({ angle, tilt })) if (!isNum(n)) wrong(`"lobby" "${k}" should be a number`);
    return { spot: isDefault(at) ? null : at, angle, tilt };
  }
  /* A form's details' "course": its number, or "Unpublished" for one that isn't on the site yet (null until 2026-12-29,
     still read, in any case: user) */
  const UNPUBLISHED = "Unpublished";
  const isUnpublished = (v) => v === null || (typeof v === "string" && v.trim().toLowerCase() === UNPUBLISHED.toLowerCase());
  const courseWord = (n) => (Number.isInteger(n) && n >= 0 ? n : UNPUBLISHED);
  function courseData(ex) {
    const d = (i) => (typeof ex.defaults[i] === "number" ? ex.defaults[i] : TEMPLATE_DEFAULTS[i]);
    const last = ex.cps.length - 1;
    const cps = ex.cps.map((cp, i) => {
      const row = { cp: i, at: cp.loc };
      if (cp.abilities && (i < last || !sameVect(cp.abilities, LAST_ABILITIES))) Object.assign(row, abilityWords(cp.abilities[0], cp.abilities[2]) || { abilities: [cp.abilities[0], cp.abilities[2]] });
      if (cp.size !== null && cp.size !== undefined) row.ringSize = cp.size;
      if (cp.endSize !== null && cp.endSize !== undefined) row.endRingSize = cp.endSize;
      if (cp.landing) row.endRingAt = cp.landing;
      if (cp.rules) Object.assign(row, ruleWords(cp.rules) || { rules: cp.rules });
      if ((cp.colors || []).some((c) => c)) row.colors = ownColorWords(cp.colors) || cp.colors;
      if ((cp.orbs || []).length) row.goalOrbs = cp.orbs.map(([at, size]) => (size ? { at, size } : { at }));
      for (const [key, kind] of Object.entries(OBJECT_LISTS)) {
        const some = (cp.objects || []).filter((o) => o[0] === kind);
        if (some.length) row[key] = some.map(([, size, at]) => ({ at, size }));
      }
      const others = (cp.objects || []).filter(([kind]) => !KIND_WORDS[kind]);
      if (others.length) row.objects = others.map(([kind, size, at]) => ({ kind, size, at }));
      return row;
    });
    const head = {
      [DATA_MARK]: DATA_VERSION,
      name: ex.name || "New Course",
      author: ex.author || "",
      map: ex.map || "",
      ...(ex.mode ? { mode: ex.mode } : {}), // right under its map (user, 2026-12-30)
      controlPoint: ex.point || 0,
      team: ex.team || 1,
      ...(ex.courseId >= 0 ? { courseId: ex.courseId } : {}),
      lobby: lobbyWords(ex.lobby),
      defaultSizes: Object.fromEntries(SIZE_KEYS.map((k, i) => [k, d(i)])),
      defaultColors: Object.fromEntries(COLOR_KEYS.map((k, i) => [k, colorWords(k)[d(3 + i)] || d(3 + i)])),
    };
    const hints = ex.hints.map(([cp, points, times, actions, anchors]) => ({ cp, points, times, actions, anchors }));
    const list = (rows, put) => (rows.length ? `[\n${rows.map((r) => `    ${put(r, "    ")}`).join(",\n")}\n  ]` : "[]");
    return "{\n" + Object.entries(head).map(([k, v]) => `${k === "defaultColors" ? notes(COLOR_NOTES) : ""}  ${JSON.stringify(k)}: ${inline(v)},\n`).join("") +
      `${notes(CP_NOTES)}  "checkpoints": ${list(cps, cpBlock)},\n  "${HINTS_KEY}": ${list(hints, hintBlock)}\n}\n`;
  }

  // Where a key's value is in the text's outermost { } (course data, or a course form's copied details): [from, to], or
  // null when it isn't there. Without its comments, everything in the text is still in the same place.
  function valueAt(text, key) {
    const clean = withoutNotes(text);
    let depth = 0, from = -1, found = null;
    for (const m of clean.matchAll(/"(?:\\.|[^"\\\n])*"|[{}[\]]/g)) {
      if (m[0] === "{" || m[0] === "[") depth++;
      else if (m[0] === "}" || m[0] === "]") {
        if (--depth === 1 && from >= 0) { found = [from, m.index + 1]; from = -1; }
      } else if (depth === 1 && m[0] === JSON.stringify(key)) {
        const at = m.index + m[0].length, value = /^(\s*:\s*)([{[]|"(?:\\.|[^"\\\n])*"|[^\s,}]+)/.exec(clean.slice(at));
        if (!value) continue;
        const start = at + value[1].length;
        if (/^[{[]/.test(value[2])) from = start; else found = [start, start + value[2].length];
      }
    }
    return found;
  }
  // The text with a key of its outermost { } by its name now, unless that's there too, the rest as it's written
  function renamed(text, was, now) {
    const at = !valueAt(text, now) && valueAt(text, was);
    if (!at) return text;
    const from = withoutNotes(text).lastIndexOf(JSON.stringify(was), at[0] - 1);
    return text.slice(0, from) + JSON.stringify(now) + text.slice(from + was.length + 2);
  }
  // Course data with another lobby, or team (1 or 2), or a form's details with other makers, the rest as it's written
  function dataWith(text, key, value) {
    const at = valueAt(text, key), put = key === "makers" ? stacked(value, "  ") : inline(value);
    if (at) return text.slice(0, at[0]) + put + text.slice(at[1]);
    const open = withoutNotes(text).indexOf("{") + 1;
    return `${text.slice(0, open)}\n  "${key}": ${put},${text.slice(open)}`;
  }
  const dataWithLobby = (text, lobby) => dataWith(text, "lobby", lobbyWords(lobby));
  const dataWithTeam = (text, team) => dataWith(text, "team", team);
  /* The course data's own "author", which a form's details leave out, as their makers say it (user, 2026-12-27: the names
     were in there twice). It's put back as the text is read, where courseData writes it: before whatever comes after
     the name, so taking it out again leaves the text, comments and all, as it was. */
  const dataWithAuthor = (text, author) => (valueAt(text, "author") ? dataWith(text, "author", author) : dataAfter(text, "author", author, ["name", DATA_MARK, OLD_DATA_MARK]));
  // Course data with a key it hasn't, after the first of these others it has
  function dataAfter(text, key, value, others) {
    const clean = withoutNotes(text), at = others.map((k) => valueAt(text, k)).find(Boolean);
    const gap = at && /^\s*,\s*(?=")/.exec(clean.slice(at[1]));
    if (!gap) return dataWith(text, key, value);
    const next = at[1] + gap[0].length, line = /(?:^|\n)([ \t]*)$/.exec(text.slice(0, next));
    return `${text.slice(0, next)}${JSON.stringify(key)}: ${inline(value)},${line ? `${text.includes("\r\n") ? "\r\n" : "\n"}${line[1]}` : " "}${text.slice(next)}`;
  }
  /* What a course is called and who made it are in a form's details themselves, so their course data has neither. Its map
     is only in the course data, with the mode, team, and control point, which are the map's (user, 2026-12-30). bareData
     takes out all three, as the form has its own, wholeData puts in the ones it hasn't, where courseData writes them, and
     dataWithMap and withoutMap only the map. */
  const bareData = (text) => ["name", "author", "map"].reduce(withoutKey, text);
  function wholeData(text, { name = "", author = "", map = "" }) {
    const before = [OLD_DATA_MARK, DATA_MARK];
    for (const [key, value] of [["name", name], ["author", author], ["map", map]]) {
      if (!valueAt(text, key)) text = dataAfter(text, key, value, [...before].reverse());
      before.push(key);
    }
    return text;
  }
  const dataWithMap = (text, map) => (valueAt(text, "map") ? dataWith(text, "map", map) : dataAfter(text, "map", map, ["author", "name", DATA_MARK, OLD_DATA_MARK]));
  const withoutMap = (text) => withoutKey(text, "map");
  const withoutAuthor = (text) => withoutKey(text, "author");
  // Course data with its mode right under its map, or where its map goes when it has none, as courseData writes it since
  // 2026-12-30 (it was under the team). With a comment on its line or the one above, it stays there with it.
  function modeByMap(text) {
    const at = valueAt(text, "mode"), over = ["map", "author", "name", DATA_MARK, OLD_DATA_MARK], clean = withoutNotes(text);
    const above = at && over.map((k) => valueAt(text, k)).find(Boolean);
    if (!above || at[0] < above[1] || /^\s*,\s*"mode"\s*:\s*$/.test(clean.slice(above[1], at[0]))) return text;
    const line = text.lastIndexOf("\n", at[0]), from = line < 0 ? 0 : text.lastIndexOf("\n", line - 1) + 1, to = text.indexOf("\n", at[1]), near = (t) => t.slice(from, to < 0 ? t.length : to);
    if (near(text) !== near(clean)) return text;
    return dataAfter(withoutKey(text, "mode"), "mode", JSON.parse(clean.slice(...at)), over);
  }
  function withoutKey(text, key) {
    const at = valueAt(text, key);
    if (!at) return text;
    const clean = withoutNotes(text), from = clean.lastIndexOf(JSON.stringify(key), at[0]), comma = /^\s*,/.exec(clean.slice(at[1]));
    if (comma) {
      // A comment before its comma stays
      const to = at[1] + comma[0].length;
      return text.slice(0, from) + text.slice(at[1], to - 1).trimStart() + text.slice(to).trimStart();
    }
    // The last one there: the comma before it goes
    const before = clean.slice(0, from).trimEnd().length - 1;
    return clean[before] === "," ? text.slice(0, before) + text.slice(before + 1, from).trimEnd() + text.slice(at[1]) : text.slice(0, from) + text.slice(at[1]);
  }
  /* A course form's Copy details (index.html), whole: { detailsVersion, name, makers (a name each, or { id, name } for
     one tagged), lobby, …, courseData }, the course data being one part of it, with its map (its English name). Until
     2026-12-27 it had "author" too, as the course says it, with only the tagged ones in makers, and its course data had
     its own. Until 2026-12-29 map was here, as its settings key, the course data had the name and map as well, and its text
     hints were in "hintTexts" here, after the course data. Then the map was only here, by its name, until 2026-12-30, as
     it still is when there's no course data yet. All of them are read. */
  const isDetails = (text) => /^\s*\{/.test(String(text)) && ["detailsVersion", "ballkourDetails"].some((k) => String(text).includes(`"${k}"`));
  // The first key in what's read (v) that isn't one of these, said, or "". A blank one ("") counts, or what's under it
  // would be lost without a word (user, 2026-12-29).
  function extraKey(v, where, keys, old = []) { // old: keys still read, but not suggested
    const extra = Object.keys(v).find((k) => !keys.includes(k));
    return extra === undefined ? "" : `${where} "${extra}", which isn't one of ${keys.filter((k) => !old.includes(k)).map((k) => `"${k}"`).join(", ")}`;
  }
  /* What's wrong with a form's details (d, read) themselves, or "" for nothing, or for only course data. Their mark comes
     first: without it, they'd be taken for course data, as that's in them with a mark of its own, which is fine but
     would get the blame (user, 2026-12-29). So do a key that isn't one of theirs, as nothing else would say it's left out, and
     their course data's own mark and keys, as it isn't always read on its own (a course that's only been started). */
  const HOW_HARD = ["easy", "medium", "hard", "expert"];
  function detailsWrong(d) {
    const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v), unmarked = (v) => v[DATA_MARK] === undefined && v[OLD_DATA_MARK] === undefined;
    if (!isObj(d)) return "";
    const mark = d.detailsVersion ?? d.ballkourDetails;
    if (mark === undefined) return unmarked(d) && d.courseData !== undefined ? 'The details need "detailsVersion": 1' : "";
    if (mark !== 1) return '"detailsVersion" should be 1';
    const extra = extraKey(d, "The details have", [...DETAILS_ORDER, "ballkourDetails", "author"], ["ballkourDetails", "author"]);
    if (extra) return extra;
    if (d.course !== undefined && !isUnpublished(d.course) && !(Number.isInteger(d.course) && d.course >= 0)) return `"course" should be a course's number, or "${UNPUBLISHED}"`;
    const text = ["name", "author", "map", "difficulty", "description", "video"].find((k) => typeof (d[k] ?? "") !== "string");
    if (text) return `"${text}" should be text in quotes`;
    const [from, to, more] = (d.difficulty || "easy").split("-").map((k) => HOW_HARD.indexOf(k)); // as the page's difficultyOk
    if (from < 0 || more !== undefined || (to !== undefined && to <= from)) return `"difficulty" should be ${HOW_HARD.map((k) => `"${k}"`).join(", ")}, or from one to a harder one, like "easy-hard"`;
    const isMaker = (m) => typeof m === "string" || (isObj(m) && typeof m.id === "string" && typeof m.name === "string");
    if (!(Array.isArray(d.makers ?? []) && (d.makers ?? []).every(isMaker))) return '"makers" should be a list, like ["Someone", { "id": "#…", "name": "Someone tagged" }]';
    if (!isObj(d.courseData)) return "";
    return unmarked(d.courseData) ? DATA_UNMARKED : extraKey(d.courseData, "The course has", DATA_KEYS, OLD_DATA_KEYS);
  }
  // Where the course data is in the text, all of it or a part of a form's details, or null when there's none (or it's in quotes)
  function dataAt(text) {
    if (!isDetails(text)) return isCourseData(text) ? [0, text.length] : null;
    const at = valueAt(text, "courseData");
    return at && text[at[0]] === "{" ? at : null;
  }
  // The text with its course data changed (change: course data → course data), the rest as it's written
  function withData(text, change) {
    const at = dataAt(text);
    return at ? text.slice(0, at[0]) + change(text.slice(...at)) + text.slice(at[1]) : text;
  }
  // A form's details with another value for one of their own keys, a new one going where a form writes it
  const DETAILS_ORDER = ["detailsVersion", "course", "name", "makers", "map", "difficulty", "description", "video", "lobby", "courseData", "hintTexts"];
  function detailsWith(text, key, value) {
    if (valueAt(text, key)) return dataWith(text, key, value);
    const from = DETAILS_ORDER.indexOf(key), put = `${JSON.stringify(key)}: ${inline(value)}`;
    const next = DETAILS_ORDER.slice(from + 1).find((k) => valueAt(text, k)), last = DETAILS_ORDER.slice(0, from).reverse().find((k) => valueAt(text, k));
    if (next) {
      const at = withoutNotes(text).lastIndexOf(JSON.stringify(next), valueAt(text, next)[0] - 1);
      return `${text.slice(0, at)}${put},\n  ${text.slice(at)}`;
    }
    if (!last) return dataWith(text, key, value);
    const end = valueAt(text, last)[1];
    return `${text.slice(0, end)},\n  ${put}${text.slice(end)}`;
  }
  /* ---------- Text hints in the text ----------
     A course's text hints ([{ cp, text }], see withHintTexts) in its course data, whether that's in a form's details or on its
     own. Each is in its checkpoint, as "hintText", its last line (user, 2026-12-29: to see them together), so it goes
     along when the checkpoint's moved, copied, or taken out. One with no checkpoint to be in (none yet, one the course
     hasn't got, its finish, or one that already has a hint) is in "hintTexts", a list between the course data's checkpoints and hintEffects.
     Until then all of them were in a list like that in the form's details, which is still read, and still where they are
     when there's no course data to put them in. The game's log and the course readCourseData gives have none of them (a code to play does: textHintsOf):
     the page keeps them apart (detailsHints), takes them out of the text to read or compare the layout (takeHints), and
     puts them back in (putHints). */
  const HINTS_MOST = 100, HINT_MOST = 200; // as in cloudflare/worker.js
  // The ones in course data that's read (data), and in a form's details around it (list: their own hintTexts), by
  // checkpoint, those with none yet (cp: null) last, or null when neither says anything about them. An Error("data") says
  // what's wrong with one, as readCourseData's do.
  function hintsIn(data, list) {
    const wrong = (what) => { throw Object.assign(new Error("data"), { detail: what }); };
    const long = (text) => typeof text === "string" && text.length > HINT_MOST;
    const cps = data && Array.isArray(data.checkpoints) ? data.checkpoints : [], out = [];
    let any = false;
    cps.forEach((row, cp) => {
      const text = row && typeof row === "object" ? row.hintText : undefined;
      if (text === undefined) return;
      if (cp === cps.length - 1) wrong(`Checkpoint ${cp} is the finish, which has no "hintText"`);
      if (typeof text !== "string") wrong(`Checkpoint ${cp}'s "hintText" should be text in quotes`);
      if (long(text)) wrong(`Checkpoint ${cp}'s "hintText" should be up to ${HINT_MOST} characters`);
      any = true;
      out.push({ cp, text });
    });
    for (const more of [data && data.hintTexts, list]) {
      if (more === undefined || more === null) continue;
      const isCp = (cp) => cp === undefined || cp === null || Number.isInteger(cp);
      if (!Array.isArray(more) || !more.every((h) => h && typeof h.text === "string" && isCp(h.cp) && Object.keys(h).every((k) => k === "cp" || k === "text"))) wrong('"hintTexts" should be a list, like [{ "cp": 0, "text": "Jump" }]');
      const at = more.findIndex((h) => long(h.text));
      if (at >= 0) wrong(`Text hint ${at}'s "text" should be up to ${HINT_MOST} characters`);
      any = true;
      out.push(...more.map((h) => ({ cp: h.cp ?? null, text: h.text })));
    }
    if (out.length > HINTS_MOST) wrong(`There should be up to ${HINTS_MOST} text hints`);
    const at = (h) => h.cp ?? Infinity;
    return any ? out.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b))) : null;
  }
  // The text read, with where its text hints can be: { d (all of it), data (its course data, or null) }, or null when it can't be
  function hintPlaces(text) {
    let d;
    try { d = JSON.parse(withoutNotes(text)); } catch (e) { return null; }
    if (!d || typeof d !== "object") return null;
    const data = isDetails(text) ? d.courseData : d;
    return { d, data: data && typeof data === "object" && !Array.isArray(data) ? data : null };
  }
  // A form's details' text hints, or course data's, as hintsIn gives them
  function detailsHints(text) {
    const at = hintPlaces(text);
    return at && hintsIn(at.data, isDetails(text) ? at.d.hintTexts : undefined);
  }
  // The text with none of them in it, the rest as it's written
  function takeHints(text) {
    const at = hintPlaces(text);
    if (!at) return text;
    if (isDetails(text)) text = withoutKey(text, "hintTexts");
    if (!at.data) return text;
    const take = (data) => (at.data.checkpoints.some((row) => row && row.hintText !== undefined) ? withRows(data, "checkpoints", (row) => withoutKey(row, "hintText")) : data);
    return withData(text, (data) => (Array.isArray(at.data.checkpoints) ? take : (x) => x)(withoutKey(data, "hintTexts")));
  }
  // A checkpoint's text with its text hint, as its last line. Taking it out again leaves the text as it was, a comment
  // after the line before it included.
  function rowWithHint(row, hint) {
    const clean = withoutNotes(row), end = clean.lastIndexOf("}"), last = clean.slice(0, end).trimEnd().length;
    const after = row.slice(last, end).trimEnd(), [, pad] = /\n([ \t]*)"/.exec(clean) || [];
    return `${row.slice(0, last)},${after}${pad === undefined ? (row.includes("\n") ? "\n" : " ") : `\n${pad}`}"hintText": ${inline(hint)}${row.slice(last + after.length)}`;
  }
  // Course data with this as its list of the ones with no checkpoint to be in, between its checkpoints and hintEffects
  function dataWithHints(text, list) {
    if (!valueAt(text, "hintTexts")) {
      const last = valueAt(text, "checkpoints"), clean = withoutNotes(text);
      if (!last || /^\s*,\s*"/.test(clean.slice(last[1]))) text = dataAfter(text, "hintTexts", [], ["checkpoints"]);
      else {
        const [pad] = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", clean.lastIndexOf('"checkpoints"', last[0])) + 1));
        text = `${text.slice(0, last[1])},${text.includes("\n") ? `\n${pad}` : " "}"hintTexts": []${text.slice(last[1])}`;
      }
    }
    const [from, to] = valueAt(text, "hintTexts"), [pad] = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", from) + 1));
    return text.slice(0, from) + stacked(list, pad) + text.slice(to);
  }
  // The text, which has none, with these. always: with an empty list when there are none, to see where they go
  function putHints(text, hints, always = false) {
    const at = hintPlaces(text), rows = at && at.data && at.data.checkpoints, own = new Map(), left = [];
    if (!at) return text;
    const can = isRows(rows) ? rows.length - 1 : 0;
    for (const h of hints) if (Number.isInteger(h.cp) && h.cp >= 0 && h.cp < can && !own.has(h.cp)) own.set(h.cp, h.text); else left.push(h);
    const list = left.length || (always && !hints.length);
    if (!at.data) {
      if (!list || !isDetails(text)) return text;
      const [from, to] = valueAt(text = detailsWith(text, "hintTexts", []), "hintTexts");
      return text.slice(0, from) + stacked(left, "  ") + text.slice(to);
    }
    return withData(text, (data) => {
      if (own.size) data = withRows(data, "checkpoints", (row, i) => (own.has(i) ? rowWithHint(row, own.get(i)) : row));
      return list ? dataWithHints(data, left) : data;
    });
  }
  // The text with the ones in a list in their checkpoints instead, where they can be. The rest stays as it's written, and
  // so does text with something wrong in them, or with nowhere else for them.
  function placeHints(text) {
    const at = hintPlaces(text);
    if (!at || !at.data) return text;
    const own = isDetails(text) ? at.d.hintTexts : undefined, rows = at.data.checkpoints;
    let hints;
    try { hints = hintsIn(at.data, own); } catch (e) { return text; }
    const inCp = (h) => h.cp !== null && h.cp >= 0 && h.cp < rows.length - 1 && rows[h.cp].hintText === undefined;
    const list = at.data.hintTexts;
    if (own === undefined && (!list || !isRows(rows) || (list.length ? !list.some((h) => inCp({ cp: h.cp ?? null })) : !hints.length))) return text;
    return putHints(takeHints(text), hints, true);
  }
  // Whether a map's settings key ("volskaya") and its English name ("Volskaya Industries") are for the same one
  const plainMap = (map) => map.replace(/^blizzWorld/, "blizzardWorld").replace(/^volskaya$/, "volskayaIndustries").replace(/Lny$/, "LunarNewYear")
    .normalize("NFD").replace(/[^a-z0-9]/gi, "").toLowerCase();
  // A form's details with the name only as their own, and the map only in their course data, wherever they were. The
  // details' own win. Their map can be the settings key of another one, whose name isn't known here, and then both stay.
  function saidOnce(text) {
    if (!isDetails(text) || !dataAt(text)) return text;
    let d;
    try { d = JSON.parse(withoutNotes(text)); } catch (e) { return text; }
    const said = (v) => (typeof v === "string" ? v.trim() : ""), its = d.courseData;
    if (typeof its.name === "string") {
      text = withData(text, (data) => withoutKey(data, "name"));
      if (d.name === undefined || (said(its.name) && !said(d.name))) text = detailsWith(text, "name", said(its.name));
    }
    const own = said(d.map), map = said(its.map);
    if (typeof d.map !== "string" || (own && map && plainMap(own) !== plainMap(map))) return text;
    return withData(withoutMap(text), (data) => (map ? data : dataWithMap(data, own)));
  }
  // Names as a course's Made by says them ("A", "A & B", "A, B, & C"), and back
  const joinNames = (names) => (names.length < 3 ? names.join(" & ") : `${names.slice(0, -1).join(", ")}, & ${names[names.length - 1]}`);
  const splitNames = (text) => String(text).split(/\s*,\s*(?:&\s*)?|\s+&\s+/).map((n) => n.trim()).filter(Boolean);
  const makerName = (m) => String((m && typeof m === "object" ? m.name : m) || "").trim();
  // Who made it in a form's details (d, read), as the course says it: "" for nobody (left out, to stay
  // anonymous), or null when they don't say
  function detailsAuthor(d) {
    const makers = Array.isArray(d.makers) ? d.makers : [];
    if (d.author === undefined && !Array.isArray(d.makers)) return null;
    if (typeof d.author === "string" && !makers.some((m) => typeof m === "string")) return d.author.trim();
    return joinNames(makers.map(makerName).filter(Boolean));
  }
  // Whether a form's details say who made it, so their course data needn't
  const saysMakers = (text) => isDetails(text) && ["makers", "author"].some((k) => valueAt(text, k));
  // Course data, or a form's details with it in them, as it's shown: its checkpoints' numbers put right (numberCps), and
  // its name, makers, and map only once (saidOnce), with its text hints in their checkpoints
  const tidyText = (text) => { const once = saysMakers(text); return placeHints(saidOnce(stackedMakers(newDetails(withData(text, (data) => numberCps(once ? withoutAuthor(data) : data)))))); };
  // A form's details with each of their makers on a line of its own (user, 2026-12-29), or on the list's line when there's
  // only one. A list with a comment in it, or that doesn't start on a line of its own, stays as it's written.
  function stackedMakers(text) {
    const at = isDetails(text) && valueAt(text, "makers"), was = at && text.slice(...at);
    if (!at || withoutNotes(was) !== was || !/(?:^|\n)[ \t]*"makers"\s*:\s*$/.test(text.slice(0, at[0]))) return text;
    let makers;
    try { makers = JSON.parse(was); } catch (e) { return text; }
    if (!Array.isArray(makers)) return text;
    const [pad] = /[ \t]*(?="makers"\s*:\s*$)/.exec(text.slice(0, at[0]));
    return text.slice(0, at[0]) + stacked(makers, pad).replace(/\n/g, text.includes("\r\n") ? "\r\n" : "\n") + text.slice(at[1]);
  }
  // A form's details with their mark by its name now, "Unpublished" where their course was null, and whoever "author" said in their makers (see detailsAuthor)
  function newDetails(text) {
    if (!isDetails(text)) return text;
    let d;
    try { d = JSON.parse(withoutNotes(text)); } catch (e) { return text; }
    const rename = (was, now) => { const at = withoutNotes(text).search(new RegExp(`"${was}"\\s*:`)); text = `${text.slice(0, at)}"${now}"${text.slice(at + was.length + 2)}`; };
    if (d.ballkourDetails !== undefined && d.detailsVersion === undefined) rename("ballkourDetails", "detailsVersion");
    if (d.course === null) text = dataWith(text, "course", UNPUBLISHED);
    // A lobby of their own, as the Edit form has one that's moved
    const lobby = valueAt(text, "lobby");
    if (lobby && text[lobby[0]] === "{") text = text.slice(0, lobby[0]) + wordedSpot(text.slice(...lobby)) + text.slice(lobby[1]);
    if (typeof d.author !== "string") return text;
    const tagged = (Array.isArray(d.makers) ? d.makers : []).filter((m) => m && typeof m === "object");
    const makers = splitNames(detailsAuthor(d)).map((name) => tagged.find((m) => makerName(m).toLowerCase() === name.toLowerCase()) || name);
    if (d.makers !== undefined) return dataWith(withoutAuthor(text), "makers", makers);
    const at = valueAt(text, "author"), from = withoutNotes(text).lastIndexOf('"author"', at[0] - 1);
    return `${text.slice(0, from)}"makers": ${stacked(makers, "  ")}${text.slice(at[1])}`;
  }
  /* Whether the text is course data, or a form's details, written the way they were before: tidyText changes more in it
     than its checkpoints' numbers, and a text hint typed in the course data's list, which are put right in new text too.
     Only the comment about the text hints being new doesn't make it old, and neither does a lobby that was taken out, or
     where the mode is. */
  function isOldFormat(text) {
    if (!isDetails(text) && !isCourseData(text)) return false;
    if (!isDetails(text) || !valueAt(text, "hintTexts")) text = placeHints(text);
    text = withData(text, (data) => modeByMap(valueAt(data, "lobby") ? data : wordedLobby(data)));
    const plain = (t) => t.replace(/("cp"\s*:\s*)[^\s,}]+/g, "$1").split(/\r?\n/).filter((l) => l.trim() !== `// ${HINT_NOTE}`).join("\n");
    return plain(tidyText(text)) !== plain(text);
  }
  // The text with another "name", "author", or "lobby", in a form's details too when they have their own. The name is only
  // theirs, and the author's names go in their makers, where whoever was tagged still is, and only there.
  function textWith(text, key, value) {
    if (key === "lobby") value = lobbyWords(value);
    if (key === "name" && isDetails(text)) return detailsWith(withData(text, (data) => withoutKey(data, key)), key, value);
    const isAuthor = key === "author";
    const out = withData(text, (data) => (!isAuthor ? dataWith(data, key, value) : saysMakers(text) ? withoutAuthor(data) : dataWithAuthor(data, value)));
    if (!isDetails(out)) return out;
    if (valueAt(out, key)) return dataWith(out, key, value);
    if (!isAuthor || !valueAt(out, "makers")) return out;
    let was;
    try { was = JSON.parse(withoutNotes(out)).makers; } catch (e) { return out; }
    const tagged = (Array.isArray(was) ? was : []).filter((m) => m && typeof m === "object");
    return dataWith(out, "makers", splitNames(value).map((name) => tagged.find((m) => makerName(m).toLowerCase() === name.toLowerCase()) || name));
  }
  // Who a form's details say made it, as they're in there (a name each, or { id, name } for one tagged), or null when
  // they don't say, as course data on its own doesn't
  function detailsMakers(text) {
    if (!saysMakers(text)) return null;
    try { const { makers } = JSON.parse(withoutNotes(text)); return Array.isArray(makers) ? makers.filter(Boolean) : []; } catch (e) { return null; }
  }
  // The text with these makers, like detailsMakers', in place of any there. Course data has no room for a tag, so with
  // someone tagged it goes in a form's details (n: the course's number, or -1 for a new one).
  function textWithMakers(text, makers, n = -1) {
    if (isDetails(text)) return dataWith(withoutAuthor(withData(text, withoutAuthor)), "makers", makers);
    return makers.some((m) => typeof m === "object") ? inDetails(text, makers, n) : dataWithAuthor(text, joinNames(makers.map(makerName)));
  }
  // Course data in a form's details, with these makers, and its name as theirs
  const inDetails = (text, makers, n) =>
    saidOnce(`{\n  "detailsVersion": 1,\n  "course": ${JSON.stringify(courseWord(n))},\n  "makers": ${stacked(makers, "  ")},\n  "courseData": ${withoutAuthor(text).trim().replace(/\n(?=.)/g, "\n  ")}\n}\n`);
  // The text with these of a form's fields too ({ difficulty, description, video }), where it has none of its own. Course
  // data on its own goes in a form's details for them, with these makers.
  function textWithFields(text, fields, makers, n = -1) {
    const more = Object.entries(fields).filter(([k, v]) => typeof v === "string" && v && !(isDetails(text) && valueAt(text, k)));
    if (!more.length) return text;
    return more.reduce((out, [k, v]) => detailsWith(out, k, v), isDetails(text) ? text : inDetails(text, makers, n));
  }
  // A form's details' own { difficulty, description, video }, "" for each they don't have, as course data on its own doesn't
  const FIELDS = ["difficulty", "description", "video"];
  function detailsFields(text) {
    let d = null;
    if (isDetails(text)) try { d = JSON.parse(withoutNotes(text)); } catch (e) { /* none */ }
    return Object.fromEntries(FIELDS.map((k) => [k, d && typeof d[k] === "string" ? d[k] : ""]));
  }
  // The text with these as its own, in place of any there, so "" takes one out, and with hintTexts too, those (see
  // detailsHints), with no list of them when there are none and there never was. Course data on its own goes in a form's
  // details for the fields, like textWithFields', and has room for the text hints itself.
  function textWithSet(text, fields, makers, n = -1) {
    if (!isDetails(text) && FIELDS.some((k) => fields[k])) text = inDetails(text, makers, n);
    if (isDetails(text)) for (const k of FIELDS) if (fields[k] || valueAt(text, k)) text = detailsWith(text, k, fields[k] || "");
    if (!fields.hintTexts) return text;
    let had = [];
    try { had = detailsHints(text); } catch (e) { /* something wrong in them: these instead */ }
    return JSON.stringify(had || []) === JSON.stringify(fields.hintTexts) ? text : putHints(takeHints(text), fields.hintTexts, had !== null);
  }
  /* A course that's only been started: what's picked in Make a course so far (its name and map, "" for none yet,
     team, and control point), with nothing built yet, to save with the WIP courses. It's a form's details whose course data has no checkpoints, which
     nothing else reads as a course. map is its English name, and makers as detailsMakers'. Its difficulty, description,
     video, and text hints are there even when they're blank, to see what can be filled in (user, 2026-12-29). */
  const blankDetails = ({ map, name = "", team, point, makers, hintTexts = [], ...fields }) =>
    putHints(FIELDS.reduce((text, k) => detailsWith(text, k, fields[k] || ""), inDetails(courseData({ name, author: "", map, team, point, defaults: {}, cps: [], hints: [] }), makers, -1)), hintTexts, true);
  // What was picked for one, from its text → { name, map (its English name, or its settings key in text from before
  // 2026-12-29), team, point, makers, difficulty, description, video, hintTexts }, or null for any other text
  function blankCourse(text) {
    if (!isDetails(text)) return null;
    let d;
    try { d = JSON.parse(withoutNotes(text)); } catch (e) { return null; }
    const data = d.courseData;
    if (!data || !Array.isArray(data.checkpoints) || data.checkpoints.length) return null;
    const point = data.controlPoint ?? data.point;
    let hintTexts = [];
    try { hintTexts = detailsHints(text) || []; } catch (e) { /* none that can be read */ }
    const said = (key) => ([d[key], data[key]].find((v) => typeof v === "string" && v.trim()) || "").trim(), name = said("name");
    return { name: name === "New Course" ? "" : name, map: said("map"), team: data.team === 2 ? 2 : 1, point: isPoint(point) ? point : 0, makers: detailsMakers(text) || [], ...detailsFields(text), hintTexts };
  }
  // Only the course data in the text, without its text hints, and with the name, maker, map, and lobby a form's details have, as those are newer than
  // its own. mapNameOf: a map's settings key, as the details said it until 2026-12-29, or as someone types it → its name, or "" for anything else.
  function plainData(text, mapNameOf) {
    const at = isDetails(text) && dataAt(text);
    if (!at) return isCourseData(text) ? takeHints(text) : text;
    let d, data = takeHints(text.slice(...at));
    try { d = JSON.parse(withoutNotes(text)); } catch (e) { return text; }
    if (detailsWrong(d)) return text; // whole, for that to be said
    if (typeof d.name === "string" && d.name.trim()) data = dataWith(data, "name", d.name);
    const author = detailsAuthor(d);
    if (author !== null) data = dataWithAuthor(data, author);
    const said = d.map || d.courseData.map, map = typeof said === "string" && said && (mapNameOf(said) || (valueAt(data, "map") ? "" : said));
    if (map) data = dataWithMap(data, map);
    return d.lobby ? dataWithLobby(data, d.lobby) : data;
  }
  // A checkpoint's line (row: what's in it) with its abilities, rules, and colors in words, where they're still numbers, its
  // settings by their names now (CP_RENAMES), and its objects in a list for each kind. One with a comment in the middle of
  // them, or that has the new ones too, stays as it's written.
  function wordedCp(text, row) {
    const put = (key, words) => {
      const at = words && valueAt(text, key);
      if (!at || Object.keys(words).some((k) => k !== key && row[k] !== undefined)) return;
      const clean = withoutNotes(text), from = clean.lastIndexOf(JSON.stringify(key), at[0] - 1);
      if (text.slice(from, at[1]) === clean.slice(from, at[1])) text = text.slice(0, from) + inline(words).slice(2, -2) + text.slice(at[1]);
    };
    for (const [was, now] of CP_RENAMES) if (row[was] !== undefined && row[now] === undefined) {
      text = renamed(text, was, now);
      row = { ...row, [now]: row[was] };
    }
    if (isRows(row.objects)) text = listedObjects(text, row) || withRows(text, "objects", (o, i) => wordedObject(o, row.objects[i]));
    const own = Array.isArray(row.colors) && ownColorWords(row.colors);
    if (own) put("colors", { colors: own });
    const a = row.abilities, usual = { freewalk: "Off" }; // for rules that say 0
    if (Array.isArray(a) && (a.length === 2 || a.length === 3)) put("abilities", abilityWords(a[0], a[a.length - 1]));
    if (row.rules !== undefined && !["freewalk", "bhops"].some((k) => row[k] !== undefined)) put("rules", row.rules === 0 ? usual : ruleWords(row.rules));
    return text;
  }
  // A checkpoint's line from the format's version 1 (row: what's in it), whose cooldown was left out for none: that's 0 now,
  // and the usual one is left out, unless there's a comment in the middle of them. One that had "abilities" is right
  // already, as abilityWords wrote it.
  function saidCooldown(text, row) {
    const [was, now] = CP_RENAMES[0], said = row[now] ?? row[was], at = valueAt(text, "grapples");
    if (!at || row.grapples === undefined) return text;
    if (said === undefined) return `${text.slice(0, at[1])}, "${now}": 0${text.slice(at[1])}`;
    const its = said === USUAL_COOLDOWN && valueAt(text, now);
    return its && new RegExp(`^\\s*,\\s*"${now}"\\s*:\\s*${USUAL_COOLDOWN}$`).test(text.slice(at[1], its[1])) ? text.slice(0, at[1]) + text.slice(its[1]) : text;
  }
  // A checkpoint's text with its "objects" as a list for each kind, or null when it has to stay one list
  function listedObjects(text, row) {
    const at = valueAt(text, "objects"), clean = withoutNotes(text), from = clean.lastIndexOf('"objects"', at[0] - 1);
    if (Object.keys(OBJECT_LISTS).some((k) => row[k] !== undefined) || text.slice(from, at[1]) !== clean.slice(from, at[1])) return null;
    const lists = {}, others = [];
    for (const { value, ...o } of row.objects) {
      const kind = kindNumber(o.kind), key = Object.keys(OBJECT_LISTS).find((k) => OBJECT_LISTS[k] === kind);
      if (!key) { others.push(o); continue; }
      const { kind: said, at: spot, size, ...more } = o; // more: what isn't one of its settings, for that to be said
      (lists[key] = lists[key] || []).push(Object.fromEntries(Object.entries({ at: spot, size, ...more }).filter(([, v]) => v !== undefined)));
    }
    if (!Object.keys(lists).length) return null;
    const all = CP_LISTS.map((k) => [k, k === "objects" ? others : lists[k] || []]).filter(([, list]) => list.length);
    // On a line of its own, each list gets one too
    const pad = text.slice(text.lastIndexOf("\n", from) + 1, from), own = text.lastIndexOf("\n", from) >= 0 && !/\S/.test(pad), end = text.includes("\r\n") ? "\r\n" : "\n";
    const put = all.map(([k, list]) => `${JSON.stringify(k)}: ${own ? stacked(list, pad).replace(/\n/g, end) : inline(list)}`).join(own ? `,${end}${pad}` : ", ");
    return text.slice(0, from) + put + text.slice(at[1]);
  }
  // One of the objects still in one list (o: what's in it) with its kind in words, the same way, and without the "value" it
  // had until 2026-12-29: its size again, once a bounce pad's strength
  function wordedObject(text, o) {
    const word = typeof o.kind === "number" && KIND_WORDS[o.kind], at = word && valueAt(text, "kind");
    if (at) text = text.slice(0, at[0]) + JSON.stringify(word) + text.slice(at[1]);
    const value = o.value !== undefined && valueAt(text, "value");
    if (!value) return text;
    const clean = withoutNotes(text), from = clean.lastIndexOf('"value"', value[0]);
    return text.slice(from, value[1]) === clean.slice(from, value[1]) ? withoutKey(text, "value") : text;
  }
  // The course's own colors in words too
  function wordedColors(text, colors) {
    for (const k of COLOR_KEYS) {
      const word = colors && typeof colors[k] === "number" && colorWords(k)[colors[k]], at = word && valueAt(text, "defaultColors");
      const part = at && valueAt(text.slice(...at), k);
      if (part) text = text.slice(0, at[0] + part[0]) + JSON.stringify(word) + text.slice(at[0] + part[1]);
    }
    return text;
  }
  // courseData's own comments, where they still say what the numbers were, and with the one about the text hints, which there
  // was none of until 2026-12-29
  const wordedNotes = (text) => [...OLD_NOTES, ...(text.includes(HINT_NOTE) ? [] : [[OBJECT_NOTES, [...OBJECT_NOTES, HINT_NOTE]]])].reduce((out, [was, now]) => {
    const lines = was.map((l) => `// ${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    return out.replace(new RegExp(`^([ \\t]*)${lines.join("\\r?\\n[ \\t]*")}(?=\\r?$)`, "m"), (m, gap) => now.map((l) => `${gap}// ${l}`).join(text.includes("\r\n") ? "\r\n" : "\n"));
  }, text);
  // The text with each { } in one of its lists changed (change: its text, its place in the list, where it starts → text)
  function withRows(text, key, change) {
    const [from, to] = valueAt(text, key);
    let out = text.slice(0, from), done = from, depth = 0, start = 0, i = 0;
    for (const m of withoutNotes(text).slice(from, to).matchAll(/"(?:\\.|[^"\\\n])*"|[{}[\]]/g)) {
      if (m[0] === "{" || m[0] === "[") { if (++depth === 2) start = from + m.index; } else if ((m[0] === "}" || m[0] === "]") && --depth === 1) {
        const end = from + m.index + 1;
        out += text.slice(done, start) + change(text.slice(start, end), i++, start);
        done = end;
      }
    }
    return out + text.slice(done);
  }
  const isRows = (rows) => Array.isArray(rows) && rows.every((r) => r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length);
  /* A list from when each checkpoint and recorded hint was on one line (until 2026-12-29), over a few lines each, as
     courseData writes them now. Once any of them is, the list is a new one, and a line typed into it stays as it's
     written, but one that's just as they were written before (old) is written as they are now. One with a comment in it,
     or with something else before it on its line, stays too. */
  function withBlocks(text, key, rows, put, old = null) {
    if (!isRows(rows) || !rows.length) return text;
    let short = true;
    withRows(text, key, (row) => { if (row.includes("\n")) short = false; return row; });
    if (!short && !old) return text;
    const end = text.includes("\r\n") ? "\r\n" : "\n";
    return withRows(text, key, (row, i, start) => {
      const pad = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
      if (/\S/.test(pad) || withoutNotes(row) !== row) return row;
      const its = JSON.parse(row);
      return short || old(its, pad) === row.replace(/\r\n/g, "\n") ? put(its, pad).replace(/\n/g, end) : row;
    });
  }
  // A recorded hint's text with null for each action with no anchor (see anchorOf), which could say [0, 0, 0] until
  // 2026-12-29. A list with a comment in it stays as it's written.
  function nullAnchors(text) {
    const at = valueAt(text, "anchors"), list = at && text.slice(...at);
    if (!at || withoutNotes(list) !== list) return text;
    return text.slice(0, at[0]) + list.replace(/\[\s*-?0(?:\.0+)?(?:\s*,\s*-?0(?:\.0+)?){2}\s*\]/g, "null") + text.slice(at[1]);
  }
  // A lobby's { } as it's written, with its spot by its name now, and "Default" where it was null
  function wordedSpot(was) {
    const now = renamed(was, "spot", "at"), at = valueAt(now, "at");
    return at && now.slice(...at) === "null" ? now.slice(0, at[0]) + inline(DEFAULT_WORD) + now.slice(at[1]) : now;
  }
  // Course data with "Default" for its lobby, or its lobby's spot, where that's null (until 2026-12-29), or there's none:
  // once it was taken out, there was nothing to say one can be filled in there (user, 2026-12-29)
  function wordedLobby(text) {
    const at = valueAt(text, "lobby"), was = at && text.slice(...at);
    if (!at) return dataAfter(text, "lobby", DEFAULT_WORD, ["courseId", "course", "team", "controlPoint", "point", "mode", "map", "author", "name", DATA_MARK, OLD_DATA_MARK]);
    const now = was === "null" ? inline(DEFAULT_WORD) : was[0] === "{" ? wordedSpot(was) : was;
    return text.slice(0, at[0]) + now + text.slice(at[1]);
  }
  // Course data with each checkpoint's "cp" as its place in the list, put in where it's missing (text from before
  // 2026-12-26 has none), its abilities, rules, and colors in words (numbers until 2026-12-29), its objects in
  // a list for each kind (listedObjects), its cooldown said the way it is now (saidCooldown), its mark, number, hints, and settings by their names now, its lobby in
  // words (wordedLobby), its mode under its map (modeByMap), and its checkpoints and hints over a few lines each, the rest as it's written. Text that can't be
  // read stays as it is.
  function numberCps(text) {
    let data;
    try { data = JSON.parse(withoutNotes(text)); } catch (e) { return text; }
    const rows = data && data.checkpoints;
    if (!isRows(rows)) return text;
    for (const [was, now] of [[OLD_DATA_MARK, DATA_MARK], ["course", "courseId"], [OLD_HINTS_KEY, HINTS_KEY], ...DATA_RENAMES]) if (data[was] !== undefined) text = renamed(text, was, now);
    const isFirst = (data[DATA_MARK] ?? data[OLD_DATA_MARK]) === 1;
    if (isFirst) text = dataWith(text, DATA_MARK, DATA_VERSION);
    text = modeByMap(wordedLobby(wordedNotes(wordedColors(text, data.defaultColors ?? data.colors))));
    text = withRows(text, "checkpoints", (was, i) => {
      const worded = wordedCp(was, rows[i]), row = isFirst ? saidCooldown(worded, rows[i]) : worded, at = valueAt(row, "cp");
      return at ? row.slice(0, at[0]) + i + row.slice(at[1]) : `{ "cp": ${i},${row.slice(1)}`;
    });
    const hints = data[HINTS_KEY] || data[OLD_HINTS_KEY];
    if (isRows(hints) && valueAt(text, HINTS_KEY)) text = withRows(text, HINTS_KEY, nullAnchors);
    return withBlocks(withBlocks(text, "checkpoints", rows, cpBlock, oldCpBlock), HINTS_KEY, hints, hintBlock);
  }
  // What course data's layout is, the same for two with the same one, whatever comments, name, maker, and map they have. A
  // hint counts as the course keeps it: a saved layout can have every point of its recording, and the log of the course
  // made from it only the keyframes, which looked like a new layout (user, 2027-01-01).
  function layoutKey(text) {
    const ex = readCourseData(text);
    ex.hints = ex.hints.map(([cp, points, times, ...rest]) => [cp, ...keyframes(points, times), ...rest]);
    return JSON.stringify(exportLines(ex).filter(([kind]) => !["course", "author", "map"].includes(kind)));
  }

  // The course in course data, as parseExport gives an export, or an Error("data") whose detail says what's wrong
  function readCourseData(text) {
    const wrong = (what) => { throw Object.assign(new Error("data"), { detail: what }); };
    let data;
    try { data = JSON.parse(withoutNotes(text)); } catch (e) { wrong(e.message); }
    const bad = detailsWrong(data);
    if (bad) wrong(bad);
    // A course form's Copy details (index.html), whole: the course data in it. They were marked "ballkourDetails" until
    // 2026-12-26.
    if (data && (data.detailsVersion === 1 || data.ballkourDetails === 1)) {
      if (!data.courseData) wrong('The details need "courseData"');
      if (typeof data.courseData !== "object" || Array.isArray(data.courseData)) wrong('"courseData" should be { … }');
      // What it's called, who made it, and its map are in the details themselves
      const author = detailsAuthor(data), own = { name: data.name, map: data.map, ...(author !== null ? { author } : {}) };
      data = data.courseData;
      if (data && typeof data === "object" && !Array.isArray(data)) for (const [k, v] of Object.entries(own)) if (typeof v === "string" && data[k] === undefined) data[k] = v;
    }
    if (data && typeof data === "object" && data[OLD_DATA_MARK] !== undefined) {
      if (data[DATA_MARK] === undefined) data[DATA_MARK] = data[OLD_DATA_MARK];
      delete data[OLD_DATA_MARK];
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || data[DATA_MARK] === undefined) wrong(DATA_UNMARKED);
    const isFirst = data[DATA_MARK] === 1;
    if (!isFirst && data[DATA_MARK] !== DATA_VERSION) wrong(`"${DATA_MARK}" should be ${DATA_VERSION}`);
    const isNum = (n) => typeof n === "number" && Number.isFinite(n);
    const num = (v, where, min = -Infinity) => (isNum(v) && v >= min ? v : wrong(`${where} should be a number${min > -Infinity ? ` of ${min} or more` : ""}`));
    const int = (v, where, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : wrong(`${where} should be a whole number from ${min} to ${max}`));
    const vec = (v, where, like = "[1.5, 20, -3]") => (Array.isArray(v) && v.length === 3 && v.every(isNum) ? v : wrong(`${where} should be 3 numbers, like ${like}`));
    // [grapples, piledriver], or with the shield bounces' number between them, gone from the game (2026-12-20), as course
    // data had it until 2026-12-26
    const abilitiesIn = (v, where) => (Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every(isNum) ? abilitiesOf([v[0], 0, v[v.length - 1]])
      : wrong(`${where} should be 2 numbers, like [7, 1]`));
    // Which name something's under in o, now's or the one it had (DATA_RENAMES, CP_RENAMES), so a mistake says the one that's there
    const under = (o, where, [was, now]) => (o[was] === undefined ? now : o[now] === undefined ? was : wrong(`${where} has both "${was}" and "${now}", which say the same thing`));
    const orList = (words) => words.map((k) => `"${k}"`).join(", ").replace(/, (?=[^,]*$)/, ", or ");
    // Words are read in any case, so "unlimited" is fine
    const wordIs = (v, word) => typeof v === "string" && v.trim().toLowerCase() === word.toLowerCase();
    const count = (v, where) => (wordIs(v, UNLIMITED) ? 7 : Number.isInteger(v) && v >= 0 && v <= MOST_COUNT ? v : wrong(`${where} should be a whole number from 0 to ${MOST_COUNT}, or "${UNLIMITED}"`));
    // A checkpoint's abilities, in words or as numbers, or null for the finish's when it doesn't say
    const abilitiesFrom = (row, at, isLast) => {
      const wait = under(row, at, CP_RENAMES[0]), said = ["grapples", wait, "piledriver"].find((k) => row[k] !== undefined);
      if (row.abilities !== undefined) return said ? wrong(`${at} has both "abilities" and "${said}", which say the same thing`) : abilitiesIn(row.abilities, `${at}'s "abilities"`);
      if (!said && isLast) return null;
      if (row.grapples === undefined) wrong(`${at} needs "grapples", from 0 to ${MOST_COUNT}, or "${UNLIMITED}"`);
      if (row.piledriver === undefined) wrong(`${at} needs "piledriver", true or false`);
      if (typeof row.piledriver !== "boolean") wrong(`${at}'s "piledriver" should be true or false`);
      const grapples = count(row.grapples, `${at}'s "grapples"`);
      return [grapples + 8 * int(row[wait] ?? (isFirst ? 0 : USUAL_COOLDOWN), `${at}'s "${wait}"`, 0, MOST_COOLDOWN), 0, row.piledriver ? 1 : 0];
    };
    // A color's name, or its number, as they were written until 2026-12-29 (and one with no name still is)
    const color = (part, v, where) => {
      if (Number.isInteger(v) && v >= 0 && v <= 98) return v;
      const n = colorWords(part).findIndex((c) => wordIs(v, c));
      return n < 0 ? wrong(`${where} should be a color, like "White" or "${part === "lightShaft" ? "None" : "Rainbow"}"`) : n;
    };
    // A checkpoint's own, each its number + 1, or 0 for the course's. The finish has only its ring's.
    const ownColors = (v, where, isLast) => {
      if (Array.isArray(v)) wrong(`${where} should be like { "ring": "Red" }`);
      obj(v, where, isLast ? ["ring"] : COLOR_KEYS);
      return COLOR_KEYS.slice(0, isLast ? 2 : 3).map((k) => (v[k] === undefined ? 0 : color(k, v[k], `${where} "${k}"`) + 1));
    };
    // An object's kind by name, or its number, as they were written until 2026-12-29 (and one that's gone still is)
    const kindOf = (v, where) => {
      const n = kindNumber(v);
      return n === null ? wrong(`${where} should be ${orList(Object.values(KIND_WORDS))}`) : n;
    };
    const rulesFrom = (row, at) => {
      const said = ["freewalk", "bhops"].find((k) => row[k] !== undefined);
      if (row.rules !== undefined) return said ? wrong(`${at} has both "rules" and "${said}", which say the same thing`) : int(row.rules, `${at}'s "rules"`, 0, 9999);
      const walk = row.freewalk === undefined ? "Off" : Object.keys(FREEWALKS).find((k) => wordIs(row.freewalk, k)) || wrong(`${at}'s "freewalk" should be ${orList(Object.keys(FREEWALKS))}`);
      return FREEWALKS[walk] + 8 * ((count(row.bhops ?? 1, `${at}'s "bhops"`) + 7) % 8);
    };
    const str = (v, where) => (typeof v === "string" ? v.replace(/[\r\n]+/g, " ").trim() : wrong(`${where} should be text in quotes`));
    const obj = (v, where, keys, old = []) => {
      if (!v || typeof v !== "object" || Array.isArray(v)) wrong(`${where} should be { … }`);
      const extra = extraKey(v, `${where} has`, keys, old);
      if (extra) wrong(extra);
      return v;
    };
    // Its number was "course" until 2026-12-26
    if (data.course !== undefined) {
      if (data.courseId === undefined) data.courseId = data.course;
      delete data.course;
    }
    // With both, the old one is an error under it, so neither's hints are lost without a word
    if (data[OLD_HINTS_KEY] !== undefined && data[HINTS_KEY] === undefined) {
      data[HINTS_KEY] = data[OLD_HINTS_KEY];
      delete data[OLD_HINTS_KEY];
    }
    obj(data, "The course", DATA_KEYS.filter((k) => ![OLD_DATA_MARK, "course", OLD_HINTS_KEY].includes(k)), OLD_DATA_KEYS);
    const [pointKey, sizesKey, colorsKey] = DATA_RENAMES.map((names) => under(data, "The course", names));
    hintsIn(data); // only that nothing's wrong with them
    const ex = { defaults: {}, courseId: -1, name: "", author: "", map: "", mode: "", team: 0, point: 0, lobby: null };
    ex.name = str(data.name ?? "", '"name"');
    ex.author = str(data.author ?? "", '"author"');
    ex.map = str(data.map ?? "", '"map"');
    ex.mode = str(data.mode ?? "", '"mode"');
    if (data.courseId !== undefined) ex.courseId = int(data.courseId, '"courseId"', -1, 9999);
    ex.team = int(data.team ?? 1, '"team"', 1, 2);
    ex.point = int(data[pointKey] ?? 0, `"${pointKey}"`, 0, 3);
    ex.lobby = readLobby(data.lobby);
    const sizes = obj(data[sizesKey] ?? {}, `"${sizesKey}"`, SIZE_KEYS), colors = obj(data[colorsKey] ?? {}, `"${colorsKey}"`, COLOR_KEYS);
    SIZE_KEYS.forEach((k, i) => { ex.defaults[i] = num(sizes[k] ?? TEMPLATE_DEFAULTS[i], `"${sizesKey}" "${k}"`, 0); });
    COLOR_KEYS.forEach((k, i) => { ex.defaults[3 + i] = color(k, colors[k] ?? TEMPLATE_DEFAULTS[3 + i], `"${colorsKey}" "${k}"`); });
    if (!Array.isArray(data.checkpoints) || data.checkpoints.length < 2) wrong('"checkpoints" should be a list of 2 or more, the start and the finish');
    const last = data.checkpoints.length - 1;
    ex.cps = data.checkpoints.map((row, i) => {
      const at = `Checkpoint ${i}`;
      obj(row, at, CP_KEYS, OLD_CP_KEYS);
      const isLast = i === last;
      const [, ringKey, endKey, endAtKey] = CP_RENAMES.map((names) => under(row, at, names));
      for (const key of [endAtKey, endKey]) if (isLast && row[key] !== undefined) wrong(`${at} is the finish, which has no "${key}"`);
      const abilities = abilitiesFrom(row, at, isLast);
      const list = (v, where) => (v === undefined ? [] : Array.isArray(v) ? v : wrong(`${at}'s "${where}" should be a list [ … ]`));
      const colorsOf = Array.isArray(row.colors) && row.colors.length === (isLast ? 2 : 3)
        ? row.colors.map((c) => int(c, `${at}'s "colors"`, 0, 99)) : ownColors(row.colors ?? {}, `${at}'s "colors"`, isLast);
      return {
        loc: vec(row.at, `${at}'s "at"`),
        abilities,
        orbs: list(row.goalOrbs, "goalOrbs").map((o, k) => { obj(o, `${at}'s goal orb ${k}`, ["at", "size"]); return [vec(o.at, `${at}'s goal orb ${k}'s "at"`), num(o.size ?? 0, `${at}'s goal orb ${k}'s "size"`, 0)]; }),
        size: row[ringKey] === undefined ? null : num(row[ringKey], `${at}'s "${ringKey}"`, 0),
        endSize: row[endKey] === undefined ? null : num(row[endKey], `${at}'s "${endKey}"`, 0),
        landing: row[endAtKey] === undefined ? null : vec(row[endAtKey], `${at}'s "${endAtKey}"`),
        rules: rulesFrom(row, at),
        // In the order of their kinds, so the same ones are the same course however they're listed
        objects: [...Object.entries(OBJECT_LISTS).flatMap(([key, kind]) => list(row[key], key).map((o, k) => {
          const w = `${at}'s ${KIND_WORDS[kind].toLowerCase()} ${k}`;
          obj(o, w, ["at", "size"]);
          const size = num(o.size, `${w}'s "size"`, 0);
          return [kind, size, vec(o.at, `${w}'s "at"`), size];
        })), ...list(row.objects, "objects").map((o, k) => {
          const w = `${at}'s object ${k}`;
          // Older text has a "value" too (see wordedObject), which does nothing
          obj(o, w, ["kind", "size", "at", "value"], ["value"]);
          const size = num(o.size, `${w}'s "size"`, 0);
          return [kindOf(o.kind, `${w}'s "kind"`), size, vec(o.at, `${w}'s "at"`), size];
        }).filter(([kind]) => kind !== OBJECT_BOUNCE_PAD)].sort((a, b) => a[0] - b[0]),
        colors: colorsOf,
      };
    });
    if (data[HINTS_KEY] !== undefined && !Array.isArray(data[HINTS_KEY])) wrong('"hintEffects" should be a list [ … ]');
    const seen = new Set();
    ex.hints = (data[HINTS_KEY] || []).map((h, k) => {
      const w = `Hint ${k}`;
      obj(h, w, ["cp", "points", "times", "actions", "anchors"]);
      const cp = int(h.cp, `${w}'s "cp"`, 0, last - 1);
      if (seen.has(cp)) wrong(`${w} is checkpoint ${cp}'s second hint`);
      seen.add(cp);
      if (!Array.isArray(h.points) || h.points.length < 2) wrong(`${w}'s "points" should be a list of 2 or more`);
      const points = h.points.map((p, n) => vec(p, `${w}'s point ${n}`));
      if (!Array.isArray(h.times) || h.times.length !== points.length) wrong(`${w}'s "times" should be a list of ${points.length} numbers, one a point`);
      const times = h.times.map((t, n) => num(t, `${w}'s time ${n}`, 0));
      const actions = (Array.isArray(h.actions) ? h.actions : h.actions === undefined ? [] : wrong(`${w}'s "actions" should be a list [ … ]`)).map((a, n) => vec(a, `${w}'s action ${n}`));
      const anchors = h.anchors === undefined ? actions.map(() => null) : Array.isArray(h.anchors) && h.anchors.length === actions.length
        ? h.anchors.map((a, n) => (a === null ? null : anchorOf(vec(a, `${w}'s anchor ${n}`)))) : wrong(`${w}'s "anchors" should be a list of ${actions.length}, one an action (null for none)`);
      return [cp, points, times, actions, anchors];
    });
    ex.hints.sort((a, b) => a[0] - b[0]);
    return ex;
  }

  // The course (as parseExport gives it) as one export's lines, [kind, rest] from start to end, as latestExport gives them
  // from the game's log, so parseExport reads it back the same
  function exportLines(ex) {
    const d = (i) => (typeof ex.defaults[i] === "number" ? ex.defaults[i] : TEMPLATE_DEFAULTS[i]);
    const n = (x) => String(Number(x) + 0);
    const v = (a) => `(${a.map(n).join(", ")})`;
    const oneLine = (text) => String(text || "").replace(/[\r\n]+/g, " ").trim();
    const last = ex.cps.length - 1;
    const out = [["start", `${last} ${v([d(0), d(1), d(2)])} ${v([d(3), d(4), d(5)])} 0`], ["course", `${ex.courseId >= 0 ? ex.courseId : -1} ${oneLine(ex.name)}`]];
    out.push(["author", oneLine(ex.author)], ["map", oneLine(ex.map)]);
    if (ex.mode) out.push(["mode", oneLine(ex.mode)]);
    out.push(["team", n(ex.team || 1)], ["point", n(ex.point || 0)]);
    if (ex.lobby) out.push(["lobby", `${ex.lobby.spot ? v(ex.lobby.spot) : 0} ${n(ex.lobby.angle || 0)} ${n(ex.lobby.tilt || 0)}`]);
    const hints = Object.fromEntries(ex.hints.map((h) => [h[0], h]));
    ex.cps.forEach((cp, i) => {
      if (i < last) {
        const landing = cp.landing || ex.cps[i + 1].loc;
        out.push(["cp", `${i} ${v(cp.loc)} ${v(cp.abilities)} ${n(cp.size ?? d(0))} ${n(cp.endSize ?? d(2))} ${v(landing)} ${n(cp.rules || 0)} ${v(cp.colors || [0, 0, 0])}`]);
      } else {
        out.push(["last", `${v(cp.loc)} ${n(cp.size ?? d(0))} ${v([(cp.colors || [])[0] || 0, 0, 0])} ${v(cp.abilities || LAST_ABILITIES)} ${n(cp.rules || 0)}`]);
      }
      for (const [at, size] of cp.orbs || []) out.push(["object", `${i} ${OBJECT_ORB} ${n(size || d(1))} ${n(size || d(1))} ${v(at)}`]);
      for (const [kind, size, at, value] of cp.objects || []) out.push(["object", `${i} ${kind} ${n(size)} ${n(value)} ${v(at)}`]);
      const h = i < last && hints[i];
      if (!h) return;
      const [, points, times, actions, anchors] = h;
      out.push(["hint", `${i} start ${points.length}`]);
      points.forEach((p, k) => out.push(["hint", `${i} point ${n(times[k])} ${v(p)}`]));
      actions.forEach((a, k) => out.push(["hint", `${i} action ${v(a)}${anchors[k] ? ` ${v(anchors[k])}` : ""}`]));
      out.push(["hint", `${i} end`]);
    });
    out.push(["end", "0"]);
    return out;
  }

  const api = { oldLines, isOldFormat, textWithFields, textWithSet, detailsFields, detailsHints, takeHints, putHints, latestExport, clearedCps, latestLobby, loggedMakers, parseExport, parseCode, courseFiles, codeFiles, newCourseFiles, simplify, slug, gamemodeSetting, defaultMode, opyString, hintLines, withHintTexts, cpLocs, objectCounts, isCourseData, withoutNotes, courseData, readCourseData, exportLines, valueAt, dataWithLobby, dataWithTeam, withTeam, numberCps, layoutKey, isDetails, detailsWrong, withData, dataWithAuthor, withoutAuthor, bareData, wholeData, dataWithMap, withoutMap, tidyText, textWith, detailsMakers, textWithMakers, plainData, inDetails, blankDetails, blankCourse, lobbyWords, readLobby, isDefault, courseWord, isUnpublished };
  // Node (the tests) by its own process object, as the worker has a module stand-in of its own for OverPy
  if (typeof process === "object" && process.versions && process.versions.node) module.exports = api;
  else root.BallkourImport = api;
})(typeof self !== "undefined" ? self : this);
