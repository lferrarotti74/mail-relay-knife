// SASL users, upstream password and certificates: the files and commands that handle secrets.
// saslpasswd2, chown and postmap are stand-ins found through PATH.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-secrets-'));
const dir = (...p) => path.join(tmp, ...p);
fs.mkdirSync(dir('bin'));
fs.mkdirSync(dir('postfix', 'certs'), { recursive: true });
const calls = dir('calls.log');

// Each stand-in logs its arguments (and stdin, for saslpasswd2). FAIL_<name> makes it exit 1.
const stub = (name, body = '') => fs.writeFileSync(dir('bin', name), `#!/bin/sh
echo "${name} $*" >> "$CALLS"
${body}
[ -n "$FAIL_${name}" ] && { echo "${name} broke" >&2; exit 1; }
exit 0
`, { mode: 0o755 });
stub('saslpasswd2', 'echo "stdin $(cat)" >> "$CALLS"\n[ -z "$FAIL_saslpasswd2" ] && echo db > "$SASL_DIR/sasldb2"');
stub('chown');
stub('postmap', '[ -z "$FAIL_postmap" ] && echo map > "${1#lmdb:}.lmdb"');

process.env.PATH = `${dir('bin')}:${process.env.PATH}`;
process.env.CALLS = calls;
process.env.SASL_DIR = dir('sasl2');
process.env.POSTFIX_DIR = dir('postfix');
process.env.POSTFIX_BIN = require('./helpers/fake-postfix').makeFakePostfix(tmp);
process.env.SKIP_RELOAD = '1';
process.env.SYSTEM_CA_BUNDLE = dir('system-ca.crt');
process.env.CONFIG_FILE = dir('config', 'config.json');
process.env.TRIGGER_FILE = dir('missing', 'trigger');
for (const k of ['RELAY_NETWORKS', 'RELAY_DOMAINS', 'SASL_USERS', 'UPSTREAM_HOST', 'MAILNAME', 'SENDER_ENFORCE_LOGIN']) delete process.env[k];

const PostfixManager = require('../postfix-manager');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mode = (file) => fs.statSync(file).mode & 0o777;
const read = (file) => fs.readFileSync(file, 'utf8');
const config = (changes = {}) => ({ ...PostfixManager.getConfig(), ...changes });
const upstream = () => ({ ...PostfixManager.getConfig().upstream, host: 'smtp.example.com', port: 587, auth: true, username: 'me', password: 'up-secret' });

// Applies and returns what happened: exit code, logged errors and the commands that ran
function apply(cfg, env = {}) {
    const errors = [];
    const { error } = console;
    console.error = (...args) => errors.push(args.join(' '));
    fs.rmSync(calls, { force: true });
    Object.assign(process.env, env);
    process.exitCode = 0;
    try {
        PostfixManager.applyPostfixConfig(cfg);
        return { code: process.exitCode || 0, errors: errors.join('\n'), calls: fs.existsSync(calls) ? read(calls) : '' };
    } finally {
        console.error = error;
        process.exitCode = 0;
        for (const key of Object.keys(env)) delete process.env[key];
    }
}

test('SASL users: password goes through stdin, database is rebuilt and protected', () => {
    fs.mkdirSync(dir('sasl2'));
    fs.writeFileSync(dir('sasl2', 'sasldb2'), 'stale');
    const result = apply(config({ users: [{ username: 'alice', password: 'pa$$; rm -rf /' }, { username: 'nopassword', password: '' }] }));

    assert.equal(result.code, 0, result.errors);
    assert.match(result.calls, /^saslpasswd2 -p -c -u mail-relay alice$/m);
    assert.match(result.calls, /^stdin pa\$\$; rm -rf \/$/m);
    assert.doesNotMatch(result.calls, /nopassword/);
    assert.match(result.calls, /^chown postfix:postfix .*sasl2\/sasldb2$/m);
    assert.equal(read(dir('sasl2', 'sasldb2')), 'db\n', 'the stale database was removed first');
    assert.equal(mode(dir('sasl2', 'sasldb2')), 0o640);
    assert.match(read(dir('sasl2', 'smtpd.conf')), /pwcheck_method: auxprop/);
    assert.match(read(dir('postfix', 'main.cf')), /^smtpd_sasl_auth_enable = yes$/m);
});

test('SASL users: a failing command rolls the apply back', () => {
    const users = [{ username: 'bob', password: 'hunter2-pass' }];
    const before = read(dir('postfix', 'main.cf'));

    const failedAdd = apply(config({ users }), { FAIL_saslpasswd2: '1' });
    assert.equal(failedAdd.code, 1);
    assert.match(failedAdd.errors, /Failed to set password for bob/);
    assert.match(failedAdd.errors, /saslpasswd2 broke/);
    assert.doesNotMatch(failedAdd.errors, /hunter2-pass/);

    const failedChown = apply(config({ users }), { FAIL_chown: '1' });
    assert.equal(failedChown.code, 1);
    assert.match(failedChown.errors, /Failed to set permissions/);
    assert.equal(read(dir('postfix', 'main.cf')), before, 'previous configuration restored');
});

test('upstream password: written for root only and compiled with postmap', () => {
    const result = apply(config({ upstream: upstream() }));
    assert.equal(result.code, 0, result.errors);
    assert.equal(read(dir('postfix', 'sasl_passwd')), '[smtp.example.com]:587 me:up-secret\n');
    assert.equal(mode(dir('postfix', 'sasl_passwd')), 0o600);
    assert.equal(mode(dir('postfix', 'sasl_passwd.lmdb')), 0o600);
    assert.match(result.calls, /^postmap lmdb:.*sasl_passwd$/m);
    assert.doesNotMatch(result.calls, /up-secret/);

    const failed = apply(config({ upstream: upstream() }), { FAIL_postmap: '1' });
    assert.equal(failed.code, 1);
    assert.match(failed.errors, /postmap failed: postmap broke/);
});

test('custom certificate: stored with a private key file, removed when cleared', () => {
    const key = dir('postfix', 'certs', 'custom_key.pem');
    assert.equal(apply(config({ ssl: { cert: 'CERT', key: 'KEY' } })).code, 0);
    assert.equal(read(key), 'KEY');
    assert.equal(mode(key), 0o600);
    assert.equal(apply(config({ ssl: { cert: '', key: '' } })).code, 0);
    assert.equal(fs.existsSync(key), false);
});

test('files that cannot be written are reported, never silently skipped', () => {
    // A directory where a file belongs makes the write fail
    const blocked = (file, cfg, message) => {
        fs.rmSync(file, { force: true });
        fs.mkdirSync(file, { recursive: true });
        const result = apply(cfg);
        fs.rmSync(file, { recursive: true, force: true });
        assert.equal(result.code, 1, message);
        assert.match(result.errors, message);
    };
    const certs = (file) => dir('postfix', 'certs', file);
    blocked(certs('custom_cert.pem'), config({ ssl: { cert: 'CERT', key: 'KEY' } }), /Failed to write custom certs/);
    blocked(certs('custom_key.pem'), config({ ssl: { cert: '', key: '' } }), /Failed to remove the old custom certificate/);
    blocked(certs('upstream_ca_bundle.pem'), config({ upstream: { ...upstream(), caCert: 'CA' } }), /Failed to write the upstream CA bundle/);
    blocked(dir('postfix', 'sasl_passwd'), config({ upstream: upstream() }), /Failed to write sasl_passwd/);
    blocked(dir('postfix', 'main.cf'), config(), /Failed to write main\.cf/);
    blocked(dir('postfix', 'master.cf'), config(), /Failed to write master\.cf/);
});

test('a boolean setting can come from the environment', () => {
    process.env.SENDER_ENFORCE_LOGIN = 'true';
    try { assert.equal(PostfixManager.getConfig().sender.enforceLogin, true); }
    finally { delete process.env.SENDER_ENFORCE_LOGIN; }
});

test('port 465 listens in wrapper mode', () => {
    const cfg = config();
    cfg.listeners = { ...cfg.listeners, port465: true };
    assert.equal(apply(cfg).code, 0);
    assert.match(read(dir('postfix', 'master.cf')), /^smtps .*\n {2}-o smtpd_tls_wrappermode=yes/m);
});

test('saving still writes the file when the watcher cannot be signalled', () => {
    const { error } = console;
    const errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    try { PostfixManager.saveConfig(config()); } finally { console.error = error; }
    assert.ok(fs.existsSync(process.env.CONFIG_FILE));
    assert.match(errors.join('\n'), /Failed to touch trigger file/);
});

test('the root watcher command line applies the saved configuration', () => {
    fs.rmSync(dir('postfix', 'main.cf'), { force: true });
    const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'postfix-manager.js'), '--apply'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(fs.existsSync(dir('postfix', 'main.cf')));
});
