// Password, clipboard and PEM file helpers (loaded by the main page; also unit-tested in Node).

// No look-alikes (0 O 1 l I) and no ',' or ':', which SASL_USERS uses as separators.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_';

// crypto.getRandomValues also works on plain-HTTP pages (unlike navigator.clipboard).
function generatePassword(length = 24) {
    // Rejection sampling: bytes above the last full multiple of the alphabet size would bias the result
    const limit = 256 - (256 % PASSWORD_ALPHABET.length);
    let out = '';
    while (out.length < length) {
        for (const b of crypto.getRandomValues(new Uint8Array(length))) {
            if (b < limit && out.length < length) out += PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length];
        }
    }
    return out;
}

// Only the CERTIFICATE blocks of a PEM text, so a private key pasted alongside is never copied.
function certificateBlocks(pem) {
    const blocks = String(pem || '').match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g);
    return blocks ? blocks.join('\n') + '\n' : '';
}

// The part of a loaded file that belongs in a field: kind is 'cert' or 'key'.
// Throws an Error with a message for the user (which never quotes the file).
function pickPem(text, kind) {
    const pem = String(text || '').replace(/\r\n?/g, '\n');
    if (pem.includes('\u0000') || !pem.includes('-----BEGIN ')) {
        throw new Error('Not a PEM file. Binary formats (DER, .p12, .pfx) are not supported: export it as PEM.');
    }
    const certs = certificateBlocks(pem);
    const encrypted = /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type: *4, *ENCRYPTED/.test(pem);
    const keys = pem.match(/-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----[A-Za-z0-9+/=\s]+?-----END \1-----/g) || [];
    if (kind === 'cert') {
        if (certs) return certs;
        throw new Error(keys.length || encrypted ? 'This file holds a private key, not a certificate.' : 'No certificate found in this file.');
    }
    if (encrypted) throw new Error('This private key is password-protected. Export it as unencrypted PEM.');
    if (keys.length > 1) throw new Error('This file holds more than one private key.');
    if (keys.length === 1) return keys[0] + '\n';
    throw new Error(certs ? 'This file holds a certificate, not a private key.' : 'No private key found in this file.');
}

// Returns false if the browser refused; the caller then selects the text for a manual Ctrl+C.
async function copyText(text) {
    // The Clipboard API only exists on HTTPS and localhost
    if (navigator.clipboard && window.isSecureContext) {
        try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* try the fallback */ }
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    const previous = document.activeElement;
    area.select();
    let ok = false;
    // Deprecated, but the only way to copy on a plain-HTTP page
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; } // NOSONAR
    area.remove();
    if (previous?.focus) previous.focus({ preventScroll: true });
    return ok;
}

if (typeof module !== 'undefined') module.exports = { PASSWORD_ALPHABET, generatePassword, certificateBlocks, pickPem, copyText };
