#!/usr/bin/env python3
"""Rebuild locales/en.json (Weblate's source file) from the English text in the site's pages.

Run from the website folder after changing any English text:
    python3 tools/extract-en.py              # reads index.html, 404.html and editor/index.html
    python3 tools/extract-en.py page.html    # or other files
    python3 tools/extract-en.py --check      # only says whether locales/en.json is up to date (for the checks)
"""
import difflib
import html
import json
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parent.parent
check = "--check" in sys.argv[1:]
sources = [pathlib.Path(a) for a in sys.argv[1:] if a != "--check"] or [root / "index.html", root / "404.html", root / "editor" / "index.html"]
strings = {}


def add(key, value):
    value = re.sub(r"\s+", " ", value).strip()
    if key in strings and strings[key] != value:
        sys.exit(f"Key {key!r} has two different English texts:\n  {strings[key]!r}\n  {value!r}")
    strings.setdefault(key, value)


for src in sources:
    if not src.exists():
        continue
    text = src.read_text(encoding="utf-8")
    # Plain text: <tag data-i18n="key">Text</tag>
    for m in re.finditer(r'<(\w+)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>(.*?)</\1>', text, re.S):
        add(m.group(2), html.unescape(re.sub(r"<[^>]+>", "", m.group(3))))
    # Text with <b>/<code>: <tag data-i18n-html="key">Text <b>bold</b></tag>
    for m in re.finditer(r'<(\w+)\b[^>]*\bdata-i18n-html="([^"]+)"[^>]*>(.*?)</\1>', text, re.S):
        add(m.group(2), m.group(3))
    # Attributes: data-i18n-aria="key" aria-label="...", data-i18n-alt="key" alt="..." and
    # data-i18n-placeholder="key" placeholder="..."
    for m in re.finditer(r"<[^>]*>", text):
        tag = m.group(0)
        for kind, attr in (("aria", "aria-label"), ("alt", "alt"), ("placeholder", "placeholder")):
            k = re.search(rf'\bdata-i18n-{kind}="([^"]+)"', tag)
            v = re.search(rf'\s{attr}="([^"]*)"', tag)
            if k and v:
                add(k.group(1), html.unescape(v.group(1)))
    # Strings the script builds
    dyn = re.search(r'<script type="application/json" id="i18n-dynamic">(.*?)</script>', text, re.S)
    if dyn:
        for k, v in json.loads(dyn.group(1)).items():
            add(k, v)

out = root / "locales" / "en.json"
text = json.dumps(strings, ensure_ascii=False, indent=2) + "\n"
if check:
    now = out.read_text(encoding="utf-8") if out.exists() else ""
    if now != text:
        print("locales/en.json is out of date. Run 'python3 tools/extract-en.py' and commit it. What changes:")
        sys.stdout.writelines(difflib.unified_diff(now.splitlines(True), text.splitlines(True), "locales/en.json", "from the pages"))
        sys.exit(1)
    print(f"locales/en.json is up to date ({len(strings)} strings)")
    sys.exit(0)
out.parent.mkdir(exist_ok=True)
out.write_text(text, encoding="utf-8")
print(f"Wrote {len(strings)} strings to {out}")
