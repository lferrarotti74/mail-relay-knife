const test = require('node:test');
const assert = require('node:assert/strict');
const { PASSWORD_ALPHABET, generatePassword, certificateBlocks, pickPem } = require('../public/copy-tools');

test('generated passwords: length, safe alphabet, not repeated', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
        const p = generatePassword();
        assert.equal(p.length, 24);
        assert.ok([...p].every(c => PASSWORD_ALPHABET.includes(c)), p);
        seen.add(p);
    }
    assert.equal(seen.size, 200);
    assert.doesNotMatch(PASSWORD_ALPHABET, /[,:\s0O1lI]/);
});

test('only certificate blocks are copied, never a private key', () => {
    const cert = '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----';
    const key = '-----BEGIN PRIVATE KEY-----\nU0VDUkVU\n-----END PRIVATE KEY-----';
    assert.equal(certificateBlocks(`${key}\n${cert}\n`), `${cert}\n`);
    assert.equal(certificateBlocks(`${cert}\n${cert}`), `${cert}\n${cert}\n`);
    assert.equal(certificateBlocks(key), '');
    assert.equal(certificateBlocks(''), '');
});

test('loading a file: each field takes only its own blocks', () => {
    const block = (type) => `-----BEGIN ${type}-----\nQUJD\n-----END ${type}-----`;
    const cert = block('CERTIFICATE');
    for (const type of ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY']) {
        const both = `Bag Attributes\r\n${block(type)}\r\n${cert}\r\n`.replace(/([^\r])\n/g, '$1\r\n');
        assert.equal(pickPem(both, 'cert'), `${cert}\n`, type);
        assert.equal(pickPem(both, 'key'), `${block(type)}\n`, type);
    }
});

test('loading a file: wrong, protected or binary files are refused', () => {
    const block = (type, head = '') => `-----BEGIN ${type}-----\n${head}QUJD\n-----END ${type}-----`;
    assert.throws(() => pickPem(block('PRIVATE KEY'), 'cert'), /private key, not a certificate/);
    assert.throws(() => pickPem(block('CERTIFICATE'), 'key'), /certificate, not a private key/);
    assert.throws(() => pickPem(block('ENCRYPTED PRIVATE KEY'), 'key'), /password-protected/);
    assert.throws(() => pickPem(block('RSA PRIVATE KEY', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,AB\n\n'), 'key'), /password-protected/);
    assert.throws(() => pickPem(`${block('PRIVATE KEY')}\n${block('PRIVATE KEY')}`, 'key'), /more than one/);
    assert.throws(() => pickPem('0\u0082\u0003\u0000binary', 'cert'), /Not a PEM file/);
    assert.throws(() => pickPem(block('CERTIFICATE REQUEST'), 'cert'), /No certificate/);
});
