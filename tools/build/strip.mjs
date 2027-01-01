#!/usr/bin/env node
/* Takes the comments and the indentation out of the pages' scripts and styles, right before a deploy, so visitors
   don't download the notes meant for whoever reads the code: about a quarter of the home page. The code itself, its
   names, and every text on the page stay as they are, and nothing in the repo changes but the copy being deployed.

       cd tools/build && npm ci --ignore-scripts && cd ../..
       node tools/build/strip.mjs            (changes the files where they are: .github/workflows/deploy.yml runs it)
       node tools/build/strip.mjs /tmp/out   (writes them there instead, to look at)

   esbuild does it, the same tool wrangler puts the Worker together with, only leaving out white space and comments. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { transform } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : ROOT;
const PAGES = ["index.html", "404.html"];
// The page's own scripts. course-maker/overpy.js is OverPy's, and stays as it comes.
const SCRIPTS = ["course-maker/import.js", "course-maker/premade.js", "course-maker/compile-worker.js", "course-maker/course-log.js"];

const strip = async (code, loader, where) => {
  const { code: out, warnings } = await transform(code, { loader, minifyWhitespace: true, legalComments: "none", charset: "utf8", target: "esnext", sourcefile: where });
  for (const w of warnings) console.warn(`${where}: ${w.text}`);
  return out.trim();
};
async function page(html, where) {
  let out = "", at = 0;
  // Each <script> and <style> with its text, and each HTML comment outside them
  for (const m of html.matchAll(/<!--[\s\S]*?-->\n?|<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    out += html.slice(at, m.index);
    at = m.index + m[0].length;
    if (!m[1]) continue;
    const [all, tag, attrs, text] = m;
    // JSON (the translations, and what search engines read) and a script that's a file of its own stay as they are
    out += !text.trim() || /\btype="application\//.test(attrs) ? all : `<${tag}${attrs}>${await strip(text, tag === "style" ? "css" : "js", where)}</${tag}>`;
  }
  return out + html.slice(at);
}

let before = 0, after = 0;
const size = (s) => zlib.gzipSync(s).length;
for (const file of [...PAGES, ...SCRIPTS]) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const next = file.endsWith(".html") ? await page(text, file) : (await strip(text, "js", file)) + "\n";
  // The page's parts are all still there
  if (file.endsWith(".html") && (next.match(/<(script|style)\b/g) || []).length !== (text.match(/<(script|style)\b/g) || []).length) throw new Error(`${file}: a script or style went missing`);
  fs.mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true });
  fs.writeFileSync(path.join(OUT, file), next);
  before += size(text);
  after += size(next);
  console.log(`${file}: ${Math.round(size(text) / 1024)} KB → ${Math.round(size(next) / 1024)} KB (compressed)`);
}
console.log(`In all: ${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB`);
