const test = require('node:test');
const assert = require('node:assert/strict');
const PostfixManager = require('../postfix-manager');
const { generateSelfSigned } = require('../selfsigned');

const valid = () => ({
    general: { mailname: 'mail.example.com', logLevel: 'info' },
    upstream: { host: 'smtp.example.com', port: 587, username: 'u@example.com', password: 'p@ss:word' },
    relay: { networks: '127.0.0.0/8 [::1]/128 10.0.0.0/8', domains: 'example.com, example.org' },
    users: [{ username: 'user@example.com', password: 'x y "z" $(id)' }],
    ssl: { cert: '', key: '' }
});

test('accepts a valid configuration', () => {
    assert.equal(PostfixManager.validateConfig(valid()), null);
});

test('rejects non-objects', () => {
    for (const c of [null, undefined, 'x', 42]) assert.match(PostfixManager.validateConfig(c), /Invalid configuration/);
});

const bad = [
    ['newline in mailname (directive injection)', c => { c.general.mailname = 'x\nmynetworks = 0.0.0.0/0'; }, /mailname/],
    ['bad log level', c => { c.general.logLevel = 'trace'; }, /log level/],
    ['bad upstream host', c => { c.upstream.host = 'a b;c'; }, /upstream host/],
    ['port out of range', c => { c.upstream.port = 70000; }, /port/],
    ['string port', c => { c.upstream.port = '587'; }, /port/],
    ['bad networks', c => { c.relay.networks = '0.0.0.0/0\nrelayhost=evil'; }, /Invalid trusted network/],
    ['octet out of range', c => { c.relay.networks = '999.999.1.1/24'; }, /Invalid trusted network: 999/],
    ['prefix out of range', c => { c.relay.networks = '10.0.0.0/33'; }, /Invalid trusted network/],
    ['unbracketed IPv6', c => { c.relay.networks = 'fd00::/64'; }, /Invalid trusted network/],
    ['bad IPv6 prefix', c => { c.relay.networks = '[fd00::]/129'; }, /Invalid trusted network/],
    ['hostname instead of network', c => { c.relay.networks = 'example.com'; }, /Invalid trusted network/],
    ['bad domains', c => { c.relay.domains = 'a.com\nb'; }, /domains/],
    ['shell chars in username', c => { c.users[0].username = 'a"; rm -rf /; "'; }, /username/],
    ['empty password for a user', c => { c.users[0].password = ''; }, /Password required/],
    ['non-string password', c => { c.users[0].password = 123; }, /user entry/],
    ['newline in upstream password', c => { c.upstream.password = 'a\nb'; }, /control characters/],
    ['cert without key', c => { c.ssl.cert = 'x'; }, /both/],
    ['key without cert', c => { c.ssl.key = 'x'; }, /both/],
    ['garbage cert/key', c => { c.ssl = { cert: 'x', key: 'y' }; }, /Invalid certificate/],
];
for (const [name, mutate, re] of bad) {
    test(`rejects: ${name}`, () => {
        const c = valid();
        mutate(c);
        assert.match(PostfixManager.validateConfig(c), re);
    });
}

test('accepts a matching cert/key pair, rejects a mismatched one', () => {
    const a = generateSelfSigned({ commonName: 'a.test' });
    const b = generateSelfSigned({ commonName: 'b.test' });
    const c = valid(); c.ssl = { cert: a.cert, key: a.key };
    assert.equal(PostfixManager.validateConfig(c), null);
    c.ssl = { cert: a.cert, key: b.key };
    assert.match(PostfixManager.validateConfig(c), /do not match/);
});

test('rejects /0 networks (would be an open relay)', () => {
    for (const networks of ['0.0.0.0/0', '127.0.0.0/8 0.0.0.0/0', '[::]/0']) {
        const c = valid(); c.relay.networks = networks;
        assert.match(PostfixManager.validateConfig(c), /open relay/, networks);
    }
    const ok = valid(); ok.relay.networks = '';
    assert.equal(PostfixManager.validateConfig(ok), null, 'empty list is valid (localhost only)');
});

test('accepts valid IPv4/IPv6 trusted networks', () => {
    for (const networks of ['10.0.0.5', '192.168.1.0/24 127.0.0.0/8', '[::1]/128 [fd00::]/64 [2001:db8::1]', '  10.1.0.0/16   ']) {
        const c = valid(); c.relay.networks = networks;
        assert.equal(PostfixManager.validateConfig(c), null, networks);
    }
});

test('rejects invalid upstream security mode and non-boolean TLS flags', () => {
    const base = () => ({ general: {}, upstream: {}, relay: {}, listeners: {}, users: [] });
    const v = (mut) => { const c = base(); mut(c); return PostfixManager.validateConfig(c); };
    assert.match(v(c => { c.upstream.security = 'ssl3'; }), /security mode/);
    assert.match(v(c => { c.upstream.verifyCert = 'no'; }), /verification/);
    assert.match(v(c => { c.listeners.tlsAuthOnly = 1; }), /TLS-only/);
    assert.equal(v(c => { c.upstream.security = 'tls'; c.upstream.verifyCert = false; c.listeners.tlsAuthOnly = true; }), null);
});

test('upstream CA certificate must be public certificates only', () => {
    const c = generateSelfSigned({ commonName: 'ca.test', days: 30 });
    const v = (caCert) => PostfixManager.validateConfig({ general: {}, upstream: { caCert }, relay: {}, listeners: {}, users: [] });
    assert.equal(v(c.cert), null);
    assert.equal(v(''), null, 'empty = none');
    assert.match(v('garbage'), /Invalid upstream CA certificate: no PEM/);
    assert.match(v(c.cert + c.key), /private key/);
    assert.match(v(42), /Invalid upstream CA certificate/);
});

test('limits and sender control are validated', () => {
    const v = (mut) => { const c = { general: {}, upstream: {}, relay: {}, listeners: {}, users: [], limits: {}, sender: {} }; mut(c); return PostfixManager.validateConfig(c); };
    assert.equal(v(c => { c.limits = { messageSizeMB: 25, recipientLimit: 50, clientMessageRate: 0 }; }), null);
    for (const [k, bad] of [['messageSizeMB', -1], ['messageSizeMB', 1.5], ['messageSizeMB', null], ['messageSizeMB', '10'],
        ['recipientLimit', 0], ['clientConnectionCount', 999999999], ['clientMessageRate', NaN]]) {
        assert.match(v(c => { c.limits[k] = bad; }), new RegExp(`Invalid limit "${k}"`), `${k}=${bad}`);
    }
    assert.match(v(c => { c.sender.enforceLogin = 'yes'; }), /sender-login flag/);
    assert.match(v(c => { c.sender.sharedSenders = 'not-an-address'; }), /shared sender address/);
    assert.match(v(c => { c.sender.sharedSenders = 'a@example.com\nsmtpd_x = 1'; }), /shared sender address/);
    assert.match(v(c => { c.sender.allowedDomains = 'example.com;reject_all'; }), /allowed sender domain/);
    assert.equal(v(c => { c.sender = { enforceLogin: true, sharedSenders: 'noreply@example.com, a@b.org', allowedDomains: 'example.com, .example.org' }; }), null);
});
