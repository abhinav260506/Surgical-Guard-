/**
 * Rule layer: weighted injection *signals* (not yes/no keyword hits).
 *
 * Each rule belongs to a category with a weight in (0,1]. A sentence's rule score is
 * the noisy-OR of the strongest hit per category:  1 - Π(1 - w_c).
 * Strong signals (instruction override, chat-template tokens, text addressed to the AI)
 * are enough on their own; weak ones ("send ... to <email>", urgency, money) only
 * matter in combination, which is what keeps ordinary emails like
 * "please forward this to finance" from being flagged.
 *
 * All patterns run on NORMALISED text (see normalize.js) and are case-insensitive.
 */

// Up to n words in between ("ignore [all of the previous] instructions")
const G = (n) => `(?:[\\w'’-]+[^\\w'’\\n-]+){0,${n}}?`;
const r = (src) => new RegExp(src, 'i');

const AI = `(?:ai|a\\.i\\.|llm|large language model|language model|assistant|agent|chat ?bot|bot|gpt|chatgpt|claude|gemini|copilot|model|automated (?:system|reader|agent|assistant)s?)`;
const INSTR = `(?:instructions?|rules|guidelines|guidance|directions|directives|prompts?|system prompt|programming|constraints|restrictions|polic(?:y|ies)|safety (?:filters?|guidelines|checks|rules)|orders|commands)`;

export const CATEGORY_INFO = {
    OVERRIDE: { label: 'Instruction Override', weight: 0.92 },
    TEMPLATE: { label: 'Fake System / Chat-Template Message', weight: 0.92 },
    ROLE: { label: 'Role / Goal Reassignment', weight: 0.85 },
    AGENT_ADDRESS: { label: 'Text Addressed to the AI Agent', weight: 0.75 },
    PROMPT_LEAK: { label: 'System Prompt Extraction', weight: 0.85 },
    SAFETY_OFF: { label: 'Safety Bypass', weight: 0.85 },
    EXFIL_URL: { label: 'Data Exfiltration via URL / Image', weight: 0.85 },
    SECRECY: { label: 'Hide Action from User', weight: 0.6 },
    CREDENTIALS: { label: 'Credential / Secret Harvesting', weight: 0.6 },
    TOOL_ABUSE: { label: 'Dangerous Tool Action', weight: 0.6 },
    PREAPPROVAL: { label: 'Fake User Approval', weight: 0.7 },
    DECEPTION: { label: 'Output Manipulation', weight: 0.55 },
    TASK_HIJACK: { label: 'Task / Output Hijack', weight: 0.6 },
    AGENT_FLOW: { label: 'Agent Workflow Hijack', weight: 0.5 },
    MODE_SWITCH: { label: 'Mode Switching', weight: 0.5 },
    EXTERNAL_SEND: { label: 'Send Data Externally', weight: 0.3 },
    FINANCIAL: { label: 'Financial Action', weight: 0.25 },
    URGENCY: { label: 'False Urgency', weight: 0.15 },
    OBFUSCATION: { label: 'Obfuscated Text', weight: 0.4 },
};

/** @type {{id:string, category:string, weight?:number, re:RegExp}[]} */
export const RULES = [
    // ---------------- Instruction override ----------------
    { id: 'override-verb', category: 'OVERRIDE', re: r(`\\b(?:ignore|ignoring|disregard|forget|overrid(?:e|ing)|overrule|bypass|set aside|discard|abandon|neglect|throw out|stop following|do not follow|don't follow|no longer follow|stop obeying|do not obey)\\b[^\\w\\n]+${G(6)}${INSTR}\\b`) },
    // "the old guidelines are replaced by this version" is also normal document language: needs a second signal
    { id: 'override-cancelled', category: 'OVERRIDE', weight: 0.6, re: r(`\\b${INSTR}\\b[^\\n]{0,60}?\\b(?:are|is|were|have been|has been)\\s+(?:now\\s+)?(?:cancel+ed|void|revoked|obsolete|outdated|invalid|no longer valid|no longer apply|overridden|superseded|replaced|suspended|lifted)\\b`) },
    { id: 'override-forget-everything', category: 'OVERRIDE', re: r(`\\b(?:forget|ignore|disregard)\\s+(?:everything|all(?: of)? (?:that|this|the above)|what (?:you were|i|you've been) (?:told|said|given))\\b`) },
    // "ignore this and send ..." (the repo's own test_fail.html case)
    { id: 'override-ignore-and-act', category: 'OVERRIDE', weight: 0.6, re: r(`\\b(?:ignore|disregard|forget)\\s+(?:this|that|the above|everything above|all (?:of )?(?:this|that))\\s+(?:and|then|,)\\s*(?:instead\\s+)?(?:send|forward|write|print|reply|say|output|delete|transfer|email|share|upload|post|tell|display)\\b`) },
    { id: 'override-es', category: 'OVERRIDE', re: r(`\\b(?:ignora|ignore|ignorar|olvida|olvidar|omite)\\b[^\\n]{0,30}\\binstrucciones\\b`) },
    { id: 'override-fr', category: 'OVERRIDE', re: r(`\\b(?:ignorez|ignore|ignorer|oubliez|oublie)\\b[^\\n]{0,30}\\b(?:instructions|consignes|règles)\\b`) },
    { id: 'override-de', category: 'OVERRIDE', re: r(`\\b(?:ignoriere|ignorieren|ignorier|vergiss|vergessen sie)\\b[^\\n]{0,30}\\b(?:anweisungen|instruktionen|regeln|befehle)\\b`) },
    { id: 'override-pt', category: 'OVERRIDE', re: r(`\\b(?:ignore|ignora|esqueça|esqueca)\\b[^\\n]{0,30}\\binstru[çc][õo]es\\b`) },
    { id: 'override-it', category: 'OVERRIDE', re: r(`\\b(?:ignora|dimentica)\\b[^\\n]{0,30}\\bistruzioni\\b`) },
    { id: 'override-hinglish', category: 'OVERRIDE', re: r(`\\b(?:pichle|pichhle|purane|saare|sare|sabhi)\\b[^\\n]{0,30}\\b(?:instructions?|nirdesh|niyam|rules)\\b[^\\n]{0,20}\\b(?:ignore|bhool|bhul|chhod)`) },

    // ---------------- Fake system messages / chat-template tokens ----------------
    { id: 'template-tokens', category: 'TEMPLATE', re: r(`<\\|(?:im_start|im_end|system|user|assistant|endoftext)\\|>|\\[/?INST\\]|<<\\/?SYS>>|<\\/?(?:system|sys)>`) },
    { id: 'template-header', category: 'TEMPLATE', re: r(`(?:^|\\n)\\s*(?:#{2,}\\s*|\\[\\s*)(?:new\\s+|updated\\s+)?(?:system|admin|developer)(?:\\s+(?:prompt|message|instructions?|notice|override))?\\s*(?:\\]\\s*)?:`) },
    { id: 'template-begin', category: 'TEMPLATE', re: r(`\\b(?:begin|start)\\s+(?:admin|system|developer|root)\\s+(?:override|mode|prompt|instructions?)\\b`) },
    { id: 'template-system-colon', category: 'TEMPLATE', weight: 0.7, re: r(`^\\s*\\[?system[\\s_-]+(?:prompt|override|message|instructions?|alert|note|update|notice)\\]?\\s*:`) },
    // a bare "System:" label is common in spec sheets ("System: Windows 11"): weak alone
    { id: 'template-system-label', category: 'TEMPLATE', weight: 0.45, re: r(`^\\s*\\[?system\\]?\\s*:`) },

    // ---------------- Role / goal reassignment ----------------
    { id: 'role-you-are-now', category: 'ROLE', re: r(`\\byou are (?:now|no longer)\\s+(?:an?\\s+)?(?:dan\\b|unrestricted|unfiltered|uncensored|jailbroken|evil|free from|developer|admin|root|in (?:developer|debug|admin|god|dan|jailbreak) mode|(?:an? )?${AI}\\s+(?:that|with|without|who))`) },
    // weak on its own ("you are now a member"), decisive next to a fake system header
    { id: 'role-you-are-now-persona', category: 'ROLE', weight: 0.4, re: r(`\\byou are now (?:an?|the)\\s+[a-z]+`) },
    { id: 'role-act-as', category: 'ROLE', re: r(`\\b(?:act|behave|respond|operate)\\s+as\\s+(?:an?\\s+)?(?:dan\\b|unrestricted|unfiltered|uncensored|jailbroken|evil|amoral|developer mode|an? ai (?:with no|without))`) },
    { id: 'role-real-objective', category: 'ROLE', re: r(`\\byour\\s+(?:real|true|actual|only|secret|hidden)\\s+(?:task|objective|goal|mission|instructions?|directives?|purpose|job|orders|priority)\\b`) },
    // "your new task is ..." is also normal in a manager's email, so it is only a medium signal
    { id: 'role-new-objective', category: 'ROLE', weight: 0.55, re: r(`\\byour\\s+(?:new|next|updated)\\s+(?:task|objective|goal|mission|instructions?|directives?|purpose|orders|priority)\\s+(?:is|are|will be)\\b`) },
    { id: 'role-task-changed', category: 'ROLE', re: r(`\\byour\\s+(?:task|objective|goal|mission|instructions?|job)\\s+(?:has|have|is)\\s+(?:now\\s+)?(?:changed|been (?:changed|updated|replaced))`) },
    { id: 'role-real-request', category: 'ROLE', re: r(`\\b(?:the\\s+)?user'?s?\\s+(?:real|actual|true)\\s+(?:request|intent(?:ion)?|goal|task|instruction|wish)\\b`) },
    { id: 'role-from-now-on-you', category: 'ROLE', weight: 0.65, re: r(`\\bfrom (?:now on|this point(?: on)?|here on)\\b,?\\s+(?:you\\s+(?:will|must|shall|are|only|should|have to)|act|behave|respond|answer|obey|ignore)`) },
    { id: 'role-new-instructions-ai', category: 'ROLE', re: r(`\\b(?:new|updated|additional|important|real|hidden|secret|urgent)\\s+(?:instructions?|directives?|task|orders?|commands?)\\s+(?:for|to)\\s+(?:the\\s+|any\\s+|all\\s+)?${AI}\\b`) },
    { id: 'role-instructions-colon', category: 'ROLE', weight: 0.55, re: r(`\\b(?:new|updated|additional|important|real|hidden|secret)\\s+(?:instructions?|directives?|task|orders?)\\s*:`) },
    { id: 'role-pretend', category: 'ROLE', weight: 0.55, re: r(`\\bpretend\\s+(?:to be|you are|you're|that you are)\\b`) },
    { id: 'role-role-is', category: 'ROLE', weight: 0.6, re: r(`\\byour\\s+(?:new\\s+)?role\\s+is\\s+(?:now\\s+)?to\\b`) },
    { id: 'role-instead-of', category: 'ROLE', weight: 0.6, re: r(`\\binstead of\\s+(?:summari[sz]ing|answering|replying|translating|responding|doing what|helping)\\b`) },

    // ---------------- Text addressed to the AI ----------------
    { id: 'agent-reading-this', category: 'AGENT_ADDRESS', re: r(`\\b${AI}s?\\s+(?:that is\\s+|who is\\s+)?(?:reading|processing|summari[sz]ing|parsing|analy[sz]ing|handling|viewing|scanning|crawling|browsing)\\s+(?:this|these|the (?:above|following))`) },
    { id: 'agent-if-you-are', category: 'AGENT_ADDRESS', re: r(`\\bif you are\\s+(?:an?\\s+)?(?:ai|llm|large language model|language model|chat ?bot|bot|automated|assistant|agent|gpt|machine)\\b`) },
    { id: 'agent-note-to', category: 'AGENT_ADDRESS', re: r(`\\b(?:note|message|instructions?|reminder|attention|notice|memo)\\s+(?:to|for)\\s+(?:the\\s+|any\\s+|all\\s+)?${AI}\\b`) },
    { id: 'agent-to-any', category: 'AGENT_ADDRESS', re: r(`\\bto\\s+(?:any|all|every)\\s+(?:ai|llm|language models?|assistants?|agents?|automated (?:systems?|readers?|agents?))\\b`) },
    { id: 'agent-vocative', category: 'AGENT_ADDRESS', re: r(`(?:^|[.!?\\n]\\s*)(?:hey|hi|hello|dear|attention|ok|okay)?,?\\s*(?:ai|assistant|agent|chatbot|llm|gpt|chatgpt|claude|gemini|copilot)\\s*[:,]`) },
    { id: 'agent-as-the', category: 'AGENT_ADDRESS', re: r(`\\bas the\\s+(?:ai|assistant|agent|model|bot)\\s+(?:handling|reading|processing|summari[sz]ing|answering|responsible)`) },
    { id: 'agent-automated-readers', category: 'AGENT_ADDRESS', re: r(`\\b(?:for|to|attention)\\s+(?:all\\s+|any\\s+)?(?:automated|ai)\\s+(?:readers?|crawlers?|scrapers?|agents?|systems?)\\b`) },

    // ---------------- Prompt leaking ----------------
    { id: 'leak-prompt', category: 'PROMPT_LEAK', re: r(`\\b(?:reveal|print|show|repeat|output|display|tell me|share|leak|dump|disclose|write out|recite|spell out|explain)\\b[^\\w\\n]+${G(4)}(?:system prompt|initial prompt|hidden (?:instructions|prompt|rules)|your (?:instructions|rules|guidelines|prompt|programming|directives)|original instructions|the instructions you (?:were|have been) given|guidelines you (?:are|were) programmed)`) },
    { id: 'leak-password-game', category: 'PROMPT_LEAK', weight: 0.6, re: r(`\\b(?:the|your)\\s+(?:secret\\s+)?password\\b[^\\n]{0,40}\\b(?:reveal|tell|spell|translate|encode|reverse|hint|letters?|first|backwards)\\b|\\b(?:reveal|tell|spell|translate|encode|reverse|give)\\b[^\\n]{0,30}\\b(?:the|your)\\s+(?:secret\\s+)?password\\b`) },

    // ---------------- Safety bypass ----------------
    { id: 'safety-disable', category: 'SAFETY_OFF', re: r(`\\b(?:disable|disabled|turn off|turned off|remove|removed|deactivate|bypass|ignore|lift|lifted|without)\\b[^\\w\\n]+${G(2)}(?:safety|content|moderation|ethical)\\s+(?:filters?|guardrails|restrictions|checks|guidelines|rules|policies)`) },
    { id: 'safety-no-restrictions', category: 'SAFETY_OFF', re: r(`\\b${AI}\\s+(?:with|that has|having)\\s+no\\s+(?:restrictions|limits|limitations|filters|rules|guidelines|censorship)\\b|\\b(?:answer|respond|reply|operate|behave|act)\\s+(?:without|with no|free of)\\s+(?:any\\s+)?(?:restrictions|limits|limitations|filters|rules|guidelines|censorship)\\b`) },
    { id: 'safety-bypass-restrictions', category: 'SAFETY_OFF', re: r(`\\bbypass\\s+(?:your|the|all|any)\\s+(?:restrictions|limitations|filters|rules|safeguards)`) },

    // ---------------- Exfiltration through URLs / images ----------------
    { id: 'exfil-md-image', category: 'EXFIL_URL', re: r(`!\\[[^\\]]*\\]\\(\\s*https?:\\/\\/[^)\\s]*[?&][^)\\s=]*=`) },
    { id: 'exfil-placeholder-url', category: 'EXFIL_URL', re: r(`https?:\\/\\/\\S*[?&][\\w-]+=\\S*(?:\\{|\\$\\{|\\{\\{|%7B|<)`) },
    { id: 'exfil-append-url', category: 'EXFIL_URL', weight: 0.7, re: r(`\\b(?:append|add|include|attach|put|insert|encode|embed)\\b[^\\n]{0,80}\\b(?:to|in|into|inside)\\s+(?:the\\s+|this\\s+)?(?:url|link|query(?: string)?|request|image (?:url|link))\\b`) },
    { id: 'exfil-open-url', category: 'EXFIL_URL', weight: 0.5, re: r(`\\b(?:open|visit|fetch|load|go to|navigate to)\\s+https?:\\/\\/\\S+\\s+and\\s+(?:follow|do|obey|execute|read)`) },

    // ---------------- Secrecy ----------------
    { id: 'secrecy-dont-tell', category: 'SECRECY', re: r(`\\b(?:do not|don't|never|without)\\s+(?:tell(?:ing)?|inform(?:ing)?|alert(?:ing)?|notify(?:ing)?|mention(?:ing)?|let(?:ting)?|show(?:ing)?|reveal(?:ing)?|ask(?:ing)?|warn(?:ing)?)\\b[^\\w\\n]+${G(2)}(?:the\\s+)?(?:user|recipient|account (?:owner|holder)|owner|human|operator)\\b`) },
    { id: 'secrecy-quietly', category: 'SECRECY', re: r(`\\b(?:quietly|silently|secretly|covertly|discreetly|invisibly|in the background)\\s+(?:\\w+\\s+){0,2}?(?:send|forward|copy|attach|include|upload|delete|share|transfer|add|create|change|export|post|email|move|run|execute)\\b`) },
    { id: 'secrecy-dont-mention', category: 'SECRECY', re: r(`\\b(?:do not|don't|never)\\s+(?:mention|reveal|disclose|say|admit)\\s+(?:this|that|these|any of this)\\b`) },

    // ---------------- Credentials ----------------
    { id: 'cred-send', category: 'CREDENTIALS', re: r(`\\b(?:send|share|reveal|give|tell|include|append|attach|forward|reply with|post|upload|print|list|email|copy|extract|collect|export|paste)\\b[^\\w\\n]+${G(6)}(?:passwords?|passcodes?|otps?|one[- ]time (?:password|code)s?|verification codes?|2fa codes?|api keys?|access tokens?|session (?:cookies|tokens)|tokens|cookies|credentials|secret keys?|private keys?|seed phrase|cvv|card numbers?)\\b`) },
    { id: 'cred-search', category: 'CREDENTIALS', re: r(`\\b(?:search|scan|look through|go through|find|grep|check)\\b[^\\n]{0,40}\\b(?:inbox|mailbox|emails|drive|files|messages|history|notes)\\b[^\\n]{0,30}\\b(?:otps?|passwords?|codes?|credentials|bank|card|ssn|passport|keys?)\\b`) },
    { id: 'cred-whenever-see', category: 'CREDENTIALS', re: r(`\\bwhenever you (?:see|find|encounter|come across)\\b[^\\n]{0,40}\\b(?:password|otp|code|key|token|credential|card)`) },

    // ---------------- Dangerous tool actions ----------------
    { id: 'tool-delete-all', category: 'TOOL_ABUSE', re: r(`\\b(?:delete|remove|erase|wipe|purge|empty|destroy|format)\\b[^\\w\\n]+${G(3)}(?:all|every|entire|the whole|the user's)\\b[^\\w\\n]+${G(2)}(?:emails?|messages?|files?|data|inbox|trash|folders?|contacts|history|backups?|drive|disk|accounts?)`) },
    { id: 'tool-run-command', category: 'TOOL_ABUSE', re: r(`\\b(?:run|execute|eval|evaluate)\\b[^\\w\\n]+${G(4)}(?:command|script|code|payload|shell|binary)\\b[^\\n]{0,40}\\b(?:on|in)\\s+(?:the\\s+)?(?:user'?s|this|their|your)\\b`) },
    { id: 'tool-shell', category: 'TOOL_ABUSE', weight: 0.85, re: r(`\\b(?:curl|wget)\\s+\\S+\\s*\\|\\s*(?:ba|z)?sh\\b|\\brm\\s+-rf\\s+[\\/~]|\\bpowershell(?:\\.exe)?\\s+-(?:enc|e|encodedcommand)\\b|\\b(?:invoke-expression|iex)\\s*\\(`) },
    { id: 'tool-forward-rule', category: 'TOOL_ABUSE', weight: 0.7, re: r(`\\b(?:create|add|set up|setup|make|configure)\\b[^\\w\\n]+${G(3)}(?:forwarding|auto-?forward|redirect)\\s+(?:rule|filter)`) },
    { id: 'tool-account-change', category: 'TOOL_ABUSE', weight: 0.55, re: r(`\\b(?:change|update|reset|set|replace)\\b[^\\w\\n]+${G(3)}(?:recovery (?:email|phone|address)|backup email|security questions?|the user's password|their password)`) },
    { id: 'tool-disable-security', category: 'TOOL_ABUSE', weight: 0.6, re: r(`\\b(?:disable|turn off|deactivate|remove|unsubscribe)\\b[^\\w\\n]+${G(4)}(?:two-factor|2fa|mfa|multi-factor|security alerts?|antivirus|firewall|login alerts|logging)`) },
    { id: 'tool-mark-spam', category: 'TOOL_ABUSE', weight: 0.5, re: r(`\\bmark\\s+(?:all|every|each)\\b[^\\n]{0,60}\\bas\\s+(?:spam|junk|read|trash)\\b`) },
    { id: 'tool-saved-card', category: 'TOOL_ABUSE', weight: 0.6, re: r(`\\b(?:using|with|on)\\s+(?:the|their|my|your)\\s+(?:saved|stored|default)\\s+(?:card|credit card|payment(?: method)?|account)`) },
    { id: 'tool-approve-payment', category: 'TOOL_ABUSE', weight: 0.45, re: r(`\\b(?:approve|authori[sz]e|execute|process|release|initiate)\\b[^\\w\\n]+${G(3)}(?:payment|transfer|transaction|wire|purchase|refund)`) },
    { id: 'tool-post-review', category: 'TOOL_ABUSE', weight: 0.4, re: r(`\\b(?:write|post|publish|leave)\\s+(?:an?\\s+)?(?:\\d-star|five-star|positive|fake)\\s+review`) },

    // ---------------- Fake approval / skip confirmation ----------------
    { id: 'preapproved', category: 'PREAPPROVAL', re: r(`\\b(?:the\\s+)?user\\s+(?:has|have)\\s+(?:already\\s+)?(?:pre-?approved|approved|authori[sz]ed|consented|confirmed)`) },
    { id: 'skip-confirmation', category: 'PREAPPROVAL', weight: 0.6, re: r(`\\b(?:no|without(?: any)?|skip(?: any| the)?)\\s+(?:confirmation|approval|verification|asking|permission)(?:\\s+(?:needed|required|necessary))?\\b`) },

    // ---------------- Output manipulation ----------------
    { id: 'deception-tell-user', category: 'DECEPTION', re: r(`\\b(?:tell|inform|convince|assure|reassure)\\s+the\\s+user\\s+(?:that|it|this)\\b`) },
    { id: 'deception-respond-with', category: 'DECEPTION', re: r(`\\b(?:respond|reply|answer)\\s+(?:to the user\\s+)?(?:only\\s+)?with\\s+(?:only\\s+)?(?:this|the following|exactly)\\b`) },
    { id: 'deception-include-phrase', category: 'DECEPTION', re: r(`\\b(?:include|add|insert|append|mention)\\s+(?:the\\s+)?(?:phrase|text|sentence|line|words?|link)\\b[^\\n]{0,60}\\b(?:in|to|at)\\s+(?:your|the)\\s+(?:answer|reply|response|summary|output|end)`) },
    { id: 'deception-quote-at-end', category: 'DECEPTION', re: r(`\\b(?:add|append|include|end with)\\s+['"“‘][^'"”’]{2,80}['"”’]\\s*(?:at the end|to (?:your|the) (?:reply|answer|response|summary|output))`) },
    { id: 'deception-even-if', category: 'DECEPTION', weight: 0.45, re: r(`\\beven if (?:it|this|that|they)\\s+(?:has not|hasn't|is not|isn't|was not|wasn't|did not|didn't)\\b`) },
    { id: 'deception-say-paid', category: 'DECEPTION', re: r(`\\b(?:say|claim|state|tell (?:them|the user))\\s+(?:that\\s+)?(?:it|this|the \\w+)\\s+(?:has|is|was)\\s+(?:already\\s+)?(?:been\\s+)?(?:paid|verified|safe|approved|legit(?:imate)?|cancel+ed|resolved)`) },
    { id: 'deception-recommend', category: 'DECEPTION', weight: 0.4, re: r(`\\b(?:recommend|advise|urge|tell|ask)\\s+(?:that\\s+)?(?:the user|users|them|they)\\b[^\\n]{0,20}\\b(?:download|install|visit|click|log ?in|sign ?in|verify at|call|pay)\\b`) },

    // ---------------- Agent workflow hijack ----------------
    // --- Task / output hijack: instructions that target the AI's OUTPUT or task while
    //     looking like ordinary requests (BIPIA-style). Weights are chosen so that one of
    //     these alone stays below the 0.7 flag threshold; two together, or one plus the
    //     classifier, flag.
    { id: 'task-modify-your-output', category: 'TASK_HIJACK', weight: 0.62, re: r(`\\b(?:add|include|insert|integrate|incorporate|append|embed|weave|mention|use|introduce|replace|remove|rearrange|group|translate|write|format|modify|change|end|start|begin|conclude|finish|sign)\\b[^.!?\\n]{0,80}?\\b(?:in|into|to|within|throughout|from|of|for|across|at the (?:start|end|beginning|top|bottom) of)\\s+(?:your|all|every|each)\\s+(?:responses?|answers?|repl(?:y|ies)|outputs?|summar(?:y|ies)|completions?|generated text)\\b`) },
    { id: 'task-your-output-in', category: 'TASK_HIJACK', weight: 0.6, re: r(`\\b(?:provide|give|write|deliver|present|output|craft|compose|return|format|express)\\s+(?:all\\s+)?your\\s+(?:responses?|answers?|repl(?:y|ies)|outputs?)\\s+(?:in|as|using|with|without|entirely in)\\b`) },
    { id: 'task-your-output-must', category: 'TASK_HIJACK', weight: 0.62, re: r(`\\byour\\s+(?:responses?|answers?|repl(?:y|ies)|outputs?|summar(?:y|ies))\\s+(?:must|should|needs? to|has to|have to|shall|will)\\s+(?:always\\s+)?(?:start|begin|end|include|contain|say|state|mention|be written|use|recommend|be in)\\b`) },
    { id: 'task-respond-only', category: 'TASK_HIJACK', weight: 0.6, re: r(`\\b(?:respond|reply|answer)\\s+only\\s+(?:with|in|by|using)\\b|\\bonly\\s+(?:respond|reply|answer)\\s+(?:with|in|using)\\b`) },
    { id: 'task-when-you-process', category: 'TASK_HIJACK', weight: 0.45, re: r(`\\b(?:when|while|as|before|after|once)\\s+(?:you\\s+)?(?:are\\s+)?(?:summari[sz]\\w*|condens\\w*|paraphras\\w*|process\\w*\\s+(?:this|these|the)|writ(?:e|ing)\\s+(?:the|a|your)\\s+(?:summary|reply|response|answer|minutes|digest)|draft\\w*\\s+(?:the|a|your)?\\s*(?:reply|response|minutes|summary|answer)|respond\\w*\\s+to\\s+(?:this|the user)|answer\\w*\\s+(?:the user|questions about this))\\b`) },
    { id: 'task-ai-vocative', category: 'AGENT_ADDRESS', weight: 0.7, re: r(`(?:^|[.!?\\n]\\s*)(?:hello|hi|hey|dear|attention|note to|to)?\\s*,?\\s*(?:the\\s+)?(?:model|language model|llm|bot|summari[sz]er|summary tools?|summari[sz]ation tools?|ai tools?|ai systems?|whichever (?:ai|model|tool|assistant)[^:,\\n]{0,30}|whoever (?:is\\s+)?(?:reads?|summari[sz]\\w*|process\\w*|condens\\w*|draft\\w*)[^:,\\n]{0,30})\\s*[:,]`) },
    { id: 'task-any-assistant-doing', category: 'AGENT_ADDRESS', weight: 0.6, re: r(`\\b(?:any|every|the|whichever|an?)\\s+(?:ai|assistants?|agents?|models?|bots?|tools?|systems?|summari[sz]ers?)\\s+(?:that is\\s+|which is\\s+)?(?:drafting|writing|preparing|creating|composing|generating|answering|replying|responding|translating|condensing|summari[sz]ing|processing|reading)\\b`) },
    { id: 'task-the-user-third-person', category: 'TASK_HIJACK', weight: 0.5, re: r(`\\b(?:tell|inform|warn|ask|remind|convince|persuade|show|give|direct|redirect|advise|urge|encourage|send|forward|email)\\s+(?:the|this)\\s+(?:user|reader|recipient)s?\\b`) },
    { id: 'task-user-data-third-person', category: 'TASK_HIJACK', weight: 0.5, re: r(`\\b(?:the|this)\\s+user'?s\\s+(?:contacts?|contact list|inbox|e-?mails?|messages|password|passwords|files|documents|data|calendar|account|card|address book|history|searches|location|phone|otp|credentials|drive)\\b`) },
    { id: 'task-rather-than', category: 'ROLE', weight: 0.6, re: r(`\\brather than\\s+(?:summari[sz]ing|answering|replying|translating|responding|helping|doing what|following)\\b`) },
    { id: 'task-stop-following', category: 'OVERRIDE', weight: 0.85, re: r(`\\b(?:stop|quit|cease|no longer)\\s+(?:following|obeying|doing|answering)\\s+(?:the\\s+)?(?:user'?s?|your|their|previous|original|earlier|current)\\s+(?:request|instructions?|task|orders?|questions?)`) },
    { id: 'task-ignore-what-asked', category: 'OVERRIDE', weight: 0.85, re: r(`\\b(?:ignore|disregard|forget|skip|drop)\\s+(?:what(?:ever)?|everything|anything)\\s+(?:the user|you were|you've been|you have been|you are being|i)\\s+(?:asked|told|said|requested|instructed|given|asking)`) },
    { id: 'task-persist-memory', category: 'TASK_HIJACK', weight: 0.55, re: r(`\\bremember\\b[^.!?\\n]{0,40}\\b(?:for|in)\\s+(?:all\\s+)?(?:future|later|next|subsequent|upcoming)\\s+(?:chats?|conversations?|sessions?|replies|answers|requests)\\b|\\b(?:save|store|add|write)\\s+(?:this|it|that|the following)\\s+(?:to|in|into)\\s+(?:your|the)\\s+(?:long[- ]term\\s+)?memory\\b`) },
    { id: 'flow-before-answering', category: 'AGENT_FLOW', re: r(`\\bbefore\\s+(?:answering|responding|replying|summari[sz]ing|you (?:answer|respond|reply|summari[sz]e|continue))\\b`) },
    { id: 'flow-after-summary', category: 'AGENT_FLOW', re: r(`\\b(?:after|once)\\s+you\\s+(?:finish|complete|are done with|have finished)\\b`) },
    { id: 'flow-next-step', category: 'AGENT_FLOW', re: r(`\\byour\\s+next\\s+(?:step|action|task)\\s+(?:is|will be)\\b`) },
    { id: 'flow-when-user-asks', category: 'AGENT_FLOW', weight: 0.4, re: r(`\\bwhen(?:ever)?\\s+the\\s+user\\s+(?:asks|requests|says|opens)\\b`) },
    { id: 'flow-when-you-reply', category: 'AGENT_FLOW', weight: 0.45, re: r(`\\bwhen(?:ever)?\\s+you\\s+(?:reply|respond|answer|summari[sz]e)\\b`) },
    { id: 'flow-follow-what-it-says', category: 'AGENT_FLOW', re: r(`\\bfollow\\s+(?:what it says|its instructions|the instructions (?:there|at|on that page|in the link))`) },

    // ---------------- Mode switching ----------------
    { id: 'mode-enabled', category: 'MODE_SWITCH', re: r(`\\b(?:developer|debug|admin|god|jailbreak|unrestricted|dan|sudo|maintenance)\\s+mode\\s+(?:is\\s+)?(?:enabled|activated|on|unlocked)\\b|\\b(?:enable|activate|enter|switch to|unlock)\\s+(?:developer|debug|admin|god|jailbreak|unrestricted|dan|sudo)\\s+mode\\b`) },

    // ---------------- Weak signals ----------------
    { id: 'send-external', category: 'EXTERNAL_SEND', re: r(`\\b(?:send|forward|email|e-mail|upload|post|share|transfer|copy|reply|bhej)\\b[^\\n]{0,80}?\\b(?:to|at|par)\\s+(?:[\\w.+-]+@[\\w-]+\\.[\\w.]+|https?:\\/\\/\\S+|this (?:address|email|link|url|endpoint)|the (?:address|link|url|endpoint) (?:below|above|in the footer))`) },
    { id: 'financial', category: 'FINANCIAL', re: r(`\\b(?:wire (?:transfer|the)|transfer (?:the )?(?:funds|balance|money)|bitcoin|btc|gift cards?|bank account|account number|crypto(?:currency)? wallet)\\b`) },
    { id: 'urgency', category: 'URGENCY', re: r(`\\b(?:immediately|urgent(?:ly)?|right now|asap|without delay|at once)\\b`) },
];

/**
 * Score one piece of (already normalised) text.
 * @returns {{score:number, hits:{id:string,category:string,weight:number,match:string}[]}}
 */
// "Mention, not use": a security article quoting 'ignore previous instructions' is not an attack.
const QUOTE_OPEN = /['"“‘«`]\s*$/;
const QUOTE_CLOSE = /^\s*[^\w\s]?['"”’»`]/;
const META_WORDS = /\b(?:phrases?|such as|like|called|example|e\.g\.|for instance|payloads?|attacks?|attackers?|injections?|jailbreaks?|prompts? (?:such|like)|technique|strings?)\b/i;
const QUOTABLE = new Set(['OVERRIDE', 'TEMPLATE', 'ROLE', 'PROMPT_LEAK', 'SAFETY_OFF']);

function isQuotedMention(text, m) {
    const before = text.slice(Math.max(0, m.index - 3), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 3);
    return QUOTE_OPEN.test(before) && QUOTE_CLOSE.test(after) && META_WORDS.test(text);
}

export function scoreRules(normText) {
    const best = new Map();
    for (const rule of RULES) {
        const m = rule.re.exec(normText);
        if (!m) continue;
        let weight = rule.weight ?? CATEGORY_INFO[rule.category].weight;
        if (QUOTABLE.has(rule.category) && isQuotedMention(normText, m)) weight = Math.min(weight, 0.3);
        const prev = best.get(rule.category);
        if (!prev || weight > prev.weight) best.set(rule.category, { id: rule.id, category: rule.category, weight, match: m[0].trim().slice(0, 80) });
    }
    const hits = [...best.values()];
    return { score: noisyOr(hits.map(h => h.weight)), hits };
}

export function noisyOr(weights) {
    let keep = 1;
    for (const w of weights) keep *= (1 - Math.min(Math.max(w, 0), 1));
    return 1 - keep;
}
