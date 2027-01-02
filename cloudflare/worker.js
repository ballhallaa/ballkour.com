/* Cloudflare Worker for ballkour.com. Visitors' browsers only ever talk to ballkour.com: the Worker fetches
   everything the page needs from GitHub and Discord itself, caches it at Cloudflare, and serves it from here.
   That keeps the site fast, keeps visitors' IPs away from GitHub and Discord, avoids GitHub's limits on
   anonymous requests, and works where GitHub and Discord are blocked (mainland China, some schools).

   /data/game.json     The game repo's course list and in-game FAQ (main), its in-game top 10s, runs, and leaderboard
                       history (live-data branch), plus the latest releases of the game and of this website:
                         { files: { "<path>": "<text>" | null }, releases: [...], siteReleases: [...] }, and each
                       course's checkpoints and hints (info, see courseInfo).
                       Refreshed by the cron every 5 or 10 minutes (see "Refreshing the data").
   /data/widget.json   The Discord server's member count (from its invite), plus the widget's voice channels and
                       who's in them. Refreshed by the cron every 5 minutes.
   /data/players.json  Players' Discord names and pictures for the leaderboards (also at /players.json):
                         { "<discord id>": { "name": "server nickname, display name, or username", "avatar": "https://cdn.discordapp.com/…" } }
                       Looked up with Ballkyrie's token, only for players on a board, each about once an hour.
   /data/code/<n>.json A course's Workshop code, made ahead of time, for Get code, and /data/code/<n>-course-maker.json its code
                       to edit it. See "Codes made ahead".
   /data/details/<n>.json
                       What Get code's Copy details puts together as text: a course's line and its layout. See "A
                       course's details, for anyone".
   /api/…              Signing in with Discord, and runs sent from the form under Submit a run, which go on the boards
                       straight away. See "Signing in with Discord, and runs sent from the website" below. Players'
                       stats on their Discord profiles too: see "Stats on Discord profiles". And players claiming their
                       runs from before 2026-04-29: see "Claiming legacy runs". And the names players pick for their
                       links: see "Players' own links". And players changing the name on their runs: see "Changing
                       your name on the boards".
   /runs/<id>          A run sent from the website: the home page, which opens the run's page. Ballkyrie's post for
                       it in the run submissions channel links here. See "Each run's page".
   /my-stats           The home page, which opens My profile: the visitor's own player panel (signing them in first).
   /stats/<…>          The home page, at Stats: page views and runs for a day picked in the history (/stats/2026-11-05,
                       and /day, /week, /3-months, /6-months, or /12-months for that day alone or the days up to
                       it), or a month (/stats/2026-11). See "Page views".
   /players/<…>        The home page, which opens a player's panel: by their number, or the name they picked for their
                       link. See "Players' own links".
   /profile, /profile/<…>
                       The same as /my-stats and /players/<…>: their links since November 2026, which the page shows in
                       the address. The older ones keep working. See PROFILE_LINK.
   /api/visits         How many times the site was opened, and by how many people, for Stats. See "Page views".
   /api/course-views   How many times each course was opened, for its Views tab. See "Each course's views".

   Each page also gets the latest copy of all three in <head> as <script type="application/json"> blocks, and its
   "• N members" pills already filled in, so nothing pops in after the page loads. If GitHub or Discord can't be
   reached, the last copy that worked is served.

   Secrets (set once from this folder; each asks you to paste the value):
     npx wrangler secret put DISCORD_BOT_TOKEN   Ballkyrie's bot token, for the player names
     npx wrangler secret put GITHUB_TOKEN        optional: any GitHub token, for GitHub's higher rate limits
     npx wrangler secret put GITHUB_APP_ID          the GitHub App that saves runs sent from the website to the game repo
     npx wrangler secret put GITHUB_APP_PRIVATE_KEY < key.pem   its private key, the .pem file as GitHub hands it out
     npx wrangler secret put DISCORD_CLIENT_ID      Ballkyrie's application ID, for signing in with Discord
     npx wrangler secret put DISCORD_CLIENT_SECRET  Ballkyrie's OAuth2 client secret
     npx wrangler secret put SESSION_SECRET         any long random string, for signing the sign-in cookie
   and the PROFILES KV namespace (wrangler.toml), for the stats on players' Discord profiles and each run's numbers from
   when it was sent.

   Course, board, answer, and run links (/courses/9, /courses/9/get-code, /courses/9/edit, /courses/9/leaderboard,
   /courses/3/leaderboard/legacy, /courses/3/leaderboard/12, /ratings/unassisted, /faq/pausing, /runs/<id>) get the
   home page, like /courses and /faq do; the page opens the board, Get code, answer, or run itself. The boards' links
   until November 2026 (/leaderboards/9, /leaderboards/ratings, …) redirect to them (see oldBoardLink).

   /code/game and /code/site (also /code/website) redirect to the game's and this website's GitHub repos, and
   /releases and /releases/site (also /releases/website) to their release notes. Anything after them carries over,
   so /code/game/issues goes to the game's issues. Everything else is the site's own files, which Cloudflare serves from its copy of this repo. */

import { DurableObject } from "cloudflare:workers";
import { loadCourses, rate, combine, standings, playerKey, score, sameRun } from "./ratings.js";
import { COMPILER, PREMADE } from "./compiler.js";
import { cpsInWords, hintsInWords, layoutChanges, savedLobby, settingInWords, textChanges, usualLobby } from "../course-maker/course-log.js";

const GUILD_ID = "1212553452283101245";
// Where players open a ticket on our Discord, linked in the bot's messages about runs and claims turned down
const TICKETS_CHANNEL = "1498944426901508106";
const INVITE = "Skz6cg9rbR";
const REPO = "ballhallaa/ballkour";
const SITE_REPO = "ballhallaa/ballkour.com";
const GAME = `https://raw.githubusercontent.com/${REPO}`; // + /<branch>/<path>
const DISCORD_API = "https://discord.com/api/v10";
const STALE_FOR = 7 * 24 * 60 * 60; // seconds: how long the last good copy is kept for when a source is down

/* ---------- Caching ---------- */
// Bump the version whenever what a copy holds changes. The last good copy is reused for as long as its source can't be
// reached, so under the same key a copy saved by an older Worker can outlive the change.
const CACHE_VERSION = 6;
const cacheKey = (name, stale) => new Request(`https://ballkour.com/__cache/v${CACHE_VERSION}/${name}${stale ? "?stale" : ""}`);

// The cached copy of `name` if it's fresh, else rebuilt by build(previous) and cached for `ttl` seconds. When the
// rebuild fails, the last good copy is served (and rebuilding is tried again on the next request). A build that only
// partly worked can return { body, ttl } to be kept for less time, so it's tried again sooner.
async function cached(name, ttl, ctx, build) {
  const fresh = await caches.default.match(cacheKey(name));
  if (fresh) return fresh.text();
  const old = await caches.default.match(cacheKey(name, true));
  const previous = old ? await old.text() : null;
  try {
    const built = await build(previous ? JSON.parse(previous) : null);
    const { body, ttl: keep = ttl } = typeof built === "string" ? { body: built } : built;
    ctx.waitUntil(Promise.all([
      caches.default.put(cacheKey(name), new Response(body, { headers: { "Cache-Control": `public, max-age=${keep}` } })),
      caches.default.put(cacheKey(name, true), new Response(body, { headers: { "Cache-Control": `public, max-age=${STALE_FOR}` } })),
    ]));
    return body;
  } catch (e) {
    console.error(`${name}: rebuild failed, ${previous ? "serving the last good copy" : "nothing cached yet"}: ${(e && e.message) || e}`);
    if (previous) return previous;
    throw e;
  }
}
// Whatever copy is cached right now, fresh or not, without waiting on GitHub or Discord. A missing or stale copy
// is rebuilt in the background, ready for the page's own request or the next visitor.
async function peek(name, ttl, ctx, build) {
  const fresh = await caches.default.match(cacheKey(name));
  if (fresh) return fresh.text();
  ctx.waitUntil(cached(name, ttl, ctx, build).catch(() => {}));
  const old = await caches.default.match(cacheKey(name, true));
  return old ? old.text() : null;
}
// Whatever copy is cached right now, fresh or not, without rebuilding it
async function stored(name) {
  const copy = (await caches.default.match(cacheKey(name))) || (await caches.default.match(cacheKey(name, true)));
  return copy ? copy.text() : null;
}

// For copies baked into a page: the cached copy if it's fresh. If not, it's rebuilt right away and the page waits up
// to `wait` ms for it, so a page served after a new release already shows it. If the rebuild takes longer, the last
// good copy goes into the page and the rebuild finishes in the background for the next visitor.
async function soon(name, ttl, ctx, build, wait) {
  const fresh = await caches.default.match(cacheKey(name));
  if (fresh) return fresh.text();
  const rebuild = cached(name, ttl, ctx, build).catch(() => null);
  ctx.waitUntil(rebuild);
  const quick = await Promise.race([rebuild, new Promise((resolve) => setTimeout(resolve, wait))]);
  if (quick) return quick;
  const old = await caches.default.match(cacheKey(name, true));
  return old ? old.text() : null;
}

/* ---------- Refreshing the data ----------
   The game data, the widget, and the player names are fetched from GitHub and Discord by the every-minute cron
   (REFRESH_CRON), not by visitors' requests. Fetching and putting them together on a request took it past the free
   plan's 10 ms of CPU time (error 1102, a 503), and each Cloudflare location did it again every minute, since what
   caches.default keeps stays in its own location. Each minute's run does at most one job (REFRESHES), so a run stays
   well inside the 10 ms too, and keeps what it made in PROFILES as data:<name>, but only when it changed (KV allows
   1,000 writes a day). A request reads that copy (fromKv), and each location keeps it for a minute (cached()'s ttl,
   5 minutes for the names), so PROFILES is read about once a minute there.
   How old each can get, plus up to a minute for KV to reach every location and the minute each location keeps it:
     the widget (member count, voice channels)                    5 minutes
     the runs, the boards posted, and the links (DATA_FILES)       5 minutes, but a change made here (a run sent from the
                                                                  website, a check, a claim, a link) shows straight away:
                                                                  see showSaved
     the course list, the courses' files, and the FAQ (main)       10 minutes
     the releases of the game and of this website                 10 minutes
     a player's Discord name and picture                          looked up about once an hour, as before
   If GitHub or Discord can't be reached, the last copy that worked stays, and when Discord answers 429 with a wait
   longer than a minute, Ballkyrie leaves it alone that long (DISCORD_WAIT). Without PROFILES (the test copy), or
   before the cron has filled it in, a request builds them itself, the way it did before. */
const REFRESH_CRON = "* * * * *"; // the same as the fourth cron in wrangler.toml
const dataKey = (name) => `data:${name}`;
// Each minute's job is the one with minute % every === at (no minute has two). The game data is in three parts, each
// with its own minute, so no run fetches all 20-odd files and parses both release lists (about 480 KB of JSON) at once.
// The parts are 2 or more minutes apart, so each run starts from the last one's copy (KV takes up to a minute to reach
// every location).
const REFRESHES = [
  { name: "widget", every: 5, at: 0, discord: true, build: (env, ctx, prev) => buildWidget(env, prev) },
  { name: "game", every: 5, at: 1, build: (env, ctx, prev) => buildGame(env, prev, "data") },
  { name: "players", every: 15, at: 2, discord: true, build: (env, ctx, prev) => buildPlayers(env, ctx, prev) },
  { name: "game", every: 10, at: 3, build: (env, ctx, prev) => buildGame(env, prev, "courses") },
  { name: "game", every: 10, at: 8, build: (env, ctx, prev) => buildGame(env, prev, "releases") },
];
// And the minute the courses' codes are looked after, one none of those have (see checkCodes)
const CODES_CHECK = { every: 5, at: 4 };
// What a request gets: the copy the cron keeps in PROFILES, or else (no PROFILES, or nothing there yet) build()
async function fromKv(env, name, build) {
  const kept = env.PROFILES ? await env.PROFILES.get(dataKey(name)).catch(() => null) : null;
  return kept ?? build();
}
const gameSource = (env) => (prev) => fromKv(env, "game", () => buildGame(env, prev));
const widgetSource = (env) => (prev) => fromKv(env, "widget", () => buildWidget(env, prev));
const playersSource = (env, ctx) => (prev) => fromKv(env, "players", () => buildPlayers(env, ctx, prev));
// A changed copy, made here (see showSaved): this location's cache gets it now, and PROFILES too, so the other
// locations have it within a minute or two and the cron builds on it
async function saveCopy(env, name, ttl, body) {
  await Promise.all([putCached(name, ttl, body), env.PROFILES ? env.PROFILES.put(dataKey(name), body) : null]);
}
// The copy to change a file in: PROFILES', which every location goes by, or else this location's
async function latestCopy(env, name) {
  return (env.PROFILES ? await env.PROFILES.get(dataKey(name)).catch(() => null) : null) ?? (await stored(name));
}
// When Discord said it can be asked again (ms since 1970), from a 429's Retry-After during this run (see heed). Kept
// in PROFILES as DISCORD_WAIT when that's over a minute away, and the jobs that ask Discord skip their turns until then.
let discordWait = 0;
const DISCORD_WAIT = dataKey("discord-wait");
const heed = (r) => {
  if (r && r.status === 429) discordWait = Math.max(discordWait, Date.now() + (Number(r.headers.get("Retry-After")) || 60) * 1000);
  return r;
};
async function refresh(env, ctx, when) {
  if (!env.PROFILES) return;
  const minute = new Date(when).getUTCMinutes();
  if (minute % CODES_CHECK.every === CODES_CHECK.at) return checkCodes(env);
  const job = REFRESHES.find((j) => minute % j.every === j.at);
  if (!job) return;
  if (job.discord) {
    const until = Number(await env.PROFILES.get(DISCORD_WAIT)) || 0;
    if (Date.now() < until) {
      console.log(`${job.name}: Discord asked to wait until ${new Date(until).toISOString()}, so the last copy stays`);
      return;
    }
    discordWait = 0;
  }
  const before = await env.PROFILES.get(dataKey(job.name));
  try {
    const built = await job.build(env, ctx, before ? JSON.parse(before) : null);
    const body = typeof built === "string" ? built : built.body;
    if (body !== before) {
      await env.PROFILES.put(dataKey(job.name), body);
      console.log(`${job.name}: saved a new copy (minute ${minute})`);
    }
  } finally {
    const wait = Math.ceil((discordWait - Date.now()) / 1000);
    if (job.discord && wait > 60) {
      console.error(`${job.name}: Discord said to wait ${wait} s (429), so Ballkyrie leaves it alone until then`);
      await env.PROFILES.put(DISCORD_WAIT, String(discordWait), { expirationTtl: wait + 60 });
    }
  }
}

const json = (body, maxAge) => new Response(body, {
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${maxAge}` },
});
// Says why, so a problem shows up both here and in `npx wrangler tail`
const unavailable = (why) => {
  console.error(why);
  return new Response(JSON.stringify({ error: why }), { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
};

/* ---------- Game data from GitHub ---------- */
const githubHeaders = (env) => ({
  "User-Agent": "ballkour.com",
  ...(env.GITHUB_TOKEN ? { Authorization: `token ${env.GITHUB_TOKEN}` } : {}),
});

/* The GitHub App that saves runs sent from the website to the game repo, as itself (ballkour.com's bot, not a person).
   It only saves to the live-data branch (see dataBranch), which has no pull request rule. Secrets: GITHUB_APP_ID and
   GITHUB_APP_PRIVATE_KEY (the .pem GitHub hands out, as it is). The app needs Contents: Read and write, and to be
   installed on the game repo. With Actions: Read and write too, it starts Ballkyrie's daily run (see
   startDailyBot). A token is made each time one's needed (each lasts an hour), so none is kept. */
const appOn = (env) => !!(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY);
// GitHub's keys are PKCS#1 ("BEGIN RSA PRIVATE KEY"), and Web Crypto only reads PKCS#8, which wraps one
function pkcs8(pem) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  if (/BEGIN PRIVATE KEY/.test(pem)) return der;
  const len = (n) => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]);
  const rsa = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]; // rsaEncryption
  const body = [0x02, 0x01, 0x00, ...rsa, 0x04, ...len(der.length), ...der];
  return new Uint8Array([0x30, ...len(body.length), ...body]);
}
async function appToken(env) {
  const key = await crypto.subtle.importKey("pkcs8", pkcs8(env.GITHUB_APP_PRIVATE_KEY), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => b64url(utf8.encode(JSON.stringify(o)));
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID) })}`;
  const jwt = `${unsigned}.${b64url(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8.encode(unsigned))))}`;
  const headers = { "User-Agent": "ballkour.com", Accept: "application/vnd.github+json", Authorization: `Bearer ${jwt}` };
  const where = await fetch(`https://api.github.com/repos/${REPO}/installation`, { headers, signal: AbortSignal.timeout(5000) });
  if (!where.ok) throw new Error(`the GitHub App isn't installed on ${REPO} (${where.status} ${(await where.text()).slice(0, 120)})`);
  const made = await fetch(`https://api.github.com/app/installations/${(await where.json()).id}/access_tokens`, { method: "POST", headers, signal: AbortSignal.timeout(5000) });
  if (!made.ok) throw new Error(`the GitHub App got no token (${made.status} ${(await made.text()).slice(0, 120)})`);
  return (await made.json()).token;
}

// part: fetch only "courses" (the course list and the FAQ from main, and the courses' files, live), "data" (DATA_FILES), or
// "releases", and keep the rest from previous (the cron does one part a run, see REFRESHES). With no previous yet, the
// courses and DATA_FILES are fetched too, so the copy is whole. With no part, everything is fetched.
async function buildGame(env, previous, part = null) {
  const want = (p) => !part || p === part || (!previous && p !== "releases");
  const headers = githubHeaders(env);
  let appAuth = null; // one GitHub App token for the whole refresh
  const get = async (path) => {
    // runs.json changes with every run sent from the website, and history.json with every board posted and every
    // claim approved, so they're read through GitHub's API, which always has the newest copy (raw files can be a few
    // minutes behind) (with GITHUB_TOKEN if it's set, or else as the GitHub App)
    const viaApi = DATA_FILES.includes(path) && (env.GITHUB_TOKEN || appOn(env));
    const auth = viaApi && !env.GITHUB_TOKEN ? await (appAuth || (appAuth = appToken(env).then((t) => ({ Authorization: `Bearer ${t}` })))) : {};
    // A live file (the in-game top 10s, the courses' files) from the data branch, or else from main
    if (isLive(path)) {
      for (const branch of [dataBranch(env), codeBranch(env)]) {
        const r = await fetch(`${GAME}/${branch}/${encodeURI(path)}`, { headers, signal: AbortSignal.timeout(5000) });
        if (r.ok) return openIds(env, await r.text());
        if (r.status !== 404) throw new Error(`${path} (${branch}): ${r.status}`);
      }
      return null; // a course's, before course.yml has added it (see withList)
    }
    const branch = DATA_FILES.includes(path) ? dataBranch(env) : codeBranch(env);
    const r = await fetch(viaApi ? `https://api.github.com/repos/${REPO}/contents/${encodeURI(path)}?ref=${branch}` : `${GAME}/${branch}/${encodeURI(path)}`, {
      headers: viaApi ? { ...headers, ...auth, Accept: "application/vnd.github.raw+json" } : headers,
      signal: AbortSignal.timeout(5000),
    });
    // broken.json only starts with the first course marked broken
    if (r.status === 404 && (path === COURSES_FILE || path === BROKEN_FILE)) return null;
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return openIds(env, await r.text());
  };
  // The leaderboard files are the courses' (see boardOf). runs.json has the runs that never made a top 10 and the runs
  // taken off the boards, for the boards' "Show all" and the player ratings.
  // Its course names and flags are kept too, for the log of runs sent from the website and Ballkyrie's posts about
  // them, and each course's number, file, whether it's broken, and whether it's a remake, for the stats on players'
  // Discord profiles and for the page (which courses say Broken). A remake's broken is its latest code: its
  // Beta code still works, so it can still be run.
  let paths = previous ? Object.keys(previous.files) : [];
  if (want("courses")) {
    try {
      // Every course's in-game top 10, from its line in the course list (see "Courses"), which is read first so a
      // course published since the last refresh has its board fetched too
      const lines = listOf({ [COURSES_FILE]: await get(COURSES_FILE) }).courses.filter((c) => isApproved(c) || isRetired(c));
      paths = [...new Set([...DATA_FILES, "src/engine/faq.opy", ...lines.map(boardOf)])];
    } catch (e) {
      if (!paths.length) throw e;
    }
  }
  // The files of the parts asked for are fetched; the others stay as they were
  const fetched = paths.filter((p) => want(DATA_FILES.includes(p) ? "data" : "courses"));
  const got = await Promise.allSettled(fetched.map(get));
  const failed = got.find((g) => g.status === "rejected");
  if (failed) console.error(`game data: ${got.filter((g) => g.status === "rejected").length} of ${fetched.length} files couldn't be fetched, so they keep their last copy. First: ${failed.reason.message}`);
  const files = {};
  paths.forEach((p) => {
    const i = fetched.indexOf(p);
    files[p] = i >= 0 && got[i].status === "fulfilled" ? got[i].value : (previous && previous.files[p]) ?? null;
  });
  if (Object.values(files).every((v) => v === null)) throw new Error(`GitHub can't be reached: ${failed ? failed.reason.message : "no files"}`);

  // Only what the page uses from each release; if GitHub doesn't answer, the previous list is kept
  const releasesOf = async (repo, kept) => {
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
        headers: { ...headers, Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) {
        // Usually GitHub's limit on requests without a token (60 an hour, shared with other Workers on the same IP)
        const why = (await r.text().catch(() => "")).slice(0, 160).replace(/\s+/g, " ");
        console.error(`releases of ${repo}: GitHub said ${r.status}${env.GITHUB_TOKEN ? "" : " (no GITHUB_TOKEN set)"}; keeping the last list. ${why}`);
        return kept;
      }
      // Newest first by date: GitHub orders them by tag, where v2026.11.02-beta.9 comes before beta.13. The game repo's
      // releases of only Discord changes (discord-v2026.12.30.00) aren't versions of the game, so they're left out
      const all = (await r.json()).filter((x) => !x.draft && !/^discord-/i.test(x.tag_name))
        .map(({ tag_name, html_url, prerelease, published_at }) => ({ tag_name, html_url, prerelease, published_at }))
        .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
      // The page only shows the newest release and the newest stable one, which can be dozens of betas back
      const stable = all.find((x) => !x.prerelease);
      return all.filter((x, i) => i === 0 || x === stable);
    } catch (e) {
      console.error(`releases of ${repo}: ${(e && e.message) || e}; keeping the last list`);
      return kept;
    }
  };
  const kept = [previous ? previous.releases : null, previous ? previous.siteReleases ?? null : null];
  const [releases, siteReleases] = want("releases")
    ? await Promise.all([releasesOf(REPO, kept[0]), releasesOf(SITE_REPO, kept[1])])
    : kept;
  return JSON.stringify(withBroken(withList({ files, releases, siteReleases })));
}

const game = (env, ctx) => cached("game", 60, ctx, gameSource(env));

/* ---------- Discord widget ---------- */
// The member count comes from the server itself, asked with Ballkyrie's token (Discord often turns down the public
// invite lookup from Cloudflare), or from the server's invite without the token. The voice channels come from the
// widget. Either can fail on its own: the other still goes out, and a missing member count keeps the last one that
// worked.
async function memberCountOf(env) {
  if (env.DISCORD_BOT_TOKEN) {
    const r = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}?with_counts=true`, {
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
      signal: AbortSignal.timeout(1500),
    }).then(heed).catch(() => null);
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    if (d && typeof d.approximate_member_count === "number") return d.approximate_member_count;
    console.error(`member count: Discord said ${r ? r.status : "nothing"} with the bot token; trying the invite`);
  }
  const r = await fetch(`${DISCORD_API}/invites/${INVITE}?with_counts=true`, {
    headers: { "User-Agent": "DiscordBot (https://ballkour.com, 1.0)" },
    signal: AbortSignal.timeout(1500),
  }).then(heed);
  if (!r.ok) throw new Error(`invite: ${r.status}`);
  const d = await r.json();
  if (typeof d.approximate_member_count !== "number") throw new Error("invite: no member count");
  return d.approximate_member_count;
}
async function buildWidget(env, previous) {
  const [widget, count] = await Promise.allSettled([
    fetch(`https://discord.com/api/guilds/${GUILD_ID}/widget.json`, { signal: AbortSignal.timeout(1500) })
      .then((r) => (heed(r).ok ? r.json() : Promise.reject(new Error(`widget: ${r.status}`)))),
    memberCountOf(env),
  ]);
  const d = widget.status === "fulfilled" ? widget.value : null;
  if (count.status === "rejected") console.error(`member count: ${count.reason.message}`);
  const memberCount = count.status === "fulfilled" ? count.value : previous && previous.member_count;
  if (typeof memberCount !== "number" && widget.status === "rejected") throw widget.reason;
  // Only what the page uses: the member count, the channel names, and which channel each member is in. The page only
  // counts the members in each channel, so they're in channel order, and the same people in the same channels make the
  // same copy (which the cron then doesn't save again).
  return JSON.stringify({
    ...(typeof memberCount === "number" ? { member_count: memberCount } : {}),
    channels: d ? (d.channels || []).map(({ id, name, position }) => ({ id, name, position })) : (previous && previous.channels) || [],
    members: d ? (d.members || []).filter((m) => m.channel_id).map((m) => ({ channel_id: m.channel_id })).sort((a, b) => (a.channel_id < b.channel_id ? -1 : a.channel_id > b.channel_id ? 1 : 0))
      : (previous && previous.members) || [],
  });
}

/* ---------- Players' Discord names ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Discord says 401 when the token is wrong or was reset in the Developer Portal. Then nobody can be looked up, so the
// rebuild fails (and `npx wrangler tail` says why) instead of saving a list with nobody on it for an hour.
class BadToken extends Error {}
// The caller has used up the calls it may make (see "Cloudflare's limits" below), so the rest waits for next time
class NoCallsLeft extends Error {}
// What Discord answered, or null when it has nobody by that ID (or isn't letting Ballkyrie see them). Anything else
// (rate limits, Discord being down, a timeout) throws and says why, so the player can be looked up again soon.
// calls ({ left }) is how many calls the caller can still make, when it's counting: every try takes one.
async function discord(token, route, calls = null) {
  for (let attempt = 0; ; attempt++) {
    if (calls) {
      if (calls.left <= 0) throw new NoCallsLeft("no calls left");
      calls.left--;
    }
    const r = heed(await fetch(DISCORD_API + route, { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(5000) }));
    if (r.ok) return r.json();
    if (r.status === 401) throw new BadToken("Discord turned down DISCORD_BOT_TOKEN (401): set it again to Ballkyrie's current token");
    if (r.status === 403 || r.status === 404) return null;
    const text = await r.text().catch(() => "");
    let wait = NaN;
    try { wait = Number(JSON.parse(text).retry_after); } catch (e) { /* not JSON: Cloudflare's block page */ }
    // Rate limited: wait as long as Discord asks, if that's a few seconds. Longer, or no answer at all, means Discord
    // has blocked Cloudflare's address for a while, and waiting here won't help.
    if (r.status === 429 && attempt < 2 && wait <= 5) { await sleep(wait * 1000 + 250); continue; }
    throw new Error(`${r.status} ${text.replace(/\s+/g, " ").slice(0, 100)}`);
  }
}
// Someone's picture: their own one for our server, then their Discord one, then a default one. user is them as Discord
// has them, and member is them on our server, if they're on it.
const picOf = (user, member = null) => (member && member.avatar ? `https://cdn.discordapp.com/guilds/${GUILD_ID}/users/${user.id}/avatars/${member.avatar}.png?size=64`
  : user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`
  : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`);
// The name people see in the server (server nickname, then Discord display name, then username) and their picture.
// Someone who left the server keeps their Discord name and picture.
async function lookUp(token, id, calls) {
  const member = await discord(token, `/guilds/${GUILD_ID}/members/${id}`, calls);
  const user = member ? member.user : await discord(token, `/users/${id}`, calls);
  if (!user) return null;
  return { name: (member && member.nick) || user.global_name || user.username, avatar: picOf(user, member) };
}
// How many calls to Discord one refresh of the names can make. The cron refreshes them (see "Refreshing the data"), and
// Cloudflare's free plan lets a run make 50 calls in all, a few of them its own (see "Cloudflare's limits" below), so
// with more players than that, one refresh can't look everyone up. Each refresh takes whoever has gone longest without a
// look (players with no name yet first), until it's out of calls, and the rest go in the next one, 15 minutes later.
const NAME_CALLS = 24;
// How long a name and picture last before they're looked up again (a little under the hour the list is kept for)
const NAME_AGE = 55 * 60 * 1000;
async function buildPlayers(env, ctx, previous) {
  if (!env.DISCORD_BOT_TOKEN) throw new Error("no DISCORD_BOT_TOKEN secret");
  // Every Discord ID on any board: `# discord: ID` in the .opy files and "discord": "ID" in the .json files, plus the
  // reviewers who checked runs in runs.json ("checkedBy": "ID"), for the reviewers' list of every run. They come from
  // the cron's copy of the game data, or whatever's cached here, so refreshing the names doesn't fetch the game data
  // from GitHub again too.
  const { files } = JSON.parse(await fromKv(env, "game", async () => (await stored("game")) ?? (await game(env, ctx))));
  const ids = new Set();
  for (const text of Object.values(files)) if (text) for (const m of text.matchAll(/(?:discord|checkedBy)"?\s*:\s*"?(\d{17,20})\b/gi)) ids.add(m[1]);
  // And the moderators who took runs off ("by": "ID"), for those runs' pages
  if (files[RUNS_FILE]) for (const m of files[RUNS_FILE].matchAll(/"by"\s*:\s*"(\d{17,20})"/g)) ids.add(m[1]);
  // And the makers tagged in a course's Made by ("makers": [{ "id": "ID", "name" }]), for their picture on the course
  // list, runs or not
  if (files[COURSES_FILE]) for (const m of files[COURSES_FILE].matchAll(/"id"\s*:\s*"(\d{17,20})"/g)) ids.add(m[1]);
  // Ballkyrie too (a bot's user ID is its app's ID), for its name and picture where the sign-in panel mentions it
  if (botId(env)) ids.add(botId(env));
  // Everyone keeps what the last refresh had (at: when they were looked up; none for someone a run they just sent added,
  // see showSaved), and whoever's due is looked up again, oldest first
  const now = Date.now();
  const at = (id) => (previous && previous[id] && previous[id].at) || 0;
  const due = [...ids].filter((id) => now - at(id) >= NAME_AGE).sort((a, b) => at(a) - at(b));
  const found = {};
  for (const id of ids) if (previous && previous[id]) found[id] = previous[id];
  // Whoever a moderator or admin hides the Discord name and picture of (see "What moderators and admins can change about a player") is on the list
  // with neither, and isn't looked up. Not knowing who they are stops this here, so the last list stays.
  for (const id of await hiddenPlayers(env)) {
    if (!ids.has(id)) continue;
    found[id] = {};
    if (due.includes(id)) due.splice(due.indexOf(id), 1);
  }
  const calls = { left: NAME_CALLS };
  const failed = [];
  let looked = 0;
  for (let i = 0; i < due.length && calls.left > 0; i += 5) { // 5 at a time, to stay well inside Discord's rate limits
    const batch = due.slice(i, i + 5);
    const people = await Promise.all(batch.map((id) => lookUp(env.DISCORD_BOT_TOKEN, id, calls).catch((e) => {
      if (e instanceof BadToken) throw e;
      if (!(e instanceof NoCallsLeft)) failed.push((e && e.message) || String(e));
      return undefined; // no answer: they keep what they had, and stay due
    })));
    batch.forEach((id, j) => {
      if (people[j] === undefined) return;
      looked++;
      // Discord has nobody by that ID any more: they keep their last name and picture, if they had one
      found[id] = { ...(people[j] || found[id] || {}), at: now };
    });
  }
  const left = due.length - looked;
  if (!left) return JSON.stringify(found);
  // Whoever's left keeps their last name, or goes without one for now. Kept for an hour, a list like that would hide
  // them until the next hour, so the rest are looked up in a few minutes instead.
  console.error(`players: looked up ${looked} of ${due.length} due, ${left} left for the next refresh in 5 minutes` +
    (failed.length ? `; Discord didn't answer for ${failed.length}. First: ${failed[0]}` : " (out of calls)"));
  return { body: JSON.stringify(found), ttl: 5 * 60 };
}

/* ---------- Signing in with Discord, and runs sent from the website ----------
   Players sign in with Discord (OAuth2 with the "identify" scope: their ID, name, and picture, nothing else) to send a
   run from the form under Submit a run. The run goes on the boards straight away: it's saved under their Discord ID
   in leaderboards/runs.json on the game repo's live-data branch (one commit per run), and Ballkyrie's leaderboard code picks that
   up to post the board and give out roles. Nobody can send a run as someone else: it's always the sender's, whatever
   in-game name they type (in-game names aren't unique, so they're never checked against other players').
     GET  /api/login     Discord's sign-in page, then /api/login/callback, then back to /submit-run
     GET  /api/me        { on, user: { id, name, avatar, reviewer, profile, role, locked } | null }: whether sending runs is set
                         up, and who's signed in (profile: whether their stats are on their Discord profile, role:
                         whether they have the Discord Profile App role it needs, see "Stats on Discord profiles", and
                         locked: the name a moderator or admin keeps them on, see "What moderators and admins can change about a player")
     POST /api/logout
     POST /api/submit    { course, name, time, mistakes, video }, or for a run played in Assist Mode { course, name,
                         time, ground, video, assisted: true } (ground: its time on the ground in whole hundredths of
                         a second, which it has instead of mistakes, see groundText)
                         → { ok: true, run, saved, pending, rank } (saved is
                         false when that exact run was already in, sent before or on a board from before the form,
                         and then run has that one's id, or none for one from before; pending is true when it's a top
                         10 run that waits for a check, see "Saving a run, and checking top-10 runs") or { error },
                         the error saying what to fix: login (not signed in), course, name, time, miss, ground, video (not a
                         link, or none for a top-10 run, the only kind that needs one), rate (too many), off (not set
                         up, or GitHub didn't take it), or bad
   GET /api/pending and POST /api/review are for checking top-10 runs (see below), GET /api/run is a run's numbers
   from when it was sent (see "Each run's page"), GET /api/comments is the comments on a run's YouTube video (see
   "YouTube comments"), POST /api/claim and /api/claim/review are for claiming legacy runs (see "Claiming legacy
   runs"), POST /api/link is for the name on a player's own link (see "Players' own links"), POST /api/name changes
   the name on all of a player's runs (see "Changing your name on the boards"), /api/player is for moderators and admins to change someone's name, link, and more (see "What
   moderators and admins can change about a player"), and /api/courses/… are for courses sent
   from the website (see "Courses").
   The session is a cookie signed with SESSION_SECRET that lasts 30 days. Nothing about it is stored here.
   Secrets: DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET (Ballkyrie's app in Discord's Developer Portal, OAuth2 page,
   with https://ballkour.com/api/login/callback added as a redirect), SESSION_SECRET (any long random string), and
   the GitHub App that saves the runs (GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY, see above), or else a GITHUB_TOKEN
   that can write the game repo's contents. Without them, the form stays hidden.
   RUNS_CHANNEL (wrangler.toml) is the runs channel, where Ballkyrie posts every run sent from the website, unassisted
   and assisted alike, with a View run button to its page (see "Each run's page"). Without it (or DISCORD_BOT_TOKEN),
   runs aren't posted.
   SUBMIT_LIMIT (wrangler.toml) allows 5 sends a minute from one Discord account, and runs.json at most 20 a day. */
const RUNS_FILE = "leaderboards/runs.json";
const HISTORY_FILE = "leaderboards/history.json";
// Players' numbers and the names they picked for their links (see "Players' own links")
const LINKS_FILE = "links.json";
// Every course: Ballkour's first ones (1–15) and the ones published from the website's Submit your course since (see
// "Courses")
const COURSES_FILE = "courses.json";
// The courses marked broken (see "Marking a course broken")
const BROKEN_FILE = "leaderboards/broken.json";
// The files on the game repo's data branch: runs.json, every board Ballkyrie's leaderboard code has posted, players' links, the
// courses, and the courses marked broken
const DATA_FILES = [RUNS_FILE, HISTORY_FILE, LINKS_FILE, COURSES_FILE, BROKEN_FILE];
// The game repo's branch with DATA_FILES, kept apart so the commits for every run stay off the code: live-data,
// or DATA_BRANCH (the test copy's own test-data, so trying it out never touches the real boards). It has the rest of
// the live data too (isLive).
const dataBranch = (env) => env.DATA_BRANCH || "live-data";
// The game repo's branch with the code, which players only get once it's released: main, or ENGINE_BRANCH (the test
// copy's, in wrangler.toml, to try out a branch)
const codeBranch = (env) => env.ENGINE_BRANCH || "main";
// The live data, which changes without a release: the in-game top 10s (leaderboards/*.opy, which Ballkyrie's leaderboard code
// keeps up to date with the boards) and the courses' files (src/courses/, added as they're published). They're
// on the data branch, at the same paths as in the code, and read from there first: a file that isn't there (a course
// of main's own, before its first board) is main's.
const isLive = (path) => (/^leaderboards\/[^/]+\.(opy|json)$/.test(path) && !DATA_FILES.includes(path)) || path.startsWith("src/courses/");
const SESSION_DAYS = 30;
// Ballkyrie's own Discord ID, which is the same as its app's ID
const botId = (env) => (/^\d{17,20}$/.test(env.DISCORD_CLIENT_ID || "") ? env.DISCORD_CLIENT_ID : "");
const loginOn = (env) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.SESSION_SECRET && (appOn(env) || env.GITHUB_TOKEN));
// The same checks as the page's, which go by a BattleTag's (Overwatch names are BattleTags): letters, numbers,
// hyphens, or underscores, with at least one letter or number, and no spaces, NAME_MIN to NAME_MAX long. Blizzard
// allows 3 to 12 Latin letters, or 2 to 8 Chinese characters (and Korean ones), so a 漢字, 한글, or かな character
// counts as 1½ (WIDE): 安宁 is 3, and 8 of them are 12. Unlike a BattleTag, a number can come first, and - and _ are
// allowed. Letters can be from any language (accented ones, кириллица, ไทย, …), but not the special-font ones
// BattleTags don't take: 𝓫𝓸𝓵𝓭 and ｗｉｄｅ letters, ⓒⓘⓡⓒⓛⓔⓓ ones and the like (anything NFKC would turn into a plain
// letter), and ᴄᴀᴘꜱ (SMALL_CAPS). No other symbols or emoji, which also keeps out what the in-game top 10s can't
// hold: a comma, which the game splits each line on ("NAME, 3:54.23, 5"), quotes, backslashes, and braces. Names on
// the boards from before stay as they are. cleanName() goes first, taking out any spaces.
const NAME_MIN = 3, NAME_MAX = 12;
const NAME_CHARS = /^(?=.*[\p{L}\p{Nd}])[\p{L}\p{M}\p{Nd}_-]+$/u;
const SMALL_CAPS = /[\u0262\u026A\u0274\u0280\u028F\u0299\u029C\u029F\u1D00-\u1D2B\uA730\uA731\uA7AF]/u;
const WIDE = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const charSize = (c) => (WIDE.test(c) ? 1.5 : 1);
const nameSize = (s) => [...s].reduce((sum, c) => sum + charSize(c), 0);
const nameOk = (s) => NAME_CHARS.test(s) && nameSize(s) >= NAME_MIN && nameSize(s) <= NAME_MAX &&
  s.normalize("NFKC") === s && !SMALL_CAPS.test(s);
const cleanName = (s) => String(s).replace(/\s+/gu, "").normalize("NFC");
// Names are saved in capitals, the same as the page's caps(): letters in a special font (𝓫𝓸𝓵𝓭, ᴄᴀᴘꜱ, ⓒⓘⓡⓒⓛⓔⓓ,
// ｗｉｄｅ) stay as they are, and so does one whose capital is longer (ß is SS). Of the small capitals, only ɪ and ʀ
// have capitals of their own (Ɪ and Ʀ), so they're kept by name.
const caps = (s) => s.replace(/./gsu, (c) => {
  const u = c.toUpperCase();
  return u.length === c.length && c.normalize("NFKC") === c && c !== "ɪ" && c !== "ʀ" ? u : c;
});
const toSeconds = (t) => t.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
// "4:05.81" (or "1:04:05.81", or with a decimal comma) → "4:05.81", or "" if it isn't a time
function cleanTime(v) {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{2})$/.exec(v.trim());
  if (!m || Number(m[3]) > 59 || (m[1] && Number(m[2]) > 59)) return "";
  const out = m[1] ? `${Number(m[1])}:${m[2].padStart(2, "0")}:${m[3]}.${m[4]}` : `${Number(m[2])}:${m[3]}.${m[4]}`;
  return toSeconds(out) > 0 ? out : "";
}
// A link to the video (https:// is added if it's left off), or "" if it isn't one. Brackets are escaped, so the
// link can't turn into a Discord [masked link](…).
function cleanVideo(v) {
  v = v.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = "https://" + v;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || !/\.[a-z]{2,}$/i.test(u.hostname) || v.length > 300 || /[\s"'<>`]/.test(v)) return "";
    return u.href.replace(/[[\]()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  } catch (e) { return ""; }
}
const answer = (status, body, cookies = []) => {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  cookies.forEach((c) => headers.append("Set-Cookie", c));
  return new Response(JSON.stringify(body), { status, headers });
};
const mdSafe = (s) => String(s).replace(/([\\*_~`|>#[\]()-])/g, "\\$1");

// Base64 for text and bytes, and the URL-safe kind for cookies
const utf8 = new TextEncoder();
function base64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const unbase64 = (s) => Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0));
const b64url = (bytes) => base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => unbase64(s.replace(/-/g, "+").replace(/_/g, "/"));
const text = (bytes) => new TextDecoder().decode(bytes);

/* The session cookie: the Discord account, signed so it can't be made up */
const hmacKey = (env) => crypto.subtle.importKey("raw", utf8.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const cookie = (name, value, maxAge, path = "/") => `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
async function signSession(env, user) {
  const body = b64url(utf8.encode(JSON.stringify({ ...user, exp: Date.now() + SESSION_DAYS * 864e5 })));
  return `${body}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(env), utf8.encode(body))))}`;
}
async function readSession(request, env) {
  if (!loginOn(env)) return null;
  const m = /(?:^|;\s*)bk_session=([\w-]+)\.([\w-]+)/.exec(request.headers.get("Cookie") || "");
  if (!m) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(env), unb64url(m[2]), utf8.encode(m[1])))) return null;
    const user = JSON.parse(text(unb64url(m[1])));
    return user && user.exp > Date.now() && /^\d{17,20}$/.test(user.id) ? user : null;
  } catch (e) { return null; }
}
// Where to go back to after signing in: a page of the site, with its language
const backTo = (to, otherwise = "/submit-run") => (/^\/[\w/-]*(\?[\w=&-]*)?$/.test(to || "") ? to : otherwise);

// profile: also ask to put their stats on their Discord profile (/api/profile, see "Stats on Discord profiles"),
// which comes back to their own panel unless it says where
async function login(request, env, profile = false) {
  const url = new URL(request.url);
  const to = backTo(url.searchParams.get("to"), profile ? "/?me=1" : "/submit-run");
  if (!loginOn(env)) return Response.redirect(`${url.origin}/submit-run`, 302);
  if (profile && !profileOn(env)) return Response.redirect(url.origin + to, 302);
  const state = b64url(crypto.getRandomValues(new Uint8Array(18)));
  const auth = new URL("https://discord.com/oauth2/authorize");
  auth.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID, response_type: "code", scope: profile ? `identify ${PROFILE_SCOPE}` : "identify", prompt: "none", state,
    redirect_uri: `${url.origin}/api/login/callback`,
  });
  // The state comes back from Discord and has to match, so nobody can sign someone in with their own account
  const headers = new Headers({ Location: auth.href });
  headers.append("Set-Cookie", cookie("bk_login", `${state}.${b64url(utf8.encode(to))}`, 600, "/api/login"));
  return new Response(null, { status: 302, headers });
}
async function loginCallback(request, env, ctx) {
  const url = new URL(request.url);
  const m = /(?:^|;\s*)bk_login=([\w-]+)\.([\w-]+)/.exec(request.headers.get("Cookie") || "");
  let to = "/submit-run";
  try { if (m) to = backTo(text(unb64url(m[2]))); } catch (e) { /* stays /submit-run */ }
  const back = (session) => {
    // A player's profile on Discord needs a session (see toDiscord), so without one it would only ask again
    if (!session && to.startsWith("/to-discord/")) to = "/";
    const headers = new Headers({ Location: url.origin + to });
    headers.append("Set-Cookie", cookie("bk_login", "", 0, "/api/login"));
    if (session) headers.append("Set-Cookie", cookie("bk_session", session, SESSION_DAYS * 86400));
    return new Response(null, { status: 302, headers });
  };
  const code = url.searchParams.get("code");
  if (!loginOn(env) || !m || !code || url.searchParams.get("state") !== m[1]) return back(null); // cancelled, or a stale link
  const token = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code,
      redirect_uri: `${url.origin}/api/login/callback`,
    }),
    signal: AbortSignal.timeout(5000),
  }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const me = token && token.access_token
    ? await fetch(`${DISCORD_API}/users/@me`, { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
    : null;
  if (!me || !/^\d{17,20}$/.test(me.id)) {
    console.error("login: Discord didn't hand over the account");
    return back(null);
  }
  // From /api/profile: their stats go on their Discord profile now (Discord only hands over this scope when it was
  // asked for, and they said yes)
  if (String(token.scope || "").split(/\s+/).includes(PROFILE_SCOPE) && profileOn(env)) {
    await connectProfile(env, ctx, me.id, tokensFrom(token)).catch((e) => console.error(`profile of ${me.id}: couldn't put it on: ${(e && e.message) || e}`));
  }
  return back(await signSession(env, { id: me.id, name: me.global_name || me.username, avatar: picOf(me) }));
}
// profile: whether their stats are on their Discord profile, or null when that isn't set up. role: whether they have
// the Discord Profile App role on our server, which Discord needs before it shows them (asked only when they're on).
// Both come from one look at their roles on our server (see memberOf), at most a minute old, or ten seconds when the
// page asks again after they've been off getting the Discord Profile App role (?fresh=1).
async function whoAmI(request, env, ctx) {
  // Each time someone opens the site, the page asks this once: a page view (not ?fresh=1, the page asking again)
  if (env.PAGE_VIEWS && !new URL(request.url).searchParams.has("fresh")) {
    ctx.waitUntil(countView(request, env).catch((e) => console.error(`page views: ${(e && e.message) || e}`)));
  }
  const user = await readSession(request, env);
  const profile = user && profileOn(env) ? !!(await env.PROFILES.get(profileKey(user.id)).catch(() => null)) : null;
  // Whether Ballkyrie tells them when someone beats their time (setBeaten), or null when that isn't set up
  const beaten = user && beatenOn(env) ? !!(await env.PROFILES.get(beatenKey(user.id)).catch(() => null)) : null;
  const maxAge = new URL(request.url).searchParams.has("fresh") ? 10 : 60;
  const member = user && env.DISCORD_BOT_TOKEN ? await memberOf(env, user.id, maxAge).catch((e) => {
    console.error(`me ${user.id}: couldn't see their roles: ${(e && e.message) || e}`);
    return null;
  }) : null;
  const reviewer = isReviewerIn(env, member), admin = isAdminIn(env, member);
  // The name a moderator or admin gave them, when they can't change it or their link themselves ("" with no runs yet), or null
  const rules = user ? await playerRules(env, user.id).catch(() => ({})) : {};
  const locked = rules.locked ? rules.name || "" : null, blocked = !!rules.blocked;
  const role = profile ? await hasProfileRoleIn(env, ctx, member) : false;
  // The courses they sent (see "Private data"), by id, for their list on the Submit a course page and Edit
  const priv = user ? await privateCourses(env).catch((e) => {
    console.error(`me ${user.id}: couldn't read who sent which course: ${(e && e.message) || e}`);
    return { courses: {} };
  }) : null;
  const courses = priv ? Object.entries(priv.courses).filter(([, c]) => c && c.sender === user.id).map(([id]) => id) : [];
  // Their picture as it is now: the session's is from when they signed in, and stops working once they change it
  const avatar = (member && member.avatar) || (user && user.avatar);
  return answer(200, { on: loginOn(env), user: user && { id: user.id, name: user.name, avatar, reviewer, admin, profile, role, beaten, courses, locked, blocked } });
}
// A member of our server as Discord has them ({ roles, avatar }), or null when they aren't on it, for the reviewer
// check, the Discord Profile App role, and their picture. Every page load asks (/api/me), so an answer is kept here for
// a minute, and reused while it's at most maxAge seconds old (0: ask Discord again, as before a run or claim is checked).
async function memberOf(env, id, maxAge) {
  const key = cacheKey(`member/${id}`);
  if (maxAge > 0) {
    const hit = await caches.default.match(key).catch(() => null);
    const kept = hit && (await hit.json().catch(() => null));
    if (kept && Date.now() - kept.at < maxAge * 1000) return kept.member;
  }
  const member = await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/members/${id}`);
  const kept = { at: Date.now(), member: member ? { roles: Array.isArray(member.roles) ? member.roles : [], avatar: member.user ? picOf(member.user, member) : "" } : null };
  await caches.default.put(key, new Response(JSON.stringify(kept), { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {});
  return kept.member;
}

/* Saving a run, and checking top-10 runs
   Every run sent from the website gets an id, for its page (ballkour.com/runs/<id>), and the time it was sent
   ("sentAt"). Ids are numbers in the order runs are saved, from 1 ("1", "2", …), counted by runs.json's "lastId" so
   none is ever used twice, even after a run is deleted by hand. (The first few runs, from before, have random ids.) A run that would put its player on a course's top 10 (their new best, faster than the #10's) isn't put
   on the board straight away: it waits in runs.json's "pending" until a reviewer checks its video, on its page or at
   ballkour.com/submit-run, then goes on the board (Approve, into "runs") or into "declined" (Turn down), either way with
   who checked it and when ("checkedBy" and "checkedAt"). So a top-10 run needs a video, and one without is turned
   down ({ error: "video" }). Every other run goes on the board straight away, with or without one. Turned-down
   runs are kept so their page can still say what happened, and reviewers can look back over every run. Reviewers are
   everyone on the server with a role in REVIEWER_ROLES (wrangler.toml). Discord is asked right before every Approve or
   Turn down, so taking someone's role away takes their reviewing away too (and the page catches up within a minute). Ballkyrie's leaderboard code and the website's boards only read "runs" and
   "removed", so a waiting or turned-down run is on no board.
     GET  /api/pending   the runs waiting for a check (reviewers only)
     POST /api/review    { course, id, approve, reason } (reviewers only, their own runs too): turning one down needs
                         a reason, up to 300 characters (error "reason"), which is kept as its "reason" */
const idList = (s) => String(s || "").split(/[\s,]+/).filter(Boolean);
// Whether a member (from memberOf) has a reviewer role
const isReviewerIn = (env, member) => !!member && idList(env.REVIEWER_ROLES).some((r) => member.roles.includes(r));
// Or an admin role (ADMIN_ROLES in wrangler.toml), which can change anyone's course (see "Courses")
const isAdminIn = (env, member) => !!member && idList(env.ADMIN_ROLES).some((r) => member.roles.includes(r));
async function isAdmin(env, user, maxAge = 0) {
  if (!user || !idList(env.ADMIN_ROLES).length || !env.DISCORD_BOT_TOKEN) return false;
  try {
    return isAdminIn(env, await memberOf(env, user.id, maxAge));
  } catch (e) {
    console.error(`admin ${user.id}: couldn't tell if they have an admin role: ${(e && e.message) || e}`);
    return false;
  }
}
// Discord not answering counts as no, so nobody gets in by a hiccup. maxAge (see memberOf): a minute for the list of
// runs waiting, and none (Discord is asked right then) before a run or claim is checked.
async function isReviewer(env, user, maxAge = 0) {
  if (!user) return false;
  if (!idList(env.REVIEWER_ROLES).length || !env.DISCORD_BOT_TOKEN) return false;
  try {
    return isReviewerIn(env, await memberOf(env, user.id, maxAge));
  } catch (e) {
    console.error(`reviewer ${user.id}: couldn't tell if they have a reviewer role: ${(e && e.message) || e}`);
    return false;
  }
}
const runKey = (r) => (r.discord ? "d:" + r.discord : "n:" + String(r.name).toUpperCase());
const sameRunAs = (a, b) => a.time === b.time && (a.discord && b.discord ? a.discord === b.discord : String(a.name).toUpperCase() === String(b.name).toUpperCase());
const runByTime = (a, b) => toSeconds(a.time) - toSeconds(b.time) || score(a) - score(b);
// A run played in Assist Mode has a ground time (score() in ratings.js) instead of mistakes, written like a time, the
// way the game and the site show it: "12.34", or "1:05.20"
const isGround = (r) => !!r && Number.isInteger(r.ground);
function groundText(cs) {
  const m = Math.floor(cs / 6000), s = ((cs % 6000) / 100).toFixed(2);
  return m ? `${m}:${s.padStart(5, "0")}` : s;
}
// How much a ground time changed: "−1.20s", "+0.35s", or "Same"
const groundChange = (cs) => (cs ? `${cs < 0 ? "−" : "+"}${gapText(Math.abs(cs) / 100)}` : "Same");
// The runs in a course's own file (its .opy top 10, or its .json), from the cached game data
function fileRuns(file, body) {
  if (!file || typeof body !== "string") return [];
  if (file.endsWith(".opy")) {
    const rows = [];
    for (const m of body.matchAll(/lb\[(\d+)\]\s*=\s*"([^"]*)"(?:[ \t]*#[ \t]*discord:[ \t]*(\d{17,20}))?/g)) {
      const [name, time, miss] = m[2].split(",").map((s) => s.trim());
      if (name && /^(\d{1,2}:)?\d{1,2}:\d{2}\.\d{2}$/.test(time) && /^\d+$/.test(miss)) rows[Number(m[1])] = { name, discord: m[3] || "", time, mistakes: Number(miss) };
    }
    // lbRunInfo(rank, "YYYY-MM-DD", "host/path"): its date and video, the same way the page reads them (parseBoard())
    for (const m of body.matchAll(/lbRunInfo\(\s*(\d+)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/g)) {
      const r = rows[Number(m[1])];
      if (!r) continue;
      r.date = m[2];
      if (/^[a-z0-9.-]+\.[a-z]{2,}(\/[^\s"'<>]*)?$/i.test(m[3])) r.video = "https://" + m[3];
    }
    return rows.filter(Boolean);
  }
  try {
    const runs = JSON.parse(body);
    return Array.isArray(runs) ? runs.filter((r) => r && typeof r.name === "string" && typeof r.time === "string" && Number.isInteger(r.mistakes)) : [];
  } catch (e) { return []; }
}
// The runs on a course's old boards in history.json (from the cached game data), or [] when it can't be read
function historyRuns(files, n) {
  try {
    const h = JSON.parse(files && files["leaderboards/history.json"]);
    const boards = (h && h[n] && h[n].boards) || [];
    return (Array.isArray(boards) ? boards : []).flat().filter((r) => r && typeof r.name === "string" && typeof r.time === "string" && Number.isInteger(r.mistakes));
  } catch (e) { return []; }
}
/* A run played in Assist Mode ("mode": "assisted" in runs.json) goes on its course's assisted board, which has its
   own places, records, and rating (Ballkyrie's leaderboard code posts it, and gives out the "(Assisted)" roles): only the other
   assisted runs count there, and it counts for nothing else. The courses' files and the old boards in history.json's
   "boards" only have regular runs (the assisted boards the bot posted are under "assisted"). */
const ASSISTED = "assisted";
const isAssisted = (r) => !!r && r.mode === ASSISTED;
// The runs in a list that are on the same boards as run: the assisted ones, or the regular ones
const ofMode = (list, run) => (Array.isArray(list) ? list : []).filter((r) => !!r && isAssisted(r) === isAssisted(run));
// Where a run would place on its course's board (1 + the other players whose best is faster), and whether it's its
// player's new best there, which is the only way it changes the board. pool and removed: the runs of its board's
// (see ofMode).
function placeOf(run, pool, removed) {
  const best = new Map();
  let mine = null;
  for (const r of pool) {
    if (!r || typeof r.time !== "string" || typeof r.name !== "string" || removed.some((x) => sameRunAs(x, r))) continue;
    if (runKey(r) === runKey(run)) { if (!mine || runByTime(r, mine) < 0) mine = r; continue; }
    const had = best.get(runKey(r));
    if (!had || runByTime(r, had) < 0) best.set(runKey(r), r);
  }
  return { rank: 1 + [...best.values()].filter((r) => runByTime(r, run) < 0).length, newBest: !mine || runByTime(run, mine) < 0 };
}
// runs.json's groups of runs, by course number, in the order they're written. "archived" has the runs of a
// course from before a change to its layout archived them, each with "archive": its number in the course's "archives"
// in history.json (see "Archiving a course's runs"). The boards only read "runs" and "removed", so they're on none
// but their legacy board.
const RUN_GROUPS = ["runs", "pending", "declined", "removed", "archived"];
const SHOWN_GROUPS = ["runs", "archived"]; // the ones on a board, today's or one from before
// The number for the next run's id: one more than runs.json's "lastId", or than any numbered run in it (in case
// "lastId" is missing, or was edited by hand)
function nextId(data) {
  let last = Number.isInteger(data.lastId) ? data.lastId : 0;
  for (const k of RUN_GROUPS) {
    for (const list of Object.values(data[k])) {
      for (const r of Array.isArray(list) ? list : []) if (r && /^\d{1,9}$/.test(r.id)) last = Math.max(last, Number(r.id));
    }
  }
  return last + 1;
}
// Now, to the second, for "sentAt" and "checkedAt"
const stamp = () => new Date().toISOString().slice(0, 19) + "Z";
// One run per line, so runs.json stays easy to read and edit by hand
function dumpRuns(data) {
  const run = (r) => (r && typeof r === "object" && !Array.isArray(r)
    ? "{" + Object.entries(r).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ") + "}"
    : JSON.stringify(r));
  const group = (obj) => {
    const keys = Object.keys(obj && typeof obj === "object" ? obj : {}).filter((k) => Array.isArray(obj[k]) && obj[k].length)
      .sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : 1));
    return keys.length ? "{\n" + keys.map((k) => `    ${JSON.stringify(k)}: [\n` + obj[k].map((r) => "      " + run(r)).join(",\n") + "\n    ]").join(",\n") + "\n  }" : "{}";
  };
  // Other lists (the claims) one item per line too
  const other = (v) => (Array.isArray(v) && v.length ? "[\n" + v.map((r) => "    " + run(r)).join(",\n") + "\n  ]" : JSON.stringify(v));
  const others = Object.entries(data).filter(([k]) => !RUN_GROUPS.includes(k));
  return "{\n" + RUN_GROUPS.map((k) => `  ${JSON.stringify(k)}: ${group(data[k])}`).join(",\n") +
    others.map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${other(v)}`).join("") + "\n}\n";
}
// history.json the way Ballkyrie's leaderboard code writes it (dumpHistory() in its bot.mjs), one run per line: keep the two in step
function dumpHistory(data) {
  const run = (r) => "{" + Object.entries(r).filter(([, v]) => v !== "" && v !== undefined)
    .map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ") + "}";
  const entry = (e) => Object.entries(e).map(([k, v]) => {
    if (k === "legacy" && Array.isArray(v)) return `    "legacy": [\n${v.map((r) => "      " + run(r)).join(",\n")}\n    ]`;
    if ((k === "boards" || k === ASSISTED) && Array.isArray(v)) return `    ${JSON.stringify(k)}: [\n${v.map((b) => `      [\n${b.map((r) => "        " + run(r)).join(",\n")}\n      ]`).join(",\n")}\n    ]`;
    // Each archive (see "Archiving a course's runs") on a line, then its boards, one run per line
    if (k === "archives" && Array.isArray(v)) return `    "archives": [\n${v.map((a) => {
      const { boards = [], [ASSISTED]: assisted = [], ...meta } = a;
      const list = (b) => `[${b.length ? `\n${b.map((x) => `          [\n${x.map((r) => "            " + run(r)).join(",\n")}\n          ]`).join(",\n")}\n        ` : ""}]`;
      return `      {\n${Object.entries(meta).map(([mk, mv]) => `        ${JSON.stringify(mk)}: ${JSON.stringify(mv)}`).join(",\n")},\n        "boards": ${list(boards)},\n        ${JSON.stringify(ASSISTED)}: ${list(assisted)}\n      }`;
    }).join(",\n")}\n    ]`;
    return `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`;
  }).join(",\n");
  return `{\n${Object.entries(data).map(([k, e]) => `  ${JSON.stringify(k)}: {\n${entry(e)}\n  }`).join(",\n")}\n}\n`;
}
async function runsApi(env) {
  return { ...githubHeaders(env), ...(appOn(env) ? { Authorization: `Bearer ${await appToken(env)}` } : {}), Accept: "application/vnd.github+json" };
}
// A file on the data branch as it is now, through GitHub's API: its text (null if there's none yet, with Discord IDs
// for the refs in it, see "Discord IDs stay here") and its sha. where: another repo and branch ({ repo, branch }, see
// privateWhere), and asIs: the refs in it stay refs
async function readData(env, headers, path, where = null) {
  const repo = (where && where.repo) || REPO, branch = (where && where.branch) || dataBranch(env);
  const got = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=${branch}`, { headers, signal: AbortSignal.timeout(5000) });
  if (!got.ok && got.status !== 404) throw new Error(`reading it: ${got.status} ${(await got.text()).slice(0, 200)}`);
  const meta = got.ok ? await got.json() : null;
  // GitHub only hands over a file's text this way up to 1 MB
  if (meta && !meta.content && meta.size) throw new Error("it's over 1 MB, too big for GitHub's API to hand over");
  const raw = meta ? text(unbase64(meta.content)) : null;
  return { raw: raw !== null && !(where && where.asIs) ? await openIds(env, raw) : raw, sha: meta && meta.sha };
}
// runs.json's text → its data, with every group in RUN_GROUPS always there
function loadRuns(raw) {
  let data;
  try { data = raw === null ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  for (const k of RUN_GROUPS) if (!data[k] || typeof data[k] !== "object" || Array.isArray(data[k])) data[k] = {};
  return data;
}
// history.json's text → its data. It has to be there already: Ballkyrie's leaderboard code starts it.
function loadHistory(raw) {
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  return data;
}
// runs.json as it is on the data branch, and its sha (null if there's none)
async function readRuns(env, headers) {
  const { raw, sha } = await readData(env, headers, RUNS_FILE);
  return { data: loadRuns(raw), sha };
}
const listIn = (group, n) => (Array.isArray(group[n]) ? group[n] : (group[n] = []));
// Changes a file on the data branch through GitHub's API: load(text) reads it, edit(data) changes that and says what
// to commit ({ message }), or that nothing needs saving ({ skip: true }), or what went wrong ({ error, status }), and
// dump(data) writes it out. It's read again and redone if someone else saved in between. → what edit said, and the
// new file as { text } (null when nothing was saved). where: another repo and branch, as readData's
async function editData(env, path, load, dump, edit, where = null) {
  const repo = (where && where.repo) || REPO, branch = (where && where.branch) || dataBranch(env);
  const file = path.split("/").pop();
  let headers, why = "";
  try { headers = await runsApi(env); } catch (e) { console.error(`${file}: ${e.message}`); return { error: "off", status: 502 }; }
  for (let attempt = 0; attempt < 3; attempt++) {
    let data, sha;
    try { const got = await readData(env, headers, path, where); data = load(got.raw); sha = got.sha; } catch (e) { why = e.message; break; }
    const out = edit(data);
    if (out.error || out.skip) return { ...out, text: null };
    const next = dump(data);
    // The game repo is public: refs in place of the Discord IDs there, once DATA_REFS is on
    const saved = repo === REPO ? await sealIds(env, next) : next;
    const put = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ message: out.message, content: base64(utf8.encode(saved)), branch, ...(sha ? { sha } : {}) }),
      signal: AbortSignal.timeout(8000),
    }).catch((e) => ({ ok: false, status: 0, text: async () => String((e && e.message) || e) }));
    if (put.ok) return { ...out, text: next };
    // No answer in time: it can be saved all the same, which reading it again tells
    if (!put.status && (await readData(env, headers, path, where).catch(() => ({}))).raw === next) return { ...out, text: next };
    why = `saving it: ${put.status} ${(await put.text()).slice(0, 300)}`;
    if (put.status !== 409) break; // 409: the file changed since it was read, so read it again
  }
  console.error(`${file}: couldn't save it, ${why}`);
  return { error: "off", status: 502 };
}
const editRuns = (env, edit) => editData(env, RUNS_FILE, loadRuns, dumpRuns, edit);

/* ---------- Private data ----------
   What mustn't be public goes in a private repo, PRIVATE_REPO, not the game repo, whose data branch anyone can read.
   The GitHub App saves there too, so it needs to be on that repo as well (its Contents: Read and write cover it). Its
   main branch is the real one, and the test copy uses its DATA_BRANCH there too (privateBranch). For now it has who
   sent each course and who changed or deleted it, so their Discord IDs aren't in the course list (courses.json there):
     courses.json   { "courses": { "<course id>": { "sender": "<Discord ID>",
                      "log": [{ "at", "by" (their Discord ID), "did": "edit", "delete", "broken", "fixed", "undo", "redo", "hide", "show", or "restore" }]
                      (the last 50), and while it's hidden, "hidden": { "at", "by" (their Discord ID), "byName", "reason" } (see "Hiding a course"),
                      and "discord": { "forums": [{ "id", "was" (its permissions) }], "role": { "id", "name" }, "answer": { "title", "description" } },
                      what those were before (see "A hidden course on Discord") } } }
   Ballkour's first courses (1–15) weren't sent from the website: their sender is who can change them besides admins
   (Senimar on 8–15), and one without a line has nobody but admins.
   Beside it, course-data/ has layouts' course data with their makers' comments (see "Comments in the course data"), and
   wip-courses.json and wip-courses/ the courses people are still making (see "WIP courses"), and role-members.json who
   has each course's role on our Discord (see "Who has the course roles").
   courses.json is kept here for a minute (privateCourses), as /api/me says which courses are theirs on every page load. A course
   line from before (in the test copy's data) has its sender in its own "discord", which a change moves here. */
const PRIVATE_REPO = "ballhallaa/ballkour-private";
const PRIVATE_COURSES = "courses.json";
const privateBranch = (env) => env.DATA_BRANCH || "main";
const privateWhere = (env) => ({ repo: PRIVATE_REPO, branch: privateBranch(env) });
function loadPrivateCourses(raw) {
  let data;
  try { data = raw === null || raw === undefined ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  if (!data.courses || typeof data.courses !== "object" || Array.isArray(data.courses)) data.courses = {};
  return data;
}
// One course per line, by number, so it stays easy to read and edit by hand
function dumpPrivateCourses(data) {
  const lines = (o) => {
    const ids = Object.keys(o).sort((a, b) => Number(a) - Number(b));
    return "{" + (ids.length ? "\n" + ids.map((id) => `    ${JSON.stringify(id)}: ${JSON.stringify(o[id])}`).join(",\n") + "\n  " : "") + "}";
  };
  return `{\n  "courses": ${lines(data.courses)}\n}\n`;
}
const putPrivateCourses = (text) => caches.default.put(cacheKey("private-courses"), new Response(text, { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {});
// courses.json, from here when it's at most a minute old (fresh: from GitHub), or throws when it can't be read. It's
// always there, so not finding it means the GitHub App can't reach PRIVATE_REPO.
async function privateCourses(env, fresh = false) {
  if (!fresh) {
    const hit = await caches.default.match(cacheKey("private-courses")).catch(() => null);
    if (hit) return loadPrivateCourses(await hit.text());
  }
  const { raw } = await readData(env, await runsApi(env), PRIVATE_COURSES, privateWhere(env));
  if (raw === null) throw new Error(`no ${PRIVATE_COURSES} on ${PRIVATE_REPO}'s ${privateBranch(env)}: is the GitHub App on that repo?`);
  await putPrivateCourses(raw);
  return loadPrivateCourses(raw);
}
async function editPrivateCourses(env, edit) {
  const saved = await editData(env, PRIVATE_COURSES, loadPrivateCourses, dumpPrivateCourses, edit, privateWhere(env));
  if (saved.text) await putPrivateCourses(saved.text);
  return saved;
}
// Whoever sent course c (its Discord ID), or "" when nobody knows
const senderIn = (priv, c) => String((priv.courses[c.id] && priv.courses[c.id].sender) || c.discord || "");
// Who did something to it, kept privately: a change ("edit"), a deletion ("delete"), marking it broken ("broken")
// or fixed ("fixed", see "Marking a course broken"), or undoing or redoing a change ("undo", "redo", see "Undoing a
// change")
const DID = { edit: "changed", delete: "deleted", broken: "marked broken", fixed: "marked fixed", undo: "undid a change to", redo: "redid a change to", hide: "hid", show: "put back", restore: "restored" };
// (more: what else to keep on its line, or undefined to take something off)
async function logPrivately(env, c, sender, user, at, did, more = {}) {
  const saved = await editPrivateCourses(env, (data) => {
    const was = data.courses[c.id] || {};
    data.courses[c.id] = { ...was, sender: was.sender || sender, ...more, log: [...(Array.isArray(was.log) ? was.log : []), { at, by: user.id, did }].slice(-50) };
    return { message: `chore: ${user.id === sender ? "its sender" : user.name} ${DID[did]} course ${c.n}` };
  });
  if (saved.error) console.error(`course ${c.id}: couldn't keep who ${DID[did]} it in ${PRIVATE_REPO}`);
  return !saved.error;
}
// The site shows a saved run straight away: the cached game data gets the new runs.json (and history.json, when that
// changed too: see "Claiming legacy runs"), and the player's Discord name and picture go in until the next lookup has
// them. That copy is only kept here for a few minutes, so adding someone never puts off the lookup for everyone else
// (in PROFILES they have no "at" yet, so the next lookup takes them first). Both go in PROFILES too (saveCopy), so
// every location shows them within a minute or two, not only this one. (The cron's copies have the change too: both
// files are read through GitHub's API, which doesn't serve old copies the way raw files can.)
async function putCached(name, ttl, body) {
  await Promise.all([
    caches.default.put(cacheKey(name), new Response(body, { headers: { "Cache-Control": `public, max-age=${ttl}` } })),
    caches.default.put(cacheKey(name, true), new Response(body, { headers: { "Cache-Control": `public, max-age=${STALE_FOR}` } })),
  ]);
}
async function showSaved(env, runsText, user, historyText = null) {
  const gameCopy = (runsText || historyText) && (await latestCopy(env, "game"));
  if (gameCopy) {
    const d = JSON.parse(gameCopy);
    if (runsText) d.files[RUNS_FILE] = runsText;
    if (historyText) d.files[HISTORY_FILE] = historyText;
    await saveCopy(env, "game", 60, JSON.stringify(d));
  }
  const playersCopy = user && (await latestCopy(env, "players"));
  if (playersCopy) {
    const d = JSON.parse(playersCopy);
    if (!(d[user.id] && d[user.id].name) && !(await playerRules(env, user.id)).hidden) { d[user.id] = { name: user.name, avatar: user.avatar }; await saveCopy(env, "players", 5 * 60, JSON.stringify(d)); }
  }
}
// The game data's course files, names, and list, the way a page gets them (see gameData)
async function gameInfo(env, ctx) {
  try {
    const { files = null, names = {}, flags = {}, courses = [] } = JSON.parse(await game(env, ctx));
    return { files, names, flags, courses };
  } catch (e) { return { files: null, names: {}, flags: {}, courses: [] }; }
}
const courseFile = (files, n) => files && Object.keys(files).find((k) => k.startsWith(`leaderboards/${n}-`) && /\.(opy|json)$/.test(k));
/* ---------- Each run's page ----------
   Every run sent from the website has a page, ballkour.com/runs/<id>, which the page itself draws from runs.json (see
   "A run's page" in index.html): the run, its video, and what it did to the boards, both when it was sent and on
   today's boards. Reviewers get Approve and Turn down there too.
   Ballkyrie posts every run, unassisted and assisted alike, in the runs channel (RUNS_CHANNEL in wrangler.toml), with a
   View run button to its page (see runPost). The post stays as it was
   sent, except that a top-10 run's, which waits for a check, turns green or red once a moderator approves it or turns
   it down, says who did and when, and gets the numbers as they are then, the same as the ping to its player
   (afterCheck). For that, the post's message on Discord (and its channel) is kept in PROFILES as post:<id> until then.
   Ballkyrie needs to be able to see the channel, send messages, and embed links there.
   What a run did when it was sent is worked out here as it's sent (runStats) and kept in PROFILES as run:<id>, so it
   doesn't change as other runs come in.
     GET /api/run?id=<id>   { stats } (null when there are none: PROFILES isn't set up, or it isn't saved yet) */
const statsKey = (id) => `run:${id}`;
const postKey = (id) => `post:${id}`;
// What a course is worth, all of it for the record (see ratings.js). It was 10,000 until November 2026, and what was
// kept for a run before then has no scale: it's served on today's, a tenth of it (onScale), so its page agrees with
// the boards.
const RATING_SCALE = 1000;
function onScale(stats) {
  if (!stats || stats.scale === RATING_SCALE) return stats;
  const tenth = (v) => (typeof v === "number" ? Math.round(v / 10) : v);
  const pair = (p) => (Array.isArray(p) ? p.map(tenth) : p);
  const alone = stats.alone && typeof stats.alone === "object" ? { ...stats.alone, points: tenth(stats.alone.points) } : stats.alone;
  return { ...stats, points: pair(stats.points), rating: pair(stats.rating), alone, scale: RATING_SCALE };
}
// What a run did to the boards: where its player stood on its course and in the player ratings just before it, and
// with it (a run waiting for a check, as if it were on the board already). before is runs.json as it was just before.
// The page works out the same numbers from today's boards (statsFrom() in index.html): keep the two in step.
//   { place, was, players, best, bestMiss, old, record, points, rating, rank, of, tier, courses, counted,
//     top10s, podiums, records, global, globalOf, globalCounts, globalCounted, playersBefore, ofBefore, globalOfBefore,
//     scale, alone }
// place and was are their place on the course with and before the run (was is null on their first run there),
// players how many players are on the course's board with it (what was kept before there was players has none), best
// and old their best time there with and before it, and bestMiss the mistakes on that best, or its ground time on an
// assisted board (it isn't the run when its time or mistakes aren't the run's: a tie on time goes to fewer). points
// (the course rating), rating, rank (their place in the ratings), and
// tier are [before, with] (before null when they weren't rated yet, the pair null when the course isn't rated), of is
// how many players are rated, courses [before, with] the rated courses they've run out of counted, and top10s,
// podiums, and records [before, with] over every course. global is their Top %, rating, and place in the Global rating
// [before, with], each { tier, rating, rank } (before null when they weren't rated yet, global null when they aren't
// with it either; what was kept before there was global has none, and before it had rating and rank, just the tier),
// and globalOf how many players are in it. playersBefore, ofBefore, and globalOfBefore are how many there were on the
// course's board, rated, and in the Global rating before the run (what was kept before has none). alone is the run by itself, for one that isn't its player's
// best (which changes none of the above): { place } among everyone else's bests, and the course rating its time gets
// ({ points }, null when the course isn't rated). scale is what a course was worth when they were worked out (see
// RATING_SCALE).
// An assisted run's are all on the assisted boards, and its ratings are the assisted ones.
function runStats(game, before, run, n) {
  const key = playerKey(run);
  const after = structuredClone(before);
  listIn(after.runs, n).push(run);
  // Their place in the Global rating too (the unassisted and assisted ratings put together, see combine()), for their
  // (Global) role on Discord. The other kind's ratings don't change with this run, so they're worked out once.
  // Their Top 10s, Podiums, and Records over these courses' boards, and the board of course n (board)
  const medalsIn = (courses) => {
    const medals = { top10s: 0, podiums: 0, records: 0 };
    let board = [];
    for (const c of courses) {
      const { top, rest } = standings(c);
      const all = [...top, ...rest];
      if (c.n === n) board = all;
      const i = all.findIndex((r) => playerKey(r) === key);
      if (i < 0) continue;
      if (i < 10) medals.top10s++;
      if (i < 3) medals.podiums++;
      if (i === 0) medals.records++;
    }
    return { medals, board };
  };
  const otherCourses = loadCourses({ ...game.files, [RUNS_FILE]: JSON.stringify(before) }, game.courses, { assisted: !isAssisted(run) });
  const other = rate(otherCourses);
  // And on the other kind's boards, for their Global counts (both kinds' boards together)
  const otherMedals = medalsIn(otherCourses).medals;
  const side = (runs) => {
    const courses = loadCourses({ ...game.files, [RUNS_FILE]: JSON.stringify(runs) }, game.courses, { assisted: isAssisted(run) });
    const { medals, board } = medalsIn(courses);
    const at = board.findIndex((r) => playerKey(r) === key);
    const rated = rate(courses);
    // combine() takes the unassisted ratings first: for an assisted run, that's the other kind's
    const all = combine(isAssisted(run) ? [other, rated] : [rated, other]);
    const g = all.players.find((x) => x.key === key) || null;
    return { board, at, best: at >= 0 ? board[at] : null, p: rated.players.find((x) => x.key === key) || null, g, gTotal: all.players.length, gCounted: all.counted.length, total: rated.players.length, counted: rated.counted.length, medals };
  };
  const b = side(before), a = side(after);
  // Whether its course counts for the ratings: a remake's does even when its latest code is broken (see loadCourses),
  // but not one marked broken (see "Marking a course broken")
  const rated = (({ broken, remake, brokenMark }) => (!broken || remake) && !brokenMark)(game.courses.find((c) => c.n === n) || { broken: true });
  const record = a.board[0];
  const pair = (get) => (a.p && get(a.p) !== undefined ? [b.p && get(b.p) !== undefined ? get(b.p) : null, get(a.p)] : null);
  const round = (v) => (v === undefined ? undefined : Math.round(v));
  const globalOf = (p) => ({ tier: p.tier, rating: Math.round(p.rating), rank: p.rank });
  return {
    place: a.at >= 0 ? a.at + 1 : null,
    was: b.at >= 0 ? b.at + 1 : null,
    players: a.board.length,
    best: a.best ? a.best.time : null,
    bestMiss: a.best ? score(a.best) : null,
    old: b.best ? b.best.time : null,
    record: a.at === 0 && (!b.board[0] || runByTime(a.best, b.board[0]) < 0),
    points: pair((p) => round(p.points[n])),
    rating: pair((p) => Math.round(p.rating)),
    rank: pair((p) => p.rank),
    of: a.total,
    tier: pair((p) => p.tier),
    global: a.g ? [b.g ? globalOf(b.g) : null, globalOf(a.g)] : null,
    globalOf: a.gTotal,
    // Their courses run, Top 10s, Podiums, and Records over both kinds' boards [before, with], and how many courses
    // count toward the Global rating
    globalCounts: a.g ? {
      courses: [b.g ? b.g.courses : 0, a.g.courses],
      ...Object.fromEntries(["top10s", "podiums", "records"].map((k) => [k, [b.medals[k] + otherMedals[k], a.medals[k] + otherMedals[k]]])),
    } : null,
    globalCounted: a.gCounted,
    // How many were in each before the run: on the course's board, rated in the run's kind, and in the Global rating
    playersBefore: b.board.length,
    ofBefore: b.total,
    globalOfBefore: b.gTotal,
    courses: a.p ? [b.p ? b.p.courses : 0, a.p.courses] : null,
    counted: a.counted,
    top10s: [b.medals.top10s, a.medals.top10s],
    podiums: [b.medals.podiums, a.medals.podiums],
    records: [b.medals.records, a.medals.records],
    scale: RATING_SCALE,
    alone: {
      place: 1 + a.board.filter((r) => playerKey(r) !== key && runByTime(r, run) < 0).length,
      points: rated && record ? Math.round(RATING_SCALE * Math.log(1 + (Math.E - 1) * toSeconds(record.time) / toSeconds(run.time)) ** 2) : null,
    },
  };
}
// Works out what a run did as it's sent (runStats)
async function sentStats(env, ctx, { n, run, before }) {
  if (!before) return null;
  const game = await gameData(env, ctx);
  if (!game || !game.files || !Array.isArray(game.courses)) throw new Error("the game data has no course list yet");
  return runStats(game, before, run, n);
}
// A gap between two times, the way the site writes one (gap() in index.html): "0.52s", or "1:05.30" from a minute up
function gapText(sec) {
  const cs = Math.round(Math.abs(sec) * 100);
  const s = ((cs % 6000) / 100).toFixed(2);
  const m = Math.floor(cs / 6000);
  if (!m) return `${s}s`;
  return m < 60 ? `${m}:${s.padStart(5, "0")}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${s.padStart(5, "0")}`;
}
// How much a number changed: "+4", "−1", or "Same"
const changeText = (v) => (v ? `${v < 0 ? "−" : "+"}${Math.abs(v)}` : "Same");
// Where a place went: "#2 → #1", or "Same"
const movedText = (from, to) => (from === to ? "Same" : `#${from} → #${to}`);
// A player's name in an embed's title. Discord draws bold, italics, underline, strikethrough, and spoilers there, but not
// links, headings, or quotes, so only the characters for those five are escaped (no stray backslashes before a dash).
const titleSafe = (s) => String(s).replace(/([\\*_~|])/g, "\\$1");
// A player's Top % (a tier from rate(), null past the last one), under "Top %" in a run's post: "10%", or
// "Rated" for the bottom 10% (as their role on Discord), or "Unrated" when they have no rating
const tierText = (tier, rated) => (typeof tier === "number" ? `${tier}%` : rated ? "Rated" : "Unrated");
// Where a place puts a player among how many are rated: their actual Top %, which the Top % rows of a run's post show
// (#1 of 16 is 6.3%, where their role is Top 10%). It's rounded up to a tenth, so it never reads better than it is.
// null without both.
const topShare = (rank, total) => (typeof rank === "number" && total > 0 ? Math.ceil((rank / total) * 1000 - 1e-9) / 10 : null);
// A player's Top % as a run's post writes it: "6.3%" (see topShare), or for numbers kept from before there were places,
// their tier (tierText)
const shareText = (rank, total, tier, rated) => {
  const v = rated ? topShare(rank, total) : null;
  return v === null ? tierText(tier, rated) : `${v}%`;
};
// The change between two Top %s, rounded to a tenth (topShare's are, but their difference can be 0.40000000000000036)
const shareGap = (from, to) => Math.round((from - to) * 10) / 10;
// What comes after /profile/ in a player's link: the name they picked, else their number, else (no number yet) their
// Discord ID, the same as the page's linkOf(). links is links.json's players (linksIn).
const linkOf = (links, id) => (links && links[id] ? links[id].link || String(links[id].n) : id);
// When a run was sent, written by Discord in each reader's own language and time zone: "October 30, 2026 at 12:41 PM".
// A run from before the website's form only has its day ("July 21, 2026"): noon UTC is that day almost everywhere.
// "" when it has neither.
function whenText(run) {
  const at = Date.parse(run.sentAt || "");
  if (!Number.isNaN(at)) return `<t:${Math.floor(at / 1000)}:f>`;
  return /^\d{4}-\d{2}-\d{2}$/.test(run.date || "") ? `<t:${Date.parse(`${run.date}T12:00:00Z`) / 1000}:D>` : "";
}
// How long after one run another was sent, in its two biggest units: "3 months, 9 days", "2 days, 4 hours", "12
// minutes". Months and years go by the calendar (UTC). When the earlier one only has its day, it's counted in whole
// days. "" when either has no date, or they're the wrong way round.
function spanText(from, to) {
  const exact = !Number.isNaN(Date.parse(from.sentAt || ""));
  const day = (r) => (/^\d{4}-\d{2}-\d{2}$/.test(r.date || "") ? Date.parse(`${r.date}T00:00:00Z`) : NaN);
  const a = exact ? Date.parse(from.sentAt) : day(from), b = exact ? Date.parse(to.sentAt) : day(to);
  if (!(b >= a)) return "";
  // a, so many months on: the same day of the month, or the month's last when it has no such day (January 31 → February 28)
  const later = (months) => {
    const d = new Date(a);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    d.setUTCDate(Math.min(new Date(a).getUTCDate(), new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    return d.getTime();
  };
  let months = (new Date(b).getUTCFullYear() - new Date(a).getUTCFullYear()) * 12 + new Date(b).getUTCMonth() - new Date(a).getUTCMonth();
  if (later(months) > b) months--;
  const rest = Math.floor((b - later(months)) / 1000);
  const units = [
    [Math.floor(months / 12), "year"], [months % 12, "month"], [Math.floor(rest / 86400), "day"],
    [Math.floor(rest / 3600) % 24, "hour"], [Math.floor(rest / 60) % 60, "minute"], [rest % 60, "second"],
  ];
  const first = units.findIndex(([count]) => count);
  if (first < 0) return exact ? "Less than a second" : "Less than a day";
  return units.slice(first, first + 2).filter(([count]) => count).map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`).join(", ");
}
// The player's best run on the course just before this one (the run stats.old is the time of), with its mistakes (or
// ground time) and
// when it was sent: from runs.json as it was (before), or from the course's file and old boards (mine), which only
// have its day. null on their first run there, or without stats.
function bestBefore({ n, run, before, mine }, stats) {
  if (!stats || !stats.old) return null;
  const sent = before ? ofMode(before.runs[n], run) : [];
  const same = [...sent, ...(mine || [])].filter((r) => r && r.discord === run.discord && r.time === stats.old && Number.isInteger(score(r)));
  // A tie on time goes to fewer mistakes (or less ground time), as on the boards
  return same.sort((a, b) => score(a) - score(b))[0] || { time: stats.old };
}
/* The run's post in the run submissions channel. Its title says what the run is, and opens its page:
     New record submission by NAME!    their best on the course, and #1 there
     New podium submission by NAME!    their best, and #2 or #3
     New top-10 submission by NAME!    their best, and #4 to #10
     New personal best by NAME!        their best, past the top 10 (or their first run there)
     New submission by NAME!           not their best
   Under it: the course, who sent it, their in-game name, and the video, then three blocks side by side. New personal
   best is the run: its time, mistakes (or ground time), course rating, the place it takes on the course, the player's
   rating, place, and Top % in the player ratings with it, the courses they've run and their Top 10s, Podiums, and Records when it changes
   them, and its date (only in the ping: the post goes up as the run is sent, so Discord's time on it says the same). Under the blocks in the ping to the player, New Discord role names the roles on our Discord it gives them, once it's on the board. Old personal best is the same for their best on the course
   before it, with their place, rating, place, and Top % in the ratings as they were. Comparison is what changed between
   the two, and how long after the old one it came. On their first run on a course there's just the run, with what it
   added to their rating, and where it moved them in the ratings, in the same rows. A run that isn't
   their best is This run beside Personal best: its course rating and place are the ones it would get on its own, and
   neither has anything from the player ratings, which it doesn't count toward.
   A top-10 run, which waits for a check, is in yellow, with its numbers as they'd be once approved, and says so at the
   bottom, until a moderator checks it (see checkedPost, which also has what changes then). Every other run is in green. Under it are View run (which
   the title opens too), Board (the course's), and Profile (the player's panel). The ping to the player once a moderator
   checks their run has the same blocks and buttons (checkedRunMessage).
   Without stats (runStats), it has no ratings, and no best from before to compare with: just the run and its place. */
// The three blocks side by side (see runPost), for the run's post and for the ping to its player once a moderator checks
// it (checkedRunMessage), with whether it's its player's best on the course and the place it takes there. A run that's
// been turned down (checked.approve false) is Turned-down run, beside Personal best: the best it would have replaced,
// which still is, with what the run would have done.
function runBlocks({ n, run, rank, newBest, stats, before, mine, checked, pending, courseName, courseFlag }, { post = false } = {}) {
  const s = stats || {};
  // A run's ratings are the ones of its kind: the unassisted ones, or an assisted run's assisted ones, named the way
  // the Player ratings' tabs and the run's page name them (not Global, which is both put together)
  const scope = isAssisted(run) ? "Assisted" : "Unassisted";
  // Whether it's their best on the course: by its numbers, which read the boards the way the site does, or else by
  // where it placed
  const best = stats ? s.best === run.time && s.bestMiss === score(run) : !!newBest;
  const place = (best && s.place) || rank;
  const old = bestBefore({ n, run, before, mine }, stats);
  const down = !!checked && !checked.approve;
  const num = (v) => typeof v === "number";
  const of = (pair, i) => (Array.isArray(pair) && num(pair[i]) ? pair[i] : null);
  // The run's numbers (now), and those of their best before it (was): its course rating, its place on the course,
  // and their rating, place, and Top % in the player ratings
  const alone = s.alone || {};
  const ratedBefore = num(of(s.rating, 0));
  const tiers = best && Array.isArray(s.tier) && num(of(s.rating, 1)) ? s.tier : null;
  const now = best
    ? { points: of(s.points, 1), place, rating: of(s.rating, 1), rank: of(s.rank, 1), tier: tiers && shareText(of(s.rank, 1), s.of, tiers[1], true) }
    : { points: alone.points, place: alone.place || rank };
  const was = best
    ? { points: of(s.points, 0), place: s.was, rating: of(s.rating, 0), rank: of(s.rank, 0), tier: tiers && shareText(of(s.rank, 0), s.ofBefore ?? s.of, tiers[0], ratedBefore) }
    : { points: of(s.points, 1), place: s.place };
  const tierMoved = !!tiers && (was.tier !== now.tier || !ratedBefore);
  // Their Global rating, place, and Top % (the unassisted and assisted ratings put together), with the run (gNow) and
  // before it (gWas, null when they weren't in it yet), on their best only. What was kept before there were a rating
  // and place has just the Top %.
  const gl = best && Array.isArray(s.global) && s.global[1] ? s.global : null;
  const gNow = gl ? gl[1] : null, gWas = gl ? gl[0] : null;
  if (gl) {
    Object.assign(now, { gRating: gNow.rating, gRank: gNow.rank, gTier: shareText(gNow.rank, s.globalOf, gNow.tier, true) });
    Object.assign(was, { gRating: gWas && gWas.rating, gRank: gWas && gWas.rank, gTier: shareText(gWas && gWas.rank, s.globalOfBefore ?? s.globalOf, gWas && gWas.tier, !!gWas) });
  }
  const gMoved = !!gl && (!gWas || was.gTier !== now.gTier);
  // With no best from before (their first run on the course), there's no Comparison, so each row of the run's block
  // says what the run did, the way the site's result does: before → after with the change, "182 → 227 (+45)",
  // "#10 → #2 of 16 (+8)" (a climb is up), "50% → 25% (+25%)" (so is a smaller Top %), and "#1 → #1 of 16 (+0)" when it
  // didn't move, or "(New)" when there was nothing before (their first rating, or the course's first rating for them).
  // The player ratings are over every course, so a first run on one can still move a player who's run others.
  const lone = best && !old;
  // When the run was sent, which the post (post) leaves out: the post goes up as the run's sent, so Discord's time on
  // it says the same, and an old best's date is still there to compare with. The ping goes once it's checked, so it
  // keeps it.
  const runDate = !post;
  const known = (v) => (v === null || v === undefined ? null : v);
  const signed = (v) => `${v < 0 ? "−" : "+"}${Math.abs(v)}`;
  // A row's number before the run (fromV, null for nothing) and with it (to), each written by show, and the change (up:
  // how much it went up, better being up)
  const did = (fromV, to, show, up) => (fromV === null ? `${show(to)} (New)` : `${show(fromV)} → ${show(to)} (${signed(up)})`);
  const ratingDid = (fromV, to) => did(fromV, to, String, fromV === null ? 0 : to - fromV);
  // A place, of how many there were then (fromOf) and are now (toOf): "#2 of 13 → #1 of 16 (+1)". What was kept before
  // there were totals from before the run has just the place: "#2 → #1 of 16 (+1)".
  const ofText = (v, total) => `#${v}${total ? ` of ${total}` : ""}`;
  const rankDid = (fromV, fromOf, to, toOf) => (fromV === null ? `${ofText(to, toOf)} (New)` : `${ofText(fromV, fromOf)} → ${ofText(to, toOf)} (${signed(fromV - to)})`);
  // A Top % before the run (from: { rank, of, tier }, rated: they had one) and with it (to), see shareText
  const tierDid = (from, rated, to) => {
    const toText = shareText(to.rank, to.of, to.tier, true);
    if (!rated) return `${toText} (New)`;
    const fromText = shareText(from.rank, from.of, from.tier, true);
    const a = topShare(from.rank, from.of), b = topShare(to.rank, to.of);
    return `${fromText} → ${toText}${a !== null && b !== null ? ` (${signed(shareGap(a, b))}%)` : fromText === toText ? " (+0%)" : ""}`;
  };
  // The rated courses they've run ("3 of 11"), and their Top 10s, Podiums, and Records over every course (the numbers
  // on their Discord profile), when the run changes them, as the site shows them after a run: with the run in its
  // block, before it in their old best's, and what changed in Comparison, or on their first run on the course, after
  // the run's count ("2 (+1)")
  const counts = best ? [["courses", "Courses run"], ["top10s", "Top 10s"], ["podiums", "Podiums"], ["records", "Records"]]
    .filter(([k]) => num(of(s[k], 0)) && num(of(s[k], 1)) && s[k][0] !== s[k][1]) : [];
  const countText = (k, v) => (k === "courses" && num(s.counted) ? `${v} of ${s.counted}` : String(v));
  // The roles on our Discord the run gives them, named as there, once it's on the board (not while it waits for a check,
  // or once it's turned down): for its Top % in the ratings of its kind ((Unassisted) or (Assisted)), and in the Global
  // rating, each a role of its own
  const roleOf = (tier, rated, kind) => `${!rated ? "Unrated" : typeof tier === "number" ? `Top ${tier}%` : "Rated"} (${kind})`;
  const onBoard = best && !pending && (!checked || checked.approve);
  const roles = !onBoard ? [] : [
    tiers && [roleOf(tiers[0], ratedBefore, isAssisted(run) ? "Assisted" : "Unassisted"), roleOf(tiers[1], true, isAssisted(run) ? "Assisted" : "Unassisted")],
    Array.isArray(s.global) && s.global[1] && [roleOf(s.global[0] && s.global[0].tier, !!s.global[0], "Global"), roleOf(s.global[1].tier, true, "Global")],
  ].filter((pair) => pair && pair[0] !== pair[1]).map((pair) => pair[1]);
  // The same rows in the same order in every block, so they line up side by side: the run itself, then Course stats
  // (its course rating and place there) and the player's stats in the ratings of its kind ("Unassisted stats" or
  // "Assisted stats": their rating, place, Top %, courses run, Top 10s, Podiums, and Records), and Global stats (their
  // rating, place, and Top % in the Global rating), each under a bold heading that's left out when it has no rows
  const group = (heading, rows) => {
    const kept = rows.filter(Boolean);
    return kept.length ? [`**${heading}**`, ...kept] : [];
  };
  // A block's rows in their pieces: the run's own (own), each heading's ([heading, rows], see group) and the date
  const parts = (r, d, first) => {
    // Their old best's block, beside a new best: its places are of how many there were before the run
    const then = best && !first;
    const sets = [
      ["Course stats", [
        num(d.points) && `Rating: ${first && lone ? ratingDid(known(of(s.points, 0)), d.points) : d.points}`,
        num(d.place) && `Rank: ${first && lone ? rankDid(known(s.was), s.playersBefore, d.place, s.players) : ofText(d.place, then ? s.playersBefore ?? s.players : s.players)}`,
      ]],
      [`${scope} stats`, [
        num(d.rating) && `Rating: ${first && lone ? ratingDid(ratedBefore ? of(s.rating, 0) : null, d.rating) : d.rating}`,
        num(d.rank) && `Rank: ${first && lone ? rankDid(ratedBefore ? known(of(s.rank, 0)) : null, s.ofBefore, d.rank, s.of) : ofText(d.rank, then ? s.ofBefore ?? s.of : s.of)}`,
        d.tier && `Top %: ${first && lone ? tierDid({ rank: of(s.rank, 0), of: s.ofBefore ?? s.of, tier: tiers[0] }, ratedBefore, { rank: of(s.rank, 1), of: s.of, tier: tiers[1] }) : d.tier}`,
        ...counts.map(([k, name]) => `${name}: ${first && lone ? `${s[k][0]} → ` : ""}${countText(k, s[k][first ? 1 : 0])}${first && lone ? ` (${changeText(s[k][1] - s[k][0])})` : ""}`),
      ]],
      ["Global stats", [
        num(d.gRating) && `Rating: ${first && lone ? ratingDid(gWas && num(gWas.rating) ? gWas.rating : null, d.gRating) : d.gRating}`,
        num(d.gRank) && num(s.globalOf) && `Rank: ${first && lone ? rankDid(gWas && num(gWas.rank) ? gWas.rank : null, s.globalOfBefore, d.gRank, s.globalOf) : ofText(d.gRank, then ? s.globalOfBefore ?? s.globalOf : s.globalOf)}`,
        d.gTier && `Top %: ${first && lone ? tierDid(gWas && { rank: gWas.rank, of: s.globalOfBefore ?? s.globalOf, tier: gWas.tier }, !!gWas, { rank: gNow.rank, of: s.globalOf, tier: gNow.tier }) : d.gTier}`,
      ]],
    ];
    return {
      own: [`Time: ${r.time}`, isGround(r) ? `Ground time: ${groundText(r.ground)}` : Number.isInteger(r.mistakes) && `Mistakes: ${r.mistakes}`].filter(Boolean),
      sets: sets.map(([heading, rows]) => [heading, rows.filter(Boolean)]).filter(([, rows]) => rows.length),
      date: (!first || runDate) && whenText(r) && `Date: ${whenText(r)}`,
    };
  };
  // Them in one block, each set of stats under its bold heading, and the date last, after a blank line so it isn't read
  // as one of the stats: a long date can take two lines in a narrow column, which would push the rows under it out of
  // line with the other blocks'
  const about = (r, d, first) => {
    const p = parts(r, d, first);
    return [...p.own, ...p.sets.flatMap(([heading, rows]) => group(heading, rows)), p.date && `\n${p.date}`].filter(Boolean).join("\n");
  };
  /* A first run on a course has its block alone (there's no old best to compare with), so it's laid out as a grid
     instead: the run's own rows (name: the block's) beside Course stats, then the player's stats in the ratings of its
     kind beside Global stats, each a field of its own with the heading as its name, and the date across the bottom.
     Discord puts up to three side-by-side fields in a row, so each row ends with an empty one: the two columns then
     take a third of the width each and line up under Sent by and Player name. */
  const blank = { name: "\u200b", value: "\u200b", inline: true };
  const grid = (name, p) => {
    const cells = [{ name, value: p.own.join("\n") }, ...p.sets.map(([heading, rows]) => ({ name: heading, value: rows.join("\n") }))];
    const out = [];
    for (let i = 0; i < cells.length; i += 2) {
      const row = cells.slice(i, i + 2).map((c) => ({ ...c, inline: true }));
      while (row.length < 3) row.push(blank);
      out.push(...row);
    }
    return p.date ? [...out, { name: "\u200b", value: p.date, inline: false }] : out;
  };
  const both = (a, b) => num(a) && num(b);
  const saved = old ? Math.round((toSeconds(old.time) - toSeconds(run.time)) * 100) / 100 : 0;
  const span = old ? spanText(old, run) : "";
  // Comparison, in the same pieces as parts(): what changed from their old best to the run
  const compare = () => ({
    own: [
      saved ? `Time ${saved > 0 ? "saved" : "behind"}: ${gapText(saved)}` : "Time: Same",
      isGround(old) ? `Ground time: ${groundChange(run.ground - old.ground)}`
        : Number.isInteger(old.mistakes) && `Mistakes: ${changeText(run.mistakes - old.mistakes)}`,
    ].filter(Boolean),
    sets: [
      ["Course stats", [
        both(now.points, was.points) && `Rating: ${changeText(now.points - was.points)}`,
        both(now.place, was.place) && `Rank: ${movedText(was.place, now.place)}`,
      ]],
      [`${scope} stats`, [
        both(now.rating, was.rating) && `Rating: ${changeText(now.rating - was.rating)}`,
        both(now.rank, was.rank) && `Rank: ${movedText(was.rank, now.rank)}`,
        tiers && `Top %: ${tierMoved ? `${was.tier} → ${now.tier}` : "Same"}`,
        ...counts.map(([k, name]) => `${name}: ${changeText(s[k][1] - s[k][0])}`),
      ]],
      ["Global stats", [
        both(now.gRating, was.gRating) && `Rating: ${changeText(now.gRating - was.gRating)}`,
        both(now.gRank, was.gRank) && `Rank: ${movedText(was.gRank, now.gRank)}`,
        gl && `Top %: ${gMoved ? `${was.gTier} → ${now.gTier}` : "Same"}`,
      ]],
    ].map(([heading, rows]) => [heading, rows.filter(Boolean)]).filter(([, rows]) => rows.length),
    date: span && `${best && !down ? "Achieved" : "Sent"} after: ${span}`,
  });
  /* With an old best, three columns (cols: [{ name, p }], p from parts() or compare()): the run, the old best, and
     Comparison. Each part (the run's own rows, each set of stats under its heading, and the dates) is a row of three
     fields, so each starts level across the columns however much the one above it wraps (a date often takes two
     lines). A column without a part has an empty field there. */
  const columns = (cols) => {
    const cell = (name, rows) => (rows && rows.length ? { name, value: rows.join("\n"), inline: true } : blank);
    const headings = [...new Set(cols.flatMap(({ p }) => p.sets.map(([heading]) => heading)))];
    return [
      ...cols.map(({ name, p }) => cell(name, p.own)),
      ...headings.flatMap((heading) => cols.map(({ p }) => cell(heading, (p.sets.find(([h]) => h === heading) || [])[1]))),
      ...(cols.some(({ p }) => p.date) ? cols.map(({ p }) => cell("\u200b", p.date && [p.date])) : []),
    ];
  };
  /* The blocks as a picture (see "Run pictures"), laid out like the site's result after a run (statRowsHtml in
     index.html): sections, each a heading and rows. A row is a label, its value (after what it was before the run,
     from, for a new best), a chip with what changed: { text, tone }, tone "up" (mint), "down" (coral), "new"
     (blue), or "same" (grey ▲ 0), and maybe a note under it. A run that isn't their best is on its own, with how it compares with their best,
     and their stats, which it doesn't change. */
  const picture = () => {
    const chip = (text, tone) => ({ text, tone });
    const same = chip("▲ 0", "same");
    // What a number did, where more is better: ▲ in mint, ▼ in coral, ▲ 0, or New when there was nothing before
    const more = (fromV, to, text = (v) => String(Math.abs(v))) => (fromV === null || fromV === undefined ? chip("New", "new")
      : to === fromV ? same : chip(`${to > fromV ? "▲" : "▼"} ${text(to - fromV)}`, to > fromV ? "up" : "down"));
    // And where less is better (a time, mistakes): ▼ in mint
    const less = (diff, text) => (!diff ? same : chip(`${diff < 0 ? "▼" : "▲"} ${text}`, diff < 0 ? "up" : "down"));
    // Their Top % (from: before the run, { rank, of, tier }, null when they weren't rated; to: with it): where their
    // place puts them among everyone rated (see topShare), after what it was, with how much it moved (a smaller share
    // is up). Numbers kept from before there were places have just the tier, their role, which it shows instead. Just
    // the number ("25% → 12.5%", as shareText writes it), since the row says Top % already: with Top in it too, the
    // label had no room left and showed as "TOP…".
    const topRow = (from, to) => {
      const label = (q) => shareText(q.rank, q.of, q.tier, true);
      if (!from) return row("Top %", label(to), { chip: chip("New", "new") });
      const a = topShare(from.rank, from.of), b = topShare(to.rank, to.of);
      const moved = label(from) !== label(to);
      return row("Top %", label(to), {
        ...(moved ? { from: label(from) } : {}),
        chip: a !== null && b !== null ? more(0, shareGap(a, b), (v) => `${Math.abs(v)}%`) : moved ? chip("New role", "up") : same,
      });
    };
    const row = (label, value, extra = {}) => ({ label, value: String(value), ...extra });
    const miss = (r) => (isGround(r) ? r.ground : Number.isInteger(r.mistakes) ? r.mistakes : null);
    const missShown = (v) => (isGround(run) ? groundText(v) : String(v));
    const missLabel = isGround(run) ? "Ground time" : "Mistakes";
    const sections = [];
    // The run: its time and mistakes (or ground time), after their old best's, or against their best for a run that
    // isn't it, and how long after the old best it came
    const other = old || null;
    const diff = other ? Math.round((toSeconds(run.time) - toSeconds(other.time)) * 100) / 100 : 0;
    const runRows = [row("Time", run.time, {
      ...(best && other && other.time !== run.time ? { from: other.time } : {}),
      chip: other ? less(diff, gapText(Math.abs(diff))) : chip("New", "new"),
    })];
    const m = miss(run), om = other ? miss(other) : null;
    if (m !== null) {
      runRows.push(row(missLabel, missShown(m), {
        ...(best && om !== null && om !== m ? { from: missShown(om) } : {}),
        chip: !other ? chip("New", "new") : om === null ? null : less(m - om, missShown(Math.abs(m - om))),
      }));
    }
    // How long after their old best (or their best) it came, under its time, as on the site
    if (span) runRows[0].note = best && !down ? `Achieved ${span} after the old best` : `Sent ${span} after their best`;
    sections.push({ heading: down ? "Turned-down run" : best ? "New personal best" : "This run", rows: runRows });
    // Course stats: its course rating and place, after their old best's (for a run that isn't their best, the ones it
    // would get on its own)
    const courseRows = [];
    if (best) {
      const fromPts = of(s.points, 0);
      if (num(now.points)) courseRows.push(row("Rating", now.points, { ...(num(fromPts) && fromPts !== now.points ? { from: fromPts } : {}), chip: more(num(fromPts) ? fromPts : null, now.points) }));
      if (num(place)) courseRows.push(row("Rank", ofText(place, s.players), { ...(num(s.was) && s.was !== place ? { from: `#${s.was}` } : {}), chip: more(num(s.was) ? -s.was : null, -place) }));
    } else {
      if (num(now.points)) courseRows.push(row("Rating", now.points));
      if (num(now.place)) courseRows.push(row("Rank", ofText(now.place, s.players)));
    }
    if (courseRows.length) sections.push({ heading: "Course stats", rows: courseRows });
    // Their stats in the ratings of its kind, then the Global rating's: what the run did to them (nothing, for a run
    // that isn't their best)
    const pairOf = (pair) => (Array.isArray(pair) && num(pair[1]) ? [best && num(pair[0]) ? pair[0] : best ? null : pair[1], pair[1]] : null);
    const kindRows = [];
    const rating = pairOf(s.rating);
    if (rating) {
      const rated = rating[0] !== null;
      kindRows.push(row("Rating", rating[1], { ...(rated && rating[0] !== rating[1] ? { from: rating[0] } : {}), chip: more(rating[0], rating[1]) }));
      const rk = Array.isArray(s.rank) ? [rated ? s.rank[best ? 0 : 1] : null, s.rank[1]] : null;
      if (rk && num(rk[1])) kindRows.push(row("Rank", ofText(rk[1], s.of), { ...(rated && rk[0] !== rk[1] ? { from: `#${rk[0]}` } : {}), chip: more(rated ? -rk[0] : null, -rk[1]) }));
      if (Array.isArray(s.tier) && rk) {
        const tf = best ? s.tier[0] : s.tier[1];
        kindRows.push(topRow(rated ? { rank: rk[0], of: best ? s.ofBefore ?? s.of : s.of, tier: tf } : null, { rank: rk[1], of: s.of, tier: s.tier[1] }));
      }
    }
    for (const [k, name] of [["courses", "Courses run"], ["top10s", "Top 10s"], ["podiums", "Podiums"], ["records", "Records"]]) {
      if (!Array.isArray(s[k]) || !num(s[k][1])) continue;
      const [cf, ct] = best ? s[k] : [s[k][1], s[k][1]];
      kindRows.push(row(name, countText(k, ct), { ...(num(cf) && cf !== ct ? { from: cf } : {}), chip: more(num(cf) ? cf : 0, ct) }));
    }
    if (kindRows.length) sections.push({ heading: `${scope} stats`, rows: kindRows });
    const g = Array.isArray(s.global) && s.global[1] ? (best ? s.global : [s.global[1], s.global[1]]) : null;
    if (g) {
      const [gf, gt] = g;
      const globalRows = [];
      if (num(gt.rating)) globalRows.push(row("Rating", gt.rating, { ...(gf && num(gf.rating) && gf.rating !== gt.rating ? { from: gf.rating } : {}), chip: more(gf && num(gf.rating) ? gf.rating : null, gt.rating) }));
      if (num(gt.rank) && num(s.globalOf)) globalRows.push(row("Rank", ofText(gt.rank, s.globalOf), { ...(gf && num(gf.rank) && gf.rank !== gt.rank ? { from: `#${gf.rank}` } : {}), chip: more(gf && num(gf.rank) ? -gf.rank : null, -gt.rank) }));
      globalRows.push(topRow(gf && { rank: gf.rank, of: best ? s.globalOfBefore ?? s.globalOf : s.globalOf, tier: gf.tier }, { rank: gt.rank, of: s.globalOf, tier: gt.tier }));
      // Courses run, Top 10s, Podiums, and Records over both kinds' boards (what was kept before there were these has none)
      for (const [k, name] of [["courses", "Courses run"], ["top10s", "Top 10s"], ["podiums", "Podiums"], ["records", "Records"]]) {
        const pairK = s.globalCounts && s.globalCounts[k];
        if (!Array.isArray(pairK) || !num(pairK[1])) continue;
        const [cf, ct] = best ? pairK : [pairK[1], pairK[1]];
        const shown = (v) => (k === "courses" && num(s.globalCounted) ? `${v} of ${s.globalCounted}` : String(v));
        globalRows.push(row(name, shown(ct), { ...(num(cf) && cf !== ct ? { from: cf } : {}), chip: more(num(cf) ? cf : 0, ct) }));
      }
      sections.push({ heading: "Global stats", rows: globalRows });
    }
    // Whose run it is, where (no code, as Get code is how to play the courses now), and when, so the picture says so on
    // its own too (the site's Picture button saves it): the day it was sent, in UTC (a picture can't show each reader's own time zone), and where it stands with the
    // moderators, for a top-10 run (status: { text, tone }, tone "held", "approved", or "down")
    const day = /^\d{4}-\d{2}-\d{2}/.test(run.sentAt || run.date || "")
      ? new Date(`${(run.sentAt || run.date).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
    const status = checked ? (checked.approve ? { text: "Approved", tone: "approved" } : { text: "Turned down", tone: "down" })
      : pending ? { text: "Waiting for a check", tone: "held" } : null;
    return {
      sections,
      run: { name: run.name, course: courseText(n, courseName, courseFlag, (x) => x), assisted: isAssisted(run), date: day },
      status,
      held: !!pending && !checked,
      tone: checked ? (checked.approve ? "approved" : "down") : pending ? "held" : "up",
    };
  };
  return {
    best,
    place,
    roles,
    picture,
    // When the run, and the old best beside it, were sent (Discord writes each in every reader's own time zone)
    dates: { run: runDate ? whenText(run) : "", old: old ? whenText(old) : "", oldName: best && !down ? "Old personal best" : "Personal best" },
    fields: [
      ...(lone ? grid(down ? "Turned-down run" : "New personal best", parts(run, now, true))
        : old ? columns([
          { name: down ? "Turned-down run" : best ? "New personal best" : "This run", p: parts(run, now, true) },
          { name: best && !down ? "Old personal best" : "Personal best", p: parts(old, was) },
          { name: "Comparison", p: compare() },
        ])
        : [{ name: down ? "Turned-down run" : best ? "New personal best" : "This run", value: about(run, now, true), inline: true }]),
      // Under the blocks, across the whole post
      ...(roles.length ? [{ name: roleName(roles), value: roles.join("\n"), inline: false }] : []),
    ],
  };
}
// What the roles a run gives its player are under: "New Discord role", or "New Discord roles" for more than one
const roleName = (roles) => (roles.length > 1 ? "New Discord roles" : "New Discord role");
// The buttons under the run's post and the ping: View run, Board (the course's), and Profile (the player's panel, at their
// own link)
function runButtons({ n, run, site, links }) {
  const button = (label, url) => ({ type: 2, style: 5, label, url });
  return [{
    type: 1,
    components: [
      button("View run", `${site}/runs/${run.id}`),
      button("Board", `${site}/courses/${n}/leaderboard${isAssisted(run) ? "/assisted" : ""}`),
      button("Profile", `${site}/profile/${encodeURIComponent(linkOf(links, run.discord))}`),
    ],
  }];
}
// Who checked a run and when, at the bottom of its post and the ping: "Approved by NAME • Today at 3:20 PM" (Discord
// writes the time, from timestamp, in each reader's own time zone)
function checkedFooter(run, { approve, by }) {
  const at = Date.parse(run.checkedAt || "");
  return {
    footer: { text: `${approve ? "Approved" : "Turned down"} by ${by || "a moderator"}` },
    ...(Number.isNaN(at) ? {} : { timestamp: new Date(at).toISOString() }),
  };
}
// A course the way the site writes it, in Ballkyrie's posts and pings, a run's picture, and link previews: its number,
// flag, and name ("Course 1 🇬🇮 Watchpoint: Gibraltar"), or "Course 1" without its name. safe escapes the name for where
// it goes (mdSafe, or titleSafe).
const courseText = (n, name, flag, safe) => `Course ${n}${name ? ` ${flag ? `${flag} ` : ""}${safe(name)}` : ""}`;
// The colours: green for a run on the board, yellow while it waits for a check, red once it's turned down
const GREEN = 0x00dfb0, YELLOW = 0xffd54f, RED = 0xff6a4f, BLUE = 0x4fa3ff;
// An empty line at the end of a field (see runPost)
const GAP = "\n\u200b";
// Under a run that isn't its player's best, like the site's "This isn't a new personal best, so your rating and rank
// don't change"
const NOT_BEST = "This isn't a new personal best, so their rating and rank don't change.";
function runPost(info) {
  const { n, courseName, courseFlag, run, pending, site, checked } = info;
  const { best, place, roles, fields } = runBlocks(info, { post: true });
  const what = !best ? "New submission" : place === 1 ? "New record submission" : place <= 3 ? "New podium submission" : place <= 10 ? "New top-10 submission" : "New personal best";
  // "New assisted record submission by NAME!": a run played in Assist Mode, for its course's assisted board
  const title = `${isAssisted(run) ? what.replace(/^New /, "New assisted ") : what} by ${titleSafe(run.name)}!`;
  return {
    allowed_mentions: { parse: [] }, // shows who sent it without pinging them
    embeds: [{
      // Struck through once it's turned down, so it's plain that it isn't one
      title: checked && !checked.approve ? `~~${title}~~` : title,
      url: `${site}/runs/${run.id}`,
      description: `**${courseText(n, courseName, courseFlag, mdSafe)}**${isAssisted(run) ? " · Assisted" : ""}${best ? "" : `\n${NOT_BEST}`}${checked && !checked.approve ? whyLine(run.reason) : ""}`,
      color: checked ? (checked.approve ? GREEN : RED) : pending ? YELLOW : GREEN,
      fields: [
        // Each ends with an empty line, so there's a gap between who sent it and the blocks under it. Discord drops a
        // line with nothing on it, so it holds a zero-width space.
        { name: "Sent by", value: `<@${run.discord}>${GAP}`, inline: true },
        { name: "Player name", value: `${mdSafe(run.name)}${GAP}`, inline: true },
        // Only top-10 runs need a video, so the rest can come without one
        { name: "Video", value: `${run.video ? `[Watch](${run.video})` : "None"}${GAP}`, inline: true },
        // Not New Discord role: only the ping to the player names the roles a run gives them
        ...fields.filter((f) => !(roles.length && f.name === roleName(roles))),
      ],
      // The embed's footer: small grey text under everything else
      ...(checked ? checkedFooter(run, checked) : pending ? { footer: { text: "Waiting for a check from moderators" } } : {}),
    }],
    components: runButtons(info),
  };
}
/* ---------- Run pictures ----------
   A run's post, and the ping to its player once it's checked, go out as text first (runPost, checkedRunMessage). Then
   the game repo's run-picture.yml (started through the GitHub App, which needs Actions: Read and write) draws the
   blocks as a picture, the way the site shows a run's result, and swaps it in for the blocks: Discord's phone app
   puts side-by-side fields one under the other, which made the blocks hard to read there. With the picture, the post
   keeps its title, the course, who sent it, the player's name, and the video on one line, the dates (which Discord
   writes in each reader's own time zone, so they stay text), and its buttons. The ping also has New Discord role on a
   line of its own when it has one (the post never has it). If the picture can't be made, the text
   stays. The workflow only swaps it in while the message is still as it was sent (the same colour and bottom line),
   so a post a moderator checked in the meantime gets the picture of its new numbers instead. */
const PICTURE_WORKFLOW = "run-picture.yml";
// The message with the picture in place of the blocks: message is runPost's or checkedRunMessage's, blocks runBlocks'
function withPicture(message, blocks, { sentBy = "", roles: withRoles = false } = {}) {
  const e = message.embeds[0];
  const { run: when, old, oldName } = blocks.dates;
  const dates = [when && `Date: ${when}`, old && `${oldName}: ${old}`].filter(Boolean).join(" · ");
  // The picture doesn't have the roles the run gives its player, so the ping has them on a line of their own under the
  // dates (withRoles); the post leaves them out
  const roles = withRoles && blocks.roles.length ? `${roleName(blocks.roles)}: ${blocks.roles.join(", ")}` : "";
  const { fields, ...rest } = e;
  return {
    embed: { ...rest, description: [e.description, sentBy, dates, roles].filter(Boolean).join("\n"), image: { url: "attachment://run.png" } },
    components: message.components || [],
  };
}
// Starts run-picture.yml for a message Ballkyrie sent (channel and id), with what to draw (blocks.picture()) and the
// message to put it in. what says what it's about, for the log.
async function startPicture(env, { channel, id, message, blocks, sentBy, roles, what }) {
  if (!appOn(env) || !channel || !id) return;
  const e = message.embeds[0];
  const rest = await sealAll(env, JSON.stringify({
    ...withPicture(message, blocks, { sentBy, roles }), picture: blocks.picture(),
    // What the message has to still be like for the picture to go in (see "Run pictures")
    expect: { color: e.color ?? null, footer: (e.footer && e.footer.text) || null },
  }));
  // The message's channel and id stay as they are, for the run's name in Actions
  const post = JSON.stringify({ channel, id, ...JSON.parse(rest) });
  if (post.length > 60000) { console.error(`${what}: the picture's details are too long to send to GitHub (${post.length})`); return; }
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${PICTURE_WORKFLOW}/dispatches`, {
    method: "POST",
    headers: { "User-Agent": "ballkour.com", Accept: "application/vnd.github+json", Authorization: `Bearer ${await appToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { post } }),
    signal: AbortSignal.timeout(10000),
  }).catch((e) => ({ status: String((e && e.message) || e), text: async () => "" }));
  if (r.status !== 204) console.error(`${what}: couldn't start the picture, GitHub said ${r.status} ${(await r.text()).slice(0, 200)}`);
}
// Who sent a run, their in-game name, and its video, on one line under the course in a post with a picture
const sentByLine = (run) => `Sent by <@${run.discord}> · ${mdSafe(run.name)} · ${run.video ? `[Watch](${run.video})` : "No video"}`;
async function postRun(env, info) {
  // Every run goes in the one runs channel, unassisted and assisted alike
  const channel = env.RUNS_CHANNEL;
  if (!channel || !env.DISCORD_BOT_TOKEN) return;
  const message = runPost(info);
  const sent = await postIn(env, channel, message, `run ${info.run.id}`);
  if (sent && sent.id) await startPicture(env, { channel, id: sent.id, message, blocks: runBlocks(info, { post: true }), sentBy: sentByLine(info.run), what: `run ${info.run.id}` });
  // A top-10 run's post changes once a moderator checks it (checkedPost), so its message is kept until then
  if (info.pending && sent && sent.id && env.PROFILES) {
    await env.PROFILES.put(postKey(info.run.id), JSON.stringify({ channel, id: sent.id, message }))
      .catch((e) => console.error(`run ${info.run.id}: couldn't keep its post for when it's checked: ${(e && e.message) || e}`));
  }
}
// Once a moderator checks a top-10 run, its post is made again (runPost) with what it does to the boards then, the same
// as the ping to its player (see afterCheck), in green (approved) or red (turned down, with its title struck through),
// and says who checked it and when. Without those numbers (they couldn't be worked out), it keeps the ones from when
// it was sent. A post that wasn't kept (from before posts were, or one PROFILES couldn't save) stays as it is.
async function checkedPost(env, info) {
  const { run, checked } = info;
  if (!env.PROFILES || !env.DISCORD_BOT_TOKEN) return;
  const kept = await env.PROFILES.get(postKey(run.id), "json").catch(() => null);
  const sent = kept && kept.message;
  if (!sent || !Array.isArray(sent.embeds) || !sent.embeds[0] || !kept.id) return;
  let message = info.stats ? runPost(info) : null;
  if (!message) {
    const e = sent.embeds[0];
    const down = !checked.approve;
    const renamed = { "New personal best": "Turned-down run", "This run": "Turned-down run", "Old personal best": "Personal best" };
    message = {
      ...sent,
      embeds: [{
        ...e,
        title: down ? `~~${e.title}~~` : e.title,
        color: down ? RED : GREEN,
        description: `${e.description || ""}${down ? whyLine(run.reason) : ""}`,
        fields: (e.fields || []).map((f) => (!down ? f
          : renamed[f.name] ? { ...f, name: renamed[f.name] }
          // How long after the old best it came: in Comparison's field in posts from before the columns were rows
          : f.value.includes("Achieved after:") ? { ...f, value: f.value.replace("Achieved after:", "Sent after:") } : f)),
        ...checkedFooter(run, checked),
      }],
    };
  }
  const res = await tellDiscord(env, "PATCH", `/channels/${kept.channel}/messages/${kept.id}`, { embeds: message.embeds, components: message.components, allowed_mentions: { parse: [] } });
  if (!res.ok) { console.error(`run ${run.id}: Ballkyrie couldn't change its post, Discord said ${res.status} ${(await res.text()).slice(0, 200)}`); return; }
  await env.PROFILES.delete(postKey(run.id)).catch(() => {});
  if (info.stats) await startPicture(env, { channel: kept.channel, id: kept.id, message, blocks: runBlocks(info, { post: true }), sentBy: sentByLine(run), what: `run ${run.id}` });
}
// Sends something to Discord as Ballkyrie, up to three times: again after as long as Discord asks when it's too busy
// (429), and after a moment when it's having trouble (5xx) or doesn't answer. Anything longer than POST_WAIT isn't
// waited for, as Cloudflare only lets a request's leftover work run for about 30 seconds. → Discord's answer, or one
// with ok: false when there was none
const POST_WAIT = 8; // seconds
async function tellDiscord(env, method, route, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(DISCORD_API + route, {
      method,
      // With a file in it, it's a form, which says its own type
      headers: { ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }), Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
      body: body instanceof FormData ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }).catch((e) => ({ ok: false, status: 0, headers: new Headers(), text: async () => String((e && e.message) || e) }));
    const wait = res.status === 429 ? Number(res.headers.get("Retry-After")) || 1 : 1 + attempt;
    if (res.ok || attempt === 2 || wait > POST_WAIT || (res.status && res.status !== 429 && res.status < 500)) return res;
    await sleep(wait * 1000 + 100);
  }
}
// Ballkyrie posts a message in a channel. what says what it's about, for the log if it can't. → the message Discord
// made ({ id, … }), or null if it didn't. The nonce is the same each time it's tried, so one that did go through
// before Discord could say so isn't posted twice.
// by: who did it, for the log's copy of a post that doesn't say (see "The log").
async function postIn(env, channel, message, what, by = "") {
  const [sent] = await Promise.all([sendIn(env, channel, message, what), inLog(env, channel) && logCopy(env, message, what, by)]);
  return sent;
}
async function sendIn(env, channel, message, what) {
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 25);
  const res = await tellDiscord(env, "POST", `/channels/${channel}/messages`, { ...message, nonce, enforce_nonce: true });
  if (!res.ok) { console.error(`${what}: Ballkyrie couldn't post in channel ${channel}, Discord said ${res.status} ${(await res.text()).slice(0, 200)}`); return null; }
  return res.json().catch(() => null);
}
/* ---------- The log ----------
   LOG_CHANNEL (wrangler.toml) gets a copy of everything Ballkyrie posts in the site's other channels (LOGGED): runs sent,
   checked, and taken off, claims, courses published, changed, archived, and marked broken, and beaten times. The copies ping
   nobody, and stay as they were when the post they're of is changed, struck through, or gets its picture. What has no post
   of its own gets one just there (logLine): a run taken back, put back, or fixed, a course hidden or put back, and a
   name or link changed, by its player, a moderator, or an admin (with their reason). DMs aren't copied: they're about what isn't for everyone, like WIP courses, or who sent a course
   that says Anonymous. Without LOG_CHANNEL (the test copy), there's no log. */
const LOGGED = ["RUNS_CHANNEL", "CLAIMS_CHANNEL", "COURSES_CHANNEL", "COURSE_EDITS_CHANNEL", "VERIFICATIONS_CHANNEL", "BEATEN_CHANNEL"];
const inLog = (env, channel) => !!env.LOG_CHANNEL && channel !== env.LOG_CHANNEL && LOGGED.some((k) => env[k] === channel);
// A log post that doesn't go through is only in the Worker's own log, so it never gets in the way of anything else
async function logCopy(env, message, what, by = "") {
  if (!env.LOG_CHANNEL || !env.DISCORD_BOT_TOKEN) return;
  const [e, ...rest] = message.embeds || [];
  const embeds = by && e && !e.footer ? [{ ...e, footer: { text: `By ${by}` } }, ...rest] : message.embeds;
  await sendIn(env, env.LOG_CHANNEL, { ...message, embeds, allowed_mentions: { parse: [] } }, `${what}, in the log`).catch((err) => console.error(`${what}: couldn't log it: ${(err && err.message) || err}`));
}
const logLine = (env, what, embed) => logCopy(env, { embeds: [{ ...embed, timestamp: new Date().toISOString() }] }, what);
// One about a run (x: see runChange)
const logRun = (env, { n, names, flags, site }, run, did, color, text = "") => logLine(env, `run ${run.id}`, {
  title: `${titleSafe(upper(run.name))}’s ${run.time} on ${courseText(n, names[n], flags[n], titleSafe)} was ${did}`,
  url: `${site}/runs/${run.id}`,
  color,
  description: [run.discord && `Sent by <@${run.discord}>`, text].filter(Boolean).join("\n"),
});
// And one about a player's name, link, and so on. lines: what changed. id: their Discord ID, or "" for a legacy name
// that isn't linked to one
async function logPlayer(env, ctx, { id, title, lines, by = "", reason = "", site, legacy = "" }) {
  if (!env.LOG_CHANNEL) return;
  const at = id ? linksIn((await gameInfo(env, ctx)).files)[id] || {} : {};
  const link = id ? at.link || at.n : legacy;
  await logLine(env, "a player's change", {
    title,
    ...(link ? { url: `${site}/profile/${encodeURIComponent(link)}` } : {}),
    color: by ? YELLOW : BLUE,
    description: [id && `Player: <@${id}>`, ...lines].filter(Boolean).join("\n"),
    ...(reason ? { fields: [{ name: "Reason", value: mdSafe(reason).slice(0, 1024) }] } : {}),
    ...(by ? { footer: { text: `By ${by}` } } : {}),
  });
}
const fromTo = (what, was, now) => `${what}: ${was ? `**${mdSafe(was)}** → ` : ""}**${mdSafe(now)}**`;
const boldNames = (names) => names.map((x) => `**${mdSafe(x)}**`).join(", ");
const goneLine = (names) => `Previous name${names.length === 1 ? "" : "s"} taken off: ${boldNames(names)}`;
const linkLine = (was, link, n) => fromTo("Link", was || (n ? String(n) : ""), link || String(n || "their number"));

/* Ballkyrie tells players things on our Discord by pinging them in a channel, as many don't take DMs from server members
   (bots too): in VERIFICATIONS_CHANNEL when a moderator checks their top-10 run (approved, or turned down), takes a run
   of theirs off, or checks their claim to legacy runs (linked, or turned down), and in BEATEN_CHANNEL when someone beats
   their time (see below), with a button to the run's page or their stats. Someone who isn't on the server just isn't
   pinged. Only with NOTIFY_PLAYERS = "on" in wrangler.toml, so the test copy never pings anyone.
   ids: who to ping, over the message. by: see postIn. → the message's channel and id, or null if it wasn't sent */
async function pingPlayers(env, channel, ids, message, what, by = "") {
  const to = [...new Set(ids)].filter((id) => /^\d{17,20}$/.test(id || ""));
  if (env.NOTIFY_PLAYERS !== "on" || !env.DISCORD_BOT_TOKEN || !channel || !to.length) return null;
  const sent = await postIn(env, channel, { ...message, content: to.map((id) => `<@${id}>`).join(" "), allowed_mentions: { parse: [], users: to } }, what, by);
  return sent && sent.id ? { channel, id: sent.id } : null;
}
/* And in a direct message, for what isn't for everyone to see: the owner's to-do list (see toDo), what an admin did
   to the course of someone who isn't tagged as its maker, as a ping would name them (see senderOf), or to their name or
   link (see changePlayer), that someone's tagged in a WIP course, or a WIP course of theirs was made or changed (see
   wipPost and wipEditPost), and that a course of theirs was published (see publishedPost). Someone who doesn't
   take DMs from server members, or isn't on the server, just doesn't get one (and `npx wrangler tail` says so). */
async function tellPlayer(env, id, message, what) {
  if (env.NOTIFY_PLAYERS !== "on" || !env.DISCORD_BOT_TOKEN || !/^\d{17,20}$/.test(id || "")) return;
  const dm = await tellDiscord(env, "POST", "/users/@me/channels", { recipient_id: id }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!dm || !dm.id) { console.error(`${what}: Ballkyrie couldn't open a DM with ${id}`); return null; }
  const sent = await postIn(env, dm.id, message, what);
  return sent && sent.id ? { channel: dm.id, id: sent.id } : null;
}
/* Someone beat your time: a player can ask Ballkyrie to ping them in BEATEN_CHANNEL (wrangler.toml) when a run passes
   theirs on a course (My profile, off until they turn it on). beaten:<Discord ID> in PROFILES is there while it's on. It
   only turns on for someone who's on our Discord, as nobody else can be pinged there.
     POST /api/beaten { on } → { ok, on } or { error }: login, join (they're not on our Discord), rate, bad, or off */
const beatenKey = (id) => `beaten:${id}`;
const beatenOn = (env) => env.NOTIFY_PLAYERS === "on" && !!env.DISCORD_BOT_TOKEN && !!env.PROFILES && !!env.BEATEN_CHANNEL;
async function setBeaten(request, env) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const { origin } = new URL(request.url);
  if (request.headers.get("Origin") !== origin) return answer(403, { error: "bad" });
  if (!loginOn(env) || !beatenOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `beaten:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 256 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  if (!body || typeof body.on !== "boolean") return answer(400, { error: "bad" });
  if (!body.on) await env.PROFILES.delete(beatenKey(user.id));
  else {
    const member = await memberOf(env, user.id, 0).catch((e) => { console.error(`beaten ${user.id}: ${(e && e.message) || e}`); return undefined; });
    if (!member) return answer(member === null ? 409 : 502, { error: member === null ? "join" : "off" });
    await env.PROFILES.put(beatenKey(user.id), stamp());
  }
  return answer(200, { ok: true, on: body.on });
}
// Once a run is on the board (sent, or approved): the players it passed who asked to hear about it, up to the 10 right
// under it, in one post that pings them all. Before it, they were ahead of its player's best there (or of nobody, when it's their first). before:
// runs.json just before it.
async function tellBeaten(env, ctx, { run, n, before, site }) {
  if (!beatenOn(env) || !before) return;
  const asked = new Set((await env.PROFILES.list({ prefix: beatenKey("") })).keys.map((k) => k.name.slice(beatenKey("").length)));
  asked.delete(run.discord);
  if (!asked.size) return;
  const { files, names, flags } = await gameInfo(env, ctx);
  const file = courseFile(files, n), removed = ofMode(before.removed[n], run);
  const pool = [...(isAssisted(run) ? [] : [...fileRuns(file, file && files[file]), ...historyRuns(files, n)]), ...ofMode(before.runs[n], run)];
  const best = new Map(); // each player's fastest there
  for (const r of pool) {
    if (!r || typeof r.time !== "string" || typeof r.name !== "string" || removed.some((x) => sameRunAs(x, r))) continue;
    const had = best.get(runKey(r));
    if (!had || runByTime(r, had) < 0) best.set(runKey(r), r);
  }
  const mine = best.get(runKey(run));
  if (mine && (sameRunAs(mine, run) || runByTime(run, mine) >= 0)) return; // not their new best, so nobody was passed
  best.delete(runKey(run));
  const board = [...best.values(), run].sort(runByTime);
  const passed = board.map((r, i) => ({ r, place: i + 1 })).slice(board.indexOf(run) + 1)
    .filter(({ r }) => (!mine || runByTime(r, mine) < 0) && asked.has(r.discord) && runByTime(r, run) > 0).slice(0, 10);
  const kind = isAssisted(run) ? "assisted " : "";
  if (!passed.length) return;
  const by = (r) => (r.time === run.time ? ` with ${isAssisted(run) ? "less ground time" : "fewer mistakes"}` : ` by ${gapText(toSeconds(r.time) - toSeconds(run.time))}`);
  const [{ r: first, place }] = passed;
  await pingPlayers(env, env.BEATEN_CHANNEL, passed.map(({ r }) => r.discord), {
    embeds: [{
      title: `${titleSafe(upper(run.name))} beat your ${kind}time on ${courseText(n, names[n], flags[n], titleSafe)}`,
      url: `${site}/runs/${run.id}`,
      color: YELLOW,
      description: [
        ...(passed.length === 1 ? [`Their **${run.time}** beats your **${first.time}**${by(first)}. You’re **#${place}** there now.`]
          : [`Their **${run.time}** beats:`, ...passed.map((p) => `- <@${p.r.discord}>’s **${p.r.time}**${by(p.r)}, now **#${p.place}**`)]),
        `-# You can turn these off in [My profile](${site}/profile) on ballkour.com`, // not a footer: those can't have links
      ].join("\n"),
    }],
    components: [{ type: 1, components: [
      { type: 2, style: 5, label: "View run", url: `${site}/runs/${run.id}` },
      { type: 2, style: 5, label: "See the board", url: `${site}/courses/${n}/leaderboard${isAssisted(run) ? "/assisted" : ""}` },
    ] }],
  }, `run ${run.id}: who it beat`);
}
// What it says to a player about their run a moderator checked: the same blocks as its post (runBlocks), worked out
// as it's checked (see afterCheck), then who checked it and when, as on the post, and the post's buttons. Without
// stats, the blocks just have the run.
// Why it was turned down, quoted between what happened and what they can do
const whyLine = (reason) => (reason ? `\n\n**Why**\n> ${mdSafe(reason)}` : "");
function checkedRunMessage(info) {
  const { run, n, courseName, courseFlag, site, checked } = info;
  const where = courseText(n, courseName, courseFlag, titleSafe);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: checked.approve ? `Your ${run.time} on ${where} is on the ${isAssisted(run) ? "assisted " : ""}board!` : `Your ${run.time} on ${where} was turned down`,
      url: `${site}/runs/${run.id}`,
      color: checked.approve ? GREEN : RED,
      description: checked.approve
        ? `A moderator checked your video and approved your run. The new ${isAssisted(run) ? "assisted " : ""}top 10 goes up on our Discord in a few minutes.`
        : `A moderator checked your video and turned your run down, so it won’t go on the board.${whyLine(run.reason)}\n\nYou can send it again with another video, and if you think it’s a mistake, open a ticket on our Discord here: <#${TICKETS_CHANNEL}>`,
      fields: runBlocks(info).fields,
      ...checkedFooter(run, checked),
    }],
    components: runButtons(info),
  };
}
// Once a moderator checks a top-10 run: what it does to the boards now (or would have, for one turned down), worked out
// once for both its post (checkedPost) and the ping to its player (checkedRunMessage), so the two always match. before
// is runs.json just before it went onto the board or into "declined", and by the moderator's name.
async function afterCheck(env, ctx, { run, n, approve, before, by, site }) {
  const ping = env.NOTIFY_PLAYERS === "on" && !!env.DISCORD_BOT_TOKEN && !!env.VERIFICATIONS_CHANNEL;
  const post = !!env.PROFILES && !!env.DISCORD_BOT_TOKEN;
  if (!ping && !post) return;
  if (approve) ctx.waitUntil(tellBeaten(env, ctx, { run, n, before, site }).catch((e) => console.error(`run ${run.id}: couldn't tell who it beat: ${(e && e.message) || e}`)));
  const { files, names, flags } = await gameInfo(env, ctx);
  const file = courseFile(files, n);
  // An assisted run's board has none of the course file's runs, or of its old boards (see ofMode)
  const board = isAssisted(run) ? [] : fileRuns(file, file && files[file]);
  const mine = isAssisted(run) ? [] : [...board, ...historyRuns(files, n)].filter((r) => r.discord === run.discord);
  const { rank, newBest } = placeOf(run, [...board, ...ofMode(before.runs[n], run)], ofMode(before.removed[n], run));
  const stats = await sentStats(env, ctx, { n, run, before }).catch((e) => {
    console.error(`run ${run.id}: couldn't work out what it does now: ${(e && e.message) || e}`);
    return null;
  });
  const info = { n, courseName: names[n], courseFlag: flags[n], run, before, mine, links: linksIn(files), rank, newBest, stats, site, checked: { approve, by } };
  await Promise.all([
    post && checkedPost(env, info),
    ping && (async () => {
      const message = checkedRunMessage(info);
      const sent = await pingPlayers(env, env.VERIFICATIONS_CHANNEL, [run.discord], message, `run ${run.id}`);
      if (sent && stats) await startPicture(env, { ...sent, message, blocks: runBlocks(info), roles: true, what: `run ${run.id}'s ping` });
    })(),
  ]);
}
// And about a claim to legacy runs
function checkedClaimMessage({ claim, approve, site }) {
  const runs = `${site}/profile/${encodeURIComponent(upper(claim.name))}`;
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: approve ? `Your legacy runs as ${claim.name} are linked to you` : `Your claim to the legacy runs as ${claim.name} was turned down`,
      url: approve ? `${site}/profile` : runs,
      color: approve ? GREEN : RED,
      description: approve
        ? "A moderator checked that they’re yours. They’re in My profile now, with your Discord name and picture by them on the boards."
        : `A moderator couldn’t confirm that they’re yours.${whyLine(claim.reason)}\n\nIf they are, open a ticket with proof, like an old screenshot or clip, on our Discord here: <#${TICKETS_CHANNEL}>`,
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: approve ? "My profile" : "See the runs", url: approve ? `${site}/profile` : runs }] }],
  };
}
// After a run is saved: its numbers first, kept for its page so they're there by the time anyone opens it from the
// post, and in the post too. Without them, the post still goes, with just its place on the course.
async function afterSend(env, ctx, info) {
  const fail = (what) => (e) => { console.error(`run ${info.run.id}: couldn't ${what}: ${(e && e.message) || e}`); return null; };
  // One waiting for a check tells them once it's approved (afterCheck)
  if (!info.pending) ctx.waitUntil(tellBeaten(env, ctx, info).catch(fail("tell who it beat")));
  const stats = await sentStats(env, ctx, info).catch(fail("work out what it did"));
  if (stats && env.PROFILES) await env.PROFILES.put(statsKey(info.run.id), JSON.stringify(stats)).catch(fail("save what it did"));
  await postRun(env, { ...info, stats });
}
async function runInfo(request, env) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[\w-]{1,16}$/.test(id)) return answer(400, { error: "bad" });
  const stats = onScale(env.PROFILES ? await env.PROFILES.get(statsKey(id), "json").catch(() => null) : null);
  const res = answer(200, { stats });
  if (stats) res.headers.set("Cache-Control", "public, max-age=86400"); // they never change
  return res;
}

async function submit(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: user.id })).success) return answer(429, { error: "rate" });

  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 4096 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const n = Number(body.course);
  const name = cleanName(body.name ?? "");
  const time = cleanTime(String(body.time ?? ""));
  // Played in Assist Mode: it goes on the course's assisted board (see ofMode), with its ground time instead of
  // mistakes (whole hundredths, under 100 minutes)
  const assisted = body.assisted === true;
  const mistakes = Number(body.mistakes), ground = Number(body.ground);
  // Only a top-10 run needs a video (see below), but one that's there has to be a link
  const rawVideo = String(body.video ?? "").trim();
  const video = rawVideo ? cleanVideo(rawVideo) : "";
  if (!Number.isInteger(n) || n < 1 || n > 999) return answer(400, { error: "course" });
  if (!nameOk(name)) return answer(400, { error: "name" });
  if (!time) return answer(400, { error: "time" });
  if (assisted && (!Number.isInteger(ground) || ground < 0 || ground >= 600000)) return answer(400, { error: "ground" });
  if (!assisted && (!Number.isInteger(mistakes) || mistakes < 0 || mistakes > 9999)) return answer(400, { error: "miss" });
  if (rawVideo && !video) return answer(400, { error: "video" });

  // The course has to have a board. Without the game data (GitHub down, and no copy kept here), there's no telling which
  // courses there are, so nothing is saved: the form says to try again in a minute.
  const { files, names, flags, courses } = await gameInfo(env, ctx);
  if (!files) return answer(503, { error: "off" });
  const file = courseFile(files, n);
  if (!file) return answer(400, { error: "course" });
  // A broken course (courses.json in the game repo, or marked broken, see "Marking a course broken") still takes runs,
  // as one played before it broke can still be sent. It just isn't rated.
  const info = courses.find((c) => c.n === n);
  // But not a deleted one, which isn't in the game any more (see "Deleting a course")
  if (info && info.retired) return answer(400, { error: "course" });
  // Only the remakes have Assist Mode (it's part of their Workshop script), so an assisted run on any other course can't
  // be real. The form grays the checkbox out for them.
  if (assisted && !(info && info.remake)) return answer(400, { error: "assisted" });
  // An assisted run's board has none of the course file's runs (see ofMode)
  const board = assisted ? [] : fileRuns(file, file && files[file]);
  // Their runs from before the website's form are on the board, or on its old boards (none of them assisted)
  const mine = assisted ? [] : [...board, ...historyRuns(files, n)].filter((r) => r.discord === user.id);

  // A moderator or admin keeps them on a name: their runs go on under it, whatever they typed
  const { locked, name: kept } = await playerRules(env, user.id).catch(() => ({}));
  const sentAt = stamp();
  const run = { name: (locked && kept) || caps(name), discord: user.id, time, ...(assisted ? { ground } : { mistakes }), date: sentAt.slice(0, 10), ...(video ? { video } : {}), id: "", sentAt, ...(assisted ? { mode: ASSISTED } : {}) };
  let before = null; // runs.json just before the run went in, for what it did (runStats)
  const saved = await editRuns(env, (data) => {
    const list = listIn(data.runs, n), waiting = listIn(data.pending, n);
    // The same run sent twice is only saved once, and so is one from before the form that's on a board, which has no
    // id (a turned-down run can be sent again, with a new video, say, and so can one that's taken off)
    const removed = ofMode(data.removed[n], run);
    const old = mine.filter((r) => !removed.some((x) => sameRunAs(x, r)));
    const same = [...ofMode(list, run), ...ofMode(waiting, run), ...old].find((r) => r && r.discord === run.discord && r.time === run.time && score(r) === score(run));
    if (same) return { skip: true, id: same.id };
    const today = ["runs", "pending", "declined"].flatMap((k) => Object.values(data[k]).flat()).filter((r) => r && r.discord === run.discord && r.date === run.date).length;
    if (today >= 20) return { error: "rate", status: 429 };
    const { rank, newBest } = placeOf(run, [...board, ...ofMode(list, run)], removed);
    // One they took back (or fixed) goes in again, under the id it had. One a moderator took off only does once a
    // moderator checks it (see review), so a run that wouldn't be checked can't.
    const off = removed.filter((x) => sameRunAs(x, run)), again = off.filter((x) => x.takenBack || x.fixed);
    if (off.length > again.length && !(rank <= 10 && newBest)) return { error: "removed", status: 409 };
    // A top-10 run waits for a moderator to check its video, so it can't be sent without one (the form says so first:
    // videoRank() in index.html)
    if (rank <= 10 && newBest && !run.video) return { error: "video", status: 400 };
    if (again.length) data.removed[n] = data.removed[n].filter((x) => !again.includes(x));
    before = structuredClone(data);
    // Its id: the next number, worked out again if runs.json changed under it (see editRuns), so two runs sent at
    // once can't get the same one
    const had = again.find((x) => /^\d{1,9}$/.test(x.id));
    if (had) run.id = had.id;
    else { data.lastId = nextId(data); run.id = String(data.lastId); }
    if (rank <= 10 && newBest) {
      waiting.push(run);
      return { message: `chore(leaderboard): hold ${run.name}'s ${assisted ? "assisted " : ""}${run.time} on course ${n} for a check`, pending: true, rank, newBest };
    }
    list.push(run);
    return { message: `chore(leaderboard): add ${run.name}'s ${assisted ? "assisted " : ""}${run.time} on course ${n} from ballkour.com`, pending: false, rank, newBest };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  await showSaved(env, saved.text, user).catch((e) => console.error(`submit: couldn't update the cached copy: ${(e && e.message) || e}`));
  if (saved.text) ctx.waitUntil(afterSend(env, ctx, { n, courseName: names[n], courseFlag: flags[n], run, before, mine, links: linksIn(files), pending: saved.pending, rank: saved.rank, newBest: saved.newBest, site: url.origin }));
  if (saved.text && !saved.pending) ctx.waitUntil(profileAfterRun(env, ctx, user.id));
  // Sent twice: the run that's already in, with its id (undefined ones are left out of the answer)
  const shown = saved.text ? run : { ...run, id: saved.id, sentAt: undefined };
  return answer(200, { ok: true, run: shown, saved: !!saved.text, pending: !!saved.pending, rank: saved.rank || null });
}

// The runs waiting for a check, oldest first, each with where it would place now
async function pending(request, env, ctx) {
  const user = await readSession(request, env);
  if (!(await isReviewer(env, user, 60))) return answer(403, { error: "bad" });
  let data;
  try { ({ data } = await readRuns(env, await runsApi(env))); } catch (e) { console.error(`pending: ${e.message}`); return answer(502, { error: "off" }); }
  const { files, names } = await gameInfo(env, ctx);
  const runs = Object.entries(data.pending).flatMap(([n, list]) => (Array.isArray(list) ? list : []).filter((r) => r && r.id).map((r) => {
    const file = courseFile(files, n);
    const { rank } = placeOf(r, [...(isAssisted(r) ? [] : fileRuns(file, file && files[file])), ...ofMode(data.runs[n], r)], ofMode(data.removed[n], r));
    return { course: Number(n), courseName: names[n] || "", rank, ...r };
  })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // And the claims to legacy runs waiting for a check, oldest first (see "Claiming legacy runs")
  const claims = (Array.isArray(data.claims) ? data.claims : []).filter((x) => x && x.status === "pending");
  return answer(200, { runs, claims });
}
// Approve (onto the board) or turn down (into "declined") a run waiting for a check. It keeps its id, so its page
// still works, and says who checked it and when.
async function review(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  const user = await readSession(request, env);
  if (!(await isReviewer(env, user))) return answer(403, { error: "bad" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  const n = Number(body && body.course), id = String((body && body.id) || ""), approve = !!(body && body.approve);
  if (!Number.isInteger(n) || !/^[\w-]{1,16}$/.test(id)) return answer(400, { error: "bad" });
  const reason = approve ? "" : oneLine(body.reason, 301);
  if (!approve && (!reason || reason.length > 300)) return answer(400, { error: "reason" });
  let run = null, before = null;
  let history = {};
  try { history = JSON.parse((await gameInfo(env, ctx)).files[HISTORY_FILE]) || {}; } catch (e) { history = {}; }
  const done = await editRuns(env, (data) => {
    const waiting = listIn(data.pending, n);
    const at = waiting.findIndex((r) => r && r.id === id);
    if (at < 0) return { error: "gone", status: 404 }; // someone else checked it already
    // The same run taken off before doesn't keep it off, once a moderator says it's fine
    if (approve) data.removed[n] = listIn(data.removed, n).filter((x) => !(x && !x.purged && sameMode(x, waiting[at]) && sameRunAs(x, waiting[at])));
    before = structuredClone(data); // for what it does to the boards, in its post and the ping (afterCheck)
    run = { ...waiting.splice(at, 1)[0], checkedBy: user.id, checkedAt: stamp(), ...(reason ? { reason } : {}) };
    // Sent before its course's runs were archived: it was run on that layout, so it goes on that legacy board. Once
    // an undo or redo swapped its course's runs with a legacy board (see swapArchive), it says which itself (0: its
    // course's own boards).
    const pinned = run.archive;
    delete run.archive;
    const archive = !approve ? 0 : Number.isInteger(pinned) ? pinned : archiveOf(history, n, run.sentAt);
    if (archive) run.archive = archive;
    listIn(approve ? (archive ? data.archived : data.runs) : data.declined, n).push(run);
    return { message: `chore(leaderboard): ${approve ? "add" : "turn down"} ${run.name}'s ${run.time} on course ${n}, checked by ${user.name}` };
  });
  if (done.error) return answer(done.status, { error: done.error });
  await showSaved(env, done.text, null).catch(() => {});
  if (approve && run.discord) ctx.waitUntil(profileAfterRun(env, ctx, run.discord));
  // Its post changes to say so, and its player is pinged
  ctx.waitUntil(afterCheck(env, ctx, { run, n, approve, before, by: user.name, site: new URL(request.url).origin })
    .catch((e) => console.error(`run ${run.id}: couldn't change its post or tell its player: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, run });
}

/* ---------- Taking a run back, fixing one, and taking one off ----------
   A player can take back any run of theirs, or fix its time, mistakes (or ground time), or video, on its page. A moderator
   can take anyone's off, with a reason its player gets on Discord. A run that's taken back or off goes to runs.json's
   "removed", which keeps it off every board (matched by its player and time, so off the boards posted before too),
   with "takenBack": true, or "by" (the moderator) and "reason", and "at" (when). It keeps its page, which says so, and
   can be put back from there: a player's own by them, and one a moderator took off by a moderator. The runs from
   before the website's form, which are only in a course's own file or the boards posted before, can be taken off too,
   by the id their page has (pastId).
   A fixed run is worked out again as if it were sent now, with the same id: one that makes the top 10 waits for a check
   again, even when only its video changed, as that's what a moderator checks. When its time changed, its old time
   goes to "removed" with "fixed": true and no id, so an old board doesn't bring it back.
   Its row in the course's in-game top 10 goes in the same commit (dropFromBoard), as the boards read that file too.
   Ballkyrie's posts for it on Discord say what happened (closePost), and Ballkyrie's leaderboard code takes it out of
   the pictures of the boards it's on (tools/ballkyrie/redact.mjs in the game repo).
     POST /api/run/remove   { course, id, reason (moderators) } → { ok, run } or { error }: login, gone (no such run on
                            a board or waiting), bad (not theirs, and they're not a moderator), pending (a moderator
                            turns down a run waiting for a check instead), reason, rate, or off
     POST /api/run/restore  { course, id } → { ok, run, pending } or { error }
     POST /api/run/fix      { course, id, time, mistakes or ground, video } → { ok, run, pending, rank } or { error }: the
                            same, and time, miss, ground, video (as for /api/submit), nothing (nothing changed), or
                            same (another run of theirs is the same) */
const GREY = 0x76867f;
const sameMode = (a, b) => isAssisted(a) === isAssisted(b);
// Changes runs.json, and a course's in-game top 10 with it (file: its path), in one commit on the data branch: edit(data,
// { board (its text), history }) changes data and says what to commit ({ message, board: its new text, if it changed }),
// or { error, status }, like editData's. → what edit said, with text (the new runs.json)
async function editBoard(env, file, edit) {
  const [owner, repo] = REPO.split("/");
  try {
    const headers = await runsApi(env);
    for (let attempt = 0; ; attempt++) {
      const { head, files } = await boardFiles(env, headers, [file]);
      const data = loadRuns(files[RUNS_FILE] ?? null);
      const out = edit(data, { board: files[file] ?? null, history: loadHistory(files[HISTORY_FILE] ?? "{}") });
      if (out.error) return out;
      const next = { [RUNS_FILE]: dumpRuns(data), ...(typeof out.board === "string" && out.board !== files[file] ? { [file]: out.board } : {}) };
      try {
        await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
          input: {
            branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: dataBranch(env) },
            expectedHeadOid: head,
            message: { headline: out.message },
            fileChanges: { additions: await sealedFiles(env, next) },
          },
        });
      } catch (e) {
        // The branch moved on since it was read: read it again
        if (/expect/i.test(e.message) && attempt < 2) continue;
        throw e;
      }
      // The site shows it straight away, like a saved run (see showSaved)
      try {
        const copy = await latestCopy(env, "game");
        if (copy) {
          const d = JSON.parse(copy);
          Object.assign(d.files, next);
          await saveCopy(env, "game", 60, JSON.stringify(d));
        }
      } catch (e) { console.error(`${file}: couldn't update the cached copy: ${(e && e.message) || e}`); }
      return { ...out, text: next[RUNS_FILE] };
    }
  } catch (e) {
    console.error(`${file}: couldn't save it, ${(e && e.message) || e}`);
    return { error: "off", status: 502 };
  }
}
// A course's in-game top 10 without a run, with the ones under it a place up. text: its file's, .opy or Paraíso's .json
function dropFromBoard(file, text, run) {
  if (typeof text !== "string") return text;
  if (file.endsWith(".json")) {
    try {
      const rows = JSON.parse(text);
      const left = rows.filter((r) => !sameRunAs({ discord: "", ...r }, run));
      return left.length === rows.length ? text : JSON.stringify(left, null, 2) + "\n";
    } catch (e) { return text; }
  }
  const board = isAssisted(run) ? "assistedLb" : "lb";
  const row = new RegExp(String.raw`^[ \t]*${board}\[(\d+)\]\s*=\s*"([^"]*)"(?:[ \t]*#[ \t]*discord:[ \t]*(\d{17,20}))?[^\n]*\n`, "gm");
  const at = [...text.matchAll(row)].filter((m) => { const [name, time] = m[2].split(",").map((s) => s.trim()); return sameRunAs({ name, time, discord: m[3] || "" }, run); }).map((m) => Number(m[1]));
  if (!at.length) return text;
  const up = (all, before, rank, after) => (at.includes(Number(rank)) ? "" : before + (Number(rank) - at.filter((x) => x < Number(rank)).length) + after);
  return text
    .replace(new RegExp(String.raw`^([ \t]*${board}\[)(\d+)(\][^\n]*\n)`, "gm"), up)
    .replace(new RegExp(String.raw`^([ \t]*${board}RunInfo\(\s*)(\d+)(\s*,[^\n]*\n)`, "gm"), up);
}
// A run from before the website's form by its page's id: a row of the course's own file or of a board posted before
function pastRun(file, board, history, n, id) {
  const old = [...fileRuns(file, board), ...((history[n] && history[n].boards) || []).flat()];
  const r = old.find((x) => {
    if (!x || typeof x.name !== "string" || typeof x.time !== "string") return false;
    const key = `${playerKey(x)} ${x.time} ${x.mistakes}`;
    return pastId(n, x.video || key) === id || pastId(n, `${x.video} ${key}`) === id;
  });
  return r ? { name: r.name, ...(r.discord ? { discord: r.discord } : {}), time: r.time, mistakes: r.mistakes, date: r.date || "", ...(r.video ? { video: r.video } : {}), id } : null;
}
// What all three check first (sends: whether it puts a run up, which someone blocked can't) → { user, n, id, body, file, info (the course), names, flags, files } or { refused: the answer }
async function runChange(request, env, ctx, sends = false) {
  const no = (status, error) => ({ refused: answer(status, { error }) });
  if (request.method !== "POST") return no(405, "bad");
  if (request.headers.get("Origin") !== new URL(request.url).origin) return no(403, "bad");
  if (!loginOn(env)) return no(503, "off");
  const user = await readSession(request, env);
  if (!user) return no(401, "login");
  if (sends && (await isBlocked(env, user))) return no(403, "blocked");
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `run:${user.id}` })).success) return no(429, "rate");
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 4096 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  const n = Number(body && body.course), id = String((body && body.id) || "");
  if (!Number.isInteger(n) || n < 1 || n > 999 || !/^[\w-]{1,16}$/.test(id)) return no(400, "bad");
  const { files, names, flags } = await gameInfo(env, ctx);
  if (!files) return no(503, "off");
  const file = courseFile(files, n);
  if (!file) return no(404, "gone");
  return { user, n, id, body, file, files, names, flags, site: new URL(request.url).origin };
}
async function removeRun(request, env, ctx) {
  const x = await runChange(request, env, ctx);
  if (x.refused) return x.refused;
  const { user, n, id, file, site } = x;
  const reason = oneLine(x.body.reason, 301);
  if (reason.length > 300) return answer(400, { error: "reason" });
  const mod = await isReviewer(env, user);
  let run = null, mine = false;
  const saved = await editBoard(env, file, (data, { board, history }) => {
    let group = "";
    for (const g of ["runs", "pending", "archived"]) {
      const at = listIn(data[g], n).findIndex((r) => r && r.id === id);
      if (at < 0) continue;
      group = g;
      run = data[g][n][at];
      break;
    }
    if (!run && listIn(data.removed, n).some((r) => r && r.id === id)) return { error: "gone", status: 404 };
    if (!run) run = pastRun(file, board, history, n, id);
    if (!run) return { error: "gone", status: 404 };
    mine = run.discord === user.id;
    if (!mine && !mod) return { error: "bad", status: 403 };
    if (!mine && group === "pending") return { error: "pending", status: 409 };
    if (!mine && !reason) return { error: "reason", status: 400 };
    if (group) data[group][n] = data[group][n].filter((r) => r !== run);
    run = { ...run, at: stamp(), ...(mine ? { takenBack: true, ...(group === "pending" ? { waited: true } : {}) } : { by: user.id, reason }) };
    listIn(data.removed, n).push(run);
    return { board: dropFromBoard(file, board, run), message: `chore(leaderboard): take ${run.name}'s ${isAssisted(run) ? "assisted " : ""}${run.time} off course ${n}, ${mine ? "taken back by its player" : `by ${user.name}`}` };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  if (run.discord) ctx.waitUntil(profileAfterRun(env, ctx, run.discord));
  ctx.waitUntil((async () => {
    await closePost(env, run, site, mine ? "Taken back by its player" : `Taken off by ${user.name}`, reason).catch((e) => console.error(`run ${id}: couldn't change its post: ${(e && e.message) || e}`));
    // After its posts are struck through, or this one would be too
    const told = !mine && (await pingPlayers(env, env.VERIFICATIONS_CHANNEL, [run.discord], takenOffMessage(x, run, reason), `run ${id}`, user.name));
    // The ping is in the log already. One nobody was pinged about (a run with no Discord account, say) isn't.
    if (!told) await logRun(env, x, run, mine ? "taken back by its player" : `taken off by ${titleSafe(user.name)}`, GREY, reason ? `Reason: ${mdSafe(reason)}` : "");
  })());
  return answer(200, { ok: true, run });
}
async function restoreRun(request, env, ctx) {
  const x = await runChange(request, env, ctx, true);
  if (x.refused) return x.refused;
  const { user, n, id, file } = x;
  const mod = await isReviewer(env, user);
  let run = null, pending = false, own = false;
  const saved = await editBoard(env, file, (data, { board }) => {
    const off = listIn(data.removed, n);
    const r = off.find((o) => o && o.id === id);
    if (!r || r.purged) return { error: "gone", status: 404 };
    // Their own, or one a moderator took off (or from before this was kept)
    if (r.takenBack ? r.discord !== user.id : !mod) return { error: "bad", status: 403 };
    data.removed[n] = off.filter((o) => o !== r);
    const { at, by, reason, takenBack, waited, ...back } = r;
    run = back;
    own = !!takenBack;
    // Where it was: on its legacy board, waiting for its check, or on the board (one from before the website's form too,
    // which is in runs.json from then on)
    const pool = isAssisted(run) ? [] : fileRuns(file, board);
    const { rank, newBest } = placeOf(run, [...pool, ...ofMode(data.runs[n], run)], ofMode(data.removed[n], run));
    pending = !run.archive && (!!waited || (rank <= 10 && newBest && !!run.sentAt && !run.checkedBy));
    listIn(run.archive ? data.archived : pending ? data.pending : data.runs, n).push(run);
    return { message: `chore(leaderboard): put ${run.name}'s ${isAssisted(run) ? "assisted " : ""}${run.time} on course ${n} back, by ${takenBack ? "its player" : user.name}` };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  if (run.discord && !pending) ctx.waitUntil(profileAfterRun(env, ctx, run.discord));
  ctx.waitUntil(logRun(env, x, run, `put back by ${own ? "its player" : titleSafe(user.name)}`, pending ? YELLOW : GREEN, pending ? "It’s waiting for a check." : ""));
  return answer(200, { ok: true, run, pending });
}
async function fixRun(request, env, ctx) {
  const x = await runChange(request, env, ctx, true);
  if (x.refused) return x.refused;
  const { user, n, id, body, file, files, names, flags, site } = x;
  const time = cleanTime(String(body.time ?? "")), rawVideo = String(body.video ?? "").trim(), video = rawVideo ? cleanVideo(rawVideo) : "";
  const mistakes = Number(body.mistakes), ground = Number(body.ground);
  if (!time) return answer(400, { error: "time" });
  if (rawVideo && !video) return answer(400, { error: "video" });
  let was = null, run = null, before = null, mine = [];
  const saved = await editBoard(env, file, (data, { board, history }) => {
    const group = ["runs", "pending"].find((g) => listIn(data[g], n).some((r) => r && r.id === id));
    was = group ? data[group][n].find((r) => r && r.id === id) : null;
    if (!was) return { error: "gone", status: 404 };
    if (was.discord !== user.id) return { error: "bad", status: 403 };
    const assisted = isAssisted(was);
    if (assisted && (!Number.isInteger(ground) || ground < 0 || ground >= 600000)) return { error: "ground", status: 400 };
    if (!assisted && (!Number.isInteger(mistakes) || mistakes < 0 || mistakes > 9999)) return { error: "miss", status: 400 };
    // Its keys stay in the order they were in
    const { checkedBy, checkedAt, archive, video: hadVideo, id: runId, sentAt, mode, ...rest } = was;
    run = { ...rest, time, ...(assisted ? { ground } : { mistakes }), ...(video ? { video } : {}), id: runId, sentAt, ...(mode ? { mode } : {}), fixedAt: stamp() };
    if (run.time === was.time && score(run) === score(was) && (run.video || "") === (was.video || "")) return { error: "nothing", status: 400 };
    data[group][n] = data[group][n].filter((r) => r !== was);
    if ([...ofMode(data.runs[n], run), ...ofMode(data.pending[n], run)].some((r) => r && r.discord === user.id && r.time === run.time && score(r) === score(run))) return { error: "same", status: 409 };
    const off = listIn(data.removed, n);
    // An earlier fix or take-back of theirs with the time it has now doesn't keep it off any more
    data.removed[n] = off.filter((r) => !(r && (r.fixed || r.takenBack) && sameMode(r, run) && sameRunAs(r, run)));
    if (group === "runs" && run.time !== was.time) {
      data.removed[n].push({ name: was.name, discord: was.discord, time: was.time, ...(assisted ? { ground: was.ground, mode } : { mistakes: was.mistakes }), date: was.date, at: run.fixedAt, fixed: true });
    }
    const next = dropFromBoard(file, board, was);
    const pool = assisted ? [] : fileRuns(file, next), removed = ofMode(data.removed[n], run);
    mine = assisted ? [] : [...pool, ...((history[n] && history[n].boards) || []).flat()].filter((r) => r && r.discord === user.id && !removed.some((o) => sameRunAs(o, r)) && r.time !== was.time);
    const { rank, newBest } = placeOf(run, [...pool, ...ofMode(data.runs[n], run)], removed);
    if (rank <= 10 && newBest && !run.video) return { error: "video", status: 400 };
    before = structuredClone(data);
    const pending = rank <= 10 && newBest;
    listIn(pending ? data.pending : data.runs, n).push(run);
    return { board: next, pending, rank, newBest, message: `chore(leaderboard): fix ${run.name}'s ${assisted ? "assisted " : ""}${was.time} on course ${n}${run.time !== was.time ? `, now ${run.time}` : ""}${pending ? ", waiting for a check" : ""}` };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  ctx.waitUntil((async () => {
    await closePost(env, was, site, "Fixed by its player, so it has a new post").catch((e) => console.error(`run ${id}: couldn't change its post: ${(e && e.message) || e}`));
    const missOf = (r) => (isAssisted(r) ? `${groundText(r.ground)} on the ground` : `${r.mistakes} mistake${r.mistakes === 1 ? "" : "s"}`);
    await logRun(env, x, was, "fixed by its player", BLUE, [
      run.time !== was.time && fromTo("Time", was.time, run.time),
      missOf(run) !== missOf(was) && `${missOf(was)} → **${missOf(run)}**`,
      (run.video || "") !== (was.video || "") && (run.video ? `[New video](${run.video})` : "Its video was taken out"),
    ].filter(Boolean).join("\n"));
    await afterSend(env, ctx, { n, courseName: names[n], courseFlag: flags[n], run, before, mine, links: linksIn(files), pending: saved.pending, rank: saved.rank, newBest: saved.newBest, site });
  })());
  ctx.waitUntil(profileAfterRun(env, ctx, user.id));
  return answer(200, { ok: true, run, pending: !!saved.pending, rank: saved.rank });
}
// Ballkyrie's posts for a run, once it's taken back, taken off, or fixed: struck through and grey, with just what
// happened (and its course, on the one in the runs channel), and no picture. That's its post in the runs channel, and
// the pings about it: that a moderator checked it, and who it beat.
async function closePost(env, run, site, what, reason = "") {
  if (env.PROFILES) await env.PROFILES.delete(postKey(run.id)).catch(() => {});
  if (!env.DISCORD_BOT_TOKEN) return;
  const sent = run.fixedAt || run.sentAt, pinged = run.checkedAt || sent;
  const done = await Promise.allSettled([[env.RUNS_CHANNEL, sent], [env.VERIFICATIONS_CHANNEL, pinged], [env.BEATEN_CHANNEL, pinged]]
    .map(([channel, when], i) => strikePosts(env, channel, Date.parse(when || ""), run, site, what, reason, i === 0)));
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
}
// The posts aren't kept (only one waiting for a check is), so they're looked for among the ones from right after when.
// first: its post in the runs channel, whose first line is its course, which stays.
async function strikePosts(env, channel, when, run, site, what, reason, first) {
  if (!channel || !Number.isFinite(when)) return;
  const after = (BigInt(when - 60000) - 1420070400000n) << 22n; // Discord's IDs start with the time
  const posts = await discord(env.DISCORD_BOT_TOKEN, `/channels/${channel}/messages?after=${after}&limit=100`);
  const its = (Array.isArray(posts) ? posts : []).filter((p) => p && p.embeds && p.embeds[0] && p.embeds[0].url === `${site}/runs/${run.id}`);
  const open = its.filter((p) => !/^~~/.test(p.embeds[0].title || "~~"));
  for (const post of first ? [open[0] || its[0]].filter(Boolean) : open) {
    const e = post.embeds[0], title = String(e.title || "").replace(/^~~|~~$/g, "");
    const res = await fetch(`${DISCORD_API}/channels/${channel}/messages/${post.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
      body: JSON.stringify({
        embeds: [{ title: `~~${title}~~`, url: e.url, color: GREY, description: [first && String(e.description || "").split("\n")[0], reason ? `>>> ${mdSafe(reason)}` : ""].filter(Boolean).join("\n"), footer: { text: what }, timestamp: new Date().toISOString() }],
        attachments: [], allowed_mentions: { parse: [] },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Discord said ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}
// What it says to a player whose run a moderator took off
function takenOffMessage({ n, names, flags, site }, run, reason) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `Your ${run.time} on ${courseText(n, names[n], flags[n], titleSafe)} was taken off the ${isAssisted(run) ? "assisted " : ""}board`,
      url: `${site}/runs/${run.id}`,
      color: RED,
      description: `**Why**\n>>> ${mdSafe(reason)}\n\nIf you think it’s a mistake, open a ticket on our Discord here: <#${TICKETS_CHANNEL}>`,
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "View run", url: `${site}/runs/${run.id}` }] }],
  };
}

/* ---------- Claiming legacy runs ----------
   The legacy boards (history.json's "legacy", from before 2026-04-29) have runs under just an in-game name, with no
   Discord ID. Those runs aren't anyone's on the site: they're their own player, with no Discord name or picture, and
   they don't show in anyone's My profile. A signed-in player can say a legacy name is theirs (Is this you? in its panel
   on the site). The claim waits in runs.json's "claims" until a moderator checks that it's really them, under the form
   at ballkour.com/submit-run, and Ballkyrie posts it in the legacy claims channel (CLAIMS_CHANNEL in wrangler.toml) so
   moderators know. Ballkyrie needs to be able to see it, send messages, and embed links there. Without it (or
   DISCORD_BOT_TOKEN), nothing is posted.
   Legacy runs have no videos, so moderators ask them for proof on Discord first, like an old screenshot or clip.
   Approving it (Link) adds their Discord ID to every legacy run under that name that has none yet, in history.json.
   Turning it down keeps it, so the same player can't ask for that name again (they open a ticket instead).
     POST /api/claim          { name } → { ok: true, claim } or { error }: login (not signed in), name (no legacy runs
                              under that name are left without a Discord ID), declined (a moderator turned their claim
                              to it down), rate (too many), off, or bad
     POST /api/claim/review   { name, discord, approve, reason (needed to turn it down) } (reviewers only) → { ok: true, claim } or { error }: gone
                              (someone checked it already), taken (its runs are someone else's now), off, or bad
   /api/pending lists the claims waiting too. Each claim is one line in "claims":
     { "name", "discord" (theirs), "sentAt", "status": "pending" | "approved" | "declined", "checkedBy", "checkedAt",
       "reason" (on one turned down) } */
const upper = (s) => String(s).trim().toUpperCase();
// Every legacy run under a name, as { n (its course), i (where it is in that course's "legacy"), run }
function legacyRuns(history, name) {
  const out = [];
  for (const [n, e] of Object.entries(history && typeof history === "object" ? history : {})) {
    (e && Array.isArray(e.legacy) ? e.legacy : []).forEach((run, i) => {
      if (run && typeof run.name === "string" && upper(run.name) === upper(name)) out.push({ n, i, run });
    });
  }
  return out;
}
// The in-game names a Discord account has on the boards now (the course files and runs.json), for moderators
function namesNow(files, id) {
  const names = new Set();
  for (const [path, body] of Object.entries(files || {})) {
    if (/^leaderboards\/\d+-[^/]+\.(opy|json)$/.test(path)) fileRuns(path, body).forEach((r) => r.discord === id && names.add(r.name));
  }
  try {
    Object.values(JSON.parse(files[RUNS_FILE]).runs || {}).flat().forEach((r) => r && r.discord === id && typeof r.name === "string" && names.add(r.name));
  } catch (e) { /* just the course files' */ }
  return [...names];
}
// The claim's post in the legacy claims channel: who it's from, the legacy runs, and the names they go by now
async function postClaim(env, { claim, runs, files, names, flags, site }) {
  if (!env.CLAIMS_CHANNEL || !env.DISCORD_BOT_TOKEN) return;
  const lines = runs.map(({ n, run }) => `${courseText(n, names[n], flags[n], (x) => x)}: ${String(run.time).replace(".--", "")}`);
  const now = namesNow(files, claim.discord);
  await postIn(env, env.CLAIMS_CHANNEL, {
    allowed_mentions: { parse: [] }, // shows who it's from without pinging them
    embeds: [{
      title: `Legacy runs to check: ${claim.name}`,
      url: `${site}/submit-run`,
      color: 0xffd54f,
      description: "Make sure these are really theirs before you link them. Legacy runs have no videos, so ask them for proof, like an old screenshot or clip.",
      fields: [
        { name: "Claimed by", value: `<@${claim.discord}>`, inline: true },
        ...(now.length ? [{ name: "On the boards now as", value: mdSafe(now.join(", ")).slice(0, 1024), inline: true }] : []),
        { name: "Legacy runs", value: lines.join("\n").slice(0, 1024) },
      ],
      timestamp: claim.sentAt,
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Verify", url: `${site}/submit-run` }] }],
  }, `claim to ${claim.name}`);
}
async function claim(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: user.id })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 1024 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  const asked = body && typeof body.name === "string" ? body.name.trim() : "";
  if (!asked || asked.length > 64) return answer(400, { error: "name" });

  // Its legacy runs that aren't anyone's yet, from the cached game data
  const { files, names, flags } = await gameInfo(env, ctx);
  let history = null;
  try { history = loadHistory(files && files[HISTORY_FILE]); } catch (e) { return answer(503, { error: "off" }); }
  const open = legacyRuns(history, asked).filter(({ run }) => !run.discord);
  if (!open.length) return answer(400, { error: "name" });

  const name = open[0].run.name.trim();
  const fresh = { name, discord: user.id, sentAt: stamp(), status: "pending" };
  const saved = await editRuns(env, (data) => {
    const list = Array.isArray(data.claims) ? data.claims : (data.claims = []);
    const theirs = list.filter((x) => x && x.discord === user.id);
    // Asked already: still waiting, or turned down. (An approved one doesn't count: these runs came after it.)
    const same = theirs.filter((x) => upper(x.name) === upper(name) && x.status !== "approved").pop();
    if (same && same.status === "declined") return { error: "declined", status: 409 };
    if (same) return { skip: true, claim: same };
    if (theirs.filter((x) => x.status === "pending").length >= 5) return { error: "rate", status: 429 };
    list.push(fresh);
    return { message: `chore(leaderboard): ${user.name} says the legacy runs as ${name} are theirs, waiting for a check`, claim: fresh };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  await showSaved(env, saved.text, user).catch((e) => console.error(`claim: couldn't update the cached copy: ${(e && e.message) || e}`));
  if (saved.text) ctx.waitUntil(postClaim(env, { claim: fresh, runs: open, files, names, flags, site: url.origin }));
  return answer(200, { ok: true, claim: saved.claim });
}
// Link (approve) or turn down a claim waiting for a check. Linking adds their Discord ID to the legacy runs first, so
// a claim never says it's approved while its runs aren't theirs; linking the same runs again changes nothing, so
// trying again after a hiccup is fine. The claim keeps who checked it and when.
async function reviewClaim(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  const user = await readSession(request, env);
  if (!(await isReviewer(env, user))) return answer(403, { error: "bad" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  const name = String((body && body.name) || "").trim(), id = String((body && body.discord) || ""), approve = !!(body && body.approve);
  if (!name || name.length > 64 || !/^\d{17,20}$/.test(id)) return answer(400, { error: "bad" });
  const reason = approve ? "" : oneLine(body.reason, 301);
  if (!approve && (!reason || reason.length > 300)) return answer(400, { error: "reason" });
  const isIt = (x) => x && x.status === "pending" && x.discord === id && upper(x.name) === upper(name);
  // Still waiting? (Asked again as it's saved, in case another moderator got there in between)
  try {
    const { data } = await readRuns(env, await runsApi(env));
    if (!(Array.isArray(data.claims) && data.claims.some(isIt))) return answer(404, { error: "gone" });
  } catch (e) { console.error(`claim to ${name}: ${e.message}`); return answer(502, { error: "off" }); }
  let linked = null;
  if (approve) {
    linked = await editData(env, HISTORY_FILE, loadHistory, dumpHistory, (history) => {
      const all = legacyRuns(history, name);
      const open = all.filter(({ run }) => !run.discord);
      if (!open.length) return all.some(({ run }) => run.discord === id) ? { skip: true } : { error: "taken", status: 409 };
      // Their ID goes right after the name, like on the runs that have one
      for (const { n, i, run } of open) {
        const { name: runName, discord: none, ...rest } = run;
        history[n].legacy[i] = { name: runName, discord: id, ...rest };
      }
      return { message: `chore(leaderboard): link the legacy runs as ${name} to the player who claimed them, checked by ${user.name}` };
    });
    if (linked.error) return answer(linked.status, { error: linked.error });
  }
  let checked = null;
  const done = await editRuns(env, (data) => {
    const list = Array.isArray(data.claims) ? data.claims : [];
    const at = list.findIndex(isIt);
    if (at < 0) return { error: "gone", status: 404 };
    checked = list[at] = { ...list[at], status: approve ? "approved" : "declined", checkedBy: user.id, checkedAt: stamp(), ...(reason ? { reason } : {}) };
    return { message: `chore(leaderboard): ${approve ? "approve" : "turn down"} the claim to the legacy runs as ${name}, checked by ${user.name}` };
  });
  await showSaved(env, done.text, null, linked && linked.text).catch((e) => console.error(`claim to ${name}: couldn't update the cached copy: ${(e && e.message) || e}`));
  if (done.error) return answer(done.status, { error: done.error });
  ctx.waitUntil(pingPlayers(env, env.VERIFICATIONS_CHANNEL, [id], checkedClaimMessage({ claim: checked, approve, site: new URL(request.url).origin }), `claim to ${name}`, user.name));
  return answer(200, { ok: true, claim: checked });
}

/* ---------- Courses ----------
   Every course is on one list, courses.json on the game repo's data branch: Ballkour's first ones (1–15), which were
   made by hand in the game repo (moved here in December 2026, with their folders, Discord channels, and codes, see the
   game repo's tools/one_course_list.py), and every one published from the website since. They're all read, changed,
   undone, archived, and deleted the same way.
   Anyone signed in with Discord can publish a course they made with the game's course maker from the courses list (Submit
   your course, under Make your own, at ballkour.com/submit-course): its Export Course, from a Workshop Inspector log,
   with the map it's on, its name, who made it ("Anonymous" when that's left blank), and optionally how hard it is, a
   short description, and a video of a run. There's no check first (until December 2026, a moderator approved each one):
   it becomes one of Ballkour's courses as it's sent. It gets the next number (from FIRST_NEW_N), a board, runs,
   and ratings like the others, and shows on the courses list straight away (see withList). Its line goes in
   courses.json, with "approved" as its status, the same as the courses moderators approved before (the game repo's
   tools read that).
   Only the export's own lines are kept (cleanExport), and only numbers from them: the name, author, and map lines are
   written again from the form's fields, which are checked first (COURSE_NAME_OK, COURSE_TEXT_OK, MAP_FLAGS). So nothing anyone sends
   can be OverPy or Workshop code of its own. The export is saved beside the list as exports/<hash>.txt.
   Sending a course starts the game repo's course.yml workflow with its id (startCourseWorkflow). That
   writes its files with the game's own importer (tools/course.py), checks they compile and paste with main's
   engine, and commits them to the data branch, at the same paths as in the code (src/courses/<n>-<name>/,
   leaderboards/<n>-<name>.opy): they're live data (isLive), so the course is playable without a release. Then it sets
   the course up on our Discord: its role, its two forums, and its Onboarding answer. Until its files are there, the
   course is on the list from courses.json alone: its board and its runs work, and Get code says it's still
   being added (a 409 from /data/course/<n>.json). The page compiles the export with the course maker's compiler before it's
   sent, so one that doesn't compile or is too big to paste never gets this far. Both take "notes" too, the course
   data with its maker's comments, which GET /api/courses/data gives back (see "Comments in the course data").
     POST /api/courses/submit   { log, name, author, makers, map, difficulty, description, video, elements, hintTexts } → { ok, course }
                                or { error }: login, log (no complete export in it), name, author, map, difficulty,
                                description, video, hintTexts (as for an edit), big (over Workshop's element limit), same (already a course, with
                                its n), wait (one every COURSE_WAIT seconds, with seconds), rate (MAX_A_DAY of theirs
                                today already), off, or bad
     POST /api/courses/edit     { id, name, author, makers, map, difficulty, description, video, log, elements, reason,
                                archive, lobby, hintTexts, broken, brokenReason } (archive: true to archive its runs with a new layout, see
                                "Archiving a course's runs"; lobby: where the lobby finder set its lobby, see
                                cleanLobby; with a new layout's log too, it goes over that layout's own lobby;
                                hintTexts: all its text hints, see cleanHintTexts; broken: true
                                to mark it broken, with brokenReason, or false to mark it fixed, see "Marking a course
                                broken"). A different map moves the course there, with a reason, like a new layout.
                                → { ok, course } or { error }: login, gone (no such course), mine (not theirs, and
                                they're not tagged in it or an admin), makers (with names: a tagged maker would take
                                these others out, see takenOut), nothing (nothing changed), reason (a new layout or map needs one,
                                up to MAX_WHY characters), brokenReason (marking it broken needs one, up to 300
                                characters), hintTexts (one isn't for a CP of its layout, two are for one CP, or
                                a text breaks the rules), hand (broken in courses.json), the same as /api/courses/submit's, rate,
                                off, or bad. log is a new export, or "" to keep the layout. With archive, the answer
                                has archived: { i, from, to, runs }. Marked broken or fixed, it has broken (true or
                                false) and mark ({ reason, at }, or null); or, when the rest was saved but that
                                couldn't be, brokenError.
     POST /api/courses/restore    { id } → { ok, course } (see "Restoring a course")
     POST /api/courses/delete     { id, reason, purge } → { ok, course, archived: { i, from, to, runs } } (or, with
                                purge, removed: its number of runs taken off) or { error }: login, gone (no such
                                published course), mine (not theirs, and they're not an admin; purge: they're not an
                                admin), reason (needed when it isn't theirs, up to 300 characters), rate, off, or bad
                                (see "Deleting a course")
     POST /api/courses/undo       { id, redo } → { ok, course, changed, swapped } or { error } (see "Undoing a change")
     GET  /api/members?q=<text>   { members: [{ id, name, user, avatar }] }: up to 8 people on our server whose username or
                                server nickname starts with it, for tagging makers (see readMakers), each name as
                                makerName has it; or { error }: login, bad, rate, or off. Each answer is kept 5 minutes,
                                and MEMBERS_LIMIT (wrangler.toml) allows 30 new searches a minute from one account.
   Whoever sent a course can change anything about it (1–15: whoever the private data says sent it, see "Private
   data"), and so can the makers it tags (see readMakers and editorOf; only its sender and admins can archive it, or take
   other makers out of it, see takenOut), and
   admins (ADMIN_ROLES in wrangler.toml), anyone's:
   its name, maker, map (say once Overwatch drops the one it was on), difficulty, description, video, and text hints,
   and its layout, with a new export (made on its map). A new layout or map needs a reason, which its post says. It keeps its number and folder (the name it was sent with), so its links and
   files stay where they are. A change to the name, maker, map, layout, lobby, or text hints starts course.yml again, with update, which
   writes its files again in place and renames its role, forums, and Onboarding answer; its board stays as it is.
   The description, difficulty, and video are only in courses.json, so they change on the site straight
   away. Each change is kept on the course's line ("edits", the last 50), and Ballkyrie posts it in
   COURSE_EDITS_CHANNEL (see editsChannel) with what changed, from what to what, what's different in a new layout, a
   checkpoint at a time (see logFields), and the reason. Each can be undone, and redone (see "Undoing a change").
   Tagging someone as a maker (see readMakers) gives them the Map Maker role on our Discord (MAP_MAKER_ROLE in
   wrangler.toml, see giveMapMaker). Every maker it tags is pinged in its post, as it's published and each time it
   changes (see toPing), and so is a role members can pick: one for new courses, and the course's own for its changes (see pingRole). Its
   sender gets Map Maker only by tagging
   themselves (from December 2026, sending a course gave it), so a maker who'd rather stay anonymous isn't marked as
   one. It's never taken away, and the test copy never gives it.
   COURSES_CHANNEL (wrangler.toml) is where Ballkyrie posts each course as it's published, with its number, name, map, maker,
   and who sent it (Anonymous, unless they tagged themselves as a maker, see senderOf), and a button to it. Without it, nothing is posted. Its sender and every maker it tags get a DM that it's live too
   (see publishedPost). courses.json:
     { "lastId": 3, "courses": [{ "id", "status": "approved", "hidden" (see "Hiding a course", with "hiddenAt" and "was"), or "deleted"
       (see "Deleting a course", where "purged": true says it was deleted completely) (and, from before December 2026, "pending" or "declined"),
       "name", "author", "makers" (the makers it tags, [{ id, name }], see readMakers), "map" (OverPy's settings key), "difficulty" ("", one of DIFFICULTIES, or a Progressive
       course's floor and ceiling, "easy-hard"), "description", "video", "sentAt", "cps",
       "hints" (recordings started), "hinted" (checkpoints with a whole one, since December 2026), "elements", "export"
       (its file's hash), "shape" (its numbers' hash, for sending it twice), "lobby" (where its lobby is, once it was
       moved with the lobby finder: { "spot": [x, y, z] or null for the usual one, "angle", "tilt" }, see cleanLobby; a
       new layout takes it off, as its export has its own), "team": 2 (only when its export has players start on team 2,
       to say so), "hintTexts" (its text hints, see cleanHintTexts), "n" and
       "slug" (its number and folder, <n>-<name>), "flag" (its map's, for Ballkyrie's leaderboard code), and on the ones a
       moderator checked, "checkedBy", "checkedAt", and on a turned-down one, "reason", and once it's changed,
       "edits": [{ "at", "by" ("sender", "maker" (one it tags), or "admin"), "changed" (EDIT_FIELDS), "reason", "archived", and "undo" or
       "redo": true }], and "undo" and "redo" (see "Undoing a change") }] }, and on a deleted one,
       "downBy" ("sender" or "admin") and "downAt". 1–15's lines also keep what the game repo had for them: "by" and
       "remaker" (where they aren't its author: who made the course it remakes, Spiz on 1–5, and who remade it),
       "channel", "legacyChannel", and "assistedChannel" (their Discord channels from before the forums), "legacyCode"
       and "beta" (codes the page shows), "code" (a Workshop code of its own, so not a remake: Paraíso, 8), "broken"
       (that code is), and "file" (a board that isn't leaderboards/<slug>.opy), and no "export" while they have the
       layout they were made with (kept in original/ in their folder). Who sent it, and who changed or deleted it, are kept privately
       (see "Private data"), so the data branch, which anyone can read, has no Discord IDs of theirs. */
const EXPORTS_DIR = "exports";
const COURSE_WORKFLOW = "course.yml";
// The first number a course sent from the website can get: the one after 1–15
const FIRST_NEW_N = 16;
// One course every 5 minutes from one Discord account, and at most 10 of theirs a day
const COURSE_WAIT = 5 * 60;
const MAX_A_DAY = 10;
// An export is a few hundred KB at most (4,000 lines for a long course with every hint recorded)
const MAX_EXPORT = 2 * 1024 * 1024;
const ELEMENT_LIMIT = 32768;
// Why a layout or map changed, as long as it needs to be: this only keeps courses.json well under the 1 MB GitHub hands
// over (index.html has it too). The other reasons (undoing, marking broken, deleting) are up to 300.
const MAX_WHY = 5000;
const DIFFICULTIES = ["easy", "medium", "hard", "expert"];
// "" (not given), one of DIFFICULTIES, or a Progressive course's: where it starts and where it ends up, the second
// harder than the first ("easy-hard")
function difficultyOk(d) {
  if (d === "" || DIFFICULTIES.includes(d)) return true;
  const [from, to, more] = d.split("-");
  return more === undefined && DIFFICULTIES.includes(from) && DIFFICULTIES.indexOf(to) > DIFFICULTIES.indexOf(from);
}
// A course's name and author: letters in any language, numbers, spaces, and a little punctuation, so nothing in them
// can be read as OverPy (quotes, backslashes, # comments, {placeholders}, macro names with _). The game repo's
// tools/course.py checks them the same way.
// A maker's name can be up to 100 characters (from December 2026, 40 before)
const COURSE_TEXT_OK = /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,:;!?'’&()+/-]{1,100}$/u;
// A course's name is the same, but 25 at most, so "16 🇯🇵 " and it fit on the list, on Discord, and in the game
const COURSE_NAME_OK = /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,:;!?'’&()+/-]{1,25}$/u;
/* Tagging makers: in Made by, "@" and someone's name from our Discord (the page lists them, from /api/members) tags
   them, so they can change the course (see editorOf), and get Map Maker (see giveMapMaker) and a ping in its posts (see toPing), which show them as @names.
   The page sends makers: [{ id, name }] with "@name" in author for each. The author that's kept has no "@"s (the game,
   the list, and the course's files show it as plain text), and the course's line keeps "makers": [{ id, name }], each
   name as it is in author, for its posts and for the page to put the "@"s back on a change. At most MAX_MAKERS. */
const MAX_MAKERS = 8;
// A Discord name as a maker's: only what a course's text can have (COURSE_TEXT_OK), less the , ; : ! ? and / that
// part one name from the next, with the rest as spaces, and 32 characters at most ("" when no letter or number is
// left). The page has the same: keep the two in step.
function makerName(s) {
  const name = String(s || "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N} .'’&()+-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 32).trim();
  return /[\p{L}\p{N}]/u.test(name) ? name : "";
}
// Where name is in text as a whole name (with no letter or number right before or after it, and lead before it,
// "@" for a tag), or -1
function nameAt(text, name, lead = "") {
  const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${(lead + name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{M}\\p{N}])`, "u");
  const m = re.exec(text);
  return m ? m.index : -1;
}
// The makers tagged in raw (the author as it was sent, with its "@name"s) who are on our server and aren't bots, with
// their roles there (known, for giveMapMaker), and the author to keep, with no "@"s. kept: makers already on the
// course, who aren't asked about again.
async function readMakers(env, raw, list, kept = []) {
  const makers = [], known = new Map();
  for (const m of Array.isArray(list) ? list.slice(0, MAX_MAKERS * 2) : []) {
    if (makers.length >= MAX_MAKERS) break;
    const id = String((m && m.id) || ""), name = makerName(m && m.name);
    if (!/^\d{17,20}$/.test(id) || !name || name !== String(m.name) || makers.some((x) => x.id === id) || nameAt(raw, name, "@") < 0) continue;
    if (!kept.some((x) => x.id === id && x.name === name)) {
      const member = env.DISCORD_BOT_TOKEN ? await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/members/${id}`).catch(() => null) : null;
      if (!member || (member.user && member.user.bot)) continue;
      known.set(id, Array.isArray(member.roles) ? member.roles : []);
    }
    makers.push({ id, name });
  }
  return { makers, known, author: oneLine(raw.replace(/@/g, ""), 101) || "Anonymous" };
}
// GET /api/join-roles/<Discord ID>: the roles ball-bot gives someone the moment they join the server ({ roles: [role
// ID, …] }, see JoinRoles in ball-bot): their own from Ballkyrie's leaderboards/join-roles.json on the data
// branch, or everyone's when they aren't in it. The file keys players by ref once DATA_REFS is on, so ball-bot asks
// here, where it's read with the IDs back. It's read from GitHub at most once a minute (raw files can be a few minutes
// behind anyway).
const JOIN_ROLES_FILE = "leaderboards/join-roles.json";
async function joinRoles(env, id) {
  const key = cacheKey("join-roles");
  let raw = await caches.default.match(key).then((r) => (r ? r.text() : null)).catch(() => null);
  if (raw === null) {
    const r = await fetch(`${GAME}/${dataBranch(env)}/${JOIN_ROLES_FILE}`, { headers: githubHeaders(env), signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!r || !r.ok) return answer(502, { error: "off" });
    raw = await r.text();
    await caches.default.put(key, new Response(raw, { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {});
  }
  let file;
  try { file = JSON.parse(await openIds(env, raw)); } catch (e) { return answer(502, { error: "off" }); }
  const own = file && file.members && Array.isArray(file.members[id]) ? file.members[id] : null;
  const roles = (own || (file && Array.isArray(file.everyone) ? file.everyone : [])).map(String).filter((r) => /^\d{17,20}$/.test(r));
  return answer(200, { roles });
}
// /api/members: who on our server starts with q, for the page's list under Made by
async function memberSearch(request, env) {
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  const q = oneLine(new URL(request.url).searchParams.get("q"), 33).toLowerCase();
  if (!q || q.length > 32) return answer(400, { error: "bad" });
  if (!env.DISCORD_BOT_TOKEN) return answer(503, { error: "off" });
  const key = cacheKey(`members/${encodeURIComponent(q)}`);
  const hit = await caches.default.match(key).catch(() => null);
  const kept = hit && (await hit.json().catch(() => null));
  if (kept) return answer(200, kept);
  // Only what isn't kept yet asks Discord, and only so often (the page waits for a pause in the typing)
  if (env.MEMBERS_LIMIT && !(await env.MEMBERS_LIMIT.limit({ key: user.id })).success) return answer(429, { error: "rate" });
  let found;
  try { found = await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/members/search?query=${encodeURIComponent(q)}&limit=8`); }
  catch (e) { console.error(`members: couldn't search for ${q}: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
  // 403: Ballkyrie isn't allowed to search (Server Members Intent, in the Discord Developer Portal → Bot)
  if (found === null) console.error("members: Discord turned the search down: turn on Ballkyrie's Server Members Intent");
  const members = (Array.isArray(found) ? found : []).filter((m) => m && m.user && !m.user.bot && /^\d{17,20}$/.test(m.user.id)).map((m) => {
    const u = m.user;
    return { id: u.id, name: makerName(m.nick || u.global_name || u.username) || makerName(u.username), user: String(u.username || ""), avatar: picOf(u, m) };
  }).filter((m) => m.name);
  const body = { members };
  if (found !== null) await caches.default.put(key, new Response(JSON.stringify(body), { headers: { "Cache-Control": "public, max-age=300" } })).catch(() => {});
  return answer(200, body);
}
// Made by in a post: the author, with each tagged maker as their @mention (which shows their name, and doesn't ping)
function madeBy(c) {
  const text = String(c.author || "");
  const tags = (Array.isArray(c.makers) ? c.makers : []).map((m) => ({ ...m, at: nameAt(text, m.name) })).filter((m) => m.at >= 0).sort((a, b) => a.at - b.at);
  let out = "", from = 0;
  for (const m of tags) {
    if (m.at < from) continue;
    out += mdSafe(text.slice(from, m.at)) + `<@${m.id}>`;
    from = m.at + m.name.length;
  }
  return out + mdSafe(text.slice(from));
}
// The makers it tags, or on a change, only the ones it tags newly: they get Map Maker
const newlyTagged = (c, was = null) => (Array.isArray(c.makers) ? c.makers : []).map((m) => m.id)
  .filter((id) => !(was && Array.isArray(was.makers) && was.makers.some((m) => m.id === id)));
// And the ones to ping in its post as it's published or changed (undone and redone too), marked broken or fixed,
// archived, or deleted: every maker it tags, as it is now, whoever sent it and whoever changed it included
const toPing = (c) => [...new Set((Array.isArray(c.makers) ? c.makers : []).map((m) => m.id).filter((id) => /^\d{17,20}$/.test(id || "")))];
// The line under the box of every post about a course (see courseCard): every maker in its Made by, as Made by says them, the ones it tags as their
// @mention, which pings them ("Course Maker: @A", "Course Makers: Spiz & @B"). Makers who aren't tagged (not on our
// Discord, say) are named too, so the line has them all, and with nobody entered it's "Course Maker: Anonymous". The DMs
// to a course's sender (mine) go without it.
const makersLine = (c) => {
  const many = String(c.author || "").split(/\s*(?:,\s*&|,|&)\s*/).filter((s) => s.trim()).length > 1;
  return `Course Maker${many ? "s" : ""}: ${madeBy(c) || "Anonymous"}`;
};
/* A post about a course: published, changed, undone, redone, marked broken or fixed, archived, or deleted. It's made of
   Discord's own components (IS_COMPONENTS_V2) rather than an embed, as only those can have the line with its makers under
   the box and still ping them (user, 2026-12-30). e is what an embed would have, and the box looks like one, without the
   time, which Discord shows by Ballkyrie's name. With a url, its title can't have an emoji, a flag say, as Discord
   doesn't make a link of that. Its short fields (inline) are a line each, as components can't be side by side. With a
   url, there's a button to it at the bottom.
   All its text can only be CARD_TEXT letters, addresses included, and a post like this can't have content or embeds, nor
   go back to having them. DMs have no such line, so they're still embeds. */
const CARD = 1 << 15, CARD_TEXT = 4000;
const BOX = 17, TEXT = 10, ROW = 1; // the kinds of components it has, besides the button
const textPart = (content) => ({ type: TEXT, content });
function courseCard(c, { title, url, color, description, fields = [] }) {
  const rows = [];
  for (const { name, value, inline } of fields) {
    const text = inline ? `**${name}:** ${value}` : `**${name}**\n${value}`, last = rows.at(-1);
    if (inline && last && last.inline) last.text += `\n${text}`; else rows.push({ text, inline });
  }
  return {
    flags: CARD,
    allowed_mentions: { parse: [], users: toPing(c) },
    components: [
      { type: BOX, accent_color: color, components: [`### ${url ? `[${title}](${url})` : title}`, ...(description ? [description] : []), ...rows.map((x) => x.text)].map(textPart) },
      textPart(makersLine(c)),
      ...(url ? [{ type: ROW, components: [{ type: 2, style: 5, label: "Open course", url }] }] : []),
    ],
  };
}
const cardText = (parts) => (parts || []).reduce((n, x) => n + (x.content || "").length + cardText(x.components), 0);
const roleLine = (role) => (/^\d{17,20}$/.test(role || "") ? `<@&${role}>` : "");
// With room for the role's line, which goes in as it's posted
const cardFits = (card) => cardText(card.components) + roleLine("0".repeat(20)).length <= CARD_TEXT;
/* The same post, pinging everyone with a role too, in a line at the very top, over the box (user, 2027-01-02):
   NEW_COURSE_ROLE for a new course, and the course's own for anything that happens to it after that (see postUpdate). There's
   no role for every course's changes: it'd be pinged too often. Members pick the ones they want. Without the role (the test
   copy), it's the post as it is. Ballkyrie needs Mention @everyone, @here, and All Roles in the channel, or the role open for
   anyone to mention, or else Discord shows its name and pings nobody. */
const pingRole = (card, role) => (roleLine(role) ? { ...card, allowed_mentions: { ...card.allowed_mentions, roles: [role] },
  components: [textPart(roleLine(role)), ...card.components] } : card);
const isRoleLine = (x) => x.type === TEXT && /^<@&\d+>$/.test(x.content || "");
// Course n's own role on our Discord ("16 🇮🇹 …", see the game repo's course-discord.mjs) → its ID, or "" without one, or
// when Discord doesn't say
const courseRole = async (env, n) => ((await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/roles`).catch((e) => {
  console.error(`course ${n}: couldn't see its role, so it isn't pinged: ${(e && e.message) || e}`);
  return null;
})) || []).find((r) => isCourseRole(r, n))?.id || "";
const isCourseRole = (r, n) => Number((/^(\d+)\s/.exec(r.name) || [])[1]) === n;
// Posts what happened to course c in COURSE_EDITS_CHANNEL. course.yml deletes the role of one that's deleted completely
// soon after, and Discord would show it as @deleted-role then, so it's taken out again once it's pinged. An archived one's stays.
async function postUpdate(env, c, card) {
  const channel = editsChannel(env), what = `course ${c.id}`;
  if (!channel || !env.DISCORD_BOT_TOKEN) return;
  const post = pingRole(card, await courseRole(env, c.n)), kept = isPurged(c) ? card : post;
  const [sent] = await Promise.all([sendIn(env, channel, post, what), inLog(env, channel) && logCopy(env, kept, what)]);
  if (sent && kept !== post) await changeOn(env, "PATCH", `/channels/${channel}/messages/${sent.id}`, { flags: CARD, components: kept.components, allowed_mentions: { parse: [] } }, `${what}'s post`);
}
// Whoever sent it, as its posts name them: their @name if they tagged themselves as a maker, or else Anonymous, so a
// maker who left themselves out of Made by isn't named on Discord either. The posts get c with its sender as
// "discord", from the private data (see "Private data"), which the saved line never has.
const isTagged = (c, id) => !!id && Array.isArray(c.makers) && c.makers.some((m) => m && m.id === id);
const senderTagged = (c) => isTagged(c, c.discord);
// What lets user change course c (its line, sender from senderIn) → "sender", "maker" (tagged in its Made by), "admin",
// or "" when they can't. Discord is asked about admins right then, so taking the role away takes this away too, and
// so does taking the tag off. Archiving and deleting are only for its sender and admins (see deleteCourse, and restoreCourse for who can restore it).
const editorOf = async (env, user, c, sender) => (sender === user.id ? "sender" : isTagged(c, user.id) ? "maker" : (await isAdmin(env, user)) ? "admin" : "");
/* A tagged maker can add makers, and change their own name or take themselves out, but only a course's sender and admins
   (a WIP course's owner) can rename or take out anyone else (user, 2026-12-28; their boxes in Made by can't be pressed). takenOut: who a change to a course (was →
   now, each { author, makers }) would take out besides user, by name: everyone it tagged, by their ID and name, and every name
   without a tag, which can be tagged now (it's still there, then). */
const foldName = (s) => String(s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
function takenOut(was, now, user) {
  const tagged = (c) => (Array.isArray(c.makers) ? c.makers : []).filter((m) => m && m.name);
  const had = tagged(was), have = tagged(now), said = foldName(now.author);
  // The names without a tag: the author, less the tagged ones, split as the page does (splitMakers)
  let rest = String(was.author || "");
  for (const m of had) { const at = nameAt(rest, m.name); if (at >= 0) rest = `${rest.slice(0, at)},${rest.slice(at + m.name.length)}`; }
  const names = rest.split(/\s*,\s*(?:&(?=\s|,|$)\s*)?|\s+&(?=\s|,|$)\s*/).map((n) => n.trim()).filter((n) => /[\p{L}\p{N}]/u.test(n) && foldName(n) !== "anonymous");
  return [...had.filter((m) => m.id !== user.id && !have.some((x) => x.id === m.id && foldName(x.name) === foldName(m.name))).map((m) => m.name),
    ...names.filter((n) => nameAt(said, foldName(n)) < 0)];
}
// Whether takenOut stops user, who can change the course as as (see editorOf): a tagged maker who isn't an admin too
const keepsMakers = async (env, user, as) => as === "maker" && !(await isAdmin(env, user));
// Them as the data branch, which anyone can read, names them: only an admin by name (see "Private data")
const namedAs = (user, as) => (as === "admin" ? user : { ...user, name: as === "maker" ? "one of its makers" : "its sender" });
const senderOf = (c) => (senderTagged(c) ? `<@${c.discord}>` : "Anonymous");
// Who did something to it (changed, archived, or deleted it): its sender as senderOf names them, or someone else
const byWho = (c, user, admin) => (user.id === c.discord ? senderOf(c) : `<@${user.id}>${admin ? " (admin)" : ""}`);
// Each map a course can be on (Skirmish's, the deathmatch maps, played in Team Deathmatch, and the Practice Range: OverPy's
// mapKw keys), with its flag on the boards and its name in English, which the export's map line gets. The page and
// tools/course.py have the same list.
const MAP_FLAGS = {
  aatlis: ["🇲🇦", "Aatlis"], antarcticPeninsula: ["🇦🇶", "Antarctic Peninsula"], blackForest: ["🇩🇪", "Black Forest"],
  blackForestWinter: ["🇩🇪", "Black Forest Winter"], blizzWorld: ["🇺🇸", "Blizzard World"],
  busan: ["🇰🇷", "Busan"], castillo: ["🇲🇽", "Castillo"],
  chateauGuillard: ["🇫🇷", "Château Guillard"], chateauGuillardHalloween: ["🇫🇷", "Château Guillard Halloween"],
  circuitRoyal: ["🇲🇨", "Circuit Royal"], colosseo: ["🇮🇹", "Colosseo"], dorado: ["🇲🇽", "Dorado"],
  ecopointAntarctica: ["🇦🇶", "Ecopoint: Antarctica"], ecopointAntarcticaWinter: ["🇦🇶", "Ecopoint: Antarctica Winter"],
  eichenwalde: ["🇩🇪", "Eichenwalde"], eichenwaldeHalloween: ["🇩🇪", "Eichenwalde Halloween"],
  esperanca: ["🇵🇹", "Esperança"], grimsvotn: ["🇮🇸", "Grímsvötn"], hanamura: ["🇯🇵", "Hanamura"],
  hanamuraWinter: ["🇯🇵", "Hanamura Winter"], hanaoka: ["🇯🇵", "Hanaoka"], havana: ["🇨🇺", "Havana"],
  hollywood: ["🇺🇸", "Hollywood"], hollywoodHalloween: ["🇺🇸", "Hollywood Halloween"],
  horizonLunarColony: ["🌙", "Horizon Lunar Colony"], ilios: ["🇬🇷", "Ilios"],
  iliosLighthouse: ["🇬🇷", "Ilios Lighthouse"], iliosRuins: ["🇬🇷", "Ilios Ruins"], iliosWell: ["🇬🇷", "Ilios Well"],
  junkertown: ["🇦🇺", "Junkertown"], kanezaka: ["🇯🇵", "Kanezaka"], kingsRow: ["🇬🇧", "King's Row"],
  kingsRowWinter: ["🇬🇧", "King's Row Winter"], lijiangControlCenter: ["🇨🇳", "Lijiang Control Center"],
  lijiangControlCenterLny: ["🇨🇳", "Lijiang Control Center Lunar New Year"], lijiangGarden: ["🇨🇳", "Lijiang Garden"],
  lijiangGardenLny: ["🇨🇳", "Lijiang Garden Lunar New Year"], lijiangNightMarket: ["🇨🇳", "Lijiang Night Market"],
  lijiangNightMarketLny: ["🇨🇳", "Lijiang Night Market Lunar New Year"], lijiangTower: ["🇨🇳", "Lijiang Tower"],
  lijiangTowerLny: ["🇨🇳", "Lijiang Tower Lunar New Year"], malevento: ["🇮🇹", "Malevento"],
  midtown: ["🇺🇸", "Midtown"],
  necropolis: ["🇪🇬", "Necropolis"], neonJunction: ["🇯🇵", "Neon Junction"], nepal: ["🇳🇵", "Nepal"],
  nepalSanctum: ["🇳🇵", "Nepal Sanctum"], nepalShrine: ["🇳🇵", "Nepal Shrine"], nepalVillage: ["🇳🇵", "Nepal Village"],
  newJunkCity: ["🇦🇺", "New Junk City"], newQueenStreet: ["🇨🇦", "New Queen Street"], numbani: ["🇳🇬", "Numbani"],
  oasis: ["🇮🇶", "Oasis"], oasisCityCenter: ["🇮🇶", "Oasis City Center"], oasisGardens: ["🇮🇶", "Oasis Gardens"],
  oasisUniversity: ["🇮🇶", "Oasis University"], paraiso: ["🇧🇷", "Paraíso"], paris: ["🇫🇷", "Paris"],
  petra: ["🇯🇴", "Petra"], practiceRange: ["🎯", "Practice Range"], rialto: ["🇮🇹", "Rialto"], route66: ["🇺🇸", "Route 66"],
  runasapi: ["🇵🇪", "Runasapi"], samoa: ["🇼🇸", "Samoa"], shambaliMonastery: ["🇳🇵", "Shambali Monastery"],
  suravasa: ["🇮🇳", "Suravasa"], templeOfAnubis: ["🇪🇬", "Temple of Anubis"], throneOfAnubis: ["🇪🇬", "Throne of Anubis"],
  volskaya: ["🇷🇺", "Volskaya Industries"], watchpointGibraltar: ["🇬🇮", "Watchpoint: Gibraltar"],
  workshopChamber: ["🛠️", "Workshop Chamber"], workshopExpanse: ["🛠️", "Workshop Expanse"],
  workshopExpanseNight: ["🛠️", "Workshop Expanse Night"], workshopGreenScreen: ["🛠️", "Workshop Green Screen"],
  workshopIsland: ["🛠️", "Workshop Island"], workshopIslandNight: ["🛠️", "Workshop Island Night"],
};
const SLUG_OK = /^\d{1,3}-[\p{L}\p{N}_][\p{L}\p{N}_-]{0,60}$/u;
// A folder name for a course's name, like the game's importer (course-maker/import.js slug)
const courseSlug = (n, name) => `${n}-${String(name).toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "course"}`;
// The in-game top 10 of a course whose files aren't added yet: an empty one, as tools/course.py writes it
const boardStub = (slug) => `#!mainFile "../src/courses/${slug}/${slug}.opy"\n\nrule "Leaderboard":\n    @Condition isEditorOn == false\n    lb = []\n    assistedLb = []\n`;

function loadList(raw) {
  let data;
  try { data = raw === null ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  if (!Array.isArray(data.courses)) data.courses = [];
  if (!Number.isInteger(data.lastId)) data.lastId = Math.max(0, ...data.courses.map((c) => Number(c && c.id) || 0));
  return data;
}
// One course a line, like runs.json
const dumpList = (data) => `{\n  "lastId": ${data.lastId},\n  "courses": [${data.courses.length ? "\n" + data.courses.map((c) => "    " + JSON.stringify(c)).join(",\n") + "\n  " : ""}]\n}\n`;
const listOf = (files) => { try { return loadList(files && files[COURSES_FILE] != null ? files[COURSES_FILE] : null); } catch (e) { return loadList(null); } };
const isApproved = (c) => !!c && c.status === "approved" && Number.isInteger(c.n) && SLUG_OK.test(c.slug || "") && !!MAP_FLAGS[c.map];
// A deleted one, which stays on the list as retired (see "Deleting a course"), unless an admin deleted it completely
const isRetired = (c) => !!c && c.status === "deleted" && !c.purged && Number.isInteger(c.n) && SLUG_OK.test(c.slug || "") && !!MAP_FLAGS[c.map];
// One an admin deleted completely, which is on no list at all
const isPurged = (c) => !!c && c.status === "deleted" && !!c.purged && Number.isInteger(c.n);
// Nor is one a moderator or admin hid, until an admin puts it back (see "Hiding a course")
const isHidden = (c) => !!c && c.status === "hidden" && Number.isInteger(c.n) && SLUG_OK.test(c.slug || "") && !!MAP_FLAGS[c.map];

// A course's in-game top 10: its line's file (Paraíso, 8, has a .json one), or else leaderboards/<slug>.opy
const boardOf = (c) => (typeof c.file === "string" && /^leaderboards\/[^/]+\.(opy|json)$/u.test(c.file) ? c.file : `leaderboards/${c.slug}.opy`);
/* The game data with every course in its course list ({ n, file, broken, remake, retired }), names, flags, and
   checkpoints and hints (info), from the course list (see "Courses"), and an empty board for one whose files aren't
   added yet, so it's on the courses list, takes runs, and counts for the ratings as soon as it's published, before
   course.yml has added its files. A course on Ballkour's engine is a remake; one with a Workshop code of its own
   (Paraíso, 8) isn't, and its broken is its code's. A deleted one stays too, with retired: true (see "Deleting a
   course"), and one deleted completely or hidden comes off, with its in-game top 10, as a cached copy from before still has it. */
function withList(d) {
  const lines = listOf(d.files).courses;
  d.courses = [];
  d.names = {};
  d.flags = {};
  d.info = {};
  for (const c of lines.filter((x) => isPurged(x) || isHidden(x))) if (SLUG_OK.test(c.slug || "")) delete d.files[boardOf(c)];
  for (const c of lines.filter((x) => isApproved(x) || isRetired(x)).sort((x, y) => x.n - y.n)) {
    const file = boardOf(c);
    d.courses.push({ n: c.n, file, broken: !!c.broken, remake: !c.code, ...(isRetired(c) ? { retired: true } : {}) });
    d.names[c.n] = c.name;
    d.flags[c.n] = MAP_FLAGS[c.map][0];
    if (typeof d.files[file] !== "string" && file.endsWith(".opy")) d.files[file] = boardStub(c.slug);
    // Its checkpoints and hints, from its export or its files (hinted only on the ones sent since it's counted, see
    // cleanExport)
    if (Number.isInteger(c.cps)) d.info[c.n] = { cps: c.cps, ...(Number.isInteger(c.hinted) ? { hinted: Math.min(c.hinted, c.cps) } : {}) };
  }
  return d;
}

/* The newest complete export in a log, cut down to its own lines, each with nothing but numbers past its kind, and the
   name, author, and map lines written from the form's fields → { text, cps, hints, shape } or null. The form sends the
   one course-maker/import.js latestExport made, the course maker's edits already played onto the course, so it's one export. */
const EXPORT_LINE = /\beditor export (\w+)\b ?(.*?)\s*$/;
const NUMBERS_ONLY = /^[-\d.eE ,()]*$/;
const HINT_LINE = /^\d{1,4} (?:start|points?|action|end)(?: [-\d.eE ,()]*)?$/;
function exportIn(lines) {
  let found = null, current = null;
  for (const line of lines) {
    const m = EXPORT_LINE.exec(line);
    if (!m) continue;
    if (m[1] === "start") current = [[m[1], m[2]]];
    else if (current && current.length === 1 && m[1] !== "course") current = null;
    else if (current) {
      current.push([m[1], m[2]]);
      if (m[1] === "end") { found = current; current = null; }
    }
  }
  return found;
}
async function cleanExport(log, { name, author, map }) {
  const lines = String(log).split(/\r?\n/);
  const block = exportIn(lines) || exportIn(lines.slice().reverse());
  if (!block) return null;
  const out = [], numbers = [];
  let cps = 0, hints = 0, last = false, team = 1;
  // The checkpoints with a whole hint recording (hinted), as the importers keep them (course-maker/import.js recordings):
  // a start with its number of points, that many points of 4 numbers each, then its end
  const recording = {}, hinted = new Set();
  for (const [kind, rest] of block) {
    if (!/^[a-z]{1,12}$/.test(kind)) return null;
    if (kind === "course") {
      out.push(`course -1 ${name}`, `author ${author}`, `map ${MAP_FLAGS[map][1]}`);
      continue;
    }
    if (kind === "author" || kind === "map") continue;
    // The game mode's name only picks its settings key (skirmish, tdm on a deathmatch map, or the Practice Range's own)
    if (kind === "mode") { if (/^[\p{L}\p{M}\p{N} '’()-]{1,40}$/u.test(rest)) out.push(`mode ${rest}`); continue; }
    // A hint line the importers don't read is left out, as they leave it out. A points line has <time> <location> for
    // each of its points; builds before 2026-12-21's log one a line, as point lines
    if (kind === "hint" && !HINT_LINE.test(rest)) continue;
    if (kind !== "hint" && !NUMBERS_ONLY.test(rest)) return null;
    if (kind === "cp") cps++;
    if (kind === "hint" && / start\b/.test(rest)) hints++;
    if (kind === "hint") {
      const [, cp, step, values] = /^(\d+) (\w+) ?(.*)$/.exec(rest);
      const nums = values.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) || [], r = recording[cp];
      if (step === "start") recording[cp] = { count: Number(nums[0]), points: 0 };
      else if (r && step === "point" && nums.length === 4) r.points++;
      else if (r && step === "points" && nums.length && nums.length % 4 === 0) r.points += nums.length / 4;
      else if (r && (step === "point" || step === "points")) delete recording[cp];
      else if (r && step === "end") {
        if (r.points === r.count && r.count >= 2) hinted.add(cp);
        delete recording[cp];
      }
    }
    if (kind === "last") last = true;
    if (kind === "team") team = Number(rest) === 2 ? 2 : 1;
    out.push(rest ? `${kind} ${rest}` : kind);
    numbers.push(out[out.length - 1]);
  }
  if (!cps || !last) return null;
  const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const text = out.map((l) => `editor export ${l}`).join("\n") + "\n";
  return { text, cps, hints, ...(team === 2 ? { team } : {}), hinted: hinted.size, shape: (await hex(numbers.join("\n"))).slice(0, 32), hash: (await hex(text)).slice(0, 32) };
}
// Free text on one line: control characters out, spaces squeezed, at most max characters
const oneLine = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
// Why a course changed, with the line breaks it was typed with (user, 2026-12-30: a list of changes came out as one long
// line): each line as oneLine has it, and at most one blank line in a row. The page's is scWhyLines.
const whyLines = (v, max) => String(v ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").split("\n").map((l) => oneLine(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);

/* ---------- Comments in the course data ----------
   A layout's course data (course-maker/import.js courseData) can have comments its maker typed in. Its export has only
   numbers, so the text with the comments is kept in the private repo (see "Private data"), just as it's
   written, in course-data/<its course's sender>-<its export's hash>.txt: a layout that's undone or redone has its own
   again, and the same layout sent by someone else doesn't get them. An empty one means its comments were taken out.
   It's never compiled: the form reads it back only where it's still the export's layout (scOwnStart in index.html).
     POST /api/courses/submit and /api/courses/edit take it as "notes" ("" for none any more; left out, what's kept
     stays). It's saved before the course is, so when it can't be, nothing is ({ error: "notes" }).
     GET /api/courses/data?id=<course id>   → { ok, export (its layout's hash), log (that export), notes, steps (what
     its last change, and its last undo, did to its layout, see stepLayouts) }, or just { ok } for a layout with neither an export nor a base, for whoever can change the course, or { error }: login, gone, mine, rate, or off */
// The export of the layout a course has now. Ballkour's first courses (1–15) have none for the layout they were made
// with ("export" is only a new one's), so their lines have it as "base", for its Edit form to show: nothing builds
// from it, as course.yml puts that layout back from original/ in its folder.
const layoutHash = (c) => c.export || c.base || "";
const MAX_NOTES = 900 * 1024; // bytes: GitHub's API hands over files up to 1 MB
const HASH_OK = /^[0-9a-f]{32}$/;
const notesFile = (sender, hash) => `course-data/${sender || "nobody"}-${hash}.txt`;
// The notes in a request → text ("" for none), or null when it has none to save
const cleanNotes = (v) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : null);
// → { ok, same: whether that's what was kept already }
async function saveNotes(env, sender, hash, notes, what) {
  if (!HASH_OK.test(hash || "") || utf8.encode(notes).length > MAX_NOTES) return { ok: false };
  const saved = await editData(env, notesFile(sender, hash), (raw) => ({ text: raw || "" }), (d) => d.text, (d) => {
    if (d.text === notes) return { skip: true };
    d.text = notes;
    return { message: `chore: ${notes ? "keep" : "take out"} the comments in the course data of ${what}` };
  }, privateWhere(env));
  return { ok: !saved.error, same: !!saved.skip };
}
/* What the last change to course c did to its layout, and what a redo would do to it, for its Edit form to say (see
   renderScLast in index.html), from the exports before and after: { undo, redo }, each { at (the step's), and what
   layoutChanges gives }, left out when that step left the layout alone, or it can't be told. log: c's own export. */
async function stepLayouts(env, headers, c, log) {
  const out = {};
  await Promise.all(["undo", "redo"].map(async (how) => {
    const step = (Array.isArray(c[how]) ? c[how] : []).at(-1);
    if (!step || !Array.isArray(step.changed) || !step.changed.includes("layout")) return;
    const hash = layoutHash(putKept({ ...c }, step.changed, step.was));
    if (!HASH_OK.test(hash)) return;
    try {
      const { raw } = await readData(env, headers, `${EXPORTS_DIR}/${hash}.txt`);
      const changes = how === "undo" ? layoutChanges(raw, log) : layoutChanges(log, raw);
      if (changes) out[how] = { at: step.at, ...changes };
    } catch (e) { console.error(`course ${c.id}: couldn't tell what its ${how} step did to its layout: ${(e && e.message) || e}`); }
  }));
  return out;
}
/* Where its lobby was before that change, or would be after that redo, and where it is now, as lobbyOf has them, for the
   form to say it as the change's post does: { undo, redo }, each { at (the step's), then, now, moved (for a step with a
   new layout, see lobbyMoved) }, left out when that step changed neither. log: c's own export. */
async function stepLobbies(env, c, log) {
  const out = {}, own = lobbyIn(log);
  await Promise.all(["undo", "redo"].map(async (how) => {
    const step = (Array.isArray(c[how]) ? c[how] : []).at(-1);
    if (!step || !Array.isArray(step.changed) || !["layout", "lobby"].some((k) => step.changed.includes(k))) return;
    const x = putKept({ ...c }, step.changed, step.was);
    const then = layoutHash(x) === layoutHash(c) ? { ...x, layoutLobby: own } : await withLayoutLobby(env, x);
    const now = { ...c, layoutLobby: own }, moved = step.changed.includes("layout") ? lobbyMoved(then, now) : null;
    out[how] = { at: step.at, then: lobbyOf(then), now: lobbyOf(now), ...(moved === null ? {} : { moved }) };
  }));
  return out;
}
async function courseDataOf(request, env) {
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (env.MEMBERS_LIMIT && !(await env.MEMBERS_LIMIT.limit({ key: `course-data:${user.id}` })).success) return answer(429, { error: "rate" });
  const id = new URL(request.url).searchParams.get("id") || "";
  try {
    const headers = await runsApi(env);
    const [list, priv] = await Promise.all([readData(env, headers, COURSES_FILE), privateCourses(env, true)]);
    const c = loadList(list.raw).courses.find((x) => x && x.id === id);
    if (!isApproved(c)) return answer(404, { error: "gone" });
    const sender = senderIn(priv, c);
    if (!(await editorOf(env, user, c, sender))) return answer(403, { error: "mine" });
    const hash = layoutHash(c);
    if (!HASH_OK.test(hash)) return answer(200, { ok: true });
    const [ex, notes] = await Promise.all([readData(env, headers, `${EXPORTS_DIR}/${hash}.txt`), readData(env, headers, notesFile(sender, hash), privateWhere(env))]);
    return answer(200, { ok: true, export: hash, log: ex.raw || "", notes: notes.raw || "", steps: await stepLayouts(env, headers, c, ex.raw), lobbies: await stepLobbies(env, c, ex.raw) });
  } catch (e) { console.error(`course data: ${e.message}`); return answer(502, { error: "off" }); }
}

/* ---------- A course's details, for anyone ----------
   Get code's Copy details, on every course there's a code for, signed in or not (user, 2026-12-30): what the page makes
   the same text from as the Edit form's Copy details (courseDetails in index.html). GET /data/details/<n>.json →
   { name, author, makers, map, difficulty, description, video, lobby (left out when it's the layout's), hintTexts, log
   (its layout's export), notes (its course data with its makers' comments, left out when it has none, see above) }. The
   comments are for everyone since 2026-12-30 (user: a published course's have no reason to be private), as the form says
   where they're typed. The rest is on the game repo's data branch already, where anyone can read it. null for a course
   that isn't on the list (a hidden or deleted one too), or with no layout kept. Its line and its layout are read
   together, so they're always of the same version. */
const DETAILS_TTL = 60;
const DETAILS_KEYS = ["name", "author", "makers", "map", "difficulty", "description", "video", "lobby", "hintTexts"];
async function buildDetails(env, n) {
  const headers = await runsApi(env);
  const c = loadList((await readData(env, headers, COURSES_FILE)).raw).courses.find((x) => isApproved(x) && x.n === n);
  const hash = c ? layoutHash(c) : "";
  if (!HASH_OK.test(hash)) return "null";
  const [{ raw }, notes] = await Promise.all([readData(env, headers, `${EXPORTS_DIR}/${hash}.txt`),
    privateCourses(env).then((priv) => readData(env, headers, notesFile(senderIn(priv, c), hash), privateWhere(env)))]);
  if (!raw) return "null";
  return JSON.stringify({ ...Object.fromEntries(DETAILS_KEYS.filter((k) => c[k]).map((k) => [k, c[k]])), log: raw, ...(notes.raw ? { notes: notes.raw } : {}) });
}
const detailsJson = (env, ctx, n) => cached(`details-${n}-${dataBranch(env)}`, DETAILS_TTL, ctx, () => buildDetails(env, n));

/* ---------- WIP courses ----------
   Courses people are still making, saved from Make a course to come back to. Only whoever saved one first (its owner) and
   the makers it tags (see readMakers) can see, open, or save it, not even admins; only its owner can delete it, and a
   tag taken off takes that away. A deleted one can be restored for WIP_DAYS days (user, 2027-01-01), by its owner and the
   makers it tags: see "deleted" below. For anyone else it's "gone", the same as one that was never there. Someone it newly tags
   gets a DM from Ballkyrie (user, 2026-12-29), as a ping in a channel would show everyone there's a course coming.
   So does whoever saves a new one, and each save after that
   sends its owner and the makers it tags what changed, whoever saved it included (user, 2026-12-29, see wipEditPost),
   with why if they said (user, 2026-12-29). Why is only in the DM, and isn't saved.
   Each has a private link too (/courses/wip/<its key>, see wipKey), for its makers to share: whoever has it can see the course as it
   was last saved and make its code to play, signed in or not, but not change it. Its owner can give it a new link, and the
   old one stops working (user, 2026-12-29). They're in the private repo (see
   "Private data"):
     wip-courses.json   { "courses": [{ id, v (its version, one more each save), owner and ownerName, name, map, author,
                        makers: [{ id, name }], cps (0 for one that's only been started: what's picked of its map, team,
                        and makers, with nothing built yet), hints, and objects (how many: a number, and [[what the
                        page calls it ("ed.objGoalOrb"), how many]], left out before 2026-12-29), lobby (where its text
                        has its lobby, null for the usual one, left out before 2026-12-29, see wipLobbies), at, by and byName (who
                        saved it last), file, told: [the Discord IDs of
                        who got the DM, so a tag taken off and put back doesn't send another], links: how many new links
                        it was given (left out for none), undo and redo: [wipStep] (the versions Undo and Redo go to, the
                        nearest one last, up to WIP_STEPS each, left out for none), did: { at, by, byName } (who saved
                        this version and when, after an undo or a redo, as at and by are that one's) }],
                        "deleted": [the same, and deletedAt] }, one a line. Deleting one moves its line there and keeps its
                        texts, so it comes back whole: its versions for Undo and its private link too, which doesn't work
                        meanwhile. After WIP_DAYS days nobody can restore it, and the daily cron takes out its texts and
                        its line (clearWips). Only the last WIP_DELETED_MAX someone deleted are kept, as GitHub's API only
                        reads the list up to 1 MB. One that's published isn't kept: it's a course now.
     wip-courses/<owner's Discord ID>/<file>.txt   its details as text, as Make a course has them, never compiled here
   Each save is a new file, and its line then names that one, so a save never half happens and two at once can't mix. The
   file before it stays for Undo, and is deleted once no step names it (it's still in the repo's history).
   Undo and Redo (user, 2026-12-29) are for whoever can save it, and work like a published course's (see "Undoing a
   change"), but with no reason needed: they swap its line's fields and its text for the version before, or the one that
   was undone, which its owner and makers get a DM about too. A new save clears what could be redone, and one that changes
   nothing isn't a step.
     GET  /api/wip-courses           → { courses: [wipLine], deleted }, newest first: theirs, and the ones that tag them.
                             deleted: the ones that can be restored, last deleted first, each with gone: { at, until }, left out
                             for none. It comes with courses everywhere below too.
     GET  /api/wip-courses?id=<id>   → { course, text }
     GET  /api/wip-courses?id=<id>&steps=1 → { v, undo, redo }: what the last change did, and what a redo would do, each
                             { at (when it was saved, or undone), was (for undo) or next (for redo): the version that one goes
                             to (wipFacts), same, changes } (see wipCompared), left out for none
     GET  /api/wip-courses?key=<key> → { course: wipShown, text }, for anyone: from its private link
     POST /api/wip-courses   { action: "save", id and v (the one it was opened as; left out for a new one), over: true (over
                             a newer one too), why (why it changed, up to WIP_WHY_MAX characters, never needed, and
                             left out for a new one), name, map, author, makers, cps, hints, objects, text } → { course, courses }
                             { action: "compare", and the rest as for a save, but why } (what that save would change, for the
                             page to show before it: nothing's saved) → { course (as it is now), next (wipFacts), same, changes }
                             { action: "undo" or "redo", id, v, why } → { course, courses, text (that version's) }
                             { action: "link", id } (a new private link) → { courses }
                             { action: "delete", id, v (once it's published: only if nobody saved it since) } → { courses }
                             { action: "delete", ids: [up to MAX_WIP] } (several at once) → { courses }. All of them or none, but
                             one that's gone already doesn't stop the rest.
                             { action: "restore", id } (a deleted one) → { courses }
     or { error }: login, gone, mine (only its owner can delete it or give it a new link), changed (with course: someone saved it since v),
     makers (with names: someone tagged would take these other makers out, see takenOut), step (nothing to undo or redo),
     full (MAX_WIP, its owner's when restoring), big, rate, bad, or off */
const WIP_FILE = "wip-courses.json";
const MAX_WIP = 50; // that one person owns
const WIP_DAYS = 90; // that a deleted one can be restored for. index.html has it too.
const WIP_DELETED_MAX = 100; // kept for each owner, the last ones they deleted
const WIP_NAME_MAX = 60;
const WIP_STEPS = 10; // back, and as many forward. Each is about 300 bytes on the list, which GitHub's API reads up to 1 MB of.
const WIP_WHY_MAX = 2000; // index.html has it too. It fits in a DM whole, with a \ on every letter (see mdSafe).
// The end of a course's private link: its id and a code for it only this Worker can make, so a link can't be guessed. It's
// worked out, not saved, so every course has one, and it stays the same until its owner asks for a new one (links).
const WIP_KEY = /^([0-9a-f]{12})[A-Za-z0-9_-]{16}$/;
async function wipKey(env, { id, links }) {
  const { mac } = await refKeysOf(env);
  return id + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", mac, utf8.encode(`wip link ${id} ${links || 0}`)))).slice(0, 16);
}
const wipPath = (owner, file) => `wip-courses/${owner}/${file}.txt`;
const maySeeWip = (c, user) => c.owner === user.id || isTagged(c, user.id);
function loadWip(raw) {
  let data;
  try { data = raw === null || raw === undefined ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  for (const k of ["courses", "deleted"]) data[k] = Array.isArray(data[k]) ? data[k].filter((c) => c && typeof c === "object") : [];
  return data;
}
const dumpWip = (data) => `{\n${["courses", "deleted"].map((k) => `  "${k}": [${data[k].length ? "\n" + data[k].map((c) => "    " + JSON.stringify(c)).join(",\n") + "\n  " : ""}]`).join(",\n")}\n}\n`;
// When a deleted one can't be restored any more, and whether it still can
const wipUntil = (c) => new Date(Date.parse(c.deletedAt) + WIP_DAYS * 864e5);
const canRestore = (c, now = Date.now()) => wipUntil(c) > now;
/* Moves lines (all owner's) to the deleted ones → the texts of the ones there's no more room for (see WIP_DELETED_MAX),
   which leave the list */
function binWips(data, lines, owner) {
  const at = stamp(), theirs = [...data.deleted.filter((c) => c.owner === owner), ...lines.map((c) => ({ ...c, deletedAt: at }))];
  const out = theirs.slice(0, -WIP_DELETED_MAX);
  data.courses = data.courses.filter((c) => !lines.includes(c));
  data.deleted = [...data.deleted.filter((c) => c.owner !== owner), ...theirs.slice(-WIP_DELETED_MAX)];
  return out.flatMap((c) => wipLeft(c, null));
}
// Kept for a minute to answer with, and for longer (see stored) only to tell openWipText where a text likely is
const putWip = (text) => Promise.all([[false, 60], [true, STALE_FOR]].map(([stale, keep]) =>
  caches.default.put(cacheKey("wip-courses", stale), new Response(text, { headers: { "Cache-Control": `public, max-age=${keep}` } })))).catch(() => {});
// The list, from here when it's at most a minute old, as the page asks for it each time it opens (fresh: from GitHub)
async function readWip(env, fresh = false, headers = null) {
  const hit = fresh ? null : await caches.default.match(cacheKey("wip-courses")).catch(() => null);
  if (hit) return loadWip(await hit.text());
  const { raw } = await readData(env, headers || await runsApi(env), WIP_FILE, privateWhere(env));
  const data = loadWip(raw);
  await putWip(dumpWip(data));
  return data;
}
/* One of them with its text, as they are on GitHub now → { c, raw }, or null when find (the list → its line, only if
   whoever asks may see it) has none. GitHub is slow to answer, so its text is asked for along with the list, from where
   the last list kept here says it is. Whether it's shown, and which text is its newest, still only goes by the list as
   it is now: a text from somewhere else is thrown away, and the right one is asked for. lost: raw is null for a text
   that can't be read, rather than failing. */
async function openWipText(env, find, lost = false) {
  const headers = await runsApi(env), where = { ...privateWhere(env), asIs: true };
  const read = (path) => readData(env, headers, path, where).then((x) => x.raw);
  let likely = "", early = null;
  try {
    const had = await stored("wip-courses"), c = had && (await find(loadWip(had)));
    if (c) { likely = wipPath(c.owner, c.file); early = read(likely).catch(() => null); }
  } catch (e) { /* it's only a head start */ }
  const c = await find(await readWip(env, true, headers));
  if (!c) return null;
  const path = wipPath(c.owner, c.file);
  const raw = (path === likely ? await early : null) ?? (await read(path).catch((e) => { if (!lost) throw e; console.error(`WIP course ${c.id}: couldn't read its text: ${(e && e.message) || e}`); return null; }));
  if (raw === null && !lost) throw new Error(`${c.file} isn't there`);
  return { c, raw };
}
// One of its versions' texts, or null when it isn't there
const wipTextOf = async (env, headers, owner, file) => (await readData(env, headers, wipPath(owner, file), { ...privateWhere(env), asIs: true })).raw;
/* Its version as it is on its line c, for Undo or Redo to go back to: the line's own fields and its text's file, with at,
   by, and byName: when it was saved and by whom. One that was undone also has undone: when that was. */
const WIP_KEEPS = ["name", "map", "author", "makers", "cps", "hints", "objects", "lobby", "file"];
const wipStep = (c) => ({ ...Object.fromEntries(WIP_KEEPS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])), ...wipSavedBy(c) });
const wipSavedBy = (c) => { const { at, by, byName } = c.did || c; return { at, by, byName }; };
const wipSteps = (c, how) => (Array.isArray(c && c[how]) ? c[how] : []);
// Every text its line names, and the ones a change to it (was → now, null for deleted) leaves unnamed
const wipFiles = (c) => (c ? [c.file, ...["undo", "redo"].flatMap((how) => wipSteps(c, how).map((s) => s.file))] : []);
const wipLeft = (was, now) => { const kept = new Set(wipFiles(now)); return [...new Set(wipFiles(was))].filter((f) => f && !kept.has(f)); };
// A version's own fields, for the page to say what changed between two (see scWipLog in index.html). Its tagged makers
// are only their names there.
const wipFacts = (c) => ({ name: c.name, map: c.map, author: c.author, makers: (Array.isArray(c.makers) ? c.makers : []).map((m) => m.name), cps: c.cps, ...(Number.isInteger(c.hints) ? { hints: c.hints } : {}) });
// What's different from one text to another → { same (they're the same), changes (textChanges, or null when they're the
// same, or one of them can't be read) }
function wipCompared(was, now) {
  if (was === null || now === null || was === now) return { same: was !== null && was === now, changes: null };
  try { return { same: false, changes: textChanges(was, now) }; } catch (e) { console.error(`WIP courses: couldn't compare two texts: ${(e && e.message) || e}`); return { same: false, changes: null }; }
}
// What its last change did, and what a redo would do → { v, undo, redo } (see "WIP courses"), or null when find has none
async function wipStepLogs(env, find) {
  const headers = await runsApi(env), c = find(await readWip(env, true, headers));
  if (!c) return null;
  const [undo, redo] = ["undo", "redo"].map((how) => wipSteps(c, how).at(-1) || null);
  if (!undo && !redo) return { v: c.v };
  const [now, before, after] = await Promise.all([c, undo, redo].map((x) => (x ? wipTextOf(env, headers, c.owner, x.file) : null)));
  return {
    v: c.v,
    ...(undo ? { undo: { at: wipSavedBy(c).at, was: wipFacts(undo), ...wipCompared(before, now) } } : {}),
    ...(redo ? { redo: { at: redo.undone, next: wipFacts(redo), ...wipCompared(now, after) } } : {}),
  };
}
async function editWip(env, edit) {
  const saved = await editData(env, WIP_FILE, loadWip, dumpWip, edit, privateWhere(env));
  if (saved.text) await putWip(saved.text);
  return saved;
}
// One as user's page gets it. from (its owner), by (who saved it last), and with (the others it tags) are people:
// { id, name, avatar }, whose IDs go out as refs, like everyone's (see "Discord IDs stay here"). from and by are null
// when that's user.
const wipLine = (c, user, pics = new Map()) => {
  const who = (id, name) => ({ id, name, avatar: pics.get(id) || "" });
  return {
    id: c.id, v: c.v, name: c.name, map: c.map, cps: c.cps, at: c.at, mine: c.owner === user.id,
    from: c.owner === user.id ? null : who(c.owner, c.ownerName), by: c.by === user.id ? null : who(c.by, c.byName),
    with: (Array.isArray(c.makers) ? c.makers : []).filter((m) => m.id !== c.owner && m.id !== user.id).map((m) => who(m.id, m.name)),
    author: c.author, makers: (Array.isArray(c.makers) ? c.makers : []).map((m) => who(m.id, m.name)),
    ...(Number.isInteger(c.hints) && Array.isArray(c.objects) ? { hints: c.hints, objects: c.objects } : {}),
    ...(c.lobby ? { lobby: c.lobby } : {}),
    // Whether there's anything to undo or redo
    ...Object.fromEntries(["undo", "redo"].filter((how) => wipSteps(c, how).length).map((how) => [how, true])),
  };
};
// Their pictures on Discord. The players list has whoever's on a board or tagged in a published course. Discord is asked
// about anyone else, a few at a time, and the answer is kept for an hour.
const WIP_PICS = 8;
async function wipPics(env, courses, user) {
  const ids = new Set(courses.flatMap((c) => [c.owner, c.by, ...(Array.isArray(c.makers) ? c.makers : []).map((m) => m.id)]));
  ids.delete(user.id);
  const pics = new Map();
  if (!ids.size) return pics;
  let players = {};
  try { players = JSON.parse(await latestCopy(env, "players")) || {}; } catch (e) { /* asked below */ }
  let left = env.DISCORD_BOT_TOKEN ? WIP_PICS : 0;
  await Promise.all([...ids].map(async (id) => {
    if (players[id]) return pics.set(id, players[id].avatar || "");
    const key = cacheKey(`wip-pic/${id}`), hit = await caches.default.match(key).catch(() => null);
    if (hit) return pics.set(id, await hit.text());
    if (left-- <= 0) return;
    try {
      const member = await memberOf(env, id, 60), pic = (member && member.avatar) || "";
      pics.set(id, pic);
      await caches.default.put(key, new Response(pic, { headers: { "Cache-Control": "public, max-age=3600" } }));
    } catch (e) { console.error(`WIP courses: couldn't get ${id}'s picture: ${(e && e.message) || e}`); }
  }));
  return pics;
}
// Where a text has its lobby, or null for the usual one, and for a text that can't be read
function lobbyInText(text) {
  try { return savedLobby(text); } catch (e) { console.error(`WIP courses: couldn't read a lobby: ${(e && e.message) || e}`); return null; }
}
/* The lobbies of the ones saved before their line had it, a few at a time, from their texts → a Map by course ID. A
   text's file never changes, so each is only read once, and the answer is kept for a month. */
const WIP_LOBBIES = 5;
async function wipLobbies(env, courses) {
  const old = courses.filter((c) => c.lobby === undefined && c.cps), found = new Map();
  let left = WIP_LOBBIES;
  await Promise.all(old.map(async (c) => {
    try {
      const key = cacheKey(`wip-lobby/${c.file}`), hit = await caches.default.match(key).catch(() => null);
      if (hit) return found.set(c.id, await hit.json());
      if (left-- <= 0) return;
      const text = await wipTextOf(env, await runsApi(env), c.owner, c.file);
      if (text === null) return;
      const lobby = lobbyInText(text);
      found.set(c.id, lobby);
      await caches.default.put(key, new Response(JSON.stringify(lobby), { headers: { "Cache-Control": "public, max-age=2592000" } }));
    } catch (e) { console.error(`WIP course ${c.id}: couldn't get its lobby: ${(e && e.message) || e}`); }
  }));
  return found;
}
// → { courses, deleted } for user, as /api/wip-courses answers with them (see "WIP courses")
async function wipList(env, data, user) {
  const sorted = (list, k) => list.filter((c) => maySeeWip(c, user)).sort((a, b) => String(b[k]).localeCompare(String(a[k])));
  const theirs = sorted(data.courses, "at"), gone = sorted(data.deleted.filter((c) => canRestore(c)), "deletedAt");
  const [pics, lobbies] = await Promise.all([wipPics(env, [...theirs, ...gone], user), wipLobbies(env, [...theirs, ...gone])]);
  const line = (c) => wipLine(lobbies.has(c.id) ? { ...c, lobby: lobbies.get(c.id) } : c, user, pics);
  return {
    courses: await Promise.all(theirs.map(async (c) => ({ ...line(c), key: await wipKey(env, c) }))),
    ...(gone.length ? { deleted: gone.map((c) => ({ ...line(c), gone: { at: c.deletedAt, until: wipUntil(c).toISOString() } })) } : {}),
  };
}
/* What a private link shows of one: its name, map, and makers as its Made by has them, so someone who left themselves out
   of it isn't named here either. id is only there for its owner and makers, to open it for changes. Its details go out
   whole, with the makers' comments in them (user, 2026-12-29), unlike a published course's (see "Comments in the course
   data"). */
async function wipShown(env, c, user) {
  const pics = await wipPics(env, [{ ...c, owner: "", by: "" }], { id: "" });
  return {
    name: c.name, map: c.map, cps: c.cps, at: c.at, author: c.author,
    makers: (Array.isArray(c.makers) ? c.makers : []).map((m) => ({ id: m.id, name: m.name, avatar: pics.get(m.id) || "" })),
    ...(user && maySeeWip(c, user) ? { id: c.id } : {}),
  };
}
async function wipByLink(request, env, key) {
  const m = WIP_KEY.exec(key);
  if (!m) return answer(404, { error: "gone" });
  if (env.MEMBERS_LIMIT && !(await env.MEMBERS_LIMIT.limit({ key: `wip-link:${request.headers.get("CF-Connecting-IP") || ""}` })).success) return answer(429, { error: "rate" });
  const user = await readSession(request, env);
  // From GitHub each time, not the list from here, which can be a minute old: a link that was replaced stops working right away
  const got = await openWipText(env, async (data) => { const c = data.courses.find((x) => x.id === m[1]); return c && key === (await wipKey(env, c)) ? c : null; });
  return got ? answer(200, { course: await wipShown(env, got.c, user), text: got.raw }) : answer(404, { error: "gone" });
}
// The DM to someone who was just tagged in one, or (mine) to whoever just saved it as a new one
function wipPost(c, user, link, site, mine = false) {
  const [flag, map] = MAP_FLAGS[c.map] || ["", ""];
  return {
    embeds: [{
      title: `${mine ? "New WIP course" : "You're tagged in a WIP course"}: ${flag ? `${flag} ` : ""}${titleSafe(c.name)}`,
      url: link,
      color: GREEN,
      description: `${mine ? "It's saved, and nobody else can see it but the makers you tag and whoever has its private link." : "You can open it, change it, and save your changes."} It's under **WIP courses**, at the top of **Make a course** on [ballkour.com](${site}/make-course), once you're signed in with Discord. You'll get a message here each time it changes, with what's different.`,
      fields: [
        ...(mine ? [] : [{ name: "Tagged by", value: `<@${user.id}>`, inline: true }]),
        { name: "Made by", value: madeBy(c), inline: true },
        ...(map ? [{ name: "Map", value: map, inline: true }] : []),
      ],
      timestamp: new Date().toISOString(),
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open course", url: link }] }],
  };
}
// Lines as a field's value, as many as fit in most letters, then how many more there are
function cutLines(lines, most) {
  const said = [];
  let left = most - 20; // for "…and 1,000 more"
  for (const l of lines) {
    if (l.length + 1 > left) break;
    said.push(l);
    left -= l.length + 1;
  }
  const more = lines.length - said.length;
  return [...said, ...(more ? [said.length ? `…and ${more.toLocaleString("en")} more` : `${more.toLocaleString("en")} change${more === 1 ? "" : "s"}`] : [])].join("\n");
}
// A change, git-style, for a post or a DM: "- before" and "+ after" in a block that Discord colors, a side that's empty left
// out. It's as it's typed, as nothing in there needs escaping, but nothing in it can end the block.
const inDiff = (text) => `\`\`\`diff\n${text.replace(/`{3}/g, "'''")}\n\`\`\``;
const diffSides = (x, y) => [...(x ? [`- ${x}`] : []), ...(y ? [`+ ${y}`] : [])];
const shortened = (v, n = 200) => { const said = [...String(v)]; return said.length > n ? `${said.slice(0, n).join("").trimEnd()}…` : said.join(""); };
const mapShown = (c) => (MAP_FLAGS[c.map] ? MAP_FLAGS[c.map].join(" ") : "");
// Its makers' names, with an "@" on each it tags, as mentions don't work in there
const makersShown = (c) => (c.makers || []).reduce((text, m) => { const at = nameAt(text, m.name); return at < 0 ? text : `${text.slice(0, at)}@${text.slice(at)}`; }, String(c.author || ""));
// Two lists of text hints → the lines that are different, by checkpoint
function hintSides(was, now) {
  const [a, b] = [was, now].map((hints) => new Map(hints.map((h) => [h.cp, `CP ${h.cp}: ${shortened(String(h.text).replace(/\s+/g, " "))}`])));
  return [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y).flatMap((cp) => (a.get(cp) === b.get(cp) ? [] : diffSides(a.get(cp), b.get(cp))));
}
/* What a save changed in one, a field each, git-style like the Edit form's last change on the page (see renderScLast in
   index.html): "- before" and "+ after", which Discord colors, a side that's empty left out. was and now are its lines
   on the list, and texts its two texts ([before, after], or null when the one before couldn't be read). most: how long a
   field's list can get. In the order the Edit form has them (SC_LAST_ORDER in index.html). [] when nothing did, comments
   included. */
function wipFields(was, now, texts, most) {
  const list = (name, lines) => (lines.length ? [{ name, value: inDiff(cutLines(lines, most)), inline: false }] : []);
  const count = (k, what) => (Number.isInteger(was[k]) && Number.isInteger(now[k]) && was[k] !== now[k] ? diffSides(...[was[k], now[k]].map((n) => `${n} ${what}${n === 1 ? "" : "s"}`)) : []);
  const same = texts && texts[0] === texts[1], log = texts && !same ? textChanges(...texts) : null;
  const pair = (name, k, show = shortened) => (log && log[k] ? list(name, diffSides(...log[k].map((v) => show(v)))) : []);
  return [
    ...(was.name !== now.name ? list(EDIT_LABELS.name, diffSides(was.name, now.name)) : []),
    ...(madeBy(was) !== madeBy(now) ? list(EDIT_LABELS.author, diffSides(makersShown(was), makersShown(now))) : []),
    ...(was.map !== now.map ? list(EDIT_LABELS.map, diffSides(mapShown(was), mapShown(now))) : []),
    ...pair("Mode", "mode", (v) => shortened(v || "The map's own")),
    ...pair(EDIT_LABELS.lobby, "lobby", (l) => lobbyShown({ layoutLobby: l })),
    ...(log ? log.settings.map(settingInWords).flatMap(([name, x, y]) => list(name, diffSides(x, y))) : []),
    ...list("Checkpoints", [...count("cps", "checkpoint"), ...(log ? cpsInWords(log.cps) : [])]),
    ...list("Hints", [...count("hints", "hint"), ...(log ? hintsInWords(log.hints) : [])]),
    ...(log && log.hintTexts ? list(EDIT_LABELS.hintTexts, hintSides(...log.hintTexts)) : []),
    ...pair(EDIT_LABELS.difficulty, "difficulty", difficultyName),
    ...pair(EDIT_LABELS.description, "description"),
    ...pair(EDIT_LABELS.video, "video"),
    ...(log && log.notes ? list("Comments", ["-", "+"].flatMap((sign, i) => log.notes[i].map((n) => `${sign} ${shortened(n)}`))) : []),
    ...(log || same ? [] : [{ name: "Layout", value: "It couldn't be compared with the save before this one.", inline: false }]),
  ];
}
// The DM to its owner and makers after a save, with why it changed quoted at the top when they said, like the other
// posts (see editWhy). null when it changed nothing and they didn't say why: a why on its own still goes out, say one
// they forgot to give with the save before. how: "undo" or "redo" for one of those, which says so.
function wipEditPost(was, now, texts, user, link, why = "", how = "") {
  const [flag] = MAP_FLAGS[now.map] || [""];
  let embed = null;
  // Shorter lists when it's more than Discord takes
  for (const most of [1000, 500, 200, 60]) {
    const fields = wipFields(was, now, texts, most);
    if (!fields.length && !why) return null;
    embed = {
      title: `WIP course ${{ undo: "change undone", redo: "change redone" }[how] || "changed"}: ${flag ? `${flag} ` : ""}${titleSafe(now.name)}`,
      url: link,
      color: BLUE,
      ...(why ? { description: `**Why**\n>>> ${mdSafe(why)}` } : {}),
      fields: [...fields, { name: { undo: "Undone by", redo: "Redone by" }[how] || "Changed by", value: `<@${user.id}>`, inline: true }],
      timestamp: new Date().toISOString(),
    };
    if (embedFits(embed)) break;
  }
  return { embeds: [embed], components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open course", url: link }] }] };
}
// Tells these people what a save changed. The text before it is still on the branch then.
async function tellWipEdit(env, to, was, now, text, user, link, why, how = "") {
  let before = null;
  try { before = (await readData(env, await runsApi(env), wipPath(was.owner, was.file), { ...privateWhere(env), asIs: true })).raw; } catch (e) { console.error(`WIP course ${now.id}: couldn't read its text before: ${(e && e.message) || e}`); }
  const post = wipEditPost(was, now, before === null ? null : [before, text], user, link, why, how);
  if (post) await Promise.all(to.map((id) => tellPlayer(env, id, post, `WIP course ${now.id}`)));
}
// How many hints and objects it has, as the page counted them → { hints, objects }, or {} when that isn't what came
function wipCounts({ hints, objects }) {
  const ok = (n) => Number.isInteger(n) && n >= 0 && n < 100000;
  return ok(hints) && Array.isArray(objects) && objects.length <= 20 && objects.every((o) => Array.isArray(o) && o.length === 2 && /^ed\.obj[A-Za-z]{1,30}$/.test(o[0]) && ok(o[1])) ? { hints, objects } : {};
}
// Its texts come off the branch once nothing names them: one after another, as each is a commit
async function dropWipFiles(env, owner, files) {
  const headers = await runsApi(env), where = { ...privateWhere(env), asIs: true };
  const there = await Promise.all(files.map(async (file) => {
    const path = wipPath(owner, file);
    return { path, sha: (await readData(env, headers, path, where).catch((e) => { console.error(`WIP courses: ${file}: ${(e && e.message) || e}`); return {}; })).sha };
  }));
  for (const { path, sha } of there) {
    if (!sha) continue;
    const r = await fetch(`https://api.github.com/repos/${where.repo}/contents/${path}`, {
      method: "DELETE",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "chore: take out a WIP course's old text", sha, branch: where.branch }),
      signal: AbortSignal.timeout(8000),
    }).catch((e) => ({ ok: false, status: (e && e.message) || e }));
    if (!r.ok) console.error(`WIP courses: couldn't take out ${path.split("/").pop()}: GitHub said ${r.status}`);
  }
}
// The same for several courses at once, in one commit: with their versions for Undo that can be hundreds of files,
// more than one request to the Worker can take out one by one. Only the ones that are there, as GitHub refuses it all for
// one that isn't.
async function dropWipFilesAtOnce(env, owner, files) {
  const headers = await runsApi(env), { repo, branch } = privateWhere(env), [account, name] = repo.split("/");
  for (let attempt = 0; ; attempt++) {
    const { repository } = await graphql(headers, `query($owner: String!, $repo: String!, $ref: String!, $at: String!) {
      repository(owner: $owner, name: $repo) { ref(qualifiedName: $ref) { target { oid } } object(expression: $at) { ... on Tree { entries { name } } } } }`,
    { owner: account, repo: name, ref: `refs/heads/${branch}`, at: `${branch}:wip-courses/${owner}` });
    const there = new Set(((repository.object && repository.object.entries) || []).map((e) => e.name));
    const deletions = files.map((file) => wipPath(owner, file)).filter((path) => there.has(path.split("/").pop())).map((path) => ({ path }));
    if (!deletions.length) return;
    try {
      await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
        input: {
          branch: { repositoryNameWithOwner: repo, branchName: branch },
          expectedHeadOid: repository.ref.target.oid,
          message: { headline: "chore: take out deleted WIP courses' texts" },
          fileChanges: { deletions },
        },
      });
      return;
    } catch (e) {
      // Something else was saved in between (see renameAll)
      if (!/expect/i.test(e.message) || attempt >= 2) throw e;
    }
  }
}
// From the daily cron: takes out the deleted ones nobody can restore any more, their texts first, so one whose texts
// couldn't be taken out is tried again the next day
async function clearWips(env, now) {
  const old = (await readWip(env, true)).deleted.filter((c) => !canRestore(c, now));
  const done = new Set();
  for (const owner of new Set(old.map((c) => c.owner))) {
    const theirs = old.filter((c) => c.owner === owner);
    try {
      await dropWipFilesAtOnce(env, owner, theirs.flatMap((c) => wipLeft(c, null)));
      theirs.forEach((c) => done.add(c.id));
    } catch (e) { console.error(`WIP courses: couldn't take out ${theirs.length} deleted courses' texts: ${(e && e.message) || e}`); }
  }
  if (!done.size) return;
  await editWip(env, (data) => {
    const kept = data.deleted.filter((c) => canRestore(c, now) || !done.has(c.id)), n = data.deleted.length - kept.length;
    data.deleted = kept;
    return n ? { message: `chore: clear out ${n} WIP course${n === 1 ? "" : "s"} deleted over ${WIP_DAYS} days ago`, data } : { skip: true };
  });
}
async function wipCourses(request, env, ctx) {
  if (request.method !== "GET" && request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const off = (e) => { console.error(`WIP courses: ${(e && e.message) || e}`); return answer(502, { error: "off" }); };
  const key = request.method === "GET" ? url.searchParams.get("key") : null;
  if (key !== null) try { return await wipByLink(request, env, key); } catch (e) { return off(e); }
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  const drop = (owner, files) => files.length && ctx.waitUntil(dropWipFiles(env, owner, files).catch((e) => console.error(`WIP courses: couldn't take out ${files.join(", ")}: ${(e && e.message) || e}`)));

  if (request.method === "GET") {
    const id = url.searchParams.get("id");
    if (id === null) {
      try { return answer(200, await wipList(env, await readWip(env), user)); } catch (e) { return off(e); }
    }
    if (env.MEMBERS_LIMIT && !(await env.MEMBERS_LIMIT.limit({ key: `wip:${user.id}` })).success) return answer(429, { error: "rate" });
    const theirs = (data) => data.courses.find((x) => x.id === id && maySeeWip(x, user));
    try {
      if (url.searchParams.has("steps")) {
        const steps = await wipStepLogs(env, theirs);
        return steps ? answer(200, steps) : answer(404, { error: "gone" });
      }
      const got = await openWipText(env, theirs);
      return got ? answer(200, { course: wipLine(got.c, user), text: got.raw }) : answer(404, { error: "gone" });
    } catch (e) { return off(e); }
  }

  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 2 * MAX_NOTES + 8192 ? JSON.parse(raw) : { action: "big" };
  } catch (e) { body = null; }
  // Comparing saves nothing, so it only counts as much as opening one
  const comparing = !!body && body.action === "compare", limit = comparing ? env.MEMBERS_LIMIT : env.SUBMIT_LIMIT;
  if (limit && !(await limit.limit({ key: `wip:${user.id}` })).success) return answer(429, { error: "rate" });
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  if (body.action === "big") return answer(400, { error: "big" });
  // Someone blocked can still take one out. Saving one can DM the makers it tags.
  if (body.action !== "delete" && !comparing && (await isBlocked(env, user))) return answer(403, { error: "blocked" });
  const id = body.id === undefined || body.id === null ? "" : String(body.id);

  if (body.action === "delete" && body.ids !== undefined) {
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
    if (!ids.length || ids.length > MAX_WIP || ids.some((x) => typeof x !== "string")) return answer(400, { error: "bad" });
    let gone = [], left = [];
    const saved = await editWip(env, (data) => {
      gone = data.courses.filter((c) => ids.includes(c.id) && maySeeWip(c, user));
      if (!gone.length) return { error: "gone", status: 404 };
      if (gone.some((c) => c.owner !== user.id)) return { error: "mine", status: 403 };
      left = binWips(data, gone, user.id);
      return { message: gone.length === 1 ? `chore: delete the WIP course ${gone[0].name}` : `chore: delete ${gone.length} WIP courses`, data };
    });
    if (saved.error) return answer(saved.status, { error: saved.error });
    if (left.length) ctx.waitUntil(dropWipFilesAtOnce(env, user.id, left).catch((e) => console.error(`WIP courses: couldn't take out ${left.length} deleted texts: ${(e && e.message) || e}`)));
    return answer(200, await wipList(env, saved.data, user));
  }

  if (body.action === "delete") {
    // With v, it's published, so it's gone for good
    let left = [];
    const saved = await editWip(env, (data) => {
      const c = data.courses.find((x) => x.id === id);
      if (!c || !maySeeWip(c, user)) return { error: "gone", status: 404 };
      if (c.owner !== user.id) return { error: "mine", status: 403 };
      if (body.v !== undefined && c.v !== body.v) return { error: "changed", status: 409 };
      if (body.v === undefined) left = binWips(data, [c], user.id);
      else {
        left = wipLeft(c, null);
        data.courses = data.courses.filter((x) => x !== c);
      }
      return { message: `chore: delete the WIP course ${c.name}`, data };
    });
    if (saved.error) return answer(saved.status, { error: saved.error });
    drop(user.id, left);
    return answer(200, await wipList(env, saved.data, user));
  }

  if (body.action === "restore") {
    const saved = await editWip(env, (data) => {
      const c = data.deleted.find((x) => x.id === id);
      if (!c || !maySeeWip(c, user) || !canRestore(c)) return { error: "gone", status: 404 };
      if (data.courses.filter((x) => x.owner === c.owner).length >= MAX_WIP) return { error: "full", status: 409 };
      const { deletedAt, ...line } = c;
      data.deleted = data.deleted.filter((x) => x !== c);
      data.courses.push(line);
      return { message: `chore: restore the WIP course ${c.name}`, data };
    });
    return saved.error ? answer(saved.status, { error: saved.error }) : answer(200, await wipList(env, saved.data, user));
  }

  if (body.action === "link") {
    const saved = await editWip(env, (data) => {
      const c = data.courses.find((x) => x.id === id);
      if (!c || !maySeeWip(c, user)) return { error: "gone", status: 404 };
      if (c.owner !== user.id) return { error: "mine", status: 403 };
      c.links = (c.links || 0) + 1;
      return { message: `chore: give the WIP course ${c.name} a new link`, data };
    });
    return saved.error ? answer(saved.status, { error: saved.error }) : answer(200, await wipList(env, saved.data, user));
  }

  if (body.action === "undo" || body.action === "redo") {
    const how = body.action, other = how === "undo" ? "redo" : "undo";
    // Whether it can be, asked again as it is → { c, step } or the error
    const stepIn = (data) => {
      const c = data.courses.find((x) => x.id === id);
      if (!c || !maySeeWip(c, user)) return { error: "gone", status: 404 };
      if (c.v !== body.v) return { error: "changed", status: 409, course: wipLine(c, user) };
      const step = wipSteps(c, how).at(-1);
      if (!step) return { error: "step", status: 409 };
      const names = c.owner === user.id ? [] : takenOut(c, step, user);
      return names.length ? { error: "makers", status: 403, names } : { c, step };
    };
    const no = ({ status, ...said }) => answer(status, said);
    let text;
    try {
      const headers = await runsApi(env), first = stepIn(await readWip(env, true, headers));
      if (first.error) return no(first);
      text = await wipTextOf(env, headers, first.c.owner, first.step.file);
    } catch (e) { return off(e); }
    if (text === null) return answer(409, { error: "step" });
    let before = null, line = null;
    const saved = await editWip(env, (data) => {
      const { c, step, ...refused } = stepIn(data);
      if (!c) return refused;
      before = c;
      const kept = Object.fromEntries(Object.entries(c).filter(([k]) => !WIP_KEEPS.includes(k) && !["undo", "redo", "did"].includes(k)));
      const left = wipSteps(c, how).slice(0, -1), at = stamp();
      line = {
        ...kept, ...Object.fromEntries(WIP_KEEPS.filter((k) => step[k] !== undefined).map((k) => [k, step[k]])),
        v: c.v + 1, at, by: user.id, byName: user.name, did: wipSavedBy(step),
        ...(left.length ? { [how]: left } : {}),
        [other]: [...wipSteps(c, other), { ...wipStep(c), ...(how === "undo" ? { undone: at } : {}) }].slice(-WIP_STEPS),
      };
      data.courses[data.courses.indexOf(c)] = line;
      return { message: `chore: ${how} a change to the WIP course ${line.name}`, data };
    });
    if (saved.error) { const { data, text: none, ...said } = saved; return no(said); }
    const link = `${url.origin}/courses/wip/${await wipKey(env, line)}`, to = [...new Set([line.owner, user.id, ...line.makers.map((m) => m.id)])];
    ctx.waitUntil(tellWipEdit(env, to, before, line, text, user, link, whyLines(body.why, WIP_WHY_MAX), how).catch((e) => console.error(`WIP course ${line.id}: couldn't say what changed: ${(e && e.message) || e}`)).then(() => drop(line.owner, wipLeft(before, line))));
    return answer(200, { course: wipLine(line, user), ...(await wipList(env, saved.data, user)), text });
  }

  if (body.action !== "save" && !comparing) return answer(400, { error: "bad" });
  const text = cleanNotes(body.text), name = oneLine(body.name, WIP_NAME_MAX);
  if (!text || !name || !/^\{/.test(text) || !/"(?:courseDataVersion|ballkourCourse)"/.test(text)) return answer(400, { error: "bad" });
  if (utf8.encode(text).length > MAX_NOTES) return answer(400, { error: "big" });
  // Whether it can be saved, asked again as it is
  const refused = (data) => {
    if (!id) return data.courses.filter((c) => c.owner === user.id).length >= MAX_WIP ? { error: "full", status: 409 } : null;
    const c = data.courses.find((x) => x.id === id);
    if (!c || !maySeeWip(c, user)) return { error: "gone", status: 404 };
    return body.over !== true && c.v !== body.v ? { error: "changed", status: 409, course: wipLine(c, user) } : null;
  };
  const no = (r) => answer(r.status, { error: r.error, ...(r.course ? { course: r.course } : {}), ...(r.names ? { names: r.names } : {}) });
  let was, had = null; // had: its text as it is now, or null when it couldn't be read
  try {
    const got = id ? await openWipText(env, (data) => data.courses.find((x) => x.id === id && maySeeWip(x, user)), true) : null;
    const first = id || !comparing ? refused(got ? { courses: [got.c] } : id ? { courses: [] } : await readWip(env, true)) : { error: "gone", status: 404 };
    if (first) return no(first);
    if (got) { was = got.c; had = got.raw; } else was = null;
  } catch (e) { return off(e); }
  const { makers, author } = await readMakers(env, oneLine(body.author, 101), body.makers, (was && was.makers) || []);
  const lost = was && was.owner !== user.id ? takenOut(was, { author, makers }, user) : [];
  if (lost.length) return answer(403, { error: "makers", names: lost });
  if (comparing) return answer(200, { course: wipLine(was, user), next: wipFacts({ ...body, name, map: Object.hasOwn(MAP_FLAGS, String(body.map)) ? String(body.map) : "", author, makers, cps: Number.isInteger(body.cps) ? body.cps : 0 }), ...wipCompared(had, text) });
  const random = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const owner = was ? was.owner : user.id, file = random();
  const put = await editData(env, wipPath(owner, file), () => ({}), () => text, () => ({ message: `chore: save the WIP course ${name}` }), { ...privateWhere(env), asIs: true });
  if (put.error) return answer(put.status, { error: put.error });
  let line = null, before = null, tagged = [];
  const saved = await editWip(env, (data) => {
    const r = refused(data);
    if (r) return r;
    const c = data.courses.find((x) => id && x.id === id), names = c && c.owner !== user.id ? takenOut(c, { author, makers }, user) : [];
    if (names.length) return { error: "makers", status: 403, names };
    before = c || null;
    const told = (c && c.told) || [], knew = new Set([owner, user.id, ...told, ...((c && c.makers) || []).map((m) => m.id)]);
    tagged = makers.map((m) => m.id).filter((x) => !knew.has(x));
    line = {
      id: c ? c.id : random(), v: c ? c.v + 1 : 1, owner, ownerName: owner === user.id ? user.name : c.ownerName, name,
      map: Object.hasOwn(MAP_FLAGS, String(body.map)) ? String(body.map) : "", author, makers,
      cps: Number.isInteger(body.cps) && body.cps >= 0 && body.cps < 10000 ? body.cps : 0, ...wipCounts(body), lobby: lobbyInText(text), at: stamp(), by: user.id, byName: user.name, file,
      ...(told.length || tagged.length ? { told: [...told, ...tagged] } : {}),
      ...(c && c.links ? { links: c.links } : {}),
    };
    // The version before is what Undo goes back to, unless this one's the same
    const same = c && c.file === was.file && had === text && JSON.stringify(wipFacts(c)) === JSON.stringify(wipFacts(line));
    if (same) Object.assign(line, { did: wipSavedBy(c) }, ...["undo", "redo"].map((k) => c[k] && { [k]: c[k] }));
    else if (c) line.undo = [...wipSteps(c, "undo"), wipStep(c)].slice(-WIP_STEPS);
    if (c) data.courses[data.courses.indexOf(c)] = line; else data.courses.push(line);
    return { message: `chore: list the WIP course ${name}`, data };
  });
  if (saved.error) { drop(owner, [file]); return no(saved); }
  const link = `${url.origin}/courses/wip/${await wipKey(env, line)}`;
  if (before) {
    // Whoever was just tagged gets the DM that says so instead
    const to = [...new Set([owner, user.id, ...makers.map((m) => m.id)])].filter((x) => !tagged.includes(x));
    ctx.waitUntil(tellWipEdit(env, to, before, line, text, user, link, whyLines(body.why, WIP_WHY_MAX)).catch((e) => console.error(`WIP course ${line.id}: couldn't say what changed: ${(e && e.message) || e}`)).then(() => drop(owner, wipLeft(before, line))));
  } else ctx.waitUntil(tellPlayer(env, user.id, wipPost(line, user, link, url.origin, true), `WIP course ${line.id}`));
  if (tagged.length) {
    const post = wipPost(line, user, link, url.origin);
    ctx.waitUntil(Promise.all(tagged.map((to) => tellPlayer(env, to, post, `WIP course ${line.id}`))));
  }
  return answer(200, { course: wipLine(line, user), ...(await wipList(env, saved.data, user)) });
}

async function submitCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  const waitKey = `course-wait:${user.id}`;
  const waitUntil = env.PROFILES ? Number(await env.PROFILES.get(waitKey).catch(() => null)) || 0 : 0;
  if (waitUntil > Date.now()) return answer(429, { error: "wait", seconds: Math.ceil((waitUntil - Date.now()) / 1000) });

  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 2 * MAX_EXPORT + 8192 ? JSON.parse(raw) : null; // the export, and its course data with comments
  } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const name = oneLine(body.name, 26), map = String(body.map || "");
  const difficulty = String(body.difficulty || ""), description = oneLine(body.description, 201);
  const rawVideo = String(body.video ?? "").trim(), video = rawVideo ? cleanVideo(rawVideo) : "";
  const elements = Number(body.elements);
  const { makers, known, author } = await readMakers(env, oneLine(body.author, 101), body.makers);
  if (typeof body.log !== "string" || !body.log.trim() || body.log.length > MAX_EXPORT) return answer(400, { error: "log" });
  if (!COURSE_NAME_OK.test(name)) return answer(400, { error: "name" });
  if (!COURSE_TEXT_OK.test(author)) return answer(400, { error: "author" });
  if (!Object.hasOwn(MAP_FLAGS, map)) return answer(400, { error: "map" });
  if (!difficultyOk(difficulty)) return answer(400, { error: "difficulty" });
  if (description.length > 200) return answer(400, { error: "description" });
  if (rawVideo && !video) return answer(400, { error: "video" });
  // The page compiles it before it's sent (with the course maker's compiler), so a course too big to paste never waits
  if (Number.isInteger(elements) && elements > ELEMENT_LIMIT) return answer(400, { error: "big" });
  const ex = await cleanExport(body.log, { name, author, map });
  if (!ex) return answer(400, { error: "log" });
  const hintTexts = cleanHintTexts(body.hintTexts ?? [], ex.cps);
  if (!hintTexts) return answer(400, { error: "hintTexts" });

  const sentAt = stamp();
  let priv = null;
  // Whether it can go in (a course already, or one from before that was still waiting for a moderator, or too many
  // today), asked again as it's saved
  const refused = (data) => {
    // A deleted one's layout can be sent again, as a new course
    const same = data.courses.find((c) => c && c.shape === ex.shape && c.status !== "declined" && c.status !== "deleted");
    if (same) return { error: "same", status: 409, same };
    const today = data.courses.filter((c) => c && senderIn(priv, c) === user.id && String(c.sentAt || "").slice(0, 10) === sentAt.slice(0, 10)).length;
    return today >= MAX_A_DAY ? { error: "rate", status: 429 } : null;
  };
  const course = {
    id: "", status: "approved", name, author, ...(makers.length ? { makers } : {}), map, difficulty, ...(description ? { description } : {}), ...(video ? { video } : {}),
    sentAt, cps: ex.cps, hints: ex.hints, hinted: ex.hinted, ...(Number.isInteger(elements) && elements > 0 ? { elements } : {}),
    export: ex.hash, shape: ex.shape, ...(ex.team ? { team: ex.team } : {}), ...(hintTexts.length ? { hintTexts } : {}),
  };
  const { courses } = await gameInfo(env, ctx);
  // The export first, so the list never names one that isn't there (the same export sent again is already there). Who
  // sent what is read first too, for MAX_A_DAY: one that can't be saved there is never published (see "Private data").
  let headers, before;
  try {
    priv = await privateCourses(env, true);
    headers = await runsApi(env);
    before = refused(loadList((await readData(env, headers, COURSES_FILE)).raw));
  } catch (e) { console.error(`course: ${e.message}`); return answer(502, { error: "off" }); }
  if (before) return answer(before.status, { error: before.error, ...(before.same ? { status: before.same.status, n: before.same.n } : {}) });
  const notes = cleanNotes(body.notes);
  if (notes !== null && !(await saveNotes(env, user.id, ex.hash, notes, name)).ok) return answer(502, { error: "notes" });
  const path = `${EXPORTS_DIR}/${ex.hash}.txt`;
  const put = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ message: `chore(courses): add the export of ${name}, sent from ballkour.com`, content: base64(utf8.encode(ex.text)), branch: dataBranch(env) }),
    signal: AbortSignal.timeout(10000),
  }).catch((e) => ({ ok: false, status: String((e && e.message) || e), text: async () => "" }));
  if (!put.ok && put.status !== 422) { console.error(`course: couldn't save its export, GitHub said ${put.status} ${(await put.text()).slice(0, 200)}`); return answer(502, { error: "off" }); }

  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const no = refused(data);
    if (no) return no;
    // The next number after every course on the list (16 at the least)
    const n = Math.max(FIRST_NEW_N - 1, ...courses.map((c) => c.n), ...data.courses.filter((c) => c && Number.isInteger(c.n)).map((c) => c.n)) + 1;
    if (n > 999) return { error: "off", status: 503 };
    data.lastId += 1;
    // Its flag too, for Ballkyrie's leaderboard code, which has no list of the maps
    Object.assign(course, { id: String(data.lastId), n, slug: courseSlug(n, name), flag: MAP_FLAGS[map][0] });
    data.courses.push(course);
    return { message: `feat(courses): publish ${name} by ${author} (${MAP_FLAGS[map][1]}) as course ${n}, sent from ballkour.com` };
  });
  if (saved.error) return answer(saved.status, { error: saved.error, ...(saved.same ? { status: saved.same.status, n: saved.same.n } : {}) });
  const kept = await editPrivateCourses(env, (data) => {
    data.courses[course.id] = { sender: user.id };
    return { message: `chore: who sent course ${course.n}` };
  });
  if (kept.error) console.error(`course ${course.id}: published, but its sender (${user.id}) couldn't be kept in ${PRIVATE_REPO}, so only admins can change it: add them by hand`);
  if (env.PROFILES) ctx.waitUntil(env.PROFILES.put(waitKey, String(Date.now() + COURSE_WAIT * 1000), { expirationTtl: COURSE_WAIT }).catch(() => {}));
  await showList(env, saved.text, user).catch((e) => console.error(`course: couldn't update the cached copy: ${(e && e.message) || e}`));
  ctx.waitUntil(startCourseWorkflow(env, course));
  ctx.waitUntil(afterPublish(env, { ...course, discord: user.id }, url.origin, known).catch((e) => console.error(`course ${course.id}: couldn't post it or give Map Maker: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, course });
}

// The cached game data with the new courses.json (and so, through withList, a new course on the
// list), straight away, like showSaved. files: any others that go in it with them ({ path: text }).
async function showList(env, text, user, files = {}) {
  const copy = text && (await latestCopy(env, "game"));
  if (copy) {
    const d = JSON.parse(copy);
    d.files[COURSES_FILE] = text;
    Object.assign(d.files, files);
    await saveCopy(env, "game", 60, JSON.stringify(withBroken(withList(d))));
  }
  if (user) await showSaved(env, null, user);
}

// What a change can be to (see editCourse), in the order its post says them. layout is a new export, lobby where
// the lobby finder set its lobby, and hintTexts its text hints.
const EDIT_FIELDS = ["name", "author", "map", "layout", "lobby", "hintTexts", "difficulty", "description", "video"];
// The ones in the course's files, which course.yml writes again
const FILE_FIELDS = ["name", "author", "map", "layout", "lobby", "hintTexts"];
// Where the lobby finder (the game's src/engine/lobby-finder.opy) set a course's lobby, as the page reads it from the
// finder's log (course-maker/import.js latestLobby): { spot: [x, y, z], or null for the usual one above CP 0, angle (where
// it faces), tilt (how far down it looks) } → the same, to 2 decimals, or null when it isn't one. course.yml writes it
// into the course's checkpoints.opy (tools/course.py update, with tools/course_import.py write_lobby).
function cleanLobby(x) {
  if (!x || typeof x !== "object") return null;
  const num = (v, most) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= most ? Math.round(v * 100) / 100 : null);
  const spot = x.spot === null ? null : Array.isArray(x.spot) && x.spot.length === 3 ? x.spot.map((v) => num(v, 100000)) : undefined;
  const angle = num(x.angle, 360), tilt = num(x.tilt, 90);
  if (spot === undefined || (spot && spot.includes(null)) || angle === null || tilt === null) return null;
  return { spot, angle, tilt };
}
/* Text hints: its maker writes a hint for any of its checkpoints as it's submitted or in its Edit form, which the game shows at the top of
   the screen while hints are on, for as long as a player is on that checkpoint (the game's Run: Load HUD). Its line
   keeps them, "hintTexts": [{ "cp", "text" }] by cp: the checkpoint it's on (0 the first, up to the one before the
   last, as a hint is for the jump from it), and its text (its lines, a space between words, without blank ones).
   With a new layout, the page moves each to the checkpoint in the same spot before it's sent (see scMoveHints in
   index.html); sent without them, a new layout keeps the ones it has checkpoints for. course.yml writes them into the
   course's hint-texts.opy (the game repo's tools/course.py hints_of, which checks them the same way, then breaks
   their lines at 70 characters, as a HUD text doesn't wrap). The same characters as a course's name (COURSE_TEXT_OK),
   so nothing in them can be read as OverPy, and line breaks. */
const HINT_TEXTS_MOST = 100;
const HINT_MOST = 200; // characters, its line breaks counted
const HINT_WORD = 30; // characters in one word, which the game never breaks, so it stays on the screen
const HINT_OK = /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,:;!?'’&()+/-]+$/u;
// A hint's text as it's kept: each line's words a space apart, with no blank lines
const hintTextOf = (v) => String(v ?? "").replace(/\r\n?/g, "\n").split("\n")
  .map((l) => l.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
const hintOk = (text) => !!text && text.length <= HINT_MOST && HINT_OK.test(text.replace(/\n/g, " ")) && text.split(/\s+/).every((w) => w.length <= HINT_WORD);
// A form's text hints, for a course with cps checkpoints before its last (or not known: its files check them) → the
// same, by checkpoint, or null when one isn't a hint it can have (on a checkpoint it hasn't, a second on one, or a
// text it can't have)
function cleanHintTexts(x, cps) {
  if (!Array.isArray(x) || x.length > HINT_TEXTS_MOST) return null;
  const most = Number.isInteger(cps) ? cps : 999, out = [];
  for (const h of x) {
    const cp = h && h.cp, text = hintTextOf(h && h.text);
    if (!Number.isInteger(cp) || cp < 0 || cp >= most || out.some((o) => o.cp === cp) || !hintOk(text)) return null;
    out.push({ cp, text });
  }
  return out.sort((a, b) => a.cp - b.cp);
}
// Its text hints, to tell whether they changed
const hintsKey = (c) => JSON.stringify((c && Array.isArray(c.hintTexts) ? c.hintTexts : []).map((h) => [h.cp, h.text]));
async function editCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 2 * MAX_EXPORT + 8192 ? JSON.parse(raw) : null; // the export, and its course data with comments
  } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const id = String(body.id || "");
  if (!/^\d{1,9}$/.test(id)) return answer(400, { error: "bad" });
  const name = oneLine(body.name, 26), rawAuthor = oneLine(body.author, 101), map = String(body.map || "");
  const difficulty = String(body.difficulty || ""), description = oneLine(body.description, 201);
  const rawVideo = String(body.video ?? "").trim(), video = rawVideo ? cleanVideo(rawVideo) : "";
  const elements = Number(body.elements), reason = whyLines(body.reason, MAX_WHY + 1), archive = body.archive === true;
  const log = typeof body.log === "string" ? body.log : "";
  // Marked broken (true) or fixed (false) with the rest, or left as it is (see "Marking a course broken")
  const broken = typeof body.broken === "boolean" ? body.broken : null, brokenReason = oneLine(body.brokenReason, 301);
  if (brokenReason.length > 300) return answer(400, { error: "brokenReason" });
  if (log.length > MAX_EXPORT) return answer(400, { error: "log" });
  // A new lobby, on its own or with a new layout (whose export has its own lobby, which this goes over)
  const lobby = body.lobby === undefined || body.lobby === null ? null : cleanLobby(body.lobby);
  if (body.lobby !== undefined && body.lobby !== null && !lobby) return answer(400, { error: "bad" });
  if (!COURSE_NAME_OK.test(name)) return answer(400, { error: "name" });
  if (!Object.hasOwn(MAP_FLAGS, map)) return answer(400, { error: "map" });
  if (!difficultyOk(difficulty)) return answer(400, { error: "difficulty" });
  if (description.length > 200) return answer(400, { error: "description" });
  if (rawVideo && !video) return answer(400, { error: "video" });
  if (reason.length > MAX_WHY) return answer(400, { error: "reason" });
  if (log.trim() && Number.isInteger(elements) && elements > ELEMENT_LIMIT) return answer(400, { error: "big" });
  const author = oneLine(rawAuthor.replace(/@/g, ""), 101) || "Anonymous";
  if (!COURSE_TEXT_OK.test(author)) return answer(400, { error: "author" });
  const ex = log.trim() ? await cleanExport(log, { name, author, map }) : null;
  if (log.trim() && !ex) return answer(400, { error: "log" });

  let headers, list, priv;
  try {
    headers = await runsApi(env);
    list = loadList((await readData(env, headers, COURSES_FILE)).raw).courses;
    priv = await privateCourses(env, true);
  } catch (e) { console.error(`course edit: ${e.message}`); return answer(502, { error: "off" }); }
  const before = list.find((c) => c && c.id === id);
  if (!isApproved(before)) return answer(404, { error: "gone" });
  // Theirs, or they're tagged as one of its makers, or an admin
  const sender = senderIn(priv, before), as = await editorOf(env, user, before, sender);
  if (!as) return answer(403, { error: "mine" });
  const admin = as === "admin", who = namedAs(user, as);
  // Its text hints, as the form has them (on the new layout's checkpoints, with one), or as they are when it sends none
  let hintTexts = null;
  if (body.hintTexts !== undefined) {
    hintTexts = cleanHintTexts(body.hintTexts, ex ? ex.cps : before.cps);
    if (!hintTexts) return answer(400, { error: "hintTexts" });
  }
  const { makers, known } = await readMakers(env, rawAuthor, body.makers, Array.isArray(before.makers) ? before.makers : []);
  const bound = await keepsMakers(env, user, as), lost = bound ? takenOut(before, { author, makers }, user) : [];
  if (lost.length) return answer(403, { error: "makers", names: lost });
  // What it changes, against the course as it is now (asked again as it's saved). Tagging someone or not changes Made by.
  const wanted = { name, author, map, difficulty, description, video };
  const tagsOf = (list) => JSON.stringify((Array.isArray(list) ? list : []).map((m) => [m.id, m.name]));
  const changesOf = (c) => {
    // Layout, lobby, and text hints aren't in wanted: they're asked about under it
    const changed = EDIT_FIELDS.filter((k) => k !== "layout" && k !== "lobby" && k !== "hintTexts" && String(c[k] || "") !== wanted[k]);
    if (!changed.includes("author") && tagsOf(c.makers) !== tagsOf(makers)) changed.push("author");
    const layout = ex && ex.hash !== layoutHash(c);
    if (layout) changed.push("layout");
    // A new layout takes the moved lobby off, so a lobby sent with it is always a change
    if (lobby && JSON.stringify(lobby) !== JSON.stringify(layout ? null : c.lobby || null)) changed.push("lobby");
    if (hintTexts && hintsKey({ hintTexts }) !== hintsKey(c)) changed.push("hintTexts");
    return EDIT_FIELDS.filter((k) => changed.includes(k));
  };
  const changed = changesOf(before);
  // Whether it's marked broken or fixed too: only when that's not how it is already. A course that's broken in
  // courses.json (8) is only fixed there.
  let breaking = false;
  if (broken !== null) {
    const info = (await gameInfo(env, ctx)).courses.find((c) => c && c.n === before.n);
    if (info && info.broken && !info.remake) return answer(409, { error: "hand" });
    try { breaking = broken !== !!loadBroken((await readData(env, headers, BROKEN_FILE)).raw).courses[before.n]; } catch (e) { console.error(`course edit: broken.json: ${e.message}`); return answer(502, { error: "off" }); }
  }
  // Its course data's comments, on their own or with a new layout (see "Comments in the course data")
  const notes = cleanNotes(body.notes);
  if (!changed.length && !breaking && notes === null) return answer(400, { error: "nothing" });
  if ((changed.includes("layout") || changed.includes("map")) && !reason) return answer(400, { error: "reason" });
  if (breaking && broken && !brokenReason) return answer(400, { error: "brokenReason" });
  if (ex && changed.includes("layout")) {
    const same = list.find((c) => c && c.id !== id && c.shape === ex.shape && c.status !== "declined" && c.status !== "deleted");
    if (same) return answer(409, { error: "same", status: same.status, n: same.n });
  }
  let noted = false;
  if (notes !== null) {
    const kept = await saveNotes(env, sender, changed.includes("layout") ? ex.hash : layoutHash(before), notes, `course ${before.n}`);
    if (!kept.ok) return answer(502, { error: "notes" });
    noted = !kept.same;
    if (!changed.length && !breaking && !noted) return answer(400, { error: "nothing" });
  }
  if (ex && changed.includes("layout")) {
    // The export first, so the list never names one that isn't there
    const put = await fetch(`https://api.github.com/repos/${REPO}/contents/${EXPORTS_DIR}/${ex.hash}.txt`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ message: `chore(courses): add the new export of course ${before.n}, sent from ballkour.com`, content: base64(utf8.encode(ex.text)), branch: dataBranch(env) }),
      signal: AbortSignal.timeout(10000),
    }).catch((e) => ({ ok: false, status: String((e && e.message) || e), text: async () => "" }));
    if (!put.ok && put.status !== 422) { console.error(`course ${id}: couldn't save its new export, GitHub said ${put.status} ${(await put.text()).slice(0, 200)}`); return answer(502, { error: "off" }); }
  }

  // Its runs onto a legacy board first, when that's asked for with a new layout or map (see "Archiving a course's runs")
  // (with none to move, its post says so)
  const toArchive = archive && (changed.includes("layout") || changed.includes("map"));
  let archived = null;
  if (toArchive) {
    try { archived = await archiveRuns(env, headers, before, reason, who); } catch (e) { console.error(`course ${id}: couldn't archive its runs: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
  }
  // Only marked broken or fixed: courses.json stays as it is, and the answer has its line as it is (without a sender
  // from before, like a change's)
  let course = { ...before }, done = [], files = false, editAt = "";
  delete course.discord;
  const saved = !changed.length ? { error: "nothing" } : await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const at = data.courses.findIndex((c) => c && c.id === id);
    const c = data.courses[at];
    if (!isApproved(c)) return { error: "gone", status: 404 };
    done = changesOf(c);
    if (!done.length) return { error: "nothing", status: 400 };
    // Someone added since would go too
    const names = bound ? takenOut(c, { author, makers }, user) : [];
    if (names.length) return { error: "makers", status: 403, names };
    // Only tagging someone, or not, leaves the course's files as they are
    files = done.some((k) => FILE_FIELDS.includes(k) && (k !== "author" || c.author !== author));
    const edit = { at: stamp(), by: as, changed: done, ...((done.includes("layout") || done.includes("map")) ? { reason } : {}), ...(archived ? { archived: archived.i } : {}) };
    course = data.courses[at] = {
      ...c, name, author, makers, map, difficulty, flag: MAP_FLAGS[map][0],
      ...(ex && done.includes("layout") ? { cps: ex.cps, hints: ex.hints, hinted: ex.hinted, export: ex.hash, shape: ex.shape, team: ex.team, ...(Number.isInteger(elements) && elements > 0 ? { elements } : {}) } : {}),
      ...(lobby && done.includes("lobby") ? { lobby } : {}),
      edits: [...(Array.isArray(c.edits) ? c.edits : []), edit].slice(-50),
    };
    // A new layout's export has its own lobby, unless the lobby finder's came with it
    if (done.includes("layout") && !done.includes("lobby")) delete course.lobby;
    if (!course.team) delete course.team;
    // Its text hints, when they changed, or with a new layout (on its checkpoints). Sent without any, a new layout
    // keeps the ones it has checkpoints for.
    const hints = hintTexts && (done.includes("hintTexts") || done.includes("layout")) ? hintTexts
      : done.includes("layout") && Array.isArray(c.hintTexts) ? c.hintTexts.filter((h) => h.cp < ex.cps) : null;
    if (hints && hints.length) course.hintTexts = hints;
    else if (hints) delete course.hintTexts;
    editAt = edit.at;
    delete course.discord;
    for (const [k, v] of [["description", description], ["video", video]]) { if (v) course[k] = v; else delete course[k]; }
    if (!makers.length) delete course.makers;
    if (!admin) delete course.shown; // an admin put it back as it was then (see "Hiding a course")
    // What Undo puts back (see "Undoing a change"), and nothing left to redo
    course.undo = [...(Array.isArray(c.undo) ? c.undo : []), stepOf(c, done, edit.at, archived ? { i: archived.i } : null)].slice(-UNDO_STEPS);
    delete course.redo;
    return { message: `chore(courses): change the ${done.join(", ")} of course ${course.n} ${course.name}, from ballkour.com by ${who.name}` };
  });
  // Nothing else to change (someone else saved the same just now) is fine when it's marked broken or fixed with it
  const edited = !saved.error;
  // Its runs back on its boards, as the course isn't changed
  if (!edited && archived) {
    await unarchiveRuns(env, headers, before, archived, who);
    archived = null;
  }
  if (!edited && !(saved.error === "nothing" && (breaking || noted))) return answer(saved.status, { error: saved.error, ...(saved.names ? { names: saved.names } : {}) });
  if (edited) {
    await logPrivately(env, course, sender, user, editAt, "edit");
    await showList(env, saved.text, null).catch((e) => console.error(`course edit: couldn't update the cached copy: ${(e && e.message) || e}`));
    if (files) ctx.waitUntil(startCourseWorkflow(env, course, "update"));
  }
  // Then broken or fixed. When that can't be saved after the rest was, the answer says so (brokenError).
  let broke = null, brokenError = "";
  if (breaking) {
    const b = await saveBroken(env, course, broken, brokenReason, who, as);
    if (b.error && !edited) return answer(b.status, { error: b.error });
    if (b.error) brokenError = b.error;
    else {
      broke = b;
      if (!b.same) await logPrivately(env, course, sender, user, b.mark ? b.mark.at : stamp(), broken ? "broken" : "fixed");
    }
  }
  // Posted only when this did it (not when it was that way already)
  const marked = broke && !broke.same ? { mark: broke.mark } : null;
  const c = { ...course, discord: sender };
  if (edited) ctx.waitUntil(postEdit(env, { ...before, discord: sender }, c, done, user, admin, reason, url.origin, archived || (toArchive ? { runs: 0 } : null), known, null, marked).catch((e) => console.error(`course ${id}: couldn't post its change: ${(e && e.message) || e}`)));
  if (marked) ctx.waitUntil(afterBroken(env, c, marked.mark, brokenReason, user, admin, url.origin, edited).catch((e) => console.error(`course ${id}: couldn't post that it's ${broken ? "broken" : "fixed"}: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, course, changed: done, ...(archived ? { archived } : {}),
    ...(broke ? { broken: !!broke.mark, mark: broke.mark && { reason: broke.mark.reason, at: String(broke.mark.at || "") } } : {}), ...(brokenError ? { brokenError } : {}) });
}

/* ---------- Deleting a course ----------
   Whoever sent a published course can delete it, and so can admins, anyone's (with a reason then, which its maker
   gets on Discord; their own reason is up to them). It comes out of the game but stays on the site, retired:
     - its runs are archived as a legacy board of their own, like a change of layout's (archiveRuns, marked
       "retired"), with the days from its last archive (or the day it was published) to the day it was deleted: its
       regular runs count in the Legacy rating, and its assisted ones, under that board's Assisted, in the Legacy
       Assisted rating. A run of either kind waiting for a check can still be checked, and goes there too.
     - its line in courses.json gets "deleted" as its status, with the reason (if any), who did it and when
       (downBy, downAt). withList keeps it on the list with retired: true, so the page shows Retired where Get
       code was, its boards stay, and nobody can send runs for it. Its number is never given to another course, but
       its layout can be sent again, as a new course.
     - course.yml runs with delete: it sets its folder aside (from src/courses/ to retired/ on the data branch), and takes
       its in-game top 10 off there, and its Onboarding answer off Discord. Its role stays, as it can be restored any
       time, and so do its two forums, with "-retired" on the end of their names.
   Ballkyrie posts it in COURSE_EDITS_CHANNEL (see editsChannel), which pings the makers it tags and the course's own role (see postUpdate). When an admin deletes the course of someone who isn't one of them, they get a DM.
   An admin can delete one completely instead (purge), say a test or one that broke the rules. Then it's gone from the
   site too: its line keeps "deleted", with "purged": true (so course.yml and Ballkyrie's leaderboard code treat it as
   deleted, and its number is still never given to another course), withList takes it off the list, and its runs
   (on its boards, only in its in-game top 10, waiting for a check, and on legacy boards from earlier changes of layout)
   move to runs.json's "removed", each with "purged": true and "purgedFrom" (where it was), so they're on no board,
   profile, or rating (purgeRuns). Its history.json stays as it is, with nothing reading it. Its role on Discord goes too.
   Either can be undone: see "Restoring a course". */
async function deleteCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const id = String(body.id || ""), reason = whyLines(body.reason, 301), purge = body.purge === true;
  if (!/^\d{1,9}$/.test(id)) return answer(400, { error: "bad" });
  if (reason.length > 300) return answer(400, { error: "reason" });
  let headers, list, priv;
  try {
    headers = await runsApi(env);
    list = loadList((await readData(env, headers, COURSES_FILE)).raw);
    priv = await privateCourses(env, true);
  } catch (e) { console.error(`course delete: ${e.message}`); return answer(502, { error: "off" }); }
  const before = list.courses.find((c) => c && c.id === id);
  // A hidden one can only be deleted completely (see "Hiding a course")
  const live = (c) => isApproved(c) || (purge && isHidden(c)), hid = isHidden(before);
  if (!live(before)) return answer(404, { error: "gone" });
  const sender = senderIn(priv, before), mine = sender === user.id;
  // Its records on the data branch name its sender as just that (see "Private data")
  const who = mine ? { ...user, name: "its sender" } : user;
  // Discord is asked right then, so taking the role away takes this away too. Deleting one completely is for admins
  // alone, their own courses too.
  if ((purge || !mine) && !(await isAdmin(env, user))) return answer(403, { error: "mine" });
  if (!mine && !reason) return answer(400, { error: "reason" });
  let archived = null, purged = 0;
  try {
    if (purge) purged = await purgeRuns(env, headers, before, who);
    else archived = await archiveRuns(env, headers, before, reason, who, true);
  } catch (e) { console.error(`course ${id}: couldn't ${purge ? "take off" : "archive"} its runs: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
  let course = null;
  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const at = data.courses.findIndex((c) => c && c.id === id);
    if (!live(data.courses[at])) return { error: "gone", status: 404 };
    const c = data.courses[at], rest = Object.fromEntries(Object.entries(c).filter(([k]) => k !== "discord" && !DOWN_KEYS.includes(k)));
    course = data.courses[at] = { ...rest, status: "deleted", ...(reason ? { reason } : {}), downBy: mine ? "sender" : "admin", downAt: stamp(),
      ...(purge ? { purged: true, back: Object.fromEntries(DOWN_KEYS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])) } : { archived: archived.i }) };
    return { message: `chore(courses): delete course ${course.n} ${course.name}${purge ? " completely" : ""}, from ballkour.com by ${who.name}` };
  });
  if (saved.error) {
    // Its runs back as they were, as the course isn't deleted
    if (archived) await unarchiveRuns(env, headers, before, archived, who);
    if (purged) await unpurgeRuns(env, headers, before, who).catch((e) => console.error(`course ${id}: its runs were taken off, but it wasn't deleted, and they couldn't be put back: ${(e && e.message) || e}`));
    return answer(saved.status, { error: saved.error });
  }
  const removed = purged;
  // A hidden one's name stays off Discord. What's kept to put it back stays too, as it can still be restored, but for its
  // role and Onboarding answer, which go now (course.yml makes new ones).
  const { discord: on = {} } = priv.courses[id] || {};
  await logPrivately(env, course, sender, user, course.downAt, "delete", hid ? { discord: on.forums ? { forums: on.forums } : undefined } : {});
  await showList(env, saved.text, null).catch((e) => console.error(`course delete: couldn't update the cached copy: ${(e && e.message) || e}`));
  // Also for one that was archived before it was hidden: its files are gone already, but its role isn't
  ctx.waitUntil(startCourseWorkflow(env, course, "delete"));
  ctx.waitUntil(afterDelete(env, { ...course, discord: sender }, user, archived, removed, url.origin, hid).catch((e) => console.error(`course ${id}: couldn't post that it's deleted: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, course, ...(purge ? { removed } : { archived }) });
}
// Changes course c's runs and in-game top 10 in one commit, and the copy the site shows, as archiveRuns does. edit({ runs,
// file (its in-game top 10's text, if it's there), board (its path) }) changes runs and says { headline, board (the new
// text), out }, or null when there's nothing to change → out, or throws
async function changeRuns(env, headers, c, edit) {
  const board = boardOf(c);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { head, files } = await boardFiles(env, headers, [board]);
    const runs = loadRuns(files[RUNS_FILE] ?? null), done = edit({ runs, file: files[board], board });
    if (!done) return 0;
    const next = { [RUNS_FILE]: dumpRuns(runs), [board]: done.board };
    try {
      await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
        input: {
          branch: { repositoryNameWithOwner: REPO, branchName: dataBranch(env) },
          expectedHeadOid: head,
          message: { headline: done.headline },
          fileChanges: { additions: await sealedFiles(env, next) },
        },
      });
    } catch (err) {
      // The branch moved on since it was read: read it again
      if (/expect/i.test(err.message) && attempt < 2) continue;
      throw err;
    }
    try {
      const copy = await latestCopy(env, "game");
      if (copy) {
        const d = JSON.parse(copy);
        Object.assign(d.files, next);
        await saveCopy(env, "game", 60, JSON.stringify(d));
      }
    } catch (err) { console.error(`course ${c.id}: couldn't update the cached copy after moving its runs: ${(err && err.message) || err}`); }
    return done.out;
  }
  throw new Error("the data branch kept moving");
}
const PURGED_FROM = ["runs", "pending", "archived"];
const emptyBoard = (board, c) => (board.endsWith(".json") ? "[]\n" : boardStub(c.slug));
// Takes course c's runs off every board for a complete deletion (see above): its runs, the ones waiting for a check, its
// archived ones, and the ones only in its in-game top 10 ("board") go to runs.json's "removed" → how many, or throws
const purgeRuns = (env, headers, c, user) => changeRuns(env, headers, c, ({ runs, file, board }) => {
  const moved = [...boardOnlyRuns(board, file, runs, c.n).map(({ board: b, ...run }) => ({ ...run, purged: true, purgedFrom: "board" })),
    ...PURGED_FROM.flatMap((from) => { const list = listIn(runs[from], c.n); return list.splice(0, list.length).map((run) => ({ ...run, purged: true, purgedFrom: from })); })];
  if (!moved.length) return null;
  listIn(runs.removed, c.n).push(...moved);
  return { headline: `chore(courses): take course ${c.n} ${c.name}'s ${moved.length} runs off every board, as it's deleted completely, by ${user.name}`, board: emptyBoard(board, c), out: moved.length };
});
// Puts those runs back where they were → how many, or throws
const unpurgeRuns = (env, headers, c, user) => changeRuns(env, headers, c, ({ runs, board }) => {
  const off = listIn(runs.removed, c.n), moved = off.filter((r) => r && r.purged && (r.purgedFrom === "board" || PURGED_FROM.includes(r.purgedFrom)));
  if (!moved.length) return null;
  off.splice(0, off.length, ...off.filter((r) => !moved.includes(r)));
  const toBoard = [];
  for (const { purged, purgedFrom, ...run } of moved) (purgedFrom === "board" ? toBoard : listIn(runs[purgedFrom], c.n)).push(run);
  return { headline: `chore(courses): put course ${c.n} ${c.name}'s ${moved.length} runs back, by ${user.name}`, board: toBoard.length ? boardWith(board, c.slug, toBoard) : emptyBoard(board, c), out: moved.length };
});

/* ---------- Restoring a course ----------
   An archived course can be restored any time, and one that was deleted completely for RESTORE_DAYS days (user, 2027-01-01),
   as the same course, with its number, its address, and everything on its line:
     - one its sender archived or deleted, by its sender, the makers it tags, and admins; one an admin did (downBy), which
       may be why it's down, only by admins
     - not while its layout is another course's now, as it can be sent again once it's archived
     - an archived one's runs come back from its legacy board, which goes (swapArchive), and a deleted one's from "removed"
       (unpurgeRuns)
     - one that was hidden when it was deleted is hidden again ("back" on its line is what it was), and an admin puts it
       back from there. "off" on it then says its files and its role are still gone, so they come back as it's put back.
     - course.yml runs with update, which takes its folder back out of retired/, writes it again with the engine as it is
       now, makes its Onboarding answer again, and takes "-retired" off its forums' names. An archived one still has its
       role. A deleted one gets a new one, which nobody has until they pick it again.
   Ballkyrie posts it like the deletion was. Once a deleted one can't be restored any more, the daily cron takes "back"
   off its line, forgets what its hidden posts said, and runs course.yml with delete again, which then takes its files off
   for good (clearDeleted).
     POST /api/courses/restore  { id } → { ok, course, runs (how many are back) } or { error }: login, gone, mine, admin (only an admin can), same (with
                                n: its layout is that course's now), lost (its export isn't there), blocked, rate, or off */
const RESTORE_DAYS = 90; // for one deleted completely. index.html has it too.
// What's on a course's line because it's hidden, archived, or deleted
const DOWN_KEYS = ["status", "reason", "downBy", "downAt", "purged", "archived", "was", "shown", "hiddenAt", "off"];
const canRestoreCourse = (c, now = Date.now()) => isRetired(c) || (isPurged(c) && !!c.back && SLUG_OK.test(c.slug || "") && !!MAP_FLAGS[c.map] && Date.parse(c.downAt) + RESTORE_DAYS * 864e5 > now);
async function restoreCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  const id = String((body && body.id) || "");
  if (!/^\d{1,9}$/.test(id)) return answer(400, { error: "bad" });
  let headers, list, priv;
  try {
    headers = await runsApi(env);
    list = loadList((await readData(env, headers, COURSES_FILE)).raw).courses;
    priv = await privateCourses(env, true);
  } catch (e) { console.error(`course restore: ${e.message}`); return answer(502, { error: "off" }); }
  const before = list.find((c) => c && c.id === id);
  if (!canRestoreCourse(before)) return answer(404, { error: "gone" });
  const sender = senderIn(priv, before), as = await editorOf(env, user, before, sender);
  if (!as) return answer(403, { error: "mine" });
  if (before.downBy !== "sender" && as !== "admin" && !(await isAdmin(env, user))) return answer(403, { error: "admin" });
  const who = namedAs(user, as), key = before.downAt;
  const line = (c) => {
    const { back = {}, ...rest } = c, kept = Object.fromEntries(Object.entries(rest).filter(([k]) => !DOWN_KEYS.includes(k)));
    const next = { ...kept, status: "approved", ...back };
    return isHidden(next) && next.was !== "deleted" ? { ...next, off: true } : next;
  };
  const same = before.shape && list.find((c) => c && c.id !== id && c.shape === before.shape && c.status !== "declined" && c.status !== "deleted");
  if (same) return answer(409, { error: "same", status: same.status, n: same.n });
  let runs = 0, swapped = null;
  try {
    if (/^[0-9a-f]{32}$/.test(before.export || "") && !(await exportThere(env, headers, before.export))) return answer(409, { error: "lost" });
    if (before.purged) runs = await unpurgeRuns(env, headers, before, who);
    else if (Number.isInteger(before.archived)) { swapped = await swapArchive(env, headers, before, { i: before.archived }, who); runs = swapped.back; }
  } catch (e) { console.error(`course ${id}: couldn't put its runs back: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
  let course = null;
  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const at = data.courses.findIndex((c) => c && c.id === id), c = data.courses[at];
    if (!canRestoreCourse(c) || c.downAt !== key) return { error: "gone", status: 404 };
    course = data.courses[at] = line(c);
    return { message: `chore(courses): restore course ${course.n} ${course.name}, from ballkour.com by ${who.name}` };
  });
  if (saved.error) {
    // Its runs off again, as it's still down
    await (before.purged ? purgeRuns(env, headers, before, who) : swapped && archiveRuns(env, headers, before, before.reason || "", who, true))
      ?.catch((e) => console.error(`course ${id}: its runs were put back, but it wasn't restored, and they couldn't be taken off again: ${(e && e.message) || e}`));
    return answer(saved.status, { error: saved.error });
  }
  await logPrivately(env, course, sender, user, stamp(), "restore");
  await showList(env, saved.text, null).catch((e) => console.error(`course restore: couldn't update the cached copy: ${(e && e.message) || e}`));
  if (isApproved(course)) ctx.waitUntil(startCourseWorkflow(env, course, "update"));
  ctx.waitUntil(afterRestore(env, { ...course, discord: sender }, user, as === "admin", runs, url.origin, isPurged(before)).catch((e) => console.error(`course ${id}: couldn't post that it's restored: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, course, runs });
}
// Its post where the deletion's went, in green, or only in the log for one that's hidden again. mine: the DM to whoever sent
// it, when it wasn't them and the post doesn't ping them. purged: whether it was deleted completely, so its role is new
function restorePost(c, user, admin, runs, site, purged, mine) {
  const e = {
    title: mine ? `Your course ${c.n}, ${titleSafe(c.name)}, is back` : `Course ${c.n} ${isHidden(c) ? "restored, still hidden" : "is back"}: ${titleSafe(c.name)}`,
    color: GREEN,
    ...(isHidden(c) ? {} : { url: `${site}/courses/${c.n}` }),
    fields: [
      { name: "Restored by", value: byWho(c, user, admin), inline: true },
      { name: "Map", value: `${MAP_FLAGS[c.map][0]} ${MAP_FLAGS[c.map][1]}`, inline: true },
      { name: "Its runs", value: runs ? `${runs} back where ${runs === 1 ? "it was" : "they were"}` : "None yet", inline: false },
      { name: "What happens now", value: isHidden(c) ? `An admin can put it back on the site, or delete it, at ${site}/runs`
        : `**Get code** has it again in a few minutes, and players can send runs for it. ${purged ? "Its role and Onboarding answer come back too, but anyone who had the role has to pick it again." : "Its Onboarding answer comes back too, and anyone who had its role still has it."}`, inline: false },
    ],
  };
  return mine ? { allowed_mentions: { parse: [] }, embeds: [{ ...e, timestamp: new Date().toISOString() }] } : courseCard(c, e);
}
async function afterRestore(env, c, user, admin, runs, site, purged) {
  const post = restorePost(c, user, admin, runs, site, purged, false);
  if (!isApproved(c)) { await logCopy(env, post, `course ${c.id}`); return; }
  await postUpdate(env, c, post);
  if (c.discord && user.id !== c.discord && !senderTagged(c)) await tellPlayer(env, c.discord, restorePost(c, user, admin, runs, site, purged, true), `course ${c.id}`);
}
// From the daily cron: the first one deleted completely that can't be restored any more, for good (see above). One a day,
// as course.yml only keeps one waiting.
async function clearDeleted(env, now) {
  const over = (c) => isPurged(c) && !!c.back && !canRestoreCourse(c, now);
  const c = loadList((await readData(env, await runsApi(env), COURSES_FILE)).raw).courses.find(over);
  if (!c) return;
  await forgetPosts(env, c.id);
  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const x = data.courses.find((y) => y && y.id === c.id);
    if (!over(x)) return { skip: true };
    delete x.back;
    return { message: `chore(courses): course ${x.n} ${x.name} was deleted over ${RESTORE_DAYS} days ago, so it can't be restored any more` };
  });
  if (!saved.text) return;
  await editPrivateCourses(env, (data) => {
    const was = data.courses[c.id];
    if (!was || !(was.hidden || was.discord)) return { skip: true };
    const { hidden, discord: on, ...rest } = was;
    data.courses[c.id] = rest;
    return { message: `chore: forget what course ${c.n} was on Discord` };
  });
  await showList(env, saved.text, null);
  await startCourseWorkflow(env, c, "delete");
}

// Its post in COURSE_EDITS_CHANNEL (see courseCard), in red, with the reason quoted at the top (if there is one), and the DM to whoever sent it, when it wasn't them and the post doesn't ping them (mine)
function deletePost(c, user, admin, archived, removed, site, mine) {
  const board = archived && `${site}/courses/${c.n}/leaderboard/legacy/${archived.i}`;
  const runs = c.purged ? (removed ? `${removed} taken off every board` : "None yet")
    : archived.runs ? `[${archived.runs} on its legacy board](${board}), in the Legacy rating` : "None yet";
  const done = c.purged ? "deleted completely" : "archived";
  const e = {
    title: mine ? `Your course ${c.n}, ${titleSafe(c.name)}, was ${done}` : `Course ${c.n} ${done}: ${titleSafe(c.name)}`,
    color: RED,
    ...(c.reason ? { description: `**Why**\n>>> ${mdSafe(c.reason)}` } : {}),
    fields: [
      { name: c.purged ? "Deleted by" : "Archived by", value: byWho(c, user, admin), inline: true },
      { name: "Map", value: `${MAP_FLAGS[c.map][0]} ${MAP_FLAGS[c.map][1]}`, inline: true },
      { name: "Its runs", value: runs, inline: false },
      // What happens now, as the last field rather than the footer: Discord ends a footer with " • " and the time,
      // which leaves a dot on its own at the end of a note this long
      { name: "What happens now", value: c.purged ? `It's gone from ballkour.com too, with its boards. Its role and Onboarding answer are gone; its forums stay, marked retired. ${admin ? "An admin" : "Its makers or an admin"} can restore it on ballkour.com for ${RESTORE_DAYS} days.`
        : `It stays on ballkour.com as retired, with its boards. Its Onboarding answer is gone, but its role stays, and so do its forums, marked retired. ${admin ? "An admin" : "Its makers or an admin"} can restore it there any time.`, inline: false },
    ],
  };
  return mine ? { allowed_mentions: { parse: [] }, embeds: [{ ...e, timestamp: new Date().toISOString() }] } : courseCard(c, e);
}
// hid: whether it was hidden, so its name only goes in the log and the DM, not in a channel everyone sees
async function afterDelete(env, c, user, archived, removed, site, hid = false) {
  const admin = user.id !== c.discord;
  if (hid) await logCopy(env, deletePost(c, user, admin, archived, removed, site, false), `course ${c.id}`);
  else await postUpdate(env, c, deletePost(c, user, admin, archived, removed, site, false));
  if (admin && (hid || !senderTagged(c))) await tellPlayer(env, c.discord, deletePost(c, user, admin, archived, removed, site, true), `course ${c.id}`);
}

/* ---------- Who has the course roles ----------
   Discord can't say who had a role once it's deleted, so once a day, at 00:00 UTC (BOT_CRON), who has each course's role
   ("16 🇮🇹 …") is saved to role-members.json in PRIVATE_REPO, which the daily backup of our repos copies (user, 2027-01-02):
     { "roles": { "<role id>": { "name", "members": [Discord IDs], "at" (when either last changed),
                                 "gone" (when it was first seen to be deleted, and so not there on a role that's there) } } }
   It goes by the role, not the course: a restored course's new role gets a line of its own, and the deleted one's
   keeps who had it. Nothing gives a role back by itself. Needs Ballkyrie's Server Members Intent; without everyone on
   the server, nothing is saved, so a list never loses people because Discord didn't answer. */
const ROLE_MEMBERS = "role-members.json";
function loadRoleMembers(raw) {
  const data = raw === null ? {} : JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  if (!data.roles || typeof data.roles !== "object" || Array.isArray(data.roles)) data.roles = {};
  return data;
}
// One role per line, by its course's number
const dumpRoleMembers = ({ roles }) => `{\n  "roles": {${Object.entries(roles).sort(([, a], [, b]) => parseInt(a.name, 10) - parseInt(b.name, 10))
  .map(([id, r]) => `\n    ${JSON.stringify(id)}: ${JSON.stringify(r)}`).join(",")}\n  }\n}\n`;
async function keepRoleMembers(env, now) {
  if (!env.DISCORD_BOT_TOKEN) return;
  const ask = async (what) => {
    const got = await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/${what}`);
    if (!Array.isArray(got)) throw new Error(`Discord wouldn't list the server's ${what.split("?")[0]}`);
    return got;
  };
  const has = new Map((await ask("roles")).filter((r) => /^\d+\s/.test(r.name)).map((r) => [r.id, { name: r.name, members: [] }]));
  for (let after = "0"; after;) {
    const page = await ask(`members?limit=1000&after=${after}`);
    for (const m of page) for (const id of m.roles) if (has.has(id)) has.get(id).members.push(m.user.id);
    after = page.length < 1000 ? "" : page[page.length - 1].user.id;
  }
  const at = new Date(now).toISOString().slice(0, 19) + "Z";
  const saved = await editData(env, ROLE_MEMBERS, loadRoleMembers, dumpRoleMembers, ({ roles }) => {
    let changed = 0;
    for (const [id, { name, members }] of has) {
      const was = roles[id];
      members.sort();
      if (was && !was.gone && was.name === name && JSON.stringify(was.members) === JSON.stringify(members)) continue;
      roles[id] = { name, members, at };
      changed++;
    }
    for (const [id, was] of Object.entries(roles)) if (!has.has(id) && !was.gone) { was.gone = at; changed++; }
    return changed ? { message: "chore: who has the course roles" } : { skip: true };
  }, privateWhere(env));
  if (saved.error) throw new Error("they couldn't be saved");
}

/* ---------- A hidden course on Discord ----------
   While a course is hidden, nothing everyone sees on our Discord has its name (user, 2026-12-29):
     - Its two forums, one under Leaderboards and one under Courses, whose names start with its number (the game repo's
       course-discord.mjs makes them), are private: only moderators and admins see them, and Ballkyrie, or it couldn't
       change them back. Everyone else loses View Channel there, whoever has the course's role too.
     - Its role ("16 🇮🇹 …") and its answer in Onboarding ("… (Course 16)", "By …") say Invalid Name and By Invalid. The
       number stays, which is how course-discord.mjs finds them if it's deleted.
     - Ballkyrie's posts about it say Invalid Name, and Course Maker: Invalid: the ones about the course, without what
       else its maker wrote in them, and the ones about its runs, without their pictures, which have the name in them.
   The log keeps the name. What each of them was is kept, the forums', role's, and answer's with the course privately
   ("discord", see "Private data") and the posts' in PROFILES (hidden-posts:<id>:<message>, a few in each, and each
   picture in hidden-picture:<message>), so putting the course back puts them back too. Ballkyrie needs Manage Channels,
   Manage Roles, and Manage Server, as for making them. The test copy, on the same server, leaves them all alone
   (NOTIFY_PLAYERS).
   It isn't all done at once, as Cloudflare only lets a run make so many calls: hideCourse does the first part, and the
   every-minute cron the rest, a part at a time (workOnHiding, every third minute, in place of a refresh), back to when the course
   was sent. What Discord wouldn't change is tried again each time, for an hour (HIDE_FOR). HIDE_AGAIN after it was
   hidden, the newest posts are looked at once more, as a run's picture can go in its post, with the text from before,
   just after (see "Run pictures"), and a new course's role and forums can be made just after too. What's left to do is in
   PROFILES (HIDING), and whether to hide or put back is what the course's line says by then. The log gets a line at first
   and, when it took longer, one once it's done, or with links to what has to be done by hand. */
const VIEW_CHANNEL = 1n << 10n;
const FORUM_PLACES = ["leaderboards", "courses"]; // the categories, without the emoji their names start with
const NO_NAME = "Invalid Name", NO_MAKER = "Invalid";
const HIDING = "hiding"; // [{ id, hide, from, at, before: { channel: message, or "" for done }, failed, done, left, more, again }]
const HIDE_FOR = 60 * 60e3, HIDE_AGAIN = 5 * 60e3;
const HIDE_CALLS = { hide: 10, show: 20, cron: 26 }; // for the posts: right away, and in the cron; the rest takes about as many again
const HIDE_CHANNELS = ["COURSES_CHANNEL", "COURSE_EDITS_CHANNEL", "RUNS_CHANNEL", "VERIFICATIONS_CHANNEL", "BEATEN_CHANNEL"];
const hiddenPicture = (message) => `hidden-picture:${message}`;
const hiddenPosts = (id) => `hidden-posts:${id}:`;
// "its role, its Onboarding answer, and 3 posts"
const listed = (all) => (all.length < 3 ? all.join(" and ") : `${all.slice(0, -1).join(", ")}, and ${all[all.length - 1]}`);
const answersFor = (n, role) => (o) => (!!role && (o.role_ids || []).includes(role)) || String(o.title || "").includes(`(Course ${n})`);
// What course n has on Discord now → { bot (Ballkyrie's ID), was: { forums, role, answer },
// missed (what couldn't be read), off (what still has its name, or can be seen) }.
// kept: what they were from before, if they couldn't be put back then, which counts more than what they are now
async function readDiscord(env, n, kept) {
  const missed = [], off = [];
  const [me, channels, roles, onboarding] = await Promise.all(["/users/@me", `/guilds/${GUILD_ID}/channels`, `/guilds/${GUILD_ID}/roles`, `/guilds/${GUILD_ID}/onboarding`]
    .map((route) => discord(env.DISCORD_BOT_TOKEN, route).catch((e) => { console.error(`course ${n} on Discord: ${(e && e.message) || e}`); return null; })));
  const was = {}, bot = String((me && me.id) || "");
  if (bot && Array.isArray(channels)) {
    const places = new Set(channels.filter((c) => c.type === 4 && FORUM_PLACES.includes(String(c.name).replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase())).map((c) => c.id));
    const theirs = channels.filter((c) => c.type === 15 && places.has(c.parent_id) && Number((/^(\d+)[│|｜-]/u.exec(c.name) || [])[1]) === n);
    if (theirs.some((c) => !(c.permission_overwrites || []).some((o) => o.id === GUILD_ID && BigInt(o.deny) & VIEW_CHANNEL))) off.push("forums");
    const forums = theirs.map((c) => (kept.forums || []).find((k) => k.id === c.id) || { id: c.id, was: (c.permission_overwrites || []).map(({ id, type, allow, deny }) => ({ id, type, allow, deny })) });
    if (forums.length) was.forums = forums;
  } else missed.push("forums");
  let role = null;
  if (Array.isArray(roles)) {
    role = roles.find((r) => isCourseRole(r, n)) || null;
    if (role && !role.name.endsWith(` ${NO_NAME}`)) off.push("role");
    if (role) was.role = kept.role && kept.role.id === role.id ? kept.role : { id: role.id, name: role.name };
  } else missed.push("role");
  if (onboarding && Array.isArray(onboarding.prompts)) {
    const answer = onboarding.prompts.flatMap((p) => p.options || []).find(answersFor(n, role && role.id));
    if (answer && !String(answer.title).startsWith(`${NO_NAME} (`)) off.push("answer");
    if (answer) was.answer = kept.answer || { title: answer.title, description: answer.description || "" };
  } else missed.push("answer");
  return { bot, was, missed, off };
}
function staffOnly(env, was, bot) {
  const staff = new Set([...idList(env.REVIEWER_ROLES), ...idList(env.ADMIN_ROLES), bot]);
  const all = new Map(was.map((o) => [o.id, o]));
  for (const id of [GUILD_ID, ...staff]) if (!all.has(id)) all.set(id, { id, type: id === bot ? 1 : 0, allow: "0", deny: "0" }); // GUILD_ID: @everyone
  return [...all.values()].map((o) => {
    const allow = BigInt(o.allow) & ~VIEW_CHANNEL, deny = BigInt(o.deny);
    return staff.has(o.id) ? { ...o, allow: String(allow | VIEW_CHANNEL), deny: String(deny & ~VIEW_CHANNEL) }
      : { ...o, allow: String(allow), deny: String(o.id === GUILD_ID ? deny | VIEW_CHANNEL : deny) };
  });
}
// Changes one thing on Discord → whether it took
async function changeOn(env, method, route, body, what) {
  const res = await tellDiscord(env, method, route, body);
  if (!res.ok) console.error(`${what}: couldn't change it on Discord, which said ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.ok;
}
// Gives course n's Onboarding answer this title and description, leaving everything else there as it is
async function setAnswer(env, n, role, to) {
  const now = await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/onboarding`);
  if (!now || !Array.isArray(now.prompts)) return false;
  const is = answersFor(n, role);
  // Discord hands answers' emoji back as an object, and takes them as these fields
  const prompts = now.prompts.map((p) => ({ ...p, options: (p.options || []).map(({ emoji, ...o }) => ({ ...o, ...(is(o) ? to : {}),
    emoji_id: (emoji && emoji.id) || null, emoji_name: (emoji && emoji.name) || null, emoji_animated: !!(emoji && emoji.animated) })) }));
  return changeOn(env, "PUT", `/guilds/${GUILD_ID}/onboarding`, { prompts, default_channel_ids: now.default_channel_ids, enabled: now.enabled, mode: now.mode }, `course ${n}'s Onboarding answer`);
}
// Hides or puts back a course's forums, role, and answer (was, from readDiscord or kept) → the keys of the ones that took
async function setDiscord(env, c, was, bot, show) {
  const n = c.n, role = was.role && was.role.id, took = [];
  const jobs = {
    forums: async () => (await Promise.all(was.forums.map((f) => changeOn(env, "PATCH", `/channels/${f.id}`, { permission_overwrites: show ? f.was : staffOnly(env, f.was, bot) }, `course ${n}'s forum`)))).every(Boolean),
    role: () => changeOn(env, "PATCH", `/guilds/${GUILD_ID}/roles/${role}`, { name: show ? was.role.name : `${n} ${MAP_FLAGS[c.map][0]} ${NO_NAME}` }, `course ${n}'s role`),
    answer: () => setAnswer(env, n, role, show ? was.answer : { title: `${NO_NAME} (Course ${n})`, description: `By ${NO_MAKER}` }),
  };
  await Promise.all(Object.keys(jobs).filter((k) => was[k]).map(async (k) => {
    if (await jobs[k]().catch((e) => { console.error(`course ${n}'s ${k}: ${(e && e.message) || e}`); return false; })) took.push(k);
  }));
  return took;
}
const ON_DISCORD = { forums: "its forums", role: "its role", answer: "its Onboarding answer" };
// A post's embed, as Discord takes it back, without its picture
const plainEmbed = ({ title, url, description, color, fields, footer, timestamp }) => ({
  title, url, description, color, timestamp, ...(footer ? { footer: { text: footer.text } } : {}),
  ...(fields ? { fields: fields.map(({ name, value, inline }) => ({ name, value, inline })) } : {}),
});
// A course's post's components (see courseCard), as Discord takes them back
const plainParts = (parts) => parts.map(({ type, content, accent_color, style, label, url, components }) => ({ type, content, accent_color, style, label, url, ...(components ? { components: plainParts(components) } : {}) }));
// Whether a post is one of those, by its box
const boxOf = (post) => (post.components || []).find((x) => x.type === BOX && x.components && x.components[0] && x.components[0].type === TEXT);
const hasEmbed = (post) => !!(post.embeds && post.embeds[0]);
// A new course's keeps what's only numbers and picks
const PLAIN_FIELDS = ["Map", "Difficulty", "Checkpoints", "Hints"];
const aboutCourse = (c, title) => (new RegExp(`^((?:New course|Course|Change to course) ${c.n}(?!\\d)[^:]*):`).exec(title) || [])[1];
// The same for one of those: only its title, a new course's PLAIN_FIELDS, and the role it pinged stay
function cardWithoutName(post, c) {
  const box = boxOf(post), [, linked, url, plain] = /^### (?:\[(.*)\]\((\S+)\)|(.*))$/.exec(box.components[0].content) || [];
  const title = linked || plain || "", own = aboutCourse(c, title), to = `${own}: ${NO_NAME}`;
  if (!own || title === to) return null;
  const isNew = /^New course/.test(title), keeps = (l) => isNew && PLAIN_FIELDS.some((f) => l.startsWith(`**${f}:** `));
  const parts = box.components.slice(1).map((x) => (x.content || "").split("\n").filter(keeps).join("\n")).filter(Boolean);
  return { flags: CARD, components: plainParts(post.components.map((x) => (x === box ? { ...x, components: [`### ${url ? `[${to}](${url})` : to}`, ...parts].map(textPart) }
    : x.type === TEXT && !isRoleLine(x) ? textPart(`Course Maker: ${NO_MAKER}`) : x))) };
}
// A post about course c, without its name → what to change on it, or null when it isn't about it, or has it off already.
// A course's own post had an embed until 2026-12-30, and a run's has one.
function withoutName(post, c) {
  if (!hasEmbed(post)) return cardWithoutName(post, c);
  const e = plainEmbed(post.embeds[0]), title = String(e.title || ""), text = String(e.description || "");
  const own = aboutCourse(c, title);
  if (own) {
    if (title === `${own}: ${NO_NAME}`) return null;
    const fields = /^New course/.test(title) ? (e.fields || []).filter((f) => PLAIN_FIELDS.includes(f.name)) : [];
    return { content: `Course Maker: ${NO_MAKER}`, embeds: [{ ...e, title: `${own}: ${NO_NAME}`, description: "", fields }] };
  }
  if (!new RegExp(`Course ${c.n}(?!\\d)`).test(`${title}\n${text}`)) return null;
  const said = `Course ${c.n} ${MAP_FLAGS[c.map][0]} ${NO_NAME}`;
  const names = [...new Set([mdSafe(c.name), titleSafe(c.name), c.name])].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const swap = (s) => s.replace(new RegExp(`\\*\\*Course ${c.n}(?!\\d).*?\\*\\*(?= ·|\\n|$)`, "g"), () => `**${said}**`).replace(new RegExp(`Course ${c.n} (?:\\S+ )?(?:${names})`, "g"), () => said);
  if (swap(title) === title && swap(text) === text) return null;
  return { embeds: [{ ...e, title: swap(title), description: swap(text) }], attachments: [] };
}
// The picture in a run's post (see "Run pictures"), and keeping it while its course is hidden → { filename, description }
// Discord may only list a picture that's in an embed there, not with the post's files.
function pictureOf(post) {
  const image = ((post.embeds || [])[0] || {}).image || {}, file = (post.attachments || [])[0] || {}, url = file.url || image.url || "";
  if (!/^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\//.test(url)) return null;
  return { url, filename: file.filename || new URL(url).pathname.split("/").pop() || "run.png", description: file.description || image.description || "" };
}
async function keepPicture(env, post) {
  const p = pictureOf(post);
  if (!p) return null;
  const res = await fetch(p.url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Discord said ${res.status}`);
  await env.PROFILES.put(hiddenPicture(post.id), await res.arrayBuffer());
  return { filename: p.filename, description: p.description };
}
// A post as it was, with its picture in it again if it's kept
async function asItWas(env, { id, content, embeds, components, picture }) {
  if (components) return { flags: CARD, components, allowed_mentions: { parse: [] } };
  const message = { content, embeds, allowed_mentions: { parse: [] } };
  const file = picture && (await env.PROFILES.get(hiddenPicture(id), "arrayBuffer"));
  if (!file) return message;
  const form = new FormData();
  form.append("payload_json", JSON.stringify({ ...message, embeds: [{ ...embeds[0], image: { url: `attachment://${picture.filename}` } }], attachments: [{ id: 0, filename: picture.filename, description: picture.description }] }));
  form.append("files[0]", new Blob([file], { type: "image/png" }), picture.filename);
  return form;
}
// The next part of taking a hidden course's name out of Ballkyrie's posts, newest first in each channel, for as many
// calls as there are. It's kept in the job where it got to, and which ones Discord wouldn't change.
async function hidePosts(env, c, job, bot, calls) {
  const token = env.DISCORD_BOT_TOKEN;
  // The second look only goes back to a little before it was hidden
  const since = job.again ? job.from - HIDE_AGAIN : Date.parse(c.sentAt || "") || 0;
  const change = async (channel, posts) => {
    const all = [];
    for (const post of posts) {
      const to = post.author && post.author.id === bot && (hasEmbed(post) || boxOf(post)) && withoutName(post, c), cost = to ? (pictureOf(post) ? 3 : 1) : 0;
      if (cost > calls.left - 1) break; // 1: keeping what they were
      calls.left -= cost;
      all.push({ post, to });
    }
    const about = all.filter((x) => x.to);
    if (about.length) {
      calls.left--;
      // Not for one that's deleted and can't be restored
      if (!isPurged(c) || c.back) await env.PROFILES.put(hiddenPosts(c.id) + about[0].post.id, JSON.stringify(await Promise.all(about.map(async ({ post }) => {
        const picture = await keepPicture(env, post).catch((e) => { console.error(`course ${c.n}: couldn't keep a post's picture: ${(e && e.message) || e}`); return null; });
        return { channel, id: post.id, ...(hasEmbed(post) ? { content: post.content || "", embeds: [plainEmbed(post.embeds[0])] } : { components: plainParts(post.components) }), ...(picture ? { picture } : {}) };
      }))));
      for (const { post, to } of about) {
        const took = await changeOn(env, "PATCH", `/channels/${channel}/messages/${post.id}`, { ...to, allowed_mentions: { parse: [] } }, `a post about course ${c.n}`);
        job.failed = job.failed.filter((f) => f.id !== post.id);
        if (took) job.done++; else job.failed.push({ channel, id: post.id, tried: job.at });
      }
    }
    return all.length;
  };
  for (const channel of new Set(HIDE_CHANNELS.map((k) => env[k]).filter(Boolean))) {
    while (job.before[channel] !== "" && calls.left > 1) {
      calls.left--;
      const page = await discord(token, `/channels/${channel}/messages?limit=100${job.before[channel] ? `&before=${job.before[channel]}` : ""}`).catch(() => null);
      if (!Array.isArray(page)) { job.stuck = true; break; } // it's read again next time
      const looked = await change(channel, page);
      if (looked < page.length) { if (looked) job.before[channel] = page[looked - 1].id; break; }
      const last = page[page.length - 1];
      job.before[channel] = page.length < 100 || Date.parse(last.timestamp) < since ? "" : last.id;
    }
  }
  // The ones it wouldn't change before. One that's gone since needs nothing.
  for (const f of [...job.failed]) {
    if (f.tried === job.at || calls.left < 6) continue;
    calls.left--;
    const post = await discord(token, `/channels/${f.channel}/messages/${f.id}`).catch(() => f);
    if (post === f) continue;
    job.failed = job.failed.filter((x) => x.id !== f.id);
    if (post) await change(f.channel, [post]);
  }
  return !job.failed.length && [...new Set(HIDE_CHANNELS.map((k) => env[k]).filter(Boolean))].every((channel) => job.before[channel] === "");
}
// The next part of putting them back as they were → whether they all are
async function showPosts(env, c, job, calls) {
  calls.left--;
  const { keys } = await env.PROFILES.list({ prefix: hiddenPosts(c.id) });
  job.failed = [];
  let all = true;
  for (const { name } of keys) {
    if (calls.left < 7) return false;
    calls.left -= 2; // reading them, and saving what's left
    const kept = (await env.PROFILES.get(name, "json")) || [], back = [];
    for (const k of kept) {
      const cost = k.picture ? 3 : 1;
      if (cost > calls.left) break;
      calls.left -= cost;
      if (await changeOn(env, "PATCH", `/channels/${k.channel}/messages/${k.id}`, await asItWas(env, k), `a post about course ${c.n}`)) back.push(k); else job.failed.push({ channel: k.channel, id: k.id });
    }
    const left = kept.filter((k) => !back.includes(k));
    await (left.length ? env.PROFILES.put(name, JSON.stringify(left)) : env.PROFILES.delete(name));
    await Promise.all(back.filter((k) => k.picture).map((k) => env.PROFILES.delete(hiddenPicture(k.id)).catch(() => {})));
    job.done += back.length;
    if (left.length) all = false;
  }
  return all;
}
// Forgets what a course's posts were, once nobody can put it back
async function forgetPosts(env, id) {
  if (!env.PROFILES) return;
  for (const { name } of (await env.PROFILES.list({ prefix: hiddenPosts(id) })).keys) {
    await Promise.all(((await env.PROFILES.get(name, "json")) || []).filter((k) => k.picture).map((k) => env.PROFILES.delete(hiddenPicture(k.id))));
    await env.PROFILES.delete(name);
  }
}
const newJob = (id, hide) => ({ id, hide, from: Date.now(), at: 0, before: {}, failed: [], done: 0, took: [], left: [], more: false, again: false });
// Does the next part of hiding course c on Discord, or putting it back → { took (of ON_DISCORD, this time), all (whether
// everything's done for now) }, with where it got to in the job
async function hideOnDiscord(env, c, job, most) {
  const calls = { left: most };
  job.at = Date.now();
  job.stuck = false;
  const kept = ((await privateCourses(env, true)).courses[c.id] || {}).discord || {};
  const keep = async (discord) => {
    const saved = await editPrivateCourses(env, (data) => {
      const { discord: old, ...rest } = data.courses[c.id] || {};
      data.courses[c.id] = { ...rest, ...(Object.keys(discord).length ? { discord } : {}) };
      return { message: `chore: what course ${c.n} was on Discord` };
    });
    if (saved.error) throw new Error("couldn't keep what it was on Discord");
  };
  let took = [], bot = "";
  if (job.hide) {
    const read = await readDiscord(env, c.n, kept), was = { ...kept, ...read.was };
    bot = read.bot;
    // What they were is kept before any of it's changed. Not for one that's deleted: what it was is kept already, or never was.
    if (!isPurged(c) && JSON.stringify(was) !== JSON.stringify(kept)) await keep(was);
    took = await setDiscord(env, c, Object.fromEntries(Object.entries(read.was).map(([k, v]) => [k, read.off.includes(k) || (k === "role" && read.off.includes("answer")) ? v : null])), bot, false);
    job.left = [...read.missed, ...read.off.filter((k) => !took.includes(k))];
    took = took.filter((k) => read.off.includes(k));
  } else if (Object.keys(kept).length) {
    took = await setDiscord(env, c, kept, "", true);
    const left = Object.fromEntries(Object.entries(kept).filter(([k]) => !took.includes(k)));
    if (took.length) await keep(left);
    job.left = Object.keys(left);
  } else job.left = [];
  job.took = [...new Set([...job.took, ...took])];
  const posts = !env.PROFILES || (job.hide ? !!bot && (await hidePosts(env, c, job, bot, calls)) : await showPosts(env, c, job, calls));
  return { took, all: posts && !job.left.length && !job.stuck };
}
async function saveJob(env, job, done = false) {
  if (!env.PROFILES) return;
  const all = ((await env.PROFILES.get(HIDING, "json").catch(() => null)) || []).filter((j) => j.id !== job.id).concat(done ? [] : [job]);
  await (all.length ? env.PROFILES.put(HIDING, JSON.stringify(all)) : env.PROFILES.delete(HIDING));
}
// The cron's part: the next one of the courses there's something left to do for → whether there was one
async function workOnHiding(env) {
  if (!env.PROFILES || env.NOTIFY_PLAYERS !== "on" || !env.DISCORD_BOT_TOKEN) return false;
  const jobs = await env.PROFILES.get(HIDING, "json");
  if (!Array.isArray(jobs) || !jobs.length) return false;
  if (Date.now() < (Number(await env.PROFILES.get(DISCORD_WAIT)) || 0)) return false; // Discord asked to be left alone
  let job = jobs.reduce((a, b) => (b.at < a.at ? b : a));
  const { raw } = await readData(env, await runsApi(env), COURSES_FILE);
  const c = loadList(raw).courses.find((x) => x && x.id === job.id);
  if (!c) { await saveJob(env, job, true); return true; }
  const hide = isHidden(c) || isPurged(c);
  if (hide !== job.hide) job = newJob(job.id, hide); // hidden or put back since
  const { all } = await hideOnDiscord(env, c, job, HIDE_CALLS.cron).catch((e) => { console.error(`course ${job.id} on Discord: ${(e && e.message) || e}`); return { all: false }; });
  const old = Date.now() - job.from;
  const looked = Object.keys(job.before).length > 0 && Object.values(job.before).every((x) => x === "") && !job.stuck;
  if (job.hide && !job.again && looked && old >= HIDE_AGAIN) Object.assign(job, { again: true, before: {} }); // the second look
  else if (all && (job.again || !job.hide) && old >= HIDE_AGAIN) { await saveJob(env, job, true); return finishHiding(env, c, job, true); }
  else if (old >= HIDE_FOR && (job.failed.length || job.left.length || job.stuck)) { await saveJob(env, job, true); return finishHiding(env, c, job, false); }
  if (!all) job.more = true;
  await saveJob(env, job);
  return true;
}
// The log's last line about it, when there was more to do than what the first one says
async function finishHiding(env, c, job, all) {
  if (!all || job.more) await logLine(env, `course ${c.id}`, {
    title: `Course ${c.n} ${job.hide ? "hidden" : "put back"} on Discord${all ? "" : ", but not all of it"}: ${titleSafe(c.name)}`,
    color: all ? GREEN : RED,
    description: discordSaid(job, job.took, all ? "" : "failed").slice(0, 4000),
  });
  return true;
}
// What the log says about it. took: of ON_DISCORD; then: "more" when the rest is still to come, or "failed" when it's given up on
function discordSaid(job, took, then) {
  const posts = job.done ? [`${job.done} post${job.done === 1 ? "" : "s"}`] : [], others = ["role", "answer"].filter((k) => took.includes(k)).map((k) => ON_DISCORD[k]);
  const back = [...(took.includes("forums") ? [ON_DISCORD.forums] : []), ...others, ...posts];
  const links = job.failed.map((f) => `https://discord.com/channels/${GUILD_ID}/${f.channel}/${f.id}`);
  return [
    ...(job.hide ? [took.includes("forums") && "Its forums on Discord are private: only moderators and admins see them", (others.length || posts.length) && `On Discord, “${NO_NAME}” now: ${listed([...others, ...posts])}`]
      : [back.length && `Back as they were on Discord: ${listed(back)}`]),
    then === "more" && "Still working on the rest. There’ll be another line here once it’s done.",
    then === "failed" && `⚠️ Couldn’t change this in an hour of trying, so do it by hand: ${listed([...job.left.map((k) => ON_DISCORD[k]), ...(links.length ? ["these posts"] : []), ...(!links.length && !job.left.length ? ["its older posts"] : [])])}`,
    then === "failed" && links.slice(0, 20).join("\n"),
  ].filter(Boolean).join("\n");
}

/* ---------- Hiding a course ----------
   A course is published as soon as it's sent, so when one has a bad name, say, moderators can take it off the site until
   an admin looks at it: Hide, on its own page, with a reason. Its line's status is "hidden" then, with "hiddenAt", and
   "was": "deleted" on one that was archived already. The site, the ratings, and the game repo's tools only take the
   courses with "approved" (or "deleted", for the archived ones), so it's off the courses list, its page, and its boards,
   nobody can send runs for it or change it, and its runs count for nothing. They stay in runs.json, so it's all back as
   it was once an admin puts it back. An admin can delete it completely instead (deleteCourse, with purge).
   Moderators can't hide one that's a moderator's, an admin's, or the owner's (sent by them, or tagging them), one of
   Ballkour's own that nobody sent, or one an admin put back ("shown": true on its line, until its sender or a maker
   changes it). Who hid it and why are kept privately (see "Private data"). Nothing's posted where everyone sees it, as
   the name may be why: it goes in the log on Discord (see "The log"), and whoever sent it gets a DM. Its forums there
   go private, and its name comes off everything else there (see "A hidden course on Discord").
   With block: true, whoever sent it is blocked too (see "What moderators and admins can change about a player"), without
   saying who that is, as a course that says Anonymous has nobody to open the panel of.
     POST /api/courses/hide     { id, reason, block } → { ok, blocked } or { error }: login, bad (not a moderator or admin),
                                gone (not on the list), reason (needed, up to 300 characters), admin (only an admin can hide it), rate, or off
                                { id, show: true } (admins) puts it back → { ok }
     GET  /api/courses/hidden   → { courses: [{ id, n, name, author, makers, map, at, by, byName, reason, blocked (whether whoever
                                sent it is) }] }, for moderators and admins */
async function hideCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const { origin } = new URL(request.url);
  if (request.headers.get("Origin") !== origin) return answer(403, { error: "bad" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  // Discord is asked right then, so taking the role away takes this away too
  const staff = await staffOf(env, user), admin = staff === "admin";
  if (!staff) return answer(403, { error: "bad" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const id = String(body.id || ""), show = body.show === true, reason = oneLine(body.reason, 301);
  if (!/^\d{1,9}$/.test(id)) return answer(400, { error: "bad" });
  if (show && !admin) return answer(403, { error: "admin" });
  if (!show && (!reason || reason.length > 300)) return answer(400, { error: "reason" });
  let headers, list, priv;
  try {
    headers = await runsApi(env);
    list = loadList((await readData(env, headers, COURSES_FILE)).raw).courses;
    priv = await privateCourses(env, true);
  } catch (e) { console.error(`course hide: ${e.message}`); return answer(502, { error: "off" }); }
  const right = show ? isHidden : (c) => isApproved(c) || isRetired(c);
  const before = list.find((c) => c && c.id === id);
  if (!right(before)) return answer(404, { error: "gone" });
  const sender = senderIn(priv, before);
  if (!admin) {
    if (!sender || before.shown) return answer(403, { error: "admin" });
    let theirs;
    try { theirs = (await Promise.all([...new Set([sender, ...(before.makers || []).map((m) => m.id)])].map((x) => isStaff(env, x)))).some(Boolean); } catch (e) {
      console.error(`course ${id}: couldn't tell if it's a moderator's or admin's: ${(e && e.message) || e}`);
      return answer(502, { error: "off" });
    }
    if (theirs) return answer(403, { error: "admin" });
  }
  // Its in-game top 10, which the cached copy hasn't while it's hidden
  let board = null;
  if (show) try { board = (await readData(env, headers, boardOf(before))).raw; } catch (e) { console.error(`course ${id}: couldn't read its board: ${e.message}`); return answer(502, { error: "off" }); }
  let course = null, files = false; // files: whether its files are still set aside (see "Restoring a course")
  const at = stamp();
  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const i = data.courses.findIndex((c) => c && c.id === id), c = data.courses[i];
    if (!right(c)) return { error: "gone", status: 404 };
    const { was, hiddenAt, shown, discord: old, off, ...rest } = c;
    files = !!off;
    course = data.courses[i] = show ? { ...rest, status: was || "approved", shown: true } : { ...rest, status: "hidden", hiddenAt: at, ...(c.status === "deleted" ? { was: "deleted" } : {}) };
    // Not its name, which may be why
    return { message: `chore(courses): ${show ? "put back" : "hide"} course ${c.n}, from ballkour.com by ${user.name}` };
  });
  if (saved.error) return answer(saved.status, { error: saved.error });
  await logPrivately(env, course, sender, user, at, show ? "show" : "hide", { hidden: show ? undefined : { at, by: user.id, byName: user.name, reason } });
  await showList(env, saved.text, null, board === null ? {} : { [boardOf(course)]: board }).catch((e) => console.error(`course hide: couldn't update the cached copy: ${(e && e.message) || e}`));
  // Hidden before course.yml had added its files, which it only does for a published one
  if (show && (files || board === null) && isApproved(course)) ctx.waitUntil(startCourseWorkflow(env, course, files ? "update" : ""));
  const blocked = !show && body.block === true && (await blockSender(env, sender, user, admin, reason).catch((e) => { console.error(`course ${id}: couldn't block its sender: ${(e && e.message) || e}`); return false; }));
  // The first part of changing it on Discord, which the cron goes on with (see "A hidden course on Discord"), then the
  // log and the DM
  const change = async () => {
    if (env.NOTIFY_PLAYERS !== "on" || !env.DISCORD_BOT_TOKEN) return "";
    const job = newJob(id, !show);
    await saveJob(env, job); // first, so the cron does it all if this doesn't get to
    const { all } = await hideOnDiscord(env, course, job, show ? HIDE_CALLS.show : HIDE_CALLS.hide).catch((e) => { console.error(`course ${id} on Discord: ${(e && e.message) || e}`); return { all: false }; });
    job.more = !all;
    await saveJob(env, job);
    return discordSaid(job, job.took, all ? "" : "more");
  };
  ctx.waitUntil(change().then((said) => afterHide(env, { ...course, discord: sender }, user, staff, show, reason, blocked, origin, said)).catch((e) => console.error(`course ${id}: couldn't say that it's ${show ? "back" : "hidden"}: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, ...(show ? {} : { blocked }) });
}
// Blocks whoever sent a course → whether they're blocked now
async function blockSender(env, sender, user, admin, reason) {
  if (!env.PROFILES || !sender || sender === user.id) return false;
  const was = await playerRules(env, sender);
  if (was.blocked) return true;
  await saveRules(env, sender, { ...was, blocked: true, ...(admin ? { admin: { ...was.admin, blocked: true } } : {}) }, ["blocked"], user, reason);
  return true;
}
// What goes in the log, and the DM to whoever sent it (mine)
async function afterHide(env, c, user, staff, show, reason, blocked, site, said) {
  const name = titleSafe(c.name), why = show ? {} : { fields: [{ name: "Reason", value: mdSafe(reason).slice(0, 1024) }] };
  const look = { color: show ? GREEN : YELLOW, ...(show ? { url: `${site}/courses/${c.n}` } : {}), ...why };
  await logLine(env, `course ${c.id}`, {
    ...look,
    title: `Course ${c.n} ${show ? "put back" : "hidden"}: ${name}`,
    description: [`${makersLine(c)}`, `Map: ${MAP_FLAGS[c.map][0]} ${MAP_FLAGS[c.map][1]}`, show ? "" : `An admin can put it back or delete it at ${site}/runs`, said, blocked ? "Whoever sent it is blocked from sending runs, courses, and legacy run claims" : ""].filter(Boolean).join("\n"),
    footer: { text: `By ${user.name}` },
  });
  if (!c.discord || c.discord === user.id) return;
  await tellPlayer(env, c.discord, {
    allowed_mentions: { parse: [] },
    embeds: [{
      ...look,
      title: `Your course ${c.n}, ${name}, ${show ? "is back on ballkour.com" : "was hidden"}`,
      description: show ? "An admin put it back, with its boards and runs as they were."
        : `${aStaff(staff)} took it off ballkour.com until an admin looks at it.${blocked ? " You can’t send runs, courses, or legacy run claims any more." : ""}\n\nIf you think it’s a mistake, open a ticket on our Discord here: <#${TICKETS_CHANNEL}>`,
    }],
  }, `course ${c.id}`);
}
async function hiddenCourses(request, env, ctx) {
  if (!(await staffOf(env, await readSession(request, env), 60))) return answer(403, { error: "bad" });
  const list = listOf((await gameInfo(env, ctx)).files).courses.filter(isHidden);
  if (!list.length) return answer(200, { courses: [] });
  let priv;
  try { priv = await privateCourses(env); } catch (e) { console.error(`hidden courses: ${e.message}`); return answer(502, { error: "off" }); }
  const stopped = new Set(await playersWith(env, "blocked"));
  return answer(200, { courses: list.map((c) => {
    const { at = c.hiddenAt || "", by = "", byName = "", reason = "" } = (priv.courses[c.id] || {}).hidden || {};
    return { id: c.id, n: c.n, name: c.name, author: c.author, makers: c.makers || [], map: c.map, at, by, byName, reason, blocked: stopped.has(senderIn(priv, c)) };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at))) });
}

/* ---------- Marking a course broken ----------
   Any course can be marked broken, say when a map update breaks its route, and marked fixed again once it works:
   by whoever sent it (see "Private data"), a maker it tags, or an admin, in the Edit form, on its own or with other changes
   (/api/courses/edit's broken and brokenReason). Marking it broken needs a reason. While it's broken, it shows Broken (with the reason) on the site and its board's picture on Discord, and
   it counts for no rating, the same as a course whose own code is broken (its line's "broken": Paraíso, 8), and
   remakes too: Ballkyrie's leaderboard code reads the same file (BROKEN in its boards.mjs). Its runs and boards stay, and runs
   can still be sent for it, as one played before it broke can still come in.
   The marks are in leaderboards/broken.json on the data branch, one course a line, by number:
     { "courses": { "16": { "reason", "at", "by": "sender", "maker" (one it tags; its sender, before December 2026), or "admin" }, … } }
   Who did it is kept privately (see "Private data"); Ballkyrie posts each mark and fix in
   COURSE_EDITS_CHANNEL with who did it (in the change's own post, when it came with other changes, see editPost),
   which pings the makers it tags; a sender who isn't one of them gets someone else's mark or fix in a DM. It's no step for Undo.
   withBroken gives each marked course in the game data its brokenMark ({ reason, at }). Saving it starts
   Ballkyrie's leaderboard code (it's under leaderboards/), which gives out the rating roles again. A course that's broken in
   courses.json is only fixed there, so it can't be marked here (error "hand"). */
function loadBroken(raw) {
  let data;
  try { data = raw === null || raw === undefined ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  if (!data.courses || typeof data.courses !== "object" || Array.isArray(data.courses)) data.courses = {};
  return data;
}
function dumpBroken(data) {
  const ns = Object.keys(data.courses).sort((a, b) => Number(a) - Number(b));
  return `{\n  "courses": {` + (ns.length ? "\n" + ns.map((n) => `    ${JSON.stringify(n)}: ${JSON.stringify(data.courses[n])}`).join(",\n") + "\n  " : "") + "}\n}\n";
}
// The marks in the game data's broken.json, by number: { reason, at } (none when it can't be read)
function brokenOf(files) {
  let data;
  try { data = loadBroken(files && files[BROKEN_FILE]); } catch (e) { return {}; }
  return Object.fromEntries(Object.entries(data.courses).filter(([n, m]) => /^\d{1,9}$/.test(n) && m && typeof m.reason === "string")
    .map(([n, m]) => [n, { reason: m.reason, at: String(m.at || "") }]));
}
// The game data with each marked course's brokenMark, and none on the others (one marked fixed since)
function withBroken(d) {
  const marks = brokenOf(d.files);
  for (const c of Array.isArray(d.courses) ? d.courses : []) {
    if (c && marks[c.n]) c.brokenMark = marks[c.n];
    else if (c) delete c.brokenMark;
  }
  return d;
}
// Marks course c (its line) broken, with reason, or fixed, in broken.json, for editCourse → { mark } (mark: its mark,
// or null once it's fixed; same: it was that way already, as someone else just did it) or { error, status }
// who, as: who did it (see namedAs and editorOf)
async function saveBroken(env, c, broken, reason, who, as) {
  let mark = null;
  const saved = await editData(env, BROKEN_FILE, loadBroken, dumpBroken, (data) => {
    const had = data.courses[c.n];
    if (broken === !!had) { mark = had || null; return { skip: true }; }
    if (broken) mark = data.courses[c.n] = { reason, at: stamp(), by: as };
    else delete data.courses[c.n];
    return { message: `chore(courses): mark course ${c.n} ${broken ? "broken" : "fixed"}, from ballkour.com by ${who.name}` };
  });
  if (saved.error) return saved;
  if (saved.skip) return { mark, same: true };
  await showBroken(env, saved.text).catch((e) => console.error(`course ${c.n} broken: couldn't update the cached copy: ${(e && e.message) || e}`));
  return { mark };
}
// The cached game data with the new broken.json, straight away, like showList
async function showBroken(env, text) {
  const copy = text && (await latestCopy(env, "game"));
  if (!copy) return;
  const d = JSON.parse(copy);
  d.files[BROKEN_FILE] = text;
  await saveCopy(env, "game", 60, JSON.stringify(withBroken(d)));
}
// Its post in COURSE_EDITS_CHANNEL: in red with the reason quoted at the top when it's marked broken (mark), or in green
// once it's fixed, with who did it, like a change's (see courseCard). mine: the DM
// to its sender, when someone else did it and the post doesn't ping them.
function brokenPost(c, mark, reason, user, admin, site, mine) {
  const link = `${site}/courses/${c.n}`;
  const name = titleSafe(c.name);
  const who = c.discord ? byWho(c, user, admin) : `<@${user.id}>${admin ? " (admin)" : ""}`;
  const e = {
    title: mine ? `Your course ${c.n} ${c.flag ? `${c.flag} ` : ""}${name} was marked ${mark ? "broken" : "fixed"}` : `Course ${c.n} ${mark ? "marked broken" : "fixed"}: ${name}`,
    url: link,
    color: mark ? RED : GREEN,
    ...(mark ? { description: `**Why**\n>>> ${mdSafe(mark.reason)}` } : reason ? { description: `>>> ${mdSafe(reason)}` } : {}),
    fields: [
      { name: mark ? "Marked broken by" : "Marked fixed by", value: who, inline: true },
      // A field rather than the footer, like deletePost's
      { name: "What happens now", value: mark ? "It doesn't count for the ratings while it's broken. Its runs stay, and runs can still be sent for it."
        : "It counts for the ratings again.", inline: false },
    ],
  };
  return mine ? { allowed_mentions: { parse: [] }, embeds: [{ ...e, timestamp: new Date().toISOString() }], components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open course", url: link }] }] } : courseCard(c, e);
}
// edited: it came with other changes, whose post says it (see editPost), so only the DM is sent
async function afterBroken(env, c, mark, reason, user, admin, site, edited = false) {
  if (!edited) await postUpdate(env, c, brokenPost(c, mark, reason, user, admin, site, false));
  if (c.discord && c.discord !== user.id && !senderTagged(c)) await tellPlayer(env, c.discord, brokenPost(c, mark, reason, user, admin, site, true), `course ${c.n}`);
}

/* ---------- Archiving a course's runs ----------
   A change to a course's layout (see editCourse) can archive its runs: they were run on a course that isn't there any more, so they come off its boards
   onto a legacy board of its own, and its boards start empty. A course can be archived more than once, each time onto
   a new legacy board, numbered from 1. Each one shows under the course's Legacy tab with the days it covers, from the
   day the course was published (1–15, which weren't: its oldest run's day) or its last archive, to the day it was
   archived, on the board and its picture, and counts in the Legacy rating as a board of its own, like the
   legacy boards from before 2026-04-29 (the page's legacyOf, and Ballkyrie's loadCourses({ legacy: true })),
   which the Legacy roles on our Discord go by. It's all one commit on the data branch, like a change of name (see
   "Changing your name on the boards"), so the bot never sees half of it:
     runs.json      the course's runs, regular and assisted, go from "runs" to "archived", each with "archive": its
                    number. A run that was waiting for a check then goes there too once a moderator approves it (see
                    review), as it was run on that layout. Top-10 runs that are only in its in-game top 10, from
                    before runs were sent from the website (1–15's), go there too, with "board": true and no id
                    (boardOnlyRuns).
     history.json   the course's "archives" gets { "i" (its number), "from", "to" (days, YYYY-MM-DD), "at" (when),
                    "name" (the course's then), "reason", "boards", and "assisted" (the boards posted until then, which
                    come off the course's own) }
     leaderboards/<slug>.opy   its in-game top 10 starts empty again (boardStub; Paraíso's (8) .json, an empty list)
   The runs keep their ids, so their pages still work, and say they're on a legacy board. */
// The archive a run sent at sentAt was run on: the first of course n's archives (in history.json's data) made after
// it, or 0 when it's from the course as it is now
function archiveOf(history, n, sentAt) {
  const list = history && history[n] && Array.isArray(history[n].archives) ? history[n].archives : [];
  const a = list.find((x) => x && typeof x.at === "string" && String(sentAt || "") < x.at);
  return a && Number.isInteger(a.i) ? a.i : 0;
}
// A course's runs that are only in its in-game top 10 (file: its text), from before runs were sent from the website
// (1–15's; every run on a course published since was sent), for its archive: its regular top 10's rows that aren't
// among its runs in runs.json (sent, or taken off), with their dates and videos. A remake's file is
// OverPy (lb[i] and lbRunInfo, as Ballkyrie's game-boards.mjs writes them), Paraíso's (8) a JSON list.
function boardOnlyRuns(path, file, runs, n) {
  const known = [...listIn(runs.runs, n), ...listIn(runs.removed, n), ...listIn(runs.pending, n)].filter((r) => r && r.mode !== ASSISTED);
  let rows = [];
  if (typeof file === "string" && path.endsWith(".json")) {
    try { const list = JSON.parse(file); rows = Array.isArray(list) ? list : []; } catch (e) { rows = []; }
  } else if (typeof file === "string") {
    const byRank = [];
    for (const m of file.matchAll(/(?<![A-Za-z0-9_])lb\[(\d+)\]\s*=\s*"([^"]*)"(?:[ \t]*#[ \t]*discord:[ \t]*(\d{17,20})\b)?/g)) {
      const [name, time, miss] = m[2].split(",").map((x) => x.trim());
      if (name && /^\d{1,2}:\d{2}\.\d{2}$/.test(time) && /^\d+$/.test(miss)) byRank[Number(m[1])] = { name, ...(m[3] ? { discord: m[3] } : {}), time, mistakes: Number(miss), date: "", video: "" };
    }
    for (const m of file.matchAll(/(?<![A-Za-z0-9_])lbRunInfo\(\s*(\d+)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)/g)) {
      const r = byRank[Number(m[1])];
      if (!r) continue;
      r.date = /^\d{4}-\d{2}-\d{2}$/.test(m[2]) ? m[2] : "";
      if (/^[a-z0-9.-]+\.[a-z]{2,}(\/[^\s"'<>]*)?$/i.test(m[3])) r.video = `https://${m[3]}`;
    }
    rows = byRank.filter(Boolean);
  }
  return rows.filter((r) => r && typeof r.name === "string" && /^\d{1,2}:\d{2}\.\d{2}$/.test(r.time || "") && !known.some((k) => sameRun(k, { discord: "", ...r })))
    .map((r) => ({ name: r.name, ...(r.discord ? { discord: r.discord } : {}), time: r.time, ...(Number.isInteger(r.ground) ? { ground: r.ground } : { mistakes: Number(r.mistakes ?? r.miss) || 0 }),
      date: String(r.date || ""), video: String(r.video || ""), board: true }));
}
// Archives course c's runs (its line in the course list, as it is before the change) → { i, from, to, runs (how many) },
// null when there's nothing to archive, or throws. retired: for a deletion (see "Deleting a course"), marked retired,
// and made even with nothing on it, as the course's line names it.
async function archiveRuns(env, headers, c, reason, user, retired = false) {
  const [owner, repo] = REPO.split("/");
  // Its in-game top 10
  const board = boardOf(c);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { head, files } = await boardFiles(env, headers, [board]);
    const runs = loadRuns(files[RUNS_FILE] ?? null), history = loadHistory(files[HISTORY_FILE] ?? "{}");
    const e = history[c.n] && typeof history[c.n] === "object" ? history[c.n] : (history[c.n] = { course: c.name });
    const archives = Array.isArray(e.archives) ? e.archives : (e.archives = []);
    const i = archives.length + 1, at = stamp(), to = at.slice(0, 10);
    // Its runs that are only in its in-game top 10 go on the archive too
    const fromBoard = boardOnlyRuns(board, files[board], runs, c.n);
    // No runs, none waiting for a check (they'd go there once approved), and no boards posted: no empty legacy board
    const waiting = listIn(runs.pending, c.n);
    // One that an undo or a restore put on the course's boards (see swapArchive) goes there with them
    for (const r of waiting) if (r.archive === 0) r.archive = i;
    if (!retired && ![listIn(runs.runs, c.n), fromBoard, waiting, e.boards, e[ASSISTED]].some((x) => Array.isArray(x) && x.length)) return null;
    // Its days start where its last archive's ended, or when it was published, or for one of 1–15, which weren't,
    // its oldest run's day
    const oldest = [...listIn(runs.runs, c.n), ...fromBoard, ...waiting].map((r) => String(r.date || r.sentAt || "").slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()[0];
    const from = archives.length ? archives[archives.length - 1].to : String(c.sentAt || oldest || at).slice(0, 10);
    archives.push({ i, from, to, at, name: c.name, ...(reason ? { reason } : {}), ...(retired ? { retired: true } : {}),
      boards: Array.isArray(e.boards) ? e.boards : [], [ASSISTED]: Array.isArray(e[ASSISTED]) ? e[ASSISTED] : [] });
    e.boards = [];
    e[ASSISTED] = [];
    const list = listIn(runs.runs, c.n);
    const moved = [...list, ...fromBoard].map((r) => ({ ...r, archive: i }));
    list.splice(0, list.length);
    listIn(runs.archived, c.n).push(...moved);
    const next = { [RUNS_FILE]: dumpRuns(runs), [HISTORY_FILE]: dumpHistory(history), [board]: board.endsWith(".json") ? "[]\n" : boardStub(c.slug) };
    try {
      await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
        input: {
          branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: dataBranch(env) },
          expectedHeadOid: head,
          message: { headline: `chore(courses): archive course ${c.n} ${c.name}'s ${moved.length} runs as its legacy board ${i} (${from} to ${to})${retired ? ", as it's taken out of the game" : ""}, by ${user.name}` },
          fileChanges: { additions: await sealedFiles(env, next) },
        },
      });
    } catch (err) {
      // The branch moved on since it was read: read it again
      if (/expect/i.test(err.message) && attempt < 2) continue;
      throw err;
    }
    // The site shows it straight away, like a saved run (see showSaved)
    try {
      const copy = await latestCopy(env, "game");
      if (copy) {
        const d = JSON.parse(copy);
        Object.assign(d.files, next);
        await saveCopy(env, "game", 60, JSON.stringify(d));
      }
    } catch (err) { console.error(`course ${c.id}: couldn't update the cached copy after archiving: ${(err && err.message) || err}`); }
    return { i, from, to, runs: moved.length };
  }
  throw new Error("the data branch kept moving");
}

/* ---------- Undoing a change ----------
   Each change to a course (editCourse) can be undone, and an undone one redone, a step at a time, say when the wrong
   layout went up: by whoever can change it (its sender, the makers it tags, and admins). Each change keeps what it changed from in its
   course's line in courses.json, in "undo" (the last UNDO_STEPS):
     { "at", "changed" (its fields, as in "edits"), "was" (the keys of the line those fields are kept in, as they
       were: FIELD_KEYS, where one that wasn't there isn't either), "swap": { "i", "meta" } (when its runs were
       archived, see below) }
   Undo puts the last one's back, and moves it to "redo", with what it put back over, so Redo can put that back
   again; a new change empties "redo". As the lists only ever go back and forth a step at a time, each step's "was"
   only has to say what its fields were. Undoing a new layout of one of 1–15 back to the one it was made with leaves
   no export, and course.yml puts that layout back from original/ in its folder. Each undo and redo is a change like
   the others: it's in "edits" (with "undo" or "redo": true), it starts course.yml again when the files change, and Ballkyrie posts
   it in COURSE_EDITS_CHANNEL.
   A change whose runs were archived (see "Archiving a course's runs") swaps them back as it's undone (swapArchive):
   its legacy board's runs go back on the course's boards, and the runs sent since the change go on that legacy board
   in their place. When there were none, and it's the course's last archive, the legacy board goes, so a layout put up
   by mistake and undone straight away leaves nothing behind. Redo swaps them again (making the legacy board again, if
   it went).
     Each undo and redo needs a reason (up to 300 characters), which is kept in its "edits" entry and posted with it.
     POST /api/courses/undo   { id, redo: true to redo, reason } → { ok, course (its line), changed, swapped } or
                              { error }: login, reason, gone, mine, step (nothing to undo
                              or redo), moved (it changed since it was read), same (its layout is another course's now,
                              with its n), lost (its export isn't on the data branch any more), rate, off, or bad
   swapped: { i, back (runs back on its boards), away (runs onto the legacy board), from, to, removed (the legacy board
   went) } */
const UNDO_STEPS = 20;
// Which keys of a course's line each field of a change is kept in (its flag goes with its map)
// (a new layout takes its moved lobby off, and moves its text hints to its checkpoints, so undoing it puts those back too)
const FIELD_KEYS = { name: ["name"], author: ["author", "makers"], map: ["map"], layout: ["export", "cps", "hints", "hinted", "shape", "elements", "team", "lobby", "hintTexts"],
  lobby: ["lobby"], hintTexts: ["hintTexts"], difficulty: ["difficulty"], description: ["description"], video: ["video"] };
const keysOf = (changed) => [...new Set((Array.isArray(changed) ? changed : []).flatMap((k) => FIELD_KEYS[k] || []))];
// Line x's keys for those fields, as they are
const keptOf = (x, changed) => Object.fromEntries(keysOf(changed).filter((k) => x && x[k] !== undefined).map((k) => [k, structuredClone(x[k])]));
// Line x with those keys as kept (one that wasn't there comes off) → x
function putKept(x, changed, kept) {
  for (const k of keysOf(changed)) { if (kept && kept[k] !== undefined) x[k] = structuredClone(kept[k]); else delete x[k]; }
  return x;
}
// A step that puts line x's changed fields back (swap: the legacy board its runs swap with)
const stepOf = (x, changed, at, swap) => ({ at, changed, was: keptOf(x, changed), ...(swap ? { swap } : {}) });
// Whether an export is still on the data branch (a deleted course's comes off, see "Deleting a course")
async function exportThere(env, headers, hash) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${EXPORTS_DIR}/${hash}.txt?ref=${dataBranch(env)}`, {
    method: "HEAD", headers, signal: AbortSignal.timeout(8000),
  });
  if (r.status === 404) return false;
  if (!r.ok) throw new Error(`its export: GitHub said ${r.status}`);
  return true;
}
// A course's in-game top 10 with these runs in it (the runs that were only there, back from a legacy board, see
// swapArchive), laid out the way Ballkyrie's game-boards.mjs writes it, which then puts its runs from the
// website in with them. Paraíso's (8) is a JSON list.
function boardWith(board, slug, rows) {
  const third = (r) => (Number.isInteger(r.ground) ? { ground: r.ground } : { mistakes: Number(r.mistakes) || 0 });
  if (board.endsWith(".json")) return JSON.stringify(rows.map((r) => ({ name: r.name, time: r.time, ...third(r), date: r.date || "", video: r.video || "", ...(r.discord ? { discord: r.discord } : {}) })), null, 2) + "\n";
  if (!rows.length) return boardStub(slug);
  const top = rows.slice(0, 10);
  return `#!mainFile "../src/courses/${slug}/${slug}.opy"\n\nrule "Leaderboard":\n    @Condition isEditorOn == false\n    lb = []\n` +
    top.map((r, i) => `    lb[${i + 1}] = "${r.name.toUpperCase()}, ${r.time}, ${Number(r.mistakes) || 0}"${r.discord ? `  # discord: ${r.discord}` : ""}\n`).join("") +
    `    assistedLb = []\n\n\ndef loadRunInfo():\n    @Name "Leaderboard Run Info"\n\n` +
    top.map((r, i) => `    lbRunInfo(${i + 1}, "${r.date || ""}", "${String(r.video || "").replace(/^https:\/\//, "")}")\n`).join("");
}
// Swaps course c's runs (c as for archiveRuns, with its name now) with its legacy board swap.i, all in one commit like
// archiveRuns: its runs (and any that are only in its in-game top 10) go there, and the runs
// there come back (those that were only in its in-game top 10 back into it), with the boards posted for each. The
// legacy board gets the days from swap.meta's from (or else the day it was made) to today, and its name and reason
// (or else c's name). Made again when it isn't there, and taken off when nothing's left on it and it's the course's
// last. Each run waiting for a check gets the board it was run for, as the days no longer say. → { i, back, away,
// from, to, removed, before: the legacy board's { from, name, reason } before, or null when it wasn't there }, or throws
async function swapArchive(env, headers, c, swap, user) {
  const [owner, repo] = REPO.split("/");
  const board = boardOf(c);
  const meta = swap.meta && typeof swap.meta === "object" ? swap.meta : {};
  for (let attempt = 0; attempt < 3; attempt++) {
    const { head, files } = await boardFiles(env, headers, [board]);
    const runs = loadRuns(files[RUNS_FILE] ?? null), history = loadHistory(files[HISTORY_FILE] ?? "{}");
    const e = history[c.n] && typeof history[c.n] === "object" ? history[c.n] : (history[c.n] = { course: c.name });
    const archives = Array.isArray(e.archives) ? e.archives : (e.archives = []);
    const had = archives.find((a) => a && a.i === swap.i) || null;
    // Not there any more: made again, as the next one
    const i = had ? had.i : archives.length + 1, at = stamp(), to = at.slice(0, 10);
    // Which board each run waiting for a check goes on, from the days as they are now
    for (const r of listIn(runs.pending, c.n)) {
      const on = Number.isInteger(r.archive) ? r.archive : archiveOf(history, c.n, r.sentAt);
      r.archive = on === i ? 0 : on === 0 ? i : on;
    }
    const fromBoard = boardOnlyRuns(board, files[board], runs, c.n);
    const live = listIn(runs.runs, c.n), archived = listIn(runs.archived, c.n);
    const back = archived.filter((r) => r && r.archive === i);
    const away = [...live, ...fromBoard].map((r) => ({ ...r, archive: i }));
    archived.splice(0, archived.length, ...archived.filter((r) => !(r && r.archive === i)), ...away);
    live.splice(0, live.length, ...back.filter((r) => !r.board).map(({ archive, ...r }) => r));
    const toBoard = back.filter((r) => r.board).map(({ archive, board: b, ...r }) => r);
    const lastTo = archives.filter((a) => a && a !== had).map((a) => a.to).filter(Boolean).sort().pop();
    const from = String(meta.from || (had ? had.to : lastTo || c.sentAt || at)).slice(0, 10);
    const next = { i, from, to, at, name: meta.name || c.name, ...(meta.reason ? { reason: meta.reason } : {}),
      boards: Array.isArray(e.boards) ? e.boards : [], [ASSISTED]: Array.isArray(e[ASSISTED]) ? e[ASSISTED] : [] };
    e.boards = had && Array.isArray(had.boards) ? had.boards : [];
    e[ASSISTED] = had && Array.isArray(had[ASSISTED]) ? had[ASSISTED] : [];
    if (had) archives[archives.indexOf(had)] = next;
    else archives.push(next);
    // Nothing on it, and nothing waiting to go there: it goes, when it's the last
    const removed = !away.length && !next.boards.length && !next[ASSISTED].length && archives[archives.length - 1] === next
      && !listIn(runs.pending, c.n).some((r) => r.archive === i);
    if (removed) archives.pop();
    if (!archives.length) delete e.archives;
    const before = had ? { from: had.from, name: had.name, ...(had.reason ? { reason: had.reason } : {}) } : null;
    const changes = { [RUNS_FILE]: dumpRuns(runs), [HISTORY_FILE]: dumpHistory(history), [board]: boardWith(board, c.slug, toBoard) };
    try {
      await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
        input: {
          branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: dataBranch(env) },
          expectedHeadOid: head,
          message: { headline: `chore(courses): swap course ${c.n} ${c.name}'s runs with its legacy board ${i}: ${back.length} back, ${away.length} onto it${removed ? ", which goes" : ""}, by ${user.name}` },
          fileChanges: { additions: await sealedFiles(env, changes) },
        },
      });
    } catch (err) {
      if (/expect/i.test(err.message) && attempt < 2) continue;
      throw err;
    }
    try {
      const copy = await latestCopy(env, "game");
      if (copy) {
        const d = JSON.parse(copy);
        Object.assign(d.files, changes);
        await saveCopy(env, "game", 60, JSON.stringify(d));
      }
    } catch (err) { console.error(`course ${c.n}: couldn't update the cached copy after swapping its runs: ${(err && err.message) || err}`); }
    return { i, back: back.length, away: away.length, from, to, removed, before };
  }
  throw new Error("the data branch kept moving");
}
// Puts course c's runs back on its boards from the legacy board archiveRuns just made (archived), which goes, when the
// change they were archived for couldn't be saved
async function unarchiveRuns(env, headers, c, archived, user) {
  await swapArchive(env, headers, c, { i: archived.i }, user)
    .catch((e) => console.error(`course ${c.id}: its runs were archived as legacy board ${archived.i}, but the change wasn't saved, and they couldn't be put back: ${(e && e.message) || e}`));
}
// An undo's or redo's swapped runs (see swapArchive), for its post
function swapField(s, link) {
  const runs = (k) => `${k} run${k === 1 ? "" : "s"}`;
  const board = s.removed ? `legacy board ${s.i}` : `[legacy board ${s.i}](${link}/leaderboard/legacy/${s.i})`;
  const lines = [s.back ? `${runs(s.back)} back on its boards from ${board}.` : "", s.away ? `${runs(s.away)} onto ${board}, ${s.from} to ${s.to}.` : "",
    s.removed ? `Legacy board ${s.i} is gone, with nothing left on it.` : ""].filter(Boolean);
  return { name: "Its runs", value: lines.join("\n") || "None to move", inline: false };
}
async function undoCourse(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (await isBlocked(env, user)) return answer(403, { error: "blocked" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `course:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const how = body.redo === true ? "redo" : "undo", reason = whyLines(body.reason, 301);
  if (!reason || reason.length > 300) return answer(400, { error: "reason" });
  return undoStep(env, ctx, url, user, String(body.id || ""), how, reason);
}
// The other list: an undo goes to "redo", and a redo to "undo"
const otherWay = (how) => (how === "undo" ? "redo" : "undo");
async function undoStep(env, ctx, url, user, id, how, reason) {
  if (!/^\d{1,9}$/.test(id)) return answer(400, { error: "bad" });
  let headers, list, priv;
  try {
    headers = await runsApi(env);
    list = loadList((await readData(env, headers, COURSES_FILE)).raw).courses;
    priv = await privateCourses(env, true);
  } catch (e) { console.error(`course undo: ${e.message}`); return answer(502, { error: "off" }); }
  const before = list.find((c) => c && c.id === id);
  if (!isApproved(before)) return answer(404, { error: "gone" });
  // Theirs, or they're tagged as one of its makers, or an admin, as for a change
  const sender = senderIn(priv, before), as = await editorOf(env, user, before, sender);
  if (!as) return answer(403, { error: "mine" });
  const admin = as === "admin", who = namedAs(user, as);
  const steps = Array.isArray(before[how]) ? before[how] : [];
  const step = steps[steps.length - 1];
  if (!step || !Array.isArray(step.changed)) return answer(400, { error: "step" });
  const target = putKept({ ...before }, step.changed, step.was);
  if (!Object.hasOwn(MAP_FLAGS, target.map) || !COURSE_NAME_OK.test(target.name || "")) { console.error(`course ${id}: its ${how} step doesn't make a course`); return answer(502, { error: "off" }); }
  // An undone or redone change can take makers out too, which a tagged maker can't
  const lost = (await keepsMakers(env, user, as)) ? takenOut(before, target, user) : [];
  if (lost.length) return answer(403, { error: "makers", names: lost });
  if (target.export !== before.export && /^[0-9a-f]{32}$/.test(target.export || "")) {
    const same = list.find((c) => c && c.id !== id && target.shape && c.shape === target.shape && c.status !== "declined" && c.status !== "deleted");
    if (same) return answer(409, { error: "same", status: same.status, n: same.n });
    try { if (!(await exportThere(env, headers, target.export))) return answer(409, { error: "lost" }); } catch (e) { console.error(`course ${id}: ${e.message}`); return answer(502, { error: "off" }); }
  }
  let swapped = null;
  if (step.swap && Number.isInteger(step.swap.i)) {
    try { swapped = await swapArchive(env, headers, before, step.swap, who); } catch (e) { console.error(`course ${id}: couldn't swap its runs: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
  }
  const key = JSON.stringify(step);
  let course = null, done = [], files = false, editAt = "";
  const saved = await editData(env, COURSES_FILE, loadList, dumpList, (data) => {
    const at = data.courses.findIndex((c) => c && c.id === id);
    const c = data.courses[at];
    if (!isApproved(c)) return { error: "gone", status: 404 };
    const from = Array.isArray(c[how]) ? c[how] : [];
    if (!from.length || JSON.stringify(from[from.length - 1]) !== key) return { error: "moved", status: 409 };
    const next = putKept({ ...c }, step.changed, step.was);
    next.flag = MAP_FLAGS[next.map][0];
    const tagsOf = (x) => JSON.stringify((Array.isArray(x) ? x : []).map((m) => [m.id, m.name]));
    done = EDIT_FIELDS.filter((k) => (k === "layout" ? c.export !== next.export
      : k === "lobby" ? JSON.stringify(c.lobby || null) !== JSON.stringify(next.lobby || null) && (c.export === next.export || step.changed.includes("lobby"))
      : k === "hintTexts" ? hintsKey(c) !== hintsKey(next)
      : String(c[k] || "") !== String(next[k] || "")) || (k === "author" && tagsOf(c.makers) !== tagsOf(next.makers)));
    files = done.some((k) => FILE_FIELDS.includes(k) && (k !== "author" || c.author !== next.author));
    editAt = stamp();
    const back = swapped ? { i: swapped.i, ...(swapped.before ? { meta: swapped.before } : {}) } : null;
    next[how] = from.slice(0, -1);
    if (!next[how].length) delete next[how];
    next[otherWay(how)] = [...(Array.isArray(c[otherWay(how)]) ? c[otherWay(how)] : []), stepOf(c, step.changed, editAt, back)].slice(-UNDO_STEPS);
    next.edits = [...(Array.isArray(c.edits) ? c.edits : []), { at: editAt, by: as, changed: done, reason, [how]: true, ...(swapped ? { archived: swapped.i } : {}) }].slice(-50);
    delete next.discord;
    if (!admin) delete next.shown;
    course = data.courses[at] = next;
    return { message: `chore(courses): ${how} the change to the ${step.changed.join(", ")} of course ${next.n} ${next.name}, from ballkour.com by ${who.name}` };
  });
  if (saved.error) {
    // Its runs back as they were, as the course isn't
    if (swapped) await swapArchive(env, headers, before, { i: swapped.i, ...(swapped.before ? { meta: swapped.before } : {}) }, who).catch((e) => console.error(`course ${id}: its runs were swapped with legacy board ${swapped.i}, but it wasn't saved, and they couldn't be swapped back: ${(e && e.message) || e}`));
    return answer(saved.status, { error: saved.error });
  }
  await logPrivately(env, course, sender, user, editAt, how);
  await showList(env, saved.text, null).catch((e) => console.error(`course ${how}: couldn't update the cached copy: ${(e && e.message) || e}`));
  if (files) ctx.waitUntil(startCourseWorkflow(env, course, "update"));
  if (done.length || swapped) ctx.waitUntil(postEdit(env, { ...before, discord: sender }, { ...course, discord: sender }, done, user, admin, reason, url.origin, null, new Map(), { how, swapped }).catch((e) => console.error(`course ${id}: couldn't post its ${how}: ${(e && e.message) || e}`)));
  return answer(200, { ok: true, course, changed: done, ...(swapped ? { swapped } : {}) });
}

// course.yml in the game repo adds a course's files (see above). The test copy, whose data is on its own
// branch, never starts it: the workflow reads and writes live-data.
// how: "update" after a change, "delete" after a deletion (see "Deleting a course"), or none to add it
async function startCourseWorkflow(env, course, how = "") {
  if (dataBranch(env) !== "live-data") { console.log(`course ${course.id}: published on ${dataBranch(env)}, so its files aren't added`); return; }
  let headers;
  try { headers = await runsApi(env); } catch (e) { console.error(`course ${course.id}: couldn't start ${COURSE_WORKFLOW}: ${e.message}`); return; }
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${COURSE_WORKFLOW}/dispatches`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { id: course.id, ...(how ? { [how]: "true" } : {}) } }),
    signal: AbortSignal.timeout(8000),
  }).catch((e) => ({ status: String((e && e.message) || e), text: async () => "" }));
  if (r.status !== 204) console.error(`course ${course.id}: couldn't start ${COURSE_WORKFLOW}, GitHub said ${r.status} ${(await r.text()).slice(0, 200)}`);
}

const DIFFICULTY_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard", expert: "Expert" };
const difficultyName = (d) => {
  const [from, to] = String(d || "").split("-");
  return !DIFFICULTY_NAMES[from] ? "Not given" : to ? `Progressive, ${DIFFICULTY_NAMES[from]} → ${DIFFICULTY_NAMES[to]}` : DIFFICULTY_NAMES[from];
};
// A course sent from the website, for its post: its fields, then who sent it. Its makers are in the line under the
// box (see makersLine), so they aren't a field too.
function courseFields(c) {
  return [
    { name: "Course name", value: `${mdSafe(c.name)}`, inline: true },
    { name: "Map", value: `${MAP_FLAGS[c.map][0]} ${MAP_FLAGS[c.map][1]}`, inline: true },
    { name: "Difficulty", value: `${difficultyName(c.difficulty)}`, inline: true },
    { name: "Checkpoints", value: `${c.cps}`, inline: true },
    { name: "Hints", value: `${c.hints}`, inline: true },
    { name: "Video", value: c.video ? `[Watch](${c.video})` : "None", inline: true },
    { name: "Sent by", value: senderOf(c), inline: true },
  ];
}
// Its post in COURSES_CHANNEL as it's published: green, with its number and a button to its board
function coursePost(c, site) {
  return courseCard(c, {
    title: `New course ${c.n}: ${titleSafe(c.name)}`,
    url: `${site}/courses/${c.n}`,
    color: GREEN,
    ...(c.description ? { description: mdSafe(c.description) } : {}),
    fields: courseFields(c),
  });
}
// The DM that it's live, to whoever published it (mine), tagged or not, and to every maker it tags, besides the ping in
// its post (user, 2026-12-30): publishing a WIP course ends the DMs about it, and someone who isn't tagged gets no ping.
// Who sent it is only in the others', as its post says it, so a sender who isn't tagged isn't named there either.
function publishedPost(c, site, mine) {
  const [flag, map] = MAP_FLAGS[c.map], link = `${site}/courses/${c.n}`;
  return {
    embeds: [{
      title: `Your course is live: ${flag} ${titleSafe(c.name)}`,
      url: link,
      color: GREEN,
      description: `It's course ${c.n} on [ballkour.com](${link}) now, and players can submit their runs on it.\n\nThe code to play it in Overwatch is still being made. In a minute or two, you can get it with **Get code** on the course's page.\n\n${mine ? "To" : "You're tagged as one of its makers, so you can change it too. To"} change anything about the course, sign in with Discord on the site and press **Edit** on that page.`,
      fields: [
        { name: "Made by", value: madeBy(c) || "Anonymous", inline: true },
        { name: "Map", value: map, inline: true },
        ...(mine ? [] : [{ name: "Sent by", value: senderOf(c), inline: true }]),
      ],
      ...(Date.parse(c.sentAt) ? { timestamp: new Date(c.sentAt).toISOString() } : {}),
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open course", url: link }] }],
  };
}
// Where changes to courses are posted (with their undos and redos, broken and fixed marks, archives, and
// deletions): COURSE_EDITS_CHANNEL (wrangler.toml), or COURSES_CHANNEL without it. Only new courses go in
// COURSES_CHANNEL.
const editsChannel = (env) => env.COURSE_EDITS_CHANNEL || env.COURSES_CHANNEL;
// A change to a course, in COURSE_EDITS_CHANNEL: what changed, from what to what, and for a new layout or map, why, in a
// quote of its own at the top. An admin's change to someone else's course says so.
const EDIT_LABELS = { name: "Name", author: "Made by", map: "Map", layout: "Layout", lobby: "Lobby", hintTexts: "Text hints", difficulty: "Difficulty", description: "Description", video: "Video" };
// Where a course's lobby is and which way it looks: where the lobby finder moved it (x.lobby), or else where its layout
// has it (x.layoutLobby, see withLayoutLobby) → { spot (null for the usual one), angle, tilt, usual (where the usual one
// is, when that's known), moved (whether the lobby finder moved it) }, or null when its layout's couldn't be read
function lobbyOf(x) {
  const own = x.layoutLobby, l = x.lobby || own;
  return l ? { spot: l.spot || null, angle: l.angle || 0, tilt: l.tilt || 0, usual: (own && own.usual) || null, moved: !!x.lobby } : null;
}
// Whether a new layout's lobby (c's) is somewhere else than the one before (was's), whichever way it moved: the new export's
// own, or the lobby finder's. The usual spot is the same one when CP 0 moves. null when either couldn't be read.
function lobbyMoved(was, c) {
  const [a, b] = [was, c].map(lobbyOf), key = ({ spot, angle, tilt }) => JSON.stringify([spot, angle, tilt]);
  return a && b ? key(a) !== key(b) : null;
}
// The same in words. The page says it the same way in its language (scShown in index.html): keep the two in step.
function lobbyShown(x) {
  const l = lobbyOf(x);
  if (!l) return "As its layout has it";
  const at = l.spot || l.usual;
  return `${l.spot ? `${l.moved ? "Moved to" : "At"} ` : `The usual spot, above CP 0${at ? " " : ""}`}${at ? `(${at.join(", ")})` : ""}, facing ${l.angle}°, tilted down ${l.tilt}°`;
}
// The lobby in a layout's export → { spot: [x, y, z], or null for the usual one, angle, tilt, usual: where the usual one
// is }, or null without a CP 0. An export from before the course maker logged the lobby has the usual one.
function lobbyIn(raw) {
  const nums = (kind) => {
    const m = new RegExp(`^editor export ${kind} (.*)$`, "m").exec(raw || "");
    return m ? (m[1].match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi) || []).map((v) => Math.round(Number(v) * 100) / 100) : [];
  };
  const cp = nums("cp 0"), l = nums("lobby");
  if (cp.length < 3) return null;
  return { spot: l.length > 4 ? l.slice(0, 3) : null, angle: l[l.length - 2] || 0, tilt: l[l.length - 1] || 0,
    usual: usualLobby(cp) };
}
// Course x with its layout's lobby, for a post that says where its lobby is. One the lobby finder moved to a spot of its
// own doesn't need it.
async function withLayoutLobby(env, x) {
  const hash = layoutHash(x);
  if ((x.lobby && x.lobby.spot) || !HASH_OK.test(hash)) return x;
  try { return { ...x, layoutLobby: lobbyIn((await readData(env, await runsApi(env), `${EXPORTS_DIR}/${hash}.txt`)).raw) }; } catch (e) {
    console.error(`course ${x.id}: couldn't read its layout's lobby for its post: ${(e && e.message) || e}`);
    return x;
  }
}
// A course's k (one of EDIT_FIELDS), as a change's post says it, "" for none
const editShown = (x, k) => (k === "map" ? mapShown(x) || String(x.map || "")
  : k === "difficulty" ? difficultyName(x.difficulty)
  // Its counts come with an export, so a line without them has the layout it started with (its files' own). 1–15's
  // lines have cps and hinted from their files but no hints (recordings started), so hinted stands in for it there,
  // and with neither, the hints are left out rather than shown as 0.
  : k === "layout" ? (!Number.isInteger(x.cps) ? "Its original layout"
    : [`${x.cps} checkpoints`, ...[x.hints, x.hinted].filter(Number.isInteger).slice(0, 1).map((h) => `${h} hints`)].join(", "))
  : k === "lobby" ? lobbyShown(x)
  : k === "author" ? makersShown(x) || "Anonymous"
  : shortened(x[k] || "", 300));
// What changed, a field each, git-style like the Edit form's last change and the DMs about WIP courses (user, 2026-12-30). A
// layout's spawn is said only when it changed, in a field of its own (see logFields). The same on both sides (a new layout
// with as many of everything as the old one) is said once. most: how many letters the text hints' list can have.
const editFields = (was, c, changed, most) => changed.map((k) => {
  const [x, y] = [was, c].map((side) => (k === "hintTexts" ? "" : editShown(side, k)));
  const lines = k === "hintTexts" ? hintSides(...[was, c].map((side) => (Array.isArray(side.hintTexts) ? side.hintTexts : []))) : diffSides(x, y);
  return { name: EDIT_LABELS[k], value: !lines.length ? "None" : x && x === y ? mdSafe(x) : inDiff(k === "hintTexts" ? cutLines(lines, most) : lines.join("\n")), inline: false };
});
// What a new layout changed, from the exports before and after, as layoutChanges gives it, or null when that can't be told
// (one of 1–15's first layouts without a base has no export)
async function layoutLog(env, was, c) {
  const hashes = [was, c].map(layoutHash);
  if (!hashes.every((h) => HASH_OK.test(h))) return null;
  try {
    const headers = await runsApi(env);
    return layoutChanges(...(await Promise.all(hashes.map((h) => readData(env, headers, `${EXPORTS_DIR}/${h}.txt`)))).map((d) => d.raw));
  } catch (e) {
    console.error(`course ${c.id}: couldn't tell what changed in its layout for its post: ${(e && e.message) || e}`);
    return null;
  }
}
/* That as fields, git-style like the Edit form's last change and the DMs about WIP courses (see wipFields), in the same
   order. room: how many letters all their lists can have. Each gets an equal share of it, and what a short one leaves goes
   to the longer ones. */
function logFields(log, room) {
  const lists = [...log.settings.map(settingInWords).map(([name, x, y]) => [name, diffSides(x, y)]), ["Checkpoints", cpsInWords(log.cps)], ["Hints", hintsInWords(log.hints)]]
    .filter(([, lines]) => lines.length).map(([name, lines]) => ({ name, lines, size: lines.join("\n").length }));
  [...lists].sort((a, b) => a.size - b.size).forEach((x, i) => {
    const share = Math.floor(room / (lists.length - i));
    x.text = x.size <= share ? x.lines.join("\n") : cutLines(x.lines, share);
    room -= x.text.length;
  });
  return lists.map(({ name, text }) => ({ name, value: inDiff(text), inline: false }));
}
// Why it changed, in a quote of its own at the top: for a new layout or map, and for every undo and redo; and why it's
// broken, when it's marked broken with the change (broke). With both, each is a quote of its own, a line each.
const editWhy = (changed, reason, step, broke) => {
  const whys = [
    reason && step && [`Why it was ${step.how === "redo" ? "redone" : "undone"}`, reason],
    reason && !step && (changed.includes("layout") || changed.includes("map")) && [`Why the ${changed.includes("layout") ? "layout" : "map"} changed`, reason],
    broke && broke.mark && ["Why it's broken", broke.mark.reason],
  ].filter(Boolean);
  return whys.length ? { description: whys.map(([head, why]) => `**${head}**\n${whys.length > 1 ? mdSafe(why).replace(/^/gm, "> ") : `>>> ${mdSafe(why)}`}`).join("\n") } : {};
};
// Discord turns down a whole post when an embed's description is over 4,096 letters, or all its text is over 6,000
const embedText = (e) => [e.title, e.description, ...(e.fields || []).flatMap((f) => [f.name, f.value])].join("").length;
const embedFits = (e) => (e.description || "").length <= 4096 && embedText(e) <= 6000;
// step: { how: "undo" or "redo", swapped } for an undo or redo (see "Undoing a change"); broke: { mark } when it's
// marked broken (mark: its mark) or fixed (mark: null) with the change, in red or green then, like brokenPost; log: what a
// new layout changed (see layoutLog), or null
function editPost(was, c, changed, user, admin, reason, site, archived, step = null, broke = null, log = null) {
  const link = `${site}/courses/${c.n}`;
  // What the new layout changed goes after its counts and the lobby
  const at = 1 + Math.max(...["layout", "lobby"].map((k) => changed.indexOf(k)));
  // With the text hints' list up to most letters, and what the layout changed up to room
  const card = ([most, room], why = reason) => {
    const fields = editFields(was, c, changed, most);
    return courseCard(c, {
      title: step ? `Change to course ${c.n} ${step.how === "redo" ? "redone" : "undone"}: ${titleSafe(c.name)}`
        : `Course ${c.n} changed${broke ? ` and marked ${broke.mark ? "broken" : "fixed"}` : ""}: ${titleSafe(c.name)}`,
      url: link,
      color: !broke ? BLUE : broke.mark ? RED : GREEN,
      ...editWhy(changed, why, step, broke),
      fields: [...fields.slice(0, at), ...(log ? logFields(log, room) : []), ...fields.slice(at),
        ...(broke ? [{ name: broke.mark ? "Marked broken" : "Marked fixed", value: broke.mark ? "It doesn't count for the ratings while it's broken. Its runs stay, and runs can still be sent for it."
          : "It counts for the ratings again.", inline: false }] : []),
        ...(archived ? [{ name: "Runs archived", value: !archived.runs ? "No runs to move." : `${archived.runs} run${archived.runs === 1 ? "" : "s"} onto [legacy board ${archived.i}](${link}/leaderboard/legacy/${archived.i}), ${archived.from} to ${archived.to}. The board starts empty.`, inline: false }] : []),
        ...(step && step.swapped ? [swapField(step.swapped, link)] : []),
        { name: step ? (step.how === "redo" ? "Redone by" : "Undone by") : "Changed by", value: byWho(c, user, admin), inline: true }],
    });
  };
  // As much of the lists as fits with the whole reason, down to 1,000 letters each
  for (let room = 3500; room >= 1000; room -= 250) {
    const all = card([1000, room]);
    if (cardFits(all)) return all;
  }
  // Or else the reason is cut to what fits, with a … (the course keeps all of it), and the lists are only shorter when
  // that would leave less than 600 letters of it
  const said = [...reason], short = (n) => (n < said.length ? `${said.slice(0, n).join("").trimEnd()}…` : reason);
  const sizes = [[1000, 1000], [400, 1000], [100, 1000], [100, 400], [60, 60]];
  const size = sizes.find((x) => cardFits(card(x, short(600)))) || sizes.at(-1);
  let most = 0;
  for (let over = said.length + 1; over - most > 1;) {
    const n = (most + over) >> 1;
    if (cardFits(card(size, short(n)))) most = n; else over = n;
  }
  return card(size, short(most));
}
async function postEdit(env, was, c, changed, user, admin, reason, site, archived, known, step = null, broke = null) {
  // Map Maker for whoever it tags newly, its sender too
  for (const id of newlyTagged(c, was)) await giveMapMaker(env, c, id, known && known.get(id)).catch((e) => console.error(`course ${c.id}: couldn't give ${id} Map Maker: ${(e && e.message) || e}`));
  if (!editsChannel(env) || !env.DISCORD_BOT_TOKEN) return;
  const layout = changed.includes("layout"), log = layout ? await layoutLog(env, was, c) : null;
  if (layout || changed.includes("lobby")) [was, c] = await Promise.all([was, c].map((x) => withLayoutLobby(env, x)));
  const moved = layout ? lobbyMoved(was, c) : null;
  if (moved !== null) changed = EDIT_FIELDS.filter((k) => (k === "lobby" ? moved : changed.includes(k)));
  await postUpdate(env, c, editPost(was, c, changed, user, admin, reason, site, archived, step, broke, log));
}
// The Map Maker role on our Discord, for the makers a course tags (its sender too, if they tag themselves): MAP_MAKER_ROLE (wrangler.toml),
// which the test copy leaves out, so it never gives it. Ballkyrie needs Manage Roles, with its own role above Map Maker
// in Server Settings → Roles. It's never taken away. Discord is asked first whether they have it already, so it's only
// given once, unless their roles are known (roles, from readMakers, which just asked).
async function giveMapMaker(env, c, id, roles = null) {
  const role = env.MAP_MAKER_ROLE;
  if (!/^\d{17,20}$/.test(role || "") || !env.DISCORD_BOT_TOKEN || !/^\d{17,20}$/.test(id || "")) return false;
  const member = roles ? { roles } : await memberOf(env, id, 0).catch((e) => {
    console.error(`course ${c.id}: couldn't see ${id}'s roles, so Map Maker is given anyway: ${(e && e.message) || e}`);
    return undefined;
  });
  if (member === null) { console.log(`course ${c.id}: ${id} isn't on the server, so they don't get Map Maker`); return false; }
  if (member && member.roles.includes(role)) return false;
  const r = await fetch(`${DISCORD_API}/guilds/${GUILD_ID}/members/${id}/roles/${role}`, {
    method: "PUT",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "X-Audit-Log-Reason": encodeURIComponent(id === c.discord ? `They published ${c.name} as course ${c.n}, tagging themselves as a maker` : `They're tagged as a maker of course ${c.n}, ${c.name}`) },
    signal: AbortSignal.timeout(5000),
  }).catch((e) => ({ ok: false, status: String((e && e.message) || e), text: async () => "" }));
  if (r.ok) return true;
  console.error(`course ${c.id}: Ballkyrie couldn't give ${id} Map Maker, Discord said ${r.status} ${(await r.text()).slice(0, 200)}`);
  return false;
}
// Once it's published: a DM to its sender and the makers it tags, Map Maker for those makers (known: their roles, from
// readMakers), and its post in COURSES_CHANNEL. A DM that doesn't go through doesn't get in the way of the rest.
async function afterPublish(env, c, site, known = new Map()) {
  const told = Promise.all([...new Set([c.discord, ...toPing(c)])].map((id) => tellPlayer(env, id, publishedPost(c, site, id === c.discord), `course ${c.id}`)
    .catch((e) => console.error(`course ${c.id}: couldn't tell ${id} it's live: ${(e && e.message) || e}`))));
  for (const id of newlyTagged(c)) {
    await giveMapMaker(env, c, id, known.get(id)).catch((e) => console.error(`course ${c.id}: couldn't give ${id} Map Maker: ${(e && e.message) || e}`));
  }
  if (env.COURSES_CHANNEL && env.DISCORD_BOT_TOKEN) await postIn(env, env.COURSES_CHANNEL, pingRole(coursePost(c, site), env.NEW_COURSE_ROLE), `course ${c.id}`).catch((e) => console.error(`course ${c.id}: couldn't post it: ${(e && e.message) || e}`));
  await told;
}

/* ---------- Players' own links ----------
   Every player's panel has a short link, ballkour.com/profile/<number> (and /profile/<number>/runs for their Runs), and
   each player can pick a name for theirs in their own panel, for ballkour.com/profile/<name>. Links from before
   November 2026 have /players/ in place of /profile/, and keep working. Numbers go from 1 in the
   order players first ran a course: runs with no date (the legacy ones, from before 2026-04-29) first, then by date, and
   players who started the same day by how old their Discord account is. New players get the next number. A number is
   never given to anyone else, even when a player's line is deleted by hand ("last" counts them, like runs.json's
   "lastId").
   They're kept in links.json on the game repo's live-data branch, one player per line. It's outside leaderboards/
   so that saving it doesn't start Ballkyrie's leaderboard code, whose workflow there runs on every change to leaderboards/**:
     { "last": 16, "players": { "<discord id>": { "n": 1, "link": "ball" }, … } }   (link only once they've picked one)
   Every half hour (at :15 and :45, the second cron in wrangler.toml), players who have runs but no number get one, and
   a player who picks a name gets one then too. Until then, their link is /players/<Discord ID>, which opens their panel
   as well. A name from the legacy boards with no Discord ID keeps /players/<in-game name>.
   A link name is up to 32 letters or numbers in any language, plus - and _, with at least one letter, so it's never
   taken for a number or a Discord ID. No two players can have the same one (capitals and wide letters don't make it
   different, see linkFold), and nobody can pick another player's in-game name or Discord name, or one of NOT_LINKS.
     POST /api/link   { link } → { ok: true, n, link } or { error }: login (not signed in), link (not a name like
                      that), taken (someone else's), locked (a moderator or admin set it), rate (too many), off, or bad. An empty link goes
                      back to their number. Moderators and admins can change anyone's (see "What moderators and admins can change about a player").
   SUBMIT_LIMIT (wrangler.toml) allows 5 changes a minute from one Discord account. */
const LINK_OK = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]{0,31}$/u; // the same as the page's: keep the two in step
const linkOk = (s) => LINK_OK.test(s) && /\p{L}/u.test(s);
// What two names have to share to count as the same: ｗｉｄｅ letters are plain ones, and capitals don't matter
const linkFold = (s) => String(s).normalize("NFKC").toLowerCase();
// Names that would look like they're the site's own
const NOT_LINKS = new Set(["admin", "ballkour", "ballkyrie", "help", "me", "mod", "moderator", "mods", "official", "runs", "staff", "stats", "support"]);
// links.json's text → its data, with "players" and "last" always there
function loadLinks(raw) {
  let data;
  try { data = raw === null || raw === undefined ? {} : JSON.parse(raw); } catch (e) { throw new Error("it isn't valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it isn't a JSON object");
  if (!data.players || typeof data.players !== "object" || Array.isArray(data.players)) data.players = {};
  if (!Number.isInteger(data.last)) data.last = 0;
  // Never below a number that's out already, in case "last" was edited by hand
  for (const p of Object.values(data.players)) if (p && Number.isInteger(p.n)) data.last = Math.max(data.last, p.n);
  return data;
}
// One player per line, by number, so it stays easy to read and edit by hand
function dumpLinks(data) {
  const line = (p) => "{" + Object.entries(p).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ") + "}";
  const players = Object.entries(data.players).filter(([, p]) => p && typeof p === "object").sort(([, a], [, b]) => (a.n || 0) - (b.n || 0));
  return `{\n  "last": ${data.last},\n  "players": {` +
    (players.length ? "\n" + players.map(([id, p]) => `    ${JSON.stringify(id)}: ${line(p)}`).join(",\n") + "\n  " : "") + "}\n}\n";
}
// The cron that hands out the numbers (wrangler.toml): keep the two the same
const NUMBERS_CRON = "15,45 * * * *";
/* Ballkyrie's daily run (ballkyrie-daily.yml on the game repo's main branch), started at 00:00 UTC by the
   third cron in wrangler.toml. GitHub's own schedule for it started hours late (06:17 ran at 14:30 to 16:30), as GitHub
   only runs schedules when it has room, and Cloudflare's crons run on time. It needs the GitHub App (see appOn) with
   Actions: Read and write. */
const BOT_CRON = "0 0 * * *";
const DAILY_BOT = "ballkyrie-daily.yml";
async function startDailyBot(env) {
  if (!appOn(env)) throw new Error("no GitHub App set up (GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY)");
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${DAILY_BOT}/dispatches`, {
    method: "POST",
    headers: { "User-Agent": "ballkour.com", Accept: "application/vnd.github+json", Authorization: `Bearer ${await appToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(10000),
  });
  // 403: the app doesn't have Actions: Read and write. 422: the workflow can't be started from outside (no workflow_dispatch)
  if (r.status !== 204) throw new Error(`GitHub said ${r.status} ${(await r.text()).slice(0, 200)}`);
  console.log(`daily bot: started ${DAILY_BOT}`);
}
/* ---------- The owner's to-do list ----------
   Once a day, at 00:00 UTC (BOT_CRON, once Ballkyrie's daily run is started), Ballkyrie messages the owner
   of the Discord server what's waiting for them: runs and legacy claims to check, hidden courses, open pull requests on both repos
   (drafts aside), and workflows whose last run on main or live-data failed in the past week. Nothing goes out on a day
   with nothing waiting. Like every DM, only with NOTIFY_PLAYERS = "on" (see tellPlayer). */
const TODO_REPOS = [["Site", "ballhallaa/ballkour.com"], ["Game", REPO]];
const TODO_SHOWN = 5; // of each, with "and 3 more" after
async function toDo(env, now, site = "https://ballkour.com") {
  if (env.NOTIFY_PLAYERS !== "on" || !env.DISCORD_BOT_TOKEN) return;
  const headers = await runsApi(env);
  const ago = (when) => {
    const hours = Math.floor((now - Date.parse(when || "")) / 36e5);
    return !Number.isFinite(hours) ? "" : hours < 1 ? "just now" : hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"} ago` : `${Math.floor(hours / 24)} days ago`;
  };
  const oldest = (a, b) => String(a.sentAt || "").localeCompare(String(b.sentAt || ""));
  const unread = []; // what couldn't be looked at, so an empty list isn't taken for nothing to do
  const look = (what, ask) => ask().catch((e) => { console.error(`to-do: couldn't read ${what}: ${(e && e.message) || e}`); unread.push(what); return []; });
  const ask = async (path) => {
    const r = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`GitHub said ${r.status}`);
    return r.json();
  };
  const [checks, ...github] = await Promise.all([
    look("the runs and claims", async () => {
      const { raw } = await readData(env, headers, RUNS_FILE);
      const data = loadRuns(raw);
      const { names = {}, files = null } = await gameInfo(env, { waitUntil() {} }).catch(() => ({}));
      return [
        ["Runs to check", `${site}/submit-run`, Object.entries(data.pending).flatMap(([n, list]) => (Array.isArray(list) ? list : []).filter((r) => r && r.id).map((r) => ({ ...r, n }))).sort(oldest)
          .map((r) => `[${titleSafe(upper(r.name))}, ${r.time}${isAssisted(r) ? " (Assisted)" : ""}](${site}/runs/${r.id}) on ${courseText(r.n, names[r.n], "", mdSafe)}, sent ${ago(r.sentAt)}`)],
        ["Legacy claims to check", `${site}/submit-run`, (Array.isArray(data.claims) ? data.claims : []).filter((c) => c && c.status === "pending").sort(oldest)
          .map((c) => `[${titleSafe(upper(c.name))}](${site}/profile/${encodeURIComponent(upper(c.name))}), sent ${ago(c.sentAt)}`)],
        ["Hidden courses to put back or delete", `${site}/runs`, listOf(files).courses.filter(isHidden).map((c) => `${courseText(c.n, c.name, "", mdSafe)}, hidden ${ago(c.hiddenAt)}`)],
      ];
    }),
    ...TODO_REPOS.flatMap(([label, repo]) => [
      look(`${label.toLowerCase()} pull requests`, async () => [[`${label} pull requests`, `https://github.com/${repo}/pulls`,
        (await ask(`/repos/${repo}/pulls?state=open&sort=created&direction=asc&per_page=100`)).filter((p) => p && !p.draft)
          .map((p) => `[#${Number(p.number)}](https://github.com/${repo}/pull/${Number(p.number)}) ${mdSafe(oneLine(p.title, 100))}, opened ${ago(p.created_at)}`)]]),
      look(`${label.toLowerCase()} workflows`, async () => {
        // The newest finished run of each workflow (they come newest first), on the branches that are live. Only the
        // last 20 of each branch: every run is 12 KB, and reading them counts towards Cloudflare's limit
        const seen = new Set(), failed = [];
        const lists = await Promise.all((repo === REPO ? ["main", dataBranch(env)] : ["main"]).map((branch) => ask(`/repos/${repo}/actions/runs?status=completed&branch=${encodeURIComponent(branch)}&per_page=20`)));
        for (const r of lists.flatMap((l) => l.workflow_runs || [])) {
          if (r.event === "pull_request" || seen.has(`${r.workflow_id} ${r.head_branch}`)) continue;
          seen.add(`${r.workflow_id} ${r.head_branch}`);
          if (["failure", "timed_out", "startup_failure"].includes(r.conclusion) && now - Date.parse(r.updated_at) < 7 * 864e5) failed.push(`[${titleSafe(oneLine(r.name, 80))}](https://github.com/${repo}/actions/runs/${Number(r.id)}), ${ago(r.updated_at)}`);
        }
        return [[`${label} workflows that failed`, `https://github.com/${repo}/actions`, failed]];
      }),
    ]),
  ]);
  const parts = [checks, ...github].flat().filter(([, , items]) => items.length);
  if (!parts.length && !unread.length) return;
  const owner = ((await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}`)) || {}).owner_id;
  const count = parts.reduce((sum, [, , items]) => sum + items.length, 0);
  await tellPlayer(env, owner, {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: count ? `${count} thing${count === 1 ? "" : "s"} waiting for you` : "Couldn’t check everything today",
      color: count ? YELLOW : RED,
      fields: parts.map(([title, url, items]) => ({
        name: `${title} (${items.length})`,
        value: fitLines([...items.slice(0, TODO_SHOWN).map((x) => `- ${x}`), ...(items.length > TODO_SHOWN ? [`- [and ${items.length - TODO_SHOWN} more](${url})`] : [])]),
      })),
      ...(unread.length ? { footer: { text: `Couldn’t look at: ${unread.join(", ")}` } } : {}),
    }],
  }, "the to-do list");
}
// Lines under Discord's limit for a field (1,024 letters): the ones that don't fit go
function fitLines(lines) {
  let out = "";
  for (const l of lines) { if (out.length + l.length + 1 > 1024) break; out += (out ? "\n" : "") + l; }
  return out;
}
const editLinks = (env, edit) => editData(env, LINKS_FILE, loadLinks, dumpLinks, edit);
// The players in links.json, from the game data (none when it can't be read)
function linksIn(files) {
  try { return loadLinks(files && files[LINKS_FILE]).players; } catch (e) { return {}; }
}
// The player a /players/<…> link is for: a number, a picked name, a Discord ID, or else an in-game name ("n:<NAME>").
// null for a number nobody has. The same as the page's keyOfLink(): keep the two in step.
function keyOfLink(seg, links) {
  if (/^\d{1,9}$/.test(seg)) {
    const id = Object.keys(links).find((k) => links[k] && links[k].n === Number(seg));
    return id ? "d:" + id : null;
  }
  if (/^\d{17,20}$/.test(seg)) return "d:" + seg;
  const folded = linkFold(seg);
  const id = Object.keys(links).find((k) => links[k] && typeof links[k].link === "string" && linkFold(links[k].link) === folded);
  return id ? "d:" + id : "n:" + seg.toUpperCase();
}
// Every run on the site, on today's boards or before, waiting or turned down, as the files have them
// groups: which of runs.json's count
function everyRun(files, groups = RUN_GROUPS) {
  const out = [];
  for (const [path, body] of Object.entries(files || {})) {
    if (/^leaderboards\/\d+-[^/]+\.(opy|json)$/.test(path)) out.push(...fileRuns(path, body));
  }
  try {
    const data = loadRuns(files[RUNS_FILE] ?? null);
    for (const k of groups) for (const list of Object.values(data[k])) if (Array.isArray(list)) out.push(...list);
  } catch (e) { /* the rest still count */ }
  try {
    for (const e of Object.values(loadHistory(files[HISTORY_FILE]))) {
      if (e && Array.isArray(e.boards)) out.push(...e.boards.flat());
      if (e && Array.isArray(e.legacy)) out.push(...e.legacy);
    }
  } catch (e) { /* the rest still count */ }
  return out.filter((r) => r && typeof r.name === "string");
}
// The day a run was set, or "" when it has none (like the legacy runs), which counts as before every other
const runDay = (r) => (typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date
  : typeof r.sentAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.sentAt) ? r.sentAt.slice(0, 10) : "");
// Older Discord accounts have smaller IDs
const byAge = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
// Every half hour: a number for each player who has runs but none yet, in the order they first ran a course
async function numberPlayers(env, ctx) {
  if (!appOn(env) && !env.GITHUB_TOKEN) return;
  const { files } = JSON.parse(await game(env, ctx));
  const first = new Map(); // Discord ID → the day of their first run
  for (const r of everyRun(files)) {
    if (typeof r.discord !== "string" || !/^\d{17,20}$/.test(r.discord)) continue;
    const day = runDay(r);
    if (!first.has(r.discord) || day < first.get(r.discord)) first.set(r.discord, day);
  }
  const had = linksIn(files);
  const ids = [...first.keys()].filter((id) => !had[id]).sort((a, b) => first.get(a).localeCompare(first.get(b)) || byAge(a, b));
  if (!ids.length) return;
  // links.json as it is on GitHub decides: the cached copy can be a minute behind
  const saved = await editLinks(env, (data) => {
    const fresh = ids.filter((id) => !data.players[id]);
    if (!fresh.length) return { skip: true };
    for (const id of fresh) data.players[id] = { n: ++data.last };
    return { message: `chore(links): number ${fresh.length === 1 ? "a new player" : `${fresh.length} new players`}` };
  });
  if (saved.error) throw new Error("couldn't save links.json");
  if (saved.text) await showFile(env, LINKS_FILE, saved.text);
}
// The site shows a saved file straight away, like a run (see showSaved)
async function showFile(env, path, body) {
  const copy = await latestCopy(env, "game");
  if (!copy) return;
  const d = JSON.parse(copy);
  d.files[path] = body;
  await saveCopy(env, "game", 60, JSON.stringify(d));
}
async function setLink(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `link:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 1024 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  if (!body || typeof body.link !== "string") return answer(400, { error: "bad" });
  if ((await playerRules(env, user.id)).locked) return answer(403, { error: "locked" });
  const saved = await saveLink(env, ctx, user.id, body.link, (link, had, entry) => (link ? `chore(links): player ${entry.n} (${user.name}) picks the name ${link}`
    : `chore(links): player ${entry.n} (${user.name}) goes back to their number`));
  if (saved.error) return answer(saved.status, { error: saved.error });
  if (saved.was !== saved.link) {
    ctx.waitUntil(logPlayer(env, ctx, { id: user.id, title: `${titleSafe(user.name)} changed their link`, lines: [linkLine(saved.was, saved.link, saved.n)], site: new URL(request.url).origin }));
  }
  return answer(200, { ok: true, n: saved.n, link: saved.link });
}
// Whether name is anyone's in-game name (on any run, legacy ones too) or Discord name. but: the player it's for, whose
// own don't count
async function namesSomeone(env, ctx, name, but) {
  const { files } = await gameInfo(env, ctx);
  const players = JSON.parse((await stored("players").catch(() => null)) || "{}");
  const folded = linkFold(name);
  return everyRun(files).some((r) => r.discord !== but && linkFold(r.name) === folded) ||
    Object.entries(players).some(([k, p]) => k !== but && p && typeof p.name === "string" && linkFold(p.name) === folded);
}
// Gives player id's link this name ("" for their number). message(link, had, entry): what the commit says. → { n, link,
// was (the name it had) } or { error, status }
async function saveLink(env, ctx, id, asked, message) {
  const link = asked.trim().normalize("NFC");
  if (link) {
    if (!linkOk(link)) return { error: "link", status: 400 };
    if (NOT_LINKS.has(linkFold(link)) || (await namesSomeone(env, ctx, link, id))) return { error: "taken", status: 409 };
  }
  const saved = await editLinks(env, (data) => {
    const had = data.players[id], was = (had && had.link) || "";
    if (!link && !was) return { skip: true, entry: had || null, was };
    const folded = linkFold(link);
    if (link && Object.entries(data.players).some(([k, p]) => k !== id && p && typeof p.link === "string" && linkFold(p.link) === folded)) {
      return { error: "taken", status: 409 };
    }
    const entry = { ...had, n: had && Number.isInteger(had.n) ? had.n : ++data.last };
    if (link) entry.link = link;
    else delete entry.link;
    if (had && had.n === entry.n && had.link === entry.link) return { skip: true, entry, was };
    data.players[id] = entry;
    return { entry, was, message: message(link, had, entry) };
  });
  if (saved.error) return saved;
  if (saved.text) await showFile(env, LINKS_FILE, saved.text).catch((e) => console.error(`link: couldn't update the cached copy: ${(e && e.message) || e}`));
  const entry = saved.entry || {};
  return { n: Number.isInteger(entry.n) ? entry.n : null, link: entry.link || "", was: saved.was };
}

/* ---------- Their Discord on their profile ----------
   A player's Discord name and picture, under their name in their panel, open their profile on Discord, in a new tab,
   through /to-discord/<ref>: that sends the browser on to discord.com/users/<id> (which opens the Discord app where
   it's installed), as the page never has the ID. The address it sends them to has the ID in it, so it's only for
   someone signed in: anyone else signs in with Discord first, which brings them back here and on to the profile. */
// GET /to-discord/<ref>: on to their profile on Discord
async function toDiscord(request, env, path) {
  const m = /^\/to-discord\/([A-Za-z0-9_-]{27})\/?$/.exec(path);
  const id = m && (await idOfRef(env, m[1]));
  if (!id) return new Response("Not found", { status: 404 });
  if (!(await readSession(request, env))) {
    return new Response(null, { status: 302, headers: { Location: `/api/login?to=/to-discord/${m[1]}`, "Cache-Control": "no-store" } });
  }
  return new Response(null, { status: 302, headers: { Location: `https://discord.com/users/${id}`, "Cache-Control": "no-store" } });
}

/* ---------- Their roles on their profile ----------
   A player's panel has a tag under their name for each of these roles they have on our Discord: Owner, Admin, Mod,
   Course Maker, and Nitro Booster. TAG_ROLES (wrangler.toml) says which role ID is which tag, in the order they show.
   The page names them (pl.tag.<tag>), so renaming a role on Discord changes nothing here. As the page never has the
   ID, it asks with their ref. Their roles come from memberOf, so they're at most a minute old.
     GET /api/tags/<ref>   → { tags: ["owner", …] }, in TAG_ROLES' order ([] when they aren't on our server) */
const TAGS = ["owner", "admin", "mod", "maker", "booster"];
// TAG_ROLES as [[tag, role ID], …], leaving out anything that isn't a tag above and a role ID
const tagRoles = (env) => idList(env.TAG_ROLES).map((x) => x.split(":")).filter(([tag, role]) => TAGS.includes(tag) && /^\d{17,20}$/.test(role || ""));
async function roleTags(env, path) {
  const m = /^\/api\/tags\/([A-Za-z0-9_-]{27})\/?$/.exec(path);
  const id = m && (await idOfRef(env, m[1]));
  if (!id) return answer(404, { error: "id" });
  const roles = tagRoles(env);
  if (!roles.length || !env.DISCORD_BOT_TOKEN) return answer(200, { tags: [] });
  const member = await memberOf(env, id, 60);
  return answer(200, { tags: member ? roles.filter(([, role]) => member.roles.includes(role)).map(([tag]) => tag) : [] });
}

/* ---------- Changing your name on the boards ----------
   A signed-in player can change the in-game name on every run of theirs (Your name, in their own panel), for when they
   go by a new one in Overwatch: BALLMYBLOVED's runs all say BALLHALLAA from then on. It's every run with their Discord
   ID: the runs sent from the website (runs.json, waiting, turned down, and taken off too), the boards posted before and
   the legacy runs linked to them (history.json), the in-game top 10s (the leaderboards/*.opy files on the data
   branch), and the in-game legacy boards (a copy of src/courses/<course>/legacy.opy on the data branch, see
   legacyBoards). They all change in one commit, so the boards never have some runs under the old name and some under
   the new. Get code has them within ENGINE_TTL, like new runs on the in-game top 10s. Ballkyrie's leaderboard code goes by Discord ID where a run has one, so to it the boards haven't changed: it posts
   nothing new and pings nobody, and the next in-game top 10s it writes keep the new name. Pictures of boards already
   posted on Discord keep the old one.
   The names they had before go in links.json, in the same commit, as "was" on their line (see oldNames), newest first,
   and their panel lists them under Previous names. Only names from runs that are or were on a board do, not one from a run
   that's waiting, turned down, or taken off. A name a moderator or admin changed isn't kept, as it's most likely a bad one.
   They can take any of them off again (Change, by Previous names): it goes from "was", and runs still under it, like a
   claimed legacy one, get the name they go by now. The commit doesn't say which, as it's public.
   Names follow the same rules as a run's (nameOk, saved in capitals) and, like a run's, aren't checked against
   other players', since in-game names aren't unique.
     POST /api/name   { name } → { ok: true, name, changed, was } (changed: how many runs it changed, 0 when they all had
                      it already, and was: their previous names now) or { error }: login (not signed in), name (not a name like that), none (no runs
                      to change), locked (a moderator or admin set it), rate (too many), off, or bad
     POST /api/name   { forget: [names], now (the name their panel has) } → { ok: true, name, was } or the same errors
                      (locked: one of them is the name they're kept on)
   SUBMIT_LIMIT (wrangler.toml) allows 5 changes a minute from one Discord account, apart from their runs'. */
// The rows of an in-game top 10: lb[1] = "NAME, 3:54.23, 5"  # discord: <id> (assistedLb[…] too), with or without an ID
const BOARD_ROW = /^([ \t]*\w+\[\d+\][ \t]*=[ \t]*")([^",\n]*)(,[^"\n]*"(?:[ \t]*#[ \t]*discord:[ \t]*(\d{17,20})\b)?)/gm;
// Whose runs to rename, as a test of a run: a Discord account's, or a name's from the legacy boards that isn't linked to
// one (which only a moderator or admin can change, see "What moderators and admins can change about a player")
const runsOfId = (id) => (r) => r.discord === id;
const runsOfName = (name) => (r) => !r.discord && upper(r.name) === upper(name);
// Gives a run the name, if it's theirs, and keeps count in tally: { mine (their runs), changed, was (the names they had),
// shown (the ones of those on a board, now or before) }. shown: whether this run is one of those
function renameRun(r, theirs, name, tally, shown = true) {
  if (!r || typeof r.name !== "string" || !theirs(r)) return;
  tally.mine++;
  if (r.name === name) return;
  tally.was.add(r.name);
  if (shown) tally.shown.add(r.name);
  r.name = name;
  tally.changed++;
}
// runs.json's data: every group, so a run that's waiting, turned down, or taken off has it too
function renameRuns(data, theirs, name, tally) {
  for (const k of RUN_GROUPS) {
    for (const list of Object.values(data[k])) for (const r of Array.isArray(list) ? list : []) renameRun(r, theirs, name, tally, SHOWN_GROUPS.includes(k));
  }
}
// A player's previous names, as "was" on their line in links.json has them, newest first
const OLD_NAMES_MAX = 20;
const oldNames = (entry) => (entry && Array.isArray(entry.was) ? entry.was.filter((x) => typeof x === "string") : []);
// links.json's data with the names in add on player id's, ahead of the ones they have, and without the ones in gone
// → whether that changed anything. Never the name they go by now, nor one a moderator gave them (PLAIN_NAME).
function keepOldNames(data, id, add, gone, now) {
  const entry = data.players[id], had = oldNames(entry), was = [];
  for (const x of [...add, ...had].map(sameCaps)) {
    if (x !== sameCaps(now) && !was.includes(x) && !gone.includes(x) && !PLAIN_NAMES.test(x)) was.push(x);
  }
  was.splice(OLD_NAMES_MAX);
  if (was.join() === had.join()) return false;
  const { was: _, ...rest } = entry || {};
  // A new player has no number yet (see numberPlayers)
  data.players[id] = { ...rest, n: Number.isInteger(rest.n) ? rest.n : ++data.last, ...(was.length ? { was } : {}) };
  return true;
}
const sameCaps = (name) => caps(String(name).trim());
// The names to take off a profile, as the page sends them: [] for none, or null when that's no list of names
function namesToForget(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 50 || list.some((x) => typeof x !== "string" || !x.trim() || x.length > 64)) return null;
  return [...new Set(list.map(sameCaps))];
}
// Takes these names (from namesToForget) off player id's profile. asked: the name their panel has, which runs still under
// one of them get, or the one on their newest run when that isn't on any → { name, names (their previous names now), gone
// (the ones it took off) } or { error, status }
async function forgetNames(env, ctx, id, gone, asked, message) {
  const { files } = await gameInfo(env, ctx);
  if (!files) return { error: "off", status: 503 };
  const theirs = everyRun(files, SHOWN_GROUPS).filter((r) => r.discord === id && !gone.includes(sameCaps(r.name)));
  const run = theirs.find((r) => sameCaps(r.name) === sameCaps(asked || "")) || theirs.reduce((a, r) => (a && runDay(a) >= runDay(r) ? a : r), null);
  if (!run) return { error: "none", status: 400 };
  const name = sameCaps(run.name);
  const saved = await renameAll(env, (r) => r.discord === id && gone.includes(sameCaps(r.name)), name, () => message, { id, forget: gone });
  return saved.error ? saved : { name, names: saved.names, gone: saved.gone };
}
// And the claims to a legacy name (see "Claiming legacy runs"), so one that's waiting still finds its runs → how many
function renameClaims(data, was, name) {
  const theirs = (was && Array.isArray(data.claims) ? data.claims : []).filter((c) => c && typeof c.name === "string" && upper(c.name) === upper(was));
  theirs.forEach((c) => { c.name = name; });
  return theirs.length;
}
// history.json's data: the legacy runs, and every board posted, regular and assisted, the archived ones too
function renameHistory(data, theirs, name, tally) {
  for (const e of Object.values(data)) {
    if (!e || typeof e !== "object") continue;
    if (Array.isArray(e.legacy)) e.legacy.forEach((r) => renameRun(r, theirs, name, tally));
    for (const list of [e, ...(Array.isArray(e.archives) ? e.archives : [])]) {
      for (const k of ["boards", ASSISTED]) {
        if (list && Array.isArray(list[k])) list[k].forEach((b) => Array.isArray(b) && b.forEach((r) => renameRun(r, theirs, name, tally)));
      }
    }
  }
}
// An in-game top 10's text → the new text. It has names in capitals, the way Ballkyrie's leaderboard code writes them
// (opyText() in its game-boards.mjs).
function renameBoard(body, theirs, name, tally) {
  const upperName = name.toUpperCase();
  return body.replace(BOARD_ROW, (all, before, had, after, who) => {
    const run = { name: had.trim(), discord: who };
    if (!theirs(run)) return all;
    renameRun(run, theirs, upperName, tally);
    return before + run.name + after;
  });
}
// Files to save to the data branch in one commit ({ path: text }), as createCommitOnBranch takes them, with refs for
// the Discord IDs once DATA_REFS is on (see "Discord IDs stay here")
const sealedFiles = (env, next) => Promise.all(Object.entries(next).map(async ([path, out]) => ({ path, contents: base64(utf8.encode(await sealIds(env, out))) })));
// GitHub's GraphQL API, as the GitHub App (or GITHUB_TOKEN): → its data, or throws with what it said
async function graphql(headers, query, variables) {
  const r = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000),
  });
  const out = await r.json().catch(() => null);
  if (!r.ok || !out || out.errors) throw new Error(`GitHub said ${r.status} ${JSON.stringify((out && out.errors) || out).slice(0, 300)}`);
  return out.data;
}
// The data branch's files with runs in them (runs.json, history.json, and the in-game top 10s), as they are at its
// newest commit, with Discord IDs for the refs in them: → { head (that commit), files: { path: text } }. Two questions, the commit and then its files, so
// the files are that commit's even when something's saved in between.
// also: other files there to read too, like Paraíso's (8) leaderboards/8-paraíso.json (see archiveRuns)
async function boardFiles(env, headers, also = []) {
  const [owner, repo] = REPO.split("/");
  const branch = dataBranch(env);
  const head = await graphql(headers, `query($owner: String!, $repo: String!, $ref: String!) {
    repository(owner: $owner, name: $repo) { ref(qualifiedName: $ref) { target { oid } } } }`, { owner, repo, ref: `refs/heads/${branch}` });
  const oid = head.repository && head.repository.ref && head.repository.ref.target.oid;
  if (!oid) throw new Error(`there's no ${branch} branch`);
  const dir = await graphql(headers, `query($owner: String!, $repo: String!, $at: String!) {
    repository(owner: $owner, name: $repo) { object(expression: $at) { ... on Tree { entries { name object { ... on Blob { text isTruncated } } } } } } }`,
  { owner, repo, at: `${oid}:leaderboards` });
  const files = {};
  for (const e of (dir.repository.object && dir.repository.object.entries) || []) {
    const path = `leaderboards/${e.name}`;
    if (path !== RUNS_FILE && path !== HISTORY_FILE && !/\.opy$/.test(e.name) && !also.includes(path)) continue;
    if (!e.object || typeof e.object.text !== "string" || e.object.isTruncated) throw new Error(`${path} is too big to read this way`);
    files[path] = await openIds(env, e.object.text);
  }
  return { head: oid, files };
}
// links.json on the data branch at that commit (oid), with Discord IDs for the refs in it, or null without one
async function linksAt(env, headers, oid) {
  const [owner, repo] = REPO.split("/");
  const got = await graphql(headers, `query($owner: String!, $repo: String!, $at: String!) {
    repository(owner: $owner, name: $repo) { object(expression: $at) { ... on Blob { text isTruncated } } } }`, { owner, repo, at: `${oid}:${LINKS_FILE}` });
  const b = got.repository.object;
  if (!b) return null;
  if (typeof b.text !== "string" || b.isTruncated) throw new Error(`${LINKS_FILE} is too big to read this way`);
  return openIds(env, b.text);
}
/* The in-game legacy boards: each course's src/courses/<course>/legacy.opy, legacyLb[i] = "NAME, 4:39.--, 9", the
   legacy runs in history.json written out for the lobby. They're the game's code, on main, but the website's Get code
   reads src/courses/ from the data branch first (isLive), so a copy there with the new name is what everyone gets from
   then on, without a release. Their rows have no Discord ID, so a player's are found by their legacy runs in
   history.json: the same time and mistakes, and the same name when two rows have those. */
const LEGACY_ROW = /^([ \t]*legacyLb\[\d+\][ \t]*=[ \t]*")([^",\n]*)(,[ \t]*([^,"\n]*?)[ \t]*,[ \t]*(\d+)[ \t]*")/gm;
// Their legacy runs in history.json's data (before it's changed), by course number: { "1": [{ name, time, mistakes }] }
function legacyOfPlayer(history, theirs) {
  const out = {};
  for (const [n, e] of Object.entries(history)) {
    const runs = (e && Array.isArray(e.legacy) ? e.legacy : []).filter((r) => r && typeof r.name === "string" && theirs(r));
    if (runs.length) out[n] = runs.map((r) => ({ name: r.name, time: r.time, mistakes: r.mistakes }));
  }
  return out;
}
// The legacy boards of these courses (numbers), as they'd be compiled: the data branch's copy at that commit (oid),
// or else the code branch's → { path: text }
async function legacyBoards(env, headers, oid, ns) {
  if (!ns.length) return {};
  const [owner, repo] = REPO.split("/");
  const code = codeBranch(env);
  const list = await graphql(headers, `query($owner: String!, $repo: String!, $at: String!) {
    repository(owner: $owner, name: $repo) { object(expression: $at) { ... on Tree { entries { name } } } } }`,
  { owner, repo, at: `${code}:src/courses` });
  const dirs = ((list.repository.object && list.repository.object.entries) || []).map((e) => e.name)
    .filter((d) => ns.includes((/^(\d+)-/.exec(d) || [])[1]));
  if (!dirs.length) return {};
  const blob = (k, at) => `${k}: object(expression: ${JSON.stringify(at)}) { ... on Blob { text isTruncated } }`;
  const got = await graphql(headers, `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {
    ${dirs.map((d, i) => blob(`d${i}`, `${oid}:src/courses/${d}/legacy.opy`) + " " + blob(`c${i}`, `${code}:src/courses/${d}/legacy.opy`)).join("\n")} } }`,
  { owner, repo });
  const files = {};
  dirs.forEach((d, i) => {
    const b = got.repository[`d${i}`] || got.repository[`c${i}`];
    if (!b) return; // a course with no legacy board
    if (typeof b.text !== "string" || b.isTruncated) throw new Error(`src/courses/${d}/legacy.opy is too big to read this way`);
    files[`src/courses/${d}/legacy.opy`] = b.text;
  });
  return files;
}
// A legacy board's text, with the rows of these runs ({ name, time, mistakes }, theirs before) under the new name, in
// capitals like the rest of it → { text, n (rows changed) }
function renameLegacyBoard(body, runs, name) {
  const upperName = name.toUpperCase();
  const rows = [...body.matchAll(LEGACY_ROW)].map((m) => ({ at: m.index, name: m[2].trim(), time: m[4], mistakes: Number(m[5]) }));
  const theirs = new Set();
  for (const run of runs) {
    const same = rows.filter((r) => !theirs.has(r) && r.time === run.time && r.mistakes === run.mistakes);
    const row = same.find((r) => r.name.toUpperCase() === run.name.toUpperCase()) || (same.length === 1 ? same[0] : null);
    if (row) theirs.add(row);
  }
  let n = 0;
  const text = body.replace(LEGACY_ROW, (all, before, had, after, time, miss, at) => {
    const row = rows.find((r) => r.at === at);
    if (!row || !theirs.has(row) || had.trim() === upperName) return all;
    n++;
    return before + upperName + after;
  });
  return { text, n };
}
async function rename(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  if (!loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `name:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 4096 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  const forget = namesToForget(body ? body.forget : null);
  if (!forget || (!forget.length && typeof body.name !== "string")) return answer(400, { error: "bad" });
  if (forget.length) {
    const rules = await playerRules(env, user.id);
    if (rules.locked && forget.includes(sameCaps(rules.name || ""))) return answer(403, { error: "locked" });
    const saved = await forgetNames(env, ctx, user.id, forget, typeof body.now === "string" ? body.now : "", "chore(leaderboard): a player takes previous names off their profile");
    if (saved.error) return answer(saved.status, { error: saved.error });
    if (saved.gone.length) ctx.waitUntil(logPlayer(env, ctx, { id: user.id, title: `${titleSafe(user.name)} took previous names off their profile`, lines: [goneLine(saved.gone)], site: new URL(request.url).origin }));
    return answer(200, { ok: true, name: saved.name, was: saved.names });
  }
  const name = caps(cleanName(body.name));
  if (!nameOk(name)) return answer(400, { error: "name" });
  if ((await playerRules(env, user.id)).locked) return answer(403, { error: "locked" });
  const saved = await renameAll(env, runsOfId(user.id), name, (was) => `chore(leaderboard): ${user.name} goes by ${name} on the boards now, not ${was.join(", ")}`, { id: user.id });
  if (saved.error) return answer(saved.status, { error: saved.error });
  // And on their Discord profile, which has their name (see "Stats on Discord profiles")
  if (saved.changed) {
    ctx.waitUntil(profileAfterRun(env, ctx, user.id));
    ctx.waitUntil(logPlayer(env, ctx, { id: user.id, title: `${titleSafe(user.name)} changed their name on the boards`, lines: [fromTo("Name", saved.was.join(", "), name)], site: new URL(request.url).origin }));
  }
  return answer(200, { ok: true, name, changed: saved.changed, ...(saved.names ? { was: saved.names } : {}) });
}
// Gives every run theirs (see runsOfId) says yes to the name. message(was): what the commit says. claims: the name
// whose claims change with it, for a legacy one. id: the player whose previous names the old ones go on (see
// keepOldNames), or with forget, the names to take off theirs instead. → { changed (how many), was (the names they had),
// names (id's previous names now), gone (the ones taken off) } or { error, status }
async function renameAll(env, theirs, name, message, { claims = "", id = "", forget = [] } = {}) {
  const off = { error: "off", status: 502 };
  let headers;
  try { headers = await runsApi(env); } catch (e) { console.error(`name: ${e.message}`); return off; }
  // Read, change, and save it all in one commit, read again from the top when something else was saved in between
  for (let attempt = 0; attempt < 3; attempt++) {
    let head, files;
    try { ({ head, files } = await boardFiles(env, headers)); } catch (e) { console.error(`name: couldn't read the boards, ${e.message}`); return off; }
    const tally = { mine: 0, changed: 0, was: new Set(), shown: new Set() };
    const next = {};
    let legacy = {}, names, gone = [];
    try {
      for (const [path, raw] of Object.entries(files)) {
        const before = tally.changed;
        let out;
        if (path === RUNS_FILE) { const data = loadRuns(raw); renameRuns(data, theirs, name, tally); if (renameClaims(data, claims, name)) next[path] = dumpRuns(data); out = () => dumpRuns(data); }
        else if (path === HISTORY_FILE) {
          const data = loadHistory(raw);
          legacy = legacyOfPlayer(data, theirs);
          renameHistory(data, theirs, name, tally);
          out = () => dumpHistory(data);
        } else { const edited = renameBoard(raw, theirs, name, tally); out = () => edited; }
        if (tally.changed > before) next[path] = out();
      }
      // Their rows on the in-game legacy boards too, even when history.json had the new name already
      for (const [path, raw] of Object.entries(await legacyBoards(env, headers, head, Object.keys(legacy)))) {
        const { text: edited, n } = renameLegacyBoard(raw, legacy[(/^src\/courses\/(\d+)-/.exec(path) || [])[1]] || [], name);
        if (n) next[path] = edited;
      }
      if (id && (tally.mine || forget.length)) {
        const links = loadLinks(await linksAt(env, headers, head));
        const had = [...oldNames(links.players[id]), ...tally.was].map(sameCaps);
        gone = forget.filter((x) => had.includes(x));
        if (keepOldNames(links, id, forget.length ? [] : [...tally.shown], forget, name)) next[LINKS_FILE] = dumpLinks(links);
        names = oldNames(links.players[id]);
      }
    } catch (e) { console.error(`name: couldn't read the boards, ${e.message}`); return off; }
    if (!tally.mine && !forget.length) return { error: "none", status: 400 };
    if (!Object.keys(next).length) return { changed: 0, was: [], names, gone };
    const [owner, repo] = REPO.split("/");
    try {
      await graphql(headers, `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`, {
        input: {
          branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: dataBranch(env) },
          expectedHeadOid: head,
          message: { headline: message([...tally.was]) },
          fileChanges: { additions: await sealedFiles(env, next) },
        },
      });
    } catch (e) {
      // The branch moved on since it was read (GitHub says it "expected" it at that commit): read it again. Anything
      // else won't go better a second time.
      if (/expect/i.test(e.message) && attempt < 2) continue;
      console.error(`name: couldn't save it, ${e.message}`);
      return off;
    }
    // The site shows it straight away, like a saved run (see showSaved)
    try {
      const copy = await latestCopy(env, "game");
      if (copy) {
        const d = JSON.parse(copy);
        for (const [path, out] of Object.entries(next)) {
          const key = Object.keys(d.files).find((k) => k.normalize("NFC") === path.normalize("NFC"));
          if (key) d.files[key] = out;
        }
        await saveCopy(env, "game", 60, JSON.stringify(d));
      }
    } catch (e) { console.error(`name: couldn't update the cached copy: ${(e && e.message) || e}`); }
    return { changed: tally.changed, was: [...tally.was], names, gone };
  }
  return off;
}

/* ---------- What moderators and admins can change about a player ----------
   For bad names and the like, moderators (REVIEWER_ROLES) and admins (ADMIN_ROLES) get Change this player in anyone else's
   panel, for:
     - their name on the boards, on every run, the way they'd change it themselves (see "Changing your name on the
       boards"), or a name from the legacy boards that isn't linked to a Discord account. Admins give it any name.
       Moderators change it to PLAIN_NAME, with a number after it when someone else has that (plain, see plainName)
     - their previous names (see "Changing your name on the boards"), which they can take off their profile, any of
       them (forget). Runs still under another name, like a claimed legacy one, get the name they go by now.
     - the name on their link, or back to their number (see "Players' own links"). Moderators only take a name off.
     - keeping it that way (locked): they can't change either, and any run they send goes on under that name
     - hiding their Discord name and picture everywhere on the site (hidden): the players list has neither for them
     - blocking them (blocked): they can't send, fix, or put back a run, claim legacy runs, send or change a course, or
       save a WIP course ("blocked" from each of those). What they've sent stays, and they can still take a run back.
   Moderators can't change another moderator, an admin, or the owner (isStaff), nor undo what an admin set (adminSet): a name
   or link an admin gave, for as long as the player still has it, or the lock, hiding, or block while they're on. Once an admin
   locks a player, that goes for their name and link too, whoever set those.
   Every change needs a reason. Ballkyrie sends them a DM about what changed, with the reason. A legacy name has nobody
   to tell, so its reason is just in the log on Discord.
   locked, hidden, and blocked are in PROFILES as player:<Discord ID>, not in the public data, so nobody else can look up who has
   them, with the last 20 changes and who made them. Without PROFILES (the test copy), only the name and link can change.
     { "locked": true, "name" (the one they're kept on), "hidden": true, "blocked": true,
       "admin": { "name", "link", "locked", "hidden", "blocked" } (what an admin set, with whichever of them they did),
       "log": [{ "at", "by" (whose Discord ID), "byName", "did": ["name", "names", "link", "locked", …], "reason" }] }
   A legacy name an admin gave has player:n:<NAME>, with just "admin".
   hidden and blocked are in the key's metadata too, so the players list and the list of blocked players find them all in
   one look (playersWith).
     GET  /api/blocked        → { players: [{ id, name, avatar (as Discord has them), hidden, last }] }: everyone who's blocked,
                              newest first, for moderators and admins, as one with no runs has no panel to come across
     GET  /api/player/<ref>   → { locked, hidden, blocked, rules (whether those can be set), last: { at, by, byName, reason } or
                              null, admin (for a moderator: what they can't change, as an admin set it), staff (whether
                              they can't change this player at all) }, for moderators and admins
     POST /api/player         { discord, name, link, forget, now (both as in POST /api/name), locked, hidden, blocked, reason }, or { legacy (the name now), name, reason }, with
                              plain: true in place of name for PLAIN_NAME: what's left
                              out stays as it is → { ok, name, link, n, what the GET above says, player (their Discord name and
                              picture, once they show again) } or { error }: login, bad (not a moderator, or one sending a name, say), staff (a moderator changing another, or an
                              admin), admin (or something an admin set), reason (none given), name, none (no
                              runs), link, taken, rate, or off. When the name couldn't be saved, link and n say what the
                              link is now all the same. */
// The name moderators give (one a player has already stays): BALLKOURER, or with someone else on that,
// BALLKOURER2, BALLKOURER3, and so on, as two unlinked legacy players with the same name would be one player, and two on a
// board would look like one. id: the player's Discord ID, or "" for a legacy name
const PLAIN_NAME = "BALLKOURER", PLAIN_NAMES = /^BALLKOURER\d*$/;
function plainName(files, theirs, id) {
  const all = everyRun(files);
  const had = all.find((r) => theirs(r) && PLAIN_NAMES.test(upper(r.name)));
  if (had) return upper(had.name);
  const taken = new Set([...all.filter((r) => !theirs(r)).map((r) => linkFold(r.name)),
    ...Object.entries(linksIn(files)).filter(([k, p]) => k !== id && p && typeof p.link === "string").map(([, p]) => linkFold(p.link))]);
  let name = PLAIN_NAME;
  for (let k = 2; taken.has(linkFold(name)) && k < 100; k++) name = PLAIN_NAME + k; // 12 letters at most, so 99
  return name;
}
// Whether user is an "admin", a "moderator", or neither (""). Discord not answering counts as neither.
async function staffOf(env, user, maxAge = 0) {
  if (!user || !env.DISCORD_BOT_TOKEN) return "";
  try {
    const member = await memberOf(env, user.id, maxAge);
    return isAdminIn(env, member) ? "admin" : isReviewerIn(env, member) ? "moderator" : "";
  } catch (e) {
    console.error(`staff ${user.id}: couldn't tell if they have a moderator or admin role: ${(e && e.message) || e}`);
    return "";
  }
}
// Whether they're a moderator, an admin, or the owner. Throws when Discord doesn't say.
async function isStaff(env, id, maxAge = 0) {
  const member = env.DISCORD_BOT_TOKEN ? await memberOf(env, id, maxAge) : null;
  return isAdminIn(env, member) || isReviewerIn(env, member) || (!!member && tagRoles(env).some(([tag, role]) => tag === "owner" && member.roles.includes(role)));
}
// What an admin set about a player that's still so, which moderators leave alone: "name", "link", "locked", "hidden", "blocked".
// name and link: what those are now
function adminSet(rules, { name, link }) {
  const set = rules.admin || {}, kept = !!(set.locked && rules.locked);
  return [(kept || (set.name && set.name === upper(name || ""))) && "name", (kept || (set.link && set.link === link)) && "link", kept && "locked", ...["hidden", "blocked"].map((k) => set[k] && rules[k] && k)].filter(Boolean);
}
async function adminSetNow(env, ctx, id, rules) {
  if (!rules.admin) return [];
  const { files } = await gameInfo(env, ctx);
  return adminSet(rules, { name: nameOnBoards(files, id), link: (linksIn(files)[id] || {}).link || "" });
}
const playerRulesKey = (id) => `player:${id}`;
const legacyRules = (name) => `n:${upper(name)}`; // in place of an ID, for a legacy name
const playerRules = async (env, id) => (env.PROFILES && (await env.PROFILES.get(playerRulesKey(id), "json"))) || {};
// The ones that are on or off
const RULE_SWITCHES = ["locked", "hidden", "blocked"];
// Saves someone's rules, with what was done to them (did), by whom, and why
async function saveRules(env, id, rules, did, user, reason) {
  rules.log = [...(Array.isArray(rules.log) ? rules.log : []), { at: stamp(), by: user.id, byName: user.name, did, reason }].slice(-20);
  await putRules(env, id, rules);
}
const putRules = (env, id, rules) => env.PROFILES.put(playerRulesKey(id), JSON.stringify(rules),
  rules.hidden || rules.blocked ? { metadata: { ...(rules.hidden ? { hidden: true } : {}), ...(rules.blocked ? { blocked: true } : {}) } } : {});
// Whether a moderator or admin stopped them from sending anything. PROFILES not answering counts as no.
const isBlocked = async (env, user) => !!(await playerRules(env, user.id).catch(() => ({}))).blocked;
const hiddenPlayers = (env) => playersWith(env, "hidden");
async function playersWith(env, what) {
  if (!env.PROFILES) return [];
  const out = [];
  let cursor;
  do {
    const got = await env.PROFILES.list({ prefix: playerRulesKey(""), ...(cursor ? { cursor } : {}) });
    out.push(...got.keys.filter((k) => k.metadata && k.metadata[what]).map((k) => k.name.slice(playerRulesKey("").length)));
    cursor = got.list_complete ? null : got.cursor;
  } while (cursor);
  return out;
}
// The name on a player's newest run, or ""
function nameOnBoards(files, id) {
  const when = (r) => String(r.sentAt || runDay(r));
  return everyRun(files).filter((r) => r.discord === id).reduce((a, r) => (a && when(a) >= when(r) ? a : r), null)?.name || "";
}
// The players list as it is from now on: without their Discord name and picture, or with them again (looked up right
// then) → what they show as, or null
async function showHidden(env, id, hidden) {
  const person = hidden || !env.DISCORD_BOT_TOKEN ? null : await lookUp(env.DISCORD_BOT_TOKEN, id, { left: 2 }).catch(() => null);
  const copy = await latestCopy(env, "players");
  if (copy) {
    const d = JSON.parse(copy);
    if (person) d[id] = { ...person, at: Date.now() };
    else d[id] = {};
    await saveCopy(env, "players", 5 * 60, JSON.stringify(d));
  }
  return person;
}
async function playerNow(request, env, ctx, path) {
  const user = await readSession(request, env);
  const staff = await staffOf(env, user, 60);
  if (!staff) return answer(403, { error: "bad" });
  const m = /^\/api\/player\/([A-Za-z0-9_-]{27})\/?$/.exec(path);
  const id = m && (await idOfRef(env, m[1]));
  if (!id) return answer(404, { error: "bad" });
  const rules = await playerRules(env, id), mod = staff !== "admin";
  return answer(200, { ...rulesShown(env, rules), admin: mod ? await adminSetNow(env, ctx, id, rules) : [], staff: mod && (await isStaff(env, id, 60)) });
}
// What moderators and admins see of them
function rulesShown(env, { locked, hidden, blocked, log }) {
  return { locked: !!locked, hidden: !!hidden, blocked: !!blocked, rules: !!env.PROFILES, last: lastOf(log) };
}
const lastOf = (log) => { const x = Array.isArray(log) && log[log.length - 1]; return x ? { at: x.at, by: x.by, byName: x.byName, reason: x.reason || "" } : null; };
async function blockedPlayers(request, env) {
  if (!(await staffOf(env, await readSession(request, env), 60))) return answer(403, { error: "bad" });
  const calls = { left: 30 }; // Cloudflare lets one request make 50 in all; anyone past that has no name in the list
  const out = await Promise.all((await playersWith(env, "blocked")).map(async (id) => {
    const [{ log, hidden }, who] = await Promise.all([playerRules(env, id), lookUp(env.DISCORD_BOT_TOKEN, id, calls).catch(() => null)]);
    // Who blocked them and why, not whoever changed something else since
    return { id, name: (who && who.name) || "", avatar: (who && who.avatar) || "", hidden: !!hidden, last: lastOf((Array.isArray(log) ? log : []).filter((x) => x.did.includes("blocked"))) };
  }));
  return answer(200, { players: out.sort((a, b) => String(b.last && b.last.at).localeCompare(String(a.last && a.last.at))) });
}
const aStaff = (staff) => (staff === "admin" ? "An admin" : "A moderator");
// What it says to the player
function playerChangedMessage({ did, name, gone, link, n, locked, hidden, blocked, reason, site, staff }) {
  const address = link || n ? `${site}/profile/${encodeURIComponent(link || n)}` : "";
  const lines = [
    did.includes("name") ? `Your name on the boards is **${mdSafe(name)}** now, on every run of yours.` : "",
    did.includes("names") ? `${gone.length === 1 ? "This previous name doesn’t" : "These previous names don’t"} show on your profile any more: ${boldNames(gone)}` : "",
    did.includes("link") && address ? `Your link is ${address} now.` : "",
    did.includes("locked") ? (locked ? "You can’t change your name or link yourself any more." : "You can change your name and link yourself again.") : "",
    did.includes("hidden") ? (hidden ? "Your Discord name and picture don’t show on the site any more." : "Your Discord name and picture show on the site again.") : "",
    did.includes("blocked") ? (blocked ? "You can’t send runs, courses, or legacy run claims any more." : "You can send runs, courses, and legacy run claims again.") : "",
  ].filter(Boolean);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `${aStaff(staff)} changed your profile on ballkour.com`,
      url: address || site,
      color: YELLOW,
      description: `${lines.join("\n")}\n\nIf you think it’s a mistake, open a ticket on our Discord here: <#${TICKETS_CHANNEL}>`,
      fields: [{ name: "Reason", value: mdSafe(reason).slice(0, 1024) }],
    }],
  };
}
const BLOCKED_LINE = "They can’t send runs, courses, or legacy run claims any more"; // in the log
async function changePlayer(request, env, ctx) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  const { origin } = new URL(request.url);
  if (request.headers.get("Origin") !== origin) return answer(403, { error: "bad" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  // Discord is asked right then, so taking the role away takes this away too
  const staff = await staffOf(env, user);
  if (!staff) return answer(403, { error: "bad" });
  if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: `player:${user.id}` })).success) return answer(429, { error: "rate" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 4096 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const id = String(body.discord || ""), legacy = !id && typeof body.legacy === "string" ? body.legacy.trim() : "";
  const plain = body.plain === true, forget = legacy ? [] : namesToForget(body.forget);
  if (!forget) return answer(400, { error: "bad" });
  if (legacy ? legacy.length > 64 || !(plain || typeof body.name === "string") : !/^\d{17,20}$/.test(id)) return answer(400, { error: "bad" });
  const admin = staff === "admin", was = await playerRules(env, legacy ? legacyRules(legacy) : id);
  if (!admin) {
    // Only admins type names
    if ((!plain && typeof body.name === "string") || (typeof body.link === "string" && body.link.trim())) return answer(403, { error: "bad" });
    if (legacy && was.admin) return answer(403, { error: "admin" });
    if (!legacy) {
      let theirs;
      try { theirs = await isStaff(env, id); } catch (e) { console.error(`player ${id}: couldn't tell if they're a moderator or admin: ${(e && e.message) || e}`); return answer(502, { error: "off" }); }
      if (theirs) return answer(403, { error: "staff" });
      const set = await adminSetNow(env, ctx, id, was);
      const asked = [plain && "name", typeof body.link === "string" && "link", ...RULE_SWITCHES.map((k) => typeof body[k] === "boolean" && body[k] !== !!was[k] && k)];
      const kept = set.includes("name") && forget.includes(sameCaps((was.admin && was.admin.name) || was.name || "")); // it's their name now
      if (kept || asked.some((k) => k && set.includes(k))) return answer(403, { error: "admin" });
    }
  }
  const reason = oneLine(body.reason, 300);
  if (!reason) return answer(400, { error: "reason" });
  let name = null;
  if (plain) {
    const { files } = await gameInfo(env, ctx);
    if (!files) return answer(503, { error: "off" });
    name = plainName(files, legacy ? runsOfName(legacy) : runsOfId(id), id);
  } else if (typeof body.name === "string") name = caps(cleanName(body.name));
  if (name !== null && !nameOk(name)) return answer(400, { error: "name" });
  // The bad name stays out of the commit messages, which anyone can read
  if (legacy) {
    // These players go by their names alone, so one that's someone else's would make the two of them one player
    const { files } = await gameInfo(env, ctx);
    if (!files) return answer(503, { error: "off" });
    const same = upper(name) === upper(legacy), folded = linkFold(name);
    if (!same && (everyRun(files).some((r) => !r.discord && linkFold(r.name) === folded) ||
      Object.values(linksIn(files)).some((p) => p && typeof p.link === "string" && linkFold(p.link) === folded))) return answer(409, { error: "taken" });
    const saved = await renameAll(env, runsOfName(legacy), name, () => `chore(leaderboard): change a name on the legacy boards to ${name}, by ${user.name}`, { claims: legacy });
    if (saved.error) return answer(saved.status, { error: saved.error });
    if (saved.changed && admin && env.PROFILES) {
      await env.PROFILES.delete(playerRulesKey(legacyRules(legacy)));
      await env.PROFILES.put(playerRulesKey(legacyRules(name)), JSON.stringify({ admin: { name: upper(name) } }));
    }
    if (saved.changed) ctx.waitUntil(logPlayer(env, ctx, { id: "", legacy: name, title: `${aStaff(staff)} changed a name on the legacy boards`, lines: [fromTo("Name", saved.was.join(", "), name)], by: user.name, reason, site: origin }));
    return answer(200, { ok: true, name });
  }

  const did = [], lines = [];
  let gone = []; // the previous names it took off
  const log = () => logPlayer(env, ctx, { id, title: `${aStaff(staff)} changed a player`, lines, by: user.name, reason, site: origin });
  let link = null;
  if (typeof body.link === "string") {
    link = await saveLink(env, ctx, id, body.link, (to, had, entry) => `chore(links): player ${entry.n}'s link ${to ? `has the name ${to}` : "goes back to their number"} now, by ${user.name}`);
    if (link.error) return answer(link.status, { error: link.error });
    if (link.link !== link.was) { did.push("link"); lines.push(linkLine(link.was, link.link, link.n)); }
  }
  const at = link ? { link: link.link, n: link.n } : {};
  let names = null; // their previous names now, with some taken off
  if (name !== null || forget.length) {
    const saved = name === null ? await forgetNames(env, ctx, id, forget, typeof body.now === "string" ? body.now : "", `chore(leaderboard): take previous names off a player's profile, by ${user.name}`)
      : await renameAll(env, runsOfId(id), name, () => `chore(leaderboard): change a player's name on the boards to ${name}, by ${user.name}`, forget.length ? { id, forget } : {});
    if (saved.error) {
      if (did.length) { // the link's saved all the same
        if (admin && env.PROFILES) await putRules(env, id, { ...was, admin: { ...was.admin, link: link.link } });
        ctx.waitUntil(log());
      }
      return answer(saved.status, { error: saved.error, ...at });
    }
    if (forget.length) names = saved.names;
    if (forget.length && saved.gone.length) { did.push("names"); lines.push(goneLine(saved.gone)); gone = saved.gone; }
    if (name !== null && saved.changed) { did.push("name"); lines.push(fromTo("Name", saved.was.join(", "), name)); ctx.waitUntil(profileAfterRun(env, ctx, id)); }
  }
  const rules = { ...was };
  if (env.PROFILES) {
    for (const k of RULE_SWITCHES) {
      if (typeof body[k] !== "boolean" || body[k] === !!was[k]) continue;
      if (body[k]) rules[k] = true;
      else delete rules[k];
      did.push(k);
    }
    if (rules.locked) rules.name = name || rules.name || nameOnBoards((await gameInfo(env, ctx)).files, id);
    else delete rules.name;
    // What an admin leaves locked, hidden, or blocked is theirs from then on, whoever did it first
    if (admin && did.length) {
      rules.admin = { ...was.admin, ...(did.includes("name") ? { name: upper(name) } : {}), ...(did.includes("link") ? { link: link.link } : {}), ...Object.fromEntries(RULE_SWITCHES.map((k) => [k, !!rules[k]])) };
    }
  }
  let player = null;
  if (did.length) {
    if (env.PROFILES) await saveRules(env, id, rules, did, user, reason);
    if (did.includes("hidden")) player = await showHidden(env, id, !!rules.hidden);
    if (did.includes("locked")) lines.push(rules.locked ? "They can’t change their name or link themselves any more" : "They can change their name and link themselves again");
    if (did.includes("hidden")) lines.push(rules.hidden ? "Their Discord name and picture are hidden on the site" : "Their Discord name and picture show on the site again");
    if (did.includes("blocked")) lines.push(rules.blocked ? BLOCKED_LINE : "They can send runs, courses, and legacy run claims again");
    ctx.waitUntil(log());
    const theirs = link || linksIn((await gameInfo(env, ctx)).files)[id] || {};
    ctx.waitUntil(tellPlayer(env, id, playerChangedMessage({ did, name, gone, link: theirs.link, n: theirs.n, locked: !!rules.locked, hidden: !!rules.hidden, blocked: !!rules.blocked, reason, site: origin, staff }), "a player a moderator or admin changed"));
  }
  return answer(200, { ok: true, ...(name !== null ? { name } : {}), ...(names ? { was: names } : {}), ...at, ...rulesShown(env, rules), admin: admin ? [] : await adminSetNow(env, ctx, id, rules), staff: false, ...(player ? { player } : {}) });
}

/* ---------- Stats on Discord profiles ----------
   Players can put their stats on their Discord profile, under Apps, like a linked game account. It's Discord's
   "role connection", which shows as:
     ballkour.com · Top 6.3%      their actual Top % (see topShare: #1 of 16 here), Unrated before they have a rating
     DUCKLING · #3                their in-game name and place in the Global rating
     812 ⭐ Rating  4 ⚡ Top 10s  2 🏆 Podiums  1 👑 Records  12 🗺️ Courses run
   Their rating, place, and Top % are the Global rating's (the unassisted and assisted ratings put together, with each
   assisted course rating at half, see combine() in ratings.js), the one the Global roles on our server go by.
   PROFILE_FIELDS are the numbers on the last line. Discord allows at most 5 per app, whole numbers only (so Top %,
   with its 0.1, goes in the text above), and shows each as "<number> <name>", so each name's emoji comes right
   after its number. Changing a name only needs a deploy: Discord gets the new names, and everyone's profile shows
   them straight away. Server owners can also use them for
   linked roles (Server Settings → Linked Roles), like "Top 10s: at least 1". The numbers are the same as the site's
   and Ballkyrie's: Top 10s, Podiums, and Records count every course's board, broken ones too, and Courses
   run counts the courses in the ratings they've run, unassisted or assisted.
     GET  /api/profile      Discord's sign-in page, also asking to update their connection, then back to the page
                            (to=…, or their own panel), signed in and with their stats on their profile. It's also
                            the app's Linked Roles Verification URL in the Developer Portal.
     POST /api/profile/off  takes them off: their Discord authorization is revoked and their tokens deleted
   /api/me says whether a signed-in player's stats are on their profile.

   Discord only shows them on a profile once its owner also has the Discord Profile App role on our server (a linked
   role, which they get from the server name → Linked Roles), so /api/me asks Discord whether they have it, with
   Ballkyrie's bot token, and their own panel walks them through getting it until they do.

   Discord only takes a player's stats with their own token, so their tokens (the access and refresh tokens, which
   allow nothing else) are kept in the PROFILES KV namespace under profile:<discord id>, with what was last sent
   (in the key's metadata). Every 30 minutes (the cron in wrangler.toml) everyone's stats are worked out again and
   whoever's changed is sent; anyone left over goes next time (see PROFILE_CALLS). A player's own stats are also sent
   as soon as their run goes on a board. Someone who took the app off in Discord is dropped the next time there's
   something to send them. The fields' names are sent to Discord by the Worker too (with Ballkyrie's bot token), the
   first time and again whenever PROFILE_FIELDS changes. Needs everything for signing in, DISCORD_BOT_TOKEN, and
   PROFILES.

   Renewing a player's tokens is the one step that can't be redone: Discord takes each refresh token only once, so the
   new ones have to be saved, or the next update finds dead tokens and drops the player. So a send only starts with
   enough calls left to finish (SEND_CALLS), the new tokens are saved straight away (twice if need be), and a player
   whose tokens look dead is only dropped if PROFILES still has the ones that failed, not ones another request (a run
   they sent during the update) renewed in the meantime. */
const PROFILE_SCOPE = "role_connections.write";
// How many calls an update of everyone's profiles can make. Cloudflare's free plan lets a run make 50, and calls to
// PROFILES count as well as ones to Discord, so this leaves room to spare.
const PROFILE_CALLS = 40;
// The most one send can take: reading their tokens, renewing them, and saving them (twice, if the first save doesn't go
// through), sending, and saving what was sent
const SEND_CALLS = 7;
// type 2: a whole number, which linked roles check with "at least". Keys can't change without everyone's profile
// losing that number until they're sent again.
const PROFILE_FIELDS = [
  { key: "rating", name: "⭐ Rating", description: "Their Global rating: their unassisted runs, plus their assisted ones at half" },
  { key: "top10s", name: "⚡ Top 10s", description: "How many courses they're on the top 10 of" },
  { key: "podiums", name: "🏆 Podiums", description: "How many courses they're in the top 3 of" },
  { key: "records", name: "👑 Records", description: "How many courses they hold the record on" },
  { key: "courses", name: "🗺️ Courses run", description: "How many of the rated courses they've run" },
].map((f) => ({ type: 2, ...f }));
const profileOn = (env) => loginOn(env) && !!env.PROFILES && !!env.DISCORD_BOT_TOKEN;
// The linked role that Discord needs before it shows someone's stats, by the name the site shows it with (the same in
// every language). Its ID is looked up once a day.
const PROFILE_ROLE = "Discord Profile App";
async function profileRoleId(env, ctx) {
  return JSON.parse(await cached("profile-role", 24 * 60 * 60, ctx, async () => {
    const role = ((await discord(env.DISCORD_BOT_TOKEN, `/guilds/${GUILD_ID}/roles`)) || []).find((r) => r.name === PROFILE_ROLE);
    if (!role) throw new Error(`there's no ${PROFILE_ROLE} role on the server`);
    return JSON.stringify(role.id);
  }));
}
// Whether a member (from memberOf) has it. Not on the server, or Discord not answering, counts as no: their panel then
// shows how to get it.
async function hasProfileRoleIn(env, ctx, member) {
  if (!member) return false;
  try {
    return member.roles.includes(await profileRoleId(env, ctx));
  } catch (e) {
    console.error(`profile: couldn't look up the ${PROFILE_ROLE} role: ${(e && e.message) || e}`);
    return false;
  }
}
const profileKey = (id) => `profile:${id}`;
const tokensFrom = (t) => ({ access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (Number(t.expires_in) || 0) * 1000 });

// Tells Discord the fields' names, unless it has these already (what was sent is kept in PROFILES as "fields").
// calls: { left }, the calls the caller can still make (see PROFILE_CALLS), which this takes 1 to 3 of.
async function registerFields(env, calls) {
  const want = JSON.stringify(PROFILE_FIELDS);
  calls.left--;
  if ((await env.PROFILES.get("fields")) === want) return;
  calls.left -= 2;
  const r = await fetch(`${DISCORD_API}/applications/${env.DISCORD_CLIENT_ID}/role-connections/metadata`, {
    method: "PUT",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
    body: want,
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`Discord didn't take the profile fields (${r.status} ${(await r.text()).slice(0, 200)})`);
  await env.PROFILES.put("fields", want);
}

// The game data → (Discord ID → what goes on their profile, as it's sent to Discord). Everyone's at once, for the cron.
function profilesFrom(data) {
  if (!data || !data.files || !Array.isArray(data.courses)) throw new Error("the game data has no course list yet");
  const courses = loadCourses(data.files, data.courses);
  // The Global rating: the unassisted and assisted ratings put together
  const global = combine([rate(courses), rate(loadCourses(data.files, data.courses, { assisted: true }))]).players;
  const rated = new Map(global.map((p) => [p.key, p]));
  const boards = new Map(); // player → { top10s, podiums, records, name }
  for (const c of courses) {
    const { top, rest } = standings(c);
    [...top, ...rest].forEach((r, i) => {
      const k = playerKey(r);
      const b = boards.get(k) || { top10s: 0, podiums: 0, records: 0, name: r.name, date: "" };
      if (i < 10) b.top10s++;
      if (i < 3) b.podiums++;
      if (i === 0) b.records++;
      if ((r.date || "") > b.date) { b.date = r.date; b.name = r.name; } // named as on their newest run
      boards.set(k, b);
    });
  }
  return (id) => {
    const p = rated.get("d:" + id);
    const b = boards.get("d:" + id) || { top10s: 0, podiums: 0, records: 0, name: "" };
    return JSON.stringify({
      platform_name: `ballkour.com · ${p ? `Top ${topShare(p.rank, global.length)}%` : "Unrated"}`,
      platform_username: p ? `${p.name} · #${p.rank}` : b.name || "No runs yet",
      metadata: { rating: p ? Math.round(p.rating) : 0, top10s: b.top10s, podiums: b.podiums, records: b.records, courses: p ? p.courses : 0 },
    });
  };
}

// New tokens for a player's old ones (the old refresh token is spent), or null when Discord says they're no good
// any more: they took the app off, or it was revoked
async function refreshTokens(env, tokens) {
  const r = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: tokens.refresh }),
    signal: AbortSignal.timeout(5000),
  });
  if (r.ok) return tokensFrom(await r.json());
  const why = await r.text().catch(() => "");
  // Only invalid_grant means the player's tokens are dead. Anything else (a reset client secret, Discord being down)
  // mustn't drop everyone.
  if (r.status === 400 && /invalid_grant/.test(why)) return null;
  throw new Error(`refreshing their tokens: ${r.status} ${why.slice(0, 200)}`);
}
// Sends a player's profile (body, from profilesFrom) to Discord with their tokens, which are renewed first when
// they have less than a day left, and keeps both. Every call comes out of calls.left (SEND_CALLS - 1 at most, after
// whoever called it read their tokens). → "sent", or "gone" when their tokens are dead (they're dropped)
async function sendProfile(env, id, tokens, body, calls) {
  const key = profileKey(id);
  const keep = (t, sent) => { calls.left--; return env.PROFILES.put(key, JSON.stringify(t), { metadata: { sent } }); };
  let renewed = false;
  const renew = async () => {
    const used = tokens.refresh;
    calls.left--;
    tokens = await refreshTokens(env, tokens);
    renewed = true;
    if (!tokens) {
      // Dead: they took the app off in Discord, unless another request renewed them in the meantime (Discord takes
      // each refresh token only once), and then PROFILES has the new ones
      calls.left--;
      const now = await env.PROFILES.get(key, "json");
      if (now && now.refresh && now.refresh !== used) { tokens = now; return true; }
      calls.left--;
      await env.PROFILES.delete(key);
      return false;
    }
    // Straight away, since the old refresh token doesn't work any more. If that doesn't go through, once more now,
    // and they're saved again with what's sent below.
    await keep(tokens, "").catch(() => keep(tokens, "")).catch((e) => console.error(`profile of ${id}: couldn't save their renewed tokens yet: ${(e && e.message) || e}`));
    return true;
  };
  if (tokens.expires - Date.now() < 864e5 && !(await renew())) return "gone";
  for (;;) {
    calls.left--;
    const r = await fetch(`${DISCORD_API}/users/@me/applications/${env.DISCORD_CLIENT_ID}/role-connection`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${tokens.access}`, "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      await keep(tokens, body).catch((e) => {
        if (renewed) console.error(`profile of ${id}: couldn't save their renewed tokens, so they'll need to turn it on again: ${(e && e.message) || e}`);
        throw e;
      });
      return "sent";
    }
    if (r.status === 401 && !renewed) { if (!(await renew())) return "gone"; continue; }
    if (r.status === 401) { calls.left--; await env.PROFILES.delete(key); return "gone"; }
    throw new Error(`Discord said ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
}
// The game data the way a page gets it (see game()): this location's copy while it's under a minute old, or else the
// cron's copy in PROFILES. Never this location's last good copy first: that's kept for a week (STALE_FOR), and where
// nobody visits from, like wherever the crons run, nothing renews it, so the Discord profiles kept being worked out
// from game data weeks old.
async function gameData(env, ctx) {
  try { return JSON.parse(await game(env, ctx)); }
  catch (e) { return JSON.parse(await buildGame(env, null)); } // the cache isn't there (from the cron, say)
}
// From the callback, once they've said yes: their stats go on their profile, and their tokens are kept
async function connectProfile(env, ctx, id, tokens) {
  const calls = { left: 12 };
  await registerFields(env, calls);
  await sendProfile(env, id, tokens, profilesFrom(await gameData(env, ctx))(id), calls);
}
// Sends whoever's stats have changed since they were last sent: everyone with their stats on, or only these IDs
async function updateProfiles(env, ctx, only = null) {
  if (!profileOn(env)) return;
  // The game data takes one of the run's calls at most (reading the cron's copy in PROFILES, see gameData)
  const profileOf = profilesFrom(await gameData(env, ctx));
  // A run that just went on a board catches its player up in the request that saved it, which made calls of its own
  const calls = { left: only ? 15 : PROFILE_CALLS - 1 };
  await registerFields(env, calls);
  const due = []; // { id, tokens }: tokens are read when it's their turn, unless they're read already
  if (only) {
    for (const id of only) {
      calls.left--;
      const { value, metadata } = await env.PROFILES.getWithMetadata(profileKey(id), "json");
      if (value && !(metadata && metadata.sent === profileOf(id))) due.push({ id, tokens: value });
    }
  } else {
    let cursor;
    do {
      calls.left--;
      const page = await env.PROFILES.list({ prefix: "profile:", cursor });
      for (const k of page.keys) {
        const id = k.name.slice("profile:".length);
        if (!(k.metadata && k.metadata.sent === profileOf(id))) due.push({ id, tokens: null });
      }
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor && calls.left >= SEND_CALLS);
  }
  let sent = 0, gone = 0, failed = 0, left = 0;
  for (const x of due) {
    // Only with enough calls left to finish, so renewed tokens always get saved (see sendProfile)
    if (calls.left < SEND_CALLS - (x.tokens ? 1 : 0)) { left++; continue; }
    try {
      if (!x.tokens) { calls.left--; x.tokens = await env.PROFILES.get(profileKey(x.id), "json"); }
      if (!x.tokens) continue; // they took them off in the meantime
      if ((await sendProfile(env, x.id, x.tokens, profileOf(x.id), calls)) === "sent") sent++; else gone++;
    } catch (e) {
      failed++;
      console.error(`profile of ${x.id}: ${(e && e.message) || e}`);
    }
  }
  if (due.length) console.log(`profiles: ${sent} sent, ${gone} dropped, ${failed} failed, ${left} left for next time`);
}
// Right after a run goes on a board: its player's profile catches up straight away (everyone else's with the cron)
const profileAfterRun = (env, ctx, id) => updateProfiles(env, ctx, [id]).catch((e) => console.error(`profile of ${id}: ${(e && e.message) || e}`));

// Takes their stats off their profile: revoking the token ends Ballkyrie's authorization, which takes the
// connection off with it (and signs the site out of nothing: its own session doesn't use Discord's tokens)
async function profileOff(request, env) {
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  if (!profileOn(env)) return answer(503, { error: "off" });
  const tokens = await env.PROFILES.get(profileKey(user.id), "json");
  if (tokens) {
    const r = await fetch("https://discord.com/api/oauth2/token/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, token: tokens.refresh, token_type_hint: "refresh_token" }),
      signal: AbortSignal.timeout(5000),
    }).catch((e) => ({ ok: false, status: String((e && e.message) || e), text: async () => "" }));
    if (!r.ok) {
      console.error(`profile of ${user.id}: Discord didn't revoke the token (${r.status} ${(await r.text()).slice(0, 200)})`);
      return answer(502, { error: "off" });
    }
    await env.PROFILES.delete(profileKey(user.id));
  }
  return answer(200, { ok: true });
}

/* ---------- Page views ----------
   How many times the site was opened in a browser, and by how many people, for Page views in Stats at the bottom of
   the page. The page asks /api/me once each time someone opens it, so each of those is a page view. It's the site's
   own request, which ad blockers don't stop, and bots that only fetch the page never make it. Views are kept by
   section (the page's address up to its first /: /courses, /runs, …, with the boards as /leaderboards), never by player or run. People are only
   counted for the whole site, not each section.
   People: each visitor is a code made from their IP address, their browser, and a random key that's made new each day
   and deleted at the end of it, so a code only says "the same visitor as earlier today", never who. Only today's
   codes are kept, and past days keep just their counts (for a little over a year).
   They're kept in a Durable Object: PageViews below, a small SQLite database the Worker owns (PAGE_VIEWS in
   wrangler.toml), which a deploy sets up on its own. Without it, nothing is counted.
     GET /api/visits   → { since, days: [{ day, views, people, sections: { home: views, … } }, …], hoursSince,
                       hours: [{ hour, views, people, sections }, …] }: since is the first day shown (see
                       FIRST_VIEW_DAY), and days every day kept and at least the last 30, oldest first (0 and no
                       sections for a day nobody came, or from before since). hours are the last 24 hours the same way
                       ("YYYY-MM-DDTHH", UTC, this one last), for Stats' Last 24 hours, and hoursSince the first hour
                       ever kept ("" for none), so the page knows when they cover all 24: they're kept for two days.
                       An hour's people are the ones who came for the first time that day in it, so someone who came
                       on both sides of midnight counts twice. The copy served is at most a minute old. */
// The first day shown. Views were first counted on 2026-11-09, and each section's people (counted until November
// 2026) only from partway through it, so that day was hidden. It's still kept (until it's over a year old, like the
// rest), just never shown.
const FIRST_VIEW_DAY = "2026-11-10";
const VIEW_SECTIONS = ["courses", "leaderboards", "submit", "runs", "players", "stats", "my-stats", "features", "faq", "source-code", "translations"];
const today = () => new Date().toISOString().slice(0, 10);
export class PageViews extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, views INTEGER NOT NULL, people INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS sections (day TEXT NOT NULL, section TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (day, section))");
    // Each section's people were counted for a while in November 2026, with the sections each of today's codes had
    // been in: both go from a database from then
    let hadPeople = true;
    try { sql.exec("SELECT people FROM sections LIMIT 0"); } catch (e) { hadPeople = false; }
    if (hadPeople) sql.exec("ALTER TABLE sections DROP COLUMN people");
    sql.exec("DROP TABLE IF EXISTS seen_in");
    sql.exec("CREATE TABLE IF NOT EXISTS seen (who TEXT PRIMARY KEY)"); // today's visitors' codes
    sql.exec("CREATE TABLE IF NOT EXISTS daykey (day TEXT PRIMARY KEY, key TEXT NOT NULL)"); // today's key
    // Each course's views (see "Each course's views"): by the hour for two days, by the day for a little over a year,
    // and in all, and which of today's visitors have opened which course
    sql.exec("CREATE TABLE IF NOT EXISTS course_hours (n INTEGER NOT NULL, hour TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (n, hour))");
    sql.exec("CREATE TABLE IF NOT EXISTS course_days (n INTEGER NOT NULL, day TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (n, day))");
    sql.exec("CREATE TABLE IF NOT EXISTS course_total (n INTEGER PRIMARY KEY, views INTEGER NOT NULL, since TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS course_seen (who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, n))");
    // The same by the hour, for the last 24 hours, kept for two days, and the first hour ever kept
    sql.exec("CREATE TABLE IF NOT EXISTS hours (hour TEXT PRIMARY KEY, views INTEGER NOT NULL, people INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS hour_sections (hour TEXT NOT NULL, section TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (hour, section))");
    sql.exec("CREATE TABLE IF NOT EXISTS hours_since (hour TEXT PRIMARY KEY)");
  }
  // A visitor's code for today (see "Page views"), from their IP address and browser, which aren't kept. A new day
  // starts with a new key: yesterday's key and codes go, so nobody can be matched across days, and so do counts over a
  // year old (and course views by the hour over two days old).
  async visitorCode(visitor) {
    const sql = this.ctx.storage.sql;
    const day = today();
    let key = (sql.exec("SELECT key FROM daykey WHERE day = ?", day).toArray()[0] || {}).key;
    if (!key) {
      key = crypto.randomUUID();
      sql.exec("DELETE FROM daykey");
      sql.exec("DELETE FROM seen");
      sql.exec("DELETE FROM course_seen");
      sql.exec("INSERT INTO daykey (day, key) VALUES (?, ?)", day, key);
      const old = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
      sql.exec("DELETE FROM days WHERE day < ?", old);
      sql.exec("DELETE FROM sections WHERE day < ?", old);
      const hourOld = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 13);
      sql.exec("DELETE FROM course_days WHERE day < ?", old);
      sql.exec("DELETE FROM course_hours WHERE hour < ?", hourOld);
      sql.exec("DELETE FROM hours WHERE hour < ?", hourOld);
      sql.exec("DELETE FROM hour_sections WHERE hour < ?", hourOld);
    }
    return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(`${key}|${visitor}`))));
  }
  // A page view in a section, by a visitor
  async add(section, visitor) {
    const sql = this.ctx.storage.sql;
    const day = today();
    const who = await this.visitorCode(visitor);
    const fresh = sql.exec("INSERT OR IGNORE INTO seen (who) VALUES (?)", who).rowsWritten > 0 ? 1 : 0;
    sql.exec("INSERT INTO days (day, views, people) VALUES (?, 1, ?) ON CONFLICT (day) DO UPDATE SET views = views + 1, people = people + ?", day, fresh, fresh);
    sql.exec("INSERT INTO sections (day, section, views) VALUES (?, ?, 1) ON CONFLICT (day, section) DO UPDATE SET views = views + 1", day, section);
    const hour = new Date().toISOString().slice(0, 13);
    sql.exec("INSERT INTO hours (hour, views, people) VALUES (?, 1, ?) ON CONFLICT (hour) DO UPDATE SET views = views + 1, people = people + ?", hour, fresh, fresh);
    sql.exec("INSERT INTO hour_sections (hour, section, views) VALUES (?, ?, 1) ON CONFLICT (hour, section) DO UPDATE SET views = views + 1", hour, section);
    if (!sql.exec("SELECT hour FROM hours_since LIMIT 1").toArray().length) sql.exec("INSERT INTO hours_since (hour) VALUES (?)", hour);
  }
  // Every day kept, and at least the last 30, oldest first (a day nobody came is 0), each with its sections' views (see
  // /api/visits)
  history() {
    const sql = this.ctx.storage.sql;
    const last = today();
    const month = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
    const oldest = (sql.exec("SELECT MIN(day) AS day FROM days WHERE day >= ?", FIRST_VIEW_DAY).toArray()[0] || {}).day;
    const from = oldest && oldest < month ? oldest : month;
    const shown = from > FIRST_VIEW_DAY ? from : FIRST_VIEW_DAY;
    const got = new Map(sql.exec("SELECT day, views, people FROM days WHERE day >= ?", shown).toArray().map((r) => [r.day, r]));
    const sections = new Map();
    sql.exec("SELECT day, section, views FROM sections WHERE day >= ?", shown).toArray().forEach((r) => {
      if (!sections.has(r.day)) sections.set(r.day, {});
      sections.get(r.day)[r.section] = r.views;
    });
    const days = [];
    for (let at = Date.parse(`${from}T00:00:00Z`); ; at += 864e5) {
      const day = new Date(at).toISOString().slice(0, 10);
      if (day > last) break;
      const d = got.get(day) || {};
      days.push({ day, views: d.views || 0, people: d.people || 0, sections: sections.get(day) || {} });
    }
    // The last 24 hours, this one last
    const firstHour = new Date(Date.now() - 23 * 36e5).toISOString().slice(0, 13);
    const gotHours = new Map(sql.exec("SELECT hour, views, people FROM hours WHERE hour >= ?", firstHour).toArray().map((r) => [r.hour, r]));
    const hourSections = new Map();
    sql.exec("SELECT hour, section, views FROM hour_sections WHERE hour >= ?", firstHour).toArray().forEach((r) => {
      if (!hourSections.has(r.hour)) hourSections.set(r.hour, {});
      hourSections.get(r.hour)[r.section] = r.views;
    });
    const hours = [];
    for (let i = 23; i >= 0; i--) {
      const hour = new Date(Date.now() - i * 36e5).toISOString().slice(0, 13);
      const h = gotHours.get(hour) || {};
      hours.push({ hour, views: h.views || 0, people: h.people || 0, sections: hourSections.get(hour) || {} });
    }
    const hoursSince = (sql.exec("SELECT hour FROM hours_since LIMIT 1").toArray()[0] || {}).hour || "";
    return { since: oldest || last, days, hoursSince, hours };
  }
  // A view of course n by a visitor: once each day per visitor and course. → whether it counted
  async addCourse(n, visitor) {
    const sql = this.ctx.storage.sql;
    const who = await this.visitorCode(visitor);
    if (!(sql.exec("INSERT OR IGNORE INTO course_seen (who, n) VALUES (?, ?)", who, n).rowsWritten > 0)) return false;
    const now = new Date().toISOString(), day = now.slice(0, 10), hour = now.slice(0, 13);
    sql.exec("INSERT INTO course_hours (n, hour, views) VALUES (?, ?, 1) ON CONFLICT (n, hour) DO UPDATE SET views = views + 1", n, hour);
    sql.exec("INSERT INTO course_days (n, day, views) VALUES (?, ?, 1) ON CONFLICT (n, day) DO UPDATE SET views = views + 1", n, day);
    sql.exec("INSERT INTO course_total (n, views, since) VALUES (?, 1, ?) ON CONFLICT (n) DO UPDATE SET views = views + 1", n, day);
    return true;
  }
  // Course n's views: in all (and since when), each of the last 24 hours, and each day kept, oldest first (see
  // /api/course-views)
  courseViews(n) {
    const sql = this.ctx.storage.sql;
    const total = sql.exec("SELECT views, since FROM course_total WHERE n = ?", n).toArray()[0] || { views: 0, since: "" };
    const now = Date.now();
    const got = new Map(sql.exec("SELECT hour, views FROM course_hours WHERE n = ?", n).toArray().map((r) => [r.hour, r.views]));
    const hours = [];
    for (let i = 23; i >= 0; i--) { const hour = new Date(now - i * 36e5).toISOString().slice(0, 13); hours.push({ hour, views: got.get(hour) || 0 }); }
    const days = sql.exec("SELECT day, views FROM course_days WHERE n = ? ORDER BY day", n).toArray().map((r) => ({ day: r.day, views: r.views }));
    return { n, views: total.views, since: total.since, hours, days };
  }
}
const pageViewsDb = (env) => env.PAGE_VIEWS.get(env.PAGE_VIEWS.idFromName("ballkour.com"));
// The section a page view is in, from the page's own address (the Referer of its /api/me)
function viewSection(request) {
  try {
    const page = new URL(request.headers.get("Referer") || "");
    if (page.host !== new URL(request.url).host) return "other";
    const seg = page.pathname.split("/")[1].toLowerCase();
    // A player's panel and My profile are one section, profile, at their links from before November 2026 too
    // (/players/<…> and /my-stats)
    // The boards are Leaderboards, as they were at /leaderboards until November 2026: /ratings and
    // /courses/<n>/leaderboard…
    const board = seg === "ratings" || /^\/courses\/[^/]+\/leaderboard(?:\/|$)/i.test(page.pathname);
    // Submit a run is still submit, as it was at /submit until 2026-12-29
    const first = seg === "submit-run" ? "submit" : seg === "players" || seg === "my-stats" ? "profile" : board ? "leaderboards" : seg;
    return !first ? "home" : first === "profile" || VIEW_SECTIONS.includes(first) ? first : "other";
  } catch (e) { return "other"; }
}
async function countView(request, env) {
  await pageViewsDb(env).add(viewSection(request), `${request.headers.get("CF-Connecting-IP") || ""}|${request.headers.get("User-Agent") || ""}`);
}
/* ---------- Each course's views ----------
   How many times each course was opened, for its Views tab, which anyone can see (see "A course's views" in
   index.html): its board or its row opened, from the list or from a link. The page says so once each time it's opened
   (POST /api/course-views), and each visitor counts once a day on each course, with the same daily code as page views,
   so reloading the page doesn't add more. They're kept in PageViews too: by the hour for the last two days (for the
   last 24 hours), by the UTC day for a little over a year, and in all since the first one.
     POST /api/course-views { n }    → { ok }
     GET  /api/course-views?n=<n>    → { n, views (in all), since (its first day, "" for none yet), hours: [{ hour
                                     ("YYYY-MM-DDTHH", UTC), views }] (the last 24, oldest first), days: [{ day, views }]
                                     (the days with any, oldest first) }. The copy served is at most a minute old. */
async function courseViews(request, env, ctx) {
  if (!env.PAGE_VIEWS) return answer(404, { error: "off" });
  if (request.method === "POST") {
    const url = new URL(request.url);
    if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "bad" });
    let body;
    try { body = JSON.parse((await request.text()).slice(0, 200)); } catch (e) { body = null; }
    const n = body && Number(body.n);
    // Only a course on the list, so nobody can fill the database with made-up ones
    const { courses } = await gameInfo(env, ctx);
    if (!Number.isInteger(n) || !courses.some((c) => c && c.n === n)) return answer(400, { error: "bad" });
    await pageViewsDb(env).addCourse(n, `${request.headers.get("CF-Connecting-IP") || ""}|${request.headers.get("User-Agent") || ""}`);
    return answer(200, { ok: true });
  }
  const n = Number(new URL(request.url).searchParams.get("n"));
  if (!Number.isInteger(n) || n < 1 || n > 999) return answer(400, { error: "bad" });
  const key = cacheKey(`course-views-${n}`);
  const hit = await caches.default.match(key).catch(() => null);
  if (hit) return answer(200, await hit.json());
  const body = await pageViewsDb(env).courseViews(n);
  ctx.waitUntil(caches.default.put(key, new Response(JSON.stringify(body), { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {}));
  return answer(200, body);
}
// Each data center keeps one copy for a minute, so the database isn't asked every time someone opens the site
async function pageViews(env, ctx) {
  if (!env.PAGE_VIEWS) return answer(404, { error: "off" });
  const key = cacheKey("visits");
  const hit = await caches.default.match(key).catch(() => null);
  if (hit) return answer(200, await hit.json());
  const body = await pageViewsDb(env).history();
  ctx.waitUntil(caches.default.put(key, new Response(JSON.stringify(body), { headers: { "Cache-Control": "public, max-age=60" } })).catch(() => {}));
  return answer(200, body);
}

/* ---------- Presets ----------
   The settings a host starts a course with (the home page's code compiler, see course-maker/compile-worker.js's
   hostSettings), saved by name to their Discord account: up to PRESET_MAX each, any of them renamed or deleted. Each
   player's are in a small SQLite database of their own (Presets below, PRESETS in wrangler.toml), which allows far
   more writes a day on the free plan than PROFILES (Workers KV) does. The test copy has its own.
   GET /api/presets → { presets: [{ id, name, settings }] }, oldest first
   POST /api/presets { action: "save", id?, name, settings } (no id: a new one) → { presets, id }
                     { action: "delete", id } → { presets } */
const PRESET_MAX = 50;
const PRESET_NAME_MAX = 40;
const COURSE_COLOR = 17; // ringColors' Course Default (the game's RING_COURSE)
const HUD_LINES = 29; // the game's HUD_LINES
const LANGUAGES = 14; // ballkour.opy's #!translations
// A preset's settings, kept to what the compiler takes, or null
function cleanSettings(v) {
  if (!v || typeof v !== "object") return null;
  const int = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
  const colors = Array.isArray(v.colors) && v.colors.length === 3 && v.colors.every((c) => int(c, 0, COURSE_COLOR)) ? v.colors : null;
  const hud = Array.isArray(v.hud) && v.hud.length <= HUD_LINES && v.hud.every((h) => int(h, 0, HUD_LINES - 1)) ? [...new Set(v.hud)].sort((a, b) => a - b) : null;
  // Reset CP and Reset Run, true for Press: Hold for presets saved before they were settings
  const resetPress = v.resetPress === undefined ? [false, false]
    : Array.isArray(v.resetPress) && v.resetPress.length === 2 && v.resetPress.every((r) => typeof r === "boolean") ? v.resetPress : null;
  if (!colors || !resetPress || !hud || !int(v.language, -1, LANGUAGES - 1) || !int(v.start, 0, 4) || typeof v.hints !== "boolean" || typeof v.assist !== "boolean") return null;
  return { colors, resetPress, hud, language: v.language, hints: v.hints, assist: v.assist, start: v.start };
}
export class Presets extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, settings TEXT NOT NULL, made INTEGER NOT NULL)");
  }
  list() {
    return this.ctx.storage.sql.exec("SELECT id, name, settings FROM presets ORDER BY made, id").toArray()
      .map((r) => ({ id: r.id, name: r.name, settings: JSON.parse(r.settings) }));
  }
  // → the preset's id, or null if there's no room for a new one (or no preset with that id)
  save(id, name, settings) {
    const sql = this.ctx.storage.sql;
    if (id) return sql.exec("UPDATE presets SET name = ?, settings = ? WHERE id = ?", name, JSON.stringify(settings), id).rowsWritten ? id : null;
    if (sql.exec("SELECT COUNT(*) AS n FROM presets").one().n >= PRESET_MAX) return null;
    const made = crypto.randomUUID();
    sql.exec("INSERT INTO presets (id, name, settings, made) VALUES (?, ?, ?, ?)", made, name, JSON.stringify(settings), Date.now());
    return made;
  }
  remove(id) {
    this.ctx.storage.sql.exec("DELETE FROM presets WHERE id = ?", id);
  }
}
const presetsDb = (env, user) => env.PRESETS.get(env.PRESETS.idFromName(`user:${user.id}`));
async function presets(request, env) {
  if (!env.PRESETS || !loginOn(env)) return answer(503, { error: "off" });
  const user = await readSession(request, env);
  if (!user) return answer(401, { error: "login" });
  const db = presetsDb(env, user);
  if (request.method === "GET") return answer(200, { presets: await db.list() });
  if (request.method !== "POST") return answer(405, { error: "bad" });
  if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 2048 ? JSON.parse(raw) : null;
  } catch (e) { body = null; }
  if (!body || typeof body !== "object") return answer(400, { error: "bad" });
  const id = body.id === undefined || body.id === null ? null : String(body.id);
  if (id !== null && !/^[\w-]{1,40}$/.test(id)) return answer(400, { error: "bad" });
  if (body.action === "delete" && id) {
    await db.remove(id);
    return answer(200, { presets: await db.list() });
  }
  if (body.action !== "save") return answer(400, { error: "bad" });
  const name = typeof body.name === "string" ? body.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().normalize("NFC") : "";
  const settings = cleanSettings(body.settings);
  if (!name || [...name].length > PRESET_NAME_MAX || !settings) return answer(400, { error: "bad" });
  const saved = await db.save(id, name, settings);
  if (!saved) return answer(id ? 404 : 409, { error: id ? "gone" : "full" });
  return answer(200, { presets: await db.list(), id: saved });
}

/* ---------- Short links ---------- */
// ballkour.com/code/game → the game repo, /code/site (or /code/website) → this repo.
// ballkour.com/releases (or /releases/game) → the game's release notes, /releases/site (or /releases/website) → this
// website's. A temporary (302) redirect, so browsers don't remember it if a repo ever moves.
const CODE_LINK = /^\/code\/(game|site|website)(\/.*)?$/i;
const RELEASES_LINK = /^\/releases(?:\/(game|site|website)(?=\/|$))?(\/.*)?$/i;
const repoOf = (name) => (/^(site|website)$/i.test(name || "") ? SITE_REPO : REPO);
function shortLink(path) {
  let m, to;
  if ((m = CODE_LINK.exec(path))) to = `https://github.com/${repoOf(m[1])}${m[2] || ""}`;
  else if ((m = RELEASES_LINK.exec(path))) to = `https://github.com/${repoOf(m[1])}/releases${m[2] || ""}`;
  else return null;
  return Response.redirect(to.replace(/\/+$/, ""), 302);
}
// The boards' links until November 2026, which are on Discord and in older posts, to where the boards are now:
// /leaderboards → /courses, /leaderboards/9 (or /9-temple-of-anubis, with /legacy, /assisted, or /3 after it) →
// /courses/9/leaderboard…, and /leaderboards/ratings… → /ratings…. A # (/leaderboards#9-temple-of-anubis) stays on in
// the browser, and the page reads it.
function oldBoardLink(url) {
  const m = /^\/leaderboards(?:\/(ratings|\d+)(?:-[\w-]*)?(\/(?:legacy|assisted|unassisted|global|\d+))?)?\/?$/i.exec(url.pathname);
  if (!m) return null;
  const rest = (m[2] || "").toLowerCase();
  const to = !m[1] ? "/courses" : m[1].toLowerCase() === "ratings" ? `/ratings${rest}` : `/courses/${m[1]}/leaderboard${rest}`;
  return Response.redirect(new URL(to + url.search, url).href, 301);
}

/* ---------- Files and headers ---------- */
// The security headers Caddy used to add, on every response (the ones in /_headers too: keep them in step)
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
/* The Content-Security-Policy. A page only runs the scripts that carry its nonce, a new one for every response (see
   withNonce), plus the site's own files and Cloudflare's Web Analytics. So even if a player's name or anything else
   ever got onto the page as HTML, a script in it wouldn't run. Cloudflare's own bot check, which it adds to pages,
   copies the nonce from this header. Browsers that know nonces ignore 'unsafe-inline' when there's one: it's only for
   browsers too old for them. frame-src is for the video players on a run's page and in the window a run's time opens
   on the boards, which only load once someone presses Play or clicks the time (embedOf() in index.html). media-src's
   blob: is for the game's clips (see wireClip in index.html): they play from a copy of the site's own file, so they
   can be scrubbed. If you add an outside service to the page, add its address here. */
// evalOn: the code compiler's Web Worker (course-maker/compile-worker.js), which runs the game's JavaScript macros and its
// src/minify.js with eval(), as OverPy does in Node. A worker gets the policy its own file comes with, so the pages
// themselves still can't eval.
const csp = (nonce, evalOn = false) => [
  "default-src 'self'",
  `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""} 'unsafe-inline'${evalOn ? " 'unsafe-eval'" : ""} https://static.cloudflareinsights.com`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: https://cdn.discordapp.com",
  "media-src 'self' blob:",
  "connect-src 'self' https://cloudflareinsights.com",
  "frame-src https://www.youtube-nocookie.com https://clips.twitch.tv https://player.twitch.tv https://streamable.com https://medal.tv",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
// A page with its own inline scripts stamped with a new nonce, which the CSP then lets run. JSON blocks (the baked-in
// data) don't run, so they go without. → { res, nonce } (nonce null for anything that isn't a page)
function withNonce(res) {
  if (!(res.headers.get("Content-Type") || "").includes("text/html")) return { res, nonce: null };
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(18)));
  const out = new HTMLRewriter().on("script", { element(el) {
    if (!el.hasAttribute("src") && !/json/i.test(el.getAttribute("type") || "")) el.setAttribute("nonce", nonce);
  } }).transform(new Response(res.body, res));
  return { res: out, nonce };
}
const EVAL_SCRIPTS = ["/course-maker/compile-worker.js"];
function secure(page, request) {
  const { res, nonce } = withNonce(page);
  const out = new Response(res.body, res);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  out.headers.set("Content-Security-Policy", csp(nonce, !!request && EVAL_SCRIPTS.includes(new URL(request.url).pathname)));
  return out;
}
// One of the site's files, with the page and the rest checked for a newer copy on every visit. The files in assets/ and
// locales/ don't come through here: Cloudflare serves them straight away, with the headers in /_headers (see
// run_worker_first in wrangler.toml). If they ever did, assets/ would get a week, the same as there.
async function file(request, env) {
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  const path = new URL(request.url).pathname;
  out.headers.set("Cache-Control", res.ok && path.startsWith("/assets/") ? "public, max-age=604800" : "no-cache");
  return out;
}

/* ---------- The course importer (/make-course) ----------
   ballkour.com/make-course turns a course made with the game's course maker into Workshop code, compiling it in the visitor's
   browser (course-maker/compile-worker.js) with the game's engine: every file a course of the course maker's pulls in, from the game
   repo's main branch (codeBranch), as { files: { "src/…": text } }. They're found by following each #!include, __script__, and
   #!translations from the files such a course includes itself, so a new engine file needs nothing here (but
   src/minify.js, which a course names in its #!postCompileHook and the importer runs itself). About 37
   files, within the 50 fetches a request may make. Kept for ENGINE_TTL, and the last good copy while GitHub can't be
   reached. */
const ENGINE_TTL = 10 * 60;
const ENGINE_START = ["src/VERSION", "src/game-settings.opy", "src/declarations.opy", "src/ballkour.opy", "src/minify.js"];
const enginePath = (p) => {
  const out = [];
  for (const part of p.split("/")) { if (part === "..") out.pop(); else if (part && part !== ".") out.push(part); }
  return out.join("/");
};
/* Files from the game repo, { path: text }: from main (codeBranch), but a live file (isLive) from the data branch when
   it's there, or only from `only` (a branch) when it's given. With a GitHub token (GITHUB_TOKEN, else the GitHub
   App's), all of them in one GraphQL request: a Worker may only make 50 requests at a time on Cloudflare's free plan,
   and the engine alone is about 50 files. Without one, one raw file each. A file GitHub cut short (over its size for
   GraphQL) comes raw instead. */
async function repoFiles(env, paths, only = null) {
  const branchesOf = (path) => (only ? [only] : isLive(path) ? [dataBranch(env), codeBranch(env)] : [codeBranch(env)]);
  const raw = async (path, branch) => {
    const r = await fetch(`${GAME}/${branch}/${encodeURI(path)}`, { headers: githubHeaders(env), signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`${path} (${branch}): ${r.status}`);
    return r.text();
  };
  const rawFirst = async (path) => {
    let last;
    for (const branch of branchesOf(path)) { try { return await raw(path, branch); } catch (e) { last = e; } }
    throw last;
  };
  const token = env.GITHUB_TOKEN || (appOn(env) ? await appToken(env) : null);
  if (!token) return Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await rawFirst(path)])));
  const [owner, name] = REPO.split("/");
  const fields = paths.flatMap((path, i) => branchesOf(path).map((branch, j) =>
    `f${i}_${j}: object(expression: ${JSON.stringify(`${branch}:${path}`)}) { ... on Blob { text isTruncated } }`));
  /* GitHub sometimes goes slow for a few minutes (2026-12-09: /data/engine.json timed out for every visitor whose
     Cloudflare data center had no last good copy). So each try gets 15 seconds, and one that times out, can't connect,
     or gets a 5xx is tried once more. A 4xx (a bad token, say) won't get better, so it isn't. */
  const ask = () => fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { "User-Agent": "ballkour.com", Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`, variables: { owner, name } }),
    signal: AbortSignal.timeout(15000),
  });
  let r;
  try {
    r = await ask();
    if (r.status >= 500) throw new Error(`GitHub's GraphQL API: ${r.status}`);
  } catch (e) {
    console.error(`repoFiles: trying GitHub again: ${(e && e.message) || e}`);
    r = await ask();
  }
  if (!r.ok) throw new Error(`GitHub's GraphQL API: ${r.status}`);
  const data = await r.json();
  const repo = data && data.data && data.data.repository;
  if (!repo) throw new Error(`GitHub's GraphQL API: ${JSON.stringify((data && data.errors) || data).slice(0, 200)}`);
  const out = {};
  await Promise.all(paths.map(async (path, i) => {
    // The first branch that has it
    const branches = branchesOf(path);
    const j = branches.findIndex((_, k) => repo[`f${i}_${k}`] && typeof repo[`f${i}_${k}`].text === "string");
    if (j < 0) throw new Error(`${path}: not on ${branches.join(" or ")}`);
    const blob = repo[`f${i}_${j}`];
    out[path] = blob.isTruncated ? await raw(path, branches[j]) : blob.text;
  }));
  return out;
}
// The files `start` pulls in, following each #!include, __script__, and #!translations, and start's own: { path: text }.
// keep(path) leaves out the ones it says no to (and what they'd pull in). One request a round (repoFiles).
async function followIncludes(env, start, keep = () => true) {
  const files = {};
  let next = start;
  while (next.length) {
    const texts = await repoFiles(env, next);
    const found = new Set();
    for (const path of next) {
      const text = (files[path] = texts[path]);
      const dir = path.slice(0, path.lastIndexOf("/") + 1);
      for (const m of text.matchAll(/^#!include "([^"]+)"/gm)) found.add(enginePath(dir + m[1]));
      for (const m of text.matchAll(/__script__\("([^"]+)"\)/g)) found.add(enginePath(dir + m[1]));
      // Each language past the first, which is the source's own
      const langs = /^#!translations (.+)$/m.exec(text);
      if (langs) langs[1].trim().split(/\s+/).slice(1).forEach((l) => found.add(`${dir}translations/${l}.po`));
    }
    next = [...found].filter((p) => keep(p) && !(p in files));
  }
  return files;
}
async function buildEngine(env) {
  return JSON.stringify({ files: await followIncludes(env, ENGINE_START) });
}
/* One of Ballkour's courses, for the home page's compiler (the host's settings, see course-maker/compile-worker.js): its own
   files, { main, files: { "src/courses/…" or "leaderboards/…": text } }, live (isLive: from the data branch first, so
   its in-game top 10 has every run, and a course is there as soon as it's added). Its in-game top 10 (boardOf, from
   its line in the course list), or for a course whose runs are in a .json file (Paraíso, 8), the .opy beside it,
   names its course file (#!mainFile). From there, every #!include and __script__ that isn't the engine's (src/,
   outside src/courses/), which /data/engine.json has. null for a course that isn't on the list, or whose files aren't
   added yet. */
async function buildCourse(env, n) {
  const listed = await repoFiles(env, [COURSES_FILE], dataBranch(env)).then((f) => f[COURSES_FILE]);
  const c = listOf({ [COURSES_FILE]: listed }).courses.find((x) => isApproved(x) && x.n === n);
  if (!c) return null;
  const file = boardOf(c).replace(/\.json$/, ".opy");
  let board;
  try { board = (await repoFiles(env, [file]))[file]; } catch (e) {
    return null; // before course.yml has added its files
  }
  const mainFile = /^#!mainFile "([^"]+)"/m.exec(board || "");
  if (!mainFile) return null;
  const main = enginePath(file.slice(0, file.lastIndexOf("/") + 1) + mainFile[1]);
  const files = await followIncludes(env, [main], (p) => !p.startsWith("src/") || p.startsWith("src/courses/"));
  return JSON.stringify({ main, files });
}
// Both, as they're served: the engine, and a course's files ("null" when there are none, see buildCourse)
// fresh: as they are on GitHub now (15 seconds old at most), for making the courses' codes, before the kept copies run out
const NEW_TTL = 15;
const engineJson = (env, ctx, fresh = false) => cached(`engine-${fresh ? "new-" : ""}${codeBranch(env)}`, fresh ? NEW_TTL : ENGINE_TTL, ctx, () => buildEngine(env));
// One that isn't there is asked about again after a minute, not ENGINE_TTL: a course is on the list as soon as
// it's published, a minute or two before course.yml has added its files
const courseJson = (env, ctx, n, fresh = false) => cached(`course-${n}-${fresh ? "new-" : ""}${codeBranch(env)}`, fresh ? NEW_TTL : ENGINE_TTL, ctx, async () => (await buildCourse(env, n)) || { body: "null", ttl: fresh ? NEW_TTL : 60 });

/* ---------- Codes made ahead ----------
   Get code compiled a course each time, though only the host's settings differ from one time to the next. So its code
   is made ahead, with what each setting adds to it (course-maker/premade.js), and the page only puts the settings in. Its code
   to edit it (To edit) is made ahead too, and only takes the host's language.

   course-codes.yml in the game repo makes them (tools/course-codes.mjs here), on the game repo's course-codes branch,
   where now.json says which are the newest: { at, premade, courses: { n: { course, play, editor } } }, course being a
   fingerprint of the course's files they were made from, and play and editor the codes' own files. A release of the game
   starts the workflow as soon as it's on main, and every 5 minutes, the cron starts it if anything the codes are made
   from has changed (checkCodes). It makes them from the files as they are on GitHub (?new), and keeps the ones from
   before for an hour.

   After a release, or with a new version of the compiler here, the codes from before are used until the new ones are
   made, a minute or two later, so Get code is never slow (user, 2026-12-26). They used to be found by a fingerprint of the
   engine and compiler the site had at that moment. That missed every code until the workflow was done, and then for up
   to ENGINE_TTL more, as the site's copy of the engine was still the one from before. With changes that haven't been made
   after CODES_LATE, something's wrong, so the page compiles the course itself until they are.
   A course that changed (or has a new run in its in-game top 10) doesn't get its code from before once the site has its
   new files: the page compiles that one until its new code is there, as it always does for To move the lobby and previews. Not finding one starts the
   workflow too (askForCodes), in case the cron missed something. */
const CODES_BRANCH = "course-codes", CODES_WORKFLOW = "course-codes.yml", CODES_NOW = "now.json";
const CODES_ASKED = "course-codes-asked";
const CODES_LATE = 20 * 60 * 1000;
const sha32 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(text))).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
// now.json, with when the cron last found a change (changed)
const codesNow = async (env, ctx) => JSON.parse(await cached("codes-now", 60, ctx, async () => {
  const [files, asked] = await Promise.all([repoFiles(env, [CODES_NOW], CODES_BRANCH), env.PROFILES ? env.PROFILES.get(CODES_ASKED, "json") : null]);
  return JSON.stringify({ ...JSON.parse(files[CODES_NOW]), changed: (asked && asked.changed) || 0 });
}));
async function premadeCode(env, ctx, n, build) {
  const none = () => answer(404, { error: "not made" });
  if (!COMPILER) return none();
  const missing = () => {
    ctx.waitUntil(askForCodes(env, `${n}-${build}`).catch((e) => console.error(`course ${n}'s code (${build}): couldn't start ${CODES_WORKFLOW}: ${(e && e.message) || e}`)));
    return none();
  };
  const [now, course] = await Promise.all([codesNow(env, ctx).catch(() => null), courseJson(env, ctx, n)]);
  if (course === "null") return none();
  const code = now && now.premade === PREMADE && now.courses[n];
  if (!code || !/^[0-9a-f]{32}\.json$/.test(code[build] || "")) return missing();
  if (now.changed > now.at && Date.now() - now.changed > CODES_LATE) return missing();
  // This location's copy of the course can be older than the code, so the newest is checked too before giving up on it
  if ((await sha32(course)) !== code.course && (await sha32(await courseJson(env, ctx, n, true))) !== code.course) return missing();
  const key = cacheKey(`code-${code[build].slice(0, 32)}`);
  const kept = await caches.default.match(key);
  if (kept) return json(kept.body, 60);
  const r = await fetch(`${GAME}/${CODES_BRANCH}/${code[build]}`, { headers: githubHeaders(env), signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!r || !r.ok) return none();
  const body = await r.text();
  ctx.waitUntil(caches.default.put(key, new Response(body, { headers: { "Cache-Control": "public, max-age=86400" } })).catch(() => {}));
  return json(body, 60);
}
/* Starts the workflow, which makes every code that's missing. At most once every 10 minutes, about as long as it takes
   for it to finish and for every location to have the same engine (ENGINE_TTL), and for one code at most 3 times a day,
   as one that can't be made won't be the next time either. */
async function askForCodes(env, name) {
  if (dataBranch(env) !== "live-data" || !env.PROFILES) return;
  const now = Date.now(), DAY = 24 * 60 * 60 * 1000;
  const before = (await env.PROFILES.get(CODES_ASKED, "json")) || {};
  if (now - (before.at || 0) < 10 * 60 * 1000) return;
  const names = (before.names || []).filter(([, at]) => now - at < DAY);
  if (names.filter(([x]) => x === name).length >= 3) return;
  await env.PROFILES.put(CODES_ASKED, JSON.stringify({ ...before, at: now, names: [...names, [name, now]] }));
  await startCodes(env);
}
async function startCodes(env) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${CODES_WORKFLOW}/dispatches`, {
    method: "POST",
    headers: { ...(await runsApi(env)), "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(8000),
  });
  if (r.status !== 204) throw new Error(`GitHub said ${r.status} ${(await r.text()).slice(0, 200)}`);
}
/* The cron's: starts it when the engine, a course's files, an in-game top 10, or the site's compiler isn't the one it was
   last started for. GitHub's own fingerprints of the folders say so, in one small request. */
async function checkCodes(env) {
  if (!COMPILER || dataBranch(env) !== "live-data") return;
  const headers = await runsApi(env);
  const [owner, name] = REPO.split("/");
  const at = (branch, path) => `object(expression: ${JSON.stringify(`${branch}:${path}`)})`;
  const r = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { engine: ${at(codeBranch(env), "src")} { oid } courses: ${at(dataBranch(env), "src/courses")} { oid } boards: ${at(dataBranch(env), "leaderboards")} { ... on Tree { entries { name oid } } } } }`,
      variables: { owner, name },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`the codes' check: GitHub said ${r.status}`);
  const { engine, courses, boards } = ((await r.json()).data || {}).repository || {};
  if (!engine || !courses || !boards) throw new Error("the codes' check: GitHub didn't have the folders");
  // Only the in-game top 10s, not runs.json and the like, which change with every run
  const tops = boards.entries.filter((e) => e.name.endsWith(".opy")).map((e) => e.oid);
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode([COMPILER, engine.oid, courses.oid, ...tops].join("\n")));
  const from = b64url(new Uint8Array(digest));
  const before = (await env.PROFILES.get(CODES_ASKED, "json")) || {};
  if (before.from === from) return;
  // from is kept only once it's started, so it's tried again in 5 minutes if it couldn't be. changed is when this change
  // was first found (see CODES_LATE).
  const noted = { ...before, next: from, changed: before.next === from ? before.changed : Date.now() };
  try { await startCodes(env); } catch (e) {
    await env.PROFILES.put(CODES_ASKED, JSON.stringify(noted));
    throw e;
  }
  await env.PROFILES.put(CODES_ASKED, JSON.stringify({ ...noted, at: Date.now(), from }));
  console.log("the courses' codes: something they're made from changed, so they're being made again");
}
// Make a course is a section of the home page since 2026-12-27 (user: a dropdown, like Submit a course), which a link to
// /make-course opens (DEEP_LINK), with a link preview of its own as when it was a page. /editor (its address until
// December 2026, on Discord and in the game repo's tools) and /course-maker go there. Its scripts are in course-maker/.
// tools/serve.py does the same: keep the two in step.
const MAKE_COURSE = /^\/make-course\/?$/i;
const MAKE_COURSE_OLD = /^\/(?:editor|course-maker)\/?$/i;
// Its scripts were in editor/ until 2026-12-31, where a page that was open already still looks for them
const SCRIPTS_OLD = /^\/editor\/([\w-]+\.(?:js|txt))$/;
// Submit a run's address until 2026-12-29 (user: like /submit-course), on Discord and in the game's README, with an old
// run's ?check= too. On ballkour.com a Cloudflare rule makes it the home page before it gets here, so the script at the
// top of index.html does the same: keep the two in step, and tools/serve.py.
const SUBMIT_RUN_OLD = /^\/submit\/?$/i;
// A WIP course's private link (see "WIP courses"): the home page, which shows the course. Its preview doesn't name it, and
// search engines are told to leave it out.
const WIP_LINK = /^\/courses\/wip\/[\w-]+\/?$/i;
const WIP_PREVIEW = { title: "WIP course", description: "A Ballkour course that's still being made. Open it to see it and try it out." };
const MAKE_COURSE_PREVIEW = { title: "Make a course", description: "Turn a course made with Ballkour's course maker into Workshop code." };

/* ---------- The visitor's language ----------
   Every page gets the visitor's translation baked in too (<script type="application/json" id="i18n-lang">), so it draws
   in their language from the start instead of in English first: the one ?lang= asks for, or else the one they picked
   last on the site (the bk_lang cookie, which the page sets), or else the first of their browser's languages the site
   has. It's the same choice the page makes (detectLang() in index.html: keep the two in step), so the page uses what's
   baked in, and only fetches a translation itself when they differ. */
const LANG_CODES = ["en", "de", "es", "fr", "it", "pl", "pt", "tr", "ru", "th", "ja", "ko", "zh_cn", "zh_tw"];
// ?lang=: a code (ja, zh_cn, or zh-cn) or a language tag (pt-BR, zh-Hans, zh-Hant), like the page's langParam()
function langAsked(v) {
  const q = String(v || "").trim().toLowerCase().replace(/_/g, "-");
  if (!q) return null;
  if (q === "zh-hans") return "zh_cn";
  if (q === "zh-hant" || q === "zh-hk" || q === "zh-mo") return "zh_tw";
  return LANG_CODES.find((c) => c.replace("_", "-") === q) || LANG_CODES.find((c) => c === q.split("-")[0]) || null;
}
// A browser's language (Accept-Language), like the page's detectLang(): Chinese by script or region, the rest by language
function langOfBrowser(tag) {
  const l = String(tag || "").trim().toLowerCase();
  if (l.startsWith("zh")) return /(tw|hk|mo|hant)/.test(l) ? "zh_tw" : "zh_cn";
  return LANG_CODES.find((c) => c === l.split("-")[0]) || null;
}
function langOf(request, url) {
  const asked = langAsked(url.searchParams.get("lang"));
  if (asked) return asked;
  const picked = /(?:^|;\s*)bk_lang=([\w-]+)/.exec(request.headers.get("Cookie") || "");
  if (picked && LANG_CODES.includes(picked[1])) return picked[1];
  for (const part of (request.headers.get("Accept-Language") || "").split(",")) {
    const l = langOfBrowser(part.split(";")[0]);
    if (l) return l;
  }
  return "en";
}
// The translation, as a block for the page's <head> (none in English, or when it can't be read)
async function langBlock(env, url, lang) {
  if (lang === "en") return "";
  const r = await env.ASSETS.fetch(new Request(new URL(`/locales/${lang}.json`, url))).catch(() => null);
  const text = r && r.ok ? await r.text() : "";
  return text ? `<script type="application/json" id="i18n-lang" data-lang="${lang}">${text.replace(/</g, "\\u003c")}</script>` : "";
}
// The page that isn't there (404.html, which picks the language the same way) gets just the translation (block)
function notFound(res, block) {
  if (!block) return res;
  return new HTMLRewriter().on("head", { element(el) { el.append(block, { html: true }); } }).transform(new Response(res.body, res));
}

/* ---------- YouTube comments ----------
   The window a run's time or a course's Watch a run opens on the page (see "Watching a run's video" in index.html), and a run's own page, list
   the comments on a YouTube video under it:
     GET /api/comments?v=<video id>   { comments: [{ name, channel, text, likes, replies, date }], count, off }
   The first 20, the ones YouTube shows first. count is how many the video has on YouTube (replies too), and off is
   true when its comments are turned off. They come from YouTube's Data API through here, so a visitor's browser never
   talks to YouTube for them (only to play the video, once its time is clicked). Each video's are kept for
   COMMENTS_TTL, and the last good copy is served while YouTube can't be reached. Only the videos of runs the site has
   (on a course's board, in runs.json, or on an old board), and the courses' own (Watch a run on the list), get theirs, so nobody can spend the API's daily allowance
   on other videos: it's 10,000 units, and each video takes 2.
   Secret: YOUTUBE_KEY, an API key from Google Cloud with the YouTube Data API v3 turned on (see the README). Without
   it, there are no comments. */
const COMMENTS_TTL = 6 * 60 * 60;
// A YouTube video's id from its link, or "": the same links as embedOf() in index.html (keep the two in step)
function youtubeId(link) {
  let u;
  try { u = new URL(link); } catch (e) { return ""; }
  const host = u.hostname.toLowerCase().replace(/^(?:www|m)\./, "");
  const path = (re) => (re.exec(u.pathname) || [])[1] || "";
  const id = host === "youtu.be" ? path(/^\/([\w-]{11})\/?$/)
    : host === "youtube.com" || host === "music.youtube.com" ? (u.pathname === "/watch" ? u.searchParams.get("v") || "" : path(/^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/))
    : "";
  return /^[\w-]{11}$/.test(id) ? id : "";
}
// Every YouTube video of a run the site has, and every course's own, from the game data
function runVideos(data) {
  const ids = new Set();
  const add = (r) => {
    const id = r && typeof r.video === "string" ? youtubeId(r.video) : "";
    if (id) ids.add(id);
  };
  const files = (data && data.files) || {};
  ((data && data.courses) || []).forEach((c) => {
    fileRuns(c.file, files[c.file]).forEach(add);
    historyRuns(files, c.n).forEach(add);
  });
  listOf(files).courses.filter((c) => isApproved(c) || isRetired(c)).forEach(add);
  try {
    const sent = JSON.parse(files[RUNS_FILE]) || {};
    RUN_GROUPS.forEach((g) => Object.values(sent[g] && typeof sent[g] === "object" ? sent[g] : {}).forEach((list) => {
      if (Array.isArray(list)) list.forEach(add);
    }));
  } catch (e) { /* none from there */ }
  return ids;
}
// A video's comments from YouTube, as /api/comments answers with them
async function youtubeComments(env, id) {
  const api = (what, params) => fetch(`https://www.googleapis.com/youtube/v3/${what}?${new URLSearchParams({ ...params, key: env.YOUTUBE_KEY })}`);
  const [threads, video] = await Promise.all([
    api("commentThreads", { part: "snippet", videoId: id, maxResults: "20", order: "relevance", textFormat: "plainText" }),
    api("videos", { part: "statistics", id }),
  ]);
  if (!threads.ok) {
    const err = await threads.json().catch(() => null);
    const why = (err && err.error && Array.isArray(err.error.errors) && err.error.errors[0] && err.error.errors[0].reason) || "";
    // Turned off on the video, or the video's gone (made private or deleted)
    if (why === "commentsDisabled") return JSON.stringify({ comments: [], count: 0, off: true });
    if (threads.status === 404) return JSON.stringify({ comments: [], count: 0, off: false });
    throw new Error(`YouTube said ${threads.status}${why ? ` (${why})` : ""}`);
  }
  const items = ((await threads.json()) || {}).items;
  const comments = (Array.isArray(items) ? items : []).map((x) => {
    const top = (x && x.snippet) || {};
    const s = (top.topLevelComment && top.topLevelComment.snippet) || {};
    // Their channel, as an https:// link on youtube.com (YouTube sometimes hands out http://)
    const channel = String(s.authorChannelUrl || "").replace(/^http:/, "https:");
    return {
      name: String(s.authorDisplayName || "").slice(0, 100),
      channel: /^https:\/\/www\.youtube\.com\/[\w@%./-]+$/.test(channel) ? channel : "",
      text: String(s.textOriginal || s.textDisplay || "").slice(0, 2000),
      likes: Number(s.likeCount) || 0,
      replies: Number(top.totalReplyCount) || 0,
      date: /^\d{4}-\d{2}-\d{2}/.test(s.publishedAt || "") ? s.publishedAt.slice(0, 10) : "",
    };
  }).filter((c) => c.text.trim());
  const stats = video.ok ? await video.json().catch(() => null) : null;
  const count = Number(stats && Array.isArray(stats.items) && stats.items[0] && stats.items[0].statistics && stats.items[0].statistics.commentCount);
  return JSON.stringify({ comments, count: Number.isFinite(count) ? count : comments.length, off: false });
}
async function comments(request, env, ctx) {
  const id = new URL(request.url).searchParams.get("v") || "";
  if (!/^[\w-]{11}$/.test(id)) return answer(400, { error: "bad" });
  if (!env.YOUTUBE_KEY) return answer(503, { error: "off" });
  const name = `comments/${id}`;
  // A video with comments kept here is a run's or a course's: any other is looked for in the game data first
  if (!(await caches.default.match(cacheKey(name, true))) && !runVideos(await gameData(env, ctx)).has(id)) return answer(404, { error: "bad" });
  return json(await cached(name, COMMENTS_TTL, ctx, () => youtubeComments(env, id)), 600);
}

/* ---------- Link previews ----------
   A link to a run, a board, or a player, pasted on Discord (or anywhere else that reads a page's og: tags), shows its
   own title and a line about it instead of the site's: "COLDSKIN · 4:05.81 on Watchpoint: Gibraltar" and "#2 of 12 on
   the board · 2 mistakes · 2026-08-26" (an assisted run's says "12.34 on the ground" there). They're worked out from the game data as the page is served, in English like
   Ballkyrie's posts, and the page itself is the same as ever. Each of those pages is its own to search engines too:
   its canonical link says its address (canonicalOf), where every other page's says the home page. */
// A run from before the website's form has an id made from its course and video (or its player, time, and mistakes,
// when it has none), the same as pastId() in index.html: keep the two in step
function pastId(n, key) {
  let h = 0x811c9dc5; // FNV-1a
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return `${n}-${h.toString(36)}`;
}
const mistakesText = (n) => `${n} mistake${n === 1 ? "" : "s"}`;
const missText = (r) => (isGround(r) ? `${groundText(r.ground)} on the ground` : mistakesText(r.mistakes));
const ratingText = (r) => `⭐ ${Math.round(r)}`; // no separator: a rating only reaches 1000 (see points() in index.html)
// The addresses that have a preview of their own
const PREVIEWED = /^\/(?:(?:runs|courses|players|profile)\/.|ratings(?:\/|$))/i;
// My profile and a player's panel at their links since November 2026: /profile, and /profile/<number or name> (with
// /runs for their Runs). DEEP_LINK (below) has the older /my-stats and /players/<…>, which keep working.
const PROFILE_LINK = /^\/profile(?:\/[^/]{1,300}(?:\/runs)?)?\/?$/i;
// /courses/<n>/leaderboard/assisted for a course without Assist Mode (gameText: the game data, as JSON): only the remakes have
// it, and the page has no Assisted tab for the others (see hasAssistMode in index.html)
function noAssistedBoard(path, gameText) {
  const m = /^\/courses\/(\d+)(?:-[\w-]*)?\/leaderboard\/assisted\/?$/i.exec(path);
  if (!m) return false;
  try {
    const c = (JSON.parse(gameText).courses || []).find((x) => x.n === Number(m[1]));
    return !!c && !c.remake;
  } catch (e) { return false; }
}
const isPage = (path) => DEEP_LINK.test(path) || PROFILE_LINK.test(path);
// The one address a page with a preview of its own goes by, for search engines (its canonical link), as it has others:
// a course's Get code, its Edit form, and its name in the address (/courses/9-paraiso), and the players' links from before
const canonicalOf = (pathname) => pathname.replace(/\/$/, "").replace(/^\/players\//i, "/profile/")
  .replace(/^(\/courses\/\d+)-[\w-]*/i, "$1").replace(/^(\/courses\/\d+)\/(?:get-code|edit)$/i, "$1")
  .replace(/^(\/ratings)\/global$/i, "$1").replace(/^\/(?:courses|ratings|runs|profile|make-course)\b/i, (s) => s.toLowerCase());
/* /sitemap.xml, for search engines: the home page, the course maker, the ratings, and every course and its boards, from
   the game data, so a course is on it as soon as it's published. Runs and players are left out: they're linked from
   the boards. sitemap.xml in the repo is what's served when the game data can't be read. */
async function sitemap(request, env, ctx) {
  const { courses } = await gameInfo(env, ctx);
  if (!courses.length) return file(request, env);
  const pages = ["/", "/make-course", "/ratings", ...courses.filter((c) => !c.retired).flatMap((c) => [`/courses/${c.n}`, `/courses/${c.n}/leaderboard`, ...(c.remake ? [`/courses/${c.n}/leaderboard/assisted`] : [])])];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>https://ballkour.com${p}</loc></url>\n`).join("")}</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
function previewOf(pathname, data, players) {
  if (!PREVIEWED.test(pathname) || !data || !data.files || !Array.isArray(data.courses)) return null;
  const loaded = {};
  // The regular boards, or with assisted, the assisted ones (see ofMode)
  const courses = (assisted = false) => loaded[assisted] || (loaded[assisted] = loadCourses(data.files, data.courses, { assisted }));
  const boardOf = (n, assisted = false) => { const c = courses(assisted).find((x) => x.n === n); if (!c) return []; const { top, rest } = standings(c); return [...top, ...rest]; };
  // Its number, flag, and name, like the page's ("Course 1 🇬🇮 Watchpoint: Gibraltar")
  const name = (n) => courseText(n, data.names[n], data.flags[n], (x) => x);
  const history = (() => { try { return JSON.parse(data.files[HISTORY_FILE]) || {}; } catch (e) { return {}; } })();
  const top3 = (runs) => runs.slice(0, 3).map((r, i) => `${i + 1}. ${caps(r.name)} ${r.time}`).join(" · ");
  let m;
  // A run's page: one sent from the website by its id, or one from before by its course and video
  if ((m = /^\/runs\/([\w-]{1,16})\/?$/i.exec(pathname))) {
    const id = m[1];
    let run = null, n = 0, group = "";
    const sent = (() => { try { return JSON.parse(data.files[RUNS_FILE]) || {}; } catch (e) { return {}; } })();
    for (const g of RUN_GROUPS) {
      for (const [k, list] of Object.entries(sent[g] && typeof sent[g] === "object" ? sent[g] : {})) {
        const r = Array.isArray(list) && list.find((x) => x && x.id === id);
        if (r) { run = r; n = Number(k); group = g; }
      }
    }
    if (!run && /^\d+-/.test(id)) {
      n = Number(id.split("-")[0]);
      const c = data.courses.find((x) => x.n === n);
      run = pastRun(c && c.file, c && data.files[c.file], history, n, id);
      group = "runs";
    }
    if (!run) return null;
    const board = boardOf(n, isAssisted(run));
    const at = board.findIndex((r) => playerKey(r) === playerKey(run) && r.time === run.time && score(r) === score(run));
    const best = board.find((r) => playerKey(r) === playerKey(run));
    const where = group === "pending" ? "Waiting for a moderator to check it"
      : group === "declined" ? "Turned down"
      : group === "removed" ? (run.takenBack ? "Taken back by its player" : "Taken off the board")
      : group === "archived" ? "On a legacy board, from before the course changed"
      : at >= 0 ? `#${at + 1} of ${board.length} on the board`
      : best ? `Their best there is ${best.time}` : "Taken off the board";
    return {
      title: `${caps(run.name)} · ${run.time} on ${name(n)}${isAssisted(run) ? " (Assisted)" : ""}`,
      description: [where, missText(run), run.date || ""].filter(Boolean).join(" · "),
    };
  }
  // A course (its own page, its Get code, and its Edit form): who made it, its map, and its checkpoints
  if ((m = /^\/courses\/(\d+)(?:-[\w-]*)?(?:\/(?:get-code|edit))?\/?$/i.exec(pathname))) {
    const n = Number(m[1]);
    const c = listOf(data.files).courses.find((x) => x && x.n === n && (isApproved(x) || isRetired(x)));
    if (!c) return null;
    const by = c.remaker && c.by ? `${c.by}, remade by ${c.remaker}` : c.author;
    return {
      title: name(n),
      description: [`A Wrecking Ball parkour course for Overwatch${by ? `, by ${by}` : ""}`, MAP_FLAGS[c.map][1],
        Number.isInteger(c.cps) ? `${c.cps} checkpoints` : "", isRetired(c) ? "Retired" : ""].filter(Boolean).join(" · "),
    };
  }
  // A board: the top 3 on it (the newest board, an older one from its history, the legacy one, or the assisted one),
  // or the ratings' (the Global rating, the tab the board opens on, or the unassisted or assisted ratings)
  if ((m = /^\/(?:courses\/(\d+)(?:-[\w-]*)?\/leaderboard|(ratings))(?:\/(legacy(?:\/\d+(?:\/assisted)?)?|assisted|unassisted|global|views|\d+))?\/?$/i.exec(pathname))) {
    const which = m[2] ? "ratings" : m[1];
    const tab = m[3];
    const assisted = !!tab && tab.toLowerCase() === ASSISTED;
    // An archive's assisted runs (…/legacy/2/assisted), on a board of their own beside its regular ones
    const archiveAssisted = !!tab && /\/assisted$/i.test(tab);
    if (which === "ratings") {
      const unassisted = !!tab && tab.toLowerCase() === "unassisted";
      const global = !assisted && !unassisted;
      const { players: rated } = global ? combine([rate(courses(false)), rate(courses(true))]) : rate(courses(assisted));
      return {
        title: global ? "Global player ratings" : assisted ? "Assisted player ratings" : "Unassisted player ratings",
        description: rated.length ? rated.slice(0, 3).map((p) => `${p.rank}. ${caps(p.name)} ${ratingText(p.rating)}`).join(" · ") : "No ratings yet",
      };
    }
    const n = Number(which);
    const c = data.courses.find((x) => x.n === n);
    if (!c) return null;
    if (assisted) {
      if (!c.remake) return null; // no Assist Mode, so no assisted board: the link is a 404
      const board = boardOf(n, true);
      return { title: `${name(n)} · Assisted Top 10`, description: board.length ? `Played in Assist Mode: ${top3(board)}` : "No assisted times yet" };
    }
    // Its Views tab (see "Each course's views")
    if (tab && tab.toLowerCase() === "views") return { title: `${name(n)} · Views`, description: "How many times this course was opened: in the last 24 hours, 7 and 30 days, 3, 6, and 12 months, and in all" };
    const boards = ((history[n] && history[n].boards) || []).filter((b) => Array.isArray(b) && b.length);
    // An archive of its runs (see "Archiving a course's runs"): /legacy/2, or /legacy on a course with only archives,
    // its newest, like the page's legacyShown()
    const archives = ((history[n] && Array.isArray(history[n].archives) && history[n].archives) || []).filter((a) => a && Number.isInteger(a.i));
    const oldLegacy = !!(history[n] && Array.isArray(history[n].legacy) && history[n].legacy.length);
    const wantArchive = tab && /^legacy\/\d+/i.test(tab) ? Number(tab.split("/")[1]) : tab && tab.toLowerCase() === "legacy" && !oldLegacy && archives.length ? archives[archives.length - 1].i : 0;
    const archive = wantArchive ? archives.find((a) => a.i === wantArchive) : null;
    if (archive) {
      const sent = (() => { try { return JSON.parse(data.files[RUNS_FILE]) || {}; } catch (e) { return {}; } })();
      const list = ((sent.archived && sent.archived[n]) || []).filter((r) => r && r.archive === archive.i && isAssisted(r) === archiveAssisted && typeof r.name === "string" && typeof r.time === "string")
        .sort((a, b) => toSeconds(a.time) - toSeconds(b.time) || (archiveAssisted ? (a.ground || 0) - (b.ground || 0) : (a.mistakes || 0) - (b.mistakes || 0)));
      const seen = new Set();
      const best = list.filter((r) => !seen.has(playerKey(r)) && seen.add(playerKey(r)));
      const days = `${archive.from} to ${archive.to}`;
      return { title: `${name(n)} · Legacy${archiveAssisted ? " Assisted" : ""} Top 10`, description: best.length ? `${days}: ${top3(best)}` : days };
    }
    if (tab && /^legacy/i.test(tab)) {
      // Timed to the second ("4:30.--"), and a player could be on it twice: their fastest, like the page's legacyHtml()
      const seen = new Set();
      const legacy = ((history[n] && history[n].legacy) || []).filter((r) => r && typeof r.name === "string" && typeof r.time === "string")
        .map((r) => ({ ...r, time: r.time.replace(".--", "") })).sort((a, b) => toSeconds(a.time) - toSeconds(b.time))
        .filter((r) => !seen.has(playerKey(r)) && seen.add(playerKey(r)));
      return { title: `${name(n)} · Legacy Top 10`, description: legacy.length ? `Before 2026-04-29: ${top3(legacy)}` : "Before 2026-04-29" };
    }
    // The boards in its history, then today's when it's changed since the last one (boardsOf() in index.html), so an
    // older board's number is the same as on the page
    const board = boardOf(n);
    const live = board.slice(0, 10);
    const last = boards[boards.length - 1];
    const sameAsLast = !!last && last.length === live.length && live.every((r) => last.some((x) => playerKey(x) === playerKey(r) && x.time === r.time && x.mistakes === r.mistakes));
    const total = boards.length + (live.length && !sameAsLast ? 1 : 0);
    const k = tab ? Number(tab) : 0;
    if (k >= 1 && k < total) {
      const b = boards[k - 1];
      const day = b.map((r) => r.date || "").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop();
      return { title: `${name(n)} · Board ${k} of ${total}`, description: `${top3(b)}${day ? ` · ${day}` : ""}` };
    }
    return {
      title: `${name(n)} · Top 10`,
      description: board.length ? top3(board) : c.brokenMark ? `No times yet: this course is broken. ${c.brokenMark.reason}`
        : c.broken && !c.remake ? "No times yet: this course doesn’t work since Overwatch’s August 2026 map updates" : "No times yet. Be the first to set one!",
    };
  }
  // A player (or their Runs): their place, rating, and Top %
  if ((m = /^\/(?:profile|players)\/([^/]{1,300})(?:\/runs)?\/?$/i.exec(pathname))) {
    let seg;
    try { seg = decodeURIComponent(m[1]); } catch (e) { return null; }
    const { players: rated, counted } = rate(courses());
    let key = keyOfLink(seg, linksIn(data.files));
    if (!key) return null;
    const all = courses().flatMap((c) => boardOf(c.n));
    // A name only a Discord player goes by, the way the page opens it
    if (key.startsWith("n:") && !all.some((r) => playerKey(r) === key)) {
      const them = [...new Set(all.filter((r) => upper(r.name) === key.slice(2)).map(playerKey))];
      if (them.length === 1) key = them[0];
    }
    const p = rated.find((x) => x.key === key);
    const theirs = all.filter((r) => playerKey(r) === key);
    const legacy = Object.values(history).flatMap((e) => (e && Array.isArray(e.legacy) ? e.legacy : [])).filter((r) => r && typeof r.name === "string" && playerKey(r) === key);
    const shown = (p && p.name) || (theirs[0] && theirs[0].name) || (legacy[0] && legacy[0].name) || (key.startsWith("d:") && players && players[key.slice(2)] && players[key.slice(2)].name) || "";
    if (!shown) return null;
    return {
      title: caps(shown),
      description: p
        ? [`#${p.rank} of ${rated.length} in the Player ratings`, ratingText(p.rating), p.tier === null ? "Rated" : `Top ${p.tier}%`, `${p.courses} of ${counted.length} courses run`].join(" · ")
        : theirs.length ? "Not rated yet" : legacy.length ? "Runs from before 2026-04-29" : "No runs yet",
    };
  }
  return null;
}

/* ---------- Pages ---------- */
// The sections (/submit-run, /faq, …) and the links into them (/courses/9 for a course's own page, /courses/9/get-code,
// /courses/9/edit, /courses/9/leaderboard, /courses/3/leaderboard/legacy (/legacy/2 for its second archive, see "Archiving a course's
// runs"), /courses/3/leaderboard/12 for one of its older boards, /courses/wip/<key> for a WIP course's private link,
// /ratings and /ratings/unassisted, /faq/pausing), and every run sent from the website (/runs, the list under the form)
// and each one's page (/runs/<id>), /my-stats (My profile), Stats for a day picked in its history (/stats/2026-11-05,
// /stats/2026-11-05/week, /stats/day, /stats/3-months) or a month (/stats/2026-11), and each player's panel (/players/<number or name>, see "Players' own links",
// and /players/<…>/runs for their Runs), are the home page. On ballkour.com a Cloudflare rule already serves the
// sections that way, but the test copy on workers.dev has no such rule, so the Worker does it too.
const DEEP_LINK = /^\/(?:(?:courses|submit-run|submit-course|make-course|features|faq|source-code|translations|runs|stats|my-stats)\/?|courses\/\d+(?:-[\w-]*)?(?:\/get-code|\/edit|\/leaderboard(?:\/legacy(?:\/\d+(?:\/assisted)?)?|\/assisted|\/views|\/\d+)?)?\/?|ratings(?:\/unassisted|\/assisted|\/global|\/legacy-assisted|\/legacy)?\/?|faq\/[\w-]+\/?|courses\/wip\/[\w-]+\/?|runs\/[\w-]+\/?|stats\/\d{4}-(?:0[1-9]|1[0-2])\/?|stats(?:\/\d{4}-\d{2}-\d{2})?(?:\/(?:day|week|3-months|6-months|12-months))?\/?|players\/[^/]{1,300}(?:\/runs)?\/?)$/i;
async function page(request, env, ctx) {
  // Ask for the full page every time (no 304 Not Modified), so a browser never reuses old data from its cache
  const headers = new Headers(request.headers);
  headers.delete("If-None-Match");
  headers.delete("If-Modified-Since");
  // /courses/9/leaderboard and /faq/pausing are the home page
  const url = new URL(request.url);
  const asked = url.pathname;
  if (isPage(url.pathname)) url.pathname = "/";
  // Each comes from the cron's copy in PROFILES (see "Refreshing the data"). Without one, the page builds it, and
  // Cloudflare's free plan allows 50 fetches per request: refreshing the game data takes about 20 and the player names
  // one or two per player, so a page load only refreshes the names when the game data is fresh. Past the limit, the
  // releases (fetched last) can't be refreshed and every page keeps getting the last list.
  const freshGame = await caches.default.match(cacheKey("game"));
  const [res, widget, gameData, players, lang] = await Promise.all([
    file(new Request(url, { method: "GET", headers, redirect: "manual" }), env),
    cached("widget", 60, ctx, widgetSource(env)).catch(() => null),
    freshGame ? freshGame.text() : soon("game", 60, ctx, gameSource(env), 2500),
    !env.DISCORD_BOT_TOKEN ? null
      : freshGame ? peek("players", 5 * 60, ctx, playersSource(env, ctx))
      : stored("players"),
    langBlock(env, url, langOf(request, url)),
  ]);
  const html = (res.headers.get("Content-Type") || "").includes("text/html");
  if (res.status === 404 && html) return notFound(res, lang);
  // Only the remakes have Assist Mode (the game data's remake), so any other course's /assisted link is the page that
  // isn't there, like a board that doesn't exist. Without the game data there's no telling, and the page shows its
  // Top 10 instead.
  if (gameData && noAssistedBoard(asked, gameData)) {
    return notFound(await file(new Request(new URL(asked, url), { method: "GET", headers, redirect: "manual" }), env), lang);
  }
  if (!res.ok || !html) return res;
  const on = loginOn(env);
  if (!widget && !gameData && !players && !lang && !on) return res;

  const out = new Response(res.body, res);
  out.headers.delete("ETag");
  out.headers.delete("Last-Modified");
  out.headers.set("Cache-Control", "no-cache");
  if (WIP_LINK.test(asked)) out.headers.set("X-Robots-Tag", "noindex");

  const script = (id, body) => `<script type="application/json" id="${id}">${body.replace(/</g, "\\u003c")}</script>`;
  const blocks = [["discord-widget", widget], ["game-data", gameData && (await refsOut(env, gameData))], ["players", players && (await refsOut(env, players))]].filter(([, body]) => body);
  let rw = new HTMLRewriter().on("head", { element(el) { el.append(blocks.map(([id, body]) => script(id, body)).join("") + lang, { html: true }); } });
  // Sending runs from the website is set up (see "Signing in with Discord"): the page shows the form. So are the
  // stats on Discord profiles (see "Stats on Discord profiles"): the sign-in panel tells people about them.
  if (on) {
    const profiles = profileOn(env);
    rw = rw.on("#submit", { element(el) {
      el.setAttribute("data-login", "on");
      if (profiles) el.setAttribute("data-profiles", "on");
      if (botId(env)) el.setAttribute("data-bot", botId(env));
    } });
  }
  // Its link preview (see "Link previews"), for a run, a board, or a player, Make a course, and a WIP course's link
  let preview = null;
  const where = new URL(request.url).pathname;
  try { preview = MAKE_COURSE.test(where) ? MAKE_COURSE_PREVIEW : WIP_LINK.test(where) ? WIP_PREVIEW : gameData && PREVIEWED.test(where) && previewOf(where, JSON.parse(gameData), players && JSON.parse(players)); }
  catch (e) { console.error(`preview: ${(e && e.message) || e}`); }
  if (preview) {
    const link = `https://ballkour.com${new URL(request.url).pathname.replace(/\/$/, "")}`;
    rw = rw
      // The page's own takes over once it knows the name (titleOfPage() in index.html)
      .on("title", { element(el) { el.setInnerContent(`${preview.title} · Ballkour`); } })
      .on('meta[property="og:title"]', { element(el) { el.setAttribute("content", preview.title); } })
      .on('meta[name="description"], meta[property="og:description"]', { element(el) { el.setAttribute("content", preview.description); } })
      .on('meta[property="og:url"]', { element(el) { el.setAttribute("content", link); } })
      .on('link[rel="canonical"]', { element(el) { el.setAttribute("href", `https://ballkour.com${canonicalOf(where)}`); } });
  }
  const count = widget && JSON.parse(widget).member_count;
  if (typeof count === "number") {
    rw = rw
      .on("[data-members-wrap]", { element(el) { el.removeAttribute("hidden"); } })
      .on("[data-members]", { element(el) { el.setInnerContent(`${count.toLocaleString("en")} members`); } });
  }
  return rw.transform(out);
}

/* ---------- Discord IDs stay here ----------
   Nothing the Worker sends to a browser has anyone's Discord ID in it. Each ID in its answers and in the data it
   bakes into the page goes out as a ref: "#" and a token only this Worker can read back (refOf: the ID, encrypted
   with a key from REF_SECRET, the same token every time, 27 characters). The page keys players by those. Discord's
   pictures, whose addresses have the ID in them, go through /avatar/<token>/<file> (avatar). What comes in goes the
   other way: each ref in a JSON body is the ID again before anything reads it (idsIn), so the rest of the Worker only
   ever sees Discord IDs. Old links with an ID in them (/profile/<ID>, /players/<ID>) go to the player's own link
   (oldIdLink).
   An ID is found where the data has one (refsOut): "discord", "checkedBy", "by", "downBy", "sender", and "id" values,
   `# discord:` comments, the keys of the maps of players (links.json, the players list, join-roles.json), and
   Discord's picture addresses. Then it's a ref everywhere in that answer. Other numbers as long, like the map IDs in
   the courses' code, are left alone, and the compiled code (/data/engine.json, /data/course/<n>.json) isn't looked
   through. The page's own links (the Discord server, ball's profile) are part of the page, not data, so they stay.
   The game repo's data can have refs too, made with the same key by Ballkyrie's leaderboard code there
   (tools/ballkyrie/refs.mjs): what's read from it has the IDs back (openIds), and with DATA_REFS on, what's
   saved there gets refs (sealIds), as does what the run picture is drawn from (sealAll). So REF_SECRET must never
   change once the data has refs, and the game repo's Actions have the same secret. Until REF_SECRET is set, the key
   comes from SESSION_SECRET. */
// REF_SECRET, the key the game repo's data is saved with too: never change it once that has refs. SESSION_SECRET until
// it's set.
const refSecret = (env) => String(env.REF_SECRET || env.SESSION_SECRET || "");
let refKeysFor = "", refKeys = null;
const refCache = new Map(); // ID → token and token → ID, for this copy of the Worker
async function refKeysOf(env) {
  const secret = refSecret(env);
  if (refKeys && refKeysFor === secret) return refKeys;
  const derive = async (what) => new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(`ballkour.com ${what}\n${secret}`)));
  refKeys = {
    mac: await crypto.subtle.importKey("raw", await derive("ref mac"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    aes: await crypto.subtle.importKey("raw", (await derive("ref aes")).slice(0, 16), { name: "AES-CTR" }, false, ["encrypt", "decrypt"]),
  };
  refKeysFor = secret;
  refCache.clear();
  return refKeys;
}
const idBytes = (id) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(id)); return b; };
// The 12 bytes that start a token: an HMAC of the ID, which is also the counter that encrypts it, so the same ID is
// always the same token, and a token nobody made here doesn't read back
async function refTag(keys, bytes) {
  return new Uint8Array(await crypto.subtle.sign("HMAC", keys.mac, bytes)).slice(0, 12);
}
const counter = (tag) => { const c = new Uint8Array(16); c.set(tag); return c; };
async function refOf(env, id) {
  const keys = await refKeysOf(env);
  if (refCache.has(id)) return refCache.get(id);
  const bytes = idBytes(id), tag = await refTag(keys, bytes);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter: counter(tag), length: 32 }, keys.aes, bytes));
  const token = b64url(new Uint8Array([...tag, ...sealed]));
  refCache.set(id, token);
  refCache.set(token, id);
  return token;
}
// The Discord ID a token is for, or null for one that isn't a token from here
async function idOfRef(env, token) {
  if (!/^[A-Za-z0-9_-]{27}$/.test(token)) return null;
  const keys = await refKeysOf(env);
  if (refCache.has(token)) return refCache.get(token);
  let bytes;
  try { bytes = unb64url(token); } catch (e) { return null; }
  if (bytes.length !== 20) { refCache.set(token, null); return null; }
  const tag = bytes.slice(0, 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CTR", counter: counter(tag), length: 32 }, keys.aes, bytes.slice(12)));
  const check = await refTag(keys, plain);
  const id = new DataView(plain.buffer).getBigUint64(0).toString();
  // A token nobody made with this key is remembered too, so it isn't worked out again
  if (check.some((b, i) => b !== tag[i]) || !/^\d{17,20}$/.test(id)) { refCache.set(token, null); return null; }
  refCache.set(token, id);
  refCache.set(id, token);
  return id;
}
// Where an answer has an ID: as a value of one of these keys, in a top 10's comment, as a key of a map of players
// (an object or a list after it), or in a picture's address. Quotes can come escaped, as the game data has the files'
// text in its own JSON.
const ID_AT = new RegExp([
  String.raw`\\*"(?:discord|checkedBy|by|downBy|sender|id)\\*"\s*:\s*\\*"(\d{17,20})\\*"`,
  String.raw`#[ \t]*discord:[ \t]*(\d{17,20})(?!\d)`,
  String.raw`\\*"(\d{17,20})\\*"\s*:\s*[{[]`,
  String.raw`cdn\.discordapp\.com\/(?:avatars|guilds\/\d{17,20}\/users)\/(\d{17,20})\/`,
].join("|"), "g");
// A picture from Discord with someone's ID in its address, and what it's served as: the ID's token and the file
// (g- in front for a server picture)
const DISCORD_PIC = /https:\/\/cdn\.discordapp\.com\/(?:avatars\/(\d{17,20})|guilds\/\d{17,20}\/users\/(\d{17,20})\/avatars)\/((?:a_)?[0-9a-f]{32})\.(?:png|gif|webp|jpg)(?:\?size=\d+)?/g;
// text (an answer, or data baked into the page) with refs for the IDs in it
async function refsOut(env, body) {
  if (!refSecret(env) || !/\d{17}/.test(body)) return body;
  const ids = new Set();
  for (const m of body.matchAll(ID_AT)) ids.add(m[1] || m[2] || m[3] || m[4]);
  if (!ids.size) return body;
  const tokens = new Map();
  for (const id of ids) tokens.set(id, await refOf(env, id));
  return body
    .replace(DISCORD_PIC, (all, user, member, file) => {
      const token = tokens.get(user || member);
      return token ? `/avatar/${token}/${member ? "g-" : ""}${file}.png` : all;
    })
    .replace(/(?<!\d)\d{17,20}(?!\d)/g, (id) => (tokens.has(id) ? "#" + tokens.get(id) : id));
}
// A JSON body sent in, with the ID back for each ref in it (a string that's just a ref)
async function idsIn(env, body) {
  const refs = [...new Set([...body.matchAll(/"#([A-Za-z0-9_-]{27})"/g)].map((m) => m[1]))];
  if (!refs.length) return body;
  const ids = new Map();
  for (const ref of refs) { const id = await idOfRef(env, ref); if (id) ids.set(ref, id); }
  return body.replace(/"#([A-Za-z0-9_-]{27})"/g, (all, ref) => (ids.has(ref) ? `"${ids.get(ref)}"` : all));
}
// The game repo's data, read: the Discord ID for each ref saved there (a "#" and a token, anywhere in the text), so
// the rest of the Worker only ever sees IDs
const STORED_REF = /#([A-Za-z0-9_-]{27})(?![A-Za-z0-9_-])/g;
async function openIds(env, text) {
  if (typeof text !== "string" || !refSecret(env) || !text.includes("#")) return text;
  const ids = new Map();
  for (const m of text.matchAll(STORED_REF)) {
    if (ids.has(m[1])) continue;
    ids.set(m[1], await idOfRef(env, m[1]));
  }
  return text.replace(STORED_REF, (all, token) => ids.get(token) || all);
}
// Saved to the game repo, with DATA_REFS on: refs in place of the IDs, where ID_AT finds them
async function sealIds(env, text) {
  if (env.DATA_REFS !== "on" || !refSecret(env) || !/\d{17}/.test(text)) return text;
  const tokens = new Map();
  for (const m of text.matchAll(ID_AT)) {
    const id = m[1] || m[2] || m[3];
    if (id && !tokens.has(id)) tokens.set(id, await refOf(env, id));
  }
  return text.replace(/(?<![\d#])\d{17,20}(?!\d)/g, (id) => (tokens.has(id) ? "#" + tokens.get(id) : id));
}
// What the run picture is drawn from (startPicture), as anyone can see it in the game repo's Actions: with DATA_REFS
// on, a ref for every long number in it (an ID, the server's, a role's), which run-picture.mjs reads back
async function sealAll(env, text) {
  if (env.DATA_REFS !== "on" || !refSecret(env)) return text;
  const tokens = new Map();
  for (const m of text.matchAll(/(?<![\d#A-Za-z0-9_-])\d{17,20}(?!\d)/g)) if (!tokens.has(m[0])) tokens.set(m[0], await refOf(env, m[0]));
  return text.replace(/(?<![\d#A-Za-z0-9_-])\d{17,20}(?!\d)/g, (id) => "#" + tokens.get(id));
}
// The request as the rest of the Worker reads it: a JSON body with IDs, not refs
async function withIds(request, env) {
  if (request.method !== "POST" || !refSecret(env) || !new URL(request.url).pathname.startsWith("/api/")) return request;
  const raw = await request.text();
  return new Request(request, { body: raw ? await idsIn(env, raw) : raw });
}
// The answer as it goes out: JSON with refs. The compiled code has no players in it, and is big, so it's left as it is.
async function withRefs(response, env, path) {
  const type = response.headers.get("Content-Type") || "";
  if (!type.includes("application/json") || /^\/data\/(?:engine|widget)\.json$|^\/data\/(?:course|code)\//.test(path)) return response;
  const body = await response.text();
  const out = new Response(await refsOut(env, body), response);
  out.headers.delete("Content-Length");
  return out;
}
// GET /avatar/<token>/<file>: the picture from Discord, kept here a day
async function avatar(request, env, path) {
  const m = /^\/avatar\/([A-Za-z0-9_-]{27})\/(g-)?((?:a_)?[0-9a-f]{32})\.png$/.exec(path);
  const id = m && (await idOfRef(env, m[1]));
  if (!id) return new Response("Not found", { status: 404 });
  const key = cacheKey(`avatar/${m[1]}/${m[2] || ""}${m[3]}`);
  const hit = await caches.default.match(key).catch(() => null);
  if (hit) return hit;
  const url = m[2] ? `https://cdn.discordapp.com/guilds/${GUILD_ID}/users/${id}/avatars/${m[3]}.png?size=64` : `https://cdn.discordapp.com/avatars/${id}/${m[3]}.png?size=64`;
  const got = await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!got || !got.ok) return new Response("Not found", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
  const out = new Response(got.body, { headers: { "Content-Type": got.headers.get("Content-Type") || "image/png", "Cache-Control": "public, max-age=86400" } });
  await caches.default.put(key, out.clone()).catch(() => {});
  return out;
}
// /profile/<ID> and /players/<ID> (with /runs or not), from before: to their own link, or with no number yet, their
// token's
async function oldIdLink(request, env, path) {
  const m = /^\/(?:profile|players)\/(\d{17,20})(\/runs)?\/?$/i.exec(path);
  if (!m) return null;
  let to = "";
  try {
    const copy = await latestCopy(env, "game");
    const x = copy ? loadLinks(JSON.parse(copy).files[LINKS_FILE]).players[m[1]] : null;
    if (x && Number.isInteger(x.n)) to = x.link || String(x.n);
  } catch (e) { /* no copy yet: the token's link */ }
  if (!to) to = encodeURIComponent("#" + (await refOf(env, m[1])));
  const url = new URL(request.url);
  return Response.redirect(`${url.origin}/profile/${to}${m[2] ? "/runs" : ""}${url.search}`, 301);
}

async function handle(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/")) {
    try {
      if (path === "/api/login" && request.method === "GET") return await login(request, env);
      if (path === "/api/login/callback" && request.method === "GET") return await loginCallback(request, env, ctx);
      if (path === "/api/profile" && request.method === "GET") return await login(request, env, true);
      if (path === "/api/profile/off") return await profileOff(request, env);
      if (path === "/api/me" && request.method === "GET") return await whoAmI(request, env, ctx);
      if (path === "/api/logout" && request.method === "POST") {
        if (request.headers.get("Origin") !== new URL(request.url).origin) return answer(403, { error: "bad" });
        return answer(200, { ok: true }, [cookie("bk_session", "", 0)]);
      }
      if (path === "/api/submit") return await submit(request, env, ctx);
      if (path === "/api/pending" && request.method === "GET") return await pending(request, env, ctx);
      if (path === "/api/review") return await review(request, env, ctx);
      if (path === "/api/run/remove") return await removeRun(request, env, ctx);
      if (path === "/api/run/restore") return await restoreRun(request, env, ctx);
      if (path === "/api/run/fix") return await fixRun(request, env, ctx);
      if (path === "/api/claim") return await claim(request, env, ctx);
      if (path === "/api/claim/review") return await reviewClaim(request, env, ctx);
      if (path === "/api/link") return await setLink(request, env, ctx);
      if (path === "/api/name") return await rename(request, env, ctx);
      if (path === "/api/blocked" && request.method === "GET") return await blockedPlayers(request, env);
      if (path === "/api/player") return await changePlayer(request, env, ctx);
      if (path.startsWith("/api/player/") && request.method === "GET") return await playerNow(request, env, ctx, path);
      if (path === "/api/beaten") return await setBeaten(request, env);
      if (path === "/api/courses/submit") return await submitCourse(request, env, ctx);
      if (path === "/api/courses/edit") return await editCourse(request, env, ctx);
      if (path === "/api/courses/delete") return await deleteCourse(request, env, ctx);
      if (path === "/api/courses/restore") return await restoreCourse(request, env, ctx);
      if (path === "/api/courses/hide") return await hideCourse(request, env, ctx);
      if (path === "/api/courses/hidden" && request.method === "GET") return await hiddenCourses(request, env, ctx);
      if (path === "/api/courses/undo") return await undoCourse(request, env, ctx);
      if (path === "/api/courses/data" && request.method === "GET") return await courseDataOf(request, env);
      if (path === "/api/wip-courses") return await wipCourses(request, env, ctx);
      if (path === "/api/members" && request.method === "GET") return await memberSearch(request, env);
      if (path.startsWith("/api/join-roles/") && request.method === "GET") {
        const id = path.slice("/api/join-roles/".length);
        return /^\d{17,20}$/.test(id) ? await joinRoles(env, id) : answer(404, { error: "id" });
      }
      if (path.startsWith("/api/tags/") && request.method === "GET") return await roleTags(env, path);
      if (path === "/api/run" && request.method === "GET") return await runInfo(request, env);
      if (path === "/api/comments" && request.method === "GET") return await comments(request, env, ctx);
      if (path === "/api/visits" && request.method === "GET") return await pageViews(env, ctx);
      if (path === "/api/course-views" && (request.method === "GET" || request.method === "POST")) return await courseViews(request, env, ctx);
      if (path === "/api/presets") return await presets(request, env);
      return answer(404, { error: "bad" });
    } catch (e) {
      console.error(`${path}: ${(e && e.message) || e}`);
      return answer(500, { error: "off" });
    }
  }
  if (request.method !== "GET") return file(request, env);
  if (path.startsWith("/avatar/")) return avatar(request, env, path);
  if (path === "/sitemap.xml") return sitemap(request, env, ctx);
  if (path.startsWith("/to-discord/")) return toDiscord(request, env, path);
  const oldId = await oldIdLink(request, env, path);
  if (oldId) return oldId;
  const short = shortLink(path) || oldBoardLink(new URL(request.url));
  if (short) return short;
  try {
    if (path === "/data/game.json") return json(await game(env, ctx), 60);
    const fresh = new URL(request.url).searchParams.has("new");
    if (path === "/data/engine.json") return json(await engineJson(env, ctx, fresh), fresh ? 0 : ENGINE_TTL);
    // -editor was the course maker's until 2026-12-31, which a page that was open already still asks for
    const premade = /^\/data\/code\/(\d{1,3})(-course-maker|-editor)?\.json$/.exec(path);
    if (premade) return await premadeCode(env, ctx, Number(premade[1]), premade[2] ? "editor" : "play");
    const courseFile = /^\/data\/course\/(\d{1,3})\.json$/.exec(path);
    if (courseFile) {
      const n = Number(courseFile[1]);
      const body = await courseJson(env, ctx, n, fresh);
      if (body !== "null") return json(body, fresh ? 0 : ENGINE_TTL);
      const { courses } = await gameInfo(env, ctx);
      const adding = courses.some((c) => c.n === n && !c.retired);
      return adding ? answer(409, { error: "adding" }) : answer(404, { error: "That course can't be compiled here" });
    }
    const details = /^\/data\/details\/(\d{1,3})\.json$/.exec(path);
    if (details) {
      const body = await detailsJson(env, ctx, Number(details[1]));
      return body === "null" ? answer(404, { error: "gone" }) : json(body, DETAILS_TTL);
    }
    if (SUBMIT_RUN_OLD.test(path)) return Response.redirect(new URL("/submit-run" + new URL(request.url).search, request.url).href, 301);
    if (MAKE_COURSE_OLD.test(path)) return Response.redirect(new URL("/make-course" + new URL(request.url).search, request.url).href, 301);
    if (SCRIPTS_OLD.test(path)) return Response.redirect(new URL(path.replace(SCRIPTS_OLD, "/course-maker/$1"), request.url).href, 301);
    if (path === "/data/widget.json") return json(await cached("widget", 60, ctx, widgetSource(env)), 60);
    if (path === "/data/players.json" || path === "/players.json") {
      if (!env.DISCORD_BOT_TOKEN) return unavailable("The DISCORD_BOT_TOKEN secret isn't set");
      return json(await cached("players", 5 * 60, ctx, playersSource(env, ctx)), 300);
    }
  } catch (e) {
    if (path.startsWith("/data/") || path === "/players.json") return unavailable(String((e && e.message) || e));
  }
  return isPage(path) || (request.headers.get("Accept") || "").includes("text/html") ? page(request, env, ctx) : file(request, env);
}

export default {
  async fetch(request, env, ctx) {
    // HEAD (link checkers, uptime monitors, some previews): the same answer as GET, without the body. The /api/
    // addresses only answer the methods they say.
    if (request.method === "HEAD" && !new URL(request.url).pathname.startsWith("/api/")) {
      const res = await this.fetch(new Request(request, { method: "GET" }), env, ctx);
      if (res.body) ctx.waitUntil(res.body.cancel().catch(() => {}));
      return new Response(null, res);
    }
    try {
      const path = new URL(request.url).pathname;
      return secure(await withRefs(await handle(await withIds(request, env), env, ctx), env, path), request);
    } catch (e) {
      // If anything here breaks, the plain file still goes out, just without the baked-in data
      console.error(`serving the plain file instead: ${(e && e.message) || e}`);
      return secure(await file(request, env), request);
    }
  },
  // The crons in wrangler.toml. Every minute: one part of the site's data is fetched from GitHub or Discord (see
  // "Refreshing the data"). On the hour and half past: the stats on players' Discord profiles catch up with the
  // boards. At :15 and :45: new players get their numbers (see "Players' own links"). Apart, so each has Cloudflare's
  // limit on calls to itself. At 00:00 UTC: Ballkyrie's daily run (see startDailyBot), then the owner's
  // to-do list (see toDo), then the courses and WIP courses deleted too long ago to restore are cleared out (see clearDeleted and clearWips), and who has
  // each course's role is saved (see keepRoleMembers).
  async scheduled(controller, env, ctx) {
    if (controller.cron === REFRESH_CRON) {
      // With a course to hide on Discord, or put back there, every third minute goes to that (every other would always
      // skip the same refreshes)
      const hiding = new Date(controller.scheduledTime).getUTCMinutes() % 3 === 1 && (await workOnHiding(env).catch((e) => { console.error(`hiding: ${(e && e.message) || e}`); return true; }));
      if (hiding) return;
      await refresh(env, ctx, controller.scheduledTime).catch((e) => console.error(`refresh: ${(e && e.message) || e}`));
      return;
    }
    if (controller.cron === NUMBERS_CRON) {
      await numberPlayers(env, ctx).catch((e) => console.error(`numbers: ${(e && e.message) || e}`));
      return;
    }
    if (controller.cron === BOT_CRON) {
      await startDailyBot(env).catch((e) => console.error(`daily bot: ${(e && e.message) || e}`));
      await toDo(env, controller.scheduledTime).catch((e) => console.error(`to-do: ${(e && e.message) || e}`));
      await clearDeleted(env, controller.scheduledTime).catch((e) => console.error(`deleted courses: ${(e && e.message) || e}`));
      await clearWips(env, controller.scheduledTime).catch((e) => console.error(`WIP courses: ${(e && e.message) || e}`));
      await keepRoleMembers(env, controller.scheduledTime).catch((e) => console.error(`course roles' members: ${(e && e.message) || e}`));
      return;
    }
    await updateProfiles(env, ctx).catch((e) => console.error(`profiles: ${(e && e.message) || e}`));
  },
};
