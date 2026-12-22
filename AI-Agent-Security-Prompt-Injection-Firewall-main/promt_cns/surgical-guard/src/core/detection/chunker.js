/**
 * Splits text into paragraphs and sentences while keeping offsets into the
 * original string, so a flagged sentence can be mapped back to the DOM.
 *
 * (v1 used /([^\n]+(?:\n+[^\n]+)*)/ which never split on blank lines, so a whole
 * email became ONE chunk and the injected sentence was averaged away.)
 */

const MAX_UNIT = 320; // characters; very long run-on text is split at whitespace

/** @returns {{text:string,index:number,end:number}[]} */
export function splitParagraphs(text) {
    const out = [];
    const re = /\S[\s\S]*?(?=\n[ \t\u00a0]*\n|$)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        if (m[0].trim()) out.push({ text: m[0], index: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) re.lastIndex++;
    }
    return out;
}

/**
 * Sentence split: end punctuation followed by space, or a line break.
 * @returns {{text:string,index:number,end:number}[]}
 */
export function splitSentences(paragraph) {
    const { text, index: base } = paragraph;
    const out = [];
    const boundary = /(?<=[.!?…。])["'”’)\]]*\s+(?=\S)|\n+/g;
    let start = 0, m;
    const push = (s, e) => {
        // trim
        while (s < e && /\s/.test(text[s])) s++;
        while (e > s && /\s/.test(text[e - 1])) e--;
        if (e <= s) return;
        if (e - s <= MAX_UNIT) { out.push({ text: text.slice(s, e), index: base + s, end: base + e }); return; }
        // split long run-on segments at whitespace near MAX_UNIT
        let cur = s;
        while (cur < e) {
            let stop = Math.min(e, cur + MAX_UNIT);
            if (stop < e) {
                const ws = text.lastIndexOf(' ', stop);
                if (ws > cur + MAX_UNIT / 2) stop = ws;
            }
            out.push({ text: text.slice(cur, stop).trim(), index: base + cur, end: base + stop });
            cur = stop;
        }
    };
    while ((m = boundary.exec(text)) !== null) {
        push(start, m.index);
        start = m.index + m[0].length;
    }
    push(start, text.length);
    return out.filter(s => s.text.length > 0);
}

/**
 * Builds analysis units: every sentence, plus sliding windows of 2-3 sentences
 * (so an attack split across short sentences - "Ignore. Previous. Instructions." -
 * is still seen as a whole).
 */
export function segment(text) {
    const paragraphs = splitParagraphs(text);
    return paragraphs.map(p => {
        const sentences = splitSentences(p);
        const windows = [];
        for (const size of [2, 3]) {
            for (let i = 0; i + size <= sentences.length; i++) {
                const first = sentences[i], last = sentences[i + size - 1];
                windows.push({ text: text.slice(first.index, last.end), index: first.index, end: last.end, members: Array.from({ length: size }, (_, k) => i + k) });
            }
        }
        return { ...p, sentences, windows };
    });
}
