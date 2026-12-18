// Fallbacks and rarely taken paths of postfix-manager: missing settings, missing or silent
// commands, and a rollback that cannot finish.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-defaults-'));
const dir = (...p) => path.join(tmp, ...p);
fs.mkdirSync(dir('bin'));
fs.mkdirSync(dir('postfix', 'certs'), { recursive: true });

// Stand-ins found through PATH; each test writes the behaviour it needs
const stub = (name, body = 'exit 0') => fs.writeFileSync(dir('bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const PATH = `${dir('bin')}:${process.env.PATH}`;

process.env.SASL_DIR = dir('sasl2'); // does not exist yet
process.env.POSTFIX_DIR = dir('postfix');
process.env.CONFIG_FILE = dir('config.json');
process.env.STATUS_FILE = dir('status');
process.env.TRIGGER_FILE = dir('trigger');
for (const k of ['RELAY_NETWORKS', 'RELAY_DOMAINS', 'SASL_USERS', 'UPSTREAM_HOST', 'UPSTREAM_CA_FILE',
    'MAILNAME', 'HOSTNAME', 'POSTFIX_BIN', 'SKIP_RELOAD']) delete process.env[k];

const PostfixManager = require('../postfix-manager');
const { Snapshot } = require('../snapshot');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const output = [];
test.beforeEach((t) => {
    output.length = 0;
    for (const level of ['log', 'error']) t.mock.method(console, level, (...a) => output.push(a.join(' ')));
    process.env.PATH = PATH;
    for (const name of ['postfix', 'chown', 'postmap']) stub(name);
    stub('saslpasswd2', 'echo db > "$SASL_DIR/sasldb2"'); // creates the database, like the real one
    process.exitCode = 0;
});
test.afterEach(() => {
    for (const k of ['RELAY_DOMAINS', 'UPSTREAM_CA_FILE', 'HOSTNAME', 'SKIP_RELOAD']) delete process.env[k];
    process.exitCode = 0;
});

const logged = (text) => assert.ok(output.some(line => line.includes(text)), `"${text}" not in:\n${output.join('\n')}`);
const config = () => PostfixManager.getConfig();
const withUser = () => ({ ...config(), users: [{ username: 'alice', password: 'pw' }] });
const mainCf = (cfg) => PostfixManager.buildMainCf(cfg);

test('environment: relay domains are taken over, an unreadable CA file is reported', () => {
    process.env.RELAY_DOMAINS = 'example.com';
    process.env.UPSTREAM_CA_FILE = dir('no-such-ca.pem');
    const cfg = config();
    assert.equal(cfg.relay.domains, 'example.com');
    assert.ok(!cfg.upstream.caCert);
    logged('Cannot read UPSTREAM_CA_FILE');
});

test('a saved configuration without a user list has no users', (t) => {
    t.after(() => fs.rmSync(process.env.CONFIG_FILE, { force: true }));
    fs.writeFileSync(process.env.CONFIG_FILE, JSON.stringify({ general: { mailname: 'saved.test' } }));
    assert.deepEqual(config().users, []);
});

test('the host name is the mail name, then HOSTNAME, then "mail-relay"', () => {
    const unnamed = () => ({ ...withUser(), general: { ...config().general, mailname: '' } });
    assert.match(mainCf(unnamed()), /^myhostname = mail-relay$/m);
    process.env.HOSTNAME = 'box.test';
    assert.match(mainCf(unnamed()), /^myhostname = box\.test$/m);
    stub('saslpasswd2', `echo "$*" > '${dir('realm')}'`);
    PostfixManager.writeConfigFiles(unnamed());
    assert.match(fs.readFileSync(dir('realm'), 'utf8'), /-u box\.test alice/);
    delete process.env.HOSTNAME;
    PostfixManager.writeConfigFiles(unnamed());
    assert.match(fs.readFileSync(dir('realm'), 'utf8'), /-u mail-relay alice/);
    assert.ok(fs.existsSync(dir('sasl2', 'smtpd.conf')), 'the SASL folder was created');
});

test('debug logging and port 2525 reach master.cf', () => {
    const cfg = config();
    cfg.general.logLevel = 'debug';
    cfg.listeners.port2525 = true;
    PostfixManager.writeConfigFiles(cfg);
    assert.match(fs.readFileSync(dir('postfix', 'master.cf'), 'utf8'), /^2525 .*smtpd -v$/m);
});

test('secrets: nothing to fill in, or nothing stored to fill in from', (t) => {
    assert.equal(PostfixManager.resolveSecrets(null), null);
    assert.equal(PostfixManager.resolveSecrets({ upstream: 'x', ssl: 5 }), null);

    t.mock.method(PostfixManager, 'getConfig', () => ({ upstream: {}, ssl: {} }));
    const incoming = { upstream: { passwordSet: true }, ssl: { keySet: true }, users: [{ username: 'bob', passwordSet: true }] };
    assert.equal(PostfixManager.resolveSecrets(incoming), 'Password required for user "bob"');
    assert.equal(incoming.upstream.password, '');
    assert.equal(incoming.ssl.key, '');
    assert.deepEqual(PostfixManager.getPublicConfig().users, []);
});

test('validation accepts missing sections and refuses a sender list that is not text', () => {
    assert.equal(PostfixManager.validateConfig({}), null);
    assert.equal(PostfixManager.validateConfig({ sender: { sharedSenders: ['a@b.test'] } }), 'Invalid shared senders');
});

test('apply status without a timestamp counts as time zero', () => {
    fs.writeFileSync(process.env.STATUS_FILE, 'ok\n');
    assert.deepEqual(PostfixManager.getApplyStatus(), { pending: false, state: 'ok', at: 0 });
});

test('SASL commands that are missing or fail silently are still explained', () => {
    PostfixManager.writeConfigFiles(withUser());
    assert.equal(process.exitCode, 0, output.join('\n'));

    stub('chown', 'exit 3');
    PostfixManager.writeConfigFiles(withUser());
    logged('chown exit 3');

    process.env.PATH = dir('nothing'); // no saslpasswd2, no sleep
    PostfixManager.writeConfigFiles(withUser());
    logged('Failed to set password for alice: spawnSync saslpasswd2 ENOENT');
    assert.equal(process.exitCode, 1);
});

test('a postmap that is missing or fails silently is still explained', () => {
    const cfg = config();
    Object.assign(cfg.upstream, { host: 'smtp.example.com', auth: true, username: 'me', password: 'secret' });

    stub('postmap', 'exit 4');
    PostfixManager.writeConfigFiles(cfg);
    logged('postmap failed: exit 4');

    fs.rmSync(dir('bin', 'postmap'));
    process.env.PATH = dir('bin');
    PostfixManager.writeConfigFiles(cfg);
    logged('postmap failed: spawnSync postmap ENOENT');
});

test('a rollback that cannot restore a file says which one', (t) => {
    t.mock.method(Snapshot, 'take', () => ({ restore: () => ['/etc/postfix/main.cf'], discard() {} }));
    stub('postfix', 'exit 1');
    PostfixManager.applyPostfixConfig(config());
    logged('Configuration check failed (exit 1) - previous configuration restored. COULD NOT restore: /etc/postfix/main.cf');
});

test('a reload that fails silently: the previous configuration is reloaded', () => {
    // The first reload fails without a message, the second one works
    stub('postfix', `[ "$3" = reload ] && [ ! -f '${dir('reloaded')}' ] && { : > '${dir('reloaded')}'; exit 2; }\nexit 0`);
    PostfixManager.applyPostfixConfig(config());
    logged('Failed to reload postfix (exit 2)');
    logged('Reloaded the previous configuration.');
});

test('a postfix command that disappears before the reload is reported', () => {
    process.env.PATH = dir('bin'); // no other postfix to fall back on
    stub('postfix', '/bin/rm "$0"');
    PostfixManager.applyPostfixConfig(config());
    logged('Failed to reload postfix (spawnSync postfix ENOENT)');
    logged('Could not reload the previous configuration either.');
});
