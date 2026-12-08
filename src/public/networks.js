// Analyses the "trusted networks" list for ranges that are dangerously broad.
// Loaded by the browser (global analyzeNetworks) and by the tests (module.exports).
const isLoopback = (addr, isV6) => (isV6 ? addr === '::1' || addr === '0:0:0:0:0:0:0:1' : addr.startsWith('127.'));

// 'danger', 'warn' or null (narrow enough)
function breadthLevel(prefix, isV6) {
    if (isV6) {
        if (prefix >= 64) return null;
        return prefix <= 32 ? 'danger' : 'warn';
    }
    if (prefix <= 8) return 'danger';
    return prefix <= 16 ? 'warn' : null;
}

function analyzeNetworks(text) {
    const findings = [];
    for (const raw of String(text || '').split(/\s+/).filter(Boolean)) {
        const [addr, prefixStr] = raw.replace(/[[\]]/g, '').split('/');
        const isV6 = addr.includes(':');
        const bits = isV6 ? 128 : 32;
        const prefix = prefixStr === undefined ? bits : Number.parseInt(prefixStr, 10);
        if (!Number.isInteger(prefix) || isLoopback(addr, isV6)) continue; // loopback is always fine
        const level = breadthLevel(prefix, isV6);
        if (level) findings.push({ network: raw, level, hosts: Math.pow(2, bits - prefix) });
    }
    return findings;
}
if (typeof module !== 'undefined') module.exports = { analyzeNetworks };
