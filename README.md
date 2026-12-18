# Mail Relay Knife

[![Build and Publish](https://github.com/lferrarotti74/mail-relay-knife/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/lferrarotti74/mail-relay-knife/actions/workflows/build.yml)
[![CI](https://github.com/lferrarotti74/mail-relay-knife/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lferrarotti74/mail-relay-knife/actions/workflows/ci.yml)
[![CodeQL](https://github.com/lferrarotti74/mail-relay-knife/actions/workflows/github-code-scanning/codeql/badge.svg?branch=main)](https://github.com/lferrarotti74/mail-relay-knife/security/code-scanning)
[![Release](https://img.shields.io/github/v/release/lferrarotti74/mail-relay-knife)](https://github.com/lferrarotti74/mail-relay-knife/releases)
[![Docker Pulls](https://img.shields.io/docker/pulls/lferrarotti74/mail-relay-knife)](https://hub.docker.com/r/lferrarotti74/mail-relay-knife)
[![Docker Image Size](https://img.shields.io/docker/image-size/lferrarotti74/mail-relay-knife/latest)](https://hub.docker.com/r/lferrarotti74/mail-relay-knife)
[![License](https://img.shields.io/github/license/lferrarotti74/mail-relay-knife)](LICENSE)

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=lferrarotti74_mail-relay-knife&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=lferrarotti74_mail-relay-knife)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=lferrarotti74_mail-relay-knife&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=lferrarotti74_mail-relay-knife)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=lferrarotti74_mail-relay-knife&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=lferrarotti74_mail-relay-knife)
[![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=lferrarotti74_mail-relay-knife&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=lferrarotti74_mail-relay-knife)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=lferrarotti74_mail-relay-knife&metric=coverage)](https://sonarcloud.io/summary/new_code?id=lferrarotti74_mail-relay-knife)

A lightweight, fully containerized Postfix mail relay with a built-in Web UI for easy configuration.

> ⚠️ **Before exposing any port beyond your own machine, read
> [Securing a Deployment](SECURITY.md#securing-a-deployment).** The Web UI is plain HTTP and controls all relay
> credentials; the examples here publish it on `127.0.0.1` only.

## Features

- **Lightweight**: Built on Alpine Linux.
- **Web Interface**: Manage all Postfix settings via a simple browser UI.
- **Flexible Relaying**:
  - Configure upstream SMTP servers (Gmail, AWS SES, SendGrid, etc.).
  - Support for Authentication and TLS: STARTTLS (587) or implicit TLS (465), with upstream certificate verification on by default and an optional custom CA for internal upstreams.
- **Internal Listening**:
  - Standard Ports: 25, 587, 465.
  - Alternative Port: 2525.
- **Safe to operate**: the Web UI warns when the trusted-networks list contains very broad ranges (e.g. `10.0.0.0/8`), and after *Save* it reports when the configuration has really been applied (or failed) instead of a permanent "reloading" message. If an apply fails, the banner shows the last error lines, and a "Last apply" line under the Save button keeps the outcome visible.
- **Transactional apply**: every change is written, verified with `postfix check` and only then reloaded; if anything fails, the previous configuration is restored automatically and the UI shows the reason. An unreadable `config.json` aborts the apply instead of falling back to defaults.
- **Security**:
  - **Web UI Authentication**: Protected by JWT-based login (default password `changeme` – change it!), with brute-force lockout (10 failures / 15 min / IP), a general request limit (300 / min / IP), CSRF protection and input validation.
  - **Non-Root Execution**: Web UI runs as `nobody`. Postfix child processes run as `postfix`.
  - **Privilege Separation**: Configuration changes are securely handled by a privileged "Config Watcher" script, isolating the Web UI from root permissions.
  - **Permission Management**: The container automatically fixes permissions for bind-mounted data directories on startup.
  - **Internal Auth**: Optional SASL authentication for internal clients; passwords are only accepted over TLS by default (`smtpd_tls_auth_only`).
- **Access Control**:
  - `RELAY_NETWORKS`: IP ranges that can send mail without auth. **Empty by default = localhost only** (secure by design); everyone else authenticates with SASL users. A `/0` network is refused.
  - `RELAY_DOMAINS`: Define which domains are accepted for relaying.
- **Limits & Sender Control** (Web UI card, also env variables):
  - **Size and rates**: maximum message size (default 10 MB), plus per-client limits for messages, connections,
    simultaneous connections and recipients per minute, and recipients per message. Clients in the trusted
    networks are exempt from the per-client rates. Oversized or too-fast mail is refused immediately instead of
    failing later at the upstream.
  - **Sender control** (opt-in): authenticated users may only send as their own login address (plus optional
    shared addresses such as `noreply@example.com`), and/or all senders must belong to an allowed-domain list.
- **Advanced Configuration**:
  - **Mailname**: Set the custom hostname for the relay.
  - **Log Level**: Toggle between Info and Debug logging for troubleshooting.
  - **Custom SSL/TLS**: Paste your own certificate + key, or click **Generate** to create a self-signed pair (RSA-2048, with SAN, validity up to 10 years). The Web UI shows the certificate's Common Name, extra names and expiry next to the field. A banner at the top of the page warns when the certificate in use (custom or the auto-generated default) expires in under 30 days or has expired. The pair is validated (must match) on save, stored in `config.json` and applied to `/etc/postfix/certs/` (both persisted via the volumes). **Copy certificate** copies the public certificate (the one in the field, or the one in use when the field is empty), never the private key.
  - **Load from file**: fill the certificate, private key or upstream CA field from a PEM file (unencrypted key; DER and `.p12` are not supported). Only the blocks that belong in that field are taken.
  - **Remove CA**: clears the custom upstream CA; after saving only the public CAs are trusted.
  - **Remove certificate and key**: after saving, the relay uses the default self-signed certificate again and the old custom files are deleted.
  - **User passwords**: type your own, or click **Generate** for a random 24-character one and copy it before saving (stored passwords are never shown again).

## Deployment Options

### 1. Docker Compose (Recommended)
Use the provided `docker-compose.example.yml` and `.env.example` templates for a production-ready deployment with persistence.

1.  Copy the templates (your local `docker-compose.yml` and `.env` are git-ignored):
    ```bash
    cp docker-compose.example.yml docker-compose.yml
    cp .env.example .env
    ```
2.  Edit `.env` to set your configuration (secrets, upstream relay, etc.). At minimum set
    `WEBUI_PASSWORD` and `JWT_SECRET` (`openssl rand -hex 32`).
3.  Check the `ports:` section: the Web UI is published on `127.0.0.1` only, while the SMTP ports are open on
    **all** host addresses. Remove or narrow the ones you do not need
    ([examples](SECURITY.md#examples)).
4.  Build and run (the example compose file builds the image from the `Dockerfile`):
    ```bash
    docker compose up -d --build
    ```

### 2. Quick Start (CLI)
#### Build
```bash
docker build -t mail-relay-knife .
```

#### Run
```bash
docker run -d \
  -e WEBUI_PASSWORD='a-long-random-password' \
  -p 127.0.0.1:8080:8080 \
  -p 25:25 \
  -p 587:587 \
  -p 465:465 \
  -p 2525:2525 \
  --name mail-relay \
  mail-relay-knife
```

Access the Web UI at `http://localhost:8080` on the Docker host.

> The Web UI is bound to `127.0.0.1` on purpose. From another machine, tunnel to it
> (`ssh -L 8080:127.0.0.1:8080 user@relay-host`) rather than changing it to `-p 8080:8080`. The SMTP ports
> above listen on **all** host addresses and bypass `ufw`: drop or narrow what you do not need
> ([Securing a Deployment](SECURITY.md#securing-a-deployment)).

## Configuration Methods

### A. Web UI
Access `http://localhost:8080` to configure all settings interactively. Settings are saved to `/app/config/config.json` inside the container (persisted in `./data/config/config.json` on host).

**Important Note on Configuration Precedence:**
1.  **Defaults**: Hardcoded values (e.g., listeners enabled).
2.  **Environment Variables**: Override defaults on startup (e.g., `UPSTREAM_HOST` from `.env`).
3.  **Saved Configuration**: The `config.json` file **overrides everything else**.
    *   **Initial State**: On first deployment, no `config.json` exists. The system runs purely on Environment Variables.
    *   **Saving**: The `config.json` file is **only created** when you click "Save Configuration" in the Web UI. Once created, it becomes the source of truth, ignoring subsequent Environment Variable changes unless the file is deleted.

### B. Environment Variables
You can pre-configure the container using Environment Variables (e.g., in `.env`). These values override defaults but are overridden by any saved Web UI configuration.

| Variable | Description | Example |
|----------|-------------|---------|
| `MAILNAME` | Hostname of the relay | `mail.example.com` |
| `WEBUI_PASSWORD` | Password for Web UI Login | `mysecretpassword` |
| `JWT_SECRET` | Secret signing Web UI sessions (random per start if unset) | `openssl rand -hex 32` |
| `COOKIE_SECURE` | Set `true` when the Web UI is served over HTTPS | `true` |
| `LOG_LEVEL` | Postfix verbosity | `info` or `debug` |
| `UPSTREAM_HOST` | Smart Host address | `smtp.example.com` |
| `UPSTREAM_PORT` | Smart Host port | `587` |
| `UPSTREAM_TLS_VERIFY` | Verify the Smart Host certificate (default `true`; `false` = encrypt only, for self-signed upstreams) | `false` |
| `APP_VERSION` | Override the version shown in the Web UI (default: the image's `VERSION`) | `0.1.0-custom` |
| `UPSTREAM_CA_FILE` | Path to a PEM file with extra trusted CA(s) for an internal/self-signed Smart Host (also settable in the Web UI) | `/run/secrets/upstream_ca.pem` |
| `MESSAGE_SIZE_MB` | Maximum message size in MB (default `10`, `0` = unlimited). Keep at or below your upstream's limit | `25` |
| `CLIENT_MESSAGE_RATE` / `CLIENT_CONNECTION_RATE` / `CLIENT_RECIPIENT_RATE` | Per-client limits per minute (defaults `100` / `100` / `500`, `0` = unlimited) | `60` |
| `CLIENT_CONNECTION_COUNT` | Simultaneous connections per client (default `50`, `0` = unlimited) | `10` |
| `RECIPIENT_LIMIT` | Recipients per message (default `100`, minimum `1`) | `50` |
| `SENDER_ENFORCE_LOGIN` | Authenticated users may only send as their own login (default `false`) | `true` |
| `SENDER_SHARED` | Addresses every authenticated user may send as (with `SENDER_ENFORCE_LOGIN`) | `noreply@example.com` |
| `SENDER_ALLOWED_DOMAINS` | If set, every sender address must belong to these domains | `example.com,.example.org` |
| `SMTPD_TLS_AUTH_ONLY` | Offer SASL login only after STARTTLS on ports 25/2525 (default `true`) | `false` |
| `UPSTREAM_USERNAME` | SMTP Auth Username | `apikey` |
| `UPSTREAM_PASSWORD` | SMTP Auth Password | `secret` |
| `RELAY_NETWORKS` | Trusted IPs, no auth needed (space sep). Empty = localhost only | `192.168.1.0/24 10.0.0.0/8` |
| `RELAY_DOMAINS` | Accepted Domains | `example.com` |
| `SASL_USERS` | Internal Auth Users (user:pass,user2:pass2) | `admin:secret,user:1234` |

The upstream **Security** mode is set in the Web UI: *STARTTLS* for port 587 (and 25/2525), *TLS/SSL* for
implicit-TLS "SMTPS" on port **465** (Postfix `smtp_tls_wrappermode`). **Sender login names:** an e-mail style user (`alice@example.com`) may send as exactly that address; a plain user
(`bob`) as `bob@<MAILNAME>`. With `SENDER_ALLOWED_DOMAINS` the empty bounce sender `<>` is refused.

For an internal or self-signed upstream keep verification on and paste its CA (or the server certificate) into
*Custom CA certificate(s)*; it is trusted in addition to the public CAs. Using the wrong mode for a port makes
delivery fail (STARTTLS against 465 hangs, TLS/SSL against 587 fails the handshake).

The running version is shown in the Web UI footer (`GET /api/version`, login required) and in the image label
`org.opencontainers.image.version`.

### Secrets
- **Secret files:** `WEBUI_PASSWORD`, `JWT_SECRET`, `UPSTREAM_PASSWORD` and `SASL_USERS` also accept a `<NAME>_FILE` variant
  (e.g. `UPSTREAM_PASSWORD_FILE=/run/secrets/upstream_password`) for Docker/Swarm secrets. The file must be readable by `nobody`.
- **Write-only in the Web UI:** stored passwords (upstream, internal users) and the TLS private key are never sent
  back to the browser. The fields show "saved – leave empty to keep"; typing a value replaces the stored one.
- **Where they live:** values saved through the UI are stored unencrypted in `data/config/config.json`; protect that directory.

## Persistence
To ensure data survives container restarts, the `docker-compose.yml` uses bind mounts to map data to the local `./data` directory:
- `./data/config`: Stores the Web UI configuration (`config.json`).
- `./data/postfix`: Stores the active Postfix configuration (`main.cf`, `master.cf`) and certificates.
- `./data/spool`: Stores the Postfix mail queue.
- `./data/sasl2`: Stores the SASL user database (`sasldb2`).

### Zero-Touch Deployment
You do **not** need to create the `data/` directory manually.
1.  When you run `docker compose up`, Docker automatically creates the `data/` directory and its subdirectories.
2.  The container detects the empty directories and automatically populates them with:
    *   Default Postfix configuration files.
    *   Self-signed SSL certificates.
    *   Correct spool directory structure.
    *   Correct permissions.

## Logging

The container logs all Postfix mail activity (connections, errors, deliveries) directly to `stdout`
(Postfix's native `maillog_file = /dev/stdout`).
You can view logs using:
```bash
docker logs -f mail-relay
```

## User Management

To verify the list of currently configured SASL users inside the container, you can run:
```bash
docker exec mail-relay sasldblistusers2
```
*Note: This will show the users and the realm (hostname), but not the passwords.*

## Development (VS Code Dev Container)

Open the folder in VS Code (with the *Dev Containers* extension) and choose
**"Reopen in Container"** (details in [CONTRIBUTING.md](CONTRIBUTING.md)). The dev container contains the full stack (Postfix, SASL, Node) plus
`npm`, `git` and `shellcheck`, and your working copy is mounted live at `/workspace`.

```bash
.devcontainer/start.sh      # starts Postfix + Web UI + config watcher (foreground)
```

- Web UI: <http://localhost:8080> (dev password `devpassword`, see `.devcontainer/devcontainer.json`).
- **Live reload**: the Web UI runs under `node --watch`, so edits to `src/*.js` restart it
  automatically; `src/public/` and `src/protected/` are served from disk (just refresh).
- Ports 25 / 587 / 465 / 2525 are forwarded; use `./test_relay.sh -p 25` to send test mail (2525 must be enabled in the UI first).
- Postfix/SASL state lives inside the container (rebuild = clean slate). Rebuild with
  *Dev Containers: Rebuild Container*.
- The container runs as `root` (Postfix needs it), so files it creates in the repo
  (e.g. `src/node_modules`) are root-owned on the host; they are git-ignored.

## Automated Tests & CI

```bash
cd src && npm ci && npm test      # unit/integration tests (Node's built-in test runner)
scripts/ci-local.sh               # everything CI runs: tests, npm audit, ShellCheck, Docker build + smoke test
SKIP_DOCKER=1 scripts/ci-local.sh # same, without the image build
```

`.github/workflows/ci.yml` runs the same checks on pushes/PRs to `main` and `dev` (Node 22 and 24,
ShellCheck, Docker build + smoke test). `scripts/smoke-test.sh` builds the image, waits for the
health check, verifies the API rejects anonymous access, and delivers a test mail.

Pull requests from branches of this repository get an automatic AI review (PR-Agent, free OpenRouter
models, `.github/workflows/pr_agent.yml`) when they are opened or marked ready. The owner can comment
`/review` on a PR to run it again. It is advice only and not a required check.

## Testing the Relay

`test_relay.sh` sends a test message with `curl`:
```bash
./test_relay.sh -h localhost -p 587 -S -k -u myuser -t you@example.com   # password via TEST_RELAY_PASSWORD
./test_relay.sh --help
```

## Health Check

The image defines a Docker `HEALTHCHECK`: the Web UI answers, the Postfix master process stays up and
the configuration watcher is alive. See the state with
`docker inspect --format '{{.State.Health.Status}}' mail-relay`.

## Security & Architecture

> ⚠️ **Do not expose the SMTP ports to the internet without reading
> [Securing a Deployment](SECURITY.md#securing-a-deployment)** (open-relay risk if you add trusted networks;
> by default only localhost is trusted).

1.  **Privilege Separation**:
    - **Web UI** (Node.js) runs as `nobody` (non-root). It saves config to a JSON file and touches a trigger file.
    - **Config Watcher** (Bash) runs as `root`. It monitors the trigger file and applies Postfix configuration (rewriting files, running `postfix reload`, managing SASL DB).
    - **Postfix** processes run as `postfix` (non-root) where possible, with Master running as root initially to bind ports.
2.  **Sensitive Data**:
    - Passwords and sensitive configuration can be managed via `.env` files to avoid hardcoding them in `docker-compose.yml`.
    - The `.env.example` file provides a template for all supported variables.

## Project Layout

| Path | Purpose |
|------|---------|
| `Dockerfile`, `entrypoint.sh`, `supervisord.conf`, `rsyslog.conf` | Image build and process supervision |
| `src/` | Web UI (Express), Postfix config generator, root config watcher |
| `docker-compose.example.yml`, `.env.example` | Deployment templates |
| `.devcontainer/` | VS Code Dev Container (live-reload dev environment) |
| `src/test/`, `scripts/`, `.github/workflows/` | Tests, local CI / smoke-test scripts, CI workflow |
| `test_relay.sh` | SMTP test helper |
| `DOCKERHUB.md`, `CHANGELOG.md`, `env/version.env` | Docker Hub overview, history, image tag for the build workflow |
| `sonar-project.properties` | SonarQube Cloud settings |
| `CONTRIBUTING.md`, `SECURITY.md`, `RELEASING.md`, `THIRD_PARTY_NOTICES.md` | Contribution guide, policies and notices |
| `PROMPT_CODE.md` | Project context / status for AI-assisted development |

## Contributing & Releases

Development happens on the `dev` branch; `main` holds releases. See [CONTRIBUTING.md](CONTRIBUTING.md)
(including how to use the Dev Container) and [RELEASING.md](RELEASING.md).
Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

Released under the [MIT License](LICENSE).
Third-party components: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
