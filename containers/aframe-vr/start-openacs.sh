#!/bin/sh
# Rootless startup script for the my-package OpenACS image.
#
# Replaces container-setup-openacs.sh. What needed root there is now either
# done at build time (packages, system_pkgs, install.xml, log directory,
# fontconfig cache) or provided from outside (secrets). Not needed anymore:
#  - UID/GID remapping: the image runs as the fixed user nsadmin
#  - certificates: TLS is terminated by a proxy in front of this container
#  - the Docker socket / get-docker-config.sh
#
# Secrets must exist before the container starts:
#   /run/secrets/psql_password, /run/secrets/cluster_secret,
#   /run/secrets/parameter_secret
# (see create-secrets.sh and the "secrets:" section of docker-compose.yml).

set -eu

fatal() {
    echo "ERROR: $*" >&2
    exit 1
}

echo "$(date '+%Y-%m-%d %H:%M:%S%z') -- start-openacs.sh called --"

: "${oacs_serverroot:?}"
: "${oacs_hostname:?}"
: "${oacs_db_host:?}"
: "${oacs_db_name:?}"
: "${oacs_db_user:?}"

: "${nsdconfig:=/usr/local/ns/conf/openacs-config.tcl}"

# Get setup info from the compilation steps of the base image
if [ -r /usr/local/ns/lib/nsConfig.sh ]; then
    # shellcheck disable=SC1091
    . /usr/local/ns/lib/nsConfig.sh
fi

#
# Secrets: never generated here, only read.
#
for name in psql_password cluster_secret parameter_secret; do
    [ -r "/run/secrets/$name" ] \
        || fatal "missing or unreadable /run/secrets/$name (create the secret files before starting)"
done

oacs_db_passwordfile=/run/secrets/psql_password
oacs_clusterSecret=$(cat /run/secrets/cluster_secret)
oacs_parameterSecret=$(cat /run/secrets/parameter_secret)
export oacs_db_passwordfile oacs_clusterSecret oacs_parameterSecret

#
# Wait for PostgreSQL (pg_isready, needs no root)
#
/scripts/wait-for-postgres.sh

#
# Resolve the NaviServer configuration file
#
case "$nsdconfig" in
    /*) ;;
    *)  nsdconfig="${oacs_serverroot}/etc/${nsdconfig}" ;;
esac
export nsdconfig
echo "NaviServer configuration file ${nsdconfig}"

#
# Docker-specific network setup: only possible when a docker.config exists.
# It is produced by get-docker-config.sh, which needs the Docker socket and
# is therefore not used in the rootless setup.
#
if [ -r /scripts/docker.config ]; then
    /usr/local/ns/bin/tclsh /scripts/docker-setup.tcl /scripts/docker.config
    echo "docker network setup DONE"
else
    echo "No /scripts/docker.config: skipping docker network setup"
fi

echo "$(date '+%Y-%m-%d %H:%M:%S%z') -- start-openacs.sh finished, starting nsd --"

# No -u/-g: we already run as nsadmin (those options are for dropping root).
# exec: nsd becomes PID 1 and receives SIGTERM directly.
exec /usr/local/ns/bin/nsd -i -t "${nsdconfig}"
