(() => {
    const CATEGORIES = [
        {
            id: 'smileys', label: 'Smileys', icon: '😀',
            items: [
                ['😀', 'grin happy smile'], ['😂', 'joy laugh cry tears'], ['🤣', 'rofl laugh'], ['😊', 'blush smile warm'],
                ['😇', 'angel halo'], ['😍', 'heart eyes love'], ['😘', 'kiss love'], ['😋', 'yum tongue'],
                ['😜', 'wink tongue crazy'], ['🤪', 'zany goofy'], ['😎', 'cool sunglasses'], ['🤓', 'nerd glasses'],
                ['🤩', 'star eyes wow'], ['🥳', 'party celebrate'], ['😏', 'smirk'], ['😒', 'unamused'],
                ['🙄', 'eyeroll'], ['🤔', 'think hmm'], ['🤨', 'suspicious raised eyebrow'], ['😐', 'neutral'],
                ['😑', 'expressionless'], ['😶', 'silent'], ['😬', 'grimace awkward'], ['😌', 'relieved'],
                ['😴', 'sleep tired'], ['🤤', 'drool'], ['😷', 'mask sick'], ['🤒', 'sick fever'],
                ['🤢', 'sick green'], ['🤮', 'vomit'], ['🤯', 'mind blown'], ['😳', 'flushed embarrassed'],
                ['🥺', 'pleading puppy eyes'], ['😢', 'cry sad tear'], ['😭', 'sob cry'], ['😱', 'scream shocked'],
                ['😤', 'huff angry'], ['😡', 'angry mad'], ['🤬', 'swear curse'], ['😈', 'devil'],
                ['💀', 'skull dead'], ['🤡', 'clown'], ['👻', 'ghost'], ['👽', 'alien']
            ]
        },
        {
            id: 'gestures', label: 'Gestures', icon: '👍',
            items: [
                ['👍', 'thumbs up yes like'], ['👎', 'thumbs down no dislike'], ['👏', 'clap applause'], ['🙌', 'hooray hands'],
                ['🤝', 'handshake deal'], ['🙏', 'pray thanks please'], ['👌', 'ok perfect'], ['✌️', 'peace victory'],
                ['🤞', 'fingers crossed luck'], ['🤟', 'love you'], ['🤘', 'rock on'], ['🤙', 'call me shaka'],
                ['👋', 'wave hello bye'], ['💪', 'muscle strong'], ['👀', 'eyes look'], ['🧠', 'brain smart'],
                ['🤦', 'facepalm'], ['🤷', 'shrug idk']
            ]
        },
        {
            id: 'hearts', label: 'Hearts', icon: '❤️',
            items: [
                ['❤️', 'heart love red'], ['🧡', 'orange heart'], ['💛', 'yellow heart'], ['💚', 'green heart'],
                ['💙', 'blue heart'], ['💜', 'purple heart'], ['🖤', 'black heart'], ['🤍', 'white heart'],
                ['💔', 'broken heart'], ['💕', 'two hearts'], ['💖', 'sparkling heart'], ['💘', 'cupid heart'],
                ['💯', '100 hundred perfect'], ['✨', 'sparkles magic'], ['💥', 'boom collision'], ['💢', 'anger'],
                ['💤', 'zzz sleep'], ['💬', 'speech bubble']
            ]
        },
        {
            id: 'animals', label: 'Animals', icon: '🐶',
            items: [
                ['🐶', 'dog puppy'], ['🐱', 'cat kitty'], ['🐭', 'mouse'], ['🐹', 'hamster'],
                ['🐰', 'rabbit bunny'], ['🦊', 'fox'], ['🐻', 'bear'], ['🐼', 'panda'],
                ['🐸', 'frog'], ['🐵', 'monkey'], ['🙈', 'see no evil'], ['🙉', 'hear no evil'],
                ['🙊', 'speak no evil'], ['🐔', 'chicken'], ['🐧', 'penguin'], ['🦆', 'duck'],
                ['🦅', 'eagle'], ['🦉', 'owl'], ['🐝', 'bee'], ['🦋', 'butterfly'],
                ['🐢', 'turtle'], ['🐍', 'snake'], ['🐙', 'octopus'], ['🦈', 'shark']
            ]
        },
        {
            id: 'food', label: 'Food', icon: '🍕',
            items: [
                ['🍕', 'pizza'], ['🍔', 'burger'], ['🍟', 'fries'], ['🌭', 'hotdog'],
                ['🌮', 'taco'], ['🌯', 'burrito'], ['🍣', 'sushi'], ['🍜', 'ramen noodles'],
                ['🍩', 'donut'], ['🍪', 'cookie'], ['🎂', 'cake birthday'], ['🍦', 'ice cream'],
                ['🍎', 'apple'], ['🍌', 'banana'], ['🍓', 'strawberry'], ['🥑', 'avocado'],
                ['☕', 'coffee'], ['🍺', 'beer'], ['🍻', 'cheers beers'], ['🍷', 'wine']
            ]
        },
        {
            id: 'activities', label: 'Activities', icon: '🎉',
            items: [
                ['🎉', 'party tada'], ['🎊', 'confetti'], ['🎈', 'balloon'], ['🎁', 'gift present'],
                ['🏆', 'trophy win'], ['🥇', 'gold medal first'], ['🎮', 'game controller'], ['🎲', 'dice'],
                ['🎵', 'music note'], ['🎶', 'music notes'], ['🎤', 'mic sing'], ['🎧', 'headphones'],
                ['⚽', 'soccer'], ['🏀', 'basketball'], ['🏈', 'football'], ['⚾', 'baseball']
            ]
        },
        {
            id: 'objects', label: 'Objects', icon: '🔥',
            items: [
                ['🔥', 'fire lit hot'], ['⭐', 'star'], ['🌟', 'glowing star'], ['⚡', 'lightning zap'],
                ['🌈', 'rainbow'], ['☀️', 'sun'], ['🌙', 'moon'], ['❄️', 'snow cold'],
                ['🚀', 'rocket launch'], ['✈️', 'plane'], ['🚗', 'car'], ['💡', 'idea lightbulb'],
                ['🔔', 'bell'], ['📌', 'pin'], ['🔒', 'lock'], ['🔑', 'key'],
                ['✅', 'check yes'], ['❌', 'cross no'], ['⚠️', 'warning'], ['❓', 'question']
            ]
        }
    ];
    const ALL_ITEMS = CATEGORIES.flatMap(c => c.items);
    const reactionsByMsg = new Map();
    const picker = document.getElementById('emoji-picker');
    const pickerBtn = document.getElementById('emoji-picker-btn');
    const input = document.getElementById('message-input');
    const messagesEl = document.getElementById('messages');
    let activeTargetMsgId = null;
    let activeCategory = CATEGORIES[0].id;
    let searchInput = null;
    let tabsEl = null;
    let gridEl = null;

    function renderGrid(query = '') {
        if (!gridEl) return;
        const q = query.trim().toLowerCase();
        const items = q
            ? ALL_ITEMS.filter(([, kw]) => kw.includes(q))
            : (CATEGORIES.find(c => c.id === activeCategory)?.items ?? CATEGORIES[0].items);
        gridEl.replaceChildren();
        for (const [emoji, kw] of items) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'emoji-option';
            btn.textContent = emoji;
            btn.setAttribute('aria-label', emoji);
            btn.title = kw.split(' ')[0];
            btn.addEventListener('click', () => pickEmoji(emoji));
            gridEl.appendChild(btn);
        }
        if (tabsEl) {
            for (const tab of tabsEl.children) {
                tab.classList.toggle('active', !q && tab.dataset.cat === activeCategory);
                tab.setAttribute('aria-selected', String(!q && tab.dataset.cat === activeCategory));
            }
        }
    }

    function buildPicker() {
        if (!picker || picker.childElementCount > 0) return;
        searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'emoji-search';
        searchInput.placeholder = 'Search emoji…';
        searchInput.setAttribute('aria-label', 'Search emoji');
        searchInput.addEventListener('input', () => renderGrid(searchInput.value));

        tabsEl = document.createElement('div');
        tabsEl.className = 'emoji-tabs';
        tabsEl.setAttribute('role', 'tablist');
        for (const cat of CATEGORIES) {
            const tab = document.createElement('button');
            tab.type = 'button';
            tab.className = 'emoji-tab';
            tab.dataset.cat = cat.id;
            tab.textContent = cat.icon;
            tab.title = cat.label;
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-label', cat.label);
            tab.addEventListener('click', () => {
                activeCategory = cat.id;
                if (searchInput) searchInput.value = '';
                renderGrid('');
            });
            tabsEl.appendChild(tab);
        }

        gridEl = document.createElement('div');
        gridEl.className = 'emoji-grid';
        picker.append(searchInput, tabsEl, gridEl);
        renderGrid('');
    }

    function openPicker(msgId = null) {
        if (!picker) return;
        buildPicker();
        if (searchInput) {
            searchInput.value = '';
            renderGrid('');
        }
        activeTargetMsgId = msgId;
        picker.hidden = false;
        picker.classList.toggle('for-message', Boolean(msgId));
        if (pickerBtn) pickerBtn.setAttribute('aria-expanded', msgId ? 'false' : 'true');
        searchInput?.focus?.();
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
