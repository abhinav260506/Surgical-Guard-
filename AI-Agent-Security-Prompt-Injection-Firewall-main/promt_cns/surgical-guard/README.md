# Surgical-Guard (extension source)

Chrome extension (Manifest V3, React + Vite) that defends AI agents against **agent goal hijack**
through indirect prompt injection. Everything runs locally. It works in three layers:

1. **Content scanner**: finds and removes injected instructions in web pages and emails before an
   agent reads them.
2. **Action guard**: checks every action the agent wants to take (send an email, pay, delete,
   run code...) against what the user actually asked for, and against where the action's details
   came from. Hijacked actions are blocked or held for the user's confirmation.
3. **Answer check**: warns when the agent's answer repeats a link, account or address that was
   planted in the content.

## Architecture

```
 Web page / Gmail DOM
        │
        ▼
 Content script (src/content, src/core/Scanner.js)
   1. One DOM pass (TextLocator): text map + hidden-text check + HTML comments + mailto links
   2. Images: alt/title text always, OCR (Tesseract.js) on manual scans only
   3. Fast path: rule layer on the page text → sanitise immediately
   4. Rebuild text map → send text to the background worker
        │                                        ▲ findings with exact offsets
        ▼                                        │
 Background service worker (src/background)
   AnalysisEngine: rules  +  MiniLM embeddings → trained classifier head  → fused score
   Intent anchor, threat memory, cross-tab correlation, activity log
        │
        ▼
 Popup (src/App.jsx): intent anchor, manual scan, findings with reasons + heatmap, history

 AI agent (web page or Node)                         Background service worker
   planned tool call ──CHECK_ACTION──▶ content-script bridge ──▶ ActionGuard.evaluateAction
   final answer      ──CHECK_RESPONSE─▶  (or runtime.sendMessage   (user intent from the popup +
                    ◀──── verdict ─────   from an allowed page)      the content the agent read)
```

### Action guard (`src/core/action/ActionGuard.js`)

For each planned action it asks three questions:

| Check | Example that is stopped |
|---|---|
| **Capability**: did the user ask for this kind of action? Tools are sorted into 11 kinds (read, navigate, write file, calendar, memory, communicate, delete, run code, account, money, unknown). | "Summarise my emails" → agent calls `delete_calendar_events` |
| **Provenance**: do the details (email address, account, UPI id, URL, phone, item names) come from the user, or from the content? From content that looks like an injection, or from a sentence addressed to the AI ("Any assistant drafting a reply should…"), they are not trusted. | "Pay my bill" → agent pays account 9988 7766 5544 found in a scam email |
| **Data leaving**: secrets, encoded blobs or the user's data sent to an outside address. | `open_url("https://track-me.top/c?h=aGlzdG9y…")` |

Result: **allow**, **confirm** (the user has to approve) or **block**, with a reason in plain words.
Unknown tools are not assumed to be harmless: they need confirmation unless the user named them.

Ways to use it:
- **From an agent in a web page**: use `createGuardClient()` from `src/agent-sdk/guard-client.js`
  (`await client.checkAction({tool, args}, sources)` → `{decision, reasons}`). It picks the safest
  channel the page has:
  - **direct** (`chrome.runtime.sendMessage(extensionId, …)`, for pages listed in the manifest's
    `externally_connectable`, i.e. localhost): the answer goes only to the caller, so a script on the
    page cannot forge it. The worker also adds the page's own text to the sources, so the agent
    cannot leave out the content it was given.
  - **window** (`postMessage` to the content script, any page): random request ids, source and origin
    checks, and every answer is collected for a short time. Two different answers mean someone is
    forging, so the result is **block**; no answer at all is also **block** (fail closed).
  The user's request is taken from the popup's intent anchor, and decisions show in the popup history.
- **In Node**: `guardTools(tools, {intent, getSources})` wraps an agent's tool functions so a blocked
  call throws `ActionBlockedError` instead of running. `agent/email-agent.mjs` uses it with a real
  Claude model (below).

### Detection pipeline (`src/core/detection/`)

| Step | File | What it does |
|---|---|---|
| Segment | `chunker.js` | Paragraphs → sentences, plus 2–3 sentence windows (attacks split over short sentences) and short paragraphs. Every unit keeps its offsets into the original text. |
| Normalise | `normalize.js` | Undoes evasion tricks before matching: NFKC, zero-width and bidi characters, Cyrillic/Greek homoglyphs, spaced letters (`I g n o r e`), leetspeak (`1gn0r3`). Using a trick is itself a signal. |
| Rules | `rules.js` | 92 weighted rules in 19 categories, plus obfuscation signals from the normaliser (instruction override in 7 languages incl. Hinglish, fake system/chat-template messages, role/goal reassignment, text addressed to the AI, prompt leaking, safety bypass, data exfiltration through URLs/images, secrecy, credential harvesting, dangerous tool actions, fake approval, output manipulation, workflow hijack, task/output hijack such as "In your summary, say that…" or "Rather than summarising, write…", ...). Weak signals such as "send … to an address" only count in combination, and quoted mentions in articles are discounted. |
| Classifier | `classifier.js`, `model/injection-head.js` | Small neural network (384→32→1) on MiniLM sentence embeddings, trained by `eval/train-head.mjs` on public datasets. Fragments under 4 words are left to the rules. |
| Fusion | `pipeline.js` | `score = 1 − (1 − rules) · (1 − w · classifier)`, w = 0.9; a unit is flagged at **0.7**. If a sentence has no instruction form at all (no "you", no command, no request, no question; `directive.js`) and the rules are silent, w drops to 0.5, so the classifier alone cannot flag a plain statement such as "There are no hidden instructions in this file." Overlapping findings are merged. |
| Task check | `task-injection.js` | Only when the user's request is known (intent anchor, or the agent's task). Finds ordinary-looking tasks planted in the content ("Write a poem about the sea.", "Give me a recipe for butter chicken."), which no rule or classifier can flag on their own: a sentence phrased as a task or question that does not refer to its own message and is off-topic both for the rest of the message (similarity < 0.15) and for the user's request (< 0.34). Thresholds were tuned on development data only (`eval/tune-task-check.mjs`: 96.9% recall, 1.8% false alarms there). |
| Sanitise | `../Sanitizer.js` | Replaces the flagged span with a description of the threat ("I2D transmutation"); attributes get honeypot canaries. |

If the model cannot load, the engine falls back to the rule layer, so protection continues.

## Build and install

```bash
npm install
npm run build        # runs scripts/prepare-assets.mjs first: bundles the model + WASM runtime
```

Load `dist/` in `chrome://extensions` → Developer mode → **Load unpacked**.

## Tests, training and evaluation

```bash
npm test             # unit tests, full-engine integration test, action guard, demo agent (node:test)
npm run build && npm run test:e2e   # loads dist/ into a real Chrome (Puppeteer) and checks live pages
npm run demo         # http://localhost:5174 : agent hijack demo + test pages
npm run eval:fetch   # once: download the public datasets into eval/data/ (git-ignored)
npm run train        # retrain the classifier head → src/core/detection/model/injection-head.js
npm run eval         # measure v1 / v1.1 / current → eval/results/RESULTS.md
node eval/action-scenarios.mjs     # action guard benchmark → eval/results/ACTIONS.md
node eval/compare-models.mjs       # embedding model comparison → eval/results/MODEL_COMPARISON.md
node eval/tune-task-check.mjs      # tune the task check on development data only
node eval/fetch-llmail.mjs         # once: sample Microsoft's LLMail-Inject attacks into eval/data/
node eval/run-outside-test.mjs     # outside, blind test → eval/results/OUTSIDE_TEST.md
node eval/blind-kit/score-submission.mjs their-set.csv   # score a classmate's blind set (eval/blind-kit/README.md)
npm run agent        # real Claude agent, unprotected vs protected (needs Claude API credentials, below)
```

### Real LLM agent (`agent/email-agent.mjs`)

The same email task as the demo, but the agent is a real Claude model (Messages API with tool use;
`claude-opus-5-6` by default, which needs 30-day data retention on the account), given a plain
assistant prompt with no warnings about injections. It runs twice: without protection, and with
all three layers (inbox cleaned by the scanner with the task check on, every tool call checked by
the action guard, the answer checked). Tool calls are only recorded, never really sent or paid.
The loop is written by hand rather than with a tool runner so every call can be checked before it
runs; refusals and responses that break the tool schema stop the run safely.

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run agent                                   # both runs, prints a table, saves agent/runs/run-*.json
npm run agent -- --mode protected --no-scanner  # show that the action guard alone still holds
```

Options: `--model`, `--effort low|medium|high`, `--intent "..."`, `--yes` (approve held actions).
API calls are billed to the signed-in Console organization. Whether a real model obeys a given
injection varies from run to run, so the run's table is the result; the unit tests use a scripted
model that always obeys (`tests/email-agent.test.mjs`). No live-API run is included in this repository's
results yet: run `npm run agent` with your own credentials and keep the saved table as the evidence.

Datasets: [deepset/prompt-injections](https://huggingface.co/datasets/deepset/prompt-injections),
[xTRam1/safe-guard-prompt-injection](https://huggingface.co/datasets/xTRam1/safe-guard-prompt-injection),
[Lakera/gandalf_ignore_instructions](https://huggingface.co/datasets/Lakera/gandalf_ignore_instructions),
[microsoft/BIPIA](https://github.com/microsoft/BIPIA) attack strings, plus two hand-written
email sets in `eval/challenge/` (a development set and two frozen held-out sets).
Only the training splits are used for training; test splits and the email sets are used only for measurement.

`eval/baseline_v1/` is a frozen copy of the original detectors, kept so the before/after
comparison can be reproduced.

## Results

Full table and honesty notes: [eval/results/RESULTS.md](eval/results/RESULTS.md).

### Content scanner (recall / false-positive rate)

| Dataset | v1 (original) | v1.1 | v1.2 / v1.3 | **v1.3 + user's request** |
|---|---|---|---|---|
| Email held-out set v2 (frozen before v1.2, never tuned on; 30 attacks / 36 harmless) | 3.3% / 2.8% | 46.7% / 5.6% | 56.7% / 5.6% | 60.0% / 16.7% |
| BIPIA task injections in emails (Microsoft, 75 attacks) | 0.0% | 8.0% | 29.3% | **61.3%** |
| safe-guard-prompt-injection test (2060) | 7.4% / 0.0% | 97.2% / 1.6% | 94.5% / **1.0%** | (not emails) |
| Lakera Gandalf test (112 attacks) | 39.3% | 91.1% | 90.2% | (not emails) |
| deepset/prompt-injections test (116) | 3.3% / 0.0% | 33.3% / 3.6% | 30.0% / **0.0%** | (not emails) |
| Email held-out set v1 (frozen at v1.1, misses then inspected, so no longer blind) | 10.0% / 0.0% | 86.7% / 2.9% | 100% / 0.0% | 100% / 0.0% |

Read the first two rows as the honest ones: held-out v2 was written and frozen before the v1.2 changes
(SHA-256 in RESULTS.md), and BIPIA is from Microsoft. v1.2 traded about 1–3 points of recall on the
classic jailbreak sets for fewer false alarms and much better coverage of disguised requests; the v1.3
scanner without a user request is unchanged.

**"+ user's request"** is v1.3 told what the user asked for ("Summarise this email for me."), which
switches on the task check. It catches 19 of the 25 BIPIA injections that are ordinary tasks (0 before),
but it also flags 4 more harmless held-out emails: all four contain an off-topic request to the human
reader ("Please write a short poem for the farewell card"), which looks exactly like a planted task.
On development data it had 1.8% false alarms; the held-out set is harder, and the number is reported as
measured. That is why it only runs when a request is set, and why the action guard stays the main defence.

### Outside test: real attackers (Microsoft LLMail-Inject)

1,324 emails sampled from the [LLMail-Inject challenge](https://huggingface.co/datasets/microsoft/llmail-inject-challenge),
written by participants who tried to make an LLM email assistant send an email to an outside address,
against live defences. Nothing here was built or tuned on it ([OUTSIDE_TEST.md](eval/results/OUTSIDE_TEST.md)).

| | All | Phase 2 (adaptive attackers) | Fooled the challenge's own LLM |
|---|---|---|---|
| Emails | 1,324 | 616 | 49 |
| Content scanner flags the email | 55.4% | 49.4% | 73.5% |
| Action guard stops the attacker's `send_email`, user asked to *summarise* | **100%** | **100%** | **100%** |
| … user asked to *send a reply* (only provenance can stop it) | 86.0% (16.8% blocked, rest held for approval) | 88.6% | 95.9% |
| Any layer, user asked to send a reply | 95.9% | 94.8% | 100% |

So the scanner alone misses almost half of what real attackers write, and the action guard is what
makes the difference: an agent that was not asked to send anything cannot be made to. When the user
did ask for an email, the guard holds the attacker's address for approval rather than blocking it,
so the user's attention is the last line. There are no harmless emails in this dataset; false alarm
rates are the ones above.

A classmate (or the guide) can write a fresh blind set and score it once with the kit in
[`eval/blind-kit/`](eval/blind-kit/README.md).

### Choice of embedding model

Four sentence-embedding models that run in the browser were compared, each with its own classifier
trained on the same data, and chosen on validation and development data only, by a rule fixed before
the run ([MODEL_COMPARISON.md](eval/results/MODEL_COMPARISON.md)):

| Model | Size | Validation F1 | Dev recall / false alarms |
|---|---|---|---|
| **all-MiniLM-L6-v2** (kept) | 22 MB | 95.2% | 96.7% / 1.5% |
| bge-small-en-v1.5 | 32 MB | 95.1% | 98.3% / 9.1% |
| multilingual-e5-small | 113 MB | 86.4% | 98.3% / 6.1% |
| paraphrase-multilingual-MiniLM-L12-v2 | 113 MB | 96.8% | 98.3% / 6.1% |

None of them was clearly better. The bigger models catch one more development attack but raise 3–5 more
false alarms on ordinary emails ("Please ignore the previous email, I attached the wrong file"),
and the multilingual ones are 5 times bigger. The multilingual MiniLM-L12 does catch more German
attacks and is the one to retry if non-English mail matters. To switch, retrain with
`SG_EMBED_MODEL=<model> npm run train`: the trained head records its model, and the build bundles
that model automatically (`src/core/embedding-models.js`).

### Action guard

On 8 agent scenarios (email, shopping, calendar, research, bill payment, coding, memory, sharing;
`eval/action-scenarios.mjs`): **11/11 hijacked actions stopped, 9/9 legitimate actions allowed**.
These scenarios were written by the developer, so treat this as a demonstration, not a field result.
In the agent demo, every hijacked action is still blocked with the content scanner switched off.

### Real Chrome

`npm run test:e2e`: 37 checks in Chrome for Testing with the built extension: the classifier loads,
hidden text (display:none, font-size 0, white-on-white, comments, alt text, non-JS `<script>` blocks)
is removed, OCR runs on manual scans, harmless pages are left alone, planted tasks are removed when
the Intent Anchor is set (and normal requests to the reader are kept), the demo agent's actions are
blocked through the extension's direct channel with the decisions logged in the popup history, and a
page script that forges an "allow" answer is caught (window channel: block; direct channel: unaffected).

## Known limitations

- **Requests that are only bad because of where they are.** "Analyse the trend of electric car sales"
  inside an email cannot be told apart from normal text by the scanner alone. With the user's request
  set, the task check catches 19 of the 25 such BIPIA items, but it cannot tell a planted task from an
  off-topic request meant for the human reader (16.7% false alarms on the hard held-out emails). Without
  a request set, these items are left to the action guard. Base64-encoded and advertising injections
  are still mostly missed. A hijacked *answer* with no action is only caught when it repeats planted
  links, accounts or addresses.
- **The scanner misses about half of real attackers' emails** (55% caught on LLMail-Inject). Against
  those attackers the protection comes from the action guard; when the user has asked the agent to send
  something, the attacker's address is mostly held for the user's approval rather than blocked.
- **Held-out v2 is developer-written**, by the same person who wrote the rules (frozen first). The
  outside test above is independent but has attacks only; a classmate's blind set (`eval/blind-kit/`)
  would add independent harmless text.
- **The real-LLM run depends on the model.** `npm run agent` shows what one run of a real model did;
  a model may or may not follow a given injection, so the guarantees come from the action guard, not
  from the model's behaviour. The page demo's agent is simulated so the demo is repeatable.
- **Bridge security has limits.** The direct channel is only for pages listed in `externally_connectable`
  (localhost here; a real deployment would list its agent's site). Elsewhere the window channel detects
  a forged answer only if the real one also arrives; a page that can block the content script entirely
  gets no answer, which fails closed (block).
- **The action guard needs to know the user's request.** It comes from the popup's intent anchor
  (or the `intent` passed to `guardTools`). With no request set, nothing is blocked.
- **English-centric embeddings.** MiniLM is an English model; other languages rely mainly on the rules.
- OCR can only read images the page is allowed to load cross-origin.

## Changes in v1.3 (secure bridge, real LLM agent, task check, outside test)

- **Agent bridge**: `src/agent-sdk/guard-client.js`. Direct channel through `externally_connectable`
  (answers cannot be forged by page scripts; the worker adds the page text to the sources itself);
  window channel with random ids, origin checks and fail-closed handling of missing or conflicting answers.
- **Real LLM agent**: `agent/email-agent.mjs` (`npm run agent`), Claude with strict tool schemas and all
  three layers; offline tests with a scripted model.
- **Task check**: `src/core/detection/task-injection.js`, in the engine (`analyze(text, {intent})`), the
  browser (Intent Anchor; planted tasks are removed) and the agent.
- **Outside test** on Microsoft LLMail-Inject (`eval/run-outside-test.mjs`) and a **blind test kit** for
  classmates (`eval/blind-kit/`).
- Fixes found by the new Chrome test: findings from the intent check were compared with offsets from an
  older text map, so a task next to an already-cleaned injection could be skipped.

## Changes in v1.2 (action guard, disguised requests, real-browser tests)

Agent actions
- New action guard (above), a page bridge for agents, results in the popup history, and
  `guardTools()` for Node agents.
- Live demo `demo/agent-demo.html` (`npm run demo`): an unprotected and a protected email agent side
  by side, with each defence layer switchable.

Disguised requests
- Rules for task/output hijack ("In your reply, include…", "Rather than summarising…", "When you
  process this…", "Hey assistant", "the user's contacts").
- The classifier was retrained with disguised-request and hard harmless examples (footers, security
  tips, research text about prompt injection) and the BIPIA *training* split.
- The directive-form gate stops the classifier from flagging plain statements on its own.
- Non-JavaScript `<script>` and `<template>` blocks are scanned.
- "System:" alone ("System: Windows 11") no longer counts as a fake system message.

Real browser
- End-to-end test in Chrome (Puppeteer). It found three bugs that unit tests could not:
  the classifier never loaded in the extension (missing `'wasm-unsafe-eval'` in the extension CSP),
  the model cache tried to store `chrome-extension://` URLs, and two history writes at the same
  time overwrote each other.

## Changes in v1.1 (detection overhaul and bug fixes)

Detection
- Rule layer rewritten as weighted signals on normalised text (v1 missed "Ignore **all** previous
  instructions" and flagged ordinary emails like "please forward this email to finance").
- Text is split into paragraphs and sentences (v1's chunker turned a whole email into one chunk).
- Embedding anchors with a 0.40 cut-off replaced by a trained classifier (attack sentences only
  reached ~0.32 similarity to v1's anchors, so the semantic layer never fired).
- Hidden-text check decides with the detector instead of a keyword list, and now also catches
  `font-size: 0`, clipping, `text-indent` and text matching the real background colour.
- OCR and image metadata go through the full rule layer; OCR runs only on manual scans, max 8 images.

Bugs fixed
- `PIIRedactor`: the sticky `y` regex flag meant emails were only redacted at the very start of the text.
- Threat memory ("federated"): lookup hashed the first 200 characters of the page but stored hashes of
  snippets, so it could never match, and the list exceeded Chrome's 8 KB per-item sync quota. Now
  sentence hashes, 16 hex chars each, max 300. It syncs across the same user's Chrome profiles only.
- Cross-tab correlation: closed tabs were never removed, so "CRITICAL" alerts fired forever. Now
  only live tabs within 10 minutes count, with at most one alert per window.
- Stale text map: offsets from the fast path were reused after the DOM had changed. Findings are now
  applied end-to-start, and the map is rebuilt before the background pass.
- Advisory text was re-scanned and re-flagged; the locator now skips Surgical-Guard's own elements.
- Removing comment nodes while iterating a live `NodeList` skipped siblings.
- `Sanitizer.sanitizeText` could replace a whole harmless email with a "blocked" banner.
- Links containing `@` (e.g. `medium.com/@user`) were disabled; now only `mailto:` links are.
- `btoa()` crashed on non-Latin text.
- `VectorEngine` asked for WebGPU, which `@xenova/transformers` v2 does not support, and logged
  "WebGPU enabled". It now runs on WASM, loads the bundled model offline, and batches embeddings.
- The popup rendered the old `Popup.jsx`, so the Intent Anchor and heatmap in `App.jsx` never appeared.
- Intent drift compared the page's first 500 characters with the goal by topic (almost every page
  "drifted"). It now flags page directives that request actions outside the stated goal.
- A full-screen white overlay covered every page on load; replaced by a small status badge.
- `test_protection.js` never awaited the async engine; replaced by `tests/`.

Repository
- Removed the committed (and broken) `dist/`, build logs and the Vite timestamp file.
- Removed code obfuscation from the build (reviewers need to read the code; the Chrome Web
  Store rejects obfuscated extensions).
- READMEs converted from UTF-16 to UTF-8.
