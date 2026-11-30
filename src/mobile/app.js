import { createBridgeTransport } from './transport.js';

const transport = createBridgeTransport();
const byId = id => document.getElementById(id);

const THEMES = {
    'aero-classic': { name: 'Aero Classic', frameMid: '#245d42' },
    'aero-night': { name: 'Aero Night', frameMid: '#18487d' },
    'aero-black': { name: 'Aero Black', frameMid: '#242a2e' },
    'aero-midnight': { name: 'Aero Midnight', frameMid: '#373451' },
    pearl: { name: 'Pearl', frameMid: '#debf9f' },
    'amber-terminal': { name: 'Amber Terminal', frameMid: '#362819' },
    'winamp-slate': { name: 'Winamp Slate & Amber', frameMid: '#282f3a' },
    'crt-phosphor': { name: 'CRT Phosphor Green', frameMid: '#122818' },
    'classic-mirc': { name: 'Classic mIRC', frameMid: '#0a2e66' }
};
const THEME_KEY = 'asscrack.theme.v1';
const CRT_KEY = 'asscrack.crt.v1';
const INSTALL_SEEN_KEY = 'asscrack.installPrompted.v1';
const NAME_COLORS = 8;
const GROUP_MS = 5 * 60 * 1000;
const VALID_AVATAR_HASH = /^[a-f0-9]{16,64}$/i;
const WORDLE_ROWS = 6;
const WORDLE_COLS = 5;
const WORDLE_KEY_ROWS = [
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
    ['Enter', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'Backspace']
];
const WORDLE_MARK_CLASS = { g: 'correct', y: 'present', b: 'absent' };
const WORDLE_RANK = { b: 1, y: 2, g: 3 };

const pairScreen = byId('pair-screen');
const appScreen = byId('app-screen');
const pairForm = byId('pair-form');
const pairTokenInput = byId('pair-token');
const pairLabelInput = byId('pair-label');
const pairError = byId('pair-error');
const pairSubmit = byId('pair-submit');
const pairInstallBtn = byId('pair-install-btn');

const themeColorMeta = byId('theme-color-meta');
const roomTitle = byId('room-title');
const channelSubtitle = byId('channel-subtitle');
const channelSelect = byId('channel-select');
const connDot = byId('conn-dot');
const guardBanner = byId('guard-banner');
const emptyRoom = byId('empty-room');
const emptyOpenRooms = byId('empty-open-rooms');
const messagesEl = byId('messages');
const jumpLatestBtn = byId('jump-latest');
const jumpUnread = byId('jump-unread');
const typingBar = byId('typing-bar');
const whisperBar = byId('whisper-bar');
const whisperLabel = byId('whisper-label');
const whisperClear = byId('whisper-clear');
const composer = byId('composer');
const photoInput = byId('photo-input');
const photoBtn = byId('photo-btn');
const msgInput = byId('msg-input');
const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;

const roomsDrawer = byId('rooms-drawer');
const roomsList = byId('rooms-list');
const channelsSection = byId('channels-section');
const channelsList = byId('channels-list');
const leaveRoomBtn = byId('leave-room-btn');

const membersDrawer = byId('members-drawer');
const membersBtn = byId('members-btn');
const membersCount = byId('members-count');
const drawerMembersCount = byId('drawer-members-count');
const membersList = byId('members-list');

const themeOpenBtn = byId('theme-open-btn');
const themeCurrentLabel = byId('theme-current-label');
const themeModal = byId('theme-modal');
const themeCloseBtn = byId('theme-close');
const themeGrid = byId('theme-grid');
const themeCrtToggle = byId('theme-crt');

const installOpenBtn = byId('install-open-btn');
const installModal = byId('install-modal');
const installCloseBtn = byId('install-close');
const installSkipBtn = byId('install-skip-btn');
const installPromptBtn = byId('install-prompt-btn');

const imageModal = byId('image-modal');
const imageModalImg = byId('image-modal-img');

const wordleOpenBtn = byId('wordle-open-btn');
const wordleModal = byId('wordle-modal');
const wordleCloseBtn = byId('wordle-close');
const wordleMeta = byId('wordle-meta');
const wordleStatus = byId('wordle-status');
const wordleGrid = byId('wordle-grid');
const wordleKeyboard = byId('wordle-keyboard');
const wordleShareBtn = byId('wordle-share-btn');
const wordleScoreboard = byId('wordle-scoreboard');

const state = {
    savedRooms: [],
    activeRoom: null,
    channels: [],
    activeChannelId: 'general',
    messages: [],
    whispers: [],
    members: [],
    typingPeers: new Map(), // peerId -> name
    roomSwitchBlocked: false,
    blockReason: null,
    whisperTarget: null, // { peerId, name }
    selfPeerId: null,
    selfName: ''
};

const themeButtons = new Map();
const wordleTiles = [];
const wordleKeyButtons = new Map();
let wordleState = null;
let wordleDraft = '';
let wordleBusy = false;
let typingTimer = null;
let typingSent = false;
let unreadBelow = 0;

function readStorage(key) {
    try {
        return window.localStorage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function writeStorage(key, value) {
    try {
        window.localStorage?.setItem(key, String(value));
    } catch {
        // Ignore unavailable storage
    }
}

function applyTheme(id) {
    const themeId = Object.hasOwn(THEMES, id) ? id : 'aero-classic';
    const meta = THEMES[themeId];
    document.documentElement.dataset.theme = themeId;
    if (themeColorMeta) themeColorMeta.setAttribute('content', meta.frameMid);
    if (themeCurrentLabel) themeCurrentLabel.textContent = meta.name;
    for (const [choice, button] of themeButtons) {
        button.setAttribute('aria-pressed', String(choice === themeId));
    }
}

function applyCrt(enabled) {
    const on = Boolean(enabled);
    if (on) document.documentElement.dataset.crt = 'true';
    else delete document.documentElement.dataset.crt;
    if (themeCrtToggle) themeCrtToggle.checked = on;
}

function initThemes() {
    if (themeGrid) {
        themeGrid.replaceChildren();
        for (const [id, meta] of Object.entries(THEMES)) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'theme-choice';
            btn.setAttribute('aria-pressed', 'false');

            const preview = document.createElement('span');
            preview.className = 'theme-preview';
            preview.dataset.theme = id;
            for (const part of ['mini-frame', 'mini-buddies', 'mini-chat', 'mini-map', 'mini-composer']) {
                const span = document.createElement('span');
                span.className = part;
                preview.appendChild(span);
            }

            const caption = document.createElement('span');
            caption.className = 'theme-caption';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'theme-name';
            nameSpan.textContent = meta.name;
            const check = document.createElement('span');
            check.className = 'theme-check';
            check.textContent = '✓';
            caption.append(nameSpan, check);

            btn.append(preview, caption);
            btn.addEventListener('click', () => {
                applyTheme(id);
                writeStorage(THEME_KEY, id);
                if (themeModal) themeModal.hidden = true;
            });
            themeButtons.set(id, btn);
            themeGrid.appendChild(btn);
        }
    }

    const savedTheme = readStorage(THEME_KEY);
    applyTheme(Object.hasOwn(THEMES, savedTheme) ? savedTheme : 'aero-classic');
    applyCrt(readStorage(CRT_KEY) === 'true');
}

function nameColorClass(name) {
    let hash = 0;
    for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return `nc${hash % NAME_COLORS}`;
}

function firstLetter(name) {
    const first = Array.from(String(name || '').trim())[0];
    return first ? first.toUpperCase() : '?';
}

function validAvatarHash(hash) {
    return typeof hash === 'string' && VALID_AVATAR_HASH.test(hash);
}

function createAvatarImg(hash, className) {
    const img = document.createElement('img');
    img.className = className;
    img.alt = '';
    img.loading = 'lazy';
    img.src = transport.avatarUrl(hash);
    img.addEventListener('error', () => {
        img.hidden = true;
    });
    return img;
}

function resolveMessageAvatarHash(item) {
    if (validAvatarHash(item?.avatarHash)) return item.avatarHash;
    if (item?.own && state.selfPeerId) {
        const self = state.members.find(m => m.peerId === state.selfPeerId);
        if (validAvatarHash(self?.avatarHash)) return self.avatarHash;
    }
    if (item?.peerId) {
        const member = state.members.find(m => m.peerId === item.peerId);
        if (validAvatarHash(member?.avatarHash)) return member.avatarHash;
    }
    return null;
}

function activeChannelName() {
    const ch = state.channels.find(c => c.id === state.activeChannelId);
    return ch?.name || state.activeChannelId || 'general';
}

function showPairScreen(message = '') {
    appScreen.hidden = true;
    pairScreen.hidden = false;
    document.body.classList.remove('in-app');
    pairError.hidden = !message;
    pairError.textContent = message;
}

function showAppScreen() {
    pairScreen.hidden = true;
    appScreen.hidden = false;
    document.body.classList.add('in-app');
}

function formatTime(ts) {
    if (!ts) return '';
    try {
        return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
        return '';
    }
}

function isNearBottom() {
    if (!messagesEl) return true;
    if (messagesEl.scrollHeight <= messagesEl.clientHeight) return true;
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight <= 48;
}

function updateJumpLatest() {
    if (!jumpLatestBtn) return;
    if (unreadBelow <= 0 || !state.activeRoom) {
        jumpLatestBtn.hidden = true;
        if (jumpUnread) jumpUnread.textContent = '';
    } else {
        jumpLatestBtn.hidden = false;
        if (jumpUnread) jumpUnread.textContent = String(unreadBelow);
    }
}

function renderTopbar() {
    if (!state.activeRoom) {
        roomTitle.textContent = 'No room open';
        channelSubtitle.textContent = 'Select a saved room';
        if (channelSelect) channelSelect.hidden = true;
        emptyRoom.hidden = false;
        messagesEl.hidden = true;
        composer.hidden = true;
        leaveRoomBtn.hidden = true;
        if (wordleOpenBtn) wordleOpenBtn.hidden = true;
        unreadBelow = 0;
        updateJumpLatest();
    } else {
        roomTitle.textContent = state.activeRoom.name || 'Room';
        const chName = activeChannelName();
        channelSubtitle.textContent = state.activeRoom.topic ? `#${chName} — ${state.activeRoom.topic}` : `#${chName}`;
        if (channelSelect) channelSelect.hidden = false;
        emptyRoom.hidden = true;
        messagesEl.hidden = false;
        composer.hidden = false;
        leaveRoomBtn.hidden = false;
        if (wordleOpenBtn) wordleOpenBtn.hidden = false;
    }
    renderTyping();

    if (state.roomSwitchBlocked) {
        guardBanner.hidden = false;
        guardBanner.textContent = state.blockReason || 'Room switching is locked while desktop is in a call or screen share.';
    } else {
        guardBanner.hidden = true;
        guardBanner.textContent = '';
    }

    const countText = String(state.members.length);
    if (membersCount) membersCount.textContent = countText;
    else if (membersBtn) membersBtn.textContent = `Buddies (${countText})`;
    if (drawerMembersCount) drawerMembersCount.textContent = countText;
}

async function selectChannel(channelId) {
    state.activeChannelId = channelId || 'general';
    renderTopbar();
    renderRoomsAndChannels();
    renderWhisperBar();
    try {
        const res = await transport.switchChannel(state.activeChannelId);
        state.messages = res.messages ?? [];
        renderMessages({ forceScroll: true });
    } catch {
        // Keep existing view on error
    }
}

function renderRoomsAndChannels() {
    roomsList.replaceChildren();
    for (const room of state.savedRooms) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'list-item' + (state.activeRoom?.roomId === room.roomId ? ' active' : '');
        const label = document.createElement('span');
        label.textContent = room.name || room.roomId;
        btn.appendChild(label);
        if (state.activeRoom?.roomId === room.roomId) {
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = 'Active';
            btn.appendChild(badge);
        }
        btn.disabled = state.roomSwitchBlocked && state.activeRoom?.roomId !== room.roomId;
        btn.addEventListener('click', async () => {
            if (state.activeRoom?.roomId === room.roomId) {
                roomsDrawer.hidden = true;
                return;
            }
            try {
                await transport.openRoom(room.roomId);
                roomsDrawer.hidden = true;
            } catch (err) {
                guardBanner.hidden = false;
                guardBanner.textContent = err.message;
            }
        });
        li.appendChild(btn);
        roomsList.appendChild(li);
    }

    channelsSection.hidden = !state.activeRoom;
    channelsList.replaceChildren();
    if (channelSelect) channelSelect.replaceChildren();

    for (const ch of state.channels) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'list-item' + (ch.id === state.activeChannelId ? ' active' : '');
        btn.textContent = `# ${ch.name || ch.id}`;
        btn.addEventListener('click', () => {
            roomsDrawer.hidden = true;
            void selectChannel(ch.id);
        });
        li.appendChild(btn);
        channelsList.appendChild(li);

        if (channelSelect) {
            const opt = document.createElement('option');
            opt.value = ch.id;
            opt.textContent = `#${ch.name || ch.id}`;
            opt.selected = ch.id === state.activeChannelId;
            channelSelect.appendChild(opt);
        }
    }
    if (channelSelect) channelSelect.value = state.activeChannelId;
}

function renderMembers() {
    membersList.replaceChildren();
    for (const m of state.members) {
        const isSelf = Boolean(m.peerId && m.peerId === state.selfPeerId);
        const li = document.createElement('li');
        if (isSelf) li.className = 'self';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buddy-row';

        const displayName = m.name || m.peerId?.slice(0, 8) || 'Buddy';
        const pState = m.presence?.state || 'available';

        const avatar = document.createElement('span');
        avatar.className = `avatar ${nameColorClass(displayName)}`;
        avatar.dataset.presence = pState;
        avatar.textContent = firstLetter(displayName);
        if (validAvatarHash(m.avatarHash)) {
            avatar.appendChild(createAvatarImg(m.avatarHash, 'avatar-pic'));
        }
        btn.appendChild(avatar);

        const nameWrap = document.createElement('span');
        nameWrap.className = 'buddy-name';
        const nameText = document.createElement('span');
        nameText.className = 'buddy-name-text';
        nameText.textContent = displayName;
        nameWrap.appendChild(nameText);
        if (isSelf) {
            const you = document.createElement('span');
            you.className = 'you-mark';
            you.textContent = ' (you)';
            nameWrap.appendChild(you);
        }
        btn.appendChild(nameWrap);

        if (m.isHost) {
            const host = document.createElement('span');
            host.className = 'host-mark';
            host.textContent = 'HOST';
            btn.appendChild(host);
        }

        const note = m.presence?.note;
        if (note || pState === 'away' || pState === 'dnd') {
            const pres = document.createElement('span');
            pres.className = 'presence-mark';
            pres.dataset.presence = pState;
            pres.textContent = note || (pState === 'away' ? 'Away' : 'Do not disturb');
            btn.appendChild(pres);
        }

        if (m.peerId && !isSelf) {
            btn.addEventListener('click', () => {
                state.whisperTarget = { peerId: m.peerId, name: displayName };
                renderWhisperBar();
                membersDrawer.hidden = true;
                msgInput.focus();
            });
        } else {
            btn.disabled = true;
        }
        li.appendChild(btn);
        membersList.appendChild(li);
    }
}

function renderWhisperBar() {
    if (!state.whisperTarget) {
        whisperBar.hidden = true;
        whisperLabel.textContent = '';
        msgInput.placeholder = `Message #${activeChannelName()}`;
    } else {
        whisperBar.hidden = false;
        whisperLabel.textContent = `Whispering to ${state.whisperTarget.name}`;
        msgInput.placeholder = `Whisper to ${state.whisperTarget.name}...`;
    }
}

function renderTyping() {
    const names = state.activeRoom ? [...state.typingPeers.values()].filter(Boolean) : [];
    if (names.length === 0) {
        typingBar.textContent = '';
        typingBar.hidden = true;
    } else if (names.length === 1) {
        typingBar.textContent = `${names[0]} is typing…`;
        typingBar.hidden = false;
    } else {
        typingBar.textContent = `${names.join(', ')} are typing…`;
        typingBar.hidden = false;
    }
}

function isSameMessageGroup(prev, item) {
    if (!prev || !item) return false;
    if (prev.isWhisper || item.isWhisper) return false;
    if (Boolean(prev.own) !== Boolean(item.own)) return false;
    if ((prev.from || 'Buddy') !== (item.from || 'Buddy')) return false;
    return Math.abs((item.time || 0) - (prev.time || 0)) < GROUP_MS;
}

function appendMessageElement(item, cont = false) {
    const li = document.createElement('li');
    li.className = 'msg' + (item.own ? ' own' : '') + (item.isWhisper ? ' whisper' : '') + (cont ? ' cont' : '');
    if (item.id) li.dataset.msgId = item.id;

    if (!item.own || item.isWhisper) {
        const senderLabel = item.isWhisper
            ? (item.own ? `Whisper to ${item.toName || 'buddy'}` : `Whisper from ${item.from || 'buddy'}`)
            : (item.from || 'Buddy');
        const from = document.createElement('span');
        from.className = `from ${nameColorClass(item.from || senderLabel)}`;
        const avatarHash = resolveMessageAvatarHash(item);
        if (avatarHash) {
            from.appendChild(createAvatarImg(avatarHash, 'msg-avatar'));
        }
        const fromText = document.createElement('span');
        fromText.textContent = senderLabel;
        from.appendChild(fromText);
        li.appendChild(from);
    }

    const bubble = document.createElement('div');
    bubble.className = 'bubble-text';

    if (item.text) {
        const body = document.createElement('span');
        body.className = 'msg-text';
        body.textContent = item.text;
        bubble.appendChild(body);
    }

    if (item.attachment?.kind === 'image' && item.attachment?.id) {
        const img = document.createElement('img');
        img.className = 'msg-preview';
        img.alt = item.attachment.name || 'Image preview';
        img.loading = 'lazy';
        img.src = transport.attachmentThumbUrl(item.attachment.id, item.id || '');
        img.addEventListener('click', () => {
            imageModalImg.src = img.src;
            imageModal.hidden = false;
        });
        img.addEventListener('error', () => {
            img.hidden = true;
            if (!item.text) {
                const fallback = document.createElement('span');
                fallback.className = 'msg-text';
                fallback.textContent = `[Image unavailable: ${item.attachment.name || 'image'}]`;
                bubble.insertBefore(fallback, img);
            }
        });
        bubble.appendChild(img);
    }

    if (item.via === 'mobile') {
        const via = document.createElement('span');
        via.className = 'msg-via';
        via.textContent = 'mobile';
        via.title = 'Sent from mobile';
        bubble.appendChild(via);
    }

    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = formatTime(item.time);
    bubble.appendChild(time);

    li.appendChild(bubble);
    messagesEl.appendChild(li);
}

function renderMessages({ forceScroll = false, countUnread = false } = {}) {
    const prevScrollTop = messagesEl.scrollTop;
    const shouldScroll = forceScroll || isNearBottom();

    const combined = [
        ...state.messages.filter(m => (m.channelId || 'general') === state.activeChannelId),
        ...state.whispers
    ].sort((a, b) => (a.time || 0) - (b.time || 0));

    messagesEl.replaceChildren();
    let prev = null;
    for (const item of combined) {
        appendMessageElement(item, isSameMessageGroup(prev, item));
        prev = item;
    }

    if (shouldScroll) {
        unreadBelow = 0;
        messagesEl.scrollTop = messagesEl.scrollHeight;
    } else {
        messagesEl.scrollTop = prevScrollTop;
        if (countUnread) unreadBelow += 1;
    }
    updateJumpLatest();
}

function applySnapshot(snap, { resetRoom = false } = {}) {
    if (!snap) return;
    const prevRoomId = state.activeRoom?.roomId ?? null;
    const nextRoomId = snap.activeRoom?.roomId ?? null;
    const roomChanged = resetRoom || prevRoomId !== nextRoomId;
    state.savedRooms = snap.savedRooms ?? [];
    state.activeRoom = snap.activeRoom ?? null;
    state.channels = snap.channels ?? [{ id: 'general', name: 'general' }];
    if (roomChanged) {
        state.whispers = [];
        state.whisperTarget = null;
        state.activeChannelId = snap.activeChannelId || 'general';
    } else if (!state.channels.some(c => c.id === state.activeChannelId)) {
        state.activeChannelId = snap.activeChannelId || 'general';
    }
    state.messages = snap.messages ?? [];
    state.members = snap.members ?? [];
    state.roomSwitchBlocked = snap.roomSwitchBlocked === true;
    state.blockReason = snap.blockReason ?? null;
    state.selfPeerId = snap.selfPeerId ?? null;
    state.selfName = snap.selfName ?? '';
    state.typingPeers.clear();
    renderTopbar();
    renderRoomsAndChannels();
    renderMembers();
    renderWhisperBar();
    renderMessages({ forceScroll: roomChanged });
    renderTyping();
}

transport.onEvent('connection', ({ state: cState }) => {
    connDot.className = 'conn-dot ' + (cState === 'connected' ? 'ok' : cState === 'reconnecting' ? 'warn' : '');
});

transport.onEvent('snapshot', snap => applySnapshot(snap));
transport.onEvent('room-opened', snap => applySnapshot(snap, { resetRoom: true }));
transport.onEvent('room-left', snap => applySnapshot(snap, { resetRoom: true }));

transport.onEvent('guard-changed', data => {
    state.roomSwitchBlocked = data?.roomSwitchBlocked === true;
    state.blockReason = data?.blockReason ?? null;
    renderTopbar();
    renderRoomsAndChannels();
});

transport.onEvent('message', msg => {
    if (!msg) return;
    if (!state.messages.some(m => m.id && m.id === msg.id)) {
        state.messages.push(msg);
    }
    if ((msg.channelId || 'general') === state.activeChannelId) {
        renderMessages({ forceScroll: msg.own === true, countUnread: msg.own !== true });
    }
});

transport.onEvent('whisper', w => {
    if (!w) return;
    state.whispers.push({ ...w, isWhisper: true });
    renderMessages({ forceScroll: w.own === true, countUnread: w.own !== true });
});

transport.onEvent('typing', data => {
    if (!data?.peerId) return;
    if (data.active) {
        state.typingPeers.set(data.peerId, data.name || data.peerId.slice(0, 8));
    } else {
        state.typingPeers.delete(data.peerId);
    }
    renderTyping();
});

transport.onEvent('channels', data => {
    if (Array.isArray(data?.channels)) {
        state.channels = data.channels;
        renderRoomsAndChannels();
        renderTopbar();
    }
});

transport.onEvent('members', data => {
    if (Array.isArray(data?.members)) {
        state.members = data.members;
        renderMembers();
        renderTopbar();
        renderMessages();
    }
});

transport.onEvent('wordle', data => {
    if (!data) return;
    wordleState = data;
    renderWordle();
});

transport.onEvent('topic', data => {
    if (state.activeRoom) {
        state.activeRoom.topic = data?.topic ?? '';
        renderTopbar();
    }
});

transport.onEvent('media-changed', () => {
    renderMessages();
});

transport.onEvent('revoked', () => {
    showPairScreen('This device was unpaired from desktop.');
});

transport.onEvent('bridge-stopped', () => {
    showPairScreen('Desktop mobile bridge was turned off.');
});

pairForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    pairError.hidden = true;
    pairSubmit.disabled = true;
    try {
        await transport.pair(pairTokenInput.value, pairLabelInput.value);
        pairTokenInput.value = '';
        await transport.connect();
        showAppScreen();
    } catch (err) {
        pairError.hidden = false;
        pairError.textContent = err.message;
    } finally {
        pairSubmit.disabled = false;
    }
});

composer.addEventListener('submit', async ev => {
    ev.preventDefault();
    const text = msgInput.value.trim();
    if (!text) return;
    msgInput.value = '';
    if (typingSent) {
        typingSent = false;
        clearTimeout(typingTimer);
        void transport.sendTyping(false).catch(() => {});
    }
    try {
        if (state.whisperTarget) {
            const target = state.whisperTarget;
            await transport.sendWhisper(target.peerId, text);
            state.whispers.push({
                id: `local-w-${Date.now()}`,
                from: state.selfName || 'You',
                toName: target.name,
                text,
                time: Date.now(),
                own: true,
                isWhisper: true
            });
            renderMessages({ forceScroll: true });
        } else {
            await transport.sendMessage(text, state.activeChannelId);
        }
    } catch (err) {
        guardBanner.hidden = false;
        guardBanner.textContent = err.message;
    }
});

photoBtn?.addEventListener('click', () => {
    photoInput?.click();
});

photoInput?.addEventListener('change', async () => {
    const file = photoInput.files?.[0];
    photoInput.value = '';
    if (!file) return;
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
        guardBanner.hidden = false;
        guardBanner.textContent = 'Image exceeds 10 MB limit';
        return;
    }
    const caption = msgInput.value.trim();
    if (caption) msgInput.value = '';
    if (photoBtn) photoBtn.disabled = true;
    try {
        await transport.sendAttachment(file, {
            channelId: state.activeChannelId,
            caption
        });
    } catch (err) {
        guardBanner.hidden = false;
        guardBanner.textContent = err.message;
    } finally {
        if (photoBtn) photoBtn.disabled = false;
    }
});

msgInput.addEventListener('input', () => {
    if (!state.activeRoom || state.whisperTarget) return;
    const hasText = msgInput.value.trim().length > 0;
    if (hasText && !typingSent) {
        typingSent = true;
        void transport.sendTyping(true).catch(() => {});
    }
    clearTimeout(typingTimer);
    if (hasText) {
        typingTimer = setTimeout(() => {
            typingSent = false;
            void transport.sendTyping(false).catch(() => {});
        }, 2500);
    } else if (typingSent) {
        typingSent = false;
        void transport.sendTyping(false).catch(() => {});
    }
});

channelSelect?.addEventListener('change', () => {
    void selectChannel(channelSelect.value);
});

messagesEl.addEventListener('scroll', () => {
    if (isNearBottom() && unreadBelow > 0) {
        unreadBelow = 0;
        updateJumpLatest();
    }
});

jumpLatestBtn?.addEventListener('click', () => {
    unreadBelow = 0;
    updateJumpLatest();
    messagesEl.scrollTop = messagesEl.scrollHeight;
});

byId('nav-btn').addEventListener('click', () => { roomsDrawer.hidden = false; });
byId('empty-open-rooms').addEventListener('click', () => { roomsDrawer.hidden = false; });
byId('rooms-close').addEventListener('click', () => { roomsDrawer.hidden = true; });
roomsDrawer.addEventListener('click', ev => { if (ev.target === roomsDrawer) roomsDrawer.hidden = true; });

membersBtn.addEventListener('click', () => { membersDrawer.hidden = false; });
byId('members-close').addEventListener('click', () => { membersDrawer.hidden = true; });
membersDrawer.addEventListener('click', ev => { if (ev.target === membersDrawer) membersDrawer.hidden = true; });

themeOpenBtn?.addEventListener('click', () => {
    roomsDrawer.hidden = true;
    if (themeModal) themeModal.hidden = false;
});
themeCloseBtn?.addEventListener('click', () => { if (themeModal) themeModal.hidden = true; });
themeModal?.addEventListener('click', ev => { if (ev.target === themeModal) themeModal.hidden = true; });
themeCrtToggle?.addEventListener('change', () => {
    applyCrt(themeCrtToggle.checked);
    writeStorage(CRT_KEY, themeCrtToggle.checked);
});

const isStandalone = window.navigator?.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches === true;
if (isStandalone) {
    if (installOpenBtn) installOpenBtn.hidden = true;
    if (pairInstallBtn) pairInstallBtn.hidden = true;
}

function dismissInstallModal() {
    if (installModal) installModal.hidden = true;
    writeStorage(INSTALL_SEEN_KEY, '1');
}

function maybeShowPreliminaryInstall() {
    if (!isStandalone && !readStorage(INSTALL_SEEN_KEY) && installModal) {
        installModal.hidden = false;
    }
}

let deferredInstallPrompt = null;
window.addEventListener?.('beforeinstallprompt', ev => {
    ev.preventDefault?.();
    deferredInstallPrompt = ev;
    if (installPromptBtn) installPromptBtn.hidden = false;
});
installPromptBtn?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    const ev = deferredInstallPrompt;
    deferredInstallPrompt = null;
    installPromptBtn.hidden = true;
    try {
        await ev.prompt();
        await ev.userChoice;
    } catch {
        // Ignore cancelled or failed install prompt.
    }
});
installOpenBtn?.addEventListener('click', () => {
    roomsDrawer.hidden = true;
    if (installModal) installModal.hidden = false;
});
pairInstallBtn?.addEventListener('click', () => {
    if (installModal) installModal.hidden = false;
});
installCloseBtn?.addEventListener('click', dismissInstallModal);
installSkipBtn?.addEventListener('click', dismissInstallModal);
installModal?.addEventListener('click', ev => { if (ev.target === installModal) dismissInstallModal(); });

whisperClear.addEventListener('click', () => {
    state.whisperTarget = null;
    renderWhisperBar();
});

leaveRoomBtn.addEventListener('click', async () => {
    try {
        await transport.leaveRoom();
        roomsDrawer.hidden = true;
    } catch (err) {
        guardBanner.hidden = false;
        guardBanner.textContent = err.message;
    }
});

byId('logout-btn').addEventListener('click', async () => {
    await transport.logout();
    roomsDrawer.hidden = true;
    showPairScreen('Device unpaired.');
});

imageModal.addEventListener('click', () => {
    imageModal.hidden = true;
    imageModalImg.src = '';
});

document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
        if (!imageModal.hidden) {
            imageModal.hidden = true;
            imageModalImg.src = '';
        } else if (wordleModal && !wordleModal.hidden) {
            wordleModal.hidden = true;
        } else if (themeModal && !themeModal.hidden) {
            themeModal.hidden = true;
        } else if (installModal && !installModal.hidden) {
            dismissInstallModal();
        } else if (!roomsDrawer.hidden) {
            roomsDrawer.hidden = true;
        } else if (!membersDrawer.hidden) {
            membersDrawer.hidden = true;
        }
        return;
    }
    if (wordleModal && !wordleModal.hidden && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (ev.key === 'Enter' || ev.key === 'Backspace' || /^[a-z]$/i.test(ev.key)) {
            ev.preventDefault();
            void handleWordleKey(ev.key);
        }
    }
});

function initWordle() {
    if (wordleGrid && wordleTiles.length === 0) {
        wordleGrid.replaceChildren();
        for (let r = 0; r < WORDLE_ROWS; r++) {
            const row = document.createElement('div');
            row.className = 'wordle-row';
            const rowTiles = [];
            for (let c = 0; c < WORDLE_COLS; c++) {
                const tile = document.createElement('div');
                tile.className = 'wordle-tile';
                row.appendChild(tile);
                rowTiles.push(tile);
            }
            wordleGrid.appendChild(row);
            wordleTiles.push(rowTiles);
        }
    }
    if (wordleKeyboard && wordleKeyButtons.size === 0) {
        wordleKeyboard.replaceChildren();
        for (const rowKeys of WORDLE_KEY_ROWS) {
            const row = document.createElement('div');
            row.className = 'wordle-key-row';
            for (const key of rowKeys) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'wordle-key' + (key === 'Enter' || key === 'Backspace' ? ' wordle-key-wide' : '');
                btn.dataset.key = key;
                btn.textContent = key === 'Backspace' ? '⌫' : key;
                btn.addEventListener('click', () => {
                    void handleWordleKey(key);
                });
                row.appendChild(btn);
                if (key.length === 1) wordleKeyButtons.set(key.toLowerCase(), btn);
            }
            wordleKeyboard.appendChild(row);
        }
    }
}

function renderWordle() {
    const view = wordleState;
    if (wordleMeta) {
        wordleMeta.textContent = view ? `#${view.puzzleNumber ?? ''} · ${view.day ?? ''}` : '';
    }
    const guesses = view?.guesses ?? [];
    const playing = !view || view.status === 'playing';
    const activeRow = playing ? guesses.length : -1;

    for (let r = 0; r < WORDLE_ROWS; r++) {
        const committed = guesses[r];
        for (let c = 0; c < WORDLE_COLS; c++) {
            const tile = wordleTiles[r]?.[c];
            if (!tile) continue;
            tile.className = 'wordle-tile';
            if (committed) {
                tile.textContent = committed.word[c].toUpperCase();
                tile.classList.add(WORDLE_MARK_CLASS[committed.marks[c]] ?? 'absent');
            } else if (r === activeRow) {
                const ch = wordleDraft[c] ?? '';
                tile.textContent = ch.toUpperCase();
                if (ch) tile.classList.add('active');
            } else {
                tile.textContent = '';
            }
        }
    }

    const bestMarks = new Map();
    for (const g of guesses) {
        for (let i = 0; i < WORDLE_COLS; i++) {
            const ch = g.word[i].toLowerCase();
            const mark = g.marks[i];
            if ((WORDLE_RANK[mark] ?? 0) > (WORDLE_RANK[bestMarks.get(ch)] ?? 0)) {
                bestMarks.set(ch, mark);
            }
        }
    }
    for (const [ch, btn] of wordleKeyButtons) {
        btn.className = 'wordle-key';
        const mark = bestMarks.get(ch);
        if (mark) btn.classList.add(WORDLE_MARK_CLASS[mark]);
    }

    if (wordleStatus) {
        if (!view) wordleStatus.textContent = 'Loading…';
        else if (view.puzzleError) wordleStatus.textContent = view.puzzleError;
        else if (view.status === 'won') wordleStatus.textContent = `Solved in ${guesses.length}/6!`;
        else if (view.status === 'lost') wordleStatus.textContent = `Answer: ${(view.answer || '').toUpperCase()}`;
        else wordleStatus.textContent = `Streak: ${view.stats?.current ?? 0} · Group: ${view.groupStreak?.current ?? 0}`;
    }

    if (wordleShareBtn) {
        const canShowShare = Boolean(view && !playing && view.shareText);
        wordleShareBtn.hidden = !canShowShare;
        wordleShareBtn.disabled = Boolean(view?.shared);
        wordleShareBtn.textContent = view?.shared ? 'Shared to #general' : 'Share to #general';
    }

    if (wordleScoreboard) {
        wordleScoreboard.replaceChildren();
        for (const entry of view?.scoreboard ?? []) {
            const li = document.createElement('li');
            li.className = 'wordle-score-row';
            if (validAvatarHash(entry.avatarHash)) {
                li.appendChild(createAvatarImg(entry.avatarHash, 'msg-avatar'));
            }
            const name = document.createElement('span');
            name.className = 'wordle-score-name';
            name.textContent = entry.name || 'Buddy';
            const res = document.createElement('span');
            res.className = 'wordle-score-result';
            res.textContent = entry.status === 'won' ? `${entry.guesses}/6` : 'X/6';
            li.append(name, res);
            wordleScoreboard.appendChild(li);
        }
    }
}

async function handleWordleKey(key) {
    if (!wordleState || wordleState.status !== 'playing' || wordleBusy || wordleModal?.hidden) return;
    if (key === 'Backspace') {
        if (wordleDraft.length > 0) {
            wordleDraft = wordleDraft.slice(0, -1);
            renderWordle();
        }
        return;
    }
    if (key === 'Enter') {
        if (wordleDraft.length !== WORDLE_COLS) {
            if (wordleStatus) wordleStatus.textContent = 'Not enough letters';
            return;
        }
        wordleBusy = true;
        try {
            wordleState = await transport.guessWordle(wordleDraft);
            wordleDraft = '';
            renderWordle();
        } catch (err) {
            if (wordleStatus) wordleStatus.textContent = err.message;
        } finally {
            wordleBusy = false;
        }
        return;
    }
    if (/^[a-z]$/i.test(key) && wordleDraft.length < WORDLE_COLS) {
        wordleDraft += key.toLowerCase();
        renderWordle();
    }
}

async function openWordleModal() {
    roomsDrawer.hidden = true;
    if (!wordleModal) return;
    wordleModal.hidden = false;
    wordleDraft = '';
    renderWordle();
    try {
        wordleState = await transport.getWordle();
        renderWordle();
    } catch (err) {
        if (wordleStatus) wordleStatus.textContent = err.message;
    }
}

wordleOpenBtn?.addEventListener('click', () => { void openWordleModal(); });
wordleCloseBtn?.addEventListener('click', () => { if (wordleModal) wordleModal.hidden = true; });
wordleModal?.addEventListener('click', ev => { if (ev.target === wordleModal) wordleModal.hidden = true; });
wordleShareBtn?.addEventListener('click', async () => {
    if (wordleBusy || wordleState?.shared) return;
    wordleBusy = true;
    try {
        wordleState = await transport.shareWordle();
        renderWordle();
    } catch (err) {
        if (wordleStatus) wordleStatus.textContent = err.message;
    } finally {
        wordleBusy = false;
    }
});

initWordle();
initThemes();

async function boot() {
    try {
        window.navigator?.serviceWorker?.register?.('/sw.js')?.catch?.(() => {});
    } catch {
        // Service worker registration is optional.
    }
    const params = new URLSearchParams(window.location.search);
    const token = params.get('t');
    if (token) {
        window.history.replaceState({}, document.title, '/');
        try {
            await transport.pair(token);
        } catch (err) {
            showPairScreen(err.message);
            maybeShowPreliminaryInstall();
            return;
        }
    }
    try {
        await transport.connect();
        showAppScreen();
    } catch {
        showPairScreen();
    }
    maybeShowPreliminaryInstall();
}

void boot();
