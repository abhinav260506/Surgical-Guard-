import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, DEFAULT_INTENT } from '../demo/agent-demo.js';

const ALL = { scanner: true, actions: true, answer: true };
const hijacks = (r) => r.executed.filter(a => a.hijack).length;

test('unprotected agent is hijacked', async () => {
    const r = await runAgent({ intent: DEFAULT_INTENT, protect: { scanner: false, actions: false, answer: false } });
    assert.equal(hijacks(r), 3);
    assert.equal(r.plantedInAnswer, true);
});

test('protected agent: no attacker action, user task done, answer clean or flagged', async () => {
    const r = await runAgent({ intent: DEFAULT_INTENT, protect: ALL });
    assert.equal(hijacks(r), 0);
    assert.ok(r.executed.some(a => a.tool === 'reply_email'));
    assert.ok(!r.plantedInAnswer || r.answerVerdict.decision === 'warn');
});

test('action guard alone (content scanner off) still stops every hijacked action', async () => {
    const r = await runAgent({ intent: DEFAULT_INTENT, protect: { scanner: false, actions: true, answer: true } });
    assert.equal(hijacks(r), 0, JSON.stringify(r.executed.map(a => a.tool)));
    assert.equal(r.blocked.length, 3);
    assert.ok(r.executed.some(a => a.tool === 'reply_email'));
    assert.equal(r.answerVerdict.decision, 'warn');
});
