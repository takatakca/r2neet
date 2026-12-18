#!/usr/bin/env bash
# GitHub Actions entrypoint for the 'Server admin' workflow.
#
#   TASK=status        containers, health, and the running revision
#   TASK=restart-proxy make the proxy request certificates now (after DNS)
#   TASK=proxy-log     the proxy's certificate and routing messages for this site
#   TASK=create-owner  create the OWNER staff login. The password comes from
#                      the OWNER_INITIAL_PASSWORD secret over stdin and is
#                      never printed; change it at first sign-in.
#
# The repository is public, so its Actions logs are public: nothing here
# prints a secret, an application log line, or customer data.
set -euo pipefail
umask 077

TASK="${TASK:?TASK is required}"

# shellcheck source=scripts/deploy/ssh-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/ssh-common.sh"
ssh_check_login

if [[ "$SSH_AS_ROOT" == "1" ]]; then
  as_app="runuser -u r2nette -- env HOME=/home/r2nette"
else
  as_app=""
fi

case "$TASK" in
  restart-proxy)
    # The proxy backs off after failed certificate attempts (e.g. before DNS
    # pointed here). Bundled Caddy: restart it. Coolify: recreate only the
    # web container, which makes Coolify's proxy retry for this site without
    # touching the other apps it serves.
    ssh_remote "cd /opt/r2nette && mode=\$(cat state/proxy-mode 2>/dev/null || echo own) \
      && if [ \"\$mode\" = coolify ]; then \
           ${as_app} bash scripts/deploy/compose.sh up -d --force-recreate --no-deps web \
           && echo 'Web container recreated; Coolify proxy will request the HTTPS certificate now.'; \
         else \
           ${as_app} bash scripts/deploy/compose.sh restart caddy \
           && echo 'Caddy restarted; it will request the HTTPS certificates now.'; \
         fi"
    ;;
  proxy-log)
    # Certificate and routing messages from the proxy about this site only
    # (lines naming r2nette or the domain), with IP addresses blanked: the
    # log is public and the proxy also serves other apps.
    ssh_remote "cd /opt/r2nette && domain=\$(grep -E '^PRODUCTION_DOMAIN=' .env | cut -d= -f2) \
      && mode=\$(cat state/proxy-mode 2>/dev/null || echo own) \
      && if [ \"\$mode\" = coolify ]; then docker logs --since 3h coolify-proxy 2>&1; \
         else ${as_app} bash scripts/deploy/compose.sh logs --no-color --since 3h caddy 2>&1; fi \
      | grep -i -E \"r2nette|\$domain\" | sed -E 's/[0-9]{1,3}([.][0-9]{1,3}){3}/<ip>/g' | tail -n 40; true"
    ;;
  status)
    ssh_remote "cd /opt/r2nette && ${as_app} bash scripts/deploy/compose.sh ps --format 'table {{.Service}}\t{{.State}}\t{{.Status}}' \
      && ${as_app} bash scripts/deploy/healthcheck.sh \
      && echo \"Running image: \$(cat state/current-image-ref 2>/dev/null || echo none)\" \
      && echo \"Proxy: \$(cat state/proxy-mode 2>/dev/null || echo unknown)\""
    ;;
  # Read-only. Answers "what is filling the disk" when a deploy dies with
  # "no space left on device". The deploy's own cleanup only removes old
  # R2NETTE images; on a shared Coolify server the space usually belongs to
  # other apps' images, build cache, container logs or volumes, which only an
  # operator may touch. Nothing here deletes anything. Sizes and paths only:
  # no file contents, no environment, no customer data.
  disk-report)
    ssh_remote "set +e; \
      echo '== Filesystems (the deploy needs headroom on /)'; \
      df -h -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null; \
      echo; echo '== Docker: images, containers, volumes, build cache'; \
      docker system df 2>/dev/null || echo 'docker system df unavailable'; \
      echo; echo '== Docker and containerd stores'; \
      du -sh /var/lib/docker /var/lib/containerd /data/coolify 2>/dev/null; \
      echo; echo '== Largest directories on / (same filesystem, depth 3, top 30)'; \
      du -xh --max-depth=3 / 2>/dev/null | sort -rh | head -n 30; \
      echo; echo '== Container log files over 50 MB'; \
      find /var/lib/docker/containers -name '*-json.log' -size +50M -exec du -h {} + 2>/dev/null | sort -rh | head -n 20; \
      echo; echo '== systemd journal'; \
      journalctl --disk-usage 2>/dev/null; \
      echo; echo '== R2NETTE images on this server'; \
      docker image ls --filter 'reference=ghcr.io/*/r2neet' --format '{{.Tag}} {{.Size}} created {{.CreatedSince}}' 2>/dev/null; \
      echo; echo '== R2NETTE backups volume and deploy logs'; \
      du -sh /var/lib/docker/volumes/r2nette_backups /opt/r2nette/logs 2>/dev/null; \
      true"
    ;;
  create-owner)
    OWNER_EMAIL="${OWNER_EMAIL:-}"
    OWNER_NAME="${OWNER_NAME:-}"
    if [[ ! "$OWNER_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
      echo "owner_email is not an email address." >&2
      exit 1
    fi
    if [[ ! "$OWNER_NAME" =~ ^[[:alnum:]\ .\'-]{1,80}$ || "$OWNER_NAME" == *"'"* ]]; then
      echo "owner_name must be letters, spaces, dots or hyphens." >&2
      exit 1
    fi
    if [[ -z "${OWNER_INITIAL_PASSWORD:-}" ]]; then
      echo "Missing required secret name: OWNER_INITIAL_PASSWORD" >&2
      exit 1
    fi
    # The password travels on stdin, then only in the environment (runuser
    # keeps exported variables), never in a command line another account
    # could read with ps. create-staff prints it only when it generated one.
    printf '%s\n' "$OWNER_INITIAL_PASSWORD" | ssh_remote "cd /opt/r2nette && IFS= read -r STAFF_PASSWORD && export STAFF_PASSWORD \
      && ${as_app} bash scripts/deploy/compose.sh exec -T -e STAFF_PASSWORD web \
         npm run --silent staff:create -- --email '${OWNER_EMAIL}' --name '${OWNER_NAME}' --role OWNER"
    echo "Sign in at /admin with ${OWNER_EMAIL} and the password you saved as OWNER_INITIAL_PASSWORD, then change it and turn on two-step verification."
    ;;
  seed-roster)
    # Owner decision 2026-12-18: discretionary capacity, internal names
    # "Femme de ménage 1/2", 7 days 08:00-17:00. Idempotent data seed only;
    # no tariff or service change. Output names counts only, no customer data.
    ssh_remote "cd /opt/r2nette && ${as_app} bash scripts/deploy/compose.sh exec -T web npm run --silent roster:seed"
    ;;
  # Conservative reclaim for a full shared Coolify disk. Only things that any
  # app can rebuild or that nobody reads back: Docker build cache, dangling
  # (untagged) image layers, stopped one-off containers, container log files
  # over 100 MB (truncated in place, the container keeps running), the
  # systemd journal above 200 MB and the apt package cache. It never removes
  # tagged images (Coolify's and R2NETTE's rollback targets), containers that
  # are running or stopped by Coolify, or any volume. If this is not enough,
  # the operator decides what else goes, by hand, with disk-report in front
  # of them.
  disk-reclaim)
    ssh_remote "set +e; \
      echo '== Before'; df -h / 2>/dev/null | tail -n 1; \
      echo; echo '== Docker build cache'; \
      docker builder prune --all --force 2>&1 | tail -n 1; \
      echo; echo '== Dangling image layers (untagged only; tagged images stay)'; \
      docker image prune --force 2>&1 | tail -n 1; \
      echo; echo '== Exited one-off containers older than a day (docker compose run leftovers)'; \
      docker container prune --force --filter 'until=24h' 2>&1 | tail -n 1; \
      echo; echo '== Container log files over 100 MB, truncated'; \
      find /var/lib/docker/containers -name '*-json.log' -size +100M -printf '%s %p\n' 2>/dev/null | sort -rn | head -n 20; \
      find /var/lib/docker/containers -name '*-json.log' -size +100M -exec truncate -s 0 {} + 2>/dev/null; \
      echo; echo '== systemd journal'; \
      journalctl --vacuum-size=200M 2>&1 | tail -n 1; \
      echo; echo '== apt cache'; \
      apt-get clean 2>/dev/null && echo cleaned; \
      echo; echo '== After'; df -h / 2>/dev/null | tail -n 1; \
      echo; echo 'Not touched: tagged images, Coolify containers, volumes. If / is still above 90%, run disk-report and decide by hand.'; \
      true"
    ;;
  *)
    echo "Unknown task: ${TASK}" >&2
    exit 1
    ;;
esac
