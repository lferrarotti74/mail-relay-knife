#!/bin/bash
# Root-side watcher: applies the Postfix configuration when the Web UI (running as
# 'nobody') touches the trigger file, and reports the outcome in a status file the
# Web UI can read:  "<running|ok|error> <epoch-seconds>"
# Created by entrypoint.sh. Only root can write to RUN_DIR (status, log); the Web UI can only
# write to its trigger subdirectory. The defaults must match postfix-manager.js.
RUN_DIR=/run/mail-relay-knife
TRIGGER="${TRIGGER_FILE:-$RUN_DIR/trigger/config_changed}"
STATUS="${STATUS_FILE:-$RUN_DIR/config_status}"
LOG="${APPLY_LOG_FILE:-$RUN_DIR/config_apply.log}"   # output of the last apply (shown in the Web UI on failure)

report() { echo "$1 $(date +%s)" > "$STATUS.tmp" && chmod 644 "$STATUS.tmp" && mv -f "$STATUS.tmp" "$STATUS"; }

echo "Starting config watcher..."

# Restart ourselves when this script is edited (dev container live-editing); harmless in production.
script_mtime() { stat -c %Y "$0" 2>/dev/null; }
started_mtime=$(script_mtime)

while true; do
    if [[ -n "$started_mtime" ]] && [[ "$(script_mtime)" != "$started_mtime" ]]; then
        echo "Watcher script changed; restarting watcher..."
        exec "$0"
    fi
    if [[ -f "$TRIGGER" ]]; then
        echo "Config change detected. Applying configuration..."
        # Remove the trigger BEFORE applying: a save made while we apply re-triggers
        # a new run instead of being deleted afterwards.
        rm -f "$TRIGGER"
        report running
        node /app/postfix-manager.js --apply > "$LOG" 2>&1
        rc=$?
        chmod 644 "$LOG"
        cat "$LOG"   # keep the output in the container logs
        if [[ "$rc" -eq 0 ]]; then
            report ok
            echo "Configuration applied."
        else
            report error
            echo "Configuration apply FAILED (see messages above)."
        fi
    fi
    sleep 2
done
