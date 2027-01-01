// Which compiler the site has: a fingerprint of course-maker/'s scripts, for finding the courses' premade codes made with the
// same one (see "Codes made ahead" in worker.js). The deploy fills it in (node tools/course-codes.mjs --stamp). Left
// empty here, so a copy without it never looks for one, and compiles in the browser.
export const COMPILER = "";
// The same for course-maker/premade.js alone, which puts the settings in a premade code: it has to be the one the code was
// made for, or else the page could read it wrong
export const PREMADE = "";
