// The member search asks Discord only so often for one account, and answers it already has don't count.
import test from "node:test";
import assert from "node:assert/strict";
import { PLAYER, makeSite } from "./harness.mjs";

test("past the limit, only searches it already knows are answered", async () => {
  let left = 2;
  const site = makeSite({ env: { MEMBERS_LIMIT: { limit: async ({ key }) => { assert.equal(key, PLAYER.id); return { success: left-- > 0 }; } } } });
  const ask = async (q, as = PLAYER) => (await site.ask("GET", `/api/members?q=${q}`, { as })).status;
  assert.equal(await ask("a", null), 401);
  assert.deepEqual([await ask("a"), await ask("a"), await ask("b"), await ask("c"), await ask("b")], [200, 200, 200, 429, 200]);
  assert.equal(site.calls.filter((c) => c.includes("members/search")).length, 2);
});
