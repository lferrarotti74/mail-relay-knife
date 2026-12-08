const fs = require('node:fs');

/**
 * Read a setting from the environment, supporting the Docker-secrets convention:
 * if NAME_FILE is set, the value is read from that file (trailing newline removed) and
 * takes precedence over NAME. Returns undefined when neither is set.
 * An unreadable *_FILE is reported on stderr and ignored (falls back to NAME).
 */
function envOrFile(name, env = process.env) {
    const file = env[`${name}_FILE`];
    if (file) {
        try {
            return fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
        } catch (e) {
            console.error(`Cannot read ${name}_FILE (${file}): ${e.message}`);
        }
    }
    return env[name];
}

module.exports = { envOrFile };
