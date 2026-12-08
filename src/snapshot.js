const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Point-in-time copy of a set of files, so a failed configuration apply can be rolled back.
 * Files that did not exist at snapshot time are removed again on restore().
 * The copy lives in a private temp directory (0700) and must be dropped with discard().
 */
class Snapshot {
    constructor(dir, entries) {
        this.dir = dir;
        this.entries = entries;
    }

    static take(paths) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrk-snapshot-'));
        const entries = paths.map((p, i) => {
            try {
                const st = fs.statSync(p);
                if (!st.isFile()) return { path: p, existed: false };
                const copy = path.join(dir, String(i));
                fs.copyFileSync(p, copy);
                return { path: p, existed: true, copy, mode: st.mode & 0o7777, uid: st.uid, gid: st.gid };
            } catch (e) {
                return { path: p, existed: false }; // missing or unreadable: nothing to restore
            }
        });
        return new Snapshot(dir, entries);
    }

    /** Restore every file to its snapshot state. Returns the list of paths that could not be restored. */
    restore() {
        const failed = [];
        for (const e of this.entries) {
            try {
                if (e.existed) {
                    fs.copyFileSync(e.copy, e.path);
                    fs.chmodSync(e.path, e.mode);
                    try { fs.chownSync(e.path, e.uid, e.gid); } catch (err) { /* not root: keep current owner */ }
                } else if (fs.existsSync(e.path) && fs.lstatSync(e.path).isFile()) {
                    fs.unlinkSync(e.path);
                }
            } catch (err) {
                failed.push(e.path);
            }
        }
        return failed;
    }

    discard() {
        fs.rmSync(this.dir, { recursive: true, force: true });
    }
}

module.exports = { Snapshot };
