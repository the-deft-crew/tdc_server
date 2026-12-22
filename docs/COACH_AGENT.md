# Coach agent (flag `coachAgent`)

This is the AI coach that edits the resume by calling tools. It is off for students and on for admins while Railway has no value for `FLAG_COACH_AGENT`. When the flag is off, the app shows the current coach, unchanged.

## Settings (names only)

| Setting | Default | What it does |
|---|---|---|
| `OPENAI_MODEL_COACH_AGENT` | gpt-4o-mini | The agent model. |
| `OPENAI_MODEL_COACH_AGENT_STRONG` | gpt-4o | The escalation model. It is used only for voice or Urdu / Sindhi / Roman Urdu input, a mini turn with 3+ changes, a rejected tool call, or a mini reply that breaks the rules. |
| `RATE_LIMIT_COACH_AGENT_DAY_MAX` | 25 | Typed or spoken turns per student per day. Button taps are free. |
| `COACH_AGENT_TIMEOUT_MS` | 20000 | The time limit for one whole turn. |

Logs hold counts and reason names only, never the student's text.

## One turn

1. The app sends `{ text, input }`.
2. Voice fillers are removed (umm, uh, matlab, yaani, "like,").
3. A message that is not in English is translated (mini, JSON). The agent gets both the original and the English.
4. The model sees, in this order:
   - the fixed system prompt and the tool schemas (always the same, so the provider's prompt cache serves them)
   - the compact resume (refs p1/w1/e1…, trimmed bullets, contact as set or missing)
   - the working entry
   - a running summary of older turns
   - the last 8 messages
5. Each tool call is validated, then applied to a copy of the resume:
   - English only
   - facts: no number, name, tool, link, result or year the student didn't say
   - proper capitals for names
   - 1–4 bullets, each starting with an action verb, no first person
   - a grade only when given
   - an add that matches an existing entry updates it instead
   - deleting 2+ entries, or everything, asks for a confirm with buttons
   - an unclear job or project gets two buttons, and the draft is saved where the student taps
6. The resume is saved once, through the English guard. The session keeps the messages, the undo steps (last 10 turns), the working entry and any pending question.

If the AI is down or the turn times out, nothing is saved. After two failures in a row, the app offers the guided coach.

## Requirement C: where the old coach saves by "current step", none of which agent mode runs

All in `services/resumeChat.js` and `services/resumeClassify.js` unless named:

1. `sayTurn`: `sortable(st)` classifies only in some phases (`SORT_PHASES`). Otherwise the answer goes to `handleAnswer` and is saved into `st.topic` / `st.entryId`. This caused the Urdu experience answer being saved into Projects.
2. `classify({ topic })`: the asked topic wins:
   - a mixed answer keeps the part that matches the question
   - when the AI agrees with the topic, the answer stays there
   - education stays education when asked
   - a skills list at the skills question stays skills
3. `cls.mainText` is picked by `sectionOfTopic(st.topic)`.
4. The fresher "experience" topic defaults the answer to projects.
5. `handleAnswer` branches by phase:
   - contact
   - target role
   - education (study / degree / years / grade)
   - `entryAnswer` / `followUp` (lines added to `st.entryId`)
   - `summary_facts`
6. The ALT topic defaults to projects.
7. `detour` (off-plan) is used only when the answer is off the plan.
8. `quickSave` / `saveParts` save by the classifier's section, but they are reached through the topic-biased `classify`.
9. `keep()` saves into the pending suggestion's entry.
10. Voice has no path of its own: the transcript goes through the same `sayTurn`.
11. The builder's StoryPrompt / HoldToTalk saves into the builder entry it was opened from. This is by design (builder, not chat).

The agent (`services/coachAgent/`) never loads `resumeChat`, `resumeClassify` or `resumeChatV3`, and has no step or topic. `tests/coach-agent` checks this. In the app, AgentChat calls only `/resume/ai/agent/*`.

## Endpoints (`/api/resume/ai`)

- `GET /agent/:resumeId` returns messages, buttons, working entry, resume and V4 score.
- `POST /agent/:resumeId` takes one of:
  - `{ text, input }`: one AI turn
  - `{ choice: { id, value } }`: a tap on the job / project buttons or the delete confirm (no AI)
  - `{ skill }`: a skill chip (no AI)
- `POST /agent/:resumeId/undo` takes `{ turn, force? }` and restores that turn. It answers 409 `CHANGED` if the entries were edited since.
- `POST /agent/:resumeId/edit` takes `{ field, entryId, title?, bullets? }`: the student's own edit from the changes card.

## Tests and eval

- `node tests/coach-agent/run.js`: a scripted fake model, no network.
- `railway run node evals/coach-agent/run.js --model=gpt-4o-mini`
- `railway run node evals/coach-agent/run.js --model=gpt-4o`

The eval needs no database: it uses fixtures only and reads `OPENAI_API_KEY` from the environment without printing it. It runs 53 conversations and prints:

- the pass rate per group
- the hard-rule pass rate
- tokens and cost per turn

Options: `--judge` adds the LLM rubric, `--only=` picks cases, `--verbose` prints each turn, `--dry` runs with no network.
