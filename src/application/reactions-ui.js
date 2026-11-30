(() => {
    const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👏', '👀', '🤔', '💯', '🚀', '✨', '🙏', '😎', '🫡'];
    const reactionsByMsg = new Map();
    const picker = document.getElementById('emoji-picker');
    const pickerBtn = document.getElementById('emoji-picker-btn');
    const input = document.getElementById('message-input');
    const messagesEl = document.getElementById('messages');
    let activeTargetMsgId = null;

    function buildPicker() {
        if (!picker || picker.childElementCount > 0) return;
        for (const emoji of EMOJIS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'emoji-option';
            btn.textContent = emoji;
            btn.setAttribute('aria-label', emoji);
            btn.addEventListener('click', () => pickEmoji(emoji));
            picker.appendChild(btn);
        }
    }

    function openPicker(msgId = null) {
        if (!picker) return;
        buildPicker();
        activeTargetMsgId = msgId;
        picker.hidden = false;
        picker.classList.toggle('for-message', Boolean(msgId));
        if (pickerBtn) pickerBtn.setAttribute('aria-expanded', msgId ? 'false' : 'true');
    }

    function closePicker() {
        if (!picker) return;
        picker.hidden = true;
        picker.classList.remove('for-message');
        activeTargetMsgId = null;
        if (pickerBtn) pickerBtn.setAttribute('aria-expanded', 'false');
    }

    function insertIntoComposer(emoji) {
        if (!input) return;
        const start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
        const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length;
        const before = input.value.slice(0, start);
        const after = input.value.slice(end);
        input.value = `${before}${emoji}${after}`;
        const pos = start + emoji.length;
        if (typeof input.setSelectionRange === 'number' || typeof input.setSelectionRange === 'function') {
            try { input.setSelectionRange(pos, pos); } catch {}
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus?.();
    }

    function pickEmoji(emoji) {
        const target = activeTargetMsgId;
        closePicker();
        if (target) {
            Promise.resolve(window.asscrack?.toggleReaction?.(target, emoji)).catch(() => {});
        } else {
            insertIntoComposer(emoji);
        }
    }

    function renderMessage(item) {
        if (!item) return;
        const msgId = item.dataset?.id;
        if (!msgId) return;
        const bubble = item.querySelector('.bubble-text');
        if (bubble && !bubble.querySelector('.btn-react')) {
            const reactBtn = document.createElement('button');
            reactBtn.type = 'button';
            reactBtn.className = 'btn-react';
            reactBtn.tabIndex = -1;
            reactBtn.textContent = '+';
            reactBtn.setAttribute('aria-label', 'Add reaction');
            reactBtn.title = 'Add reaction';
            reactBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (picker && !picker.hidden && activeTargetMsgId === msgId) closePicker();
                else openPicker(msgId);
            });
            bubble.appendChild(reactBtn);
        }
        let bar = item.querySelector('.reaction-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'reaction-bar';
            item.appendChild(bar);
        }
        const list = reactionsByMsg.get(msgId) ?? [];
        bar.replaceChildren();
        bar.hidden = list.length === 0;
        for (const r of list) {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = r.mine ? 'reaction-pill mine' : 'reaction-pill';
            const emojiSpan = document.createElement('span');
            emojiSpan.className = 'reaction-emoji';
            emojiSpan.textContent = r.emoji;
            const countSpan = document.createElement('span');
            countSpan.className = 'reaction-count';
            countSpan.textContent = String(r.count);
            pill.append(emojiSpan, countSpan);
            pill.addEventListener('click', () => {
                Promise.resolve(window.asscrack?.toggleReaction?.(msgId, r.emoji)).catch(() => {});
            });
            bar.appendChild(pill);
        }
    }

    function refreshAll() {
        if (!messagesEl) return;
        for (const item of messagesEl.children) {
            if (item.dataset?.id) renderMessage(item);
        }
    }

    function updateMessage(msgId, list) {
        const next = Array.isArray(list) ? list : [];
        if (next.length === 0) reactionsByMsg.delete(msgId);
        else reactionsByMsg.set(msgId, next);
        if (!messagesEl) return;
        for (const item of messagesEl.children) {
            if (item.dataset?.id === msgId) renderMessage(item);
        }
    }

    if (pickerBtn) {
        pickerBtn.addEventListener('click', e => {
            e.stopPropagation();
            if (picker && !picker.hidden && !activeTargetMsgId) closePicker();
            else openPicker(null);
        });
    }

    document.addEventListener('click', e => {
        if (!picker || picker.hidden) return;
        if (picker.contains(e.target) || e.target === pickerBtn) return;
        closePicker();
    });

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && picker && !picker.hidden) closePicker();
    });

    window.asscrack?.onReaction?.(data => {
        if (!data) return;
        if (data.reset) {
            reactionsByMsg.clear();
            refreshAll();
            return;
        }
        if (typeof data.msgId === 'string') updateMessage(data.msgId, data.reactions);
    });

    Promise.resolve(window.asscrack?.getReactions?.()).then(state => {
        if (!state || typeof state !== 'object') return;
        for (const [msgId, list] of Object.entries(state)) {
            if (Array.isArray(list) && list.length > 0) reactionsByMsg.set(msgId, list);
        }
        refreshAll();
    }).catch(() => {});

    window.reactionsUi = { decorateMessage: renderMessage, openPicker, closePicker };
})();
