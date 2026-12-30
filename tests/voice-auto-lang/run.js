// Batch 3 (coachChatV2): one mic, the language detected on the server.
//   POST /resume/ai/transcribe with no lang and coachChatV2 on → { text, language: en|roman_ur|ur|sd, confident }
//   1. English, Roman Urdu speech, Urdu, Sindhi (by its own letters) each get the right language
//   2. Hindi letters (Devanagari) back → asked again as Urdu; still Hindi → converted, not confident
//   3. empty / noisy audio → text "" (silence words, a high no-speech score), shaky audio → not confident
//   4. flag off, or a language sent (an older app): exactly the old behaviour (no detection, old fields only)
//   5. nothing kept, the text never logged
// Fake model answers only (no network, no key).
//   node tests/voice-auto-lang/run.js [serverDir]
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-only-not-a-key";
delete process.env.OPENAI_TRANSCRIBE_MODEL;
const h = require("../hiring-fixes/harness")(process.argv[2], { extraRoutes: [["/api/resume/ai", "./routes/resumeCoach.routes"]], models: ["Resume", "ResumeCoachSession", "AiDayUsage", "ResumeSpellCache", "University", "ProfessionalProfile"] });
const { check, oid, user, token, fake, coll, reqS } = h;
const call = (method, url, o = {}) => h.call(method, url, { ...o, headers: { "x-resume-client": "coach-v3, coach-v4, coach-sort, coach-chat-v2", ...(o.headers || {}) } });
const V = reqS("./utils/voiceScript");
const DEVA = /[\u0900-\u097F]/;

// the fake model: answers[] in order (one per call), each { text, language, segments } or an Error
let answers = [];
const calls = [];
const seg = (noSpeech = 0.02, logprob = -0.25) => [{ no_speech_prob: noSpeech, avg_logprob: logprob }];
reqS("./services/resumeCoach")._setClient({
  audio: { transcriptions: { create: async (params, opts) => {
    calls.push({ language: params.language, prompt: params.prompt, format: params.response_format, model: params.model, size: params.file && params.file.size, opts });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (a instanceof Error) throw a;
    return a;
  } } },
  chat: { completions: { create: async () => ({ choices: [{ message: { content: "{}" } }] }) } },
});

const P = oid();
fake.seed(coll("User"), [user(P, "student", "Hamza Example", { phone: "0300 0000000", city: "Karachi" })]);
const T = token(P, "student");
const upload = (fields, bytes = 300) => {
  const b = "----tdc" + Math.random().toString(16).slice(2);
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  const raw = Buffer.concat([...parts, Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="answer.m4a"\r\nContent-Type: audio/m4a\r\n\r\n`), Buffer.alloc(bytes, 7), Buffer.from(`\r\n--${b}--\r\n`)]);
  return call("POST", "/api/resume/ai/transcribe", { tok: T, raw, headers: { "content-type": `multipart/form-data; boundary=${b}` } });
};
const said = async (answer, fields = { seconds: 5 }) => { answers = Array.isArray(answer) ? answer : [answer]; const n = calls.length; const r = await upload(fields); return { r, d: r.json && r.json.data, made: calls.slice(n) }; };
const logged = [];
const keepLogs = () => { const was = {}; for (const k of ["log", "warn", "error", "info"]) { const o = console[k]; was[k] = o; console[k] = (...a) => { logged.push(a.map(String).join(" ")); if (process.env.DBG) o(...a); }; } return () => Object.assign(console, was); };

(async () => {
  const server = h.start();
  for (const f of ["RESUME_V2", "RESUME_SPEAK", "RESUME_COACH", "RESUME_COACH_V3", "COACH_AGENT", "COACH_CHAT_V2"]) process.env["FLAG_" + f] = "on";
  process.env.RATE_LIMIT_TRANSCRIBE_DAY_MAX = "100";
  let x; let r;

  console.log("-- 1. the language, detected (no language sent)");
  x = await said({ text: "I organised the career fair for my department.", language: "english", segments: seg() });
  check("English: { text, language: en, confident: true }", x.r.status === 200 && x.d.text === "I organised the career fair for my department." && x.d.language === "en" && x.d.confident === true, JSON.stringify(x.d));
  check("…one call, no language and no prompt sent (the model detects), verbose_json for the scores", x.made.length === 1 && x.made[0].language === undefined && x.made[0].prompt === undefined && x.made[0].format === "verbose_json", JSON.stringify(x.made));
  check("…20 s timeout, no retry", x.made[0].opts.timeout === 20000 && x.made[0].opts.maxRetries === 0);
  x = await said({ text: "class mein presentation mai hi deti hoon", language: "english", segments: seg() });
  check("Roman Urdu speech (Latin letters): language roman_ur, confident", x.d.language === "roman_ur" && x.d.confident === true && x.d.text === "class mein presentation mai hi deti hoon", JSON.stringify(x.d));
  x = await said({ text: "کلاس میں پریزنٹیشن میں ہی دیتی ہوں", language: "urdu", segments: seg() });
  check("Urdu: language ur, the Urdu letters as they are, confident", x.d.language === "ur" && x.d.text === "کلاس میں پریزنٹیشن میں ہی دیتی ہوں" && x.d.confident === true && x.made.length === 1, JSON.stringify(x.d));
  x = await said({ text: "سڀني کي مان ئي سمجهائيندو آهيان", language: "sindhi", segments: seg() });
  check("Sindhi (its own letters ڀ ڪ): language sd, confident", x.d.language === "sd" && x.d.confident === true, JSON.stringify(x.d));
  x = await said({ text: "مان ڪلاس ۾ پريزنٽيشن ڏيندي آهيان", language: "urdu", segments: seg() });
  check("Sindhi letters with the model saying \"urdu\": still sd (the letters decide)", x.d.language === "sd", JSON.stringify(x.d));
  check("…the old field lang is still there (en / ur / sd; roman_ur → en)", x.d.lang === "sd");

  console.log("-- 2. Hindi letters back");
  x = await said([{ text: "मैं ही क्लास में प्रेजेंटेशन देती हूं", language: "hindi", segments: seg() }, { text: "میں ہی کلاس میں پریزنٹیشن دیتی ہوں", language: "urdu", segments: seg() }]);
  check("Hindi letters → asked again as Urdu (language ur + the Urdu prompt)", x.made.length === 2 && x.made[1].language === "ur" && x.made[1].prompt === V.PROMPTS.ur, JSON.stringify(x.made));
  check("…the Urdu answer is used: language ur, no Hindi letters, confident", x.d.text === "میں ہی کلاس میں پریزنٹیشن دیتی ہوں" && x.d.language === "ur" && x.d.confident === true, JSON.stringify(x.d));
  x = await said([{ text: "मेरा नाम हमज़ा है", language: "hindi", segments: seg() }, { text: "मेरा नाम हमज़ा है", language: "hindi", segments: seg() }]);
  check("still Hindi letters the second time → converted to Urdu letters, not confident (check this)", !DEVA.test(x.d.text) && x.d.text === "میرا نام ہمزا ہے" && x.d.language === "ur" && x.d.confident === false, JSON.stringify(x.d));
  x = await said([{ text: "मैंने वेबसाइट बनाई", language: "hindi", segments: seg() }, Object.assign(new Error("timeout"), { name: "APIConnectionTimeoutError" })]);
  check("the second ask fails → the first answer converted, not confident (never Hindi letters to the student)", x.r.status === 200 && !DEVA.test(x.d.text) && x.d.language === "ur" && x.d.confident === false, JSON.stringify(x.d));
  x = await said([{ text: "main ne website banai", language: "hindi", segments: seg() }, { text: "میں نے ویب سائٹ بنائی", language: "urdu", segments: seg() }]);
  check("the model said \"hindi\" with Latin letters → asked again as Urdu too", x.made.length === 2 && x.d.language === "ur", JSON.stringify(x.d));

  console.log("-- 3. empty or noisy audio");
  x = await said({ text: "", language: "english", segments: [] });
  check("nothing heard → text \"\", language null, not confident", x.r.status === 200 && x.d.text === "" && x.d.language === null && x.d.confident === false, JSON.stringify(x.d));
  x = await said({ text: "Thank you.", language: "english", segments: seg(0.7, -0.9) });
  check("noise the model wrote as \"Thank you.\" → nothing heard", x.d.text === "", JSON.stringify(x.d));
  x = await said({ text: "شکریہ", language: "urdu", segments: seg(0.4, -0.8) });
  check("…and as \"شکریہ\" → nothing heard", x.d.text === "", JSON.stringify(x.d));
  x = await said({ text: "the society event had 200 people", language: "english", segments: seg(0.8, -0.4) });
  check("a high no-speech score → nothing heard", x.d.text === "", JSON.stringify(x.d));
  x = await said({ text: "i managed the society stall", language: "english", segments: seg(0.45, -1.3) });
  check("noisy but words → the words, not confident (check this)", x.d.text === "i managed the society stall" && x.d.confident === false, JSON.stringify(x.d));
  x = await said({ text: "ok", language: "english", segments: seg() });
  check("a clear \"ok\" (low no-speech score) is a real answer: kept, not confident (one word)", x.d.text === "ok" && x.d.confident === false, JSON.stringify(x.d));
  x = await said({ text: "ok", language: "english", segments: seg(0.3, -0.6) });
  check("…a faint \"ok\" (no-speech 0.3) → nothing heard", x.d.text === "", JSON.stringify(x.d));
  x = await said({ text: "Kotlin", language: "english", segments: seg() });
  check("one real word → kept, not confident", x.d.text === "Kotlin" && x.d.confident === false, JSON.stringify(x.d));
  x = await said({ text: "من در کلاس ارائه می دهم", language: "persian", segments: seg() });
  check("a language we don't coach in (Persian) → kept, not confident", x.d.text.length > 0 && x.d.confident === false, JSON.stringify(x.d));
  const n0 = calls.length;
  const b = "----tdc" + Math.random().toString(16).slice(2);
  const r0 = await call("POST", "/api/resume/ai/transcribe", { tok: T, raw: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="seconds"\r\n\r\n3\r\n--${b}--\r\n`), headers: { "content-type": `multipart/form-data; boundary=${b}` } });
  check("no audio file → 400 NO_AUDIO, the model never called", r0.status === 400 && r0.json.code === "NO_AUDIO" && calls.length === n0, JSON.stringify(r0.json));
  process.env.OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
  x = await said({ text: "I led the coding club." });
  check("a newer model (no verbose_json): plain json, the language from the letters", x.made[0].format === undefined && x.d.language === "en" && x.d.confident === true, JSON.stringify({ m: x.made, d: x.d }));
  delete process.env.OPENAI_TRANSCRIBE_MODEL;

  console.log("-- 4. the old behaviour");
  x = await said({ text: "میں نے ایک ویب سائٹ بنائی", language: "urdu", segments: seg() }, { seconds: 5, lang: "ur" });
  check("flag on but a language sent (an app before this): the old call (language + prompt), old fields only", x.made.length === 1 && x.made[0].language === "ur" && x.made[0].prompt === V.PROMPTS.ur && x.made[0].format === undefined && x.d.lang === "ur" && !("confident" in x.d) && !("language" in x.d), JSON.stringify({ m: x.made, d: x.d }));
  delete process.env.FLAG_COACH_CHAT_V2;
  x = await said({ text: "मेरा नाम", language: "hindi", segments: seg() });
  check("flag off, no language: as before (one call, no language, no prompt, no verbose_json, the text as heard)", x.made.length === 1 && x.made[0].language === undefined && x.made[0].prompt === undefined && x.made[0].format === undefined && x.d.text === "मेरा नाम" && !("confident" in x.d), JSON.stringify({ m: x.made, d: x.d }));
  x = await said({ text: "मेरा नाम हमज़ा है" }, { seconds: 5, lang: "ur" });
  check("flag off, ur: the old Hindi-letter safety net", x.d.text === "میرا نام ہمزا ہے" && x.d.converted === true, JSON.stringify(x.d));
  r = await upload({ seconds: 5, lang: "hi" });
  check("flag off: lang \"hi\" still 400 BAD_LANG", r.status === 400 && r.json.code === "BAD_LANG");
  process.env.FLAG_COACH_CHAT_V2 = "on";
  r = await upload({ seconds: 5, lang: "hi" });
  check("flag on: lang \"hi\" still 400 BAD_LANG (never Hindi)", r.status === 400 && r.json.code === "BAD_LANG");
  r = await upload({ seconds: 75 });
  check("flag on: over 60 s → 413", r.status === 413);

  console.log("-- 5. nothing kept");
  const restore = keepLogs();
  await said({ text: "میں نے ایک خفیہ پروجیکٹ بنایا", language: "urdu", segments: seg() });
  await said(Object.assign(new Error("upstream said: خفیہ"), { name: "APIConnectionTimeoutError" }));
  restore();
  check("the model down → 503 and the logs never hold the text (error name only)", !logged.some((l) => l.includes("خفیہ")) && logged.some((l) => /\[resume-voice\] failed=1 type=APIConnectionTimeoutError/.test(l)), JSON.stringify(logged));
  const all = JSON.stringify([coll("Resume"), coll("ResumeCoachSession"), coll("AiDayUsage")].map((c) => (c && c.docs) || []));
  check("no collection holds the heard text", !all.includes("خفیہ"));
  check("the audio was only in memory (the model got the bytes)", calls.every((c) => c.size > 0));

  const expected = h.responses.filter((y) => y.status === 503 && /"code":"AI_UNAVAILABLE"/.test(y.text));
  check("the only 5xx reply is the expected \"model down\" 503", expected.length === 1 && h.responses.filter((y) => y.status >= 500).length === 1);
  for (const y of expected) h.responses.splice(h.responses.indexOf(y), 1);
  h.finish(server);
})().catch((e) => { console.error(e); process.exit(1); });
