# Releasing

This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`) and a
simple two-branch flow:

- `dev` – integration branch, all work lands here (via PRs once on GitHub).
- `main` – always releasable; every release is a tag on `main`.

## Naming

The project name is **mail-relay-knife** everywhere: the GitHub repository
(`lferrarotti74/mail-relay-knife`), the Docker Hub image (`lferrarotti74/mail-relay-knife`), the
local image tag and the OCI labels.

## Versioning

`VERSION` (repository root) is the single source of truth, plain `MAJOR.MINOR.PATCH`. It is baked into the
image (`/app/VERSION`, OCI label `org.opencontainers.image.version`) and shown in the Web UI footer.
Pass the build metadata when building a release image:

```bash
docker build --build-arg APP_VERSION="$(cat VERSION)" --build-arg BUILD_COMMIT="$(git rev-parse --short HEAD)" \
             --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" -t mail-relay-knife:"$(cat VERSION)" .
```

The Dev Container shows `<VERSION>-dev` (see [CONTRIBUTING.md](CONTRIBUTING.md)). `env/version.env` repeats the number for the build workflow. Versions are `0.x`
until the project is considered stable.

## Workflows

| Workflow | Runs on | Does |
|----------|---------|------|
| `ci.yml` | push / PR to `main`, `dev` | tests, audit, ShellCheck, Docker smoke test |
| `build.yml` | PR; push to `main`; weekly; manual | multi-arch build; publishes only from `main` with `ENABLE_PUSH=true`, to Docker Hub and GHCR |
| `sonarqube.yml` | PR; push to `main` | tests with coverage + SonarQube Cloud analysis |
| `docker-scout.yml` | PR to `main` | Scout comparison and policies |
| `dependabot-reviewer.yml` | Dependabot PRs to `dev` | reviews them; merging is manual |
| `dev-to-main-pr.yml` | push to `dev` | opens the `dev` to `main` PR if none is open |
| `create-release.yml` | manual | tag + GitHub Release (dry run by default) |
| `dockerhub-description.yml` | `DOCKERHUB.md` changes on `main`; manual | Docker Hub overview |
| `sync-main-to-dev.yml` | push to `main` | merges `main` back into `dev` |

Except `ci.yml`, they call `lferrarotti74/github-workflows-templates`, pinned by commit SHA.

**Secrets:** `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, `REPO_TOKEN`, `SONAR_TOKEN`.
**Variables:** `IMAGE_ARCHS` (e.g. `linux/amd64,linux/arm64`), `ENABLE_PUSH`.

The weekly build republishes the current version from `main` with updated OS packages, so a version tag
can change its digest without a code change. Pin a digest if you need an identical image.

## Pre-release checklist

- [ ] CI is green on `dev` (locally: `scripts/ci-local.sh`)
- [ ] Manual check: log in to the Web UI, save a config, send a test mail with `./test_relay.sh`
- [ ] Version bumped with `scripts/bump-version.sh X.Y.Z` and committed. Every publishing build pushes the
      version tag, so bump **before** merging changes into `main` or the existing tag is overwritten
- [ ] `CHANGELOG.md`, `README.md`, `DOCKERHUB.md`, `THIRD_PARTY_NOTICES.md` are current
- [ ] No secrets in the diff

## Cutting a release

1. Open a pull request from `dev` to `main`; merge it when the checks pass.
2. `build.yml` builds `main` and, with `ENABLE_PUSH=true`, publishes `X.Y.Z` and `latest` to Docker Hub.
3. Run **Create Release** from `main` with tag `vX.Y.Z`: first as a dry run, then with `dry_run` off.
   The template does not compare the tag with `VERSION`; type it carefully.

## Hotfixes

Branch from `main` (`hotfix/<name>`), bump the PATCH version, open a pull request to `main`, then release.
`sync-main-to-dev.yml` brings it back into `dev`.
