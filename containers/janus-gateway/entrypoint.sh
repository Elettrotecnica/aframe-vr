#!/usr/bin/env bash
# Prepares the Janus configuration from environment variables and starts Janus.
#
# - JANUS_GENERATE_CONFIG=true  (default): copies the defaults into JANUS_CONF_DIR
#   and regenerates janus.jcfg and the HTTP/WebSockets transports.
# - JANUS_GENERATE_CONFIG=false: uses JANUS_CONF_DIR as is (e.g. a mounted ConfigMap).
set -euo pipefail

CONF_DIR="${JANUS_CONF_DIR}"

generate_config() {
    mkdir -p "${CONF_DIR}"
    cp -R --no-preserve=all "${JANUS_PREFIX}/etc/janus/." "${CONF_DIR}/"

    # --- janus.jcfg (core) -------------------------------------------------
    local api_secret_line="" nat_line=""
    if [ -n "${JANUS_API_SECRET}" ]; then
        api_secret_line="    api_secret = \"${JANUS_API_SECRET}\""
    fi
    if [ -n "${JANUS_PUBLIC_IP}" ]; then
        nat_line="    nat_1_1_mapping = \"${JANUS_PUBLIC_IP}\""
    fi

    cat > "${CONF_DIR}/janus.jcfg" <<EOF
general: {
    debug_level = ${JANUS_DEBUG_LEVEL}
    session_timeout = 60
${api_secret_line}
}
media: {
    rtp_port_range = "${JANUS_RTP_PORT_RANGE}"
}
nat: {
    stun_server = "stun.l.google.com"
    stun_port = 19302
    nice_debug = false
    full_trickle = true
${nat_line}
    ignore_mdns = true
}
EOF

    # --- HTTP transport ----------------------------------------------------
    local cors=""
    if [ -n "${JANUS_CORS_ALLOW_ORIGIN}" ]; then
        cors="cors: {
    allow_origin = \"${JANUS_CORS_ALLOW_ORIGIN}\"
}"
    fi

    cat > "${CONF_DIR}/janus.transport.http.jcfg" <<EOF
general: {
    json = "indented"
    base_path = "/janus"
    http = true
    port = ${JANUS_HTTP_PORT}
    ip = "${JANUS_BIND_IP}"
    https = false
}
admin: {
    admin_base_path = "/admin"
    admin_http = false
    admin_https = false
}
${cors}
EOF

    # --- WebSockets transport ----------------------------------------------
    cat > "${CONF_DIR}/janus.transport.websockets.jcfg" <<EOF
general: {
    json = "indented"
    ws = true
    ws_port = ${JANUS_WS_PORT}
    ws_ip = "${JANUS_BIND_IP}"
    wss = false
}
admin: {
    admin_ws = false
    admin_wss = false
}
EOF
}

if [ "${JANUS_GENERATE_CONFIG}" = "true" ]; then
    generate_config
fi

# No arguments, or options only: start Janus. Otherwise run the given command.
if [ "$#" -eq 0 ] || [ "${1#-}" != "$1" ]; then
    exec "${JANUS_PREFIX}/bin/janus" -o -F "${CONF_DIR}" "$@"
fi

exec "$@"
