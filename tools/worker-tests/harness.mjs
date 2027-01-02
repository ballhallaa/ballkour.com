/* A stand-in for everything the Worker (cloudflare/worker.js) talks to, so its tests can send it real requests and see
   what it saved and posted, with nothing leaving this computer: the game repo and the private one on GitHub (files,
   commits, and what happens when two people save at once), Discord (members, posts, and DMs), Cloudflare's cache, and
   the PROFILES storage. The Worker's own code runs as it is.

       node --test tools/worker-tests/*.test.mjs

   Needs Node 20 or newer, and no packages. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const REPO = "ballhallaa/ballkour", PRIVATE_REPO = "ballhallaa/ballkour-private";
export const RUNS = "leaderboards/runs.json", HISTORY = "leaderboards/history.json", COURSES = "courses.json", LINKS = "links.json", BROKEN = "leaderboards/broken.json";
export const GUILD = "1212553452283101245";
export const SITE = "https://ballkour.com";

// The Worker, with Cloudflare's own module (only there on Cloudflare) swapped for an empty class
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ballkour-worker-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const dir of ["cloudflare", "course-maker"]) fs.mkdirSync(path.join(tmp, dir));
fs.copyFileSync(path.join(ROOT, "course-maker/course-log.js"), path.join(tmp, "course-maker/course-log.js")); // which the page has too
for (const f of fs.readdirSync(path.join(ROOT, "cloudflare")).filter((x) => x.endsWith(".js"))) {
  fs.writeFileSync(path.join(tmp, "cloudflare", f), fs.readFileSync(path.join(ROOT, "cloudflare", f), "utf8")
    .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }")
    // As a deploy fills it in (cloudflare/compiler.js)
    .replace('COMPILER = ""', 'COMPILER = "test"').replace('PREMADE = ""', 'PREMADE = "test"'));
}
const worker = (await import(pathToFileURL(path.join(tmp, "cloudflare/worker.js")).href)).default;

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s) => Buffer.from(s, "base64").toString("utf8");
const reply = (body, status = 200, headers = {}) => new Response(typeof body === "string" || body === null ? body : JSON.stringify(body), { status, headers });

// People to send requests as. The IDs are made up.
export const PLAYER = { id: "100000000000000001", name: "Player" };
export const OTHER = { id: "100000000000000002", name: "Other" };
export const MOD = { id: "100000000000000003", name: "Mod" };
export const ADMIN = { id: "100000000000000004", name: "Admin" };
export const NEW_COURSE_ROLE = "200000000000000001";
const ROLES = { [MOD.id]: ["1"], [ADMIN.id]: ["2"] };

/* What a post about a course says (courseCard in the Worker), whose text is in Discord's components rather than an embed
   → { title, url, color, description, fields, makers (the line under the box), role (the one it pings, at the very top, if it does), under (what's under the box, in order), size } */
export function cardOf({ components, content, embeds }) {
  if (content !== undefined || embeds !== undefined) throw new Error("it has content or embeds, which Discord turns down with these components");
  const pings = /^<@&(\d+)>$/.exec(components[0].content || ""), [box, ...under] = pings ? components.slice(1) : components, [head, ...parts] = box.components.map((x) => x.content), [, linked, url, plain] = /^### (?:\[(.*)\]\((\S+)\)|(.*))$/.exec(head);
  if (linked && /\p{RI}|\p{Extended_Pictographic}/u.test(linked)) throw new Error(`Discord shows the link as it's typed with an emoji in it: ${head}`);
  const fields = [], said = [];
  for (const x of parts) {
    const own = /^\*\*([^*\n]+)\*\*\n([^]*)$/.exec(x);
    if (own && !/^Why/.test(own[1])) fields.push({ name: own[1], value: own[2] });
    else if (/^\*\*[^*\n]+:\*\* /.test(x)) fields.push(...x.split("\n").map((l) => { const [, name, value] = /^\*\*([^*]+):\*\* (.*)$/.exec(l); return { name, value }; }));
    else said.push(x);
  }
  return { title: linked || plain, url, color: box.accent_color, description: said.join("\n") || undefined, fields,
    makers: under[0].content, ...(pings ? { role: pings[1] } : {}), under: under.map((x) => x.type), size: textsIn(components).join("").length };
}
const partsIn = (parts) => (parts || []).flatMap((x) => [x, ...partsIn(x.components)]);
const textsIn = (parts) => partsIn(parts).filter((x) => x.type === 10).map((x) => x.content);
// What Discord turns down about a message with those components, or "" (was: the post it's a change to)
function turnedDown(m, was = {}) {
  if (!((m.flags || was.flags || 0) & (1 << 15))) return "";
  if ("content" in m || "embeds" in m || was.content || was.embeds) return "content or embeds";
  if (!m.components || partsIn(m.components).length > 40) return "components";
  return textsIn(m.components).some((t) => !t) || textsIn(m.components).join("").length > 4000 ? "text" : "";
}

/* A site of its own, with these files on the data branch ({ path: an object or text }): two courses unless it says
   otherwise, 1 (Remake) and 100 (Hundred). sent: the ones PLAYER sent. */
export const course = (n, name, more = {}) => ({
  id: String(n), status: "approved", name, author: "Someone", map: "hanamura", difficulty: "", sentAt: "2026-06-01T00:00:00Z", cps: 10, hints: 0, hinted: 0,
  export: "a".repeat(32), shape: `shape-${n}`, n, slug: `${n}-${name.toLowerCase()}`, flag: "🇯🇵", ...more,
});
export const run = (who, time, id, more = {}) => ({
  name: who.name.toUpperCase(), discord: who.id, time, mistakes: 0, date: "2026-06-02", video: "https://youtu.be/aaaaaaaaaaa", id: String(id), sentAt: "2026-06-02T00:00:00Z", ...more,
});
export function makeSite({ files = {}, env = {}, sent = [1, 100] } = {}) {
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v));
  const data = new Map(Object.entries({
    [RUNS]: { runs: {}, pending: {}, declined: {}, removed: {}, archived: {}, lastId: 100 },
    [HISTORY]: {},
    [LINKS]: { last: 0, players: {} },
    [COURSES]: { lastId: 200, courses: [course(1, "Remake"), course(100, "Hundred")] },
    [BROKEN]: { courses: {} },
    ...files,
  }).map(([k, v]) => [k, text(v)]));
  const repos = {
    [REPO]: data,
    [PRIVATE_REPO]: new Map([["courses.json", text({ courses: Object.fromEntries(sent.map((n) => [n, { sender: PLAYER.id }])) })]]),
  };
  const site = {
    files: (repo = REPO) => [...repos[repo].keys()],
    commits: [], posts: [], edits: [], dms: [], workflows: [], calls: [],
    releases: {}, // each repo's, as GitHub lists them
    channels: [], members: [], roles: [], onboarding: { prompts: [], default_channel_ids: [], enabled: true, mode: 0 }, // the Discord server's, as Discord has them
    // Called before each request goes out: return a Response to answer it instead (say, to have GitHub fail)
    intercept: null,
    read: (file, repo = REPO) => { const v = repos[repo].get(file); return v === undefined ? null : v.startsWith("{") || v.startsWith("[") ? JSON.parse(v) : v; },
    write: (file, v, repo = REPO) => { repos[repo].set(file, text(v)); head++; },
  };
  let head = 1, message = 0;
  const oid = () => String(head).padStart(40, "0");
  const shaOf = (s) => { let h = 0; for (const c of s) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return `${h.toString(16)}-${s.length}`; };

  function github(url, init, headers) {
    if (url.pathname === "/graphql") return graphql(JSON.parse(init.body));
    let m;
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url.pathname))) {
      const files = repos[m[1]], file = decodeURIComponent(m[2]);
      if (!files) return reply({ message: "Not Found" }, 404);
      const had = files.get(file);
      if ((init.method || "GET") === "PUT") {
        const body = JSON.parse(init.body);
        if (had !== undefined && !body.sha) return reply({ message: '"sha" wasn\'t supplied.' }, 422);
        if (had !== undefined && body.sha !== shaOf(had)) return reply({ message: "does not match" }, 409);
        files.set(file, unb64(body.content));
        head++;
        site.commits.push({ repo: m[1], message: body.message, files: [file] });
        return reply({ content: {} }, had === undefined ? 201 : 200);
      }
      if (had === undefined) return reply({ message: "Not Found" }, 404);
      if (init.method === "DELETE") {
        const body = JSON.parse(init.body);
        if (body.sha !== shaOf(had)) return reply({ message: "does not match" }, 409);
        files.delete(file);
        head++;
        site.commits.push({ repo: m[1], message: body.message, files: [file] });
        return reply({ content: null });
      }
      if (init.method === "HEAD") return reply(null, 200);
      if (/raw/.test(headers.get("Accept") || "")) return reply(had);
      return reply({ content: b64(had), sha: shaOf(had), size: had.length });
    }
    if ((m = /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/([^/]+)\/dispatches$/.exec(url.pathname))) {
      site.workflows.push({ workflow: m[1], ...JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/releases$/.exec(url.pathname))) return reply(site.releases[m[1]] || []);
    return reply({ message: `nothing here for ${url.pathname}` }, 404);
  }
  function graphql({ query, variables }) {
    if (query.includes("createCommitOnBranch")) {
      const { expectedHeadOid, message: said, fileChanges } = variables.input;
      if (expectedHeadOid !== oid()) return reply({ errors: [{ message: `Expected branch to point to "${expectedHeadOid}" but it did not.` }] });
      const repo = variables.input.branch.repositoryNameWithOwner, files = repos[repo];
      const missing = (fileChanges.deletions || []).find((f) => !files.has(f.path));
      if (missing) return reply({ errors: [{ message: `A path was requested for deletion which does not exist: ${missing.path}` }] });
      for (const f of fileChanges.additions || []) files.set(f.path, unb64(f.contents));
      for (const f of fileChanges.deletions || []) files.delete(f.path);
      head++;
      site.commits.push({ repo, message: said.headline, files: [...(fileChanges.additions || []), ...(fileChanges.deletions || [])].map((f) => f.path) });
      return reply({ data: { createCommitOnBranch: { commit: { oid: oid() } } } });
    }
    if (query.includes("ref(qualifiedName")) {
      // With a folder's files, when it asks for those too
      const folder = variables.at && `${variables.at.split(":")[1]}/`, files = folder ? [...repos[`${variables.owner}/${variables.repo}`].keys()].filter((k) => k.startsWith(folder)) : [];
      return reply({ data: { repository: { ref: { target: { oid: oid() } }, ...(folder ? { object: files.length ? { entries: files.map((k) => ({ name: k.slice(folder.length) })) } : null } : {}) } } });
    }
    if (/:leaderboards$/.test(variables.at || "")) {
      const entries = [...data].filter(([k]) => /^leaderboards\/[^/]+$/.test(k)).map(([k, v]) => ({ name: k.slice("leaderboards/".length), object: { text: v, isTruncated: false } }));
      return reply({ data: { repository: { object: { entries } } } });
    }
    if ((variables.at || "").endsWith(`:${LINKS}`) && data.has(LINKS)) return reply({ data: { repository: { object: { text: data.get(LINKS), isTruncated: false } } } });
    return reply({ data: { repository: { object: null } } });
  }
  function discord(url, init) {
    const at = url.pathname.replace(/^\/api\/v10/, "");
    let m;
    if (at === "/users/@me") return reply({ id: site.env.DISCORD_CLIENT_ID });
    if (at === `/guilds/${GUILD}/channels`) return reply(site.channels);
    if (at === `/guilds/${GUILD}/roles`) return reply(site.roles);
    if ((m = new RegExp(`^/guilds/${GUILD}/roles/(\\d+)$`).exec(at)) && init.method === "PATCH") return reply(Object.assign(site.roles.find((r) => r.id === m[1]), JSON.parse(init.body)));
    if (at === `/guilds/${GUILD}/onboarding`) {
      // It takes an answer's emoji as fields, and gives it back as an object
      if (init.method === "PUT") site.onboarding = { ...JSON.parse(init.body), prompts: JSON.parse(init.body).prompts.map((p) => ({ ...p, options: p.options.map(({ emoji_id, emoji_name, emoji_animated, ...o }) => ({ ...o, emoji: { id: emoji_id, name: emoji_name, animated: emoji_animated } })) })) };
      return reply(site.onboarding);
    }
    if ((m = /^\/channels\/([^/]+)$/.exec(at)) && init.method === "PATCH") return reply(Object.assign(site.channels.find((c) => c.id === m[1]), JSON.parse(init.body)));
    if (at === "/users/@me/channels") return reply({ id: `dm-${JSON.parse(init.body).recipient_id}` });
    if ((m = /^\/channels\/([^/]+)\/messages$/.exec(at)) && init.method === "POST") {
      const post = { channel: m[1], id: `m${++message}`, ...JSON.parse(init.body) }, no = turnedDown(post);
      if (no) return reply({ message: `Invalid Form Body: ${no}` }, 400);
      if (m[1].startsWith("dm-")) site.dms.push({ to: m[1].slice(3), ...post }); else site.posts.push(post);
      return reply({ id: post.id });
    }
    if ((m = /^\/channels\/([^/]+)\/messages\/([^/]+)$/.exec(at)) && (init.method || "GET") === "GET") {
      const post = site.posts.find((p) => p.channel === m[1] && p.id === m[2]);
      return post ? reply({ author: { id: site.env.DISCORD_CLIENT_ID }, timestamp: new Date().toISOString(), ...post }) : reply({}, 404);
    }
    m = /^\/channels\/([^/]+)\/messages$/.exec(at);
    // The newest posts in a channel, first
    if (m && (init.method || "GET") === "GET") return reply(site.posts.filter((p) => p.channel === m[1]).reverse().map((p) => ({ author: { id: site.env.DISCORD_CLIENT_ID }, timestamp: new Date().toISOString(), ...p })));
    if ((m = /^\/channels\/([^/]+)\/messages\/([^/]+)$/.exec(at)) && init.method === "PATCH") {
      const form = init.body instanceof FormData ? init.body : null, change = JSON.parse(form ? form.get("payload_json") : init.body);
      if (form) change.attachments = change.attachments.map((a) => ({ ...a, url: `https://cdn.discordapp.com/${a.filename}`, file: form.get(`files[${a.id}]`) }));
      const post = site.posts.find((p) => p.channel === m[1] && p.id === m[2]) || {}, no = turnedDown(change, post);
      if (no) return reply({ message: `Invalid Form Body: ${no}` }, 400);
      site.edits.push({ channel: m[1], id: m[2], ...change });
      Object.assign(post, change);
      return reply({ id: m[2] });
    }
    if ((m = new RegExp(`^/guilds/${GUILD}/members/(\\d+)$`).exec(at))) {
      const who = [PLAYER, OTHER, MOD, ADMIN].find((p) => p.id === m[1]);
      return who ? reply({ user: { id: who.id, username: who.name }, roles: ROLES[who.id] || [] }) : reply({}, 404);
    }
    if (at === `/guilds/${GUILD}/members/search`) return reply([]);
    if (at === `/guilds/${GUILD}/members`) return reply(site.members.filter((m) => BigInt(m.user.id) > BigInt(url.searchParams.get("after") || 0)).slice(0, Number(url.searchParams.get("limit")) || 1));
    return (init.method || "GET") === "GET" ? reply({}, 404) : new Response(null, { status: 204 });
  }
  const fetchFrom = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const headers = new Headers(init.headers || (typeof input === "object" && input.headers) || {});
    site.calls.push(`${init.method || "GET"} ${url.href}`);
    const instead = site.intercept && (await site.intercept(url, init));
    if (instead) return instead;
    if (url.hostname === "api.github.com") return github(url, init, headers);
    if (url.hostname === "raw.githubusercontent.com") {
      const file = decodeURIComponent(url.pathname.split("/").slice(4).join("/"));
      if (file === "src/engine/faq.opy") return reply("");
      return url.pathname.includes("/live-data/") && data.has(file) ? reply(data.get(file)) : reply("404", 404);
    }
    if (url.hostname === "discord.com") return discord(url, init);
    throw new Error(`the Worker asked for ${url.href}, which the tests have no stand-in for`);
  };

  const kept = new Map(), about = new Map(); // about: each key's metadata
  const storage = {
    map: kept,
    get: async (k, type) => { const v = kept.get(k); return v === undefined ? null : v instanceof ArrayBuffer ? v : (type === "json" || (type && type.type === "json")) ? JSON.parse(v) : v; },
    getWithMetadata: async (k, type) => ({ value: await storage.get(k, type), metadata: null }),
    put: async (k, v, { metadata } = {}) => { kept.set(k, v instanceof ArrayBuffer ? v : String(v)); if (metadata) about.set(k, metadata); else about.delete(k); },
    delete: async (k) => { kept.delete(k); about.delete(k); },
    list: async ({ prefix = "" } = {}) => ({ keys: [...kept.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, ...(about.has(name) ? { metadata: about.get(name) } : {}) })), list_complete: true }),
  };
  const cache = new Map();
  const caches = { default: {
    match: async (k) => { const v = cache.get(typeof k === "string" ? k : k.url); return v ? new Response(v.body, { headers: v.headers }) : undefined; },
    put: async (k, r) => { cache.set(typeof k === "string" ? k : k.url, { body: await r.text(), headers: [...r.headers] }); },
    delete: async (k) => cache.delete(typeof k === "string" ? k : k.url),
  } };
  site.kept = kept;
  // Puts a copy in Cloudflare's cache, as if the Worker had kept it
  site.remember = (url, body) => { cache.set(url, { body, headers: [] }); };
  site.env = {
    DISCORD_CLIENT_ID: "100000000000000009", DISCORD_CLIENT_SECRET: "x", SESSION_SECRET: "a secret for the tests", GITHUB_TOKEN: "x", DISCORD_BOT_TOKEN: "x",
    REVIEWER_ROLES: "1", ADMIN_ROLES: "2", RUNS_CHANNEL: "runs", CLAIMS_CHANNEL: "claims", COURSES_CHANNEL: "courses", COURSE_EDITS_CHANNEL: "edits", NEW_COURSE_ROLE, VERIFICATIONS_CHANNEL: "verifications", BEATEN_CHANNEL: "beaten", NOTIFY_PLAYERS: "on",
    PROFILES: storage,
    ASSETS: { fetch: async (r) => new Response("a file", { status: /\.(txt|xml|js|webp)$/.test(new URL(r.url).pathname) || new URL(r.url).pathname === "/" ? 200 : 404 }) },
    ...env,
  };
  // What the Worker does after it has answered is waited for too, so a test sees the posts it makes
  const waiting = [];
  const ctx = { waitUntil: (p) => waiting.push(Promise.resolve(p)), passThroughOnException() {} };
  const settle = async () => { while (waiting.length) await waiting.shift().catch((e) => { throw e; }); };
  const during = async (work) => {
    const had = { fetch: globalThis.fetch, caches: globalThis.caches };
    globalThis.fetch = fetchFrom;
    globalThis.caches = caches;
    try { const out = await work(); await settle(); return out; } finally { globalThis.fetch = had.fetch; globalThis.caches = had.caches; }
  };
  const cookieOf = async (who) => {
    const body = Buffer.from(JSON.stringify({ ...who, avatar: "", exp: Date.now() + 864e5 })).toString("base64url");
    const key = await crypto.subtle.importKey("raw", Buffer.from(site.env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return `bk_session=${body}.${Buffer.from(await crypto.subtle.sign("HMAC", key, Buffer.from(body))).toString("base64url")}`;
  };
  // Sends the Worker a request, as someone (or nobody) → { status, headers, body (JSON when it is) }
  site.ask = (method, where, { as = null, body = null, headers = {} } = {}) => during(async () => {
    const res = await worker.fetch(new Request(SITE + where, {
      method, redirect: "manual",
      headers: { ...(method === "GET" || method === "HEAD" ? {} : { Origin: SITE }), ...(as ? { Cookie: await cookieOf(as) } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), site.env, ctx);
    const got = await res.text();
    let parsed = got;
    try { parsed = JSON.parse(got); } catch (e) { /* not JSON */ }
    return { status: res.status, headers: res.headers, body: parsed };
  });
  site.post = (where, as, body) => site.ask("POST", where, { as, body });
  site.cron = (cron, when = Date.now()) => during(() => worker.scheduled({ cron, scheduledTime: when }, site.env, ctx));
  return site;
}
// The Worker writes what went wrong to its log. The tests that make things go wrong keep it off the screen.
export async function quietly(work) {
  const had = console.error;
  const lines = [];
  console.error = (...a) => lines.push(a.join(" "));
  try { return { out: await work(), lines }; } finally { console.error = had; }
}
