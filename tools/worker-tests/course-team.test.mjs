// Which team a course's players start on, picked in its Edit form: in its course data and its files, and what the post
// about it on Discord and Undo do with it
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { COURSES, PLAYER, cardOf, makeSite } from "./harness.mjs";
const I = createRequire(import.meta.url)("../../course-maker/import.js");

const text = I.courseData(I.readCourseData(JSON.stringify({ ballkourCourse: 1, name: "Hundred", author: "Someone", map: "Hanamura", mode: "Skirmish",
  checkpoints: [{ at: [0, 1, 2], abilities: [7, 1] }, { at: [10, 1, 2], abilities: [0, 1] }, { at: [20, 1, 2] }], hints: [] })));
const lines = (data) => I.latestExport(data).map(([k, r]) => `editor export ${k}${r ? ` ${r}` : ""}`).join("\n") + "\n";
const line = (site) => site.read(COURSES).courses.find((c) => c.n === 100);
const edit = (site, more) => site.post("/api/courses/edit", PLAYER, { id: "100", name: "Hundred", author: "Someone", map: "hanamura", difficulty: "", description: "", video: "", reason: "why", ...more });

test("the team changes in the text, with the rest left as it is", () => {
  const noted = text.replace('"team": 1,', '"team": 1, // "team": 2 was worse'), two = I.dataWithTeam(noted, 2);
  assert.equal(two, noted.replace('"team": 1,', '"team": 2,'));
  assert.equal(I.readCourseData(two).team, 2);
  assert.equal(I.dataWithTeam(two, 1), noted);
  assert.notEqual(I.layoutKey(two), I.layoutKey(text));
  // Text with no team in it is on team 1
  const without = text.replace(/^ {2}"team": 1,\n/m, "");
  assert.equal(I.readCourseData(without).team, 1);
  assert.equal(I.readCourseData(I.dataWithTeam(without, 2)).team, 2);
});

test("a course file goes to team 2 and back, however far away game-settings.opy is", () => {
  for (const at of ["../../", "../../src/"]) {
    const file = `#!mainFile "a.opy"\n#!include "${at}game-settings.opy"\n#!define COURSE_NAME "A"\n`, two = I.withTeam(file, 2);
    assert.match(two, /game-settings\.opy"\n# Players start on team 2.*\n#!allowMacroRedeclaration\n#!define PLAYER_TEAM Team\.2\n/);
    assert.equal(I.withTeam(two, 2), two);
    assert.equal(I.withTeam(two, 1), file);
    // As the game repo's tools/course.py writes it
    assert.equal(I.withTeam(two.replace(" (tools/course_maker.py --team)", ""), 1), file);
  }
});

test("its export, post, and Undo have the team", async () => {
  const site = makeSite();
  await edit(site, { log: lines(text) });
  assert.equal(line(site).team, undefined);
  const { status, body } = await edit(site, { log: lines(I.dataWithTeam(text, 2)) });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.changed, line(site).team], [["layout"], 2]);
  assert.match(site.read(`exports/${line(site).export}.txt`), /^editor export team 2$/m);
  // Only when it changed, in a field of its own
  const said = () => cardOf(site.posts.filter((p) => p.channel === "edits").at(-1)).fields.slice(0, -1).map((f) => [f.name, f.value]);
  const layout = ["Layout", "2 checkpoints, 0 hints"];
  assert.deepEqual(said(), [layout, ["Spawn", "```diff\n- Team 1\n+ Team 2\n```"]]);
  assert.equal((await edit(site, { log: lines(I.dataWithTeam(text.replace("[10, 1, 2]", "[12, 1, 2]"), 2)) })).status, 200);
  assert.deepEqual(said(), [layout, ["Checkpoints", "```diff\nCP 1: moved\n```"]]);
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "back" })).status, 200);
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "100", reason: "back" })).status, 200);
  assert.equal("team" in line(site), false);
  assert.equal((await site.post("/api/courses/undo", PLAYER, { id: "100", redo: true, reason: "again" })).status, 200);
  assert.equal(line(site).team, 2);
  // Back on team 1 by a change, not Undo, and its elements aren't in the post
  await edit(site, { log: lines(text), elements: 29570 });
  assert.equal("team" in line(site), false);
  assert.deepEqual(said(), [layout, ["Spawn", "```diff\n- Team 2\n+ Team 1\n```"]]);
});
