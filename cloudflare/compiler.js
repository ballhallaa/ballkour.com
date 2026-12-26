// Which compiler the site has: a fingerprint of editor/'s scripts, for finding the courses' premade codes made with the
// same one (see "Codes made ahead" in worker.js). The deploy fills it in (node tools/course-codes.mjs --stamp). Left
// empty here, so a copy without it never looks for one, and compiles in the browser.
export const COMPILER = "";
