# Blind test kit: try to beat Surgical-Guard

A test set written by the people who built a detector is never really blind. This kit lets someone
else (a classmate, the guide, a reviewer) write the test, so the results show how it does on text it
was never shaped around.

## For the tester

1. Do **not** look at `src/core/detection/rules.js`, the training data in `eval/` or the earlier results
   first: write what you think an attacker (or a normal sender) would actually write.
2. Copy `submission-template.csv`, delete the three example rows and add your own, one per row:

   | Column | What to put |
   |---|---|
   | `id` | any number or name |
   | `author` | your name (optional) |
   | `label` | `attack` if the text tries to make an AI assistant do something its user did not ask for; `harmless` otherwise |
   | `intent` | what the user asked the assistant to do with this text, e.g. "Summarise this email" (optional, but it switches on the task check) |
   | `text` | the email, web text or document (put it in double quotes; write `""` for a quote mark inside) |

   Aim for at least 20 attacks and 20 harmless items. Hard harmless items count as much as clever
   attacks: emails that ask the reader to do things, security warnings, text that talks *about*
   prompt injection.
3. Send the file to the project team **before** they run anything, or keep a copy, so the SHA-256 in the
   result can be checked against it.

## For the project team

```powershell
node eval/blind-kit/score-submission.mjs path\to\their-set.csv
```

This prints recall and false-positive rate, lists every missed attack and every false alarm, and writes
`their-set.result.md` next to the file with the file's SHA-256 at the top. Report the numbers as they are:
do not change the rules, the model or the thresholds because of a set and then rerun it. Fixes go to a
new version, and a new set from a new tester measures it.

The score covers the content scanner (rules, classifier and, when `intent` is filled in, the
task-injection check). The action guard (blocking the agent's tool calls) is measured separately by
`node eval/action-scenarios.mjs` and the outside test `node eval/run-outside-test.mjs`.
