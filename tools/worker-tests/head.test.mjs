// Asking for just a page's headers (HEAD) gets what asking for the page would, without the page.
import test from "node:test";
import assert from "node:assert/strict";
import { makeSite } from "./harness.mjs";

test("HEAD answers like GET, with no body", async () => {
  const site = makeSite();
  for (const where of ["/data/game.json", "/robots.txt", "/code/game", "/nothing-here.txt.nope"]) {
    const get = await site.ask("GET", where), head = await site.ask("HEAD", where);
    assert.equal(head.status, get.status, where);
    assert.equal(head.headers.get("Location"), get.headers.get("Location"), where);
    assert.equal(head.headers.get("Content-Type"), get.headers.get("Content-Type"), where);
    assert.equal(head.body, "", where);
  }
  assert.equal((await site.ask("HEAD", "/data/game.json")).status, 200);
});
