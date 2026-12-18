#!/bin/sh

# Restore default Postfix config if missing (for bind mounts)
if [ ! -f /etc/postfix/postfix-files ]; then
    echo "Initializing /etc/postfix from defaults..."
    cp -rn /etc/postfix.dist/* /etc/postfix/
fi

# A newer base image can give the postfix account another UID than the one that owns the queue on
# an existing volume (postfix was 100 up to 0.6.8, 101 since): Postfix then restarts in a loop.
# Hand the queue back to the current accounts, before anything runs `postfix check`.
spool=/var/spool/postfix
for q in active bounce corrupt defer deferred flush hold incoming private public saved trace; do
    [ -d "$spool/$q" ] && find "$spool/$q" ! -user postfix -exec chown -h postfix {} +
done
# Files in maildrop keep their owner: it is the user who submitted the message
[ -d "$spool/maildrop" ] && chown postfix:postdrop "$spool/maildrop"
[ -d "$spool/public" ] && chgrp postdrop "$spool/public"
[ -d "$spool/pid" ] && chown root:postfix "$spool/pid"

# Ensure config directory has correct permissions (critical for bind mounts)
chown -R nobody:nobody /app/config

# Runtime files of the config watcher: the Web UI (nobody) may only create the trigger file
mkdir -p /run/mail-relay-knife/trigger
chmod 755 /run/mail-relay-knife /run/mail-relay-knife/trigger
chown root:root /run/mail-relay-knife
chown nobody:nobody /run/mail-relay-knife/trigger

# Generate Self-Signed Certs if missing
if [ ! -f /etc/postfix/certs/cert.pem ]; then
    echo "Generating Self-Signed Certs..."
    mkdir -p /etc/postfix/certs
    # Clients check the SAN, not the CN. MAILNAME is added only if it looks like a hostname.
    san="DNS:mail-relay,DNS:localhost,IP:127.0.0.1"
    case "${MAILNAME:-}" in
        ''|mail-relay|localhost|*[!A-Za-z0-9.-]*|[.-]*|*[.-]) ;;
        *[A-Za-z]*) san="DNS:$MAILNAME,$san" ;;
        *) ;; # digits and dots only: not a hostname
    esac
    # openssl is installed at build time (see Dockerfile); no network access needed here
    openssl req -new -newkey rsa:2048 -days 365 -nodes -x509 \
        -addext "subjectAltName=$san" \
        -keyout /etc/postfix/certs/key.pem \
        -out /etc/postfix/certs/cert.pem \
        -subj "/C=US/ST=Denial/L=Springfield/O=Dis/CN=mail-relay"
    chmod 600 /etc/postfix/certs/key.pem
    chmod 644 /etc/postfix/certs/cert.pem
fi

# Ensure correct permissions on certs (fix for existing bind-mounted files)
if [ -f /etc/postfix/certs/key.pem ]; then chmod 600 /etc/postfix/certs/key.pem; fi
if [ -f /etc/postfix/certs/cert.pem ]; then chmod 644 /etc/postfix/certs/cert.pem; fi

# Apply Initial Configuration (Generate main.cf/master.cf from defaults/env)
echo "Applying initial Postfix configuration..."
SKIP_RELOAD=1 node /app/postfix-manager.js --apply

# Ensure Postfix spool directories exist (critical for bind mounts)
/usr/sbin/postfix check

# Initialize aliases
newaliases

# Start Supervisor
exec /usr/bin/supervisord -c "${SUPERVISORD_CONF:-/etc/supervisord.conf}"
