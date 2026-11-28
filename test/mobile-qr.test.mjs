import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQrMatrix, renderQrSvg, rsEncode, rsGenerator } from '../src/application/mobile-qr.mjs';

const ALIGN_CENTERS = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50]
];

const VERSION_BLOCKS = [
    null,
    [[16, 10]],
    [[28, 16]],
    [[44, 26]],
    [[32, 18], [32, 18]],
    [[43, 24], [43, 24]],
    [[27, 16], [27, 16], [27, 16], [27, 16]],
    [[31, 18], [31, 18], [31, 18], [31, 18]],
    [[38, 22], [38, 22], [39, 22], [39, 22]],
    [[36, 22], [36, 22], [36, 22], [37, 22], [37, 22]],
    [[43, 26], [43, 26], [43, 26], [43, 26], [44, 26]]
];

function decodeQrMatrix({ version, size, modules }) {
    const bit = (r, c) => (modules[r][c] ? 1 : 0);

    // Read both 15-bit format strips (MSB-first, bit 14..0)
    let fmt1 = 0;
    for (let i = 0; i < 15; i++) {
        let b;
        if (i < 6) b = bit(8, i);
        else if (i === 6) b = bit(8, 7);
        else if (i === 7) b = bit(8, 8);
        else if (i === 8) b = bit(7, 8);
        else b = bit(14 - i, 8);
        fmt1 = (fmt1 << 1) | b;
    }
    let fmt2 = 0;
    for (let i = 0; i < 15; i++) {
        const b = i < 7 ? bit(size - 1 - i, 8) : bit(8, size - 15 + i);
        fmt2 = (fmt2 << 1) | b;
    }
    assert.equal(fmt1, fmt2, 'both format info strips must match');

    const unmaskedFmt = fmt1 ^ 0x5412;
    // Verify BCH(15,5) generator 0x537 remainder is 0
    let rem = unmaskedFmt;
    for (let i = 14; i >= 10; i--) {
        if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    assert.equal(rem, 0, 'format info BCH check must be 0');

    const ecLevel = (unmaskedFmt >>> 13) & 0x3;
    const maskId = (unmaskedFmt >>> 10) & 0x7;
    assert.equal(ecLevel, 0, 'EC level M must be 00');

    // Mark function modules identically to spec
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const markRect = (r0, c0, h, w) => {
        for (let r = r0; r < r0 + h; r++) {
            for (let c = c0; c < c0 + w; c++) {
                if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r][c] = 1;
            }
        }
    };
    markRect(0, 0, 9, 9);
    markRect(0, size - 8, 9, 8);
    markRect(size - 8, 0, 8, 9);
    for (let i = 8; i < size - 8; i++) {
        isFunc[6][i] = 1;
        isFunc[i][6] = 1;
    }
    for (const r of ALIGN_CENTERS[version]) {
        for (const c of ALIGN_CENTERS[version]) {
            if (!isFunc[r][c]) markRect(r - 2, c - 2, 5, 5);
        }
    }
    if (version >= 7) {
        markRect(0, size - 11, 6, 3);
        markRect(size - 11, 0, 3, 6);
    }

    // Extract zigzag bitstream and unmask
    const bits = [];
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
        if (col === 6) col--;
        for (let step = 0; step < size; step++) {
            const r = upward ? size - 1 - step : step;
            for (let dc = 0; dc < 2; dc++) {
                const c = col - dc;
                if (isFunc[r][c]) continue;
                let b = bit(r, c);
                let invert = false;
                switch (maskId) {
                    case 0: invert = (r + c) % 2 === 0; break;
                    case 1: invert = r % 2 === 0; break;
                    case 2: invert = c % 3 === 0; break;
                    case 3: invert = (r + c) % 3 === 0; break;
                    case 4: invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
                    case 5: invert = ((r * c) % 2) + ((r * c) % 3) === 0; break;
                    case 6: invert = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
                    case 7: invert = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
                }
                if (invert) b ^= 1;
                bits.push(b);
            }
        }
        upward = !upward;
    }

    const codewords = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
        let byte = 0;
        for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
        codewords.push(byte);
    }

    const blocks = VERSION_BLOCKS[version];
    const dataBlocks = blocks.map(([d]) => new Uint8Array(d));
    const ecBlocks = blocks.map(([, e]) => new Uint8Array(e));
    let idx = 0;
    const maxData = Math.max(...blocks.map(b => b[0]));
    for (let i = 0; i < maxData; i++) {
        for (let b = 0; b < blocks.length; b++) {
            if (i < blocks[b][0]) dataBlocks[b][i] = codewords[idx++];
        }
    }
    const maxEc = Math.max(...blocks.map(b => b[1]));
    for (let i = 0; i < maxEc; i++) {
        for (let b = 0; b < blocks.length; b++) {
            if (i < blocks[b][1]) ecBlocks[b][i] = codewords[idx++];
        }
    }

    for (let b = 0; b < blocks.length; b++) {
        const expectedEc = rsEncode(dataBlocks[b], blocks[b][1]);
        assert.deepEqual(ecBlocks[b], expectedEc, `RS check failed on block ${b}`);
    }

    const dataBits = [];
    for (const blk of dataBlocks) {
        for (const byte of blk) {
            for (let j = 7; j >= 0; j--) dataBits.push((byte >>> j) & 1);
        }
    }
    const readBits = (offset, len) => {
        let v = 0;
        for (let i = 0; i < len; i++) v = (v << 1) | dataBits[offset + i];
        return v;
    };
    assert.equal(readBits(0, 4), 0b0100, 'mode must be Byte (0100)');
    const lenBits = version >= 10 ? 16 : 8;
    const count = readBits(4, lenBits);
    const out = Buffer.alloc(count);
    let pos = 4 + lenBits;
    for (let i = 0; i < count; i++) {
        out[i] = readBits(pos, 8);
        pos += 8;
    }
    return out.toString('utf8');
}

test('rsGenerator and rsEncode produce valid Reed-Solomon check bytes', () => {
    const data = Uint8Array.from([0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11]);
    const ec = rsEncode(data, 10);
    assert.equal(ec.length, 10);
    assert.equal(rsGenerator(10).length, 11);
    assert.ok(ec.some(b => b !== 0));
});

test('encodeQrMatrix draws finder patterns and timing patterns accurately', () => {
    const { size, modules, version } = encodeQrMatrix('https://192.168.1.10:41000/pair?t=abc123');
    assert.ok(version >= 3 && version <= 5);
    assert.equal(size, version * 4 + 17);
    assert.equal(modules.length, size);

    for (let i = 0; i < 7; i++) {
        assert.equal(modules[0][i], true);
        assert.equal(modules[6][i], true);
        assert.equal(modules[i][0], true);
        assert.equal(modules[i][6], true);
    }
    assert.equal(modules[3][3], true);
    assert.equal(modules[1][1], false);
    assert.equal(modules[4 * version + 9][8], true);
});

test('full ISO/IEC 18004 round-trip decode succeeds across Versions 1-10', () => {
    const samples = [
        'https://a.co/t',
        'https://192.168.0.133:41000/pair?t=MWQe-6UEsEVey6hPFIcY8UHKFwl0hAFb',
        'https://74.141.236.161:41000/pair?t=MWQe-6UEsEVey6hPFIcY8UHKFwl0hAFb',
        'https://my-long-ddns-hostname.example.org:41234/pair?t=' + 'A'.repeat(64),
        'https://very-long-host.example.com:41234/pair?t=' + 'B'.repeat(140)
    ];
    for (const url of samples) {
        const encoded = encodeQrMatrix(url);
        const decoded = decodeQrMatrix(encoded);
        assert.equal(decoded, url);
    }
});

test('renderQrSvg outputs valid crisp SVG for short and long pairing URLs', () => {
    const shortSvg = renderQrSvg('https://127.0.0.1:41000/pair?t=tok');
    assert.match(shortSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" shape-rendering="crispEdges"/);
    assert.match(shortSvg, /<path d="M/);

    const longUrl = 'https://my-long-ddns-hostname.example.org:41234/pair?t=' + 'A'.repeat(64);
    const longSvg = renderQrSvg(longUrl);
    assert.match(longSvg, /<\/svg>$/);

    assert.throws(() => renderQrSvg('x'.repeat(300)), RangeError);
});
