#!/usr/bin/env bash
# Creates the secret files expected by docker-compose.yml.
# Only missing files are created; existing ones are kept.
#
# Usage: ./create-secrets.sh [directory]     (default: $secretsdir or ./secrets)
#
# The files are made world-readable (0444) on purpose: the containers run as
# unprivileged users (nsadmin, postgres) whose UIDs do not match the host user
# (especially with rootless podman). Access is controlled by who can reach the
# host directory. For production, prefer the secret mechanism of your
# platform (e.g. Kubernetes Secrets) over files on disk.
set -euo pipefail

dir="${1:-${secretsdir:-./secrets}}"
mkdir -p "$dir"
chmod 0755 "$dir"

for name in psql_password cluster_secret parameter_secret; do
    file="$dir/$name"
    if [ -e "$file" ]; then
        echo "keeping existing $file"
        continue
    fi
    # Hex avoids special characters; printf '%s' avoids a trailing newline.
    printf '%s' "$(openssl rand -hex 32)" > "$file"
    chmod 0444 "$file"
    echo "created $file"
done
