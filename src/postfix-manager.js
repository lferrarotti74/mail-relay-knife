const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execSync, spawnSync } = require('node:child_process');
const { validateCertKeyPair, parseCaBundle } = require('./selfsigned');
const { envOrFile } = require('./env');
const { Snapshot } = require('./snapshot');

const CONFIG_FILE = process.env.CONFIG_FILE || path.join(__dirname, 'config', 'config.json');
// Created by entrypoint.sh; the defaults must match config-watcher.sh. Only root can write to RUN_DIR,
// where the watcher puts its status and log; the Web UI may only write to the trigger subdirectory.
const RUN_DIR = '/run/mail-relay-knife';
const TRIGGER_FILE = process.env.TRIGGER_FILE || `${RUN_DIR}/trigger/config_changed`;
const STATUS_FILE = process.env.STATUS_FILE || `${RUN_DIR}/config_status`;
const APPLY_LOG_FILE = process.env.APPLY_LOG_FILE || `${RUN_DIR}/config_apply.log`;
const POSTFIX_DIR = process.env.POSTFIX_DIR || '/etc/postfix';
// Cyrus SASL settings and user database (overridable for tests)
const SASL_DIR = process.env.SASL_DIR || '/etc/sasl2';
const SASL_DB = path.join(SASL_DIR, 'sasldb2');
const LEGACY_SASL_DB = path.join(path.dirname(SASL_DIR), 'sasldb2'); // /etc/sasldb2

// Used when no trusted network is configured: only the container itself may relay without auth.
const LOCALHOST_NETWORKS = '127.0.0.0/8 [::1]/128';

// Errors while applying the configuration must make the process exit non-zero, so the root
// watcher reports "error" (instead of "ok") and the Web UI can show what went wrong.
let applyErrorCount = 0;
function applyError(...args) {
    console.error(...args);
    process.exitCode = 1;
    applyErrorCount++;
}

const postfixBin = () => process.env.POSTFIX_BIN || 'postfix'; // overridable for tests

// Runs the postfix command with stdout/stderr going to a regular temp file. Piped stdio would be
// a socket, and Postfix cannot open /dev/stdout (our maillog_file) when it is a socket (ENXIO),
// which made `postfix check` fail when it had something to log.
function runPostfix(args) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-postfix-'));
    const outFile = path.join(dir, 'out');
    const fd = fs.openSync(outFile, 'w');
    try {
        const r = spawnSync(postfixBin(), args, { stdio: ['ignore', fd, fd] });
        return { status: r.status, error: r.error, output: fs.readFileSync(outFile, 'utf8').trim() };
    } finally {
        fs.closeSync(fd);
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// One trusted network: IPv4 "a.b.c.d[/0-32]" or bracketed IPv6 "[addr][/0-128]" (Postfix syntax).
function isValidNetwork(token) {
    const v6 = token.match(/^\[([^\]]+)\](?:\/(\d{1,3}))?$/);
    if (v6) return net.isIPv6(v6[1]) && (v6[2] === undefined || Number(v6[2]) <= 128);
    const v4 = token.match(/^([^/]+)(?:\/(\d{1,2}))?$/);
    return !!v4 && net.isIPv4(v4[1]) && (v4[2] === undefined || Number(v4[2]) <= 32);
}

const UPSTREAM_CA_BUNDLE = 'upstream_ca_bundle.pem';
const SYSTEM_CA_BUNDLE = process.env.SYSTEM_CA_BUNDLE || '/etc/ssl/certs/ca-certificates.crt';

// Default Config
const DEFAULT_CONFIG = {
    general: {
        mailname: 'mail-relay',
        logLevel: 'info'
    },
    upstream: {
        host: '',
        port: 587,
        auth: false,
        username: '',
        password: '',
        security: 'starttls',
        caCert: '', // extra trusted CA certificate(s) (PEM, public) for internal upstreams
        verifyCert: true // verify the upstream's certificate (chain + hostname); false = encrypt only
    },
    listeners: {
        port25: true,
        port587: true,
        port465: false,
        port2525: false,
        tlsAuthOnly: true // offer SASL AUTH only after STARTTLS (port 25/2525); 587/465 are always TLS
    },
    relay: {
        networks: '', // secure by default: empty = localhost only (see LOCALHOST_NETWORKS)
        domains: ''
    },
    ssl: {
        cert: '',
        key: ''
    },
    // Abuse protection. Per-client rates are per minute and do NOT apply to trusted networks
    // (Postfix exempts mynetworks). 0 = unlimited (except recipientLimit, which must be >= 1).
    limits: {
        messageSizeMB: 10,
        clientMessageRate: 100,
        clientConnectionRate: 100,
        clientConnectionCount: 50,
        clientRecipientRate: 500,
        recipientLimit: 100
    },
    // Who may send as whom (MAIL FROM). Both are opt-in: they can break existing clients.
    sender: {
        enforceLogin: false,   // authenticated users may only use their own login address
        sharedSenders: '',     // extra addresses every authenticated user may use (e.g. noreply@example.com)
        allowedDomains: ''     // if set, MAIL FROM must belong to one of these domains
    },
    users: []
};

// ENV name -> [section, key, kind]
const LIMIT_ENV = {
    MESSAGE_SIZE_MB: ['limits', 'messageSizeMB', 'int'],
    CLIENT_MESSAGE_RATE: ['limits', 'clientMessageRate', 'int'],
    CLIENT_CONNECTION_RATE: ['limits', 'clientConnectionRate', 'int'],
    CLIENT_CONNECTION_COUNT: ['limits', 'clientConnectionCount', 'int'],
    CLIENT_RECIPIENT_RATE: ['limits', 'clientRecipientRate', 'int'],
    RECIPIENT_LIMIT: ['limits', 'recipientLimit', 'int'],
    SENDER_ENFORCE_LOGIN: ['sender', 'enforceLogin', 'bool'],
    SENDER_SHARED: ['sender', 'sharedSenders', 'str'],
    SENDER_ALLOWED_DOMAINS: ['sender', 'allowedDomains', 'str']
};
const LIMIT_RANGES = {
    messageSizeMB: [0, 10240], clientMessageRate: [0, 1000000], clientConnectionRate: [0, 1000000],
    clientConnectionCount: [0, 100000], clientRecipientRate: [0, 1000000], recipientLimit: [1, 100000]
};
const SENDER_LOGIN_MAP = 'sender_login_maps';
const SENDER_DOMAINS_MAP = 'sender_domains';

const isFalseText = (v) => /^(false|0|no|off)$/i.test(v);

// Plain settings: ENV name -> how it changes the configuration
const ENV_SETTINGS = {
    MAILNAME: (c, v) => { c.general.mailname = v; },
    LOG_LEVEL: (c, v) => { c.general.logLevel = v; },
    UPSTREAM_HOST: (c, v) => { c.upstream.host = v; },
    UPSTREAM_PORT: (c, v) => { c.upstream.port = Number.parseInt(v); },
    UPSTREAM_USERNAME: (c, v) => { c.upstream.username = v; c.upstream.auth = true; },
    UPSTREAM_TLS_VERIFY: (c, v) => { c.upstream.verifyCert = !isFalseText(v); },
    SMTPD_TLS_AUTH_ONLY: (c, v) => { c.listeners.tlsAuthOnly = !isFalseText(v); },
    UPSTREAM_CA_FILE: (c, v) => {
        try { c.upstream.caCert = fs.readFileSync(v, 'utf8'); }
        catch (e) { console.error(`Cannot read UPSTREAM_CA_FILE (${v}): ${e.message}`); }
    }
};

// An unparsable number becomes NaN on purpose: validateConfig() then refuses to apply it.
function parseLimit(value, kind) {
    if (kind === 'int') return Number(value);
    if (kind === 'bool') return !isFalseText(value);
    return value;
}

// "user:password,user2:password2" (passwords may contain colons)
function parseSaslUsers(text) {
    return text.split(',').map(u => u.trim()).filter(u => u.includes(':')).map(u => {
        const [username, ...rest] = u.split(':');
        return { username, password: rest.join(':') };
    });
}

function applyEnvironment(config) {
    for (const [name, set] of Object.entries(ENV_SETTINGS)) {
        if (process.env[name]) set(config, process.env[name]);
    }
    for (const [name, [section, key, kind]] of Object.entries(LIMIT_ENV)) {
        const v = process.env[name];
        if (v !== undefined && v !== '') config[section][key] = parseLimit(v, kind);
    }
    const upstreamPassword = envOrFile('UPSTREAM_PASSWORD');
    if (upstreamPassword) {
        config.upstream.password = upstreamPassword;
        config.upstream.auth = true;
    }
    if (process.env.RELAY_NETWORKS) config.relay.networks = process.env.RELAY_NETWORKS;
    if (process.env.RELAY_DOMAINS) config.relay.domains = process.env.RELAY_DOMAINS;
    const saslUsers = envOrFile('SASL_USERS');
    if (saslUsers) {
        config.users = parseSaslUsers(saslUsers);
        console.log(`Loaded ${config.users.length} SASL users from environment.`);
    }
}

// The saved file wins over environment and defaults. A section present in the file replaces the
// whole section (the Web UI always saves complete ones).
function mergeSaved(config, saved) {
    const merged = { ...config, ...saved };
    for (const name of ['general', 'upstream', 'listeners', 'relay', 'ssl', 'limits', 'sender']) {
        merged[name] = { ...merged[name], ...saved[name] };
    }
    merged.users = saved.users || [];
    return merged;
}

// --- Secrets left "unchanged" by the browser ---
const isObject = (v) => !!v && typeof v === 'object';

function keepUpstreamPassword(upstream, stored) {
    if (!isObject(upstream)) return;
    if (upstream.passwordSet && !upstream.password) upstream.password = stored.upstream.password || '';
    delete upstream.passwordSet;
}

function keepPrivateKey(ssl, stored) {
    if (!isObject(ssl)) return;
    if (ssl.keySet && !ssl.key) ssl.key = stored.ssl.key || '';
    delete ssl.keySet;
}

function keepUserPasswords(users, stored) {
    if (!Array.isArray(users)) return null;
    for (const u of users.filter(isObject)) {
        if (u.passwordSet && !u.password) {
            const existing = (stored.users || []).find(s => s.username === u.username);
            if (!existing) return `Password required for user "${u.username}"`;
            u.password = existing.password;
        }
        delete u.passwordSet;
    }
    return null;
}

// --- Validation: each check returns an error string or null ---
const SECTIONS = ['general', 'upstream', 'listeners', 'relay', 'ssl', 'limits', 'sender'];
const hasNoControlChars = (v) => typeof v !== 'string' || !/[\x00-\x08\x0a-\x1f\x7f]/.test(v);

function checkShape(config) {
    if (!isObject(config) || Array.isArray(config)) return 'Invalid configuration payload';
    const bad = SECTIONS.find(name => config[name] !== undefined && (!isObject(config[name]) || Array.isArray(config[name])));
    if (bad) return `Invalid configuration section "${bad}"`;
    if (config.users !== undefined && !Array.isArray(config.users)) return 'Invalid user list';
    return null;
}

function checkGeneral(g) {
    if (g.mailname && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(g.mailname)) return 'Invalid mailname (hostname characters only)';
    if (g.logLevel && !['info', 'debug'].includes(g.logLevel)) return 'Invalid log level';
    return null;
}

function checkUpstreamConnection(u) {
    if (u.host && !/^[A-Za-z0-9.-]+$/.test(u.host)) return 'Invalid upstream host';
    if (u.security !== undefined && !['none', 'starttls', 'tls'].includes(u.security)) return 'Invalid upstream security mode';
    if (u.verifyCert !== undefined && typeof u.verifyCert !== 'boolean') return 'Invalid upstream certificate verification flag';
    return null;
}

function checkListeners(listeners) {
    if (listeners?.tlsAuthOnly !== undefined && typeof listeners.tlsAuthOnly !== 'boolean') return 'Invalid TLS-only authentication flag';
    return null;
}

function checkUpstreamCaAndPort(u) {
    if (u.caCert) {
        if (typeof u.caCert !== 'string') return 'Invalid upstream CA certificate';
        try { parseCaBundle(u.caCert); } catch (e) { return `Invalid upstream CA certificate: ${e.message}`; }
    }
    if (u.port !== undefined && !(Number.isInteger(u.port) && u.port > 0 && u.port < 65536)) return 'Invalid upstream port';
    return null;
}

function checkNetworks(networks) {
    if (!networks) return null;
    const bad = networks.trim().split(/\s+/).find(n => n && !isValidNetwork(n));
    if (bad) return `Invalid trusted network: ${bad} (use e.g. 192.168.1.0/24 or [fd00::]/64)`;
    // A /0 network trusts the entire internet = open relay. Never allow it.
    if (networks.split(/\s+/).some(n => n.replace(/[[\]]/g, '').endsWith('/0'))) {
        return 'Refusing to trust a /0 network (that would make this an open relay)';
    }
    return null;
}

function checkRelay(r) {
    return checkNetworks(r.networks) ||
        (r.domains && !/^[A-Za-z0-9.\-, ]+$/.test(r.domains) ? 'Invalid relay domains' : null);
}

function checkUser(user) {
    if (!user || typeof user.username !== 'string' || typeof user.password !== 'string') return 'Invalid user entry';
    if (!/^[A-Za-z0-9._@+-]+$/.test(user.username)) return `Invalid username: ${user.username}`;
    if (!user.password) return `Password required for user "${user.username}"`;
    return null;
}

function checkUsers(users) {
    for (const user of users || []) {
        const problem = checkUser(user);
        if (problem) return problem;
    }
    return null;
}

function checkLimits(limits) {
    const bad = Object.entries(LIMIT_RANGES).find(([key, [min, max]]) =>
        limits[key] !== undefined && !(Number.isInteger(limits[key]) && limits[key] >= min && limits[key] <= max));
    if (!bad) return null;
    const [key, [min, max]] = bad;
    return `Invalid limit "${key}" (whole number from ${min} to ${max})`;
}

// A space/comma separated list: every entry must match `pattern`
function checkList(value, pattern, entryName, listName) {
    if (!value) return null;
    if (typeof value !== 'string') return `Invalid ${listName}`;
    const bad = value.split(/[\s,]+/).filter(Boolean).find(entry => !pattern.test(entry));
    return bad ? `Invalid ${entryName}: ${bad}` : null;
}

function checkSender(s) {
    if (s.enforceLogin !== undefined && typeof s.enforceLogin !== 'boolean') return 'Invalid sender-login flag';
    return checkList(s.sharedSenders, /^[A-Za-z0-9._%+-]+@[A-Za-z0-9][A-Za-z0-9.-]*$/, 'shared sender address', 'shared senders') ||
        checkList(s.allowedDomains, /^\.?[A-Za-z0-9][A-Za-z0-9.-]*$/, 'allowed sender domain', 'allowed sender domains');
}

function checkSsl(ssl) {
    if (!ssl.cert && !ssl.key) return null;
    if (!ssl.cert || !ssl.key) return 'Provide both the certificate and the private key (or neither)';
    return validateCertKeyPair(ssl.cert, ssl.key);
}

const toLines = (lines) => lines.map(line => `${line}\n`).join('');
const hasUsers = (config) => config.users?.length > 0;

// Internal Auth (SASL users): smtpd.conf plus a freshly built sasldb2
function writeSaslUsers(config) {
    resetSaslDatabase();
    const realm = config.general.mailname || process.env.HOSTNAME || 'mail-relay';
    config.users.filter(u => u.username && u.password).forEach(u => addSaslUser(u, realm));
    protectSaslDatabase();
}

function removeStaleDatabase(dbPath) {
    if (!fs.existsSync(dbPath)) return;
    try {
        fs.unlinkSync(dbPath);
        console.log(`Removed stale SASL DB: ${dbPath}`);
    } catch (e) {
        applyError(`Failed to remove stale SASL DB ${dbPath}:`, e);
    }
}

function resetSaslDatabase() {
    try {
        if (!fs.existsSync(SASL_DIR)) fs.mkdirSync(SASL_DIR, { recursive: true });
        fs.writeFileSync(path.join(SASL_DIR, 'smtpd.conf'), 'pwcheck_method: auxprop\nauxprop_plugin: sasldb\nmech_list: PLAIN LOGIN\n');
        // Clean up existing sasldb2 to ensure only configured users exist
        [SASL_DB, LEGACY_SASL_DB].forEach(removeStaleDatabase);
        // Small delay to ensure FS sync
        try { execSync('sleep 1'); } catch { /* only a settle delay */ }
    } catch (err) {
        applyError("Failed to write smtpd.conf or clean sasldb:", err);
    }
}

// No shell involved: password goes via stdin, username/realm as argv
// (prevents command injection; this code runs as root via the watcher).
function addSaslUser(user, realm) {
    const result = spawnSync('saslpasswd2', ['-p', '-c', '-u', realm, user.username], {
        input: user.password,
        encoding: 'utf8'
    });
    if (result.status === 0) {
        console.log(`Added SASL user: ${user.username}`);
        return;
    }
    applyError(`Failed to set password for ${user.username}:`, result.error ? result.error.message : `exit ${result.status}`);
    if (result.stderr) console.error(`Stderr: ${result.stderr}`); // detail only
}

// Running as root (via watcher), so we can set correct permissions.
// On Alpine/Cyrus-SASL, sasldb2 is often created in /etc/sasl2/sasldb2
function protectSaslDatabase() {
    const saslDbPath = fs.existsSync(SASL_DB) ? SASL_DB : LEGACY_SASL_DB;
    try {
        fs.chmodSync(saslDbPath, 0o640);
        const chown = spawnSync('chown', ['postfix:postfix', saslDbPath], { encoding: 'utf8' });
        if (chown.status !== 0) throw new Error((chown.stderr || `chown exit ${chown.status}`).trim());
    } catch (err) {
        applyError(`Failed to set permissions on ${saslDbPath}:`, err.message);
    }
}

const customCertificatePaths = () => ({
    cert: path.join(POSTFIX_DIR, 'certs', 'custom_cert.pem'),
    key: path.join(POSTFIX_DIR, 'certs', 'custom_key.pem')
});

// Writes the operator's certificate if there is one; otherwise (or if that fails) the default one is used
function serverCertificateLines(ssl) {
    const fallback = ['smtpd_tls_cert_file = /etc/postfix/certs/cert.pem', 'smtpd_tls_key_file = /etc/postfix/certs/key.pem'];
    if (!ssl.cert || !ssl.key) return fallback;
    const custom = customCertificatePaths();
    try {
        fs.mkdirSync(path.dirname(custom.cert), { recursive: true });
        fs.writeFileSync(custom.cert, ssl.cert);
        fs.writeFileSync(custom.key, ssl.key, { mode: 0o600 });
        fs.chmodSync(custom.key, 0o600); // also fix pre-existing files
        return [`smtpd_tls_cert_file = ${custom.cert}`, `smtpd_tls_key_file = ${custom.key}`];
    } catch (e) {
        applyError("Failed to write custom certs:", e);
        return fallback;
    }
}

function removeCustomCertificate() {
    try {
        for (const file of Object.values(customCertificatePaths())) fs.rmSync(file, { force: true });
    } catch (e) {
        applyError("Failed to remove the old custom certificate:", e.message);
    }
}

// Internal SASL Auth (Incoming) and who may relay
function incomingAuthLines(config, myhostname) {
    if (!hasUsers(config)) return ['smtpd_relay_restrictions = permit_mynetworks, defer_unauth_destination'];
    return [
        'smtpd_sasl_auth_enable = yes',
        'smtpd_sasl_path = smtpd',
        `smtpd_sasl_local_domain = ${myhostname}`,
        'smtpd_sasl_security_options = noanonymous',
        'broken_sasl_auth_clients = yes',
        'smtpd_relay_restrictions = permit_mynetworks, permit_sasl_authenticated, defer_unauth_destination'
    ];
}

function writeUpstreamPassword(upstream) {
    const content = `[${upstream.host}]:${upstream.port} ${upstream.username}:${upstream.password}\n`;
    try {
        const saslPasswd = path.join(POSTFIX_DIR, 'sasl_passwd');
        // Contains the upstream password: readable by root only (Postfix reads maps as root at start-up)
        fs.writeFileSync(saslPasswd, content, { mode: 0o600 });
        fs.chmodSync(saslPasswd, 0o600);
        const postmap = spawnSync('postmap', [`lmdb:${saslPasswd}`], { encoding: 'utf8' });
        if (postmap.status !== 0) {
            applyError("postmap failed:", postmap.error?.message || (postmap.stderr || `exit ${postmap.status}`).trim());
        } else if (fs.existsSync(`${saslPasswd}.lmdb`)) {
            fs.chmodSync(`${saslPasswd}.lmdb`, 0o600);
        }
    } catch (err) {
        applyError("Failed to write sasl_passwd:", err.message);
    }
}

// master.cf: the internal services every configuration needs
const MASTER_SERVICES = [
    'postlog   unix-dgram n     -       n       -       1       postlogd',
    'pickup    fifo  n       -       n       60      1       pickup',
    'cleanup   unix  n       -       n       -       0       cleanup',
    'qmgr      fifo  n       -       n       300     1       qmgr',
    'tlsmgr    unix  -       -       n       1000?   1       tlsmgr',
    'rewrite   unix  -       -       n       -       -       trivial-rewrite',
    'bounce    unix  -       -       n       -       0       bounce',
    'defer     unix  -       -       n       -       0       bounce',
    'trace     unix  -       -       n       -       0       bounce',
    'verify    unix  -       -       n       -       1       verify',
    'flush     unix  n       -       n       1000?   0       flush',
    'proxymap  unix  -       -       n       -       -       proxymap',
    'proxywrite unix -       -       n       -       1       proxymap',
    'smtp      unix  -       -       n       -       -       smtp',
    'relay     unix  -       -       n       -       -       smtp',
    'showq     unix  n       -       n       -       -       showq',
    'error     unix  -       -       n       -       -       error',
    'retry     unix  -       -       n       -       -       error',
    'discard   unix  -       -       n       -       -       discard',
    'local     unix  -       n       n       -       -       local',
    'virtual   unix  -       n       n       -       -       virtual',
    'lmtp      unix  -       -       n       -       -       lmtp',
    'anvil     unix  -       -       n       -       1       anvil',
    'scache    unix  -       -       n       -       1       scache'
];

function buildMasterCf(config) {
    const verbose = config.general.logLevel === 'debug' ? ' -v' : '';
    const auth = hasUsers(config) ? ['  -o smtpd_sasl_auth_enable=yes'] : [];
    const { listeners } = config;
    const lines = ['# Generated master.cf', ...MASTER_SERVICES];
    if (listeners.port25) lines.push(`smtp      inet  n       -       n       -       -       smtpd${verbose}`);
    if (listeners.port587) {
        lines.push(`submission inet n       -       n       -       -       smtpd${verbose}`, ...auth, '  -o smtpd_tls_security_level=encrypt');
    }
    if (listeners.port465) {
        lines.push(`smtps     inet  n       -       n       -       -       smtpd${verbose}`, '  -o smtpd_tls_wrappermode=yes', ...auth);
    }
    if (listeners.port2525) lines.push(`2525      inet  n       -       n       -       -       smtpd${verbose}`);
    return toLines(lines);
}

class PostfixManager {
    // opts.strict: throw if config.json exists but cannot be parsed (used when applying).
    static getConfig(opts = {}) {
        // Defaults, then environment variables, then the saved file
        const config = structuredClone(DEFAULT_CONFIG);
        applyEnvironment(config);
        if (!fs.existsSync(CONFIG_FILE)) return config;
        try {
            return mergeSaved(config, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
        } catch (e) {
            if (opts.strict) throw e;
            console.error("Error reading config:", e);
            return config;
        }
    }

    // Config as sent to the browser: stored secrets (upstream password, SASL user passwords,
    // TLS private key) are never returned, only a "is set" flag. Write-only by design.
    static getPublicConfig() {
        const stored = this.getConfig();
        const pub = structuredClone(stored);
        pub.upstream.passwordSet = !!stored.upstream.password;
        pub.upstream.password = '';
        pub.users = (stored.users || []).map(u => ({ username: u.username, password: '', passwordSet: true }));
        pub.ssl.keySet = !!stored.ssl.key;
        pub.ssl.key = '';
        return pub;
    }

    // Counterpart of getPublicConfig(): fills in "unchanged" secrets (empty value + *Set flag)
    // from the stored configuration. Mutates `incoming`; returns an error string or null.
    static resolveSecrets(incoming) {
        if (!isObject(incoming)) return null; // validateConfig reports it
        const stored = this.getConfig();
        keepUpstreamPassword(incoming.upstream, stored);
        keepPrivateKey(incoming.ssl, stored);
        return keepUserPasswords(incoming.users, stored);
    }

    // Returns an error string if the config is unsafe/invalid, otherwise null.
    // Values are written into main.cf / master.cf, so control characters (newlines)
    // would allow injecting arbitrary Postfix directives.
    static validateConfig(config) {
        const shapeProblem = checkShape(config);
        if (shapeProblem) return shapeProblem;
        const u = config.upstream || {};
        return checkGeneral(config.general || {}) ||
            checkUpstreamConnection(u) ||
            checkListeners(config.listeners) ||
            checkUpstreamCaAndPort(u) ||
            checkRelay(config.relay || {}) ||
            checkUsers(config.users) ||
            checkLimits(config.limits || {}) ||
            checkSender(config.sender || {}) ||
            checkSsl(config.ssl || {}) ||
            (hasNoControlChars(u.username) && hasNoControlChars(u.password) ? null : 'Invalid control characters in upstream credentials');
    }

    // State of the root config watcher: pending (trigger file present) and the last result
    // ("running" | "ok" | "error") with its epoch-seconds timestamp.
    static getApplyStatus() {
        const out = { pending: fs.existsSync(TRIGGER_FILE), state: 'unknown', at: 0 };
        try {
            const [state, at] = fs.readFileSync(STATUS_FILE, 'utf8').trim().split(/\s+/);
            if (['running', 'ok', 'error'].includes(state)) { out.state = state; out.at = Number.parseInt(at, 10) || 0; }
        } catch { /* no apply has happened yet */ }
        if (out.state === 'error') out.detail = this.lastApplyError();
        return out;
    }

    // The most relevant lines (max 3, 600 chars) of the last failed apply, without stack frames.
    static lastApplyError() {
        try {
            const lines = fs.readFileSync(APPLY_LOG_FILE, 'utf8').split('\n').map(l => l.trim())
                .filter(l => l && !l.startsWith('at '));
            const errors = lines.filter(l => /fail|error|denied|cannot|not found|invalid|fatal|restored/i.test(l));
            return (errors.length ? errors : lines).slice(-3).join('\n').slice(0, 600);
        } catch { return ''; } // no apply log yet
    }

    static saveConfig(config) {
        const configDir = path.dirname(CONFIG_FILE);
        if (!fs.existsSync(configDir)) {
            try {
                fs.mkdirSync(configDir, { recursive: true });
            } catch (e) {
                console.error(`Failed to create config directory ${configDir}:`, e);
            }
        }
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
        // Touch trigger file to signal watcher (running as root)
        try {
            const fd = fs.openSync(TRIGGER_FILE, 'w');
            fs.closeSync(fd);
            console.log("Triggered config update via watcher.");
        } catch (e) {
            console.error("Failed to touch trigger file:", e);
        }
    }

    // Every file this module writes while applying; snapshotted so an apply can be rolled back.
    static managedFiles() {
        return [
            path.join(POSTFIX_DIR, 'main.cf'),
            path.join(POSTFIX_DIR, 'master.cf'),
            path.join(POSTFIX_DIR, 'sasl_passwd'),
            path.join(POSTFIX_DIR, 'sasl_passwd.lmdb'),
            path.join(POSTFIX_DIR, 'certs', UPSTREAM_CA_BUNDLE),
            path.join(POSTFIX_DIR, SENDER_LOGIN_MAP),
            path.join(POSTFIX_DIR, SENDER_DOMAINS_MAP),
            path.join(POSTFIX_DIR, 'certs', 'custom_cert.pem'),
            path.join(POSTFIX_DIR, 'certs', 'custom_key.pem'),
            path.join(SASL_DIR, 'smtpd.conf'),
            SASL_DB,
            LEGACY_SASL_DB
        ];
    }

    // Size and rate limits (main.cf lines). Postfix applies the per-client limits to everyone
    // except trusted networks (mynetworks).
    static limitsConfig(config) {
        const l = { ...DEFAULT_CONFIG.limits, ...config.limits };
        return [
            `message_size_limit = ${l.messageSizeMB * 1024 * 1024}`,
            `mailbox_size_limit = 0`, // no local mailboxes; a finite value would cap message_size_limit
            `smtpd_recipient_limit = ${l.recipientLimit}`,
            `smtpd_client_message_rate_limit = ${l.clientMessageRate}`,
            `smtpd_client_connection_rate_limit = ${l.clientConnectionRate}`,
            `smtpd_client_connection_count_limit = ${l.clientConnectionCount}`,
            `smtpd_client_recipient_rate_limit = ${l.clientRecipientRate}`
        ].join('\n') + '\n';
    }

    // Sender control: (1) authenticated users may only send as their own login (+ shared
    // addresses), (2) MAIL FROM must belong to an allowed domain. Returns main.cf lines and
    // writes the lookup tables (texthash: read directly, no postmap needed).
    static senderConfig(config, myhostname) {
        const s = { ...DEFAULT_CONFIG.sender, ...config.sender };
        const loginMap = path.join(POSTFIX_DIR, SENDER_LOGIN_MAP);
        const domainMap = path.join(POSTFIX_DIR, SENDER_DOMAINS_MAP);
        const restrictions = [];
        let out = '';
        const split = (v) => String(v || '').split(/[\s,]+/).filter(Boolean);

        if (s.enforceLogin) {
            // Postfix reports plain usernames as user@<myhostname> (SASL realm); e-mail style
            // usernames are kept as they are.
            const logins = (config.users || []).map(u => (u.username.includes('@') ? u.username : `${u.username}@${myhostname}`));
            const owners = new Map();
            const allow = (address, ...who) => owners.set(address, [...new Set([...(owners.get(address) || []), ...who])]);
            logins.forEach(l => allow(l, l));
            split(s.sharedSenders).forEach(a => allow(a, ...logins));
            fs.writeFileSync(loginMap, [...owners].map(([k, v]) => `${k} ${v.join(',')}`).join('\n') + '\n');
            out += `smtpd_sender_login_maps = texthash:${loginMap}\n`;
            restrictions.push('reject_authenticated_sender_login_mismatch');
        } else {
            fs.rmSync(loginMap, { force: true });
        }

        const domains = split(s.allowedDomains);
        if (domains.length) {
            fs.writeFileSync(domainMap, domains.map(d => `${d} OK`).join('\n') + '\n');
            restrictions.push(`check_sender_access texthash:${domainMap}`, 'reject');
        } else {
            fs.rmSync(domainMap, { force: true });
        }
        if (restrictions.length) out += `smtpd_sender_restrictions = ${restrictions.join(', ')}\n`;
        return out;
    }

    // Trust store for the upstream connection: the system CAs, plus the operator's own CA(s)
    // (internal / self-signed upstreams). Returns the CAfile path to put in main.cf.
    static writeUpstreamCaBundle(caCert) {
        const bundlePath = path.join(POSTFIX_DIR, 'certs', UPSTREAM_CA_BUNDLE);
        if (!caCert?.trim()) {
            fs.rmSync(bundlePath, { force: true });
            return SYSTEM_CA_BUNDLE;
        }
        try {
            const system = fs.existsSync(SYSTEM_CA_BUNDLE) ? fs.readFileSync(SYSTEM_CA_BUNDLE, 'utf8') : '';
            fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
            fs.writeFileSync(bundlePath, `${system.trimEnd()}\n\n# --- custom upstream CA (Web UI) ---\n${caCert.trim()}\n`, { mode: 0o644 });
            return bundlePath;
        } catch (e) {
            applyError(`Failed to write the upstream CA bundle: ${e.message}`);
            return SYSTEM_CA_BUNDLE;
        }
    }

    // Transactional apply: snapshot -> write files -> `postfix check` -> reload. If any step
    // fails, the previous files are restored (and the running Postfix keeps the old config).
    static applyPostfixConfig(config) {
        if (!config) {
            try {
                config = this.getConfig({ strict: true });
            } catch (e) {
                applyError(`Cannot apply: the saved configuration (config.json) is unreadable (${e.message}). Nothing was changed.`);
                return;
            }
        }
        const snapshot = Snapshot.take(this.managedFiles());
        const rollback = (why) => {
            const failed = snapshot.restore();
            applyError(`${why} - previous configuration restored.` + (failed.length ? ` COULD NOT restore: ${failed.join(', ')}` : ''));
        };
        try {
            const errorsBefore = applyErrorCount;
            this.writeConfigFiles(config);
            if (applyErrorCount > errorsBefore) {
                return rollback('Writing the configuration failed');
            }

            const check = runPostfix(['-c', POSTFIX_DIR, 'check']);
            if (check.error || check.status !== 0) {
                const detail = (check.error ? check.error.message : (check.output || `exit ${check.status}`));
                return rollback(`Configuration check failed (${detail})`);
            }

            // Skipped at container start-up: Postfix is not running yet
            if (process.env.SKIP_RELOAD === '1') return;

            const reload = runPostfix(['-c', POSTFIX_DIR, 'reload']);
            if (reload.status === 0) {
                console.log("Postfix reloaded successfully.");
            } else if (reload.output.includes("the Postfix mail system is not running")) {
                console.log("Postfix is not running yet (initial setup). Skipping reload.");
            } else {
                const detail = reload.error?.message || reload.output || `exit ${reload.status}`;
                rollback(`Failed to reload postfix (${detail})`);
                const again = runPostfix(['-c', POSTFIX_DIR, 'reload']);
                console.log(again.status === 0 ? "Reloaded the previous configuration." : "Could not reload the previous configuration either.");
            }
        } finally {
            snapshot.discard();
        }
    }

    // Writes main.cf, master.cf, sasl_passwd, SASL users and certificates. Failures are
    // recorded through applyError(); the caller decides about rollback/reload.
    static writeConfigFiles(config) {
        console.log("Applying Postfix configuration...");
        if (hasUsers(config)) writeSaslUsers(config);

        const mainCf = this.buildMainCf(config);
        try {
            fs.writeFileSync(path.join(POSTFIX_DIR, 'main.cf'), mainCf);
        } catch (err) {
            applyError("Failed to write main.cf (might be permission issue in dev):", err.message);
        }

        // A removed custom certificate must not leave its private key behind (rollback restores it)
        if (!(config.ssl.cert && config.ssl.key)) removeCustomCertificate();
        if (config.upstream.host && config.upstream.auth) writeUpstreamPassword(config.upstream);

        try {
            fs.writeFileSync(path.join(POSTFIX_DIR, 'master.cf'), buildMasterCf(config));
        } catch (err) {
            applyError("Failed to write master.cf:", err.message);
        }
    }

    // The text of main.cf. Also writes the files it refers to (certificate, lookup tables, CA bundle).
    static buildMainCf(config) {
        const myhostname = config.general.mailname || process.env.HOSTNAME || 'mail-relay';
        // Relay Networks - Default to localhost if empty for safety
        const relayNetworks = (config.relay.networks || '').trim() || LOCALHOST_NETWORKS;
        console.log(`Trusted networks (mynetworks): ${relayNetworks}`);

        return toLines([
            '# Generated by Mail Relay Knife WebUI',
            // Below the installed Postfix's level (3.11) it warns on every command and reload
            'compatibility_level = 3.11',
            'queue_directory = /var/spool/postfix',
            'command_directory = /usr/sbin',
            'daemon_directory = /usr/libexec/postfix',
            'data_directory = /var/lib/postfix',
            'mail_owner = postfix',
            // Log straight to the container's stdout (requires the 'postlog' service in master.cf)
            'maillog_file = /dev/stdout',
            `myhostname = ${myhostname}`,
            `myorigin = ${myhostname}`,
            `mynetworks = ${relayNetworks}`,
            `relay_domains = ${config.relay.domains || ''}`,
            // SSL/TLS Configuration (Internal/Incoming)
            'smtpd_tls_security_level = may'
        ]) +
            toLines(serverCertificateLines(config.ssl)) +
            this.limitsConfig(config) +
            this.senderConfig(config, myhostname) +
            toLines([
                // Never offer AUTH over a plaintext connection (587/465 already force TLS in master.cf)
                `smtpd_tls_auth_only = ${config.listeners.tlsAuthOnly === false ? 'no' : 'yes'}`,
                ...incomingAuthLines(config, myhostname)
            ]) +
            toLines(this.relayhostLines(config.upstream)) +
            // Basic stuff
            toLines(['inet_interfaces = all', 'inet_protocols = ipv4']);
    }

    // Upstream Configuration (Relayhost)
    static relayhostLines(upstream) {
        if (!upstream.host) return [];
        const lines = [`relayhost = [${upstream.host}]:${upstream.port}`];
        if (upstream.auth) {
            lines.push(
                'smtp_sasl_auth_enable = yes',
                `smtp_sasl_password_maps = lmdb:${POSTFIX_DIR}/sasl_passwd`,
                'smtp_sasl_security_options = noanonymous'
            );
        }
        if (upstream.security !== 'tls' && upstream.security !== 'starttls') return lines;
        // smtp_use_tls is deprecated, using smtp_tls_security_level instead
        // encrypt = TLS required but certificate NOT checked; verify = chain + hostname checked
        lines.push(
            `smtp_tls_security_level = ${upstream.verifyCert === false ? 'encrypt' : 'verify'}`,
            `smtp_tls_CAfile = ${this.writeUpstreamCaBundle(upstream.caCert)}`
        );
        // Implicit TLS ("SMTPS", usually port 465): the TLS handshake starts right after
        // connecting. Without wrapper mode Postfix waits for a plaintext banner and fails.
        if (upstream.security === 'tls') lines.push('smtp_tls_wrappermode = yes');
        return lines;
    }
}

// CLI Interface for Root Watcher
if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.includes('--apply')) {
        PostfixManager.applyPostfixConfig();
    }
}

module.exports = PostfixManager;
