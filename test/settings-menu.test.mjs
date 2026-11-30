// The Settings menu of the title bar (until 1.0.5 the View menu): the name, the labeled groups, the lines of 1.0.5
// that must stay reachable, the new lines that open existing dialogs, and Ctrl+, . The menu comes from the real
// index.html, layout.js runs in the fake DOM. Electron does not start. All results are 127.0.0.1 results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { html, menuMarkup, loadMenu } from './helpers/settings-menu.mjs';

const css = await readFile(new URL('../src/application/styles.css', import.meta.url), 'utf8');
const themesCss = await readFile(new URL('../src/application/themes.css', import.meta.url), 'utf8');
const appShell = await readFile(new URL('../src/application/app-shell.js', import.meta.url), 'utf8');

// The lines of the View menu at 1.0.5 (05fa933). Each one must stay in the menu.
const LINES_105 = ['view-buddies', 'view-buddy-drawer', 'view-side', 'view-transfers', 'view-map', 'view-music',
    'view-voice', 'detach-voice', 'view-compact', 'view-typing', 'view-previews', 'view-clear-previews', 'view-theme',
    'view-attention', 'view-shortcuts', 'view-about', 'view-startup', 'view-system-buttons', 'view-reset', 'view-idle',
    'view-close-idle', 'view-quit'];

const TOP_ITEMS = ['view-theme', 'view-compact'];
const GROUPS = [
    ['view-sub-layout', ['view-buddies', 'view-buddy-drawer', 'view-side', 'view-transfers', 'view-map', 'view-music', 'view-reset']],
    ['view-sub-chat', ['view-previews', 'view-clear-previews', 'view-availability', 'view-avatar', 'view-typing']],
    ['view-sub-sound', ['view-attention', 'view-voice-settings', 'view-voice', 'detach-voice']],
    ['view-sub-system', ['view-startup', 'view-close-idle', 'view-screen-forwarding', 'view-screen-hub-forwarding', 'view-swarm-seeding', 'view-auto-upnp', 'view-mobile-bridge', 'view-system-buttons', 'view-updates']],
    ['view-sub-help', ['view-shortcuts', 'view-diag', 'view-whats-new', 'view-about']]
];

const room = extra => {
    const r = loadMenu(extra);
    r.document.body.classList.add('chat');
    return r;
};

test('the title bar button is Settings, with a gear icon and the key Ctrl+,', () => {
    const button = /<button id="view-toggle"([^>]*)>([^<]*)<\/button>/.exec(html);
    assert.ok(button, '#view-toggle is a button with text only');
    assert.equal(button[2].trim(), 'Settings');
    assert.match(button[1], /aria-haspopup="menu"/);
    // ARIA: a printable key is its character (the UI Events key value).
    assert.match(button[1], /aria-keyshortcuts="Control\+,"/);
    assert.match(menuMarkup().open, /role="menu"/);
    assert.match(menuMarkup().open, /aria-labelledby="view-toggle"/);
    // The gear: the default look (a picture) and the themes (a mask in the ink of the label).
    assert.match(css, /#view-toggle::before\s*\{[^}]*icon-gear\.svg/);
    assert.match(themesCss, /#view-toggle\s*\{\s*--glyph:\s*url\('img\/icon-gear\.svg'\)/);
    assert.match(themesCss, /:is\([^)]*#view-toggle[^)]*\)::before/);
    // The shortcuts list has the key.
    assert.match(appShell, /\['Ctrl\+,', 'Settings menu'\]/);
});

test('the menu has the collapsible category groups in this sequence, and each line of 1.0.5 is still in the menu', () => {
    const r = loadMenu();
    for (const id of TOP_ITEMS) assert.ok(r.document.getElementById(id), id);
    const groups = r.menu.querySelectorAll('[role="group"]');
    const found = groups.map(group => {
        const toggle = r.document.getElementById(group.getAttribute('aria-labelledby'));
        assert.ok(toggle && toggle.classList.contains('view-sub-toggle'), 'the toggle of the group exists');
        assert.equal(group.hidden, true, 'submenus start collapsed');
        return [toggle.id, group.querySelectorAll('[role^="menuitem"]').map(li => li.id)];
    });
    assert.deepEqual(found, GROUPS);
    const all = r.items().map(li => li.id);
    for (const id of LINES_105) assert.ok(all.includes(id), id);
    // The window lines: Minimize to tray and Quit, the last lines, after a rule.
    assert.deepEqual(all.slice(-2), ['view-idle', 'view-quit']);
    // No line is twice in the menu.
    assert.equal(new Set(all).size, all.length);
});

test('clicking or using ArrowRight/ArrowLeft expands and collapses category submenus', () => {
    const r = room();
    const layoutToggle = r.document.getElementById('view-sub-layout');
    const layoutSub = r.document.getElementById('view-group-layout');
    const helpToggle = r.document.getElementById('view-sub-help');
    const helpSub = r.document.getElementById('view-group-help');

    r.toggle.click();
    assert.equal(layoutSub.hidden, true);
    layoutToggle.click();
    assert.equal(layoutSub.hidden, false);
    assert.equal(layoutToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(r.menu.hidden, false);

    // Expanding another category collapses the previous one.
    helpToggle.click();
    assert.equal(helpSub.hidden, false);
    assert.equal(layoutSub.hidden, true);
    assert.equal(layoutToggle.getAttribute('aria-expanded'), 'false');

    // ArrowLeft collapses back to the toggle.
    r.document.getElementById('view-shortcuts').focus();
    r.key('ArrowLeft');
    assert.equal(helpSub.hidden, true);
    assert.equal(r.document.activeElement, helpToggle);

    // ArrowRight expands and focuses the first visible item.
    r.key('ArrowRight');
    assert.equal(helpSub.hidden, false);
    assert.equal(r.document.activeElement.id, 'view-shortcuts');

    // Closing the menu collapses all submenus.
    r.key('Escape');
    assert.equal(r.menu.hidden, true);
    assert.equal(helpSub.hidden, true);
});

test('Ctrl+, opens the Settings menu with the focus on the first line, and closes it again', () => {
    const r = loadMenu();
    const press = () => r.key(',', { ctrlKey: true }, r.document);
    const event = press();
    assert.equal(event.defaultPrevented, true);
    assert.equal(r.menu.hidden, false);
    assert.equal(r.toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(r.document.activeElement.textContent, 'Theme…');
    press();
    assert.equal(r.menu.hidden, true);
    assert.equal(r.document.activeElement, r.toggle);
    // Escape closes it too (the keys of the menu do not change).
    press();
    r.key('Escape');
    assert.equal(r.menu.hidden, true);
    // A comma with no Ctrl, a held key and Ctrl+Shift+, do nothing.
    r.key(',', {}, r.document);
    r.key(',', { ctrlKey: true, repeat: true }, r.document);
    r.key(',', { ctrlKey: true, shiftKey: true }, r.document);
    assert.equal(r.menu.hidden, true);
});

test('Ctrl+, does nothing while a dialog is open', () => {
    const r = loadMenu({ extra: [{ id: 'some-dialog', tag: 'dialog' }] });
    r.document.getElementById('some-dialog').setAttribute('open', '');
    r.key(',', { ctrlKey: true }, r.document);
    assert.equal(r.menu.hidden, true);
});

test('the new lines open the existing dialogs', async () => {
    const calls = [];
    const r = room({
        globals: {
            editAvailability: () => { calls.push('availability'); return true; },
            updatesUi: { refreshAbout() {} },
            appShell: { openAbout: async () => { calls.push('about'); } }
        },
        extra: [{ id: 'voice-settings-toggle', tag: 'button' }, { id: 'join-voice', tag: 'button' }, { id: 'mute', tag: 'button' },
            { id: 'about-update-check', tag: 'button' }, { id: 'about-diag-save', tag: 'button' }]
    });
    const el = id => r.document.getElementById(id);
    el('voice-settings-toggle').setAttribute('aria-expanded', 'false');
    el('voice-settings-toggle').addEventListener('click', () => calls.push('voice'));
    const pick = id => { r.toggle.click(); el(id).click(); };
    pick('view-availability');
    assert.deepEqual(calls, ['availability']);
    assert.equal(r.menu.hidden, true);
    pick('view-voice-settings');
    assert.deepEqual(calls, ['availability', 'voice']);
    pick('view-updates');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.slice(-1), ['about']);
    assert.equal(r.document.activeElement, el('about-update-check'));
    pick('view-diag');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.slice(-1), ['about']);
    assert.equal(r.document.activeElement, el('about-diag-save'));
});

test('Check for updates shows only when the update part of About is there', () => {
    const r = loadMenu();
    r.toggle.click();
    assert.ok(!r.visible().includes('Check for updates…'));
});

test('a key that moves the focus scrolls the focused line into the menu box (the menu has a maximum height)', () => {
    const r = room();
    const scrolled = [];
    for (const li of r.items()) li.scrollIntoView = options => scrolled.push([li.id, options?.block]);
    r.toggle.click();
    r.key('End');
    assert.deepEqual(scrolled.at(-1), ['view-quit', 'nearest']);
    r.key('ArrowUp');
    assert.deepEqual(scrolled.at(-1), ['view-idle', 'nearest']);
    r.key('Home');
    assert.deepEqual(scrolled.at(-1), ['view-theme', 'nearest']);
});

test('clicking Forward screen shares toggles window.screenForwarding', () => {
    let toggled = 0;
    let hubToggled = 0;
    const r = room({
        globals: {
            screenForwarding: { toggle: () => { toggled++; }, toggleHub: () => { hubToggled++; } }
        }
    });
    r.toggle.click();
    r.document.getElementById('view-screen-forwarding').click();
    assert.equal(toggled, 1);
    r.toggle.click();
    r.document.getElementById('view-screen-hub-forwarding').click();
    assert.equal(hubToggled, 1);
});

test('clicking Open port automatically toggles window.autoUpnp', () => {
    let toggled = 0;
    const r = loadMenu({
        globals: {
            autoUpnp: { toggle: () => { toggled++; } }
        }
    });
    r.toggle.click();
    r.document.getElementById('view-auto-upnp').click();
    assert.equal(toggled, 1);
});

test('clicking Seed shared files toggles window.swarmSeeding', () => {
    let toggled = 0;
    const r = room({
        globals: {
            swarmSeeding: { toggle: () => { toggled++; } }
        }
    });
    r.toggle.click();
    r.document.getElementById('view-swarm-seeding').click();
    assert.equal(toggled, 1);
});

test('clicking Mobile browser opens window.mobileBridgeUi', () => {
    let opened = 0;
    const r = loadMenu({
        globals: {
            mobileBridgeUi: { open: () => { opened++; } }
        }
    });
    r.toggle.click();
    r.document.getElementById('view-mobile-bridge').click();
    assert.equal(opened, 1);
});
