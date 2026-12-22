// utils/openaiClient.js — one way to build an OpenAI client for the resume services (owner, 22 Dec): a short timeout
// and at most 1 retry in total, so a slow or failing AI answers within seconds and the student carries on by hand.
//   openaiClient({ retries }) → new OpenAI({ apiKey, timeout, maxRetries: retries })
//     retries: 1 (default) lets the SDK retry once; a service that retries by itself passes 0, so it is still 1 in total
//   OPENAI_TIMEOUT_MS: the timeout per attempt (default 15000), read when the client is made
// The key is read by name from the environment, never logged or sent anywhere else.
'use strict';

const DEFAULT_TIMEOUT_MS = 15000;
function timeoutMs() {
  const n = Number(process.env.OPENAI_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 1000 && n <= 120000 ? Math.round(n) : DEFAULT_TIMEOUT_MS;
}
function openaiClient({ retries = 1 } = {}) {
  const OpenAI = require('openai');
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: timeoutMs(), maxRetries: retries > 0 ? 1 : 0 });
}

module.exports = { openaiClient, timeoutMs, DEFAULT_TIMEOUT_MS };
