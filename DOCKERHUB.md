# Mail Relay Knife

Lightweight Postfix SMTP relay on Alpine Linux with a built-in Web UI and secure defaults.

> **Read [Securing a Deployment](https://github.com/lferrarotti74/mail-relay-knife/blob/main/SECURITY.md#securing-a-deployment) before exposing any port.**
> The Web UI is plain HTTP and controls all relay credentials.

## Quick start

```bash
docker run -d --name mail-relay \
  -e WEBUI_PASSWORD='a-long-random-password' \
  -p 127.0.0.1:8080:8080 \
  -p 587:587 \
  -v mail-relay-config:/app/config \
  -v mail-relay-postfix:/etc/postfix \
  -v mail-relay-spool:/var/spool/postfix \
  -v mail-relay-sasl:/etc/sasl2 \
  lferrarotti74/mail-relay-knife:latest
```

Open `http://localhost:8080` on the Docker host and log in.

By default only localhost may relay without authentication. Create SASL users for your applications
(Web UI or `SASL_USERS`) and set your upstream server.

## Features

- Upstream smart host with STARTTLS or implicit TLS, certificate verification on by default, custom CA
- SASL users for incoming mail, login only over TLS
- Own or generated self-signed certificate
- Size and rate limits, optional sender control
- Configuration applied transactionally, with rollback if Postfix rejects it
- Configuration by Web UI or environment variables, secrets also as `*_FILE`

## Ports

| Port | Service | On by default |
|------|---------|---------------|
| 8080 | Web UI (HTTP) | yes |
| 25 | SMTP | yes |
| 587 | Submission (STARTTLS required) | yes |
| 465 | SMTPS | no |
| 2525 | Alternative SMTP | no |

## Volumes

`/app/config`, `/etc/postfix`, `/var/spool/postfix`, `/etc/sasl2`. They hold credentials and keys.

## Tags and platforms

`latest` and the version number (for example `0.6.1`); `linux/amd64` and `linux/arm64`.
Images are rebuilt weekly to pick up Alpine security fixes.

## Documentation

- Same image on GitHub Container Registry: `ghcr.io/lferrarotti74/mail-relay-knife`
- [README and environment variables](https://github.com/lferrarotti74/mail-relay-knife/blob/main/README.md)
- [Security guide](https://github.com/lferrarotti74/mail-relay-knife/blob/main/SECURITY.md)
- [Changelog](https://github.com/lferrarotti74/mail-relay-knife/blob/main/CHANGELOG.md)
- [Source code](https://github.com/lferrarotti74/mail-relay-knife) (MIT license)
