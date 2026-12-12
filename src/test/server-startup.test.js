// Starting the Web UI as its own process: startup warnings and listening.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

test('without secrets it warns, then listens', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-start-'));
    // Exit normally on SIGTERM, so the coverage of this process is written
    fs.writeFileSync(path.join(tmp, 'exit.js'), "process.on('SIGTERM', () => process.exit(0));\n");
    const env = { ...process.env, PORT: '0', CONFIG_FILE: path.join(tmp, 'config.json') };
    for (const k of ['WEBUI_PASSWORD', 'WEBUI_PASSWORD_FILE', 'JWT_SECRET', 'JWT_SECRET_FILE']) delete env[k];

    const child = spawn(process.execPath, ['--require', path.join(tmp, 'exit.js'), path.join(__dirname, '..', 'server.js')], { env });
    let output = '';
    const listening = new Promise((resolve, reject) => {
        const collect = (chunk) => { output += chunk; if (/listening on port/.test(output)) resolve(); };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        child.on('exit', () => reject(new Error(`exited early: ${output}`)));
    });
    try {
        await listening;
        assert.match(output, /JWT_SECRET is not set/);
        assert.match(output, /WEBUI_PASSWORD is set to default/);
    } finally {
        const closed = new Promise(resolve => child.on('close', resolve));
        child.kill('SIGTERM');
        await closed;
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
