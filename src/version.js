// Single source of truth for the application version: the VERSION file in the repository root
// (copied to /app/VERSION in the image). APP_VERSION overrides it; DEV_MODE marks a development
// run (Dev Container), which adds "-dev" (the commit is returned separately) unless APP_VERSION already gives the exact value.
const fs = require('node:fs');
const path = require('node:path');

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

function readVersionFile(env) {
    const candidates = [env.VERSION_FILE, path.join(__dirname, 'VERSION'), path.join(__dirname, '..', 'VERSION')].filter(Boolean);
    for (const f of candidates) {
        try {
            const v = fs.readFileSync(f, 'utf8').trim();
            if (VERSION_RE.test(v)) return v;
        } catch (e) { /* try the next location */ }
    }
    return null;
}

function getVersion(env = process.env) {
    const dev = /^(1|true|yes|on)$/i.test(env.DEV_MODE || '');
    const commit = /^[0-9a-f]{4,40}$/i.test(env.APP_GIT_COMMIT || '') ? env.APP_GIT_COMMIT : '';
    let base = readVersionFile(env) || 'unknown';
    let version;
    if (env.APP_VERSION && VERSION_RE.test(env.APP_VERSION)) {
        version = env.APP_VERSION; // explicit override, shown as given
        base = version;
    } else {
        if (env.APP_VERSION) console.error(`Ignoring invalid APP_VERSION "${String(env.APP_VERSION).slice(0, 40)}"`);
        version = dev ? `${base}-dev` : base; // the commit is reported separately (UI tooltip)
    }
    return { version, base, dev, commit };
}

module.exports = { getVersion, VERSION_RE };
