const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const PostfixManager = require('./postfix-manager');
const { envOrFile } = require('./env');
const { getVersion } = require('./version');
const { generateSelfSigned, inspectCertificate, parseCaBundle } = require('./selfsigned');
const { certificateBlocks } = require('./public/copy-tools');

const app = express();
app.disable('x-powered-by'); // do not advertise the framework
const PORT = process.env.PORT || 8080;
const WEBUI_PASSWORD = envOrFile('WEBUI_PASSWORD') || 'changeme';
// Set COOKIE_SECURE=true when the Web UI is served over HTTPS (e.g. behind a reverse proxy)
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

// Never fall back to a hardcoded signing key: if JWT_SECRET is not provided, generate a
// random one at startup (sessions are then invalidated whenever the container restarts).
let JWT_SECRET = envOrFile('JWT_SECRET');
if (!JWT_SECRET) {
    JWT_SECRET = crypto.randomBytes(48).toString('hex');
    console.warn("WARNING: JWT_SECRET is not set. Using a random per-process secret; Web UI sessions will not survive a restart.");
}

if (WEBUI_PASSWORD === 'changeme') {
    console.warn("WARNING: WEBUI_PASSWORD is set to default 'changeme'. Please set a secure password via environment variable.");
}

// Constant-time password comparison. Both values are copied into zero-filled buffers of one size,
// because timingSafeEqual needs equal lengths and returning early would reveal the password's length.
// Nothing is hashed: the password is never stored, only compared.
const expectedPassword = Buffer.from(WEBUI_PASSWORD);
const COMPARE_BYTES = Math.max(1024, expectedPassword.length);
const padded = (value) => {
    const buffer = Buffer.alloc(COMPARE_BYTES);
    value.copy(buffer); // anything beyond the buffer is cut off; the length check rejects it
    return buffer;
};
const paddedPassword = padded(expectedPassword);
const passwordMatches = (candidate) => {
    if (typeof candidate !== 'string') return false;
    const given = Buffer.from(candidate);
    const sameBytes = crypto.timingSafeEqual(padded(given), paddedPassword);
    return sameBytes && given.length === expectedPassword.length;
};

// Minimal in-memory brute-force protection for the login endpoint
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map(); // ip -> { count, resetAt }
const isLockedOut = (ip) => {
    const entry = loginFailures.get(ip);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) { loginFailures.delete(ip); return false; }
    return entry.count >= LOGIN_MAX_FAILURES;
};
const recordFailure = (ip) => {
    const entry = loginFailures.get(ip);
    if (!entry || Date.now() > entry.resetAt) {
        loginFailures.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
    } else {
        entry.count += 1;
    }
};

// Serve public assets (login.html, css, js)
app.use(express.static(path.join(__dirname, 'public')));

// General request limit per client address for everything dynamic, on top of the login lockout.
// Far above what the Web UI itself sends (it polls once a second while a save is applied).
const REQUESTS_PER_MINUTE = 300;
const tooMany = 'Too many requests. Try again in a minute.';
app.use(rateLimit({
    windowMs: 60 * 1000,
    limit: REQUESTS_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { status: 'error', error: tooMany, message: tooMany },
    // A reverse proxy adds these headers and "trust proxy" is deliberately off: no warning needed
    validate: { xForwardedForHeader: false, forwardedHeader: false }
}));

// CSRF protection, on top of the SameSite=Strict cookie and the JSON-only API: a request that
// changes something must carry a custom header. A page from another origin cannot add it without
// a CORS permission, which this app never grants.
const CSRF_HEADER = 'x-requested-with';
const CSRF_VALUE = 'mail-relay-knife';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
app.use((req, res, next) => {
    if (SAFE_METHODS.has(req.method) || req.get(CSRF_HEADER) === CSRF_VALUE) return next();
    const message = 'Missing request header. Reload the page and try again.';
    res.status(403).json({ status: 'error', error: message, message });
});

app.use(express.json());
app.use(cookieParser());

// Authentication Middleware
const requireAuth = (req, res, next) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });

    try {
        jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        next();
    } catch {
        res.clearCookie('auth_token');
        res.status(401).json({ error: 'Invalid token' });
    }
};

// API: Login
app.post('/api/login', (req, res) => {
    const ip = req.ip;
    if (isLockedOut(ip)) {
        return res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
    }
    const { password } = req.body || {};
    if (passwordMatches(password)) {
        loginFailures.delete(ip);
        const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '24h', algorithm: 'HS256' });
        res.cookie('auth_token', token, {
            httpOnly: true,
            secure: COOKIE_SECURE,
            sameSite: 'strict',
            maxAge: 24 * 60 * 60 * 1000 // 24 hours
        });
        res.json({ status: 'ok' });
    } else {
        recordFailure(ip);
        res.status(401).json({ error: 'Invalid password' });
    }
});

// API: Logout
app.post('/api/logout', (req, res) => {
    res.clearCookie('auth_token');
    res.json({ status: 'ok' });
});

// Protected Route: Serve Main UI
app.get('/', (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.redirect('/login.html');
    
    try {
        jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        res.sendFile(path.join(__dirname, 'protected', 'index.html'));
    } catch {
        res.clearCookie('auth_token');
        res.redirect('/login.html');
    }
});

// API: Get Config (Protected)
app.get('/api/config', requireAuth, (req, res) => {
    res.json(PostfixManager.getPublicConfig());
});

// API: Application version (Protected, so anonymous visitors cannot fingerprint the release)
app.get('/api/version', requireAuth, (req, res) => {
    res.json(getVersion());
});

// API: Has the last saved configuration been applied by the root watcher? (Protected)
app.get('/api/config/status', requireAuth, (req, res) => {
    res.json(PostfixManager.getApplyStatus());
});

const isSection = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// API: Save Config (Protected)
app.post('/api/config', requireAuth, (req, res) => {
    try {
        const config = req.body;
        // Saving replaces the stored file, so a partial payload would silently reset settings and users
        if (!['general', 'upstream', 'relay'].every((s) => isSection(config?.[s]))) {
            return res.status(400).json({ status: 'error', message: 'Invalid configuration payload' });
        }
        const problem = PostfixManager.resolveSecrets(config) || PostfixManager.validateConfig(config);
        if (problem) return res.status(400).json({ status: 'error', message: problem });
        PostfixManager.saveConfig(config);
        res.json({ status: 'ok', message: 'Configuration saved and Postfix reloading...', savedAt: Date.now() });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Generate a self-signed certificate (Protected). Returns PEMs only; nothing is saved
// until the user clicks "Save Configuration".
app.post('/api/ssl/generate', requireAuth, (req, res) => {
    try {
        const { commonName, altNames, days } = req.body || {};
        const names = Array.isArray(altNames) ? altNames
            : String(altNames || '').split(/[,\s]+/).filter(Boolean);
        res.json({ status: 'ok', ...generateSelfSigned({ commonName, altNames: names, days: days || 365 }) });
    } catch (err) {
        res.status(400).json({ status: 'error', message: err.message });
    }
});

// API: Describe a PEM certificate (Protected): common name, SANs, expiry. Read-only.
app.post('/api/ssl/inspect', requireAuth, (req, res) => {
    try {
        res.json({ status: 'ok', ...inspectCertificate(String(req.body?.cert || '')) });
    } catch (err) {
        res.status(400).json({ status: 'error', message: 'Not a valid PEM certificate' });
    }
});

// API: Describe a PEM bundle of upstream CA certificates (Protected). Read-only.
app.post('/api/upstream-ca/inspect', requireAuth, (req, res) => {
    try {
        res.json({ status: 'ok', certs: parseCaBundle(String(req.body?.ca || '')) });
    } catch (err) {
        res.status(400).json({ status: 'error', message: err.message });
    }
});

// API: Status of the certificate Postfix is actually using (Protected): the saved custom
// certificate, or the auto-generated default one. Used for the expiry banner and the copy button.
app.get('/api/ssl/status', requireAuth, (req, res) => {
    try {
        const cfg = PostfixManager.getConfig();
        let source = 'custom';
        let pem = cfg.ssl?.cert;
        if (!pem) {
            source = 'default';
            pem = fs.readFileSync(path.join(process.env.POSTFIX_DIR || '/etc/postfix', 'certs', 'cert.pem'), 'utf8');
        }
        // Public certificate only (for the copy button): a key pasted into the same field is dropped
        res.json({ status: 'ok', source, ...inspectCertificate(pem), pem: certificateBlocks(pem) });
    } catch {
        res.json({ status: 'unknown' }); // e.g. default cert not generated yet / unreadable
    }
});

// Last in the chain: errors (e.g. unparsable or oversized JSON) get a short JSON answer. Express's
// default error page would show a stack trace with internal paths, even without a login.
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    let message = 'Invalid request';
    if (status === 413) message = 'Request too large';
    if (status === 500) message = 'Internal server error';
    res.status(status).json({ status: 'error', error: message, message });
});

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Web UI listening on port ${PORT}`);
    });
}

module.exports = app; // exported for tests
