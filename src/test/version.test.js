const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { getVersion } = require('../version');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-ver-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const vfile = (content) => { const f = path.join(tmp, 'V' + Math.random().toString(36).slice(2)); fs.writeFileSync(f, content); return f; };

test('version comes from the VERSION file', () => {
    const v = getVersion({ VERSION_FILE: vfile('1.2.3\n') });
    assert.deepEqual(v, { version: '1.2.3', base: '1.2.3', dev: false, commit: '' });
});

test('development mode adds -dev; the commit is reported separately', () => {
    const v = getVersion({ VERSION_FILE: vfile('1.2.3'), DEV_MODE: '1', APP_GIT_COMMIT: 'abcdef1234567' });
    assert.equal(v.version, '1.2.3-dev');
    assert.equal(v.commit, 'abcdef1234567');
    assert.equal(v.dev, true);
    assert.equal(getVersion({ VERSION_FILE: vfile('1.2.3'), DEV_MODE: 'true' }).version, '1.2.3-dev');
});

test('APP_VERSION overrides everything and is shown as given', () => {
    const v = getVersion({ VERSION_FILE: vfile('1.2.3'), DEV_MODE: '1', APP_VERSION: '9.9.9-test' });
    assert.equal(v.version, '9.9.9-test');
    assert.equal(v.dev, true, 'still flagged as a development run');
});

test('invalid APP_VERSION / commit values are ignored (they end up in the UI)', () => {
    const f = vfile('1.2.3');
    assert.equal(getVersion({ VERSION_FILE: f, APP_VERSION: '<script>alert(1)</script>' }).version, '1.2.3');
    assert.equal(getVersion({ VERSION_FILE: f, DEV_MODE: '1', APP_GIT_COMMIT: 'zz; rm' }).commit, '');
});

test('unreadable or malformed VERSION falls back to the bundled file, never crashes', () => {
    const v = getVersion({ VERSION_FILE: vfile('not a version!') });
    assert.match(v.version, /^\d+\.\d+\.\d+/, 'uses the repository VERSION file');
    assert.equal(getVersion({ VERSION_FILE: path.join(tmp, 'missing') }).version, v.version);
});

test('VERSION and the files that repeat it agree', () => {
    const root = path.join(__dirname, '..', '..');
    const version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
    assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, 'VERSION must be semver');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8'));
    assert.equal(pkg.version, version, 'run scripts/bump-version.sh to sync package.json');
    assert.equal(lock.version, version);
    assert.equal(lock.packages[''].version, version);
    const env = fs.readFileSync(path.join(root, 'env', 'version.env'), 'utf8');
    assert.ok(env.split(/\r?\n/).includes(`APP_VERSION=${version}`), 'env/version.env tags the image');
    const sonar = fs.readFileSync(path.join(root, 'sonar-project.properties'), 'utf8');
    assert.ok(sonar.split(/\r?\n/).includes(`sonar.projectVersion=${version}`), 'run scripts/bump-version.sh');
});

test('no readable VERSION file anywhere: "unknown"', (t) => {
    t.mock.method(fs, 'readFileSync', () => { throw new Error('ENOENT'); });
    assert.equal(getVersion({ APP_GIT_COMMIT: 'not-a-commit' }).version, 'unknown');
});
