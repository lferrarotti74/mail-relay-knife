# Security Policy

## Supported Versions

Only the latest released version (and the `main` branch) receives security fixes.

| Version | Supported |
|---------|-----------|
| latest release | ✅ |
| older releases | ❌ |

## Reporting a Vulnerability

**Please do not open a public issue for security problems.**

Use GitHub's private reporting: **Security → Advisories → "Report a vulnerability"** on this
repository. Include:

- a description of the issue and its impact,
- steps to reproduce (config, image tag, commands),
- any suggested fix.

You can expect an acknowledgement within a few days. Fixes are released as a patch version
and credited in the release notes unless you prefer to stay anonymous.

## Securing a Deployment

This project is a mail relay: a misconfiguration can turn it into an **open relay** used for spam, and its
Web UI can change every relay credential. Publish only what someone really needs to reach.

### Ports: what to publish

| Port | Service | On by default | Publish it when |
|------|---------|---------------|-----------------|
| 8080 | Web UI, **plain HTTP** | yes | you administer from the host itself: bind it to `127.0.0.1` |
| 25   | SMTP, STARTTLS optional; login only after STARTTLS | yes | devices or servers can only use port 25 |
| 587  | Submission, STARTTLS required | yes | normal choice for applications and users |
| 465  | SMTPS, TLS from the start | no | a client needs implicit TLS |
| 2525 | Same as 25, alternative port | no | port 25 is blocked on the way |

Leave a port out of `ports:` if you do not use it, and untick its listener in the Web UI.

On ports 25, 587, 465 and 2525, mail to *other* destinations needs a trusted network or a login. Note that
**without any login** a client can still send mail to the domains in `RELAY_DOMAINS` and to local addresses
of the relay itself (for example `root@<MAILNAME>`). Port 587 requires STARTTLS before it accepts mail.

### How Docker publishes ports

- `"8080:8080"` listens on **all** host addresses, IPv4 and IPv6, including public ones.
- `"127.0.0.1:8080:8080"` is reachable only from the Docker host. **Docker Engine older than 28.0.0** still
  lets machines on the same network segment reach localhost-published ports, so upgrade
  (`docker version`).
- `"192.168.1.10:587:587"` listens on that host address only.
- **Published ports bypass `ufw`**: Docker diverts the traffic before ufw's rules apply. Do not rely on ufw
  to protect them. Bind to a specific address, or filter in a firewall in front of the host.
- **Not publishing is not isolation between containers:** every container on the same Docker network can
  reach all ports, including the Web UI. Share that network only with containers you trust.

See Docker's [port publishing](https://docs.docker.com/engine/network/port-publishing/) and
[firewall](https://docs.docker.com/engine/network/packet-filtering-firewalls/) pages.

### Examples

**A. Only this machine** (testing):

```yaml
ports:
  - "127.0.0.1:8080:8080"
  - "127.0.0.1:587:587"
```

**B. Mail from the LAN, administration from the host** (replace `192.168.1.10` with the host's LAN address):

```yaml
ports:
  - "127.0.0.1:8080:8080"
  - "192.168.1.10:25:25"
  - "192.168.1.10:587:587"
```

**C. Only other containers use the relay** (nothing but the Web UI is published):

```yaml
services:
  mail-relay:
    ports:
      - "127.0.0.1:8080:8080"
    networks: [mail]
  app:
    networks: [mail]      # sends to mail-relay:587 with a SASL user
networks:
  mail:
```

**D. External senders, private Web UI:**

```yaml
ports:
  - "127.0.0.1:8080:8080"
  - "587:587"             # add "465:465" only if a client needs it
```

Before using D, go through *Mail from outside* below.

### The Web UI

- **Do not publish port 8080 to the internet.** It has one shared password, no MFA and no HTTPS of its own,
  so on a network the password travels unencrypted.
- **From another machine, use a tunnel or a VPN.** With SSH, keep the `127.0.0.1` binding, run
  `ssh -L 8080:127.0.0.1:8080 user@relay-host` and open <http://localhost:8080>.
- **If it must be reachable by name, use an HTTPS reverse proxy** with its own access control (VPN,
  address allow list or an authentication layer), set `COOKIE_SECURE=true`, and do not also publish 8080
  on a public address. Set `COOKIE_SECURE` only when you really browse over HTTPS.
- Behind a proxy all visitors share one address for the login lockout, so someone failing 10 times can
  lock you out for 15 minutes. Rate limit and restrict access on the proxy.
- Set a long random `WEBUI_PASSWORD` (the default `changeme` only logs a warning) and `JWT_SECRET`
  (`openssl rand -hex 32`).
- Logout removes the cookie from your browser; a copied session token stays valid for up to 24 hours.
  Changing `JWT_SECRET` and restarting ends all sessions.

Requests that change something are protected against cross-site request forgery: besides the
`SameSite=Strict` session cookie, they must carry the header `X-Requested-With: mail-relay-knife`.
Scripts that `POST` to the API have to send it too.

### Mail from outside

- **Keep `RELAY_NETWORKS` empty** (the default: only localhost relays without a login; a `/0` network is
  rejected). **Think twice before adding private ranges** (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`):
  with Docker's userland proxy (and on Docker Desktop / rootless Docker) external clients may appear to come
  from the bridge gateway (e.g. `172.x.x.x`), and a trusted private range would then let anyone on the
  internet relay without authentication. If you must trust addresses, use the narrowest range possible.
- Publish **587** (or 465) rather than 25. Keep login over TLS only (`smtpd_tls_auth_only`, the default);
  disable it (`SMTPD_TLS_AUTH_ONLY=false` / UI checkbox) only for legacy clients on a trusted network.
- Use a separate SASL user with a generated password for each application or person, so one can be removed
  without touching the others.
- Replace the self-signed certificate (Web UI → SSL/TLS) with one your clients verify.
- Keep the size and rate limits (tune them to your traffic, see *Limits & Sender Control* in the README) and
  enable **sender control** (`SENDER_ENFORCE_LOGIN`, `SENDER_ALLOWED_DOMAINS`) so a stolen login cannot send
  as arbitrary addresses. Rate limits are per client IP and do not apply to `RELAY_NETWORKS`; behind Docker
  NAT all clients may share one source IP.
- Test from outside your network that sending **without** a login to a third-party address is refused
  (`Relay access denied`), and watch the logs (`docker logs -f mail-relay`).

### Upstream, secrets and updates

- Keep **"Verify the upstream server's certificate"** enabled (`UPSTREAM_TLS_VERIFY`, default `true`): without
  it the upstream connection is encrypted but not authenticated, so the upstream credentials can be
  intercepted. For an internal upstream add its CA instead of switching verification off.
- **Protect `.env`, `./secrets/` and `./data/`**: they contain upstream credentials, SASL users and TLS keys.
  Keep permissions restrictive, never commit them, and treat backups of them as secrets too.
- **Keep Docker and the image up to date**: rebuild regularly (`docker compose build --pull` then
  `docker compose up -d`) to pick up Alpine and Postfix fixes.

### Checklist before going live

- [ ] Web UI bound to `127.0.0.1`, or behind an HTTPS proxy with access control and `COOKIE_SECURE=true`
- [ ] `WEBUI_PASSWORD` and `JWT_SECRET` changed
- [ ] Only the SMTP ports in use are published, on the narrowest address that works
- [ ] `RELAY_NETWORKS` empty or narrow
- [ ] Own certificate, strong SASL passwords, limits and sender control set
- [ ] Upstream certificate verification on
- [ ] Relaying without a login refused when tested from outside
- [ ] `.env`, `./data/` and backups protected

## Known Limitations

- Stored credentials (upstream password, SASL user passwords, TLS private key) are write-only in the Web UI
  (never sent back to the browser), but `config.json` stores them **unencrypted** in the `data/config` volume.
  Prefer `*_FILE` secrets for values you provide at deploy time.
- With upstream verification on, an upstream whose certificate is not signed by a public CA is
  rejected (delivery is deferred with "Server certificate not verified") until you add its CA under
  *Custom CA certificate(s)* in the Web UI (or `UPSTREAM_CA_FILE`). Prefer this over disabling verification.
- Login rate limiting and the general request limit (300 requests per minute) are in-memory and per-IP
  (they reset on restart and are not shared between replicas).
- The Web UI uses a single shared admin password (no per-user accounts, no MFA).
