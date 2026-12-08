# Third-Party Notices

This project's own source code is licensed under the [MIT License](LICENSE). The Docker image additionally **bundles third-party software**, each under its own
license. This file is a good-faith summary; the authoritative license text is in each package
(inside the image: `/usr/share/licenses/<package>/` or `apk info -L <package>`).

> Licenses below are listed from upstream project information and should be re-verified
> before each release (e.g. `apk info -a <package> | grep -i license`, `npm ls`).

## Node.js dependencies (`src/package.json`, locked in `package-lock.json`)

| Package | License | Project |
|---------|---------|---------|
| express (+ transitive deps) | MIT | https://github.com/expressjs/express |
| jsonwebtoken (+ transitive deps) | MIT | https://github.com/auth0/node-jsonwebtoken |
| cookie-parser (+ transitive deps) | MIT | https://github.com/expressjs/cookie-parser |
| express-rate-limit (+ transitive deps) | MIT | https://github.com/express-rate-limit/express-rate-limit |

To list the full transitive set with licenses:

```bash
cd src && npx license-checker --production --summary
```

## System packages in the Docker image (Alpine Linux)

Base image: [`alpine`](https://hub.docker.com/_/alpine) – a collection of software under various
licenses (see https://alpinelinux.org/).

| Package | License (upstream) |
|---------|--------------------|
| postfix | IBM Public License 1.0 **or** Eclipse Public License 2.0 |
| cyrus-sasl (+ login, crammd5 plugins) | BSD-style (Carnegie Mellon) |
| nodejs | MIT (plus bundled components under their own licenses) |
| supervisor | BSD-style (Supervisor/ZPL-derived) |
| rsyslog | GPL-3.0-or-later (libraries LGPL-3.0 / Apache-2.0 components) |
| openssl | Apache-2.0 |
| bash | GPL-3.0-or-later |
| libcap | BSD-3-Clause **or** GPL-2.0-only |
| ca-certificates | MPL-2.0 (Mozilla CA bundle) / MIT |

GPL/LGPL components (bash, rsyslog) are installed unmodified from Alpine packages and are used
as separate programs; source code is available from the Alpine package repositories
(https://pkgs.alpinelinux.org/) and the upstream projects.

## Trademarks

Postfix, Node.js, Alpine Linux, Gmail, AWS SES, SendGrid and other names mentioned in this
project are trademarks of their respective owners and are used for identification only. This
project is not affiliated with or endorsed by them.
