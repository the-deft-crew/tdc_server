// fix/resume-creation-limit: the model's last check (models/Resume.js pre-save) built the "limit reached" error and
// never threw it. It now throws, on the same rule as the routes (routes/resume.routes.js checkResumeLimit): at most 2
// resumes at a time, counted live (deleting one frees a place). The routes still answer first; this only catches a
// path that skips them (a script, a new route).
//   1. a 3rd resume for a user with 2 → RESUME_CREATION_LIMIT_REACHED (403), nothing saved
//   2. after deleting one, a new one saves; another user is not affected; editing an existing resume is not affected
//   3. the routes' answer is unchanged: POST /api/resume with 2 → 403 RESUME_CREATION_LIMIT_REACHED
//   node tests/resume-creation-limit/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume", "./routes/resume.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "ResumeCreationLock", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS, call } = h;

const A = oid(); const B = oid();
fake.seed(coll("User"), [user(A, "student", "Amna Example"), user(B, "student", "Bilal Example")]);

(async () => {
  const server = h.start();
  const Resume = reqS("./models/Resume");
  const doc = (u, n) => new Resume({ user: u, personalInfo: { firstName: "Amna", lastName: `Example ${n}`, email: "amna@example.org" }, settings: { track: "fresher" } });
  const count = (u) => Resume.countDocuments({ user: u });

  const first = doc(A, 1); await first.save();
  const second = doc(A, 2); await second.save();
  check("the first two save", (await count(A)) === 2);
  let err = null;
  try { await doc(A, 3).save(); } catch (e) { err = e; }
  check("a 3rd → the error is thrown: RESUME_CREATION_LIMIT_REACHED, 403", !!err && err.code === "RESUME_CREATION_LIMIT_REACHED" && err.status === 403, err ? `${err.code} ${err.status}` : "no error");
  check("nothing saved", (await count(A)) === 2);

  second.set("personalInfo.title", "Marketing intern");
  let editErr = null;
  try { await second.save(); } catch (e) { editErr = e; }
  check("editing an existing resume with 2 is not blocked", !editErr && (await Resume.findById(second._id).lean()).personalInfo.title === "Marketing intern", editErr && editErr.code);

  await Resume.deleteOne({ _id: first._id });
  let again = null;
  try { await doc(A, 4).save(); } catch (e) { again = e; }
  check("after deleting one, a new one saves (counted live, as the routes count)", !again && (await count(A)) === 2, again && again.code);

  let other = null;
  try { await doc(B, 1).save(); } catch (e) { other = e; }
  check("another user is not affected", !other && (await count(B)) === 1);

  const r = await call("POST", "/api/resume", { tok: token(A, "student"), body: { personalInfo: { firstName: "Amna", lastName: "Example" } } });
  check("the route still answers first: POST with 2 → 403 RESUME_CREATION_LIMIT_REACHED", r.status === 403 && r.json && r.json.code === "RESUME_CREATION_LIMIT_REACHED", `${r.status} ${r.json && r.json.code}`);
  h.finish(server);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
