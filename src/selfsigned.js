const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const MAX_DAYS = 3650;

const isIp = (v) => /^[0-9.]+$/.test(v) ? /^(\d{1,3}\.){3}\d{1,3}$/.test(v) : /^[0-9A-Fa-f:]+$/.test(v) && v.includes(':');

/**
 * Generate a self-signed certificate + private key (PEM) using the openssl CLI.
 * Nothing is persisted: the caller receives the PEM strings; they are only stored
 * when the user saves the configuration (config.json -> /etc/postfix/certs).
 */
function generateSelfSigned({ commonName, altNames = [], days = 365 } = {}) {
    if (typeof commonName !== 'string' || !HOST_RE.test(commonName)) {
        throw new Error('Invalid common name (hostname characters only)');
    }
    days = Number(days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
        throw new Error(`Days must be between 1 and ${MAX_DAYS}`);
    }
    const names = [...new Set([commonName, ...altNames.map(n => String(n).trim()).filter(Boolean)])];
    if (names.length > 20) throw new Error('Too many alternative names (max 20)');
    const san = names.map(n => {
        if (isIp(n)) return `IP:${n}`;
        if (!HOST_RE.test(n)) throw new Error(`Invalid alternative name: ${n}`);
        return `DNS:${n}`;
    }).join(',');

    // Private temp dir (0700) so the key never touches a shared location
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfsigned-'));
    try {
        const keyFile = path.join(dir, 'key.pem');
        const certFile = path.join(dir, 'cert.pem');
        const r = spawnSync('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
            '-days', String(days), '-subj', `/CN=${commonName}`,
            '-addext', `subjectAltName=${san}`,
            '-keyout', keyFile, '-out', certFile
        ], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`openssl failed: ${(r.stderr || r.error || '').toString().trim()}`);
        const cert = fs.readFileSync(certFile, 'utf8');
        const key = fs.readFileSync(keyFile, 'utf8');
        const x509 = new crypto.X509Certificate(cert);
        return { cert, key, notAfter: x509.validTo, fingerprint: x509.fingerprint256, subjectAltName: x509.subjectAltName };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/** Returns an error string if cert/key are not a valid, matching PEM pair; otherwise null. */
function validateCertKeyPair(cert, key) {
    try {
        const x509 = new crypto.X509Certificate(cert);
        const priv = crypto.createPrivateKey(key);
        if (!x509.checkPrivateKey(priv)) return 'Certificate and private key do not match';
        return null;
    } catch (e) {
        return `Invalid certificate or private key: ${e.message}`;
    }
}

// Node gives undefined, not '', for an empty subject or issuer
const nameOf = (dn) => String(dn || '').replaceAll('\n', ', ');

const fieldOf = (dn, key) => {
    const line = String(dn || '').split('\n').find(l => l.startsWith(key + '='));
    return line ? line.slice(key.length + 1) : '';
};

/** Summarise a PEM certificate for display. Throws if it cannot be parsed. */
function inspectCertificate(pem) {
    const x509 = new crypto.X509Certificate(pem);
    const altNames = String(x509.subjectAltName || '')
        .split(/,\s*/)
        .map(e => e.replace(/^DNS:/, '').replace(/^IP Address:/, ''))
        .filter(Boolean);
    const notAfter = new Date(x509.validTo);
    return {
        commonName: fieldOf(x509.subject, 'CN'),
        altNames,
        issuer: fieldOf(x509.issuer, 'CN') || nameOf(x509.issuer),
        selfSigned: x509.checkIssued(x509),
        notBefore: x509.validFrom,
        notAfter: x509.validTo,
        daysLeft: Math.floor((notAfter - Date.now()) / 86400000),
        fingerprint: x509.fingerprint256
    };
}

const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g;

/**
 * Parse a PEM bundle of trusted CA certificates (public certificates only).
 * Returns one summary per certificate; throws an Error with a user-readable message otherwise.
 */
function parseCaBundle(pem) {
    const text = String(pem || '');
    if (text.length > 200000) throw new Error('CA bundle is too large');
    const blocks = text.match(CERT_BLOCK) || [];
    if (blocks.length === 0) throw new Error('no PEM certificate found');
    if (blocks.length > 20) throw new Error('too many certificates (max 20)');
    // Anything that is not a certificate (especially a private key) must not be stored here.
    if (/-----BEGIN (?!CERTIFICATE-----)/.test(text.replace(CERT_BLOCK, ''))) {
        throw new Error('only CERTIFICATE blocks are allowed (never paste a private key here)');
    }
    return blocks.map((b, i) => {
        try {
            const x = new crypto.X509Certificate(b);
            return {
                commonName: fieldOf(x.subject, 'CN') || nameOf(x.subject),
                issuer: fieldOf(x.issuer, 'CN') || nameOf(x.issuer),
                selfSigned: x.checkIssued(x),
                notAfter: x.validTo,
                daysLeft: Math.floor((new Date(x.validTo) - Date.now()) / 86400000)
            };
        } catch {
            throw new Error(`certificate #${i + 1} cannot be parsed`);
        }
    });
}

module.exports = { generateSelfSigned, validateCertKeyPair, inspectCertificate, parseCaBundle };
