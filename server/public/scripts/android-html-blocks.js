// A display rule can expand a short tag into an entire interactive document.
// Inspect the template before inserting captures. A later rule must never
// start in a script example and finish in the surrounding chat.
const panelStart = /^(\s*)(`{3,}|~{3,})[ \t]*(html)?[ \t]*\r?\n(?=\s*(?:<!doctype\s+html\b|<html\b))/i;
const panelEnd = /<\/html[ \t]*>(\s*)(?:(`{3,}|~{3,})(\s*))?$/i;

export function createAndroidPanelGuard(displayPanels) {
    const panels = [];
    let prefix;
    return {
        protect(template, replacement) {
            const opening = panelStart.exec(template);
            if (!opening || !panelEnd.test(template) || (prefix && replacement.includes(prefix))) return replacement;
            const start = panelStart.exec(replacement);
            const end = panelEnd.exec(replacement);
            if (!start || !end || start[2] !== opening[2]) return replacement;
            const fence = opening[2];
            if (end[2] && (end[2][0] !== fence[0] || end[2].length < fence.length)) return replacement;

            // Only a complete document owned by this replacement may supply
            // a missing fence. Never search the following reply for its end.
            const documentEnd = end.index + end[0].indexOf('>') + 1;
            const body = replacement.slice(start[0].length, documentEnd);
            const closing = end[2] || fence;
            const trailing = end[2] ? end[3] : end[1];
            const newline = start[0].endsWith('\r\n') ? '\r\n' : '\n';
            const gap = end[2] && /\n[ \t]{0,3}$/.test(end[1]) ? end[1] : newline;
            prefix ??= 'STANDROIDPANEL' + crypto.randomUUID().replaceAll('-', '') + 'BLOCK';
            const token = prefix + panels.length + 'END';
            const content = body + gap;
            displayPanels?.add(content);
            panels.push(start[0].slice(start[1].length) + content + closing);
            return start[1] + token + trailing;
        },
        restore(text) {
            if (!panels.length) return text;
            return text.replace(new RegExp(prefix + '(\\d+)END', 'g'), (token, index, offset) => {
                if (!panels[index]) return token;
                const before = offset && text[offset - 1] !== '\n' ? '\n' : '';
                const next = text[offset + token.length];
                const after = next && next !== '\n' && next !== '\r' ? '\n' : '';
                return before + panels[index] + after;
            });
        },
    };
}

/** Keep large HTML documents out of text regexes and Markdown's span parser. */
export function protectAndroidHtmlBlocks(text, { android, render = false, displayPanels = undefined }) {
    const blocks = [];
    const unchanged = { text, restore: value => value };
    if (!android || typeof text !== 'string' || (text.length < 256 * 1024 && !displayPanels?.size)) return unchanged;

    let nonce = 0;
    while (text.includes(`STANDROIDHTML${nonce}BLOCK`)) nonce++;
    const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n/gm;
    const parts = [];
    let copied = 0;
    for (let opening; (opening = fences.exec(text));) {
        const start = fences.lastIndex;
        const closing = new RegExp(`^ {0,3}${opening[1][0]}{${opening[1].length},}[ \\t]*(?:\\r?\\n|$)`, 'gm');
        closing.lastIndex = start;
        const end = closing.exec(text);
        const contentEnd = end ? end.index : text.length;
        const blockEnd = end ? closing.lastIndex : text.length;
        // A closing fence belongs to this block even when it is ordinary code.
        fences.lastIndex = blockEnd;
        if (!/^(?:html)?\s*$/i.test(opening[2])
            || (contentEnd - start < 256 * 1024 && !displayPanels?.has(text.slice(start, contentEnd)))
            || !/<!doctype\s+html\b|<html\b/i.test(text.slice(start, start + 2048))) continue;

        const token = `STANDROIDHTML${nonce}BLOCK${blocks.length}END`;
        const content = text.slice(start, contentEnd);
        blocks.push({ token, value: render
            ? content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
            : text.slice(opening.index, blockEnd) });
        const language = opening[2].trim() ? ' class="html language-html"' : '';
        parts.push(text.slice(copied, opening.index), render ? `<pre><code${language}>${token}</code></pre>\n` : token);
        copied = blockEnd;
    }
    if (!blocks.length) return unchanged;
    parts.push(text.slice(copied));
    return {
        text: parts.join(''),
        restore: value => {
            for (const block of blocks) value = value.replaceAll(block.token, () => block.value);
            return value;
        },
    };
}
