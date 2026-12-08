# Mail Relay Knife - Project Status & Context

**Last Updated:** 2026-12-08
**Status:** Feature Complete & Verified – preparing the first GitHub / Docker Hub publication (work on `dev`)

## Project Goal
Create a lightweight, self-contained Docker image (Alpine-based) that acts as a flexible mail relay with a web-based configuration interface.

## Core Requirements
1.  **Base**: Alpine Linux + Postfix + Node.js (Web UI).
2.  **Web UI**:
    *   Configure Upstream Relay (Host, Port, Auth, TLS).
    *   Configure Local Listener (Ports 25, 587, 465, 2525).
    *   Configure `RELAY_NETWORKS` (trusted IPs).
    *   Configure `RELAY_DOMAINS` (accepted destination domains).
    *   **Internal Users**:
        *   Create users for SASL Auth (incoming).
        *   **New**: Usernames can be emails (e.g., `user@example.com`).
        *   **New**: UI includes "Show Password" toggle (Eye icon).
    *   **General Settings**:
        *   Configure `MAILNAME` (myhostname).
        *   Configure `LOG_LEVEL` (Debug/Info).
    *   **SSL/TLS**:
        *   Upload/Paste custom Certificate and Key (PEM), or generate a self-signed pair from the UI (`POST /api/ssl/generate`, returns PEMs only; persisted on Save).
    *   Embedded help/tooltips for all parameters.
3.  **Operations**:
    *   **Docker-first workflow**: the product runs only in Docker; development happens in the VS Code Dev Container (no host dependencies; see `CONTRIBUTING.md`).
    *   Supervisor/Entrypoint to manage Postfix & Node.
    *   Pre-loaded default configuration (`config.json` inside image).
    *   **Security**: Non-root execution for Web UI (`nobody`) and Postfix children (`postfix`).
    *   **Deployment**: Support for `docker-compose` and `.env` based configuration.
4.  **Docs**: `README.md`, this `PROMPT_CODE.md`, `SECURITY.md`, `RELEASING.md` and `THIRD_PARTY_NOTICES.md` must be kept current.
5.  **Repo hygiene**: never commit `.env`, `data/`, keys/certs or the local `docker-compose.yml`; `package-lock.json` IS committed.

## Current State
- [x] Plan Approved.
- [x] Project Structure Created.
- [x] Web UI Implemented (Node.js/Express + Vanilla JS).
    - [x] **Authentication**: JWT-based login protected with `WEBUI_PASSWORD`.
    - [x] Added User Management UI with "Show Password" toggle.
    - [x] Added General Settings (Mailname, Log Level) & SSL Upload.
- [x] Postfix Integration Implemented.
    - [x] Dynamic `main.cf` & `master.cf`.
    - [x] `saslpasswd2` integration for internal users.
    - [x] Secure default: `RELAY_NETWORKS` is empty = localhost only (UI, env, defaults); `/0` networks are rejected.
    - [x] Handled `myhostname` configuration.
    - [x] Implemented Debug Logging toggle (`smtpd -v`).
    - [x] Implemented Custom SSL Cert/Key file generation.
    - [x] Added Environment Variable support (overrides defaults, overridden by UI config).
- [x] Dockerfile Created (Alpine based).
    - [x] Fixed dependencies for SASL.
    - [x] Hardened Permissions (Web UI runs as non-root).
    - [x] Implemented "Config Watcher" pattern for secure privilege separation.
- [x] Deployment Templates Created.
    - [x] `docker-compose.example.yml` with persistence and comments.
    - [x] `.env.example` with configuration variables.
- [x] Repository & hardening pass (2026-12-06).
    - [x] Git repo initialised (`main` = releases, `dev` = working branch).
    - [x] `.gitignore` / `.dockerignore` rewritten (secrets, data, nested `node_modules`, local compose).
    - [x] Web UI: random `JWT_SECRET` fallback, constant-time password check, login lockout, `COOKIE_SECURE`, config validation, XSS fix in user rows.
    - [x] `saslpasswd2` invoked without a shell (command-injection fix).
    - [x] Postfix logs now reach `docker logs` (`maillog_file=/dev/stdout` + `postlog` service); startup reload skipped.
    - [x] `package-lock.json` added; Dockerfile uses `npm ci --omit=dev`, `HEALTHCHECK`, `/etc/sasl2` volume.
    - [x] `SECURITY.md`, `RELEASING.md`, `THIRD_PARTY_NOTICES.md` added.
- [x] VS Code Dev Container (`.devcontainer/`): full stack + `node --watch` live reload; verified (server restart + static reload + mail delivery).
- [x] Self-signed certificate generator in the UI (`src/selfsigned.js`), cert/key pair validation on save, private key written with mode 600. Verified end-to-end (Postfix serves it on STARTTLS).
- [x] Automated tests (`src/test/`, `npm test`, 87 tests; mutation-checked) and CI: `.github/workflows/ci.yml`  + `scripts/ci-local.sh` / `scripts/smoke-test.sh` (verified locally).
- [x] Web UI: broad trusted-range warning (`public/networks.js`); save banner follows the real apply state (`config-watcher.sh` writes `/run/mail-relay-knife/config_status`, `GET /api/config/status`). Watcher now removes the trigger before applying (no lost saves).
- [x] Apply failures: watcher keeps the last apply output (`/run/mail-relay-knife/config_apply.log`); `/api/config/status` returns `detail`; UI shows "Last error" + persistent "Last apply" line; banners scroll into view.
- [x] All apply-time errors (file writes, SASL, certs, reload, postmap) set a non-zero exit code via `applyError()` so the watcher reports `error`.
- [x] MIT `LICENSE` added.
- [x] Secrets: `*_FILE` support (`src/env.js`); API never returns stored passwords / TLS key (`getPublicConfig` + `resolveSecrets`, "keep" flags); empty password for a user is rejected.
- [x] Transactional apply (`snapshot.js`, `applyPostfixConfig` = snapshot -> write -> `postfix check` -> reload, rollback on any failure); corrupt `config.json` aborts the apply; `postfix` runs with file stdio (socket stdio breaks `maillog_file=/dev/stdout`); strict CIDR validation of trusted networks; `sasl_passwd`(+`.lmdb`) mode 600; health check covers Postfix and the watcher.
- [x] Project renamed to **mail-relay-knife** (repo, image, titles; GitHub and Docker Hub).
- [x] Upstream TLS: `TLS/SSL` mode = implicit TLS (`smtp_tls_wrappermode=yes`, port 465); upstream certificate verification on by default (`upstream.verifyCert` / `UPSTREAM_TLS_VERIFY`, `smtp_tls_security_level=verify`, `encrypt` when off).
- [x] Custom CA for internal upstreams (UI textarea with live summary, `POST /api/upstream-ca/inspect`, public certificates only: private keys are rejected).
- [x] `compatibility_level = 3.11` set by the generator (no warnings; direct delivery now uses opportunistic TLS). Default certificate has a SAN (`MAILNAME`, `mail-relay`, `localhost`, `127.0.0.1`); existing certificates are not regenerated.
- [x] Copy button for the public certificate (field, or the one in use via `/api/ssl/status` `pem`); Generate/Copy for SASL user passwords (`src/public/copy-tools.js`, with a fallback for plain-HTTP pages).
- [x] Favicon (`src/public/favicon.svg` + `.ico` rendered from it), public so the login page shows it.
- [x] "Load from file" for certificate, private key and upstream CA (read in the browser, `pickPem` in `copy-tools.js`; PEM only).
- [x] "Remove certificate and key" (the only way to drop a saved custom certificate); the apply deletes `custom_cert.pem` / `custom_key.pem`.
- [x] "Remove CA" for the custom upstream CA (clears the field; saving deletes the CA bundle).
- [x] Deployment security guide (`SECURITY.md`); README and compose files publish the Web UI on `127.0.0.1`.
- [x] Versioning: `VERSION` file is the single source (`src/version.js`, `GET /api/version`, UI footer + DEV badge, OCI labels, `scripts/bump-version.sh`); Dev Container shows `<VERSION>-dev`, `APP_VERSION` / `.devcontainer/version.local` override.
- [x] Limits & Sender Control: `limits.*` (size, per-client rates/connections, recipients) and `sender.*` (`enforceLogin`, `sharedSenders`, `allowedDomains`) with UI card and env vars; tables `sender_login_maps` / `sender_domains` (texthash); verified live (552 size, 421 connections, 450 rate, 553/554 sender).
- [x] SASL login only over TLS by default (`listeners.tlsAuthOnly` / `SMTPD_TLS_AUTH_ONLY`, `smtpd_tls_auth_only`).
- [x] `CONTRIBUTING.md` (Dev Container workflow, tests, conventions).
- [x] Publishing workflows (shared templates pinned by SHA), `DOCKERHUB.md`, `CHANGELOG.md`; see `RELEASING.md`.
- [x] Docker Scout, Dependabot (+ reviewer, manual merge), weekly rebuild, dev->main PR.
- [x] SonarQube Cloud analysis on pull requests and `main`.
- [x] Image also published to GHCR (`ghcr.io/lferrarotti74/mail-relay-knife`).
- [x] SonarQube Cloud with coverage (`sonarqube.yml`, `scripts/coverage.sh`); intentional findings are listed in `sonar-project.properties`.
- [ ] Open items: pin base image; see "Known Issues / TODO" below.
- [x] Verification/Testing (In Docker).
    - [x] Verified Web UI config save (including users).
    - [x] Verified Postfix configuration reflects SASL settings.
    - [x] Verified `sasldb` user creation (supports email format).
    - [x] Verified Default Config loads on clean start.
    - [x] Verified startup without permission errors.
    - [x] Verified Logging to stdout.
    - [x] Verified SASL_USERS env var support.
    - [x] Verified `test_relay.sh` output with sender details.
    - [x] **Verified Persistence**: Bind mounts (./data) correctly retain config and queues across restarts.
    - [x] **Verified Security**: Web UI runs as non-root; bind-mount permissions auto-fixed.

## Architecture
- **/src**: Node.js Web App code.
- **Dockerfile**: Alpine install postfix, nodejs, supervisor, cyrus-sasl, rsyslog.
- **entrypoint.sh**: wrapper to start services, generate certs, and fix permissions.
- **Config Strategy**:
    1.  **Defaults**: Hardcoded in code.
    2.  **Environment Variables**: Override defaults (read from `.env`).
    3.  **Persisted Config**: `/app/config/config.json` (Web UI Save) overrides everything.
        *   **Note**: `config.json` is **only written** when the user explicitly saves via the Web UI. Until then, the system runs on Env Vars.
- **Persistence (Bind Mounts)**:
    - Host `./data/config` -> Container `/app/config`
    - Host `./data/postfix` -> Container `/etc/postfix`
    - Host `./data/spool` -> Container `/var/spool/postfix`
    - Host `./data/sasl2` -> Container `/etc/sasl2`
- **Permissions**:
    - Web UI: runs as `nobody`.
    - Postfix Master: runs as `root` (drops privileges for children).
    - Config Watcher: runs as `root` (monitors trigger file from Web UI).
    - Data Directories: Permissions automatically corrected by `entrypoint.sh` on startup.
- **Logging**:
    - Postfix logs directly to `/dev/stdout` (`maillog_file`, via the `postlog` master service). `rsyslog` is still started but its `/dev/stdout` output fails under supervisor (symlink loop) and is now redundant.

## Usage
### Docker Compose (Recommended)
```bash
cp docker-compose.example.yml docker-compose.yml
cp .env.example .env
# Edit .env
docker compose up -d
```

### CLI
1. `docker build -t mail-relay-knife .`
2. `docker run -d -p 127.0.0.1:8080:8080 -p 25:25 -p 587:587 -p 465:465 -p 2525:2525 mail-relay-knife`
3. Browse `http://localhost:8080`.

## Known Issues / TODO
- SASL users are still rebuilt in place (`sasldb2` is snapshotted for rollback, but a crash mid-apply is not covered).
- Upstream wrapper mode (port 465) verified against a local openssl implicit-TLS server, and verification against a self-signed upstream (rejected when on), not against a real provider. Custom upstream CA: `upstream.caCert` / `UPSTREAM_CA_FILE` -> `data/postfix/certs/upstream_ca_bundle.pem` (system CAs + custom), verified live (Verified TLS connection established).
- Not tested against a real authenticating upstream: the 600 mode on `sasl_passwd` is based on Postfix documentation.
- `rsyslog` is now redundant; consider removing it (and `rsyslog.conf`) from image and supervisor.
- `config.json` still stores secrets unencrypted (they are no longer sent to the browser).
- Base image is the floating `alpine:3`; pin to a minor/digest for reproducibility.
- `config-watcher.sh` polls every 2 s; consider inotify.
- `setcap` on `/usr/bin/node` grants low-port binding to any Node process in the image.
- Tests cover config generation, validation, apply/rollback and the API, but not the browser JS (`public/app.js`; only `networks.js` is shared and tested). `applyPostfixConfig` with SASL users writes to the real `/etc/sasl2`, so it is only exercised in the Docker smoke test, not in unit tests.
