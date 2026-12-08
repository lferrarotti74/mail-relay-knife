// Tests the generated main.cf / master.cf (written into a temp dir, no reload).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-pf-'));
process.env.POSTFIX_DIR = tmp;
process.env.POSTFIX_BIN = require('./helpers/fake-postfix').makeFakePostfix(tmp);
process.env.SKIP_RELOAD = '1';
process.env.SYSTEM_CA_BUNDLE = path.join(tmp, 'system-ca.crt');
fs.writeFileSync(process.env.SYSTEM_CA_BUNDLE, '-----SYSTEM-BUNDLE-MARKER-----\n');
process.env.CONFIG_FILE = path.join(tmp, 'none.json');
for (const k of ['RELAY_NETWORKS', 'RELAY_DOMAINS', 'SASL_USERS', 'UPSTREAM_HOST', 'MAILNAME']) delete process.env[k];

const PostfixManager = require('../postfix-manager');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mainCf = () => fs.readFileSync(path.join(tmp, 'main.cf'), 'utf8');
const get = (key) => (mainCf().match(new RegExp(`^${key} = (.*)$`, 'm')) || [])[1];

test('default configuration trusts nothing but localhost (secure by design)', () => {
    process.exitCode = 0;
    const cfg = PostfixManager.getConfig();
    assert.equal(cfg.relay.networks, '', 'default list is empty');
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('mynetworks'), '127.0.0.0/8 [::1]/128');
    assert.equal(get('smtpd_relay_restrictions'), 'permit_mynetworks, defer_unauth_destination');
    assert.equal(process.exitCode || 0, 0, 'a clean apply must not set an error exit code');
});

test('whitespace-only networks also fall back to localhost', () => {
    const cfg = PostfixManager.getConfig();
    cfg.relay.networks = '   ';
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('mynetworks'), '127.0.0.0/8 [::1]/128');
});

test('explicitly configured networks are used as-is', () => {
    const cfg = PostfixManager.getConfig();
    cfg.relay.networks = '127.0.0.0/8 192.168.1.0/24';
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('mynetworks'), '127.0.0.0/8 192.168.1.0/24');
});

test('RELAY_NETWORKS env var overrides the default', () => {
    process.env.RELAY_NETWORKS = '10.1.0.0/16';
    try {
        assert.equal(PostfixManager.getConfig().relay.networks, '10.1.0.0/16');
    } finally { delete process.env.RELAY_NETWORKS; }
});

test('logs straight to stdout via postlog service', () => {
    PostfixManager.applyPostfixConfig(PostfixManager.getConfig());
    assert.equal(get('maillog_file'), '/dev/stdout');
    assert.match(fs.readFileSync(path.join(tmp, 'master.cf'), 'utf8'), /^postlog\s+unix-dgram/m);
});

test('upstream security: starttls vs implicit TLS (wrapper mode for port 465)', () => {
    const apply = (security, port) => {
        const cfg = PostfixManager.getConfig();
        cfg.upstream = { ...cfg.upstream, host: 'smtp.example.com', port, security, auth: false };
        PostfixManager.applyPostfixConfig(cfg);
    };
    apply('starttls', 587);
    assert.equal(get('relayhost'), '[smtp.example.com]:587');
    assert.equal(get('smtp_tls_security_level'), 'verify', 'certificate is verified by default');
    assert.equal(get('smtp_tls_wrappermode'), undefined, 'STARTTLS must not use wrapper mode');

    apply('tls', 465);
    assert.equal(get('relayhost'), '[smtp.example.com]:465');
    assert.equal(get('smtp_tls_security_level'), 'verify');
    assert.equal(get('smtp_tls_wrappermode'), 'yes', 'implicit TLS needs wrapper mode');

    apply('none', 25);
    assert.equal(get('smtp_tls_security_level'), undefined);
    assert.equal(get('smtp_tls_wrappermode'), undefined);
});

test('upstream certificate verification can be switched off explicitly', () => {
    const cfg = PostfixManager.getConfig();
    assert.equal(cfg.upstream.verifyCert, true, 'secure by default');
    cfg.upstream = { ...cfg.upstream, host: 'smtp.example.com', security: 'starttls', verifyCert: false };
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('smtp_tls_security_level'), 'encrypt');

    process.env.UPSTREAM_TLS_VERIFY = 'false';
    try { assert.equal(PostfixManager.getConfig().upstream.verifyCert, false); }
    finally { delete process.env.UPSTREAM_TLS_VERIFY; }
});

test('SASL login requires TLS by default (smtpd_tls_auth_only)', () => {
    const withUser = (tlsAuthOnly) => {
        const cfg = PostfixManager.getConfig();
        if (tlsAuthOnly !== undefined) cfg.listeners.tlsAuthOnly = tlsAuthOnly;
        PostfixManager.applyPostfixConfig(cfg);
    };
    withUser();
    assert.equal(get('smtpd_tls_auth_only'), 'yes');
    withUser(false);
    assert.equal(get('smtpd_tls_auth_only'), 'no');
    process.env.SMTPD_TLS_AUTH_ONLY = 'no';
    try { assert.equal(PostfixManager.getConfig().listeners.tlsAuthOnly, false); }
    finally { delete process.env.SMTPD_TLS_AUTH_ONLY; }
});

test('custom upstream CA is appended to the system trust store', () => {
    const { generateSelfSigned } = require('../selfsigned');
    const ca = generateSelfSigned({ commonName: 'internal-ca.test', days: 30 }).cert;
    const bundle = path.join(tmp, 'certs', 'upstream_ca_bundle.pem');
    const apply = (caCert) => {
        const cfg = PostfixManager.getConfig();
        cfg.upstream = { ...cfg.upstream, host: 'smtp.internal.test', security: 'starttls', caCert };
        PostfixManager.applyPostfixConfig(cfg);
    };

    apply(ca);
    assert.equal(get('smtp_tls_CAfile'), bundle);
    const written = fs.readFileSync(bundle, 'utf8');
    assert.match(written, /SYSTEM-BUNDLE-MARKER/, 'public CAs stay trusted');
    assert.ok(written.includes(ca.trim()), 'custom CA is included');
    assert.equal(fs.statSync(bundle).mode & 0o777, 0o644);

    apply('');
    assert.equal(get('smtp_tls_CAfile'), process.env.SYSTEM_CA_BUNDLE, 'back to the system store');
    assert.equal(fs.existsSync(bundle), false, 'stale bundle is removed');
});

test('UPSTREAM_CA_FILE loads the CA from a file', () => {
    const { generateSelfSigned } = require('../selfsigned');
    const f = path.join(tmp, 'ca-from-env.pem');
    const ca = generateSelfSigned({ commonName: 'env-ca.test', days: 30 }).cert;
    fs.writeFileSync(f, ca);
    process.env.UPSTREAM_CA_FILE = f;
    try { assert.equal(PostfixManager.getConfig().upstream.caCert, ca); }
    finally { delete process.env.UPSTREAM_CA_FILE; }
});

test('limits: sane secure defaults and configurable values', () => {
    const cfg = PostfixManager.getConfig();
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('message_size_limit'), String(10 * 1024 * 1024));
    assert.equal(get('mailbox_size_limit'), '0');
    assert.equal(get('smtpd_recipient_limit'), '100');
    assert.equal(get('smtpd_client_message_rate_limit'), '100');
    assert.equal(get('smtpd_client_connection_rate_limit'), '100');
    assert.equal(get('smtpd_client_connection_count_limit'), '50');
    assert.equal(get('smtpd_client_recipient_rate_limit'), '500');

    cfg.limits = { ...cfg.limits, messageSizeMB: 25, clientMessageRate: 0 };
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('message_size_limit'), String(25 * 1024 * 1024));
    assert.equal(get('smtpd_client_message_rate_limit'), '0');
});

test('limits can come from environment variables; bad numbers are refused', () => {
    process.env.MESSAGE_SIZE_MB = '30';
    process.env.CLIENT_CONNECTION_COUNT = '5';
    try {
        const c = PostfixManager.getConfig();
        assert.equal(c.limits.messageSizeMB, 30);
        assert.equal(c.limits.clientConnectionCount, 5);
        process.env.MESSAGE_SIZE_MB = 'lots';
        assert.match(PostfixManager.validateConfig(PostfixManager.getConfig()), /messageSizeMB/);
    } finally { delete process.env.MESSAGE_SIZE_MB; delete process.env.CLIENT_CONNECTION_COUNT; }
});

test('sender control is off by default and leaves no tables behind', () => {
    PostfixManager.applyPostfixConfig(PostfixManager.getConfig());
    assert.equal(get('smtpd_sender_restrictions'), undefined);
    assert.equal(get('smtpd_sender_login_maps'), undefined);
    assert.equal(fs.existsSync(path.join(tmp, 'sender_login_maps')), false);
});

test('sender control: login mismatch + shared senders + allowed domains', () => {
    const cfg = PostfixManager.getConfig();
    cfg.general.mailname = 'relay.example.com';
    const text = PostfixManager.senderConfig({
        general: cfg.general,
        users: [{ username: 'alice@example.com', password: 'x' }, { username: 'bob', password: 'x' }],
        sender: { enforceLogin: true, sharedSenders: 'noreply@example.com, alerts@example.com', allowedDomains: 'example.com .example.org' }
    }, 'relay.example.com');
    assert.match(text, /^smtpd_sender_login_maps = texthash:.*sender_login_maps$/m);
    assert.match(text, /^smtpd_sender_restrictions = reject_authenticated_sender_login_mismatch, check_sender_access texthash:.*sender_domains, reject$/m);
    const map = fs.readFileSync(path.join(tmp, 'sender_login_maps'), 'utf8').trim().split('\n');
    assert.ok(map.includes('alice@example.com alice@example.com'), 'e-mail style login owns its own address');
    assert.ok(map.includes('bob@relay.example.com bob@relay.example.com'), 'plain login maps to user@mailname');
    assert.ok(map.includes('noreply@example.com alice@example.com,bob@relay.example.com'), 'shared sender owned by all users');
    assert.equal(fs.readFileSync(path.join(tmp, 'sender_domains'), 'utf8'), 'example.com OK\n.example.org OK\n');

    // switching it off removes the tables again
    PostfixManager.senderConfig({ users: [], sender: {} }, 'x');
    assert.equal(fs.existsSync(path.join(tmp, 'sender_login_maps')), false);
    assert.equal(fs.existsSync(path.join(tmp, 'sender_domains')), false);
});

test('removing the custom certificate goes back to the default and deletes the old key', () => {
    const { generateSelfSigned } = require('../selfsigned');
    const files = ['custom_cert.pem', 'custom_key.pem'].map(f => path.join(tmp, 'certs', f));
    const cfg = PostfixManager.getConfig();
    const { cert, key } = generateSelfSigned({ commonName: 'custom.test' });
    cfg.ssl = { cert, key };
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('smtpd_tls_cert_file'), files[0]);
    assert.ok(files.every(f => fs.existsSync(f)));

    cfg.ssl = { cert: '', key: '' };
    PostfixManager.applyPostfixConfig(cfg);
    assert.equal(get('smtpd_tls_cert_file'), '/etc/postfix/certs/cert.pem');
    assert.ok(files.every(f => !fs.existsSync(f)), 'custom files are removed');
});
