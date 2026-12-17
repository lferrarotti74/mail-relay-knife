const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Snapshot } = require('../snapshot');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-snap-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('restore brings back modified/deleted files, removes created ones, keeps the mode', () => {
    const kept = path.join(tmp, 'kept'), gone = path.join(tmp, 'gone'), created = path.join(tmp, 'created');
    fs.writeFileSync(kept, 'original', { mode: 0o600 });
    fs.writeFileSync(gone, 'precious');
    const snap = Snapshot.take([kept, gone, created]);

    fs.writeFileSync(kept, 'changed'); fs.chmodSync(kept, 0o644);
    fs.unlinkSync(gone);
    fs.writeFileSync(created, 'new');

    assert.deepEqual(snap.restore(), []);
    assert.equal(fs.readFileSync(kept, 'utf8'), 'original');
    assert.equal(fs.statSync(kept).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(gone, 'utf8'), 'precious');
    assert.equal(fs.existsSync(created), false);

    const dir = snap.dir;
    snap.discard();
    assert.equal(fs.existsSync(dir), false, 'discard removes the private copy');
});

test('the private copy directory is not world accessible', () => {
    const snap = Snapshot.take([]);
    assert.equal(fs.statSync(snap.dir).mode & 0o077, 0);
    snap.discard();
});

test('never deletes a directory, and reports files it cannot restore', () => {
    const dirAsFile = path.join(tmp, 'a-directory');
    fs.mkdirSync(dirAsFile);
    const snap = Snapshot.take([dirAsFile]);
    assert.deepEqual(snap.restore(), []);
    assert.ok(fs.statSync(dirAsFile).isDirectory());
    snap.discard();
});

test('restore reports the paths it could not restore and still restores the others', () => {
    const blocked = path.join(tmp, 'blocked'), fine = path.join(tmp, 'fine');
    fs.writeFileSync(blocked, 'was a file');
    fs.writeFileSync(fine, 'original');
    const snap = Snapshot.take([blocked, fine]);

    // A directory in place of the file: copying the saved file over it fails
    fs.unlinkSync(blocked);
    fs.mkdirSync(blocked);
    fs.writeFileSync(fine, 'changed');

    assert.deepEqual(snap.restore(), [blocked]);
    assert.equal(fs.readFileSync(fine, 'utf8'), 'original');
    snap.discard();
});
