const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-env-'));
process.env.CONFIG_FILE = path.join(tmp, 'none.json');
const { envOrFile } = require('../env');
const PostfixManager = require('../postfix-manager');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const secret = (name, content) => { const f = path.join(tmp, name); fs.writeFileSync(f, content); return f; };

test('plain variable, unset variable', () => {
    assert.equal(envOrFile('X', { X: 'plain' }), 'plain');
    assert.equal(envOrFile('X', {}), undefined);
});

test('NAME_FILE is read, trailing newline removed, and wins over NAME', () => {
    const f = secret('a', 'from-file\n');
    assert.equal(envOrFile('X', { X_FILE: f }), 'from-file');
    assert.equal(envOrFile('X', { X: 'plain', X_FILE: f }), 'from-file');
    assert.equal(envOrFile('X', { X_FILE: secret('b', 'multi\nline\n') }), 'multi\nline');
    assert.equal(envOrFile('X', { X_FILE: secret('c', 'win\r\n') }), 'win');
});

test('an unreadable NAME_FILE is reported and falls back to NAME', (t) => {
    const errors = [];
    t.mock.method(console, 'error', (...a) => errors.push(a.join(' ')));
    assert.equal(envOrFile('X', { X: 'fallback', X_FILE: path.join(tmp, 'missing') }), 'fallback');
    assert.match(errors.join(), /Cannot read X_FILE/);
});

test('getConfig() takes UPSTREAM_PASSWORD and SASL_USERS from *_FILE', () => {
    const saved = { ...process.env };
    process.env.UPSTREAM_PASSWORD_FILE = secret('up', 'upstream-secret\n');
    process.env.SASL_USERS_FILE = secret('users', 'alice:pw1,bob:pw:with:colons\n');
    try {
        const cfg = PostfixManager.getConfig();
        assert.equal(cfg.upstream.password, 'upstream-secret');
        assert.equal(cfg.upstream.auth, true);
        assert.deepEqual(cfg.users, [{ username: 'alice', password: 'pw1' }, { username: 'bob', password: 'pw:with:colons' }]);
    } finally {
        delete process.env.UPSTREAM_PASSWORD_FILE;
        delete process.env.SASL_USERS_FILE;
        Object.assign(process.env, saved);
    }
});
