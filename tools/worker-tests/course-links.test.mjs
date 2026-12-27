// The links into a course (its row, Get code, Edit form, and board) are the home page, which opens what they name.
import test from "node:test";
import assert from "node:assert/strict";
import { makeSite } from "./harness.mjs";

test("a course's links get the page", async () => {
  const site = makeSite();
  for (const where of ["/courses/9", "/courses/9/get-code", "/courses/9/edit", "/courses/9/edit/", "/courses/9-temple-of-anubis/edit", "/courses/9/leaderboard"]) {
    assert.equal((await site.ask("GET", where)).status, 200, where);
  }
  for (const where of ["/courses/9/edits", "/courses/edit/9", "/courses/9/edit/2"]) {
    assert.equal((await site.ask("GET", where)).status, 404, where);
  }
});
