// fix/expo-owner-tdc007: on 27 Dec 2026 the owner moved Expo project d14cdf3a from aqkhan621 to tdc007.
// Expo's error details may name it either way; both must map to the same project.
//   node tests/expo-owner/run.js
const EP = require("../../utils/expoProjects");
let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) pass++; else fail++; console.log(`${cond ? "ok  " : "FAIL"} ${name}`); };
const B = "d14cdf3a-2494-4d4f-bee0-90f862bf3389";
check("@tdc007/tdc → d14cdf3a", EP.projectFromExperience("@tdc007/tdc") === B);
check("the old name @aqkhan621/tdc → d14cdf3a", EP.projectFromExperience("@aqkhan621/tdc") === B);
check("any case", EP.projectFromExperience("@TDC007/TDC") === B);
check("the old test project still known", EP.projectFromExperience("@aqkhan622/Testting") === "112506b0-7553-4a1b-afeb-6a37019cc15f");
check("someone else's project: unknown", EP.projectFromExperience("@someone/else") === null);
check("the project id itself", EP.projectFromExperience(B) === B);
check("the project is listed once", EP.PROJECTS.filter((p) => p.id === B).length === 1 && EP.PROJECTS.find((p) => p.id === B).name === "@tdc007/tdc");
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
