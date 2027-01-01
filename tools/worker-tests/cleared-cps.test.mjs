// Which checkpoints a maker has cleared since they last changed them, read from the course maker's log (course-maker/import.js).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const I = createRequire(import.meta.url)("../../course-maker/import.js");
const T = (i) => `[00:00:${String(i).padStart(2, "0")}] `; let k = 0;
const L = (...x) => x.map((l) => T(k++ % 60) + l);
const cp = (i, x, o = "(0, 0, 0)") => `editor export cp ${i} (${x}.00, 1.00, 2.00) (7.00, 1.00, 1.00) 2.00 1.00 (${x + 1}.00, 1.00, 2.00) 0 ${o}`;
const whole = (...ids) => ["editor cleared none", `editor export start ${ids.length} (2, 1, 1) (0, 16, 13) 0`, "editor export course -1 X", "editor export map Hanamura", ...ids.flatMap((x, i) => [cp(i, x), `editor export hint ${i} none`]), "editor export last (9.00, 1.00, 2.00) 2.00 (0, 0, 0) (7, 1, 1) 0", "editor export end 0"];
const D = (n) => `editor export defaults ${n} (2, 1, 1) (0, 16, 13) 0`;
const f = (x) => { const r = I.clearedCps(x.join("\n")); return r && [r.of, r.cleared.join()]; };

test("nothing cleared yet", () => assert.deepEqual(f(L(...whole(1, 2, 3))), [3, ""]));
test("a log from before the game said so", () => assert.deepEqual(f(L(...whole(1, 2, 3).slice(1))), null));
test("cleared ones", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", "editor cleared 2 False")), [3, "0,2"]));
test("moved after it was cleared", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", D(3), cp(0, 5))), [3, ""]));
test("cleared again after it moved", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", D(3), cp(0, 5), "editor cleared 0 False")), [3, "0"]));
test("a new color or hint doesn't count", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", D(3), cp(0, 1, "(3, 0, 0)"), "editor export hint 0 start 2", "editor export hint 0 end")), [3, "0"]));
test("goal orbs recorded on the clear don't count", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 1 True", D(3), cp(1, 2), "editor export object 1 12 1 1 (1, 2, 3)")), [3, "1"]));
test("a goal orb placed after it does", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 1 False", D(3), cp(1, 2), "editor export object 1 12 1 1 (1, 2, 3)")), [3, ""]));
test("one came in before it", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 1 False", "editor export shift 1 1", D(4), cp(1, 7))), [4, "2"]));
test("one went out before it", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 2 False", "editor export shift 0 -1", D(2))), [2, "1"]));
test("a new host's whole course keeps the ones that are the same", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", "editor cleared 1 False", ...whole(1, 6, 3), "editor cleared 2 False")), [3, "0,2"]));
test("a log with its newest lines first", () => assert.deepEqual(f(L(...whole(1, 2, 3), "editor cleared 0 False", "editor cleared 2 False").reverse()), [3, "0,2"]));
test("the course itself reads the same with them in the log", () => assert.equal(I.parseExport(I.latestExport(L(...whole(1, 2, 3), "editor cleared 0 False").join("\n"))).cps.length, 4));
