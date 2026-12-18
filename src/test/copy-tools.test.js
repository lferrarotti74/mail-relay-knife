const test = require('node:test');
const assert = require('node:assert/strict');
const { PASSWORD_ALPHABET, generatePassword, certificateBlocks, pickPem, copyText } = require('../public/copy-tools');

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

// copyText() runs in the browser: stand in for the few DOM objects it touches.
function fakeBrowser(t, { secure = false, writeText, execCommand = () => true, focused } = {}) {
    const added = [];
    const area = { style: {}, setAttribute() {}, select() {}, remove() { added.splice(added.indexOf(this), 1); } };
    const globals = {
        window: { isSecureContext: secure },
        navigator: { clipboard: writeText && { writeText } },
        document: { activeElement: focused, createElement: () => area, body: { appendChild: (el) => added.push(el) }, execCommand }
    };
    for (const [name, value] of Object.entries(globals)) {
        const original = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { value, configurable: true });
        t.after(() => {
            if (original) Object.defineProperty(globalThis, name, original);
            else delete globalThis[name];
        });
    }
    return { area, added };
}

test('copy: uses the Clipboard API on a secure page', async (t) => {
    const written = [];
    const page = fakeBrowser(t, { secure: true, writeText: async (v) => written.push(v), execCommand: () => assert.fail('no fallback') });
    assert.equal(await copyText('secret'), true);
    assert.deepEqual(written, ['secret']);
    assert.equal(page.area.value, undefined);
});

test('copy: falls back on plain HTTP or a refused clipboard, restores focus and removes the helper field', async (t) => {
    for (const options of [{ secure: false }, { secure: true, writeText: async () => { throw new Error('denied'); } }]) {
        await t.test(`secure=${options.secure}`, async (t2) => {
            let refocused = 0;
            const page = fakeBrowser(t2, { ...options, focused: { focus: () => refocused++ } });
            assert.equal(await copyText('secret'), true);
            assert.equal(page.area.value, 'secret');
            assert.equal(refocused, 1);
            assert.deepEqual(page.added, [], 'the text must not stay in the page');
        });
    }
});

test('copy: reports a refusal so the caller can select the text', async (t) => {
    for (const execCommand of [() => false, () => { throw new Error('unsupported'); }]) {
        await t.test(String(execCommand), async (t2) => {
            const page = fakeBrowser(t2, { execCommand });
            assert.equal(await copyText('secret'), false);
            assert.deepEqual(page.added, []);
        });
    }
});

test('loading a file: empty input is refused', () => {
    assert.throws(() => pickPem(undefined, 'key'), /Not a PEM file/);
    assert.equal(certificateBlocks(undefined), '');
});

test('loading a key: a file with neither key nor certificate is refused', () => {
    assert.throws(() => pickPem('-----BEGIN CERTIFICATE REQUEST-----\nQUJD\n-----END CERTIFICATE REQUEST-----', 'key'), /No private key/);
});
