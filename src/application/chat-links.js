// Links in chat lines and whisper lines (gap D2).
// window.chatLinksCore: a pure part with no DOM. linkRanges(text) gives { start, end, href } for each http:// or
// https:// URL in the text. The tests load this file with node:vm.
// window.chatLinks: the DOM part. apply(span) puts each part of a URL in <a class="chat-link">. One click listener on
// #messages and one on #whisper-lines send the URL to the main process (window.asscrack.openLink). The main process
// checks the URL again (link-policy.mjs). If this listener fails, the navigation lock (desktop-boundary.mjs) still
// stops the click.
// All names stay inside this function: the room window scripts are classic scripts in one global scope.
(function () {
    'use strict';

    // A longer URL gives no link: the main process refuses it (link-policy.mjs), thus a link would not open.
    const MAX_LINK = 2048;
    const TRAILING = '.,;:!?';
    const BRACKETS = { ')': '(', ']': '[', '}': '{' };
    // The scheme must not follow a letter or a digit ("xhttp://" is not a link). The URL ends at a space or at a
    // character that the chat text cannot have in a URL.
    // L2: a bidi control or a zero width character also ends the URL. Thus the link has none of them and its text
    // shows the real order of the address.
    const URL_PATTERN = /(?<![\p{L}\p{N}])https?:\/\/[^\s<>"\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/giu;

    // Cut the punctuation at the end. A closing bracket at the end goes when the URL has no opening bracket of that
    // kind. Repeat until nothing changes ("…/x)." loses the full stop and the bracket).
    function trimEnd(url) {
        let value = url;
        for (;;) {
            const last = value.at(-1);
            if (last !== undefined && TRAILING.includes(last)) value = value.slice(0, -1);
            else if (last in BRACKETS && !value.includes(BRACKETS[last])) value = value.slice(0, -1);
            else return value;
        }
    }

    function hasHost(href) {
        try {
            const url = new URL(href);
            return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
        } catch {
            return false;
        }
    }

    function linkRanges(text) {
        const value = String(text ?? '');
        const out = [];
        for (const match of value.matchAll(URL_PATTERN)) {
            const href = trimEnd(match[0]);
            if (href.length > MAX_LINK || !hasHost(href)) continue;
            out.push({ start: match.index, end: match.index + href.length, href });
        }
        return out;
    }

    const MAX_FORMAT_DEPTH = 4;
    const URL_AT = /https?:\/\/[^\s<>"\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/iy;

    function pushText(tokens, text) {
        if (!text) return;
        const prev = tokens.at(-1);
        if (prev && prev.type === 'text') prev.value += text;
        else tokens.push({ type: 'text', value: text });
    }

    function parseFormatting(text, depth = 0) {
        const value = String(text ?? '');
        if (!value) return [];
        if (depth >= MAX_FORMAT_DEPTH) return [{ type: 'text', value }];
        const tokens = [];
        let noFence = false;
        let noCode = false;
        let noSpoiler = false;
        let noBold = false;
        let noItalic = false;
        let i = 0;

        while (i < value.length) {
            if (!noFence && value.startsWith('```', i)) {
                const close = value.indexOf('```', i + 3);
                if (close === -1) {
                    noFence = true;
                } else {
                    const inner = value.slice(i + 3, close)
                        .replace(/^[a-zA-Z0-9_+-]*\r?\n/, '')
                        .replace(/\r?\n$/, '');
                    tokens.push({ type: 'codeblock', value: inner });
                    i = close + 3;
                    continue;
                }
            }

            if (!noCode && value[i] === '`') {
                const close = value.indexOf('`', i + 1);
                if (close === -1) {
                    noCode = true;
                } else {
                    const nl = value.indexOf('\n', i + 1);
                    if ((nl === -1 || close < nl) && close > i + 1) {
                        tokens.push({ type: 'code', value: value.slice(i + 1, close) });
                        i = close + 1;
                        continue;
                    }
                }
            }

            if ((value[i] === 'h' || value[i] === 'H') && (i === 0 || !/[\p{L}\p{N}]/u.test(value[i - 1]))) {
                URL_AT.lastIndex = i;
                const match = URL_AT.exec(value);
                if (match) {
                    const href = trimEnd(match[0]);
                    if (href.length <= MAX_LINK && hasHost(href)) {
                        pushText(tokens, href);
                        i += href.length;
                        continue;
                    }
                }
            }

            if (!noSpoiler && value.startsWith('||', i)) {
                const close = value.indexOf('||', i + 2);
                if (close === -1) {
                    noSpoiler = true;
                } else if (close > i + 2) {
                    tokens.push({ type: 'spoiler', children: parseFormatting(value.slice(i + 2, close), depth + 1) });
                    i = close + 2;
                    continue;
                }
            }

            if (!noBold && value.startsWith('**', i)) {
                const close = value.indexOf('**', i + 2);
                if (close === -1) {
                    noBold = true;
                } else if (close === i + 2) {
                    let end = i + 2;
                    while (value[end] === '*') end++;
                    pushText(tokens, value.slice(i, end));
                    i = end;
                    continue;
                } else {
                    tokens.push({ type: 'bold', children: parseFormatting(value.slice(i + 2, close), depth + 1) });
                    i = close + 2;
                    continue;
                }
            }

            if (!noItalic && value[i] === '*' && value[i + 1] !== '*' && i + 1 < value.length && !/\s/.test(value[i + 1])) {
                let close = -1;
                for (let j = i + 1; j < value.length; j++) {
                    if (value[j] !== '*') continue;
                    if (value[j + 1] === '*') {
                        while (value[j + 1] === '*') j++;
                        continue;
                    }
                    if (!/\s/.test(value[j - 1])) {
                        close = j;
                        break;
                    }
                }
                if (close === -1) {
                    noItalic = true;
                } else {
                    tokens.push({ type: 'italic', children: parseFormatting(value.slice(i + 1, close), depth + 1) });
                    i = close + 1;
                    continue;
                }
            }

            pushText(tokens, value[i]);
            i++;
        }
        return tokens;
    }

    window.chatLinksCore = Object.freeze({ MAX_LINK, linkRanges, parseFormatting });

    if (typeof document === 'undefined') return;

    // ---- DOM part ----

    function isLink(node) {
        return node?.nodeType === 1 && node.tagName === 'A' && node.classList.contains('chat-link');
    }

    function isCode(node) {
        return node?.nodeType === 1 && (node.tagName === 'CODE' || node.tagName === 'PRE');
    }

    function isFormatted(node) {
        return node?.nodeType === 1 && (node.tagName === 'STRONG' || node.tagName === 'EM' || isCode(node) || node.classList.contains('chat-spoiler'));
    }

    function isQmark(node) {
        return node?.nodeType === 1 && node.classList.contains('qmark');
    }

    function buildFormattedNodes(doc, tokens, focusable) {
        const out = [];
        for (const token of tokens) {
            if (token.type === 'text') {
                out.push(doc.createTextNode(token.value));
            } else if (token.type === 'bold' || token.type === 'italic') {
                const el = doc.createElement(token.type === 'bold' ? 'strong' : 'em');
                for (const child of buildFormattedNodes(doc, token.children, focusable)) el.appendChild(child);
                out.push(el);
            } else if (token.type === 'code') {
                const code = doc.createElement('code');
                code.className = 'chat-code';
                code.textContent = token.value;
                out.push(code);
            } else if (token.type === 'codeblock') {
                const pre = doc.createElement('pre');
                pre.className = 'chat-codeblock';
                const code = doc.createElement('code');
                code.textContent = token.value;
                pre.appendChild(code);
                out.push(pre);
            } else if (token.type === 'spoiler') {
                const spoiler = doc.createElement('span');
                spoiler.className = 'chat-spoiler';
                spoiler.setAttribute('role', 'button');
                spoiler.setAttribute('aria-label', 'Spoiler, click to reveal');
                spoiler.setAttribute('aria-expanded', 'false');
                if (!focusable) spoiler.tabIndex = -1;
                spoiler.addEventListener('click', event => {
                    if (spoiler.classList.contains('revealed')) return;
                    spoiler.classList.add('revealed');
                    spoiler.setAttribute('aria-expanded', 'true');
                    event.preventDefault();
                    event.stopPropagation();
                });
                spoiler.addEventListener('keydown', event => {
                    if ((event.key === 'Enter' || event.key === ' ') && !spoiler.classList.contains('revealed')) {
                        spoiler.classList.add('revealed');
                        spoiler.setAttribute('aria-expanded', 'true');
                        event.preventDefault();
                        event.stopPropagation();
                    }
                });
                for (const child of buildFormattedNodes(doc, token.children, focusable)) spoiler.appendChild(child);
                out.push(spoiler);
            }
        }
        return out;
    }

    function makeLink(doc, href, text, focusable) {
        const link = doc.createElement('a');
        link.className = 'chat-link';
        // A chat line link is not a tab stop (polish report N01: no tab stops in the rows). The keyboard uses the
        // row action "Open link". A whisper line link stays a tab stop: the whisper pane has no row menu.
        if (!focusable) link.tabIndex = -1;
        link.setAttribute('href', href);
        // The parsed form: a look-alike host shows as xn--….
        let title = href;
        try { title = new URL(href).href; } catch {}
        link.setAttribute('title', title);
        link.setAttribute('rel', 'noreferrer');
        link.append(text);
        return link;
    }

    // Put the parts of one text node that are in a range into links. start: the offset of the node in the span.
    function wrap(node, start, ranges, focusable) {
        const data = node.data;
        const end = start + data.length;
        const doc = node.ownerDocument;
        const parts = [];
        let at = start;
        for (const range of ranges) {
            if (range.end <= at || range.start >= end) continue;
            const from = Math.max(range.start, at);
            const to = Math.min(range.end, end);
            if (from > at) parts.push(doc.createTextNode(data.slice(at - start, from - start)));
            parts.push(makeLink(doc, range.href, data.slice(from - start, to - start), focusable));
            at = to;
        }
        if (parts.length === 0) return;
        if (at < end) parts.push(doc.createTextNode(data.slice(at - start)));
        const parent = node.parentNode;
        for (const part of parts) parent.insertBefore(part, node);
        parent.removeChild(node);
    }

    // Format chat text and linkify URLs of a span using DOM nodes and textContent only.
    // A second call changes nothing: already-formatted or linked nodes stay as they are.
    function apply(span, options = {}) {
        if (!span || typeof span.textContent !== 'string') return;
        const focusable = options.focusable === true;
        const doc = span.ownerDocument;
        const formatTexts = [];
        (function collectFormat(node, skip) {
            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === 3) {
                    if (!skip) formatTexts.push(child);
                } else if (child.nodeType === 1) {
                    collectFormat(child, skip || isLink(child) || isFormatted(child) || isQmark(child));
                }
            }
        })(span, false);
        for (const node of formatTexts) {
            const tokens = parseFormatting(node.data);
            if (!tokens.some(t => t.type !== 'text')) continue;
            const parent = node.parentNode;
            for (const part of buildFormattedNodes(doc, tokens, focusable)) parent.insertBefore(part, node);
            parent.removeChild(node);
        }

        const ranges = linkRanges(span.textContent);
        if (ranges.length === 0) return;
        let offset = 0;
        const texts = [];
        (function visit(node, skip) {
            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === 3) {
                    if (!skip) texts.push({ node: child, start: offset });
                    offset += child.data.length;
                } else if (child.nodeType === 1) visit(child, skip || isLink(child) || isCode(child));
            }
        })(span, false);
        for (const { node, start } of texts) wrap(node, start, ranges, focusable);
    }

    function open(href) {
        if (typeof href !== 'string' || !href) return false;
        Promise.resolve(window.asscrack?.openLink?.(href)).catch(err => console.warn('Open link failed:', err?.message ?? err));
        return true;
    }

    function onClick(event) {
        const link = event.target?.closest?.('a.chat-link');
        if (!link) return;
        event.preventDefault();
        open(link.getAttribute('href'));
    }

    // The row action "Open link": the first link of the row.
    function firstLink(row) {
        return row?.querySelector?.('a.chat-link')?.getAttribute('href') ?? null;
    }

    for (const id of ['messages', 'whisper-lines']) document.getElementById(id)?.addEventListener('click', onClick);

    window.chatLinks = Object.freeze({ apply, firstLink, openFirst: row => open(firstLink(row)) });
})();
