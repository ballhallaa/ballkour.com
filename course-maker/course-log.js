/* What changed between two layouts of a course, for the log of a change: two saves of a WIP course, for Ballkyrie's DM to
   its makers (textChanges, see "WIP courses" in cloudflare/worker.js), and a published course's layout before and after its
   last change, for its Edit form (layoutChanges, see "Undoing a change" there). The page loads it too, for what's changed in
   that form and not saved yet (see "What's changed so far" in index.html). All are compared the same way and come out as
   the same facts, which cpsInWords, hintsInWords, and settingInWords say in English for Discord, and the page says in its
   language (see scLayoutLog in index.html): keep the two in step.
   A WIP course's text is whatever a maker typed, so anything in it that isn't what it should be is read as if it wasn't
   there. */

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const num = (v, or = 0) => (isNum(v) ? v : or);
const rows = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
const line = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const round = (n) => Math.round(n * 100) / 100 + 0;
const vec = (v) => (Array.isArray(v) && v.length === 3 && v.every(isNum) ? v.map(round) : null);
// A hint's anchors, with null for an action that has none, which could be [0, 0, 0] too (course-maker/import.js anchorOf)
const anchorOf = (a) => (Array.isArray(a) && a.every((n) => n === 0) ? null : a);
const SAME = 0.006; // closer than this is the same, as in course-maker/import.js
const s = (n) => (n === 1 ? "" : "s");

// The course's own sizes and colors when its text doesn't say (course-maker/import.js TEMPLATE_DEFAULTS)
const SIZES = { ring: 2.5, goalOrb: 1, endRing: 2.5 }, COLORS = { ring: 0, endRing: 16, lightShaft: 13 };
const ORB = 12; // a goal orb, among the kinds of objects
const KINDS = [0, 10, 11, 13]; // the others there still are

// Comments in the text, and the text without them (course-maker/import.js withoutNotes)
const NOTES = /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const withoutNotes = (text) => text.replace(NOTES, (m) => (m[0] === '"' ? m : " "));
// The ones the site writes itself (COLOR_NOTES, CP_NOTES, and OLD_NOTES in course-maker/import.js), which nobody typed
const SITE_NOTES = new Set([
  "Colors: White, Yellow, Lime Green, Green, Turquoise, Aqua, Sky Blue, Blue,", "Violet, Purple, Rose, Red, Orange, Gray, Black, Rainbow, or Color Cycle,",
  "and None in place of Rainbow for lightShaft",
  "cp: the checkpoint's number, to find it by. Its place in the list is what counts,", "so after adding, moving, or taking out one, the numbers put themselves right",
  "hintText: its text hint, shown while hints are on, left out for none",
  'grapples: 0 to 5, or "Unlimited"', "grappleCooldown: seconds between grapples, 0 to 5, left out for 5", "piledriver: true for on, false for off",
  "colors: its own ring, endRing, and lightShaft, each left out for the course's",
  "freewalk: when touching the ground isn't a missed checkpoint, left out for never", '"Grapple/Fireball": while grappling or at fireball speed',
  '"Fireball": only at fireball speed', '"On": always', 'bhops: 0 to 5, or "Unlimited", left out for 1',
  "goalOrbs, antiOrbs, grappleOrbs, antiGrappleOrbs, and freewalkClouds: where each one", "is and its size, which a goal orb of the course's size leaves out",
  // Until 2026-12-30
  "grappleCooldown: seconds between grapples, 1 to 5, left out for none", "cooldown: seconds between grapples, 1 to 5, left out for none",
  // Until 2026-12-29
  'objects\' kind: "Anti-Orb", "Grapple Orb", "Anti-Grapple Orb", or "Freewalk Cloud"',
  "so after adding, moving, or taking out a line, the numbers put themselves right",
  "objects' kind: 0 Anti-Orb, 10 Grapple Orb, 11 Anti-Grapple Orb, 13 Freewalk Cloud",
  "Colors: 0 White, 1 Yellow, 2 Lime Green, 3 Green, 4 Turquoise, 5 Aqua,", "6 Sky Blue, 7 Blue, 8 Violet, 9 Purple, 10 Rose, 11 Red, 12 Orange,",
  "13 Gray, 14 Black, 15 Rainbow (no light shaft for lightShaft), 16 Color Cycle",
  "abilities: [grapples, piledriver]", "grapples: 0 to 5, or 7 for unlimited, + 8 for each second of cooldown (up to 5)", "piledriver: 1 on, 0 off",
  "colors: [ring, endRing, lightShaft], each a color's number above + 1,", "or 0 for the course's (White is 1, Yellow is 2)",
  "rules: freewalk + bhops, left out for no freewalk and 1 bhop", "freewalk, when touching the ground isn't a missed checkpoint: 0 never (Off),",
  "2 while grappling or at fireball speed (Grapple/Fireball), 4 always (On),", "6 only at fireball speed (Fireball)",
  "bhops: 0 for 1, 8 for 2, 16 for 3, 24 for 4, 32 for 5, 48 for unlimited, 56 for none", "So 2 is Grapple/Fireball with 1 bhop, and 10 (2 + 8) is the same with 2 bhops",
]);
const notesIn = (text) => [...text.matchAll(NOTES)].map(([m]) => m).filter((m) => m[0] !== '"')
  .map((m) => line(m.startsWith("//") ? m.slice(2) : m.slice(2, -2))).filter((n) => n && !SITE_NOTES.has(n));
const parse = (text) => { try { const d = JSON.parse(withoutNotes(text)); return isObj(d) ? d : null; } catch (e) { return null; } };

/* A checkpoint's abilities, freewalk, bhops, and colors, and its objects' kinds, in words or as the numbers they were until 2026-12-29 → the
   game's numbers (see "Course data" in course-maker/import.js, which reads them the same way) */
const FREEWALK = { 0: "Off", 2: "Grapple/Fireball", 4: "On", 6: "Fireball" };
const COLOR = ["White", "Yellow", "Lime Green", "Green", "Turquoise", "Aqua", "Sky Blue", "Blue", "Violet", "Purple", "Rose", "Red", "Orange", "Gray", "Black", "Rainbow", "Color Cycle"];
const OBJECTS = { [ORB]: "Goal Orb", 0: "Anti-Orb", 10: "Grapple Orb", 11: "Anti-Grapple Orb", 13: "Freewalk Cloud" };
const LISTS = { goalOrbs: ORB, antiOrbs: 0, grappleOrbs: 10, antiGrappleOrbs: 11, freewalkClouds: 13 }; // each kind's own (OBJECT_LISTS there)
const NO_SHAFT = 15; // None for a light shaft, Rainbow for the rest
const wordIs = (v, word) => line(v).toLowerCase() === word.toLowerCase();
const countOf = (v, or) => (wordIs(v, "Unlimited") ? 7 : num(v, or));
const colorOf = (v, k, or) => {
  if (isNum(v)) return v;
  const n = COLOR.findIndex((c, i) => wordIs(v, k === "lightShaft" && i === NO_SHAFT ? "None" : c));
  return n < 0 ? or : n;
};
// isFirst: whether it's from the format's version 1, where a cooldown left out was none (course-maker/import.js DATA_VERSION)
const USUAL_COOLDOWN = 5;
function abilitiesOf(row, isFirst) {
  const a = Array.isArray(row.abilities) && row.abilities.length >= 2 && row.abilities.every(isNum) ? row.abilities : null;
  if (a) return { grapples: a[0], piledriver: a[a.length - 1] ? 1 : 0 };
  const grapples = countOf(row.grapples, null);
  const unsaid = isFirst ? 0 : USUAL_COOLDOWN;
  return grapples === null ? { grapples: null, piledriver: null } : { grapples: grapples + 8 * num(row.grappleCooldown ?? row.cooldown, unsaid), piledriver: row.piledriver ? 1 : 0 };
}
const rulesOf = (row) => (isNum(row.rules) ? row.rules
  : Number(Object.keys(FREEWALK).find((n) => wordIs(row.freewalk, FREEWALK[n])) || 0) + 8 * ((countOf(row.bhops, 1) + 7) % 8));
const kindOf = (v) => (isNum(v) ? v : KINDS.find((k) => wordIs(v, OBJECTS[k])));
const ownColors = (v) => Object.keys(COLORS).map((k, i) => {
  if (Array.isArray(v)) return num(v[i]);
  const c = isObj(v) ? colorOf(v[k], k, null) : null;
  return c === null ? 0 : c + 1;
});

// A checkpoint with its key, the same for two that are the same, whatever order their kinds of objects are in
const keyed = (row) => { const cp = { ...row, objects: [...row.objects].sort((a, b) => a.kind - b.kind) }; return { ...cp, key: JSON.stringify(cp) }; };
function readCp(row, isFirst) {
  return keyed({
    // Some had other names until 2026-12-30, here, in readSave, and in lobbyFrom (DATA_RENAMES and CP_RENAMES in course-maker/import.js)
    at: vec(row.at), ...abilitiesOf(row, isFirst), ring: num(row.ringSize ?? row.ring, null), endRing: num(row.endRingSize ?? row.endRing, null), landing: vec(row.endRingAt ?? row.landing),
    rules: rulesOf(row), colors: ownColors(row.colors),
    // Each { kind, at, size: its own, or null for a goal orb at the course's }
    objects: [...Object.entries(LISTS).flatMap(([k, kind]) => rows(row[k]).map((o) => ({ kind, at: vec(o.at), size: num(o.size) || (kind === ORB ? null : 0) }))),
      // All but the goal orbs were in one list until 2026-12-29
      ...rows(row.objects).filter((o) => KINDS.includes(kindOf(o.kind))).map((o) => ({ kind: kindOf(o.kind), at: vec(o.at), size: num(o.size) }))],
  });
}
// Its text hints, [{ cp, text }] by checkpoint: each in its checkpoint, or in a list for one that isn't in any, which all of them
// were in until 2026-12-29, in the details themselves (course-maker/import.js hintsIn)
const textHints = (data, list) => [...rows(data.checkpoints).map((row, cp) => ({ cp, text: row.hintText })), ...rows(data.hintTexts), ...rows(list)]
  .filter((h) => Number.isInteger(h.cp) && typeof h.text === "string").map(({ cp, text }) => ({ cp, text })).sort((a, b) => a.cp - b.cp);
// A save's text → { d: all of it, inDetails: whether that's a form's details, data: the course data in it }, or null when it can't be read
function openSave(text) {
  const d = parse(text);
  if (!d) return null;
  const inDetails = d.detailsVersion !== undefined || d.ballkourDetails !== undefined;
  // In quotes, it's a layout that isn't course data (see scDetailsText in index.html)
  const data = !inDetails ? d : isObj(d.courseData) ? d.courseData : typeof d.courseData === "string" ? parse(d.courseData) : {};
  return data ? { d, inDetails, data } : null;
}
function lobbyFrom({ d, inDetails, data }) {
  const l = [inDetails ? d.lobby : null, data.lobby].find(isObj);
  return { spot: vec(l && (l.at ?? l.spot)), angle: num(l && l.angle), tilt: num(l && l.tilt) };
}
// Where the usual lobby is: this far above CP 0 (at: where that is)
const LOBBY_HEIGHT = 500; // m, the game's (src/engine/lobby.opy)
export const usualLobby = (at) => [at[0], round(at[1] + LOBBY_HEIGHT), at[2]];
// Where a save's text has its lobby → { spot (null for the usual one), angle, tilt }, or null when it was never moved or
// turned, or the text can't be read
export function savedLobby(text) {
  const save = openSave(text), l = save && lobbyFrom(save);
  return l && (l.spot || l.angle || l.tilt) ? l : null;
}
// → what's compared, or null when it can't be read
function readSave(text) {
  const save = openSave(text);
  if (!save) return null;
  const { d, inDetails, data } = save;
  const [point, sizes, courseColors] = [data.controlPoint ?? data.point, data.defaultSizes ?? data.sizes, data.defaultColors ?? data.colors];
  const pick = (from, or) => Object.fromEntries(Object.entries(or).map(([k, v]) => [k, num(isObj(from) ? from[k] : v, v)]));
  const colors = Object.fromEntries(Object.entries(COLORS).map(([k, v]) => [k, colorOf(isObj(courseColors) ? courseColors[k] : v, k, v)]));
  return {
    team: data.team === 2 ? 2 : 1, mode: line(data.mode),
    point: Number.isInteger(point) && point > 0 && point < 4 ? point : 0,
    lobby: lobbyFrom(save),
    sizes: pick(sizes, SIZES), colors,
    cps: rows(data.checkpoints).map((row) => readCp(row, (data.courseDataVersion ?? data.ballkourCourse) === 1)),
    hints: new Map(rows(data.hintEffects || data.hints).filter((h) => Number.isInteger(h.cp)).map((h) => [h.cp, JSON.stringify([h.points, h.times, h.actions, Array.isArray(h.anchors) ? h.anchors.map(anchorOf) : h.anchors], (k, v) => (isNum(v) ? round(v) : v))])),
    hintTexts: textHints(data, inDetails ? d.hintTexts : null),
    difficulty: inDetails ? line(d.difficulty) : "", description: inDetails ? line(d.description) : "", video: inDetails ? line(d.video) : "",
    notes: notesIn(text),
  };
}

// An export's lines, as cleanExport in worker.js keeps them → the same (only its layout), or null when it isn't whole
// (course-maker/import.js parseExport)
function readExport(raw) {
  const cps = [], objects = new Map(), hints = new Map(), open = new Map(), nums = (t) => (t.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) || []).map(Number);
  let d = null, last = null, point = 0, team = 1;
  for (const l of String(raw || "").split("\n")) {
    const m = /^editor export ([a-z]+) ?(.*)$/.exec(l.trim());
    if (!m) continue;
    const [, kind, rest] = m, v = kind === "author" || kind === "map" || kind === "mode" || kind === "course" ? [] : nums(rest);
    if (kind === "start") d = v;
    else if (kind === "team") team = v[0] === 2 ? 2 : 1;
    else if (kind === "point") point = v[0] > 0 && v[0] < 4 ? v[0] : 0;
    else if (kind === "cp" && v.length >= 12) cps[v[0]] = v.slice(1);
    else if (kind === "last" && v.length >= 4) last = v;
    // kind, size, strength, location. Goal orbs were lines of their own until 2026-11-26: location, size
    else if ((kind === "object" && v.length >= 7 && (v[1] === ORB || KINDS.includes(v[1]))) || (kind === "orb" && v.length >= 5)) {
      const o = kind === "orb" ? [ORB, v[4], v[4], ...v.slice(1, 4)] : v.slice(1);
      if (!objects.has(v[0])) objects.set(v[0], []);
      objects.get(v[0]).push(o);
    } else if (kind === "hint") {
      const [, cp, step] = /^(\d+) (\w+)/.exec(rest) || [], n = Number(cp), had = open.get(n);
      if (step === "start") open.set(n, { count: v[1], points: [], actions: [] });
      else if (had && (step === "point" || step === "points")) had.points.push(...v.slice(1).map(round));
      else if (had && step === "action") had.actions.push([...v.slice(1, 4), ...(anchorOf(v.slice(4)) || [])].map(round));
      else if (had && step === "end") {
        if (had.points.length === had.count * 4 && had.count >= 2) {
          const at = had.points.flatMap((t, i) => (i % 4 ? [] : [[t, had.points.slice(i + 1, i + 4)]]));
          hints.set(n, JSON.stringify([at.map(([, p]) => p), at.map(([t]) => t), had.actions]));
        }
        open.delete(n);
      }
    }
  }
  if (!d || !last || !cps.length || Array.from(cps).some((v) => !v)) return null;
  const or = (n, v) => (isNum(n) ? round(n) : v);
  const sizes = { ring: or(d[1], SIZES.ring), goalOrb: or(d[2], SIZES.goalOrb), endRing: or(d[3], SIZES.endRing) };
  const colors = { ring: or(d[4], COLORS.ring), endRing: or(d[5], COLORS.endRing), lightShaft: or(d[6], COLORS.lightShaft) };
  const own = (n, k) => (Math.abs(n - sizes[k]) <= SAME ? null : round(n));
  const objectsOf = (i) => (objects.get(i) || []).map(([kind, size, , ...at]) => ({ kind, at: at.map(round), size: kind === ORB ? own(size, "goalOrb") : round(size) }));
  const near = (x, y) => x.every((n, i) => Math.abs(n - y[i]) <= SAME);
  const all = cps.map((v, i) => {
    const next = (cps[i + 1] || last).slice(0, 3), landing = v.slice(8, 11);
    return keyed({ at: v.slice(0, 3).map(round), grapples: Math.round(v[3]), piledriver: Math.round(v[5]) ? 1 : 0, ring: own(v[6], "ring"), endRing: own(v[7], "endRing"),
      landing: near(landing, next) ? null : landing.map(round), rules: Math.round(num(v[11])), colors: [12, 13, 14].map((k) => Math.round(num(v[k]))), objects: objectsOf(i) });
  });
  // The finish has only its spot and its ring, as what's after those is for a checkpoint after it, in the course maker
  all.push(keyed({ at: last.slice(0, 3).map(round), grapples: null, piledriver: null, ring: own(last[3], "ring"), endRing: null, landing: null, rules: 0, colors: [Math.round(num(last[4])), 0, 0], objects: objectsOf(cps.length) }));
  return { team, point, sizes, colors, cps: all, hints };
}

/* Which checkpoint of b each of a's is, as a diff lines them up, so one put in or taken out in the middle doesn't make
   every one after it look changed: [[i in a or -1, j in b or -1]], in order. The same one costs nothing, taking one out or
   putting one in costs 1, and one that's changed 1 to 2, more the farther it moved, up to 50 m, where it's another one. */
const MOVED_FAR = 50, MOST_CELLS = 250000;
const apart = (p, q) => (p && q ? Math.hypot(...p.map((n, i) => n - q[i])) : 0);
function lineUp(a, b) {
  let from = 0, end = 0;
  while (from < a.length && from < b.length && a[from].key === b[from].key) from++;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end].key === b[b.length - 1 - end].key) end++;
  const n = a.length - from - end, m = b.length - from - end, out = [];
  for (let i = 0; i < from; i++) out.push([i, i]);
  if (n * m > MOST_CELLS) {
    for (let i = 0; i < n; i++) out.push([from + i, -1]);
    for (let j = 0; j < m; j++) out.push([-1, from + j]);
  } else {
    // cost[i][j]: the least it takes to turn a's from i on into b's from j on
    const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const both = (i, j) => {
      const x = a[from + i], y = b[from + j], far = apart(x.at, y.at);
      return x.key === y.key ? 0 : far > MOVED_FAR ? 3 : 1 + far / MOVED_FAR;
    };
    for (let i = n; i >= 0; i--) for (let j = m; j >= 0; j--) {
      if (i === n || j === m) cost[i][j] = n - i + m - j;
      else cost[i][j] = Math.min(cost[i + 1][j + 1] + both(i, j), cost[i + 1][j] + 1, cost[i][j + 1] + 1);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && cost[i][j] === cost[i + 1][j + 1] + both(i, j)) out.push([from + i++, from + j++]);
      else if (i < n && (j === m || cost[i][j] === cost[i + 1][j] + 1)) out.push([from + i++, -1]);
      else out.push([-1, from + j++]);
    }
  }
  for (let k = end; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

// What's in one list and not the other, each as many times as it's there more often → [only in a, only in b]
function only(a, b) {
  const left = new Map(), gone = [], added = [];
  for (const x of b) left.set(x, (left.get(x) || 0) + 1);
  for (const x of a) if (left.get(x)) left.set(x, left.get(x) - 1); else gone.push(x);
  for (const [x, n] of left) for (let i = 0; i < n; i++) added.push(x);
  return [gone, added];
}
// The objects of one kind at one checkpoint, x before and y after: which is which goes by where they are, the nearest
// first, up to MOVED_FAR. sizeOf: [x's, y's], how big one is.
function objectsChanged(kind, x, y, sizeOf) {
  const sizes = (p, q) => [sizeOf[0](p), sizeOf[1](q)];
  // One that has the course's size still does when the course's changed, which its settings say
  const same = (p, q) => p.size === q.size || sizes(p, q)[0] === sizes(p, q)[1];
  const spot = (o) => JSON.stringify(o.at), left = new Map(), said = new Map(), gone = [];
  const say = (how) => said.set(how, (said.get(how) || 0) + 1);
  for (const q of y) left.set(spot(q), [...(left.get(spot(q)) || []), q]);
  for (const p of x) {
    const there = left.get(spot(p)) || [], i = Math.max(0, there.findIndex((q) => same(p, q)));
    if (!there.length) { gone.push(p); continue; }
    const [q] = there.splice(i, 1);
    if (!same(p, q)) say("Resized");
  }
  const added = [...left.values()].flat(), near = [];
  if (gone.length * added.length <= MOST_CELLS) gone.forEach((p, i) => added.forEach((q, j) => { const far = apart(p.at, q.at); if (p.at && q.at && far <= MOVED_FAR) near.push([far, i, j]); }));
  const wasAt = new Set(), isAt = new Set();
  for (const [far, i, j] of near.sort((p, q) => p[0] - q[0])) {
    if (wasAt.has(i) || isAt.has(j)) continue;
    wasAt.add(i);
    isAt.add(j);
    if (far > 2 * SAME) say("Moved");
    if (!same(gone[i], added[j])) say("Resized");
  }
  const count = [["Added", added.length - isAt.size], ["Removed", gone.length - wasAt.size]].filter(([, n]) => n);
  return [...count.map(([how, n]) => ["objects", kind, n, how]), ...[...said].map(([how, n]) => ["objects", kind, n, how])];
}
/* What changed at one checkpoint, x in layout a and y in b, each [what, …], without how far anything moved or its sizes, which
   only made the log longer (user, 2026-12-30):
     ["moved"]
     ["grapples" (as its abilities have it: how many, 7 for unlimited, + 8 a second of cooldown), from, to]
     ["grappleCooldown" (in seconds, with as many grapples as before, or none: user, 2026-12-30), from, to]
     ["piledriver" (1 or 0), from, to], ["ring" (its start ring) or "endRing", "Resized"]
     ["ringColor", "endRingColor", or "lightShaftColor" (the game's number), from, to]
     ["landing", "Added", "Removed", or "Moved"] (where its end ring is, when that isn't on the next checkpoint. "Added" is also
       when that one moved and the ring stayed, so it isn't always the ring that moved)
     ["freewalk" (0 off, 2 while grappling or at fireball speed, 4 on, 6 only at fireball speed), from, to]
     ["bhops" (how many, or -1 for unlimited), from, to]
     ["objects", kind (12: goal orbs), how many, "Added", "Removed", "Moved", or "Resized"] */
function cpChanged(x, y, a, b) {
  const far = apart(x.at, y.at), to = (what, p, q) => (p === q ? [] : [[what, p, q]]);
  const own = (cp, k, i, save) => (cp.colors[i] ? cp.colors[i] - 1 : save.colors[k]);
  const grapples = (p, q) => (p % 8 !== q % 8 ? to("grapples", p, q) : to("grappleCooldown", Math.floor(p / 8), Math.floor(q / 8)));
  const freewalk = (n) => (n % 8) & 6, bhops = (n) => [1, 2, 3, 4, 5, 0, -1, 0][Math.floor(n / 8) % 8];
  return [
    ...(far > 2 * SAME ? [["moved"]] : []),
    // The finish has no abilities of its own, so one that was the finish, or is now, has none to compare
    ...(x.grapples === null || y.grapples === null ? [] : [...grapples(x.grapples, y.grapples), ...to("piledriver", x.piledriver, y.piledriver)]),
    // Only where its own changed, as the course's say so once for all of them
    ...["ring", "endRing"].flatMap((k) => (x[k] === y[k] || round(x[k] ?? a.sizes[k]) === round(y[k] ?? b.sizes[k]) ? [] : [[k, "Resized"]])),
    ...Object.keys(COLORS).flatMap((k, i) => (x.colors[i] === y.colors[i] ? [] : to(`${k}Color`, own(x, k, i, a), own(y, k, i, b)))),
    // The finish has no end ring either
    ...(x.grapples === null || y.grapples === null || JSON.stringify(x.landing) === JSON.stringify(y.landing) ? [] : [["landing", !x.landing ? "Added" : !y.landing ? "Removed" : "Moved"]]),
    ...to("freewalk", freewalk(x.rules), freewalk(y.rules)),
    ...to("bhops", bhops(x.rules), bhops(y.rules)),
    ...[ORB, ...KINDS].flatMap((kind) => objectsChanged(kind, ...[x, y].map((cp) => cp.objects.filter((o) => o.kind === kind)), [a, b].map((save) => (o) => o.size ?? save.sizes.goalOrb))),
  ];
}
/* Whether two hints (JSON of [points, times, actions, …], from readSave or readExport) are the same recording. One just
   recorded has a point every 0.1 s, and the course made from it keeps only its keyframes, some of those same points
   (simplify in course-maker/import.js), so that's what the game logs from then on. That isn't a change to the hint. */
const RAW_STEP = 0.15; // s, the longest between two points of one just recorded (keyframes in course-maker/import.js)
function sameHint(x, y) {
  if (x === y) return true;
  const [a, b] = [x, y].map((h) => JSON.parse(h));
  if (![a, b].every(([points, times]) => Array.isArray(points) && Array.isArray(times) && points.length === times.length && times.length > 1 && times.every(isNum))) return false;
  if (JSON.stringify(a.slice(2)) !== JSON.stringify(b.slice(2))) return false;
  const [all, few] = a[1].length > b[1].length ? [a, b] : [b, a], ends = ([, times]) => [times[0], times[times.length - 1]];
  const raw = all[1].every((t, i) => !i || t - all[1][i - 1] <= RAW_STEP);
  const at = ([points, times]) => times.map((t, i) => JSON.stringify([t, points[i]])), had = new Set(at(all));
  return raw && few[1].length < all[1].length && String(ends(all)) === String(ends(few)) && at(few).every((p) => had.has(p));
}
// Numbers in order, next to each other as one: [3, 4, 5, 8] → ["3–5", "8"]
function spans(list) {
  const out = [];
  for (const n of [...list].sort((x, y) => x - y)) if (out.length && out[out.length - 1][1] === n - 1) out[out.length - 1][1] = n; else out.push([n, n]);
  return out.map(([x, y]) => (x === y ? String(x) : `${x}–${y}`));
}

/* Two layouts (from readSave or readExport) → { settings: [[what, from, to]] (team: 1 or 2, whose spawn it is; point: 0 to 3, 0 for none; ringSize,
   goalOrbSize, and endRingSize in m; ringColor, endRingColor, and lightShaftColor), cps: { gone, added: [spans of
   checkpoints, "3–5" or "8"], changed: [[spans, cpChanged]] }, hints (the recorded ones): { gone, added, changed:
   [spans] }, nowAt: which checkpoint each of a's is now, a Map }. A checkpoint that's gone has the number it had, and the
   others the one they have now. */
function compare(a, b) {
  const pairs = lineUp(a.cps, b.cps), nowAt = new Map(pairs.filter(([i]) => i >= 0));
  // Each hint with the checkpoint it was on
  const hadHint = new Map([...a.hints].filter(([cp]) => (nowAt.get(cp) ?? -1) >= 0).map(([cp, h]) => [nowAt.get(cp), h]));
  // The same change at more than one is said once, with all of them
  const changed = new Map();
  for (const [i, j] of pairs) {
    const what = i < 0 || j < 0 || a.cps[i].key === b.cps[j].key ? [] : cpChanged(a.cps[i], b.cps[j], a, b), key = JSON.stringify(what);
    if (what.length) changed.set(key, [...(changed.get(key) || []), j]);
  }
  const size = (k) => [`${k}Size`, a.sizes[k], b.sizes[k]], shade = (k) => [`${k}Color`, a.colors[k], b.colors[k]];
  return {
    // In the order they're shown (user, 2026-12-29)
    settings: [["team", a.team, b.team], ["point", a.point, b.point], size("ring"), shade("ring"), size("endRing"), shade("endRing"),
      size("goalOrb"), shade("lightShaft")].filter(([, x, y]) => x !== y),
    cps: {
      gone: spans(pairs.filter(([, j]) => j < 0).map(([i]) => i)), added: spans(pairs.filter(([i]) => i < 0).map(([, j]) => j)),
      changed: [...changed].map(([what, at]) => [spans(at), JSON.parse(what)]),
    },
    hints: {
      gone: spans([...a.hints.keys()].filter((cp) => !b.hints.has(nowAt.get(cp)))), added: spans([...b.hints.keys()].filter((cp) => !hadHint.has(cp))),
      changed: spans([...b.hints].filter(([cp, h]) => hadHint.has(cp) && !sameHint(hadHint.get(cp), h)).map(([cp]) => cp)),
    },
    nowAt,
  };
}
// A published course's layout before and after, an export's text each → { settings, cps, hints }, or null when either
// can't be read
export function layoutChanges(was, now) {
  const a = readExport(was), b = readExport(now);
  if (!a || !b) return null;
  const { settings, cps, hints } = compare(a, b);
  return { settings, cps, hints };
}
/* A WIP course's before and after, a save's text each → the same, and: mode, lobby, difficulty, description, and
   video: [from, to], or null when it's the same (each lobby has usual too: where its usual spot is, or null without a CP 0); hintTexts: [from, to] (with from's checkpoints as they're numbered now),
   or null; notes: [gone, added] (the makers' comments), or null. Null when either can't be read. */
export function textChanges(was, now) {
  const a = readSave(was), b = readSave(now);
  if (!a || !b) return null;
  const { settings, cps, hints, nowAt } = compare(a, b);
  // One whose checkpoint is gone went with it
  const texts = a.hintTexts.filter((h) => (nowAt.get(h.cp) ?? h.cp) >= 0).map((h) => ({ ...h, cp: nowAt.get(h.cp) ?? h.cp }));
  const pair = (x, y) => (JSON.stringify(x) === JSON.stringify(y) ? null : [x, y]), notes = only(a.notes, b.notes);
  const out = {
    settings, cps, hints, hintTexts: pair(texts, b.hintTexts), notes: notes.some((n) => n.length) ? notes : null,
    ...Object.fromEntries(["mode", "lobby", "difficulty", "description", "video"].map((k) => [k, pair(a[k], b[k])])),
  };
  // Only once they're compared, as moving CP 0 isn't a change to the lobby
  if (out.lobby) out.lobby = [a, b].map((x) => ({ ...x.lobby, usual: x.cps.length && x.cps[0].at ? usualLobby(x.cps[0].at) : null }));
  return out;
}

/* ---------- In English ---------- */
const color = (what, n) => (n === NO_SHAFT && what === "lightShaftColor" ? "None" : COLOR[n] || "Another color");
const NAMES = { grappleCooldown: "grapple cooldown", ring: "start ring", endRing: "end ring", ringColor: "start ring color", endRingColor: "end ring color", lightShaftColor: "light shaft color", ringSize: "start ring size", goalOrbSize: "goal orb size", endRingSize: "end ring size", team: "spawn", point: "control point" };
const value = (what, n) => (what === "grapples" ? (n % 8 === 7 ? "unlimited" : String(n % 8)) + (n >= 8 ? ` (${Math.floor(n / 8)} s cooldown)` : "")
  : what === "grappleCooldown" ? `${n} s` : what === "piledriver" ? (n ? "on" : "off") : what === "freewalk" ? FREEWALK[n] : what === "bhops" ? (n < 0 ? "unlimited" : String(n))
  : what === "team" ? `Team ${n}` : what === "point" ? ["None", "First", "Second", "Third"][n] : what.endsWith("Color") ? color(what, n) : `${n} m`);
function itemInWords([what, x, y, how]) {
  if (what === "moved") return "moved";
  if (what === "ring" || what === "endRing") return `${NAMES[what]} resized`;
  if (what === "landing") return `end ring ${{ Added: "no longer on the next CP", Removed: "now on the next CP" }[x] || "moved"}`;
  if (what !== "objects") return `${NAMES[what] || what} ${value(what, x)} → ${value(what, y)}`;
  return `${y} ${OBJECTS[x]}${s(y)} ${how.toLowerCase()}`;
}
const marked = (sign, list) => list.map((n) => `${sign}CP${n.includes("–") ? "s" : ""} ${n}`);
// cps and hints as lines: "-" for what's gone, "+" for what's new, and what changed at the rest
export const cpsInWords = ({ gone, added, changed }) => [...marked("- ", gone), ...marked("+ ", added), ...changed.map(([at, what]) => `CP${at.length > 1 || at[0].includes("–") ? "s" : ""} ${at.join(", ")}: ${what.map(itemInWords).join(", ")}`)];
export const hintsInWords = ({ gone, added, changed }) => [...marked("- ", gone), ...marked("+ ", added), ...marked("", changed).map((l) => `${l}: changed`)];
// One of settings → [its name, from, to]
export const settingInWords = ([what, x, y]) => [NAMES[what][0].toUpperCase() + NAMES[what].slice(1), value(what, x), value(what, y)];
