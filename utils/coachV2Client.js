// utils/coachV2Client.js — feat/coach-v2-rollout: coach chat v2 only for an app that can show it.
// The flag (coachChatV2) says the account may have it; the app says it can show it, in the header every resume call
// already carries: X-Resume-Client: coach-v3, coach-v4, coach-sort, coach-chat-v2. The token comes from the app's JS,
// so an over-the-air update that brings the v2 UI brings the token with it (a store version number would not: an
// eas update keeps the old native version). No token (1.3.6, 1.3.7, any app before the v2 UI): the old coach, the
// old voice, no resume-standard refusals, coachChatV2 reported off to that app.
//   v2Client(req)          → true when the app says coach-chat-v2
//   coachV2For(req, user)  → the flag on for this user AND the app says coach-chat-v2
//   agentClient(req, role) → the coach agent (coachAgent) may answer this app: admins always (today's behaviour, also
//                            on older apps), everyone else only from an app that says coach-chat-v2. Without it the
//                            student keeps the pre-agent coach even when coachAgent is on for students.
'use strict';

const V2_CLIENT = 'coach-chat-v2';
const tokens = (req) => String((req && typeof req.get === 'function' && req.get('x-resume-client')) || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
const v2Client = (req) => tokens(req).includes(V2_CLIENT);
function coachV2For(req, user) {
  if (!v2Client(req)) return false;
  return require('../config/featureFlags').isEnabled('coachChatV2', user);
}

const agentClient = (req, role) => role === 'admin' || v2Client(req);

module.exports = { V2_CLIENT, v2Client, coachV2For, agentClient };
