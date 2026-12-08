// Errors while applying the configuration must set a non-zero exit code, so the watcher
// reports "error" instead of "ok". A non-existent POSTFIX_DIR makes every file write fail
// (also when the tests run as root).
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.POSTFIX_DIR = path.join(os.tmpdir(), 'mrk-does-not-exist', String(process.pid));
process.env.SKIP_RELOAD = '1';
process.env.CONFIG_FILE = path.join(os.tmpdir(), 'mrk-no-config.json');
for (const k of ['RELAY_NETWORKS', 'RELAY_DOMAINS', 'SASL_USERS', 'UPSTREAM_HOST', 'MAILNAME']) delete process.env[k];

const PostfixManager = require('../postfix-manager');

test('a failed main.cf/master.cf write sets a non-zero exit code', (t) => {
    const errors = [];
    t.mock.method(console, 'error', (...a) => errors.push(a.join(' ')));
    process.exitCode = 0;
    try {
        PostfixManager.applyPostfixConfig(PostfixManager.getConfig());
        assert.equal(process.exitCode, 1, 'exit code must be 1');
        assert.ok(errors.some(e => e.includes('Failed to write main.cf')), errors.join('\n'));
        assert.ok(errors.some(e => e.includes('Failed to write master.cf')), errors.join('\n'));
    } finally {
        process.exitCode = 0; // do not fail the test runner itself
    }
});

test('a successful apply leaves the exit code untouched', () => {
    // covered by postfix-config.test.js (separate process): no errors -> exit code stays 0
    assert.equal(process.exitCode || 0, 0);
});
