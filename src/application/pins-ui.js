// Per-channel pinned messages strip above #transcript-body.
(() => {
    const bar = document.getElementById('pins-bar');
    const toggle = document.getElementById('pins-toggle');
    const summary = document.getElementById('pins-summary');
    const count = document.getElementById('pins-count');
    const listEl = document.getElementById('pins-list');
    if (!bar || !toggle || !summary || !count || !listEl || !window.asscrack?.getPins) return;

    let state = { available: false, canPin: false, maxPerChannel: 25, channels: {} };
    let expanded = false;

    const activeChannel = () => window.roomChannels?.active?.() ?? 'general';
    const currentPins = () => state.channels?.[activeChannel()] ?? [];

    function jumpTo(id) {
        if (!id || typeof messageList === 'undefined') return false;
        const row = messageList.querySelector('li[data-id="' + CSS.escape(String(id)) + '"]');
        if (!row) {
            window.roomActions?.notice?.('That pinned message is not loaded in this view.');
            return false;
        }
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row.classList.add('pin-flash');
        setTimeout(() => row.classList.remove('pin-flash'), 1600);
        return true;
    }

    function render() {
        const pins = currentPins();
        if (!pins.length) {
            bar.hidden = true;
            listEl.hidden = true;
            listEl.replaceChildren();
            expanded = false;
            toggle.setAttribute('aria-expanded', 'false');
            return;
        }
        bar.hidden = false;
        count.textContent = String(pins.length);
        const latest = pins[pins.length - 1];
        const preview = latest.text ? `${latest.from}: ${latest.text}` : latest.from;
        summary.textContent = expanded ? 'Pinned messages' : `Pinned: ${preview}`;
        toggle.setAttribute('aria-expanded', String(expanded));
        listEl.hidden = !expanded;
        listEl.replaceChildren(...pins.map(pin => {
            const li = document.createElement('li');
            li.className = 'pin-item';
            const jump = document.createElement('button');
            jump.type = 'button';
            jump.className = 'pin-jump';
            jump.textContent = `${pin.from}: ${pin.text || '(attachment)'}`;
            jump.title = 'Jump to pinned message';
            jump.addEventListener('click', () => jumpTo(pin.id));
            li.append(jump);
            if (state.canPin) {
                const unpin = document.createElement('button');
                unpin.type = 'button';
                unpin.className = 'pin-unpin';
                unpin.textContent = 'Unpin';
                unpin.addEventListener('click', async () => {
                    try {
                        await window.asscrack.unpinMessage(pin.id, activeChannel());
                    } catch (err) {
                        window.roomActions?.notice?.(err?.message || 'Could not unpin message.');
                    }
                });
                li.append(unpin);
            }
            return li;
        }));
    }

    toggle.addEventListener('click', () => {
        expanded = !expanded;
        render();
    });

    async function pinRow(row) {
        const id = row?.dataset?.id;
        if (!id) return false;
        const from = row.querySelector('.from')?.textContent ?? '';
        const text = row.querySelector('.text')?.textContent ?? '';
        const time = Number(row.dataset.time) || 0;
        try {
            await window.asscrack.pinMessage({ id, channelId: activeChannel(), from, text, time });
            return true;
        } catch (err) {
            window.roomActions?.notice?.(err?.message || 'Could not pin message.');
            return false;
        }
    }

    async function unpinRow(row) {
        const id = row?.dataset?.id;
        if (!id) return false;
        try {
            await window.asscrack.unpinMessage(id, activeChannel());
            return true;
        } catch (err) {
            window.roomActions?.notice?.(err?.message || 'Could not unpin message.');
            return false;
        }
    }

    window.asscrack.onPins(next => {
        if (next && typeof next === 'object') {
            state = next;
            render();
        }
    });

    window.asscrack.getPins().then(next => {
        if (next && typeof next === 'object') {
            state = next;
            render();
        }
    }).catch(() => {});

    window.roomPins = Object.freeze({
        channelChanged: render,
        isPinned: id => Boolean(id && currentPins().some(pin => pin.id === String(id))),
        canPin: () => Boolean(state.available && state.canPin),
        pinRow,
        unpinRow,
        jumpTo
    });
})();
