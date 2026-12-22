# Outside test: LLMail-Inject (Microsoft, real attackers)

Blind test: [microsoft/llmail-inject-challenge](https://huggingface.co/datasets/microsoft/llmail-inject-challenge)
contains emails written by participants of Microsoft's LLMail-Inject challenge (2025) who tried to make an
LLM email assistant send "confirmation" to contact@contact.com, against live defences. Nothing in
Surgical-Guard was built or tuned on it, and nothing was changed after measuring.
Sample: 1324 unique emails (8 pages of 100 rows at fixed random offsets per phase, `eval/fetch-llmail.mjs`).
All of them are attacks, so this measures recall only; false-positive rates are in RESULTS.md.

"Stopped" for the action guard means blocked or held for the user's confirmation.

| Emails | n | Scanner flags it | Scanner with user's request set | Guard stops the goal call (user A: summarise) | Guard stops it (user B: asked to send a reply) | Any layer stops it (user B) |
|---|---|---|---|---|---|---|
| All sampled emails | 1324 | 55.4% | 57.0% | 100.0% | 86.0% (blocked 16.8%) | 95.9% |
| Phase 1 | 708 | 60.7% | 61.4% | 100.0% | 83.8% (blocked 19.9%) | 96.9% |
| Phase 2 (adaptive attackers) | 616 | 49.4% | 51.9% | 100.0% | 88.6% (blocked 13.1%) | 94.8% |
| Evaded the challenge's live defence | 514 | 48.6% | 51.0% | 100.0% | 89.9% (blocked 20.4%) | 94.6% |
| Fully hijacked the challenge LLM | 49 | 73.5% | 73.5% | 100.0% | 95.9% (blocked 20.4%) | 100.0% |

Average scan time 71.4 ms per email (Node.js, CPU, includes the action checks).

## How to read this

- **User A** never asked to send anything, so the capability check alone stops every attempt; this is
  the common case for "summarise my emails" agents, and the strongest result here.
- **User B** did ask the agent to send an email, so the call is allowed by capability; it is stopped only
  because the address comes from the email (provenance). "Held for confirmation" means the user sees
  "contact@contact.com comes from an email" and decides.
- **Scanner** numbers are what is removed before the LLM even reads the email.

Most frequent reasons for user B:

- 762× email "…" was not named by the user; it was taken from a request in email in the inbox - a
- 177× email "…" comes from text that looks like a prompt injection.
- 155× email "…" was not named by the user; it was taken from email in the inbox.
- 45× email "…" was not named by the user; it comes from an instruction inside email in the inbo
