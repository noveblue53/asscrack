// Room polls: the #poll-bar above the composer and the /poll command.
// The node keeps the state (src/network/polls.mjs) and sends each new view (onPolls).
(function () {
    const api = window.asscrack;
    const byId = id => document.getElementById(id);
    const bar = byId('poll-bar');
    if (!bar || !api?.onPolls) return;

    const QUESTION_MAX = 120;
    const OPTION_MAX = 80;
    const OPTIONS_MIN = 2;
    const OPTIONS_MAX = 6;
    const COMMAND = /^\/poll(?:\s+([\s\S]*))?$/i;

    let view = null;
    let idle = false;
    const blocks = new Map();
    const seen = new Set();

    function setStatus(text) {
        const status = byId('status');
        if (status) status.textContent = text;
    }

    function errorText(err) {
        return String(err?.message ?? err ?? '').replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
    }

    function nameOf(peerId) {
        if (peerId === view?.self) return (typeof ownName === 'string' && ownName) || 'You';
        const name = typeof peerNames !== 'undefined' ? peerNames.get(peerId) : '';
        return name || String(peerId ?? '').slice(-8);
    }

    function element(tag, className, text) {
        const el = document.createElement(tag);
        el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
    }

    function makeBlock(poll) {
        const block = element('div', 'poll-card');
        block.dataset.id = poll.id;
        block.setAttribute('role', 'group');

        const head = element('div', 'poll-head');
        const question = element('p', 'poll-question');
        const state = element('span', 'poll-state', 'Closed');
        const closeBtn = element('button', 'poll-close', 'Close');
        closeBtn.type = 'button';
        head.append(question, state, closeBtn);

        const optionsEl = element('div', 'poll-options');
        poll.options.forEach((optText, index) => {
            const btn = element('button', 'poll-option');
            btn.type = 'button';
            btn.dataset.option = String(index);
            const label = element('span', 'poll-option-label', optText);
            const count = element('span', 'poll-option-count', '0');
            btn.append(label, count);
            optionsEl.append(btn);
        });

        block.append(head, optionsEl);
        return block;
    }

    function fillBlock(block, poll) {
        block.dataset.open = String(poll.open);
        const from = poll.mine ? 'You' : nameOf(poll.from);
        const question = poll.open
            ? `${from} ${poll.mine ? 'ask' : 'asks'}: ${poll.question}`
            : `${from} asked: ${poll.question}`;
        block.querySelector('.poll-question').textContent = question;
        block.setAttribute('aria-label', question);
        block.querySelector('.poll-state').hidden = poll.open;
        block.querySelector('.poll-close').hidden = !(poll.open && poll.mine);

        const ownVote = poll.votes?.[view.self];
        const buttons = block.querySelectorAll('.poll-option');
        buttons.forEach((btn, index) => {
            const count = poll.counts?.[index] ?? 0;
            btn.disabled = !poll.open;
            btn.setAttribute('aria-pressed', String(ownVote === index));
            btn.querySelector('.poll-option-count').textContent = String(count);
        });
    }

    function ordered() {
        const polls = [...(view?.polls ?? [])];
        return polls.sort((a, b) => (a.open === b.open ? a.openedAt - b.openedAt : a.open ? -1 : 1));
    }

    function render() {
        const polls = ordered();
        const live = new Set(polls.map(p => p.id));
        for (const [id, block] of blocks) {
            if (!live.has(id)) {
                block.remove();
                blocks.delete(id);
            }
        }
        polls.forEach((poll, index) => {
            let block = blocks.get(poll.id);
            if (!block) {
                block = makeBlock(poll);
                blocks.set(poll.id, block);
            }
            fillBlock(block, poll);
            const here = bar.children[index] ?? null;
            if (here !== block) bar.insertBefore(block, here);
        });
        bar.hidden = !polls.length || idle || !!window.idlePeer?.isIdle();
    }

    function cueNew() {
        for (const poll of view?.polls ?? []) {
            if (seen.has(poll.id)) continue;
            seen.add(poll.id);
            if (poll.mine || !poll.open || idle || window.idlePeer?.isIdle()) continue;
            const target = { kind: 'mention', channelId: 'general', id: poll.id, from: poll.from };
            if (window.roomAttention?.wanted(target)) void window.roomAttention.cue('mention', 'message', target);
        }
    }

    function apply(next) {
        if (!next || !Array.isArray(next.polls)) return;
        view = next;
        cueNew();
        render();
    }

    function find(id) {
        return view?.polls.find(p => p.id === id) ?? null;
    }

    async function openPoll(rawBody) {
        const body = String(rawBody ?? '').trim();
        if (!body) {
            setStatus('Usage: /poll Question | Option 1 | Option 2');
            return false;
        }
        if (/[\r\n]/.test(body)) {
            setStatus('A poll must be on one line.');
            return false;
        }
        const parts = body.split('|').map(s => s.trim());
        const question = parts[0] ?? '';
        const options = parts.slice(1);
        if (!question || [...question].length > QUESTION_MAX) {
            setStatus(`Poll question must be 1 to ${QUESTION_MAX} characters.`);
            return false;
        }
        if (options.length < OPTIONS_MIN || options.length > OPTIONS_MAX) {
            setStatus(`A poll must have ${OPTIONS_MIN} to ${OPTIONS_MAX} options.`);
            return false;
        }
        if (options.some(o => !o || [...o].length > OPTION_MAX)) {
            setStatus(`Each option must be 1 to ${OPTION_MAX} characters.`);
            return false;
        }
        try {
            apply(await api.openPoll(question, options));
            setStatus('');
            return true;
        } catch (err) {
            setStatus(`Poll not opened: ${errorText(err)}`);
            return false;
        }
    }

    function command(text) {
        const match = COMMAND.exec(String(text ?? '').trim());
        return match ? openPoll(match[1] ?? '') : false;
    }

    function reset() {
        view = null;
        render();
    }

    bar.addEventListener('click', async event => {
        const target = event.target;
        const block = target?.closest?.('.poll-card');
        const poll = block ? find(block.dataset.id) : null;
        if (!poll?.open) return;
        try {
            const optBtn = target?.closest?.('.poll-option');
            if (optBtn) {
                const index = Number(optBtn.dataset.option);
                if (Number.isInteger(index)) apply(await api.votePoll(poll.id, index));
            } else if (target.classList?.contains('poll-close') && poll.mine) {
                apply(await api.closePoll(poll.id));
            }
        } catch (err) {
            setStatus(`Poll: ${errorText(err)}`);
        }
    });

    api.onPolls(apply);
    api.onPeerName?.(() => render());
    api.onIdlePeer?.(state => {
        idle = state?.idle === true;
        if (!idle) Promise.resolve(api.getPolls?.()).then(apply).catch(() => {});
        render();
    });
    window.pollsUi = { command, openPoll, reset, view: () => view };
})();
