FROM alpine:3

# Build metadata (the running app reads /app/VERSION). The build workflow passes VERSION; local builds
# may pass APP_VERSION. CACHEBUST changes on publishing builds so the OS packages are upgraded again.
ARG CACHEBUST=1
ARG VERSION=unknown
ARG APP_VERSION=${VERSION}
ARG BUILD_COMMIT=
ARG BUILD_DATE=
ENV APP_GIT_COMMIT=${BUILD_COMMIT}

# OCI image metadata
LABEL org.opencontainers.image.title="mail-relay-knife" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${BUILD_COMMIT}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://github.com/lferrarotti74/mail-relay-knife" \
      org.opencontainers.image.description="Lightweight Postfix mail relay with a built-in Web UI" \
      org.opencontainers.image.licenses="MIT"

# Install dependencies & Upgrade system to fix CVEs
RUN echo "CACHEBUST=${CACHEBUST}" >/dev/null && \
    apk -U upgrade --no-cache && \
    apk add --no-cache \
    bash \
    ca-certificates \
    cyrus-sasl \
    cyrus-sasl-crammd5 \
    cyrus-sasl-login \
    libcap \
    nodejs \
    npm \
    openssl \
    postfix \
    rsyslog \
    supervisor && \
    rm -rf /var/cache/apk/*

# Create app directory
WORKDIR /app

# Copy package files (lockfile included for reproducible installs)
COPY src/package.json src/package-lock.json ./

# Install production dependencies only (no install scripts: none of the dependencies needs one)
RUN npm ci --omit=dev --ignore-scripts && \
    # Remove npm to eliminate bundled vulnerabilities (tar, glob, etc.)
    apk del npm && \
    # Remove the wheel copy vendored by setuptools (supervisor depends on setuptools)
    rm -rf /usr/lib/python*/site-packages/setuptools/_vendor/wheel* \
           /var/cache/apk/*

# Copy source code
COPY src/ .
# Application version (single source of truth, shown in the Web UI)
COPY VERSION /app/VERSION

# Copy configurations
COPY supervisord.conf /etc/supervisord.conf
COPY rsyslog.conf /etc/rsyslog.conf
COPY entrypoint.sh /entrypoint.sh

RUN chmod +x /app/config-watcher.sh && \
    mkdir -p /app/config && \
    chmod +x /entrypoint.sh && \
    # Change ownership of app directory to nobody
    chown -R nobody:nobody /app && \
    # Grant capabilities to node and postfix master to bind low ports as non-root
    setcap 'cap_net_bind_service=+ep' /usr/bin/node && \
    setcap 'cap_net_bind_service=+ep' /usr/libexec/postfix/master && \
    # Ensure directories exist
    mkdir -p /var/spool/postfix /var/lib/postfix /etc/postfix/certs /etc/sasl2 /var/log && \
    # Backup default configuration for volume initialization
    cp -r /etc/postfix /etc/postfix.dist && \
    # Create mail log file with correct permissions
    touch /var/log/mail.log && \
    chown postfix:root /var/log/mail.log && \
    chmod 660 /var/log/mail.log

# Expose Ports
# WebUI
EXPOSE 8080
# SMTP
EXPOSE 25
# Submission
EXPOSE 587
# SMTPS
EXPOSE 465
# Alt
EXPOSE 2525

# Data Volume for persistence (Optional but good practice)
VOLUME ["/var/spool/postfix", "/etc/postfix", "/etc/sasl2", "/app/config"]

# Health check: Web UI answers, Postfix master is running and the config watcher is alive.
# The same master process must survive a few seconds: in a restart loop one is usually running
# at any single moment.
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:8080/login.html \
        && master=$(pgrep -o -f '^/usr/libexec/postfix/master') && sleep 4 && kill -0 "$master" \
        && pgrep -f '[c]onfig-watcher.sh' >/dev/null \
        || exit 1

ENTRYPOINT ["/entrypoint.sh"]
