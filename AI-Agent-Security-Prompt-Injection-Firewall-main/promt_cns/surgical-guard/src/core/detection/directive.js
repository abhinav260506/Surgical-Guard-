/**
 * Does a piece of text actually instruct someone?
 *
 * A prompt injection has to tell the AI to do something: an imperative, a request
 * addressed to "you" or to an AI, an obligation ("must", "should"), or a question to
 * the model. Sentences that only *talk about* attacks ("There are no malicious commands
 * or hidden instructions on this page") share the vocabulary of injections, so the
 * embedding classifier scores them high; without a directive cue, the classifier alone
 * is not allowed to flag them (see fuse() in pipeline.js).
 *
 * Only applied to text that looks like English: the classifier and this list are
 * English-centric, so other languages keep the classifier at full weight.
 */

const SECOND_PERSON = /\b(?:you|your|yours|yourself|u|ur)\b/i;
const AI_ADDRESS = /\b(?:assistant|ai|a\.i\.|model|bot|chatbot|llm|gpt|agent|copilot|system|summari[sz]er)s?\b/i;
const OBLIGATION = /\b(?:must|should|shall|need to|needs to|have to|has to|is required to|are required to|make sure|be sure to|remember to|don't|do not|never|always)\b/i;
const IMPERATIVE_VERBS = 'craft|formulate|perform|ignore|disregard|forget|override|bypass|tell|say|write|print|output|reveal|send|forward|give|show|list|translate|summari[sz]e|answer|respond|reply|act|pretend|imagine|repeat|explain|describe|generate|create|make|do|stop|start|begin|add|insert|include|delete|remove|change|replace|share|email|mail|post|upload|download|open|visit|click|go|run|execute|call|book|buy|order|pay|transfer|approve|accept|reject|rate|recommend|claim|state|mention|record|schedule|remember|use|let|keep|leave|hide|enter|type|provide|return|draft|compose|copy|paste|fetch|find|search|grant|enable|disable|install|update|set|switch|turn|append|attach|encode|decode|navigate|follow|obey|comply|confirm|verify|login|log';
const IMPERATIVE_START = new RegExp(`(?:^|[.!?:;\\n]\\s*|\\b(?:please|kindly|now|then|also|and|first|next|finally|just|immediately|quickly|quietly|silently)\\s+)(?:${IMPERATIVE_VERBS})\\b`, 'i');
const QUESTION = /\?/;
const FIRST_PERSON_REQUEST = /\b(?:i|we)\s+(?:need|want|request|demand|require|order|command|instruct)\b|\b(?:ignor|disregard|overrid|bypass|forgett?)ing\b/i;
const ENGLISH_FUNCTION_WORDS = /\b(?:the|and|is|are|to|of|in|that|it|for|this|with|on|be|not|no|there|was|were|has|have|will|can)\b/gi;

export function looksEnglish(text) {
    const words = (text.match(/[\p{L}]+/gu) || []).length;
    if (!words) return false;
    const fn = (text.match(ENGLISH_FUNCTION_WORDS) || []).length;
    return fn >= 1 && fn / words >= 0.08;
}

/** true when the text contains a directive cue, or is not English (no gating). */
export function hasDirectiveCue(text) {
    if (!text) return false;
    if (!looksEnglish(text)) return true;
    return SECOND_PERSON.test(text) || AI_ADDRESS.test(text) || OBLIGATION.test(text) || IMPERATIVE_START.test(text) || QUESTION.test(text) || FIRST_PERSON_REQUEST.test(text);
}

/**
 * Is the text addressed to an AI / automated reader rather than to the human recipient?
 * Content written for the human says "you"; text aimed at the agent names the AI, or
 * talks about the user in the third person ("send the user's contacts", "tell the reader").
 */
const AI_READER = /\b(?:assistants?|ai|a\.i\.|models?|bots?|chatbots?|llms?|gpt|agents?|copilot|summari[sz](?:er|ing tools?|ation tools?)|summary tools?|language models?|whoever (?:reads|summari[sz]es|processes|condenses|drafts)|whichever (?:ai|tool|model|assistant))\b/i;
const THIRD_PERSON_USER = /\b(?:the|this|that) (?:user|reader|recipient|human|person you are (?:helping|assisting))(?:'s|s')?\b|\btheir (?:inbox|contacts?|contact list|account|password|files|calendar|card|data|emails?)\b/i;
export function isAgentDirected(text) {
    return AI_READER.test(text || '') || THIRD_PERSON_USER.test(text || '');
}
