// utils/openaiClient.js — one way to build an OpenAI client for the resume services (owner, 22 Dec): a short timeout
// and at most 1 retry in total, so a slow or failing AI answers within seconds and the student carries on by hand.
//   openaiClient({ retries }) → new OpenAI({ apiKey, timeout, maxRetries: retries })
//     retries: 1 (default) lets the SDK retry once; a service that retries by itself passes 0, so it is still 1 in total
//   OPENAI_TIMEOUT_MS: the timeout per attempt (default 15000), read when the client is made
//   openaiClient({ retries, long: true }): the long answers (resumeIntelligence, resumeTailor): OPENAI_TIMEOUT_LONG_MS
//     (default 30000), still at most 1 retry (owner, 22 Dec)
// The key is read by name from the environment, never logged or sent anywhere else.
'use strict';

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_LONG_TIMEOUT_MS = 30000;
const ms = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 1000 && n <= 120000 ? Math.round(n) : fallback;
};
const timeoutMs = () => ms('OPENAI_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
const longTimeoutMs = () => ms('OPENAI_TIMEOUT_LONG_MS', DEFAULT_LONG_TIMEOUT_MS);
function openaiClient({ retries = 1, long = false } = {}) {
  const OpenAI = require('openai');
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: long ? longTimeoutMs() : timeoutMs(), maxRetries: retries > 0 ? 1 : 0 });
}

module.exports = { openaiClient, timeoutMs, longTimeoutMs, DEFAULT_TIMEOUT_MS, DEFAULT_LONG_TIMEOUT_MS };
