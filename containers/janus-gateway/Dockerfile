# syntax=docker/dockerfile:1
#
# Janus WebRTC Server (multistream) on Debian 13 "trixie"
#
# - "build" stage: compiles Janus from source into /opt/janus
# - final stage: runtime libraries only, numeric non-root user, no systemd
# - TLS: not handled here, terminate it upstream (Ingress / reverse proxy)
# - configuration: generated at startup in JANUS_CONF_DIR from the JANUS_* variables
#   (or provided externally, e.g. a ConfigMap, with JANUS_GENERATE_CONFIG=false)
# - compatible with readOnlyRootFilesystem if /tmp is an emptyDir

ARG DEBIAN_VERSION=trixie

# ----------------------------------------------------------------------
# Stage 1: build
# ----------------------------------------------------------------------
FROM debian:${DEBIAN_VERSION} AS build

# Always pin a tested tag/commit for reproducible builds
ARG JANUS_REPO=https://github.com/meetecho/janus-gateway.git
ARG JANUS_VERSION=master
ARG JANUS_PREFIX=/opt/janus

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        git \
        ca-certificates \
        autoconf \
        automake \
        libtool \
        pkg-config \
        gengetopt \
        zlib1g-dev \
        libglib2.0-dev \
        libjansson-dev \
        libconfig-dev \
        libssl-dev \
        libnice-dev \
        libsrtp2-dev \
        libusrsctp-dev \
        libmicrohttpd-dev \
        libwebsockets-dev \
        libopus-dev \
        libogg-dev \
        libavutil-dev \
        libavcodec-dev \
        libavformat-dev \
        libcurl4-openssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/local/src
RUN git clone "${JANUS_REPO}" janus-gateway \
    && git -C janus-gateway checkout "${JANUS_VERSION}"

WORKDIR /usr/local/src/janus-gateway
RUN sh autogen.sh \
    && ./configure --prefix="${JANUS_PREFIX}" \
        --enable-post-processing \
        --disable-rabbitmq --disable-mqtt --disable-nanomsg \
    && make -j"$(nproc)" \
    && make install \
    && make configs

# ----------------------------------------------------------------------
# Stage 2: runtime
# ----------------------------------------------------------------------
FROM debian:${DEBIAN_VERSION}-slim

ARG JANUS_PREFIX=/opt/janus
ENV DEBIAN_FRONTEND=noninteractive

# Runtime package names for trixie (including the t64 transition).
# If the build fails here, check with: ldd /opt/janus/bin/janus (in the build stage)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        libglib2.0-0t64 \
        libjansson4 \
        libconfig11 \
        libssl3t64 \
        libnice10 \
        libsrtp2-1 \
        libusrsctp2 \
        libmicrohttpd12t64 \
        libwebsockets19t64 \
        libopus0 \
        libogg0 \
        libavutil59 \
        libavcodec61 \
        libavformat61 \
        libcurl4t64 \
    && rm -rf /var/lib/apt/lists/*

# Numeric UID/GID: required so that Kubernetes can verify runAsNonRoot
RUN groupadd --system --gid 10001 janus \
    && useradd --system --uid 10001 --gid 10001 \
        --home-dir /var/lib/janus --no-create-home \
        --shell /usr/sbin/nologin janus

# Binaries and default configuration: owned by root, read-only for the janus user
COPY --from=build ${JANUS_PREFIX} ${JANUS_PREFIX}

# Only writable directory under /opt/janus: recordings (if you use them)
RUN mkdir -p ${JANUS_PREFIX}/share/janus/recordings \
    && chown janus:janus ${JANUS_PREFIX}/share/janus/recordings

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh

# Configurable defaults (in Kubernetes: env / Secret / ConfigMap)
ENV JANUS_PREFIX=${JANUS_PREFIX} \
    JANUS_CONF_DIR=/tmp/janus-conf \
    JANUS_GENERATE_CONFIG=true \
    JANUS_BIND_IP=0.0.0.0 \
    JANUS_HTTP_PORT=8088 \
    JANUS_WS_PORT=8188 \
    JANUS_CORS_ALLOW_ORIGIN="" \
    JANUS_API_SECRET="" \
    JANUS_PUBLIC_IP="" \
    JANUS_RTP_PORT_RANGE=20000-20199 \
    JANUS_DEBUG_LEVEL=4

USER 10001:10001

# Signalling ports only. The UDP RTP/ICE ports (JANUS_RTP_PORT_RANGE) are not
# "exposed" here: publish them with network_mode: host / hostNetwork / hostPort,
# or with a narrow range in the port mapping.
EXPOSE 8088/tcp 8188/tcp

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD []
