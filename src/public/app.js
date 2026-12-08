// The server refuses a request that changes something without this header (CSRF protection)
const CHANGE_HEADERS = { 'X-Requested-With': 'mail-relay-knife' };
const JSON_HEADERS = { ...CHANGE_HEADERS, 'Content-Type': 'application/json' };

document.addEventListener('DOMContentLoaded', loadConfig);

document.getElementById('upstreamAuth').addEventListener('change', function() {
    document.getElementById('authFields').style.display = this.checked ? 'block' : 'none';
});

function updateVerifyVisibility() {
    const show = document.getElementById('upstreamSecurity').value !== 'none';
    document.getElementById('verifyCertGroup').style.display = show ? '' : 'none';
    document.getElementById('verifyCertHelp').style.display = show ? '' : 'none';
    document.getElementById('upstreamCaGroup').style.display = show ? '' : 'none';
}
document.getElementById('upstreamSecurity').addEventListener('change', updateVerifyVisibility);

// Floating "go to top / bottom" buttons; each one is hidden when it would have no effect.
function updateScrollButtons() {
    const y = window.scrollY;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    document.getElementById('scrollTopBtn').classList.toggle('hidden', y < 100);
    document.getElementById('scrollBottomBtn').classList.toggle('hidden', max - y < 100);
}
document.getElementById('scrollTopBtn').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
document.getElementById('scrollBottomBtn').addEventListener('click', () =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }));
window.addEventListener('scroll', updateScrollButtons, { passive: true });
window.addEventListener('resize', updateScrollButtons);
document.addEventListener('DOMContentLoaded', updateScrollButtons);
// Content height changes after the config loads / banners appear.
new ResizeObserver(updateScrollButtons).observe(document.body);

// Summarise the pasted upstream CA certificate(s) next to the field label.
async function inspectUpstreamCa() {
    const info = document.getElementById('upstreamCaInfo');
    const ca = document.getElementById('upstreamCa').value.trim();
    info.style.color = '#555';
    document.getElementById('caRemoveBtn').style.display = ca ? '' : 'none';
    if (!ca) { info.textContent = ''; return; }
    try {
        const res = await fetch('/api/upstream-ca/inspect', {
            method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ca })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'invalid');
        info.textContent = '- ' + data.certs.map(c =>
            `${c.commonName} (${c.daysLeft < 0 ? 'EXPIRED' : 'valid ' + c.daysLeft + ' days'})`).join('; ');
        if (data.certs.some(c => c.daysLeft < 0)) info.style.color = '#721c24';
    } catch (err) {
        info.textContent = '- ' + err.message;
        info.style.color = '#721c24';
    }
}
document.getElementById('upstreamCa').addEventListener('input', () => {
    document.getElementById('caRemoveNote').textContent = '';
    void inspectUpstreamCa();
});

let savedCa = ''; // custom upstream CA as stored on the server
document.getElementById('caRemoveBtn').addEventListener('click', () => {
    if (!confirm('Remove the custom upstream CA?\n\nAfter you save, only the public CAs are trusted. ' +
        'If your upstream needs this CA and verification is on, delivery to it will fail.')) return;
    const field = document.getElementById('upstreamCa');
    field.value = '';
    field.closest('.form-group').querySelector('.file-msg').textContent = '';
    document.getElementById('caRemoveNote').textContent = savedCa.trim()
        ? 'Removed from the form. Save to apply, or reload the page to undo.'
        : 'Field cleared.';
    void inspectUpstreamCa();
});

// Whole number from an <input type=number>; NaN (empty/invalid) makes the server refuse the save.
function intField(id) {
    const v = document.getElementById(id).value.trim();
    return /^\d+$/.test(v) ? Number.parseInt(v, 10) : Number.NaN;
}

// Show the running version (footer) and a DEV badge for development builds.
async function loadVersion() {
    try {
        const res = await fetch('/api/version');
        if (!res.ok) return;
        const v = await res.json();
        const el = document.getElementById('appVersion');
        el.textContent = 'v' + v.version.replace(/^v/, '');
        if (v.commit) el.title = 'commit ' + v.commit;
        if (v.dev) document.getElementById('devBadge').style.display = 'inline-block';
    } catch { /* the footer is cosmetic */ }
}
document.addEventListener('DOMContentLoaded', loadVersion);

async function logout() {
    try {
        await fetch('/api/logout', { method: 'POST', headers: CHANGE_HEADERS });
        window.location.href = '/login.html';
    } catch (err) {
        console.error('Logout failed', err);
        window.location.href = '/login.html';
    }
}

// Expose functions to global scope for HTML onclick handlers
window.logout = logout;
window.togglePassword = togglePassword;
window.saveConfig = saveConfig;
window.addUserRow = addUserRow;

async function loadConfig() {
    try {
        const res = await fetch('/api/config');
        if (res.status === 401) {
            window.location.href = '/login.html';
            return;
        }
        const config = await res.json();
        
        // General
        document.getElementById('mailname').value = config.general?.mailname || 'mail-relay';
        document.getElementById('logLevel').value = config.general?.logLevel || 'info';

        // Upstream
        document.getElementById('upstreamHost').value = config.upstream.host;
        document.getElementById('upstreamPort').value = config.upstream.port;
        document.getElementById('upstreamSecurity').value = config.upstream.security;
        document.getElementById('upstreamVerify').checked = config.upstream.verifyCert !== false;
        savedCa = config.upstream.caCert || '';
        document.getElementById('upstreamCa').value = savedCa;
        void inspectUpstreamCa();
        updateVerifyVisibility();
        document.getElementById('tlsAuthOnly').checked = config.listeners.tlsAuthOnly !== false;
        document.getElementById('upstreamAuth').checked = config.upstream.auth;
        document.getElementById('upstreamUser').value = config.upstream.username;
        setSecretField(document.getElementById('upstreamPass'), !!config.upstream.passwordSet);
        
        if(config.upstream.auth) {
            document.getElementById('authFields').style.display = 'block';
        }

        // Listeners
        document.getElementById('port25').checked = config.listeners.port25;
        document.getElementById('port587').checked = config.listeners.port587;
        document.getElementById('port465').checked = config.listeners.port465;
        document.getElementById('port2525').checked = config.listeners.port2525;

        // Relay
        document.getElementById('relayNetworks').value = config.relay.networks;
        updateNetworksWarning();
        void loadApplyInfo();
        document.getElementById('relayDomains').value = config.relay.domains;
        const lim = config.limits || {}, snd = config.sender || {};
        document.getElementById('limMessageSizeMB').value = lim.messageSizeMB;
        document.getElementById('limMessageRate').value = lim.clientMessageRate;
        document.getElementById('limConnRate').value = lim.clientConnectionRate;
        document.getElementById('limConnCount').value = lim.clientConnectionCount;
        document.getElementById('limRcptRate').value = lim.clientRecipientRate;
        document.getElementById('limRcptLimit').value = lim.recipientLimit;
        document.getElementById('senderEnforce').checked = !!snd.enforceLogin;
        document.getElementById('senderShared').value = snd.sharedSenders || '';
        document.getElementById('senderDomains').value = snd.allowedDomains || '';

        // SSL
        document.getElementById('sslCert').value = config.ssl?.cert || '';
        savedCert = config.ssl?.cert || '';
        updateCertCopy();
        setSecretField(document.getElementById('sslKey'), !!config.ssl?.keySet);
        void inspectCert(true);
        void updateCertBanner();

        // Users
        const usersList = document.getElementById('usersList');
        usersList.innerHTML = '';
        if (config.users && Array.isArray(config.users)) {
            config.users.forEach(u => {
                addUserRow(u.username, '', !!u.passwordSet);
            });
        }

    } catch (err) {
        console.error('Failed to load config', err);
    }
}

function addUserRow(username = '', password = '', keep = false) {
    const div = document.createElement('div');
    div.className = 'form-group checkbox-group';
    div.style.alignItems = 'center'; // Changed from flex-start for better vertical alignment
    // Static markup only: user-supplied values are assigned via the DOM below
    // (never interpolated into HTML) to avoid HTML/attribute injection (XSS).
    div.innerHTML = `
        <input type="text" placeholder="Username or Email" class="user-name" style="flex:1;">
        <div style="position: relative; flex: 1; display: flex;">
            <input type="password" placeholder="Password" class="user-pass" style="width: 100%; padding-right: 35px;">
            <span onclick="togglePassword(this)" style="position: absolute; right: 8px; top: 50%; transform: translateY(-50%); cursor: pointer; user-select: none;">👁️</span>
        </div>
        <button type="button" class="small user-generate" title="Generate a random password">Generate</button>
        <button type="button" class="small user-copy" style="display: none;">Copy</button>
        <button type="button" onclick="this.parentElement.remove()" style="background: #dc3545; padding: 8px 12px; margin-left: 5px;" title="Remove User">X</button>
        <div class="help-text user-note" style="display: none;"></div>
    `;
    div.style.flexWrap = 'wrap';
    setupPasswordTools(div);
    div.querySelector('.user-name').value = username;
    div.querySelector('.user-pass').value = password;
    setSecretField(div.querySelector('.user-pass'), keep);
    document.getElementById('usersList').appendChild(div);
}

function togglePassword(icon) {
    const input = icon.previousElementSibling;
    if (input.type === 'password') {
        input.type = 'text';
        icon.textContent = '🔒'; // Change icon to indicate "Hide"
    } else {
        input.type = 'password';
        icon.textContent = '👁️';
    }
}

// "Copy" is offered only for a password generated here; editing it by hand makes it the user's own.
function setupPasswordTools(row) {
    const input = row.querySelector('.user-pass');
    const copy = row.querySelector('.user-copy');
    const note = row.querySelector('.user-note');

    row.querySelector('.user-generate').addEventListener('click', () => {
        input.value = generatePassword();
        copy.style.display = '';
        note.textContent = 'New password generated. Copy it before saving: it cannot be shown again afterwards.';
        note.style.display = '';
    });
    input.addEventListener('input', () => hidePasswordCopy(row));
    copy.addEventListener('click', async () => {
        if (await copyText(input.value)) return flashCopied(copy);
        // A masked field cannot be copied from, so reveal it for a manual copy
        if (input.type === 'password') togglePassword(input.nextElementSibling);
        input.select();
        note.textContent = 'The browser blocked copying. The password is selected: press Ctrl+C (Cmd+C on Mac).';
        note.style.display = '';
    });
}

function hidePasswordCopy(row) {
    row.querySelector('.user-copy').style.display = 'none';
    row.querySelector('.user-note').style.display = 'none';
}

function flashCopied(button) {
    button.dataset.label = button.dataset.label || button.textContent;
    button.textContent = 'Copied \u2713';
    clearTimeout(button.copiedTimer);
    button.copiedTimer = setTimeout(() => { button.textContent = button.dataset.label; delete button.dataset.label; }, 2000);
}

// The certificate button copies what is in the field, or the certificate in use when the field is empty.
let savedCert = '';   // custom certificate as stored on the server
let certInUse = '';   // certificate Postfix uses (custom or default), from /api/ssl/status
function certToCopy() {
    const field = document.getElementById('sslCert').value.trim();
    return certificateBlocks(field || certInUse);
}

// "Remove" covers the pair: the relay cannot use a certificate without its key, or the reverse.
function updateCertRemove() {
    const key = document.getElementById('sslKey');
    const present = !!(document.getElementById('sslCert').value.trim() || key.value.trim() || key.dataset.keep === '1');
    const note = document.getElementById('certRemoveNote').textContent;
    document.getElementById('certRemoveBtn').style.display = present ? '' : 'none';
    document.getElementById('certRemoveRow').style.display = present || note ? 'flex' : 'none';
}

function removeCertificate() {
    if (!confirm('Remove the certificate and private key?\n\nAfter you save, the relay uses its default self-signed certificate again. ' +
        'Clients that trust your own CA will reject it.')) return;
    const cert = document.getElementById('sslCert');
    cert.value = '';
    setSecretField(document.getElementById('sslKey'), false); // also forget the stored key
    document.querySelectorAll('#sslSection .file-msg').forEach(m => { m.textContent = ''; });
    document.getElementById('genStatus').textContent = '';
    document.getElementById('certRemoveNote').textContent = savedCert.trim()
        ? 'Removed from the form. Save to go back to the default certificate, or reload the page to undo.'
        : 'Fields cleared.';
    void inspectCert(false);
    updateCertCopy();
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('certRemoveBtn').addEventListener('click', removeCertificate);
    for (const id of ['sslCert', 'sslKey']) {
        document.getElementById(id).addEventListener('input', () => {
            document.getElementById('certRemoveNote').textContent = '';
            updateCertRemove();
        });
    }
});

function updateCertCopy() {
    updateCertRemove(); // both depend on what is in the certificate fields
    const field = document.getElementById('sslCert').value.trim();
    const button = document.getElementById('certCopyBtn');
    const label = field ? 'Copy certificate' : 'Copy certificate in use';
    clearTimeout(button.copiedTimer);
    delete button.dataset.label;
    button.textContent = label;
    document.getElementById('certCopyFallback').style.display = 'none';
    document.getElementById('certCopyRow').style.display = certToCopy() ? 'flex' : 'none';
    const unsaved = field !== savedCert.trim();
    document.getElementById('certCopyNote').textContent =
        field && unsaved ? 'Not applied until you save.' : 'Public certificate only, never the private key.';
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('sslCert').addEventListener('input', updateCertCopy);
    const button = document.getElementById('certCopyBtn');
    button.addEventListener('click', async () => {
        const pem = certToCopy();
        if (await copyText(pem)) return flashCopied(button);
        const fallback = document.getElementById('certCopyFallback');
        fallback.value = pem;
        fallback.style.display = 'block';
        fallback.select();
        document.getElementById('certCopyNote').textContent = 'The browser blocked copying: press Ctrl+C (Cmd+C on Mac).';
    });
});

// "Load from file": read in the browser and put into the field; nothing is applied until Save.
const MAX_PEM_FILE = 90000; // stays under the server's request size limit
function setupFileLoaders() {
    document.querySelectorAll('.load-file').forEach(button => {
        const picker = button.nextElementSibling;
        const field = document.getElementById(button.dataset.target);
        const message = button.parentElement.querySelector('.file-msg');
        const say = (text, failed) => { message.textContent = text; message.style.color = failed ? '#721c24' : ''; };

        button.addEventListener('click', () => picker.click());
        picker.addEventListener('change', async () => {
            const file = picker.files[0];
            if (!file) return;
            try {
                if (file.size > MAX_PEM_FILE) throw new Error('The file is too large to be a PEM certificate or key.');
                const pem = pickPem(await file.text(), button.dataset.kind);
                const current = field.value.trim();
                if (current && current !== pem.trim() && !confirm('This will replace the content of the field. Continue?')) return;
                field.value = pem;
                field.dispatchEvent(new Event('input'));
                // The certificate field already says "Not applied until you save" next to its Copy button
                say(`Loaded ${file.name}.` + (field.id === 'sslCert' ? '' : ' Not applied until you save.'));
            } catch (err) {
                say(err.message, true);
            } finally {
                picker.value = ''; // so the same file can be picked again
            }
        });
    });
}
document.addEventListener('DOMContentLoaded', setupFileLoaders);

async function saveConfig() {
    const btn = document.querySelector('button[onclick="saveConfig()"]');
    const status = document.getElementById('status');
    
    btn.disabled = true;
    btn.textContent = 'Saving...';
    status.style.display = 'none';

    // Collect Users
    const users = [];
    document.querySelectorAll('#usersList > div').forEach(row => {
        const u = row.querySelector('.user-name').value.trim();
        const passEl = row.querySelector('.user-pass');
        const p = passEl.value.trim();
        if (u && p) {
            users.push({ username: u, password: p });
        } else if (u && passEl.dataset.keep === '1') {
            users.push({ username: u, password: '', passwordSet: true }); // keep the stored password
        }
    });

    const config = {
        general: {
            mailname: document.getElementById('mailname').value,
            logLevel: document.getElementById('logLevel').value
        },
        upstream: {
            host: document.getElementById('upstreamHost').value,
            port: Number.parseInt(document.getElementById('upstreamPort').value, 10),
            security: document.getElementById('upstreamSecurity').value,
            verifyCert: document.getElementById('upstreamVerify').checked,
            caCert: document.getElementById('upstreamCa').value.trim(),
            auth: document.getElementById('upstreamAuth').checked,
            username: document.getElementById('upstreamUser').value,
            password: document.getElementById('upstreamPass').value,
            passwordSet: document.getElementById('upstreamPass').dataset.keep === '1'
        },
        listeners: {
            port25: document.getElementById('port25').checked,
            port587: document.getElementById('port587').checked,
            port465: document.getElementById('port465').checked,
            port2525: document.getElementById('port2525').checked,
            tlsAuthOnly: document.getElementById('tlsAuthOnly').checked
        },
        relay: {
            networks: document.getElementById('relayNetworks').value,
            domains: document.getElementById('relayDomains').value
        },
        limits: {
            messageSizeMB: intField('limMessageSizeMB'),
            clientMessageRate: intField('limMessageRate'),
            clientConnectionRate: intField('limConnRate'),
            clientConnectionCount: intField('limConnCount'),
            clientRecipientRate: intField('limRcptRate'),
            recipientLimit: intField('limRcptLimit')
        },
        sender: {
            enforceLogin: document.getElementById('senderEnforce').checked,
            sharedSenders: document.getElementById('senderShared').value.trim(),
            allowedDomains: document.getElementById('senderDomains').value.trim()
        },
        ssl: {
            cert: document.getElementById('sslCert').value,
            key: document.getElementById('sslKey').value,
            keySet: document.getElementById('sslKey').dataset.keep === '1'
        },
        users: users
    };

    try {
        const res = await fetch('/api/config', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify(config)
        });
        
        const data = await res.json();
        
        if (res.ok) {
            savedCert = config.ssl.cert;
            savedCa = config.upstream.caCert;
            document.getElementById('caRemoveNote').textContent = '';
            remaskSecrets();
            document.getElementById('certRemoveNote').textContent = '';
            document.querySelectorAll('.file-msg').forEach(m => { m.textContent = ''; });
            updateCertCopy();
            showStatus(status, 'success', 'Configuration saved. Applying to Postfix...');
            void updateCertBanner();
            await waitForApply(data.savedAt, status);
        } else {
            showStatus(status, 'error', `Error: ${data.message || 'Unknown error'}`);
        }
    } catch (err) {
        showStatus(status, 'error', `Connection failed: ${err.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = 'Save Configuration';
    }
}

async function generateSelfSigned() {
    const certEl = document.getElementById('sslCert');
    const keyEl = document.getElementById('sslKey');
    const out = document.getElementById('genStatus');
    const btn = document.getElementById('genBtn');
    if ((certEl.value.trim() || keyEl.value.trim()) &&
        !confirm('This will replace the certificate and key currently in the fields. Continue?')) return;

    const commonName = document.getElementById('genCn').value.trim() ||
        document.getElementById('mailname').value.trim();
    btn.disabled = true;
    out.textContent = 'Generating...';
    try {
        const res = await fetch('/api/ssl/generate', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({
                commonName,
                altNames: document.getElementById('genSan').value,
                days: Number.parseInt(document.getElementById('genDays').value, 10)
            })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Generation failed');
        certEl.value = data.cert;
        keyEl.value = data.key;
        void inspectCert(false);
        updateCertCopy();
        out.textContent = `Generated (valid until ${data.notAfter}, SHA-256 ${data.fingerprint}). Click "Save Configuration" to apply.`;
    } catch (err) {
        out.textContent = 'Error: ' + err.message;
    } finally {
        btn.disabled = false;
    }
}

// One line about a certificate: common name, extra names, expiry, issuer.
function describeCertificate(c, extra) {
    const expired = c.daysLeft < 0;
    const date = new Date(c.notAfter).toISOString().slice(0, 10);
    const names = extra.length ? ` · Extra: ${extra.join(', ')}` : '';
    const expiry = expired ? `EXPIRED ${date}` : `expires ${date} (${c.daysLeft} days)`;
    const issuer = c.selfSigned ? 'self-signed' : `issuer: ${c.issuer}`;
    return ` — CN: ${c.commonName || '(none)'}${names} · ${expiry} · ${issuer}`;
}

function prefillGenerator(commonName, extra) {
    const cn = document.getElementById('genCn');
    const san = document.getElementById('genSan');
    if (!cn.value && commonName) cn.value = commonName;
    if (!san.value && extra.length) san.value = extra.join(', ');
}

// Show Common Name / extra names / expiry next to the "Certificate (PEM)" label.
// prefill=true also copies the names of a SELF-SIGNED certificate into the empty generator fields,
// which makes renewing it a one-click operation. Not for CA-issued ones: Generate would not renew those.
async function inspectCert(prefill) {
    const info = document.getElementById('certInfo');
    const pem = document.getElementById('sslCert').value.trim();
    if (!pem) { info.textContent = ''; return; }
    try {
        const res = await fetch('/api/ssl/inspect', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ cert: pem })
        });
        if (!res.ok) throw new Error('invalid');
        const c = await res.json();
        const extra = c.altNames.filter(n => n !== c.commonName);
        info.textContent = describeCertificate(c, extra);
        info.style.color = c.daysLeft < 30 ? '#dc3545' : '#555';
        if (prefill && c.selfSigned) prefillGenerator(c.commonName, extra);
    } catch { // not parsable, or the server could not be reached
        info.textContent = ' — not a valid certificate';
        info.style.color = '#dc3545';
    }
}

let certInspectTimer;
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('sslCert').addEventListener('input', () => {
        clearTimeout(certInspectTimer);
        certInspectTimer = setTimeout(() => inspectCert(false), 400);
    });
});

// Warn at the top of the page when the certificate in use expires soon (or already has).
const CERT_WARN_DAYS = 30;
async function updateCertBanner() {
    const banner = document.getElementById('certBanner');
    banner.style.display = 'none';
    try {
        const res = await fetch('/api/ssl/status');
        if (!res.ok) return;
        const c = await res.json();
        certInUse = c.pem || '';
        updateCertCopy();
        if (c.status !== 'ok' || c.daysLeft >= CERT_WARN_DAYS) return;
        const what = c.source === 'default' ? 'The automatically generated default TLS certificate' : `The TLS certificate "${c.commonName}"`;
        const date = new Date(c.notAfter).toISOString().slice(0, 10);
        const expired = c.daysLeft < 0;
        banner.className = expired || c.daysLeft < 7 ? 'danger' : 'warn';
        banner.textContent = expired
            ? `⚠️ ${what} EXPIRED on ${date}. `
            : `⚠️ ${what} expires on ${date} (${c.daysLeft} days left). `;
        const link = document.createElement('a');
        link.href = '#sslSection';
        link.textContent = 'Go to SSL/TLS Certificates (Internal)';
        banner.appendChild(link);
        banner.append(' to generate or paste a new certificate, then save.');
        banner.style.display = 'block';
    } catch { /* banner is best-effort */ }
}

// After a save, poll the watcher status until the configuration is really applied
// (instead of showing "reloading..." forever), then hide the banner after a few seconds.
let statusHideTimer;

const isFinished = (s, savedSec) => !s.pending && (s.state === 'ok' || s.state === 'error') && s.at >= savedSec;

function showApplyResult(s, status) {
    renderApplyInfo(s);
    if (s.state === 'ok') {
        showStatus(status, 'success', '\u2705 Configuration applied successfully.');
        statusHideTimer = setTimeout(() => { status.style.display = 'none'; }, 6000);
    } else {
        showStatus(status, 'error', 'Configuration was saved but applying it FAILED.' +
            (s.detail ? `\nLast error:\n${s.detail}` : '') + '\nSee the container logs (docker logs) for details.');
    }
}

// Current watcher status, or null if the server no longer answers
async function fetchApplyStatus() {
    try {
        const res = await fetch('/api/config/status');
        return res.ok ? await res.json() : null;
    } catch {
        return null;
    }
}

async function waitForApply(savedAt, status) {
    clearTimeout(statusHideTimer);
    const savedSec = Math.floor((savedAt || Date.now()) / 1000);
    const deadline = Date.now() + 30000;
    let lastState = 'unknown';
    while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1000));
        const s = await fetchApplyStatus();
        if (!s) break;
        lastState = s.state;
        if (isFinished(s, savedSec)) {
            showApplyResult(s, status);
            return;
        }
    }
    showStatus(status, 'error', lastState === 'unknown'
        ? 'Configuration saved, but the config watcher never reported a status. It is probably running an outdated script: restart the container (dev container: stop and re-run .devcontainer/start.sh). Check the container logs.'
        : 'Configuration saved, but could not confirm that it was applied. Check the container logs.');
}

// Warn when the trusted-networks list contains very broad ranges.
function updateNetworksWarning() {
    const box = document.getElementById('networksWarning');
    const findings = analyzeNetworks(document.getElementById('relayNetworks').value);
    if (!findings.length) { box.style.display = 'none'; return; }
    const danger = findings.some(f => f.level === 'danger');
    box.style.background = danger ? '#f8d7da' : '#fff3cd';
    box.style.color = danger ? '#721c24' : '#856404';
    box.style.borderColor = danger ? '#f5c6cb' : '#ffeeba';
    const list = findings.map(f => `${f.network} (${f.hosts.toLocaleString('en-US')} addresses)`).join(', ');
    box.textContent = `\u26a0\ufe0f Very broad trusted range: ${list}. Everything in it can relay mail WITHOUT authentication. ` +
        'With Docker networking, clients from the internet can appear as private addresses, which can turn this relay into an open relay. ' +
        'Prefer narrow ranges (e.g. /24) or leave the list empty and use Internal Users (SASL).';
    box.style.display = 'block';
}
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('relayNetworks').addEventListener('input', updateNetworksWarning);
});

// Show a banner message and make sure it is actually visible (scroll it into view if needed).
function showStatus(status, cls, text) {
    status.className = cls;
    status.textContent = text;
    status.style.display = 'block';
    status.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Persistent "last apply" line under the Save button (also shown after a page load).
function renderApplyInfo(s) {
    const el = document.getElementById('applyInfo');
    if (!s || (s.state !== 'ok' && s.state !== 'error')) { el.textContent = ''; return; }
    const when = new Date(s.at * 1000).toLocaleString();
    if (s.state === 'ok') {
        el.style.color = '#666';
        el.textContent = `Last apply: OK (${when})`;
    } else {
        el.style.color = '#721c24';
        el.textContent = `Last apply FAILED (${when})` + (s.detail ? `:\n${s.detail}` : '');
    }
}
async function loadApplyInfo() {
    try {
        const res = await fetch('/api/config/status');
        if (res.ok) renderApplyInfo(await res.json());
    } catch { /* informational only */ }
}

// Stored secrets are write-only: the server never sends them back. A field marked "keep"
// is shown empty with a hint; leaving it empty on save keeps the stored value.
function setSecretField(el, isSet) {
    el.value = '';
    el.dataset.keep = isSet ? '1' : '';
    if (el.id === 'sslKey') {
        el.placeholder = isSet ? '(private key stored on the server \u2013 leave empty to keep it, or paste a new one)'
                               : '-----BEGIN PRIVATE KEY----- ... -----END PRIVATE KEY-----';
    } else {
        el.placeholder = isSet ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (saved \u2013 leave empty to keep)' : 'Password';
    }
}

// After a successful save, clear the secret inputs again (they are now stored server-side).
function remaskSecrets() {
    const mask = (el) => { if (el.value || el.dataset.keep === '1') setSecretField(el, true); };
    mask(document.getElementById('upstreamPass'));
    mask(document.getElementById('sslKey'));
    document.querySelectorAll('#usersList .user-pass').forEach(mask);
    document.querySelectorAll('#usersList > div').forEach(hidePasswordCopy);
}
