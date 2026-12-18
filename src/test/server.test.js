// Starts the Express app on an ephemeral port with isolated config/postfix dirs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-test-'));
fs.mkdirSync(path.join(tmp, 'postfix', 'certs'), { recursive: true });
process.env.WEBUI_PASSWORD = 'test-password';
process.env.JWT_SECRET = 'test-secret';
process.env.CONFIG_FILE = path.join(tmp, 'config', 'config.json');
process.env.POSTFIX_DIR = path.join(tmp, 'postfix');
process.env.TRIGGER_FILE = path.join(tmp, 'trigger');
process.env.STATUS_FILE = path.join(tmp, 'status');
process.env.APPLY_LOG_FILE = path.join(tmp, 'apply.log');

const app = require('../server');
const { generateSelfSigned } = require('../selfsigned');

let server, base;
test.before(async () => {
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const CSRF = { 'X-Requested-With': 'mail-relay-knife' };
const call = (method, url, body, cookie) => fetch(base + url, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...CSRF, ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
});
const login = async (password = 'test-password') => {
    const res = await call('POST', '/api/login', { password });
    return { res, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
};

test('protected API endpoints require authentication', async () => {
    for (const [m, u] of [['GET', '/api/config'], ['POST', '/api/config'], ['POST', '/api/ssl/generate'],
        ['POST', '/api/ssl/inspect'], ['GET', '/api/ssl/status']]) {
        assert.equal((await call(m, u, m === 'POST' ? {} : undefined)).status, 401, `${m} ${u}`);
    }
});

test('favicon is public and linked from both pages', async () => {
    for (const [url, type] of [['/favicon.ico', /icon/], ['/favicon.svg', /svg/]]) {
        const res = await call('GET', url);
        assert.equal(res.status, 200, url);
        assert.match(res.headers.get('content-type'), type, url);
        for (const page of ['public/login.html', 'protected/index.html']) {
            assert.ok(fs.readFileSync(path.join(__dirname, '..', page), 'utf8').includes(`href="${url}"`), `${page} -> ${url}`);
        }
    }
});

test('main page redirects to login without a session', async () => {
    const res = await call('GET', '/');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/login.html');
});

test('a forged token signed with another secret is rejected', async () => {
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ role: 'admin' }, 'dev-secret-change-me');
    assert.equal((await call('GET', '/api/config', undefined, `auth_token=${forged}`)).status, 401);
    const none = jwt.sign({ role: 'admin' }, '', { algorithm: 'none' });
    assert.equal((await call('GET', '/api/config', undefined, `auth_token=${none}`)).status, 401);
});

test('login: wrong password -> 401, correct -> httpOnly SameSite=Strict cookie', async () => {
    assert.equal((await login('wrong')).res.status, 401);
    const { res, cookie } = await login();
    assert.equal(res.status, 200);
    const raw = res.headers.get('set-cookie');
    assert.match(raw, /HttpOnly/i);
    assert.match(raw, /SameSite=Strict/i);
    assert.ok(cookie.startsWith('auth_token='));
});

test('config round trip with SSL, validation errors, and persisted file', async () => {
    const { cookie } = await login();
    const cfg = await (await call('GET', '/api/config', undefined, cookie)).json();
    assert.ok(cfg.general && cfg.upstream && cfg.relay);

    const gen = await (await call('POST', '/api/ssl/generate', { commonName: 'mail.test', altNames: '10.1.1.1, smtp.test', days: 20 }, cookie)).json();
    assert.equal(gen.status, 'ok');

    const insp = await (await call('POST', '/api/ssl/inspect', { cert: gen.cert }, cookie)).json();
    assert.equal(insp.commonName, 'mail.test');
    assert.deepEqual(insp.altNames, ['mail.test', '10.1.1.1', 'smtp.test']);

    // invalid payload rejected, nothing written
    const badRes = await call('POST', '/api/config', { ...cfg, general: { mailname: 'x\ny', logLevel: 'info' } }, cookie);
    assert.equal(badRes.status, 400);
    assert.equal(fs.existsSync(process.env.CONFIG_FILE), false);

    // valid save persists and is returned on next load (the bug behind "cert empty after re-login")
    cfg.ssl = { cert: gen.cert, key: gen.key };
    assert.equal((await call('POST', '/api/config', cfg, cookie)).status, 200);
    assert.equal(fs.existsSync(process.env.TRIGGER_FILE), true, 'watcher trigger touched');
    const again = await (await call('GET', '/api/config', undefined, (await login()).cookie)).json();
    assert.equal(again.ssl.cert, gen.cert);

    // status endpoint reports the custom certificate, with expiry
    const st = await (await call('GET', '/api/ssl/status', undefined, cookie)).json();
    assert.equal(st.source, 'custom');
    assert.equal(st.commonName, 'mail.test');
    assert.ok(st.daysLeft <= 20 && st.daysLeft >= 19);
});

test('secrets are write-only: never returned, kept when left empty, validated', async () => {
    const { cookie } = await login();
    const stored = () => JSON.parse(fs.readFileSync(process.env.CONFIG_FILE, 'utf8'));
    const gen = await (await call('POST', '/api/ssl/generate', { commonName: 'k.test' }, cookie)).json();

    let cfg = await (await call('GET', '/api/config', undefined, cookie)).json();
    cfg.upstream = { ...cfg.upstream, host: 'smtp.test', port: 587, auth: true, username: 'u', password: 'up-secret' };
    cfg.users = [{ username: 'alice', password: 'alice-secret' }];
    cfg.ssl = { cert: gen.cert, key: gen.key };
    assert.equal((await call('POST', '/api/config', cfg, cookie)).status, 200);
    assert.equal(stored().upstream.password, 'up-secret');

    // 1. the API never returns the secrets, only "is set" flags
    const raw = await (await call('GET', '/api/config', undefined, cookie)).text();
    for (const s of ['up-secret', 'alice-secret', 'PRIVATE KEY']) assert.ok(!raw.includes(s), `leaked ${s}`);
    cfg = JSON.parse(raw);
    assert.equal(cfg.upstream.passwordSet, true);
    assert.equal(cfg.users[0].passwordSet, true);
    assert.equal(cfg.ssl.keySet, true);
    assert.ok(cfg.ssl.cert.includes('BEGIN CERTIFICATE'), 'the public certificate is still returned');

    // 2. saving the masked form back keeps the stored secrets
    cfg.upstream.host = 'smtp2.test';
    assert.equal((await call('POST', '/api/config', cfg, cookie)).status, 200);
    const kept = stored();
    assert.equal(kept.upstream.host, 'smtp2.test');
    assert.equal(kept.upstream.password, 'up-secret');
    assert.equal(kept.users[0].password, 'alice-secret');
    assert.equal(kept.ssl.key, gen.key);
    assert.ok(!('passwordSet' in kept.upstream) && !('keySet' in kept.ssl) && !('passwordSet' in kept.users[0]), 'flags are not persisted');

    // 3. a new value replaces the stored one
    cfg.upstream.password = 'new-secret';
    assert.equal((await call('POST', '/api/config', cfg, cookie)).status, 200);
    assert.equal(stored().upstream.password, 'new-secret');

    // 4. "keep" for a user that does not exist, and a new user without password, are rejected
    const ghost = JSON.parse(JSON.stringify(cfg)); ghost.users = [{ username: 'ghost', password: '', passwordSet: true }];
    assert.equal((await call('POST', '/api/config', ghost, cookie)).status, 400);
    const empty = JSON.parse(JSON.stringify(cfg)); empty.users = [{ username: 'bob', password: '' }];
    const res = await call('POST', '/api/config', empty, cookie);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /Password required/);
    assert.equal(stored().users[0].username, 'alice', 'rejected saves change nothing');
});

test('a payload that is not a full configuration is refused and nothing is overwritten', async () => {
    const { cookie } = await login();
    const good = await (await call('GET', '/api/config', undefined, cookie)).json();
    good.general.mailname = 'keep.example.test';
    good.users = [{ username: 'kept', password: 'kept-password' }];
    assert.equal((await call('POST', '/api/config', good, cookie)).status, 200);
    const before = fs.readFileSync(process.env.CONFIG_FILE, 'utf8');
    for (const payload of [[], {}, { users: [] }, { ...good, general: [] }, { ...good, users: 'x' }, { ...good, ssl: 'x' }]) {
        const res = await call('POST', '/api/config', payload, cookie);
        assert.equal(res.status, 400, JSON.stringify(payload).slice(0, 60));
    }
    assert.equal(fs.readFileSync(process.env.CONFIG_FILE, 'utf8'), before);
});

test('ssl/generate and inspect reject bad input with 400', async () => {
    const { cookie } = await login();
    assert.equal((await call('POST', '/api/ssl/generate', { commonName: 'x/CN=evil' }, cookie)).status, 400);
    assert.equal((await call('POST', '/api/ssl/inspect', { cert: 'garbage' }, cookie)).status, 400);
});

test('ssl/generate takes alternative names as a list or as text; empty requests are refused', async () => {
    const { cookie } = await login();
    for (const altNames of [['b.test', 'c.test'], 'b.test, c.test']) {
        const res = await call('POST', '/api/ssl/generate', { commonName: 'a.test', altNames }, cookie);
        const { cert } = await res.json();
        const info = await (await call('POST', '/api/ssl/inspect', { cert }, cookie)).json();
        assert.deepEqual(info.altNames, ['a.test', 'b.test', 'c.test'], JSON.stringify(altNames));
    }
    for (const url of ['/api/ssl/generate', '/api/ssl/inspect', '/api/upstream-ca/inspect', '/api/login']) {
        const res = await call('POST', url, undefined, cookie);
        assert.ok(res.status >= 400 && res.status < 500, `${url} -> ${res.status}`);
    }
});

test('requests without any body are refused, not crashed on', async () => {
    const { cookie } = await login();
    for (const url of ['/api/login', '/api/ssl/generate']) {
        // No Content-Type either, so the body stays undefined
        const res = await fetch(base + url, { method: 'POST', headers: { ...CSRF, Cookie: cookie } });
        assert.ok(res.status === 400 || res.status === 401, `${url} -> ${res.status}`);
    }
});

test('the error handler hides internal details and leaves a started response alone', (t) => {
    const handle = app.router.stack.find(layer => layer.handle.length === 4).handle;
    t.mock.method(console, 'error', () => {});
    const answer = (err) => {
        const out = {};
        handle(err, {}, { status(code) { out.status = code; return this; }, json(body) { out.body = body; } }, assert.fail);
        return out;
    };
    for (const err of [new Error('secret path'), Object.assign(new Error('secret path'), { status: 503 })]) {
        assert.deepEqual(answer(err), { status: 500, body: { status: 'error', error: 'Internal server error', message: 'Internal server error' } });
    }
    assert.equal(answer({ status: 413 }).body.message, 'Request too large');
    assert.equal(answer({ status: 415 }).body.message, 'Invalid request');

    const failure = new Error('too late');
    let passedOn;
    handle(failure, {}, { headersSent: true }, (e) => { passedOn = e; });
    assert.equal(passedOn, failure);
});

test('ssl/status falls back to the default cert, and is "unknown" when missing', async () => {
    const { cookie } = await login();
    fs.rmSync(process.env.CONFIG_FILE); // drop the saved custom cert
    assert.equal((await (await call('GET', '/api/ssl/status', undefined, cookie)).json()).status, 'unknown');
    const def = generateSelfSigned({ commonName: 'default.test', days: 5 });
    fs.writeFileSync(path.join(process.env.POSTFIX_DIR, 'certs', 'cert.pem'), def.cert);
    const st = await (await call('GET', '/api/ssl/status', undefined, cookie)).json();
    assert.equal(st.source, 'default');
    assert.equal(st.commonName, 'default.test');
    assert.equal(st.pem.trim(), def.cert.trim());

    // a key that ends up in the same file or field is never returned
    fs.writeFileSync(path.join(process.env.POSTFIX_DIR, 'certs', 'cert.pem'), def.cert + def.key);
    const mixed = await (await call('GET', '/api/ssl/status', undefined, cookie)).json();
    assert.doesNotMatch(mixed.pem, /PRIVATE KEY/);
});

test('ssl/status reads the default certificate from /etc/postfix unless told otherwise', async (t) => {
    const { cookie } = await login();
    const original = process.env.POSTFIX_DIR;
    fs.rmSync(process.env.CONFIG_FILE, { force: true }); // no custom certificate
    t.after(() => { process.env.POSTFIX_DIR = original; });
    delete process.env.POSTFIX_DIR;
    const read = fs.readFileSync;
    const { cert } = generateSelfSigned({ commonName: 'default.test' });
    t.mock.method(fs, 'readFileSync', (file, ...rest) => (file === '/etc/postfix/certs/cert.pem' ? cert : read(file, ...rest)));
    const res = await call('GET', '/api/ssl/status', undefined, cookie);
    assert.equal((await res.json()).commonName, 'default.test');
});

test('apply status: pending after save, then reflects the watcher result', async () => {
    const { cookie } = await login();
    assert.equal((await call('GET', '/api/config/status')).status, 401);

    fs.rmSync(process.env.TRIGGER_FILE, { force: true });
    const cfg = await (await call('GET', '/api/config', undefined, cookie)).json();
    const saved = await (await call('POST', '/api/config', cfg, cookie)).json();
    assert.ok(Number.isInteger(saved.savedAt), 'save response carries savedAt');

    let s = await (await call('GET', '/api/config/status', undefined, cookie)).json();
    assert.equal(s.pending, true);

    // simulate the root watcher: remove trigger, report running, then ok / error
    fs.rmSync(process.env.TRIGGER_FILE);
    fs.writeFileSync(process.env.STATUS_FILE, 'running 1700000000\n');
    s = await (await call('GET', '/api/config/status', undefined, cookie)).json();
    assert.deepEqual(s, { pending: false, state: 'running', at: 1700000000 });

    fs.writeFileSync(process.env.STATUS_FILE, 'ok 1700000005\n');
    s = await (await call('GET', '/api/config/status', undefined, cookie)).json();
    assert.deepEqual(s, { pending: false, state: 'ok', at: 1700000005 });

    // failed apply: the status carries the relevant log lines (no stack frames, max 3 lines)
    fs.writeFileSync(process.env.APPLY_LOG_FILE, [
        'Applying Postfix configuration...', 'Failed to reload postfix: postfix: fatal: bad config',
        '    at Object.<anonymous> (/app/x.js:1:1)', 'postmap failed: Error: boom', 'noise line'].join('\n'));
    fs.writeFileSync(process.env.STATUS_FILE, 'error 1700000009\n');
    s = await (await call('GET', '/api/config/status', undefined, cookie)).json();
    assert.equal(s.state, 'error');
    assert.equal(s.detail, 'Failed to reload postfix: postfix: fatal: bad config\npostmap failed: Error: boom');
    fs.rmSync(process.env.APPLY_LOG_FILE);
    assert.equal((await (await call('GET', '/api/config/status', undefined, cookie)).json()).detail, '');

    fs.writeFileSync(process.env.STATUS_FILE, 'garbage');
    assert.equal((await (await call('GET', '/api/config/status', undefined, cookie)).json()).state, 'unknown');
});

test('GET /api/version requires login and reports the running version', async () => {
    assert.equal((await call('GET', '/api/version')).status, 401);
    const { cookie } = await login();
    const res = await call('GET', '/api/version', undefined, cookie);
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.match(v.version, /^\d+\.\d+\.\d+/);
    assert.equal(typeof v.dev, 'boolean');
});

test('requests that change something need the custom header, even with a valid session', async () => {
    const { cookie } = await login();
    const before = await (await call('GET', '/api/config', undefined, cookie)).text();
    for (const url of ['/api/login', '/api/logout', '/api/config', '/api/ssl/generate', '/api/ssl/inspect',
        '/api/upstream-ca/inspect']) {
        for (const extra of [{}, { 'X-Requested-With': 'XMLHttpRequest' }]) {
            const res = await fetch(base + url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie, ...extra },
                body: JSON.stringify({ password: 'test-password', general: {}, upstream: {}, relay: {} })
            });
            assert.equal(res.status, 403, url);
            assert.equal(res.headers.get('set-cookie'), null, url);
        }
    }
    assert.equal(await (await call('GET', '/api/config', undefined, cookie)).text(), before);
    // No CORS permission is ever given, so another origin cannot send the header
    const preflight = await fetch(base + '/api/config', {
        method: 'OPTIONS',
        headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'x-requested-with' }
    });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
    assert.equal(preflight.headers.get('access-control-allow-headers'), null);
});

test('every changing request made by the Web UI sends the header', () => {
    const dir = path.join(__dirname, '..', 'public');
    for (const file of ['app.js', 'login.html']) {
        const source = fs.readFileSync(path.join(dir, file), 'utf8');
        const calls = source.split(/(?=fetch\()/).filter((c) => c.includes("method: 'POST'"));
        assert.ok(calls.length > 0, file);
        for (const c of calls) {
            assert.match(c.slice(0, 250), /headers: (JSON_HEADERS|CHANGE_HEADERS|\{[^}]*'X-Requested-With': 'mail-relay-knife')/, file);
        }
    }
});

test('only the exact password is accepted', async () => {
    // Fewer than 10 failures, then a success, so the lockout counter starts again
    for (const wrong of ['', 'test-passwor', 'test-password ', 'test-password\0', 'Test-password',
        'test-password' + 'x'.repeat(5000), ['test-password']]) {
        assert.equal((await login(wrong)).res.status, 401, JSON.stringify(wrong).slice(0, 30));
    }
    assert.equal((await login()).res.status, 200);
});

// Keep last: exhausts the per-IP lockout for 127.0.0.1
test('the main page needs a valid session, and logout ends it', async () => {
    const { cookie } = await login();
    const page = await call('GET', '/', undefined, cookie);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);

    const bad = await call('GET', '/', undefined, 'auth_token=garbage');
    assert.equal(bad.status, 302);
    assert.match(bad.headers.get('set-cookie'), /auth_token=;/);

    const out = await call('POST', '/api/logout', {}, cookie);
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie'), /auth_token=;/);
});

test('upstream CA inspection describes a bundle and rejects bad input', async () => {
    const { cookie } = await login();
    const ca = generateSelfSigned({ commonName: 'ca.test', days: 5 }).cert;
    const good = await (await call('POST', '/api/upstream-ca/inspect', { ca }, cookie)).json();
    assert.equal(good.status, 'ok');
    assert.equal(good.certs.length, 1);
    assert.equal((await call('POST', '/api/upstream-ca/inspect', { ca: 'nonsense' }, cookie)).status, 400);
});

test('a configuration that cannot be written answers 500', async () => {
    const { cookie } = await login();
    const cfg = await (await call('GET', '/api/config', undefined, cookie)).json();
    fs.rmSync(process.env.CONFIG_FILE, { force: true });
    fs.mkdirSync(process.env.CONFIG_FILE, { recursive: true });
    try {
        assert.equal((await call('POST', '/api/config', cfg, cookie)).status, 500);
    } finally { fs.rmSync(process.env.CONFIG_FILE, { recursive: true, force: true }); }
});

test('login lockout after repeated failures (even with the right password afterwards)', async () => {
    let last;
    for (let i = 0; i < 12; i++) last = (await login('bad')).res.status;
    assert.equal(last, 429);
    assert.equal((await login()).res.status, 429);
});

test('the lockout ends when its time window has passed', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16 * 60 * 1000 });
    assert.equal((await login()).res.status, 200);
});

test('bad or oversized JSON gets a short JSON error without internal details', async () => {
    for (const [body, status] of [['{bad', 400], [JSON.stringify({ password: 'a'.repeat(200000) }), 413]]) {
        const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...CSRF }, body });
        assert.equal(res.status, status);
        assert.match(res.headers.get('content-type'), /application\/json/);
        const text = await res.text();
        assert.doesNotMatch(text, /node_modules|SyntaxError|PayloadTooLargeError|\bat /);
        assert.equal(JSON.parse(text).status, 'error');
    }
});

// Keep after everything else: uses up the general request limit for 127.0.0.1
test('general request limit applies to dynamic routes but not to static files', async () => {
    let res;
    for (let i = 0; i < 320; i++) {
        res = await call('GET', '/api/version');
        if (res.status === 429) break;
        await res.arrayBuffer();
    }
    assert.equal(res.status, 429);
    assert.match((await res.json()).message, /Too many requests/);
    // The container health check fetches this page
    assert.equal((await call('GET', '/login.html')).status, 200);
});
