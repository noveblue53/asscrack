// Pure-JS persistent self-signed X.509 certificate generator for the desktop-hosted HTTPS bridge.
// Generates an ECDSA P-256 certificate with SANs so mobile browsers only accept the cert warning once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const CERT_FILE = 'cert.json';
const CA_FILE = 'ca.json';
const CA_CN = 'ASSCRACK Mobile Bridge CA';
const LEAF_CN = 'ASSCRACK Mobile Bridge';
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

function derLength(len) {
    if (len < 0x80) return Buffer.from([len]);
    const bytes = [];
    let n = len;
    while (n > 0) {
        bytes.unshift(n & 0xff);
        n >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, body) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derInt(value) {
    let buf;
    if (typeof value === 'number') {
        if (value === 0) return derTag(0x02, Buffer.from([0]));
        const bytes = [];
        let n = value;
        while (n > 0) {
            bytes.unshift(n & 0xff);
            n >>= 8;
        }
        buf = Buffer.from(bytes);
    } else {
        buf = Buffer.from(value);
        let i = 0;
        while (i < buf.length - 1 && buf[i] === 0 && (buf[i + 1] & 0x80) === 0) i++;
        buf = buf.subarray(i);
    }
    if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
    return derTag(0x02, buf);
}

function derOid(oid) {
    const parts = oid.split('.').map(Number);
    const out = [parts[0] * 40 + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let v = parts[i];
        if (v < 0x80) {
            out.push(v);
            continue;
        }
        const enc = [v & 0x7f];
        v >>= 7;
        while (v > 0) {
            enc.unshift((v & 0x7f) | 0x80);
            v >>= 7;
        }
        out.push(...enc);
    }
    return derTag(0x06, Buffer.from(out));
}

function derBitString(bytes, unusedBits = 0) {
    return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), Buffer.from(bytes)]));
}

function derOctetString(bytes) {
    return derTag(0x04, bytes);
}

function derUtf8(str) {
    return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derIa5(str) {
    return derTag(0x16, Buffer.from(str, 'ascii'));
}

function derBool(val) {
    return derTag(0x01, Buffer.from([val ? 0xff : 0x00]));
}

function derSeq(items) {
    return derTag(0x30, Buffer.concat(items));
}

function derSet(items) {
    return derTag(0x31, Buffer.concat(items));
}

function derContext(tagNum, inner, constructed = true) {
    return derTag((constructed ? 0xa0 : 0x80) | tagNum, inner);
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function derTime(date) {
    const year = date.getUTCFullYear();
    const rest =
        pad2(date.getUTCMonth() + 1) +
        pad2(date.getUTCDate()) +
        pad2(date.getUTCHours()) +
        pad2(date.getUTCMinutes()) +
        pad2(date.getUTCSeconds()) +
        'Z';
    if (year >= 1950 && year < 2050) {
        return derTag(0x17, Buffer.from(pad2(year % 100) + rest, 'ascii'));
    }
    return derTag(0x18, Buffer.from(String(year).padStart(4, '0') + rest, 'ascii'));
}

function parseIpv4Bytes(ip) {
    return Buffer.from(ip.split('.').map(Number));
}

function parseIpv6Bytes(ip) {
    const [head, tail] = ip.split('::');
    const headParts = head ? head.split(':').filter(Boolean) : [];
    const tailParts = tail !== undefined ? tail.split(':').filter(Boolean) : [];
    const expandEmbedded = parts => {
        const out = [];
        for (const p of parts) {
            if (p.includes('.')) {
                const b = parseIpv4Bytes(p);
                out.push(((b[0] << 8) | b[1]).toString(16), ((b[2] << 8) | b[3]).toString(16));
            } else {
                out.push(p);
            }
        }
        return out;
    };
    const h = expandEmbedded(headParts);
    const t = expandEmbedded(tailParts);
    const missing = tail !== undefined ? Math.max(0, 8 - h.length - t.length) : 0;
    const groups = [...h, ...Array(missing).fill('0'), ...t];
    const buf = Buffer.alloc(16);
    for (let i = 0; i < 8; i++) {
        buf.writeUInt16BE(parseInt(groups[i] || '0', 16), i * 2);
    }
    return buf;
}

/**
 * Normalize and deduplicate SAN entries (always including loopback SANs).
 */
export function normalizeSans(sans = []) {
    const seen = new Set();
    const out = [];
    const add = raw => {
        if (typeof raw !== 'string') return;
        const val = raw.trim().replace(/^\[|\]$/g, '');
        if (!val) return;
        const key = net.isIP(val) ? val.toLowerCase() : val.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(key);
    };
    add('127.0.0.1');
    add('::1');
    add('localhost');
    for (const s of sans) add(s);
    return out;
}

function encodeSanExtension(sans) {
    const entries = [];
    for (const entry of sans) {
        const ipVer = net.isIP(entry);
        if (ipVer === 4) {
            entries.push(derContext(7, parseIpv4Bytes(entry), false));
        } else if (ipVer === 6) {
            entries.push(derContext(7, parseIpv6Bytes(entry), false));
        } else {
            entries.push(derContext(2, Buffer.from(entry, 'ascii'), false));
        }
    }
    return derSeq([derOid('2.5.29.17'), derOctetString(derSeq(entries))]);
}

function toPem(label, der) {
    const b64 = der.toString('base64').match(/.{1,64}/g)?.join('\n') ?? '';
    return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

function buildRdn(cn) {
    return derSeq([derSet([derSeq([derOid('2.5.4.3'), derUtf8(cn)])])]);
}

function computeSki(spkiDer) {
    return crypto.createHash('sha1').update(spkiDer).digest();
}

function signX509({ subjectCn, issuerCn, spkiDer, signingKey, notBefore, notAfter, extensionsList }) {
    const serial = crypto.randomBytes(16);
    serial[0] = (serial[0] & 0x7f) | 0x01;
    const sigAlg = derSeq([derOid('1.2.840.10045.4.3.2')]); // ecdsa-with-SHA256
    const validity = derSeq([derTime(notBefore), derTime(notAfter)]);
    const extensions = derContext(3, derSeq(extensionsList), true);
    const tbs = derSeq([
        derContext(0, derInt(2), true),
        derInt(serial),
        sigAlg,
        buildRdn(issuerCn),
        validity,
        buildRdn(subjectCn),
        spkiDer,
        extensions
    ]);
    const signature = crypto.sign('sha256', tbs, signingKey);
    return toPem('CERTIFICATE', derSeq([tbs, sigAlg, derBitString(signature, 0)]));
}

/**
 * Generate a self-signed ECDSA P-256 X.509 v3 certificate in pure JS using Node crypto.
 */
export function generateSelfSignedCert({ sans = [], now = new Date(), validityDays = 397 } = {}) {
    const normalizedSans = normalizeSans(sans);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

    const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
    const notAfter = new Date(now.getTime() + validityDays * 86400 * 1000);

    const extBasicConstraints = derSeq([
        derOid('2.5.29.19'),
        derBool(true),
        derOctetString(derSeq([]))
    ]);
    const extKeyUsage = derSeq([
        derOid('2.5.29.15'),
        derBool(true),
        derOctetString(derBitString(Buffer.from([0xa0]), 5))
    ]);
    const extExtKeyUsage = derSeq([
        derOid('2.5.29.37'),
        derOctetString(derSeq([derOid('1.3.6.1.5.5.7.3.1')]))
    ]);
    const extSan = encodeSanExtension(normalizedSans);

    const certPem = signX509({
        subjectCn: LEAF_CN,
        issuerCn: LEAF_CN,
        spkiDer,
        signingKey: privateKey,
        notBefore,
        notAfter,
        extensionsList: [extBasicConstraints, extKeyUsage, extExtKeyUsage, extSan]
    });
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const parsed = new crypto.X509Certificate(certPem);

    return {
        certPem,
        keyPem,
        sans: normalizedSans,
        fingerprint256: parsed.fingerprint256,
        notAfter: notAfter.toISOString()
    };
}

/**
 * Generate an ECDSA P-256 X.509 v3 Root CA certificate for the local mobile bridge.
 */
export function generateBridgeCa({ now = new Date(), validityDays = 3650 } = {}) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const ski = computeSki(spkiDer);

    const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
    const notAfter = new Date(now.getTime() + validityDays * 86400 * 1000);

    const extBasicConstraints = derSeq([
        derOid('2.5.29.19'),
        derBool(true),
        derOctetString(derSeq([derBool(true), derInt(0)]))
    ]);
    const extKeyUsage = derSeq([
        derOid('2.5.29.15'),
        derBool(true),
        derOctetString(derBitString(Buffer.from([0x06]), 1))
    ]);
    const extSki = derSeq([
        derOid('2.5.29.14'),
        derOctetString(derOctetString(ski))
    ]);

    const certPem = signX509({
        subjectCn: CA_CN,
        issuerCn: CA_CN,
        spkiDer,
        signingKey: privateKey,
        notBefore,
        notAfter,
        extensionsList: [extBasicConstraints, extKeyUsage, extSki]
    });
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const parsed = new crypto.X509Certificate(certPem);

    return {
        certPem,
        keyPem,
        skiHex: ski.toString('hex'),
        fingerprint256: parsed.fingerprint256,
        notAfter: notAfter.toISOString()
    };
}

/**
 * Generate a leaf server certificate signed by the persistent Bridge Root CA.
 */
export function generateSignedServerCert({ sans = [], ca, now = new Date(), validityDays = 397 } = {}) {
    const normalizedSans = normalizeSans(sans);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const caKey = crypto.createPrivateKey(ca.keyPem);
    const caSki = Buffer.from(ca.skiHex || computeSki(crypto.createPublicKey(ca.certPem).export({ type: 'spki', format: 'der' })).toString('hex'), 'hex');

    const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
    const notAfter = new Date(now.getTime() + validityDays * 86400 * 1000);

    const extBasicConstraints = derSeq([
        derOid('2.5.29.19'),
        derBool(true),
        derOctetString(derSeq([]))
    ]);
    const extKeyUsage = derSeq([
        derOid('2.5.29.15'),
        derBool(true),
        derOctetString(derBitString(Buffer.from([0x80]), 7))
    ]);
    const extExtKeyUsage = derSeq([
        derOid('2.5.29.37'),
        derOctetString(derSeq([derOid('1.3.6.1.5.5.7.3.1')]))
    ]);
    const extSan = encodeSanExtension(normalizedSans);
    const extAki = derSeq([
        derOid('2.5.29.35'),
        derOctetString(derSeq([derContext(0, caSki, false)]))
    ]);

    const leafPem = signX509({
        subjectCn: LEAF_CN,
        issuerCn: CA_CN,
        spkiDer,
        signingKey: caKey,
        notBefore,
        notAfter,
        extensionsList: [extBasicConstraints, extKeyUsage, extExtKeyUsage, extSan, extAki]
    });
    const leafKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const parsed = new crypto.X509Certificate(leafPem);

    return {
        certPem: `${leafPem}\n${ca.certPem}`,
        keyPem: leafKeyPem,
        caCertPem: ca.certPem,
        sans: normalizedSans,
        fingerprint256: parsed.fingerprint256,
        notAfter: notAfter.toISOString()
    };
}

function writeAtomicJson(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
}

function certMatchesSans(existingSans, neededSans) {
    const have = new Set(normalizeSans(existingSans));
    return neededSans.every(s => have.has(s));
}

/**
 * Load a persisted Bridge Root CA from `dir/ca.json`, or generate and persist a new one
 * if missing, corrupt, or within 30 days of expiry.
 */
export function ensureBridgeCa(dir, { now = new Date() } = {}) {
    const caPath = path.join(dir, CA_FILE);
    try {
        if (fs.existsSync(caPath)) {
            const stored = JSON.parse(fs.readFileSync(caPath, 'utf8'));
            if (stored?.certPem && stored?.keyPem && stored?.skiHex) {
                const parsed = new crypto.X509Certificate(stored.certPem);
                crypto.createPrivateKey(stored.keyPem);
                const expiresAt = Date.parse(parsed.validTo);
                if (parsed.ca && Number.isFinite(expiresAt) && expiresAt - now.getTime() > RENEW_BEFORE_MS) {
                    return stored;
                }
            }
        }
    } catch {
        // Regenerate if stored CA is unreadable or invalid.
    }

    const created = generateBridgeCa({ now });
    writeAtomicJson(caPath, created);
    return created;
}

/**
 * Load a persisted CA-signed server certificate from `dir/cert.json`, or generate and persist a new one
 * if missing, corrupt, near expiry, not signed by the persistent CA, or missing any requested SAN.
 */
export function ensureMobileCert(dir, { sans = [], now = new Date() } = {}) {
    const ca = ensureBridgeCa(dir, { now });
    const caPubKey = crypto.createPublicKey(ca.certPem);
    const filePath = path.join(dir, CERT_FILE);
    const neededSans = normalizeSans(sans);
    try {
        if (fs.existsSync(filePath)) {
            const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (stored?.certPem && stored?.keyPem) {
                const parsed = new crypto.X509Certificate(stored.certPem);
                crypto.createPrivateKey(stored.keyPem);
                const expiresAt = Date.parse(parsed.validTo);
                if (
                    Number.isFinite(expiresAt) &&
                    expiresAt - now.getTime() > RENEW_BEFORE_MS &&
                    certMatchesSans(stored.sans, neededSans) &&
                    parsed.verify(caPubKey)
                ) {
                    return {
                        certPem: stored.certPem,
                        keyPem: stored.keyPem,
                        caCertPem: ca.certPem,
                        sans: stored.sans,
                        fingerprint256: parsed.fingerprint256,
                        notAfter: new Date(expiresAt).toISOString(),
                        reused: true
                    };
                }
            }
        }
    } catch {
        // Regenerate if stored cert is unreadable or invalid.
    }

    const created = generateSignedServerCert({ sans: neededSans, ca, now });
    writeAtomicJson(filePath, created);
    return { ...created, reused: false };
}
