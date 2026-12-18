// Failures of the filesystem during an apply or a save must be reported, never silently ignored.
// Every failure is produced by the layout on disk, so it also happens when the tests run as root.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-fail-'));
const blocker = path.join(tmp, 'a-file');
fs.writeFileSync(blocker, '');
// A directory where the SASL database should be: it exists, but cannot be unlinked
fs.mkdirSync(path.join(tmp, 'sasl2', 'sasldb2'), { recursive: true });
process.env.SASL_DIR = path.join(tmp, 'sasl2');
process.env.POSTFIX_DIR = path.join(tmp, 'postfix');
process.env.CONFIG_FILE = path.join(blocker, 'config', 'config.json'); // parent is a file
process.env.TRIGGER_FILE = path.join(tmp, 'trigger');
process.env.APPLY_LOG_FILE = path.join(tmp, 'apply.log');
process.env.SENDER_SHARED = 'noreply@example.com';
for (const k of ['RELAY_NETWORKS', 'RELAY_DOMAINS', 'SASL_USERS', 'UPSTREAM_HOST', 'MAILNAME']) delete process.env[k];

const PostfixManager = require('../postfix-manager');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function capture(t) {
    const errors = [];
    t.mock.method(console, 'error', (...a) => errors.push(a.join(' ')));
    t.mock.method(console, 'log', () => {});
    t.after(() => { process.exitCode = 0; });
    return errors;
}

test('a SASL database that cannot be removed fails the apply', (t) => {
    const errors = capture(t);
    const config = PostfixManager.getConfig();
    config.users = [{ username: 'alice', password: '' }]; // no password: saslpasswd2 is not run
    PostfixManager.writeConfigFiles(config);
    assert.equal(process.exitCode, 1);
    assert.ok(errors.some(e => e.includes('Failed to remove stale SASL DB')), errors.join('\n'));
});

test('a config directory that cannot be created is logged and the save throws', (t) => {
    const errors = capture(t);
    assert.throws(() => PostfixManager.saveConfig(PostfixManager.getConfig()));
    assert.ok(errors.some(e => e.includes('Failed to create config directory')), errors.join('\n'));
});

test('text settings from the environment are used as they are', (t) => {
    capture(t);
    assert.equal(PostfixManager.getConfig().sender.sharedSenders, 'noreply@example.com');
});

test('last apply error: empty without a log, last lines when none looks like an error', () => {
    assert.equal(PostfixManager.lastApplyError(), '');
    fs.writeFileSync(process.env.APPLY_LOG_FILE, 'one\ntwo\n    at frame\nthree\nfour\n');
    assert.equal(PostfixManager.lastApplyError(), 'two\nthree\nfour');
});

test('a smtpd.conf that cannot be written fails the apply', (t) => {
    const errors = capture(t);
    t.mock.method(fs, 'writeFileSync', () => { throw new Error('EROFS'); });
    const config = PostfixManager.getConfig();
    config.users = [{ username: 'alice', password: '' }];
    PostfixManager.writeConfigFiles(config);
    assert.equal(process.exitCode, 1);
    assert.ok(errors.some(e => e.includes('Failed to write smtpd.conf')), errors.join('\n'));
});
