const fs = require('node:fs');
const path = require('node:path');

/**
 * Creates an executable stand-in for the `postfix` command. Behaviour is controlled by env vars
 * (read when the script runs): FAKE_CHECK_FAIL / FAKE_RELOAD_FAIL = message to print on stderr and
 * exit 1; FAKE_LOG = file that receives one line per invocation ("check" / "reload").
 */
function makeFakePostfix(dir) {
    const bin = path.join(dir, 'fake-postfix');
    fs.writeFileSync(bin, `#!/bin/sh
# usage: fake-postfix -c DIR check|reload
[ -n "$FAKE_LOG" ] && echo "$3" >> "$FAKE_LOG"
case "$3" in
  check)  [ -n "$FAKE_CHECK_FAIL" ]  && { echo "$FAKE_CHECK_FAIL" >&2; exit 1; }; exit 0 ;;
  reload) [ -n "$FAKE_RELOAD_FAIL" ] && { echo "$FAKE_RELOAD_FAIL" >&2; exit 1; }; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
    return bin;
}

module.exports = { makeFakePostfix };
