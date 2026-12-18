# Changelog

Versions before 0.6.0 were developed and used locally; they have no published image or tag.

## 0.6.14

- Repository only: tests for the remaining paths of the configuration code. No change to the application.

## 0.6.13

- Fix: upgrading from 0.6.8 or earlier with existing volumes left Postfix restarting in a loop
  (the `postfix` UID changed with the base image). The queue ownership is now repaired at start-up.
- The health check now reports such a restart loop as unhealthy.

## 0.6.12

- Fix: a certificate with an empty subject or issuer no longer causes an internal error.

## 0.6.11

- More tests (copy button, certificate edge cases, failed writes).

## 0.6.10

- Repository only: one more test (restoring files after a failed apply). No change to the application.

## 0.6.9

- More tests (SASL users, upstream password, certificates, Web UI start-up and routes). The SASL
  folder can be overridden with `SASL_DIR` for tests; the default stays `/etc/sasl2`.

## 0.6.8

- Repository only: removed the automated review settings. No change to the application.

## 0.6.7

- Repository only: added `CLAUDE.md` and review settings. No change to the application.

## 0.6.6

- Hardening (CSRF): requests that change something must send the header
  `X-Requested-With: mail-relay-knife`. The Web UI does this itself; **your own scripts that
  `POST` to the API need to add it**. Reload Web UI tabs left open across the upgrade.
- The login password is compared in constant time without hashing it first.
- Status badges in the README.

## 0.6.5

- Hardening: the Web UI limits each client address to 300 requests per minute (static files
  excluded), in addition to the login lockout.

## 0.6.4

- Published images are now scanned by OSV-Scanner as intended (the step never ran before), and
  Grype and OSV results appear under GitHub code scanning next to Trivy's.
- Small code cleanup in the Web UI.

## 0.6.3

- Hardening: the config watcher's trigger, status and log files moved from `/tmp` to
  `/run/mail-relay-knife`, where only the trigger directory is writable by the Web UI user.
- Hardening: no `X-Powered-By` header; dependencies are installed without install scripts;
  the unused `pip`/`wheel` step is gone from the image.
- Web UI accessibility: field labels, status messages, contrast of the DEV badge, reduced motion.
- Code cleanup from the SonarQube Cloud findings; test coverage is now reported there.

## 0.6.2

- Web UI updated to Express 5. A save request without a JSON body is now rejected
  instead of being accepted.
- Fixed: broken or oversized JSON returned a stack trace, even without a login.
- Fixed: saving an empty or partial configuration (such as `[]` or `{}`) was accepted
  and reset the stored settings and SASL users.
- SonarQube Cloud analysis on pull requests and `main`.
- The image is also published to `ghcr.io/lferrarotti74/mail-relay-knife`.

## 0.6.1

- The security scan of published images now runs (it was skipped in 0.6.0).
- Weekly rebuild for Alpine security fixes, Docker Scout on pull requests, Dependabot
  (its reviewer runs on `pull_request`, since GitHub now blocks `pull_request_target`).

## 0.6.0

First public version.

- Publishing workflows, Docker Hub overview and this changelog.

## 0.5.x

- Remove button for the custom upstream CA.
- Footer on the login page (without the version number).
- Deployment security guide; examples publish the Web UI on `127.0.0.1` only.

## 0.4.0

- Remove the custom certificate and key and return to the default certificate.

## 0.3.x

- Load certificate, private key and upstream CA from a file.
- The certificate generator is prefilled only for self-signed certificates.

## 0.2.x

- Copy button for the certificate; generate and copy SASL user passwords.
- Favicon and icon.

## 0.1.x

- Postfix relay on Alpine with a Web UI: upstream smart host with verified TLS and custom CA, SASL users,
  certificates, limits and sender control, transactional apply, write-only secrets, secure defaults.
- Default certificate with subject alternative names; Postfix compatibility warnings fixed.
