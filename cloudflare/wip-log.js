/* What changed between two saves of a WIP course, for Ballkyrie's DM to its makers (see "WIP courses" in worker.js): from
   the two texts (a course form's details or course data, as Make a course writes them, see "Course data" in
   editor/import.js) to lines like a commit's: "+" for what's new, "-" for what's gone, and "from → to" for what changed at one checkpoint.
   The text is whatever a maker typed, so anything in it that isn't what it should be is read as if it wasn't there. */

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const num = (v, or = 0) => (isNum(v) ? v : or);
const vec = (v) => (Array.isArray(v) && v.length === 3 && v.every(isNum) ? v : null);
const rows = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
const line = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const round = (n) => Math.round(n * 100) / 100;
const s = (n) => (n === 1 ? "" : "s");

// The course's own sizes and colors when its text doesn't say (editor/import.js TEMPLATE_DEFAULTS)
const SIZES = { ring: 2.5, goalOrb: 1, endRing: 2.5 }, COLORS = { ring: 0, endRing: 16, lightShaft: 13 };
const SIZE_NAMES = { ring: "ring", goalOrb: "goal orb", endRing: "end ring" }, COLOR_NAMES = { ring: "ring", endRing: "end ring", lightShaft: "light shaft" };
// The game's numbers (editor/import.js COLOR_NOTES and CP_NOTES)
const COLOR = ["White", "Yellow", "Lime Green", "Green", "Turquoise", "Aqua", "Sky Blue", "Blue", "Violet", "Purple", "Rose", "Red", "Orange", "Gray", "Black", "Rainbow", "Color Cycle"];
const color = (n, k) => (n === 15 && k === "lightShaft" ? "None" : COLOR[n] || "Another color");
const FREEWALK = { 0: "Off", 2: "Grapple/Fireball", 4: "On", 6: "Fireball" };
const BHOPS = [1, 2, 3, 4, 5, 0, "unlimited", "no"];
const KINDS = { 0: "Anti-Orb", 10: "Grapple Orb", 11: "Anti-Grapple Orb", 13: "Freewalk Cloud" };
const grapples = (n) => (n % 8 === 7 ? "unlimited" : String(n % 8)) + (n >= 8 ? ` (${Math.floor(n / 8)} s cooldown)` : "");

// Comments in the text, and the text without them (editor/import.js withoutNotes)
const NOTES = /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const withoutNotes = (text) => text.replace(NOTES, (m) => (m[0] === '"' ? m : " "));
const notesIn = (text) => [...text.matchAll(NOTES)].map(([m]) => m).filter((m) => m[0] !== '"')
  .map((m) => line(m.startsWith("//") ? m.slice(2) : m.slice(2, -2))).filter(Boolean);
const parse = (text) => { try { const d = JSON.parse(withoutNotes(text)); return isObj(d) ? d : null; } catch (e) { return null; } };

function readCp(row) {
  const a = Array.isArray(row.abilities) && row.abilities.length >= 2 && row.abilities.every(isNum) ? row.abilities : null;
  const cp = {
    at: vec(row.at), grapples: a && a[0], piledriver: a && a[a.length - 1], ring: num(row.ring, null), endRing: num(row.endRing, null), landing: vec(row.landing),
    rules: num(row.rules), colors: [0, 1, 2].map((i) => num(Array.isArray(row.colors) ? row.colors[i] : 0)),
    orbs: rows(row.goalOrbs).map((o) => JSON.stringify([vec(o.at), num(o.size)])),
    objects: rows(row.objects).filter((o) => Object.hasOwn(KINDS, String(o.kind))).map((o) => [o.kind, JSON.stringify([vec(o.at), num(o.size), num(o.value, num(o.size))])]),
  };
  return { ...cp, key: JSON.stringify(cp) };
}
// A save's text → what's compared, or null when it can't be read
function readSave(text) {
  const d = parse(text);
  if (!d) return null;
  const inDetails = d.detailsVersion !== undefined || d.ballkourDetails !== undefined;
  // In quotes, it's a layout that isn't course data (see scDetailsText in index.html)
  const data = !inDetails ? d : isObj(d.courseData) ? d.courseData : typeof d.courseData === "string" ? parse(d.courseData) : {};
  if (!data) return null;
  const pick = (from, or) => Object.fromEntries(Object.entries(or).map(([k, v]) => [k, num(isObj(from) ? from[k] : v, v)]));
  const l = [inDetails ? d.lobby : null, data.lobby].find(isObj);
  return {
    team: data.team === 2 ? 2 : 1, point: Number.isInteger(data.point) && data.point > 0 && data.point < 4 ? data.point : 0, mode: line(data.mode),
    lobby: { spot: vec(l && l.spot), angle: num(l && l.angle), tilt: num(l && l.tilt) },
    sizes: pick(data.sizes, SIZES), colors: pick(data.colors, COLORS),
    cps: rows(data.checkpoints).map(readCp),
    hints: new Map(rows(data.hintEffects || data.hints).filter((h) => Number.isInteger(h.cp)).map((h) => [h.cp, JSON.stringify([h.points, h.times, h.actions, h.anchors])])),
    hintTexts: inDetails ? rows(d.hintTexts).filter((h) => Number.isInteger(h.cp) && typeof h.text === "string") : [],
    difficulty: inDetails ? line(d.difficulty) : "", description: inDetails ? line(d.description) : "", video: inDetails ? line(d.video) : "",
    notes: notesIn(text),
  };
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

const to = (what, x, y) => (x === y ? [] : [`${what} ${x} → ${y}`]);
// What's in one list and not the other, each as many times as it's there more often → [only in a, only in b]
function only(a, b) {
  const left = new Map(), gone = [], added = [];
  for (const x of b) left.set(x, (left.get(x) || 0) + 1);
  for (const x of a) if (left.get(x)) left.set(x, left.get(x) - 1); else gone.push(x);
  for (const [x, n] of left) for (let i = 0; i < n; i++) added.push(x);
  return [gone, added];
}
// "2 Goal Orbs added, 1 changed", for one kind of object at one checkpoint
function objectsChanged(name, a, b) {
  const [gone, added] = only(a, b), changed = Math.min(gone.length, added.length), more = b.length - a.length;
  const said = [[Math.abs(more), more > 0 ? "added" : "removed"], [changed, "changed"]].filter(([n]) => n);
  return said.length ? [said.map(([n, how], i) => (i ? `${n} ${how}` : `${n} ${name}${s(n)} ${how}`)).join(", ")] : [];
}
// What changed at one checkpoint, x in save a and y in save b
function cpChanged(x, y, a, b) {
  const far = apart(x.at, y.at), of = (cp, k) => cp.objects.filter(([kind]) => kind === k).map(([, o]) => o);
  const size = (k) => to(SIZE_NAMES[k], `${round(x[k] ?? a.sizes[k])} m`, `${round(y[k] ?? b.sizes[k])} m`);
  const colorOf = (save, cp, k, i) => color(cp.colors[i] ? cp.colors[i] - 1 : save.colors[k], k);
  return [
    ...(far >= 0.01 ? [`moved ${round(far)} m`] : []),
    // The finish has no abilities of its own, so one that was the finish, or is now, has none to compare
    ...(x.grapples === null || y.grapples === null ? [] : [...to("grapples", grapples(x.grapples), grapples(y.grapples)), ...to("piledriver", x.piledriver ? "on" : "off", y.piledriver ? "on" : "off")]),
    // Only where its own changed, as the course's say so once for all of them
    ...["ring", "endRing"].flatMap((k) => (x[k] === y[k] ? [] : size(k))),
    ...Object.keys(COLORS).flatMap((k, i) => (x.colors[i] === y.colors[i] ? [] : to(`${COLOR_NAMES[k]} color`, colorOf(a, x, k, i), colorOf(b, y, k, i)))),
    ...(JSON.stringify(x.landing) === JSON.stringify(y.landing) ? [] : [!x.landing ? "landing added" : !y.landing ? "landing removed" : "landing moved"]),
    ...to("freewalk", FREEWALK[x.rules % 8] || "Off", FREEWALK[y.rules % 8] || "Off"),
    ...to("bhops", BHOPS[Math.floor(x.rules / 8) % 8], BHOPS[Math.floor(y.rules / 8) % 8]),
    ...objectsChanged("Goal Orb", x.orbs, y.orbs),
    ...Object.keys(KINDS).flatMap((k) => objectsChanged(KINDS[k], of(x, Number(k)), of(y, Number(k)))),
  ];
}
// Numbers in order, next to each other as one: [3, 4, 5, 8] → ["3–5", "8"]
function spans(list) {
  const out = [];
  for (const n of list) if (out.length && out[out.length - 1][1] === n - 1) out[out.length - 1][1] = n; else out.push([n, n]);
  return out.map(([x, y]) => (x === y ? String(x) : `${x}–${y}`));
}
const marked = (sign, list) => spans(list).map((n) => `${sign} CP${n.includes("–") ? "s" : ""} ${n}`);

/* was and now: a save's text each → what changed: { settings: [[name, from, to]] (as text to show), lobby: [from, to] or
   null, checkpoints, hints: [line], hintTexts: [from, to] (with from's checkpoints as they're numbered now) or null,
   difficulty, description, video: [from, to] or null, notes: [gone, added] (the makers' comments) }, or null when either
   can't be read. A checkpoint that's gone has the number it had, and the others the one they have now. */
export function wipChanges(was, now) {
  const a = readSave(was), b = readSave(now);
  if (!a || !b) return null;
  const pairs = lineUp(a.cps, b.cps), nowAt = new Map(pairs.filter(([i]) => i >= 0));
  const gone = pairs.filter(([, j]) => j < 0).map(([i]) => i), added = pairs.filter(([i]) => i < 0).map(([, j]) => j);
  const changed = pairs.filter(([i, j]) => i >= 0 && j >= 0 && a.cps[i].key !== b.cps[j].key)
    .map(([i, j]) => [j, cpChanged(a.cps[i], b.cps[j], a, b)]).filter(([, what]) => what.length).map(([j, what]) => `CP ${j}: ${what.join(", ")}`);
  // Each hint with the checkpoint it was on
  const hadHint = new Map([...a.hints].filter(([cp]) => (nowAt.get(cp) ?? -1) >= 0).map(([cp, h]) => [nowAt.get(cp), h]));
  const inOrder = (list) => list.sort((x, y) => x - y);
  const hints = [
    ...marked("-", inOrder([...a.hints.keys()].filter((cp) => !b.hints.has(nowAt.get(cp))))),
    ...marked("+", inOrder([...b.hints.keys()].filter((cp) => !hadHint.has(cp)))),
    ...spans(inOrder([...b.hints].filter(([cp, h]) => hadHint.has(cp) && hadHint.get(cp) !== h).map(([cp]) => cp))).map((n) => `CP${n.includes("–") ? "s" : ""} ${n}: changed`),
  ];
  // One whose checkpoint is gone went with it
  const texts = a.hintTexts.filter((h) => (nowAt.get(h.cp) ?? h.cp) >= 0).map((h) => ({ ...h, cp: nowAt.get(h.cp) ?? h.cp }));
  const pair = (x, y) => (JSON.stringify(x) === JSON.stringify(y) ? null : [x, y]), notes = only(a.notes, b.notes);
  const each = (k, names, show) => Object.keys(names).map((x) => [`${names[x][0].toUpperCase()}${names[x].slice(1)} ${k}`, show(a[`${k}s`][x], x), show(b[`${k}s`][x], x)]);
  const point = (n) => ["Any", "First", "Second", "Third"][n];
  return {
    settings: [["Spawn", `Team ${a.team}`, `Team ${b.team}`], ["Control point", point(a.point), point(b.point)], ["Mode", a.mode || "The map's own", b.mode || "The map's own"],
      ...each("size", SIZE_NAMES, (n) => `${round(n)} m`), ...each("color", COLOR_NAMES, color)].filter(([, x, y]) => x !== y),
    lobby: pair(a.lobby, b.lobby),
    checkpoints: [...marked("-", gone), ...marked("+", added), ...changed], hints,
    hintTexts: pair(texts, b.hintTexts),
    difficulty: pair(a.difficulty, b.difficulty), description: pair(a.description, b.description), video: pair(a.video, b.video),
    notes: notes.some((n) => n.length) ? notes : null,
  };
}
