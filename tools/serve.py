#!/usr/bin/env python3
"""Preview the site from this folder, with the live leaderboards.

    python3 tools/serve.py            # then open http://localhost:8000 (only this computer can)
    python3 tools/serve.py 8080       # another port
    BALLKOUR_GAME=../ballkour python3 tools/serve.py    # the course importer with your copy of the game

The course importer (/make-course) and the courses' Get code compile with the game's engine, /data/engine.json, and a
course's files, /data/course/<n>.json, which this builds from your copy of the game (BALLKOUR_GAME, or a ballkour folder
next to this one), so you can try them with changes not released to main yet. Its courses are as they were when you last
ran its tools/pull_courses.py. Without a copy, or for a course it doesn't have, they come from ballkour.com (main's, with
the live data).

It serves your copy of the site at the same addresses as ballkour.com (/courses/9/leaderboard, /faq/pausing, /runs/<id>,
/stats/2026-11-05, /my-stats, /players/<number or name>, …) and gets /data/*.json (the boards, Discord names, member
count), /api/run (a run's numbers from when it was sent), /api/comments (a run's YouTube comments), and /api/visits
(the page views in Stats), /api/course-views (a course's Views), and players' Discord pictures (/avatar/…) from ballkour.com, so you see your changes with real data.
Signing in and sending runs only work on the real site, so the form only shows Sign in with Discord.
"""
import functools
import http.server
import json
import os
import pathlib
import re
import sys
import urllib.request

AGENT = {"User-Agent": "ballkour.com preview"}
ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
# The addresses that are the home page, like the Worker and Cloudflare's rules serve them
PAGES = re.compile(r"^/(?:(courses|submit-run|submit-course|make-course|features|faq|source-code|translations|runs|my-stats|players)(/[^/]+(/runs)?)?"
                   r"|courses/wip/[\w-]+"
                   r"|courses/\d+(?:-[\w-]*)?(/get-code|/edit|/leaderboard(/legacy(/\d+(/assisted)?)?|/assisted|/views|/\d+)?)?"
                   r"|ratings(/unassisted|/assisted|/global|/legacy|/legacy-assisted)?"
                   r"|stats/\d{4}-(0[1-9]|1[0-2])|stats(/\d{4}-\d{2}-\d{2})?(/day|/week|/3-months|/6-months|/12-months)?)/?$", re.I)


# Only the courses on Ballkour's engine (the game data's remake) have Assist Mode, so another course's /assisted link is a
# 404, like on ballkour.com (noAssistedBoard in cloudflare/worker.js). Asked once, and when ballkour.com can't be reached,
# every course's opens.
NO_ASSIST = re.compile(r"^/courses/(\d+)(?:-[\w-]*)?/leaderboard/assisted/?$", re.I)


@functools.lru_cache(maxsize=1)
def without_assist():
    try:
        with urllib.request.urlopen(urllib.request.Request("https://ballkour.com/data/game.json", headers=AGENT), timeout=10) as r:
            return {c["n"] for c in json.load(r)["courses"] if not c.get("remake")}
    except Exception as e:
        print(f"Couldn't ask ballkour.com which courses have Assist Mode: {e}")
        return set()


# The boards' links until November 2026, redirected like on ballkour.com (oldBoardLink in cloudflare/worker.js)
OLD_BOARD = re.compile(r"^/leaderboards(?:/(ratings|\d+)(?:-[\w-]*)?(/(?:legacy|assisted|unassisted|global|\d+))?)?/?$", re.I)


# My profile and a player's panel at their links since November 2026 (/my-stats and /players/<…> before, in PAGES)
PROFILE = re.compile(r"^/profile(/[^/]+(/runs)?)?/?$", re.I)


# The game's engine for the course importer, from a copy of the game, as the Worker builds it from main
# (buildEngine in cloudflare/worker.js: keep the two in step)
GAME = next((p for p in [os.environ.get("BALLKOUR_GAME"), ROOT.parent / "ballkour", ROOT.parent.parent / "ballkour"]
             if p and (pathlib.Path(p) / "src" / "ballkour.opy").exists()), None)
ENGINE_START = ["src/VERSION", "src/game-settings.opy", "src/declarations.opy", "src/ballkour.opy", "src/minify.js"]


def engine_files(game, start=ENGINE_START, keep=lambda path: True):
    files, todo = {}, list(start)
    while todo:
        path = todo.pop()
        if path in files or not keep(path):
            continue
        text = (game / path).read_text(encoding="utf-8")
        files[path] = text
        folder = pathlib.PurePosixPath(path).parent
        found = re.findall(r'^#!include "([^"]+)"', text, re.M) + re.findall(r'__script__\("([^"]+)"\)', text)
        todo += [os.path.normpath(str(folder / f)).replace(os.sep, "/") for f in found]
        langs = re.search(r"^#!translations (.+)$", text, re.M)
        if langs:
            todo += [f"{folder}/translations/{lang}.po" for lang in langs[1].split()[1:]]
    return files


def course_files(game, n):
    """One of Ballkour's courses, as /data/course/<n>.json has it (buildCourse in cloudflare/worker.js: keep the two
    in step), or None when your copy of the game doesn't have it. Its own files, from its in-game top 10
    (leaderboards/<n>-<name>.opy), as the list of courses is only on the game repo's live-data branch."""
    file = next((f"leaderboards/{f.name}" for f in sorted((game / "leaderboards").glob(f"{n}-*.opy"))), None)
    if not file:
        return None
    board = (game / file).read_text(encoding="utf-8")
    main_file = re.search(r'^#!mainFile "([^"]+)"', board, re.M)
    if not main_file:
        return None
    main = os.path.normpath(str(pathlib.PurePosixPath(file).parent / main_file[1])).replace(os.sep, "/")
    files = engine_files(game, [main], lambda path: not path.startswith("src/") or path.startswith("src/courses/"))
    return {"main": main, "files": files}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        course = re.match(r"^/data/course/(\d{1,3})\.json$", path)
        if course and GAME:
            found = course_files(pathlib.Path(GAME), int(course[1]))
            # One your copy doesn't have comes from ballkour.com, below
            if found:
                body = json.dumps(found).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
        # ballkour.com's premade codes aren't your copy of the game's, so Get code compiles here
        if path.startswith("/data/code/") and GAME:
            self.send_error(404)
            return
        if path == "/data/engine.json" and GAME:
            body = json.dumps({"files": engine_files(pathlib.Path(GAME))}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        # Players' Discord pictures (/avatar/<ref>/…) come from ballkour.com too, so the boards have them
        if path.startswith(("/data/", "/avatar/")) or path in ("/api/run", "/api/comments", "/api/visits", "/api/course-views"):
            try:
                live = path if path.startswith(("/data/", "/avatar/")) else self.path  # /api/run?id=…, /api/comments?v=…
                req = urllib.request.Request("https://ballkour.com" + live, headers=AGENT)
                with urllib.request.urlopen(req, timeout=10) as r:
                    body = r.read()
                    kind = r.headers.get("Content-Type") or "application/json; charset=utf-8"
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:  # offline: the page falls back to the runs written into it
                self.send_error(503, f"ballkour.com can't be reached: {e}")
            return
        # Make a course's old address (/editor) and /course-maker go to it, and Submit a run's (/submit) to its own
        # (MAKE_COURSE_OLD and SUBMIT_RUN_OLD in cloudflare/worker.js: keep them in step)
        old = re.match(r"^/(?:editor|course-maker|(submit))/?$", path, re.I)
        if old:
            query = self.path.partition("?")[2]
            self.send_response(301)
            self.send_header("Location", ("/submit-run" if old.group(1) else "/make-course") + (f"?{query}" if query else ""))
            self.end_headers()
            return
        m = OLD_BOARD.match(path)
        if m:
            rest = (m.group(2) or "").lower()
            to = "/courses" if not m.group(1) else f"/ratings{rest}" if m.group(1).lower() == "ratings" else f"/courses/{m.group(1)}/leaderboard{rest}"
            query = self.path.partition("?")[2]
            self.send_response(301)
            self.send_header("Location", to + (f"?{query}" if query else ""))
            self.end_headers()
            return
        m = NO_ASSIST.match(path)
        if m and int(m.group(1)) in without_assist():
            return self.send_error(404)
        if PAGES.match(path) or PROFILE.match(path):
            self.path = "/index.html"
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # always your newest edits
        super().end_headers()


print(f"Previewing {ROOT} at http://localhost:{PORT}  (Ctrl+C to stop)")
print(f"Course importer: /make-course, with the engine from {GAME}" if GAME else "Course importer: /make-course, with ballkour.com's engine")
# 127.0.0.1: only this computer, so nobody else on the same network can browse the folder
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
