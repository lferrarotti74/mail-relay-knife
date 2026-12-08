# Development image: same runtime stack as the production Dockerfile
# (Alpine + Postfix + SASL + Node) PLUS dev tooling (npm, git, shellcheck).
# The source is NOT copied in: the workspace is bind-mounted by VS Code.
FROM alpine:3

RUN apk -U upgrade --no-cache && \
    apk add --no-cache \
      bash \
      ca-certificates \
      curl \
      cyrus-sasl \
      cyrus-sasl-crammd5 \
      cyrus-sasl-login \
      git \
      jq \
      libcap \
      libstdc++ \
      nodejs \
      npm \
      openssh-client \
      openssl \
      postfix \
      procps \
      shellcheck \
      supervisor && \
    # Mirror the production image setup (see ../Dockerfile)
    mkdir -p /app/config /var/spool/postfix /var/lib/postfix /etc/postfix/certs /etc/sasl2 /var/log && \
    setcap 'cap_net_bind_service=+ep' /usr/bin/node && \
    setcap 'cap_net_bind_service=+ep' /usr/libexec/postfix/master && \
    cp -r /etc/postfix /etc/postfix.dist && \
    touch /var/log/mail.log && chown postfix:root /var/log/mail.log && chmod 660 /var/log/mail.log

WORKDIR /workspace
