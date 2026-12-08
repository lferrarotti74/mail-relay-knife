const test = require('node:test');
const assert = require('node:assert/strict');
const { generateSelfSigned, validateCertKeyPair, inspectCertificate } = require('../selfsigned');

test('generates a certificate with CN and SAN entries', () => {
    const r = generateSelfSigned({ commonName: 'mail.example.com', altNames: ['10.0.0.5', 'smtp.example.com', 'mail.example.com'], days: 30 });
    const info = inspectCertificate(r.cert);
    assert.equal(info.commonName, 'mail.example.com');
    assert.deepEqual(info.altNames, ['mail.example.com', '10.0.0.5', 'smtp.example.com']); // deduplicated
    assert.equal(info.selfSigned, true);
    assert.ok(info.daysLeft >= 29 && info.daysLeft <= 30);
    assert.match(r.key, /BEGIN PRIVATE KEY/);
});

test('generated cert and key form a valid matching pair', () => {
    const r = generateSelfSigned({ commonName: 'a.test' });
    assert.equal(validateCertKeyPair(r.cert, r.key), null);
});

test('mismatched cert/key and garbage are rejected', () => {
    const a = generateSelfSigned({ commonName: 'a.test' });
    const b = generateSelfSigned({ commonName: 'b.test' });
    assert.match(validateCertKeyPair(a.cert, b.key), /do not match/);
    assert.match(validateCertKeyPair('nope', 'nope'), /Invalid/);
});

test('rejects unsafe or invalid input', () => {
    for (const commonName of ['x/CN=evil', 'a b', '', '-bad-', undefined, 'a;rm -rf /']) {
        assert.throws(() => generateSelfSigned({ commonName }), /Invalid common name/, String(commonName));
    }
    assert.throws(() => generateSelfSigned({ commonName: 'a.test', altNames: ['bad name!'] }), /Invalid alternative name/);
    for (const days of [0, -1, 3651, 1.5, 'abc']) {
        assert.throws(() => generateSelfSigned({ commonName: 'a.test', days }), /Days must be/, String(days));
    }
    assert.throws(() => generateSelfSigned({ commonName: 'a.test', altNames: Array.from({ length: 25 }, (_, i) => `h${i}.test`) }), /Too many/);
});

test('inspectCertificate throws on invalid PEM', () => {
    assert.throws(() => inspectCertificate('garbage'));
});

test('parseCaBundle summarises certificates and rejects anything else', () => {
    const { parseCaBundle } = require('../selfsigned');
    const a = generateSelfSigned({ commonName: 'ca-one.test', days: 30 });
    const b = generateSelfSigned({ commonName: 'ca-two.test', days: 30 });
    const out = parseCaBundle(`# my CAs\n${a.cert}\n${b.cert}`);
    assert.deepEqual(out.map(c => c.commonName), ['ca-one.test', 'ca-two.test']);
    assert.equal(out[0].selfSigned, true);
    assert.throws(() => parseCaBundle(''), /no PEM certificate/);
    assert.throws(() => parseCaBundle('hello'), /no PEM certificate/);
    assert.throws(() => parseCaBundle(`${a.cert}\n${a.key}`), /private key/);
    assert.throws(() => parseCaBundle('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'), /cannot be parsed/);
});
