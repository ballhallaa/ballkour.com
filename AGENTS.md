# ballkour.com: notes for contributors and coding agents

The website for Ballkour, a Wrecking Ball parkour mode for the Overwatch Workshop. It's one
static page with no build step, served by a Cloudflare Worker.

`README.md` explains how everything works, but it's long: read the section for what you're
changing, not the whole file. This file is the rules, and the things that are easy to break.
The game is a separate repo, [ballhallaa/ballkour](https://github.com/ballhallaa/ballkour),
with its own `AGENTS.md`.

## Finding things

- `index.html` is the page, its CSS, its scripts, and its English text, at about 17,000 lines.
  Search it rather than reading it through. `cloudflare/worker.js` is thousands of lines too.
- The comments say why things are the way they are. Read the ones around what you change, and
  update them with it. Deploys take the pages' comments out, so they cost visitors nothing.
- `course-maker/overpy.js` is OverPy, as its own build makes it. Don't edit it. The README says which version (search it for
  `optimizations-20261115`).
- The README has the files and addresses at the top, then a section for each part: Previewing,
  Deploying, the Worker, runs, courses, claims, ratings, translations, and more.

## Trying a change

- `python3 tools/serve.py`, then http://localhost:8000. It has the live boards, but signing in
  and sending runs or courses don't work there, so say so if a change needs that tested.
- Look at the page itself, on a phone's width too. The checks below don't see how it looks.

Run these before calling something done. Every pull request runs them too:

```
python3 tools/extract-en.py --check
python3 tools/check.py
node --test tools/worker-tests/*.test.mjs
node tools/check-ratings.mjs
```

The Worker tests use a stand-in for GitHub and Discord, so nothing leaves your computer. Add
one when you change what the Worker saves or posts. `check-ratings.mjs` checks that the page,
the Worker, and Ballkyrie's leaderboard code in the game repo agree on the boards and ratings,
so a change to how those are worked out has to go in all three.

## Text and translations

- After changing English text in `index.html` or `404.html`, run `python3 tools/extract-en.py`
  and commit `locales/en.json` with it. Never edit `en.json` by hand.
- `extract-en.py` reads any argument but `--check` as a page. Even `--help` empties `en.json`.
- Translate new and reworded English into every other `locales/*.json` in the same branch,
  matching how each language already words things. Don't leave it for a separate branch. Only
  changes to the translations themselves, and
  [Weblate](https://hosted.weblate.org/projects/ballkour/)'s own pull requests, get their own.
- Keep `{placeholders}` and `<fg…>` color tags as they are.
- Write in plain language.
- English lists of three or more take the Oxford comma ("runs, courses, and claims"), everywhere:
  the site's text, code comments, tool and Discord messages, docs, commits, and PRs. Other
  languages follow their own rules.
- Text cut to one line with "…" loses the tail of a g or the ring of an Å. Add it to the shared
  padding rule near the top of the CSS (it starts with `.opt-label`), and try it with
  `jÅgpqyjf`.

## Easy to break

- **Discord IDs never reach the browser or the public data.** The Worker swaps them for refs.
  Anything new that reads or saves the game repo's data has to go through `openIds` and
  `sealIds` (see "Discord IDs stay here" in `cloudflare/worker.js`).
- **Never change `REF_SECRET`.** Nothing could read the saved refs back.
- **Headers are in two places:** `SECURITY_HEADERS` in the Worker, and `_headers` for the files
  Cloudflare serves without it. Keep them in step.
- **Outside services** are blocked until their address is in the Content-Security-Policy
  (`csp()` in the Worker).
- **Files in `assets/` are cached for a week.** When you replace one, change the `?v=` on its
  links.
- **Everything in the repo is published** except what `.assetsignore` lists. Add new files that
  aren't part of the site there.
- **Anything new that deletes, brings back, goes public, or changes what's saved waits 3 seconds
  first**, with `hold()` or `sureAgain()` (see "Three seconds to be sure" in the README).
- **A push to `main` deploys the live site.** To try the Worker for real, use
  `npx wrangler deploy --env test` from `cloudflare/`. Never run `wrangler delete` without
  `--env test`: that deletes the live site.

## Commits and PRs

- One change per branch, off `main`: `feat/<slug>`, `fix/<slug>`, `chore/`, `docs/`, and so on.
  Make the branch before the first edit.
- Use Conventional Commits, with the part of the site as the scope: `feat(courses): ...`,
  `fix(home): ...`, `chore(l10n): ...`. Leave the scope out when a change spans several parts.
- Changes to Ballkyrie, the Discord bot (its posts, DMs, and pings), take `discord` as the scope:
  `feat(discord): ...`. Older commits have them under `courses` or `worker`, so don't copy those.
- Rewording is `fix:`, and a new look is `feat:`. `style:` is only for code formatting.
- Coding agents: don't push, open a pull request, or deploy without asking first.
