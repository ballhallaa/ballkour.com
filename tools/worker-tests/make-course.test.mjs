// Make a course is a section of the home page, at the address it had as a page of its own, with its own link preview
import test from "node:test";
import assert from "node:assert/strict";
import { makeSite } from "./harness.mjs";

test("its older addresses go to /make-course, with the language, and its scripts' to where they are now", async () => {
  const site = makeSite();
  for (const [from, to] of [["/editor", "/make-course"], ["/editor/?lang=de", "/make-course?lang=de"], ["/course-maker", "/make-course"],
    ["/editor/compile-worker.js", "/course-maker/compile-worker.js"]]) {
    const { status, headers } = await site.ask("GET", from);
    assert.deepEqual([status, new URL(headers.get("Location")).href], [301, `https://ballkour.com${to}`], from);
  }
});

test("/make-course is the home page, with a preview of its own", async () => {
  const site = makeSite(), asked = [];
  site.env.ASSETS = { fetch: async (r) => { asked.push(new URL(r.url).pathname); return new Response("the page", { headers: { "Content-Type": "text/html" } }); } };
  // Cloudflare's HTMLRewriter, only noting what the Worker would set where
  const set = {};
  const had = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = class {
    on(where, { element }) {
      element({ append() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute: (k, v) => { set[`${where} ${k}`] = v; }, removeAttribute() {}, setInnerContent: (v) => { set[where] = v; } });
      return this;
    }
    transform(res) { return res; }
  };
  try {
    const { status, body } = await site.ask("GET", "/Make-Course/", { headers: { Accept: "text/html" } });
    assert.deepEqual([status, body], [200, "the page"]);
  } finally { globalThis.HTMLRewriter = had; }
  assert.ok(asked.includes("/") && !asked.some((p) => /editor|make/i.test(p)), asked.join(" "));
  assert.equal(set.title, "Make a course · Ballkour");
  assert.equal(set['link[rel="canonical"] href'], "https://ballkour.com/make-course");
  assert.match(set['meta[name="description"], meta[property="og:description"] content'], /Workshop code/);
});

test("a WIP course's private link is the home page too, kept out of search engines, with a preview that doesn't name it", async () => {
  const site = makeSite();
  site.env.ASSETS = { fetch: async () => new Response("the page", { headers: { "Content-Type": "text/html" } }) };
  const set = {}, had = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = class {
    on(where, { element }) {
      element({ append() {}, hasAttribute: () => false, getAttribute: () => null, setAttribute: (k, v) => { set[`${where} ${k}`] = v; }, removeAttribute() {}, setInnerContent: (v) => { set[where] = v; } });
      return this;
    }
    transform(res) { return res; }
  };
  try {
    const { status, body, headers } = await site.ask("GET", "/courses/wip/0123456789abAAAA-AAAA_AAAAAA", { headers: { Accept: "text/html" } });
    assert.deepEqual([status, body, headers.get("X-Robots-Tag")], [200, "the page", "noindex"]);
    assert.equal((await site.ask("GET", "/make-course", { headers: { Accept: "text/html" } })).headers.get("X-Robots-Tag"), null);
  } finally { globalThis.HTMLRewriter = had; }
});
