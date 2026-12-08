const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeNetworks } = require('../public/networks');

const levels = (s) => analyzeNetworks(s).map(f => `${f.network}:${f.level}`);

test('empty and localhost-only lists produce no warning', () => {
    assert.deepEqual(analyzeNetworks(''), []);
    assert.deepEqual(analyzeNetworks(undefined), []);
    assert.deepEqual(analyzeNetworks('127.0.0.0/8 [::1]/128'), []);
});

test('narrow ranges and single hosts are fine', () => {
    assert.deepEqual(analyzeNetworks('192.168.1.0/24 10.1.2.3 10.1.2.3/32 172.20.5.0/28 [fd00::1]/128 [2001:db8::]/64'), []);
});

test('very broad IPv4 ranges are flagged', () => {
    assert.deepEqual(levels('10.0.0.0/8'), ['10.0.0.0/8:danger']);
    assert.deepEqual(levels('172.16.0.0/12'), ['172.16.0.0/12:warn']);
    assert.deepEqual(levels('192.168.0.0/16'), ['192.168.0.0/16:warn']);
    assert.deepEqual(levels('0.0.0.0/0'), ['0.0.0.0/0:danger']);
    assert.equal(analyzeNetworks('10.0.0.0/8')[0].hosts, 16777216);
});

test('only the broad entries of a mixed list are reported (old default list)', () => {
    assert.deepEqual(levels('127.0.0.0/8 [::1]/128 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 192.168.1.0/24'),
        ['10.0.0.0/8:danger', '172.16.0.0/12:warn', '192.168.0.0/16:warn']);
});

test('broad IPv6 prefixes are flagged', () => {
    assert.deepEqual(levels('[fd00::]/8'), ['[fd00::]/8:danger']);
    assert.deepEqual(levels('[fd00::]/48'), ['[fd00::]/48:warn']);
});

test('garbage tokens do not throw', () => {
    assert.deepEqual(analyzeNetworks('abc 1.2.3.4/x'), []);
});
