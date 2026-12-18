#!/bin/bash
# Build the production image and smoke-test it. No ports are published and no host
# directories are mounted. Used by both CI and scripts/ci-local.sh.
#
#   IMAGE=my-tag scripts/smoke-test.sh      (default tag: mail-relay-knife-smoke:ci)
set -euo pipefail

IMAGE="${IMAGE:-mail-relay-knife-smoke:ci}"
NAME="smoke-$$"
cd "$(dirname "$0")/.." || exit 1

# shellcheck disable=SC2317,SC2329  # invoked via trap
cleanup() {
    docker rm -f "$NAME" "$NAME-upgrade" >/dev/null 2>&1 || true
    docker volume rm "$NAME-spool" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() { echo "FAIL: $*"; echo "--- container logs:"; docker logs "$NAME" 2>&1 | tail -40; exit 1; }

echo "==> Building $IMAGE"
docker build -q -t "$IMAGE" \
    --build-arg APP_VERSION="$(tr -d '[:space:]' < VERSION)" \
    --build-arg BUILD_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || true)" \
    --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" .

echo "==> Starting container"
docker run -d --name "$NAME" -e WEBUI_PASSWORD=smoke-test-password -e MAILNAME=smoke.test "$IMAGE" >/dev/null

echo "==> Waiting for healthy (max 90s)"
for _ in $(seq 1 45); do
    state=$(docker inspect -f '{{.State.Health.Status}}' "$NAME")
    [[ "$state" = "healthy" ]] && break
    [[ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = "true" ]] || fail "container exited"
    sleep 2
done
[[ "$state" = "healthy" ]] || fail "not healthy (state: $state)"

echo "==> Checking startup logs for errors"
if docker logs "$NAME" 2>&1 | grep -iE "failed|error" | grep -v "No such file or directory.*aliases" ; then
    fail "errors found in startup logs"
fi

echo "==> Startup configuration must be applied, not rolled back to Postfix defaults"
host=$(docker exec "$NAME" postconf -h myhostname)
[[ "$host" = "smoke.test" ]] || fail "myhostname is '$host' (expected smoke.test): startup config was not applied"
if docker logs "$NAME" 2>&1 | grep -q "previous configuration restored"; then fail "startup configuration was rolled back"; fi

echo "==> TLS hardening defaults: login only over TLS"
[[ "$(docker exec "$NAME" postconf -h smtpd_tls_auth_only)" = "yes" ]] || fail "smtpd_tls_auth_only is not 'yes' by default"

echo "==> Compatibility level: no backwards-compatibility warnings, also after an apply"
docker exec "$NAME" sh -c 'node /app/postfix-manager.js --apply && postfix status' 2>&1 | grep -q "backwards-compatible" && fail "compatibility warning after apply"
if docker logs "$NAME" 2>&1 | grep -q "backwards-compatible"; then fail "compatibility warning in startup logs"; fi

echo "==> Default certificate: SAN includes MAILNAME and mail-relay"
san=$(docker exec "$NAME" openssl x509 -in /etc/postfix/certs/cert.pem -noout -ext subjectAltName)
for n in DNS:smoke.test DNS:mail-relay; do echo "$san" | grep -q "$n" || fail "certificate SAN lacks $n: $san"; done

echo "==> Version: image label and /app/VERSION match the VERSION file"
want=$(tr -d '[:space:]' < VERSION)
[[ "$(docker exec "$NAME" cat /app/VERSION | tr -d '[:space:]')" = "$want" ]] || fail "/app/VERSION differs from VERSION ($want)"
[[ "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$NAME")" = "$want" ]] || fail "image version label differs from VERSION ($want)"

echo "==> Default limits: message size capped, per-client limits set"
[[ "$(docker exec "$NAME" postconf -h message_size_limit)" = "10485760" ]] || fail "message_size_limit is not the 10 MB default"
[[ "$(docker exec "$NAME" postconf -h smtpd_client_connection_count_limit)" = "50" ]] || fail "connection limit default missing"

echo "==> Web UI auth: API must reject unauthenticated access"
code=$(docker exec "$NAME" sh -c 'wget -q -O /dev/null http://127.0.0.1:8080/api/config 2>&1; echo $?' | tail -1)
[[ "$code" != "0" ]] || fail "/api/config reachable without authentication"

echo "==> Open-relay check: a client from another container must NOT be able to relay by default"
ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME")
reply=$(docker run --rm --entrypoint sh "$IMAGE" -c "(sleep 1; echo 'EHLO client.test'; sleep 1; echo 'MAIL FROM:<a@client.test>'; sleep 1; echo 'RCPT TO:<someone@example.org>'; sleep 1; echo QUIT) | nc $ip 25" || true)
echo "$reply" | grep -q "Relay access denied" || fail "external client was not denied relaying (open relay!): $reply"

echo "==> Config watcher: a trigger must lead to status \"ok\""
run=/run/mail-relay-knife
docker exec -u nobody "$NAME" sh -c "touch $run/probe" 2>/dev/null && fail "the Web UI user can write to $run"
docker exec -u nobody "$NAME" sh -c "touch $run/trigger/config_changed" || fail "the Web UI user cannot create the trigger file"
applied=""
for _ in $(seq 1 15); do
    st=$(docker exec "$NAME" sh -c "cat $run/config_status 2>/dev/null || true")
    case "$st" in ok*) applied=1; break ;; error*) fail "watcher reported an error: $st" ;; *) ;; esac
    sleep 1
done
[[ -n "$applied" ]] || fail "watcher did not report ok (status: ${st:-none})"
[[ "$(docker exec "$NAME" sh -c "test -e $run/trigger/config_changed && echo left")" != "left" ]] || fail "trigger file not consumed"

echo "==> Upgrade: a queue volume owned by another UID must be repaired at start-up"
docker volume create "$NAME-spool" >/dev/null
# A first start fills the volume; then give it the ownership an image up to 0.6.8 had
docker run --rm -v "$NAME-spool:/var/spool/postfix" --entrypoint sh "$IMAGE" -c \
    'postfix check && cd /var/spool/postfix && chown -R 100 active bounce corrupt defer deferred flush hold incoming maildrop private public saved trace && chgrp 102 maildrop public && chgrp 101 pid' \
    || fail "could not prepare the old volume"
docker run -d --name "$NAME-upgrade" -v "$NAME-spool:/var/spool/postfix" -e WEBUI_PASSWORD=smoke-test-password "$IMAGE" >/dev/null
sleep 15
upgrade_logs=$(docker logs "$NAME-upgrade" 2>&1)
if echo "$upgrade_logs" | grep -qE "exited: master|Permission denied|configuration restored"; then
    echo "$upgrade_logs" | tail -20
    fail "Postfix does not run on a volume with the old ownership"
fi
docker exec "$NAME-upgrade" postfix status >/dev/null 2>&1 || fail "Postfix is not running after the upgrade"
owner=$(docker exec "$NAME-upgrade" stat -c %U /var/spool/postfix/deferred)
[[ "$owner" = "postfix" ]] || fail "queue still owned by '$owner'"

echo "==> Mail flow: deliver a local message and look for it in the container log"
docker exec "$NAME" sh -c 'echo "smoke test" | sendmail -f smoke@smoke.test root@localhost'
for _ in $(seq 1 10); do
    docker logs "$NAME" 2>&1 | grep -q "status=sent" && { echo "OK: mail delivered and logged to stdout"; exit 0; }
    sleep 1
done
fail "no 'status=sent' line in container logs"
