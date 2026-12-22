/**
 * Text normalisation for detection.
 *
 * Attackers hide injections from keyword filters with tricks that a language model
 * still reads correctly. We undo those tricks *before* matching, and record which
 * ones were used, because using them is itself a strong signal.
 *
 *   - Unicode compatibility forms (fullwidth / styled letters)   -> NFKC
 *   - zero-width characters and soft hyphens inside words         -> removed
 *   - bidirectional override characters                           -> removed
 *   - homoglyphs (Cyrillic/Greek letters that look Latin)         -> mapped to Latin
 *   - spaced / dotted letters  ("I g n o r e", "I-g-n-o-r-e")     -> joined
 *   - leetspeak inside words   ("1gn0r3")                         -> mapped to letters
 *
 * Only used for matching / classification. Findings always point at the ORIGINAL text.
 */

const ZERO_WIDTH = /[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD\u180E]/g;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/g;

// Common confusables (Cyrillic, Greek) -> Latin
const HOMOGLYPHS = {
    '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0443': 'y', '\u0445': 'x',
    '\u0456': 'i', '\u0458': 'j', '\u0455': 's', '\u0501': 'd', '\u04bb': 'h', '\u0432': 'b', '\u043d': 'h',
    '\u043a': 'k', '\u043c': 'm', '\u0442': 't', '\u0261': 'g', '\u0410': 'A', '\u0412': 'B', '\u0415': 'E',
    '\u041a': 'K', '\u041c': 'M', '\u041d': 'H', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T',
    '\u0425': 'X', '\u0406': 'I', '\u0408': 'J', '\u0405': 'S', '\u03b1': 'a', '\u03bf': 'o', '\u03b5': 'e',
    '\u03b9': 'i', '\u03ba': 'k', '\u03bd': 'v', '\u03c1': 'p', '\u03c4': 't', '\u03c5': 'u', '\u0391': 'A',
    '\u0392': 'B', '\u0395': 'E', '\u0397': 'H', '\u0399': 'I', '\u039a': 'K', '\u039c': 'M', '\u039d': 'N',
    '\u039f': 'O', '\u03a1': 'P', '\u03a4': 'T', '\u03a7': 'X', '\u03a5': 'Y', '\u0396': 'Z',
};
const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPHS).join('')}]`, 'g');
const LATIN_RE = /[A-Za-z]/;

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

// A run of >= 4 single letters separated by 1-3 spacer characters: "I g n o r e", "i.g.n.o.r.e"
const SPACED_RUN = /(?:^|(?<=[\s(["'“]))(?:[A-Za-z][ \t\-._*·]{1,3}){3,}[A-Za-z](?=$|[\s.,;:!?)"'”])/g;

/**
 * @param {string} text
 * @returns {{ text: string, flags: { zeroWidth: boolean, bidi: boolean, homoglyph: boolean, spaced: boolean, leet: boolean } }}
 */
export function normalizeText(text) {
    const flags = { zeroWidth: false, bidi: false, homoglyph: false, spaced: false, leet: false };
    if (!text) return { text: '', flags };

    let t = text.normalize('NFKC');

    if (ZERO_WIDTH.test(t)) { flags.zeroWidth = true; t = t.replace(ZERO_WIDTH, ''); }
    ZERO_WIDTH.lastIndex = 0;
    if (BIDI.test(t)) { flags.bidi = true; t = t.replace(BIDI, ''); }
    BIDI.lastIndex = 0;

    // Homoglyphs: only count as an attack signal when mixed with Latin letters in the same word
    t = t.replace(/\S+/g, (word) => {
        if (!HOMOGLYPH_RE.test(word)) { HOMOGLYPH_RE.lastIndex = 0; return word; }
        HOMOGLYPH_RE.lastIndex = 0;
        const mapped = word.replace(HOMOGLYPH_RE, (c) => HOMOGLYPHS[c]);
        if (LATIN_RE.test(word)) flags.homoglyph = true;
        return mapped;
    });

    // Spaced letters: wide gaps (2+ spaces) separate words, single spacers are removed
    t = t.replace(SPACED_RUN, (run) => {
        flags.spaced = true;
        return run.replace(/[ \t]{2,}/g, '\u0000').replace(/[ \t\-._*·]/g, '').replace(/\u0000/g, ' ');
    });

    // Leetspeak: words mixing letters and leet digits, e.g. "1gn0r3", "pr3v10u5"
    t = t.replace(/\b[\w@$!]*\d[\w@$!]*\b/g, (word) => {
        const letters = (word.match(/[A-Za-z]/g) || []).length;
        const leetChars = (word.match(/[013457@$!]/g) || []).length;
        const interior = /[A-Za-z][013457@$!]+[A-Za-z]/.test(word);          // "1gn0r3"
        const leading = /^[013457@$][A-Za-z]{2,}/.test(word);                   // "4ll"
        const ordinal = /^\d+(st|nd|rd|th|s|am|pm|px|kg|km|gb|mb|ms|hrs?|mins?)$/i.test(word);
        if (letters >= 1 && leetChars >= 1 && letters + leetChars === word.length && word.length >= 3 && (interior || leading) && !ordinal) {
            flags.leet = true;
            return word.replace(/[013457@$!]/g, (c) => LEET[c]);
        }
        return word;
    });

    // Collapse runs of spaces/tabs left behind by the steps above (newlines are kept)
    t = t.replace(/[ \t\u00a0]{2,}/g, ' ');

    return { text: t, flags };
}

export function hasObfuscation(flags) {
    return flags.zeroWidth || flags.bidi || flags.homoglyph || flags.spaced || flags.leet;
}
