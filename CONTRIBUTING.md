# Contributing to Mail Relay Knife

Thanks for helping! This guide covers the development environment, the day-to-day workflow and the
checks a change must pass. For security problems **do not open an issue**, see [SECURITY.md](SECURITY.md).
Release steps are in [RELEASING.md](RELEASING.md).

## TL;DR

```bash
git switch dev && git switch -c feat/my-change     # branch from dev
# ... edit inside the Dev Container (below) ...
cd src && npm test                                  # fast feedback (unit/integration)
scripts/ci-local.sh                                 # everything CI runs (needs Docker)
```

## Development environment (VS Code Dev Container, recommended)

The Dev Container is the full stack (Postfix, Cyrus SASL, Node, `git`, `shellcheck`) with your working
copy mounted live at `/workspace`, so every edit is visible immediately without rebuilding the image.

### Prerequisites
- Docker (Docker Desktop, or Docker Engine inside WSL2) and VS Code with the **Dev Containers** extension.
- On Windows keep the repository **inside WSL** (e.g. `~/mail-relay-knife`), not on `/mnt/c`
  (file watching and permissions are much better).

### First start
1. Open the folder in VS Code and choose **"Reopen in Container"** (or run *Dev Containers: Reopen in
   Container*). The first build takes a few minutes.
2. `.devcontainer/post-create.sh` runs once: it installs the npm dependencies and links
   `/app/*` to `/workspace/src/*`, so the image layout is reproduced with your live sources.
3. In the container terminal start the whole stack (Postfix + Web UI + config watcher):
   ```bash
   .devcontainer/start.sh
   ```
4. Open <http://localhost:8080> and log in with `devpassword`
   (set in `.devcontainer/devcontainer.json` under `containerEnv`).

### What reloads automatically
| You edit | What happens |
|----------|--------------|
| `src/server.js`, `src/env.js`, ... (anything the Web UI `require`s) | `node --watch` restarts the Web UI automatically |
| `src/public/*`, `src/protected/*` | Served from disk: just refresh the browser |
| `src/postfix-manager.js`, `src/snapshot.js`, `src/selfsigned.js` | Used by the *next apply*: click **Save Configuration** (the watcher starts a fresh `node` process each time). The Web UI also reloads them via `--watch` |
| `src/config-watcher.sh` | The watcher restarts itself when its file changes |
| `entrypoint.sh`, `supervisord*.conf`, `Dockerfile` | Restart `.devcontainer/start.sh` (or rebuild the container for `Dockerfile` changes) |
| `.devcontainer/devcontainer.json` (e.g. `containerEnv`) | *Dev Containers: Rebuild Container*; env changes are only read when the container is (re)created |

### Version shown in the Web UI
The footer shows the running version and the header a **DEV** badge. In the Dev Container the version is
`<VERSION>-dev` (hover over it to see the git commit; from the `VERSION` file in the repository root; `DEV_MODE=1` is set in
`devcontainer.json`). To try a custom value without touching `VERSION`, copy
`.devcontainer/version.local.example` to `.devcontainer/version.local` (git-ignored), set `APP_VERSION=...` and
restart `.devcontainer/start.sh`. Outside the Dev Container the `APP_VERSION` environment variable has the same
effect. Bump the real version only with `scripts/bump-version.sh X.Y.Z`.

### Useful things to know
- **Ports** 8080 (Web UI), 25, 587, 465 and 2525 are forwarded to the host. Send a test mail from the
  container terminal:
  ```bash
  ./test_relay.sh -p 25 -t you@example.com            # see ./test_relay.sh --help
  ```
- **State** (saved config, Postfix files, SASL users, queue) lives *inside* the container, not in the
  repository: *Rebuild Container* gives a clean slate. The saved UI config is `/app/config/config.json`;
  delete it to fall back to environment variables and defaults.
- **Configuration precedence** is defaults, then environment variables, then `config.json`
  (see [README.md](README.md#configuration-methods)). If a changed `.env`/`containerEnv` value "has no
  effect", a saved `config.json` is overriding it.
- **Logs** of all processes appear in the terminal running `start.sh`; apply results in the UI show the
  real status ("Last apply" / "Last error"); `/run/mail-relay-knife/config_apply.log` holds the last apply output.
- The container runs as `root` (Postfix needs it), so files it creates in the repo (e.g.
  `src/node_modules`) are **root-owned on the host**. They are git-ignored. To clean up:
  `sudo rm -rf src/node_modules` on the host.
- A user other than root cannot write `/etc/sasl2` etc., so tests that touch SASL run in a temp dir
  or are covered by the Docker smoke test instead.

### Without the Dev Container
You can work on the Web UI and the config generator with plain Node 22/24 (`cd src && npm ci && npm test`),
but Postfix/SASL behaviour can only be verified inside Docker (`scripts/smoke-test.sh`).

## Project layout (short)

| Path | What |
|------|------|
| `src/server.js` | Express app: login, config API, certificate endpoints |
| `src/postfix-manager.js` | Config loading/validation and the transactional `main.cf`/`master.cf` generator |
| `src/config-watcher.sh` | Root process that applies saved configs and reports `running/ok/error` |
| `src/snapshot.js`, `src/selfsigned.js`, `src/env.js` | Rollback snapshots, certificate helpers, `*_FILE` secrets |
| `src/public/`, `src/protected/` | Browser UI (vanilla JS/HTML) |
| `src/test/` | Tests (`node --test`) |
| `VERSION` | The project version (single source of truth, see [RELEASING.md](RELEASING.md)) |
| `scripts/` | `ci-local.sh`, `smoke-test.sh`, `bump-version.sh` |

The Web UI runs as `nobody` and never touches Postfix directly: it saves `config.json` and touches a
trigger file; the root watcher applies it. Keep that separation when adding features.

## Making a change

1. Branch from `dev` (`feat/...`, `fix/...`, `docs/...`). `main` only receives releases.
2. Write **tests** for behaviour changes. A fix should come with a test that fails without it.
3. Run `cd src && npm test` while working and `scripts/ci-local.sh` before you finish. It runs:
   unit tests, `npm audit --omit=dev`, ShellCheck, a Docker build and the smoke test
   (`SKIP_DOCKER=1 scripts/ci-local.sh` skips the image build).
4. Update the docs that your change touches: `README.md` (user-facing behaviour, env vars),
   `SECURITY.md` (hardening/limitations), `.env.example`, and `PROMPT_CODE.md` (project status).
5. Commit with a [Conventional Commits](https://www.conventionalcommits.org/) message
   (`feat(ui): ...`, `fix(apply): ...`, `docs: ...`, `chore: ...`) explaining *why*.
6. Open a pull request against `dev`. CI (`.github/workflows/ci.yml`) runs the same checks.

## Guidelines

- **Secure by default.** New options should default to the safer choice (see how `RELAY_NETWORKS`,
  `verifyCert` and `tlsAuthOnly` behave). Never trust a network, disable verification or log a secret
  by default.
- **Secrets** are write-only in the Web UI (never returned by the API), supported as `*_FILE`, and
  stored with restrictive modes. Never commit `.env`, `data/`, keys or certificates.
- **Validate input** in `validateConfig()`; everything written to `main.cf`/`master.cf` must be
  validated first (no newlines, no unvalidated shell/Postfix syntax). Call external programs without a shell.
- **Every apply-time failure** must go through `applyError()` so the watcher reports `error` and the
  transactional apply rolls back.
- Shell scripts must pass **ShellCheck**. Keep dependencies minimal and commit `package-lock.json`.
- By contributing you agree that your work is released under the [MIT License](LICENSE).
