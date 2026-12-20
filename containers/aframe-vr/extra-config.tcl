# Enable websockets
ns_section "ns/server/${server}/modules" {
    ns_param websocket tcl
}

# Expose Janus through NaviServer (revproxy module), so that
# browser and server code use the same URL, relative to the OpenACS origin:
#
#   /janus      ->  http://janus:8088/janus   (Janus REST API)
#   /janus-ws   ->  http://janus:8188/        (Janus WebSockets API)
#
# "janus" is the compose service name (in Kubernetes: the Service name).

ns_section "ns/server/${server}/modules" {
    ns_param revproxy tcl
}

# REST API. Janus uses long polling (up to ~30s per request), so the receive
# timeout must be longer than the revproxy default (10s).
ns_section "ns/server/${server}/module/revproxy/janus-rest" {
    ns_param target         http://janus:8088/
    ns_param receivetimeout 40s
    ns_param map "GET  /janus/*"
    ns_param map "POST /janus/*"
}

# WebSockets API. The prefix /janus-ws is removed before forwarding.
ns_section "ns/server/${server}/module/revproxy/janus-ws" {
    ns_param target     http://janus:8188/
    ns_param regsubs    {{/janus-ws ""}}
    ns_param map "GET /janus-ws"
    ns_param map "GET /janus-ws/*"
}
