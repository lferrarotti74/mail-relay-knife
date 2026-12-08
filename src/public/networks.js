// Analyses the "trusted networks" list for ranges that are dangerously broad.
// Loaded by the browser (global analyzeNetworks) and by the tests (module.exports).
function analyzeNetworks(text) {
    const findings = [];
    for (const raw of String(text || '').split(/\s+/).filter(Boolean)) {
        const token = raw.replace(/[\[\]]/g, '');
        const [addr, prefixStr] = token.split('/');
        const isV6 = addr.includes(':');
        const bits = isV6 ? 128 : 32;
        const prefix = prefixStr === undefined ? bits : parseInt(prefixStr, 10);
        if (!Number.isInteger(prefix)) continue;
        if (!isV6 && /^127\./.test(addr)) continue; // loopback is always fine
        if (isV6 && (addr === '::1' || addr === '0:0:0:0:0:0:0:1')) continue;
        const hosts = Math.pow(2, bits - prefix);
        let level = null;
        if (!isV6 && prefix <= 8) level = 'danger';
        else if (!isV6 && prefix <= 16) level = 'warn';
        else if (isV6 && prefix < 64) level = prefix <= 32 ? 'danger' : 'warn';
        if (level) findings.push({ network: raw, level, hosts });
    }
    return findings;
}
if (typeof module !== 'undefined') module.exports = { analyzeNetworks };
