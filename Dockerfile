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
    nodejs \
    npm \
    postfix \
    supervisor \
    rsyslog \
    cyrus-sasl \
    cyrus-sasl-login \
    cyrus-sasl-crammd5 \
    ca-certificates \
    openssl \
    bash \
    py3-pip \
    libcap && \
    rm -rf /var/cache/apk/*

# Create app directory
WORKDIR /app

# Copy package files (lockfile included for reproducible installs)
COPY src/package.json src/package-lock.json ./

# Install production dependencies only
RUN npm ci --omit=dev && \
    # Remove npm to eliminate bundled vulnerabilities (tar, glob, etc.)
    apk del npm && \
    # Upgrade vulnerable python packages (wheel)
    pip install --upgrade wheel --break-system-packages && \
    # Clean up pip and wheel to remove vulnerabilities
    apk del py3-pip && \
    rm -rf /usr/lib/python*/site-packages/pip* \
           /usr/lib/python*/site-packages/wheel* \
           /usr/lib/python*/site-packages/setuptools/_vendor/wheel* \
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

# Health check: Web UI answers, Postfix master is running and the config watcher is alive
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:8080/login.html \
        && postfix status >/dev/null 2>&1 \
        && pgrep -f '[c]onfig-watcher.sh' >/dev/null \
        || exit 1

ENTRYPOINT ["/entrypoint.sh"]
