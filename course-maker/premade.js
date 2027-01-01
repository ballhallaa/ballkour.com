/* A course's Workshop code, made ahead of time (tools/course-codes.mjs, see "Codes made ahead" in cloudflare/worker.js),
   with the host's settings put in, so Get code doesn't have to compile it. The home page, the compiler's Web Worker
   (compile-worker.js), and the tool all use this file.

   The settings only add lines to a code: a block for their picks, one for their language, and one for where they start.
   A premade code is what a course compiles to with no settings (text, elements), and those blocks, as the tool found
   them by compiling the course with different settings:
     picks: { at, elements, lines }: each line is its text, or { colors }, { hud: [none, one, more] },
       { hints: [off, on] }, { assist: [off, on] }, or { reset }, by which setting changes it
     hud: { one, more, each }: the elements a list of one adds, and a longer one, plus each for every line in it
     (elements are all counted as if no setting is 0)
     language: { at, elements, lines }
     start: { 1: { at, elements, lines }, 2: …, 3: …, 4: … }
   at is the line of text it goes above, and <0>, <1>… in a line are where the numbers go.

   A code to edit the course (To edit) only takes the host's language, so it's just { text, elements, language:
   { elements, blocks: [{ at, lines }] } }: the lines for their picks, which are all the course's own, and the language's. */
"use strict";
(function (root) {
  const COURSE_COLOR = 17;
  // The host's settings (see hostSettings in compile-worker.js), only whole numbers in range, as they're written into
  // the code, or null when they change nothing
  function hostPicks(host) {
    const int = (v, lo, hi, otherwise) => (Number.isInteger(v) && v >= lo && v <= hi ? v : otherwise);
    const h = host || {};
    const picks = {
      colors: [0, 1, 2].map((k) => int((h.colors || [])[k], 0, COURSE_COLOR, COURSE_COLOR)),
      hud: [...new Set((h.hud || []).filter((v) => int(v, 0, 63, -1) >= 0))].sort((a, b) => a - b),
      language: int(h.language, -1, 99, -1), start: int(h.start, 0, 4, 0),
      hints: h.hints === true ? 1 : 0, assist: h.assist === true ? 1 : 0,
      resetPress: [0, 1].map((k) => (Array.isArray(h.resetPress) && h.resetPress[k] === true ? 1 : 0)),
    };
    const on = picks.colors.some((c) => c !== COURSE_COLOR) || picks.resetPress.some((r) => r) || picks.hud.length ||
      picks.language >= 0 || picks.hints || picks.assist || picks.start;
    return on ? picks : null;
  }
  // How OverPy writes a number: 0 is Null, which is one element less than any other
  const num = (v) => (v === 0 ? "Null" : String(v));
  const put = (line, values) => line.replace(/<(\d)>/g, (_, k) => values[k]);
  function withBlocks(text, blocks) {
    const lines = text.split("\n");
    // From the last one up, so the lines above keep their numbers
    for (const b of [...blocks].sort((a, z) => z.at - a.at)) lines.splice(b.at, 0, ...b.lines);
    return lines.join("\n");
  }
  // { text, elements }, as compiling it with these settings gives it (its names can be other short ones)
  function fillCode(code, host) {
    const p = hostPicks(host);
    if (!p || (!code.picks && p.language < 0)) return { text: code.text, elements: code.elements };
    if (!code.picks) {
      const { elements, blocks } = code.language;
      return { text: withBlocks(code.text, blocks.map((b) => ({ ...b, lines: b.lines.map((l) => put(l, [num(p.language)])) }))), elements: code.elements + elements - (p.language === 0 ? 1 : 0) };
    }
    const many = p.hud.length > 1;
    const lineOf = (l) => {
      if (typeof l === "string") return l;
      if (l.colors) return put(l.colors, p.colors.map(num));
      if (l.hud) return put(l.hud[Math.min(p.hud.length, 2)], [p.hud.map(num).join(", ")]);
      if (l.hints) return l.hints[p.hints];
      if (l.assist) return l.assist[p.assist];
      return put(l.reset, p.resetPress.map(num));
    };
    const blocks = [{ ...code.picks, lines: code.picks.lines.map(lineOf) }];
    if (p.language >= 0) blocks.push({ ...code.language, lines: code.language.lines.map((l) => put(l, [num(p.language)])) });
    if (p.start) blocks.push(code.start[p.start]);
    const zeros = [...p.colors, ...p.hud, p.hints, p.assist, ...(code.picks.lines.some((l) => l.reset) ? p.resetPress : []), p.language].filter((v) => v === 0).length;
    const hud = many ? code.hud.more + code.hud.each * p.hud.length : p.hud.length ? code.hud.one : 0;
    return { text: withBlocks(code.text, blocks), elements: code.elements + hud - zeros + blocks.reduce((sum, b) => sum + b.elements, 0) };
  }
  root.BallkourPremade = { COURSE_COLOR, hostPicks, fillCode };
})(typeof self === "undefined" ? globalThis : self);
