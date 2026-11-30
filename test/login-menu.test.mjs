// G5 (gap E5): the Settings menu (until 1.0.5 the View menu) on the login screen. The menu lines come from the real
// index.html (test/helpers/settings-menu.mjs). layout.js runs in the fake DOM of test/helpers/fake-dom.mjs. Electron
// does not start. All results are 127.0.0.1 results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadMenu } from './helpers/settings-menu.mjs';

// window.updatesUi (updates-ui.js) is there in the app: the line "Check for updates…" shows.
const APP = { globals: { updatesUi: { refreshAbout() {} } } };
// What's new (2026-11-23): the notes line is also a login line (no data-room-only).
// Mobile browser (mobile-phase1): available on login screen too (no data-room-only).
const LOGIN_TOP = ['Theme…', 'Sound & voice', 'System & network', 'Help', 'Quit'];
const LOGIN_LINES = ['Theme…', 'Sound & notifications…', 'Open port automatically', 'Mobile browser…', 'Native title bar', 'Check for updates…',
    'Keyboard shortcuts…', 'Save diagnostics…', "What's new…", 'About ASSCRACK…', 'Quit'];

function allVisibleWithSubmenus(r) {
    const seen = new Set();
    for (const text of r.visible()) seen.add(text);
    for (const toggle of r.menu.querySelectorAll('.view-sub-toggle')) {
        if (toggle.hidden) continue;
        toggle.click();
        for (const text of r.visible()) seen.add(text);
    }
    return seen;
}

test('the Settings menu on the login screen has the login lines, and the arrow keys skip the other lines', () => {
    const r = loadMenu(APP);
    r.toggle.click();
    assert.equal(r.menu.hidden, false);
    assert.deepEqual(r.visible(), LOGIN_TOP);
    // A group with no visible child item is hidden.
    for (const group of r.menu.querySelectorAll('.view-group')) {
        const sub = group.querySelector('.view-sub');
        const lines = sub.querySelectorAll('[role^="menuitem"]').filter(li => !li.hidden);
        assert.equal(group.hidden, lines.length === 0, group.querySelector('.view-sub-toggle')?.id);
    }
    // The focus goes through the visible login lines only, and back to the first one.
    const seen = [r.document.activeElement.textContent];
    for (let i = 0; i < LOGIN_TOP.length; i++) {
        r.key('ArrowDown');
        seen.push(r.document.activeElement.textContent);
    }
    assert.deepEqual(seen, [...LOGIN_TOP, LOGIN_TOP[0]]);
    r.key('End');
    assert.equal(r.document.activeElement.textContent, 'Quit');

    const expanded = allVisibleWithSubmenus(r);
    for (const text of LOGIN_LINES) assert.ok(expanded.has(text), text);
    assert.ok(!expanded.has('Buddies'), 'room-only lines stay hidden on login screen');
});

test('in a room the Settings menu shows the room lines again', () => {
    const r = loadMenu(APP);
    r.document.body.classList.add('chat');
    r.toggle.click();
    const lines = allVisibleWithSubmenus(r);
    for (const text of LOGIN_LINES) assert.ok(lines.has(text), text);
    for (const text of ['Buddies', 'Pin Transfers', 'Voice controls', 'Compact mode', 'Reset layout', 'Minimize to tray',
        'Close to tray', 'Availability…', 'Voice settings…', 'Profile picture…']) assert.ok(lines.has(text), text);
    assert.ok(!lines.has('Open Buddies'), 'the drawer line shows only in the drawer mode');
    // Back on the login screen (after Leave room the window reloads; this checks the same rule).
    r.toggle.click();
    r.document.body.classList.remove('chat');
    r.toggle.click();
    assert.deepEqual(r.visible(), LOGIN_TOP);
});
