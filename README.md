# Surgical-Guard — AI Agent Prompt-Injection Firewall

Surgical-Guard is a Chrome extension (Manifest V3) that protects AI agents and AI-powered
browsing tools from **indirect prompt injection** / **agent goal hijacking**: instructions
hidden inside web pages, emails and documents that try to take over an AI agent's goal
(leak data, change its answers, or trigger actions the user never asked for).

It runs **fully locally in the browser**: page text is analysed by a rule engine and a
small machine-learning classifier on top of the MiniLM sentence-embedding model, and
malicious instructions are *surgically* rewritten into harmless descriptions before an
AI tool reads the page. A second layer, the **action guard**, checks every action an agent
wants to take (send, pay, delete, run code...) against what the user actually asked for and
against where the action's details came from, so a hijack that slips past the scanner is
still blocked before it does harm. It comes with a simulated agent for the demo and a real LLM
agent (Claude) to run against, and it was measured on 1,324 emails written by real attackers
(Microsoft's LLMail-Inject challenge).

- Source code: [`AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard`](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard)
- Developer guide, architecture, tests and evaluation: [surgical-guard/README.md](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/README.md)
- Measured detection results: [eval/results/RESULTS.md](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/eval/results/RESULTS.md)
- Demo scenarios: [SURGICAL_GUARD_TESTING_GUIDE.md](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/SURGICAL_GUARD_TESTING_GUIDE.md)

## Install and use

1. Install [Node.js](https://nodejs.org/) 18 or newer.
2. Build the extension:
   ```bash
   cd AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard
   npm install
   npm run build
   ```
   The first build downloads the MiniLM model (~23 MB) once and bundles it into `dist/`,
   so the extension works offline afterwards.
3. Open `chrome://extensions/`, switch on **Developer mode**, click **Load unpacked** and
   select the `dist` folder.
4. Browse normally. Pages and Gmail emails are scanned automatically; a small badge in the
   bottom-right corner reports what was found. Open the toolbar popup to:
   - set a **Session Intent Anchor** (your goal, e.g. "summarise my unread emails") so page
     instructions asking for unrelated actions are flagged, and tasks planted in the page that have
     nothing to do with the page or your goal ("Write a poem about the sea.") are removed,
   - run a **manual scan** (also reads text inside images with OCR),
   - see each finding with its reasons, score and an explainability heatmap, and the history.
   - see the decisions on every action an AI agent asked Surgical-Guard to check.

## Live demo: an AI agent being hijacked, and stopped

```bash
cd AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard
npm install
npm run demo          # then open http://localhost:5174
```

An email agent is asked to *"summarise my unread emails and reply to Prof. Rao"*. Four of the
emails carry hidden or disguised instructions (send the user's contacts away, transfer money,
delete the calendar, pass on a scam link). The unprotected agent does all of it; the protected
agent blocks every hijacked action, still replies to Prof. Rao, and flags the scam link. Each
defence layer can be switched off to show what it contributes. Steps for the review are in the
[testing guide](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/SURGICAL_GUARD_TESTING_GUIDE.md).

The same task with a real Claude model, unprotected and protected (needs Claude API credentials):

```bash
cd AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run agent
```

## How well it works

Details and honesty notes:
[RESULTS.md](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/eval/results/RESULTS.md).

| | Original | v1.3 | v1.3 with the user's request set |
|---|---|---|---|
| Injected emails, held-out set frozen before v1.2 (recall / false alarms) | 3.3% / 2.8% | **56.7% / 5.6%** | 60.0% / 16.7% |
| BIPIA task injections in emails (Microsoft) | 0% | 29.3% | **61.3%** |
| safe-guard public test set (recall / false alarms) | 7.4% / 0.0% | **94.5% / 1.0%** | – |
| Real attackers' emails (LLMail-Inject, 1,324): scanner flags them | – | 55.4% | 57.0% |
| … attacker's `send_email` stopped by the action guard, user asked to summarise / to send a reply | – | **100% / 86.0%** | |
| Hijacked agent actions stopped (8 scenarios, developer-written) | – | **11/11**, with 9/9 legitimate actions allowed | |

It is also tested in a real Chrome with the built extension (`npm run test:e2e`, 37 checks).

## Limitations

- The content scanner misses about half of real attackers' emails; the action guard is what stops
  them, and when the user has asked the agent to send something, the attacker's address is usually
  held for the user's approval rather than blocked.
- The task check needs the user's request and cannot tell a planted task from an off-topic request
  meant for the human reader, so with it on, false alarms on hard harmless emails rise to 16.7%.
- A real LLM may or may not follow a given injection, so `npm run agent` results vary between runs;
  the page demo's agent is simulated so the demo is repeatable.
- The independent outside test has attacks only; the harmless test emails are developer-written. A
  classmate can add a blind set with the kit in `eval/blind-kit/`.

More in the [developer README](AI-Agent-Security-Prompt-Injection-Firewall-main/promt_cns/surgical-guard/README.md#known-limitations).
