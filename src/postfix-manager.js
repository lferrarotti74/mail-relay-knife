const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { execSync, spawnSync } = require('node:child_process');
const { validateCertKeyPair, parseCaBundle } = require('./selfsigned');
const { envOrFile } = require('./env');
const { Snapshot } = require('./snapshot');

const CONFIG_FILE = process.env.CONFIG_FILE || path.join(__dirname, 'config', 'config.json');
const TRIGGER_FILE = process.env.TRIGGER_FILE || '/tmp/config_changed'; // must match config-watcher.sh
const STATUS_FILE = process.env.STATUS_FILE || '/tmp/config_status';
const APPLY_LOG_FILE = process.env.APPLY_LOG_FILE || '/tmp/config_apply.log';
const POSTFIX_DIR = process.env.POSTFIX_DIR || '/etc/postfix';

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

class PostfixManager {
    // opts.strict: throw if config.json exists but cannot be parsed (used when applying).
    static getConfig(opts = {}) {
        // 1. Load Defaults
        let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));

        // 2. Apply Environment Variables (Overrides Defaults)
        if (process.env.MAILNAME) config.general.mailname = process.env.MAILNAME;
        if (process.env.LOG_LEVEL) config.general.logLevel = process.env.LOG_LEVEL;
        
        if (process.env.UPSTREAM_HOST) config.upstream.host = process.env.UPSTREAM_HOST;
        if (process.env.UPSTREAM_PORT) config.upstream.port = parseInt(process.env.UPSTREAM_PORT);
        if (process.env.UPSTREAM_USERNAME) {
             config.upstream.username = process.env.UPSTREAM_USERNAME;
             config.upstream.auth = true;
        }
        if (process.env.UPSTREAM_TLS_VERIFY) config.upstream.verifyCert = !/^(false|0|no|off)$/i.test(process.env.UPSTREAM_TLS_VERIFY);
        if (process.env.SMTPD_TLS_AUTH_ONLY) config.listeners.tlsAuthOnly = !/^(false|0|no|off)$/i.test(process.env.SMTPD_TLS_AUTH_ONLY);
        if (process.env.UPSTREAM_CA_FILE) {
            try { config.upstream.caCert = fs.readFileSync(process.env.UPSTREAM_CA_FILE, 'utf8'); }
            catch (e) { console.error(`Cannot read UPSTREAM_CA_FILE (${process.env.UPSTREAM_CA_FILE}): ${e.message}`); }
        }
        for (const [name, [section, key, kind]] of Object.entries(LIMIT_ENV)) {
            const v = process.env[name];
            if (v === undefined || v === '') continue;
            // An unparsable number becomes NaN on purpose: validateConfig() then refuses to apply it.
            config[section][key] = kind === 'int' ? Number(v) : kind === 'bool' ? !/^(false|0|no|off)$/i.test(v) : v;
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
            const users = saslUsers.split(',').map(u => u.trim());
            config.users = users.map(u => {
                const parts = u.split(':');
                if (parts.length >= 2) {
                    const username = parts[0];
                    const password = parts.slice(1).join(':'); // Handle passwords with colons
                    return { username, password };
                }
                return null;
            }).filter(u => u !== null);
            console.log(`Loaded ${config.users.length} SASL users from environment.`);
        }

        // 3. Apply File Config (Overrides Env and Defaults)
        if (fs.existsSync(CONFIG_FILE)) {
            try {
                const fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
                
                // Deep merge
                config = { ...config, ...fileConfig };
                config.general = { ...config.general, ...fileConfig.general };
                config.upstream = { ...config.upstream, ...fileConfig.upstream };
                config.listeners = { ...config.listeners, ...fileConfig.listeners };
                config.relay = { ...config.relay, ...fileConfig.relay };
                config.ssl = { ...config.ssl, ...fileConfig.ssl };
                config.limits = { ...config.limits, ...fileConfig.limits };
                config.sender = { ...config.sender, ...fileConfig.sender };
                config.users = fileConfig.users || [];
                
            } catch (e) {
                if (opts.strict) throw e;
                console.error("Error reading config:", e);
            }
        }
        return config;
    }

    // Config as sent to the browser: stored secrets (upstream password, SASL user passwords,
    // TLS private key) are never returned, only a "is set" flag. Write-only by design.
    static getPublicConfig() {
        const stored = this.getConfig();
        const pub = JSON.parse(JSON.stringify(stored));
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
        if (!incoming || typeof incoming !== 'object') return null; // validateConfig reports it
        const stored = this.getConfig();
        if (incoming.upstream && typeof incoming.upstream === 'object') {
            if (incoming.upstream.passwordSet && !incoming.upstream.password) {
                incoming.upstream.password = stored.upstream.password || '';
            }
            delete incoming.upstream.passwordSet;
        }
        if (incoming.ssl && typeof incoming.ssl === 'object') {
            if (incoming.ssl.keySet && !incoming.ssl.key) incoming.ssl.key = stored.ssl.key || '';
            delete incoming.ssl.keySet;
        }
        if (Array.isArray(incoming.users)) {
            for (const u of incoming.users) {
                if (!u || typeof u !== 'object') continue;
                if (u.passwordSet && !u.password) {
                    const existing = (stored.users || []).find(s => s.username === u.username);
                    if (!existing) return `Password required for user "${u.username}"`;
                    u.password = existing.password;
                }
                delete u.passwordSet;
            }
        }
        return null;
    }

    // Returns an error string if the config is unsafe/invalid, otherwise null.
    // Values are written into main.cf / master.cf, so control characters (newlines)
    // would allow injecting arbitrary Postfix directives.
    static validateConfig(config) {
        if (!config || typeof config !== 'object' || Array.isArray(config)) return 'Invalid configuration payload';
        for (const name of ['general', 'upstream', 'listeners', 'relay', 'ssl', 'limits', 'sender']) {
            const section = config[name];
            if (section !== undefined && (!section || typeof section !== 'object' || Array.isArray(section))) {
                return `Invalid configuration section "${name}"`;
            }
        }
        if (config.users !== undefined && !Array.isArray(config.users)) return 'Invalid user list';
        const noCtl = (v) => typeof v !== 'string' || !/[\x00-\x08\x0a-\x1f\x7f]/.test(v);
        const g = config.general || {}, u = config.upstream || {}, r = config.relay || {};
        if (g.mailname && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(g.mailname)) return 'Invalid mailname (hostname characters only)';
        if (g.logLevel && !['info', 'debug'].includes(g.logLevel)) return 'Invalid log level';
        if (u.host && !/^[A-Za-z0-9.-]+$/.test(u.host)) return 'Invalid upstream host';
        if (u.security !== undefined && !['none', 'starttls', 'tls'].includes(u.security)) return 'Invalid upstream security mode';
        if (u.verifyCert !== undefined && typeof u.verifyCert !== 'boolean') return 'Invalid upstream certificate verification flag';
        if (config.listeners && config.listeners.tlsAuthOnly !== undefined && typeof config.listeners.tlsAuthOnly !== 'boolean') return 'Invalid TLS-only authentication flag';
        if (u.caCert) {
            if (typeof u.caCert !== 'string') return 'Invalid upstream CA certificate';
            try { parseCaBundle(u.caCert); } catch (e) { return `Invalid upstream CA certificate: ${e.message}`; }
        }
        if (u.port !== undefined && !(Number.isInteger(u.port) && u.port > 0 && u.port < 65536)) return 'Invalid upstream port';
        if (r.networks) {
            const bad = r.networks.trim().split(/\s+/).filter(n => n && !isValidNetwork(n));
            if (bad.length) return `Invalid trusted network: ${bad[0]} (use e.g. 192.168.1.0/24 or [fd00::]/64)`;
        }
        // A /0 network trusts the entire internet = open relay. Never allow it.
        if (r.networks && r.networks.split(/\s+/).some(n => /\/0$/.test(n.replace(/[\[\]]/g, '')))) {
            return 'Refusing to trust a /0 network (that would make this an open relay)';
        }
        if (r.domains && !/^[A-Za-z0-9.\-, ]+$/.test(r.domains)) return 'Invalid relay domains';
        if (Array.isArray(config.users)) {
            for (const usr of config.users) {
                if (!usr || typeof usr.username !== 'string' || typeof usr.password !== 'string') return 'Invalid user entry';
                if (!/^[A-Za-z0-9._@+-]+$/.test(usr.username)) return `Invalid username: ${usr.username}`;
                if (!usr.password) return `Password required for user "${usr.username}"`;
            }
        }
        const lim = config.limits || {};
        for (const [key, [min, max]] of Object.entries(LIMIT_RANGES)) {
            if (lim[key] !== undefined && !(Number.isInteger(lim[key]) && lim[key] >= min && lim[key] <= max)) {
                return `Invalid limit "${key}" (whole number from ${min} to ${max})`;
            }
        }
        const snd = config.sender || {};
        if (snd.enforceLogin !== undefined && typeof snd.enforceLogin !== 'boolean') return 'Invalid sender-login flag';
        if (snd.sharedSenders && typeof snd.sharedSenders === 'string') {
            const bad = snd.sharedSenders.split(/[\s,]+/).filter(Boolean).find(a => !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9][A-Za-z0-9.-]*$/.test(a));
            if (bad) return `Invalid shared sender address: ${bad}`;
        } else if (snd.sharedSenders && typeof snd.sharedSenders !== 'string') return 'Invalid shared senders';
        if (snd.allowedDomains && typeof snd.allowedDomains === 'string') {
            const bad = snd.allowedDomains.split(/[\s,]+/).filter(Boolean).find(d => !/^\.?[A-Za-z0-9][A-Za-z0-9.-]*$/.test(d));
            if (bad) return `Invalid allowed sender domain: ${bad}`;
        } else if (snd.allowedDomains && typeof snd.allowedDomains !== 'string') return 'Invalid allowed sender domains';
        const ssl = config.ssl || {};
        if (ssl.cert || ssl.key) {
            if (!ssl.cert || !ssl.key) return 'Provide both the certificate and the private key (or neither)';
            const sslProblem = validateCertKeyPair(ssl.cert, ssl.key);
            if (sslProblem) return sslProblem;
        }
        if (!noCtl(u.username) || !noCtl(u.password)) return 'Invalid control characters in upstream credentials';
        return null;
    }

    // State of the root config watcher: pending (trigger file present) and the last result
    // ("running" | "ok" | "error") with its epoch-seconds timestamp.
    static getApplyStatus() {
        const out = { pending: fs.existsSync(TRIGGER_FILE), state: 'unknown', at: 0 };
        try {
            const [state, at] = fs.readFileSync(STATUS_FILE, 'utf8').trim().split(/\s+/);
            if (['running', 'ok', 'error'].includes(state)) { out.state = state; out.at = parseInt(at, 10) || 0; }
        } catch (e) { /* no apply has happened yet */ }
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
        } catch (e) { return ''; }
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
            '/etc/sasl2/smtpd.conf',
            '/etc/sasl2/sasldb2',
            '/etc/sasldb2'
        ];
    }

    // Size and rate limits (main.cf lines). Postfix applies the per-client limits to everyone
    // except trusted networks (mynetworks).
    static limitsConfig(config) {
        const l = { ...DEFAULT_CONFIG.limits, ...(config.limits || {}) };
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
        const s = { ...DEFAULT_CONFIG.sender, ...(config.sender || {}) };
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
        if (!caCert || !caCert.trim()) {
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
                const detail = (reload.error && reload.error.message) || reload.output || `exit ${reload.status}`;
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

        // 0. Configure Internal Auth (SASL Users)
        if (config.users && config.users.length > 0) {
            // Write smtpd.conf
            const saslConfig = `pwcheck_method: auxprop\nauxprop_plugin: sasldb\nmech_list: PLAIN LOGIN\n`;
            try {
                // Ensure /etc/sasl2 exists
                if (!fs.existsSync('/etc/sasl2')) fs.mkdirSync('/etc/sasl2', { recursive: true });
                fs.writeFileSync('/etc/sasl2/smtpd.conf', saslConfig);

                // Clean up existing sasldb2 to ensure only configured users exist
                const saslDbPaths = ['/etc/sasl2/sasldb2', '/etc/sasldb2'];
                saslDbPaths.forEach(dbPath => {
                    if (fs.existsSync(dbPath)) {
                    try {
                        fs.unlinkSync(dbPath);
                        console.log(`Removed stale SASL DB: ${dbPath}`);
                    } catch (e) {
                        applyError(`Failed to remove stale SASL DB ${dbPath}:`, e);
                    }
                }
            });

            // Small delay to ensure FS sync
            try { execSync('sleep 1'); } catch(e) {}

        } catch (err) {
            applyError("Failed to write smtpd.conf or clean sasldb:", err);
        }

            config.users.forEach(user => {
                if (user.username && user.password) {
                    // No shell involved: password goes via stdin, username/realm as argv
                    // (prevents command injection; this code runs as root via the watcher).
                    const realm = config.general.mailname || process.env.HOSTNAME || 'mail-relay';
                    const result = spawnSync('saslpasswd2', ['-p', '-c', '-u', realm, user.username], {
                        input: user.password,
                        encoding: 'utf8'
                    });
                    if (result.status === 0) {
                        console.log(`Added SASL user: ${user.username}`);
                    } else {
                        applyError(`Failed to set password for ${user.username}:`, result.error ? result.error.message : `exit ${result.status}`);
                        if (result.stderr) console.error(`Stderr: ${result.stderr}`); // detail only
                    }
                }
            });
            // Fix permissions
            // Running as root (via watcher), so we can set correct permissions
            // Note: On Alpine/Cyrus-SASL, sasldb2 is often created in /etc/sasl2/sasldb2
            const saslDbPath = fs.existsSync('/etc/sasl2/sasldb2') ? '/etc/sasl2/sasldb2' : '/etc/sasldb2';
            try {
                fs.chmodSync(saslDbPath, 0o640);
                const chown = spawnSync('chown', ['postfix:postfix', saslDbPath], { encoding: 'utf8' });
                if (chown.status !== 0) throw new Error((chown.stderr || `chown exit ${chown.status}`).trim());
            } catch (err) {
                applyError(`Failed to set permissions on ${saslDbPath}:`, err.message);
            }
        }


        // 1. Generate main.cf
        let mainCf = `# Generated by Mail Relay Knife WebUI\n`;
        // Below the installed Postfix's level (3.11) it warns on every command and reload
        mainCf += `compatibility_level = 3.11\n`;
        mainCf += `queue_directory = /var/spool/postfix\n`;
        mainCf += `command_directory = /usr/sbin\n`;
        mainCf += `daemon_directory = /usr/libexec/postfix\n`;
        mainCf += `data_directory = /var/lib/postfix\n`;
        mainCf += `mail_owner = postfix\n`;
        // Log straight to the container's stdout (requires the 'postlog' service in master.cf)
        mainCf += `maillog_file = /dev/stdout\n`;
        
        // Mailname / Hostname
        const myhostname = config.general.mailname || process.env.HOSTNAME || 'mail-relay';
        mainCf += `myhostname = ${myhostname}\n`;
        mainCf += `myorigin = ${myhostname}\n`;
        
        // Relay Networks - Default to localhost if empty for safety
        const relayNetworks = (config.relay.networks || '').trim() || LOCALHOST_NETWORKS;
        console.log(`Trusted networks (mynetworks): ${relayNetworks}`);
        mainCf += `mynetworks = ${relayNetworks}\n`;
        
        // Relay Domains
        if (config.relay.domains) {
            mainCf += `relay_domains = ${config.relay.domains}\n`;
        } else {
             mainCf += `relay_domains = \n`; 
        }

        // SSL/TLS Configuration (Internal/Incoming)
        mainCf += `smtpd_tls_security_level = may\n`;
        const customCert = path.join(POSTFIX_DIR, 'certs', 'custom_cert.pem');
        const customKey = path.join(POSTFIX_DIR, 'certs', 'custom_key.pem');
        if (config.ssl.cert && config.ssl.key) {
            // Write Custom Certs
            try {
                fs.mkdirSync(path.dirname(customCert), { recursive: true });
                fs.writeFileSync(customCert, config.ssl.cert);
                fs.writeFileSync(customKey, config.ssl.key, { mode: 0o600 });
                fs.chmodSync(customKey, 0o600); // also fix pre-existing files
                mainCf += `smtpd_tls_cert_file = ${customCert}\n`;
                mainCf += `smtpd_tls_key_file = ${customKey}\n`;
            } catch(e) {
                applyError("Failed to write custom certs:", e);
                // Fallback
                mainCf += `smtpd_tls_cert_file = /etc/postfix/certs/cert.pem\n`;
                mainCf += `smtpd_tls_key_file = /etc/postfix/certs/key.pem\n`;
            }
        } else {
            // Default Self-Signed
            mainCf += `smtpd_tls_cert_file = /etc/postfix/certs/cert.pem\n`;
            mainCf += `smtpd_tls_key_file = /etc/postfix/certs/key.pem\n`;
        }

        mainCf += this.limitsConfig(config);
        mainCf += this.senderConfig(config, myhostname);

        // Never offer AUTH over a plaintext connection (587/465 already force TLS in master.cf)
        mainCf += `smtpd_tls_auth_only = ${config.listeners.tlsAuthOnly === false ? 'no' : 'yes'}\n`;

        // Internal SASL Auth (Incoming)
        if (config.users && config.users.length > 0) {
            mainCf += `smtpd_sasl_auth_enable = yes\n`;
            mainCf += `smtpd_sasl_path = smtpd\n`;
            mainCf += `smtpd_sasl_local_domain = ${myhostname}\n`;
            mainCf += `smtpd_sasl_security_options = noanonymous\n`;
            mainCf += `broken_sasl_auth_clients = yes\n`;
            
            // Access Control
            mainCf += `smtpd_relay_restrictions = permit_mynetworks, permit_sasl_authenticated, defer_unauth_destination\n`;
        } else {
            mainCf += `smtpd_relay_restrictions = permit_mynetworks, defer_unauth_destination\n`;
        }


        // Upstream Configuration (Relayhost)
        if (config.upstream.host) {
            mainCf += `relayhost = [${config.upstream.host}]:${config.upstream.port}\n`;
            
            if (config.upstream.auth) {
                mainCf += `smtp_sasl_auth_enable = yes\n`;
                mainCf += `smtp_sasl_password_maps = lmdb:${POSTFIX_DIR}/sasl_passwd\n`;
                mainCf += `smtp_sasl_security_options = noanonymous\n`;
            }

            if (config.upstream.security === 'tls' || config.upstream.security === 'starttls') {
                // smtp_use_tls is deprecated, using smtp_tls_security_level instead
                // encrypt = TLS required but certificate NOT checked; verify = chain + hostname checked
                mainCf += `smtp_tls_security_level = ${config.upstream.verifyCert === false ? 'encrypt' : 'verify'}\n`;
                mainCf += `smtp_tls_CAfile = ${this.writeUpstreamCaBundle(config.upstream.caCert)}\n`;
                if (config.upstream.security === 'tls') {
                    // Implicit TLS ("SMTPS", usually port 465): the TLS handshake starts right
                    // after connecting. Without wrapper mode Postfix waits for a plaintext
                    // banner and the connection hangs/fails.
                    mainCf += `smtp_tls_wrappermode = yes\n`;
                }
            }
        }

        // Basic stuff
        mainCf += `inet_interfaces = all\n`;
        mainCf += `inet_protocols = ipv4\n`;

        // Write main.cf
        try {
            fs.writeFileSync(path.join(POSTFIX_DIR, 'main.cf'), mainCf);
        } catch (err) {
            applyError("Failed to write main.cf (might be permission issue in dev):", err.message);
        }

        // A removed custom certificate must not leave its private key behind (rollback restores it)
        if (!(config.ssl.cert && config.ssl.key)) {
            try {
                for (const file of [customCert, customKey]) fs.rmSync(file, { force: true });
            } catch (e) {
                applyError("Failed to remove the old custom certificate:", e.message);
            }
        }

        // 2. Generate sasl_passwd
        if (config.upstream.host && config.upstream.auth) {
            const saslContent = `[${config.upstream.host}]:${config.upstream.port} ${config.upstream.username}:${config.upstream.password}\n`;
            try {
                const saslPasswd = path.join(POSTFIX_DIR, 'sasl_passwd');
                // Contains the upstream password: readable by root only (Postfix reads maps as root at start-up)
                fs.writeFileSync(saslPasswd, saslContent, { mode: 0o600 });
                fs.chmodSync(saslPasswd, 0o600);
                const postmap = spawnSync('postmap', [`lmdb:${saslPasswd}`], { encoding: 'utf8' });
                if (postmap.status !== 0) {
                    applyError("postmap failed:", (postmap.error && postmap.error.message) || (postmap.stderr || `exit ${postmap.status}`).trim());
                } else if (fs.existsSync(`${saslPasswd}.lmdb`)) {
                    fs.chmodSync(`${saslPasswd}.lmdb`, 0o600);
                }
            } catch (err) {
                applyError("Failed to write sasl_passwd:", err.message);
            }
        }

        // 3. Generate master.cf (Handling ports & Log Level)
        const verbose = (config.general.logLevel === 'debug') ? ' -v' : '';
        
        let masterCf = `# Generated master.cf\n`;
        masterCf += `postlog   unix-dgram n     -       n       -       1       postlogd\n`;
        masterCf += `pickup    fifo  n       -       n       60      1       pickup\n`;
        masterCf += `cleanup   unix  n       -       n       -       0       cleanup\n`;
        masterCf += `qmgr      fifo  n       -       n       300     1       qmgr\n`;
        masterCf += `tlsmgr    unix  -       -       n       1000?   1       tlsmgr\n`;
        masterCf += `rewrite   unix  -       -       n       -       -       trivial-rewrite\n`;
        masterCf += `bounce    unix  -       -       n       -       0       bounce\n`;
        masterCf += `defer     unix  -       -       n       -       0       bounce\n`;
        masterCf += `trace     unix  -       -       n       -       0       bounce\n`;
        masterCf += `verify    unix  -       -       n       -       1       verify\n`;
        masterCf += `flush     unix  n       -       n       1000?   0       flush\n`;
        masterCf += `proxymap  unix  -       -       n       -       -       proxymap\n`;
        masterCf += `proxywrite unix -       -       n       -       1       proxymap\n`;
        masterCf += `smtp      unix  -       -       n       -       -       smtp\n`;
        masterCf += `relay     unix  -       -       n       -       -       smtp\n`;
        masterCf += `showq     unix  n       -       n       -       -       showq\n`;
        masterCf += `error     unix  -       -       n       -       -       error\n`;
        masterCf += `retry     unix  -       -       n       -       -       error\n`;
        masterCf += `discard   unix  -       -       n       -       -       discard\n`;
        masterCf += `local     unix  -       n       n       -       -       local\n`;
        masterCf += `virtual   unix  -       n       n       -       -       virtual\n`;
        masterCf += `lmtp      unix  -       -       n       -       -       lmtp\n`;
        masterCf += `anvil     unix  -       -       n       -       1       anvil\n`;
        masterCf += `scache    unix  -       -       n       -       1       scache\n`;
        
        // Listeners
        if (config.listeners.port25) {
            masterCf += `smtp      inet  n       -       n       -       -       smtpd${verbose}\n`;
        }
        if (config.listeners.port587) {
            masterCf += `submission inet n       -       n       -       -       smtpd${verbose}\n`;
            if (config.users && config.users.length > 0) {
                 masterCf += `  -o smtpd_sasl_auth_enable=yes\n`;
            }
            masterCf += `  -o smtpd_tls_security_level=encrypt\n`;
        }
        if (config.listeners.port465) {
            masterCf += `smtps     inet  n       -       n       -       -       smtpd${verbose}\n`;
            masterCf += `  -o smtpd_tls_wrappermode=yes\n`;
             if (config.users && config.users.length > 0) {
                 masterCf += `  -o smtpd_sasl_auth_enable=yes\n`;
            }
        }
        if (config.listeners.port2525) {
            masterCf += `2525      inet  n       -       n       -       -       smtpd${verbose}\n`;
        }

        try {
            fs.writeFileSync(path.join(POSTFIX_DIR, 'master.cf'), masterCf);
        } catch (err) {
             applyError("Failed to write master.cf:", err.message);
        }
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
