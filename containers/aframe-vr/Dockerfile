FROM gustafn/openacs:latest-trixie

ARG BRANCH=main
# At the time of writing, openacs main is a requirement.
ARG OACS_TAG=main

RUN apt-get update && apt-get install -y git make ${SYSTEM_PKGS} \
    && mv /var/www/openacs /var/www/openacs-1 \
    && git clone --single-branch --branch "${OACS_TAG}" \
         https://github.com/openacs/openacs-core.git \
         /var/www/openacs \
    && cp -r /var/www/openacs-1/* /var/www/openacs \
    && rm -r /var/www/openacs-1 \
    && for package in file-storage rss-support categories chat general-comments xotcl-core acs-events acs-datetime attachments richtext-ckeditor4 xowiki; do \
         git clone --single-branch --branch "${OACS_TAG}" \
           https://github.com/openacs/$package.git \
           /var/www/openacs/packages/$package; \
       done \
    && git clone --single-branch --branch "main" \
         https://github.com/Elettrotecnica/aframe-vr.git \
         /var/www/openacs/packages/aframe-vr \
    && git clone --single-branch --branch "${BRANCH}" \
         https://github.com/Elettrotecnica/openacs-w3css-theme.git \
         /var/www/openacs/packages/openacs-w3css-theme \
    && /scripts/get-naviserver-modules.sh -m websocket -i \
    && DEBIAN_FRONTEND=noninteractive apt-get -qq purge -y git make  && DEBIAN_FRONTEND=noninteractive apt-get -qq autoremove -y

COPY extra-config.tcl /tmp/extra-config.tcl

RUN cat /tmp/extra-config.tcl >> /usr/local/ns/conf/openacs-config.tcl \
    && rm /tmp/extra-config.tcl
    
WORKDIR /var/www/openacs/packages

RUN if [ ! -e acs-subsite/www/admin/nsstats.tcl ]; then \
      ln -s /usr/local/ns/pages/nsstats.* acs-subsite/www/admin; \
    fi \
    && chown -R nsadmin:nsadmin /var/www/openacs \
    && chmod -R g+w /var/www/openacs

# - writable log directory and fontconfig cache for nsadmin
# - fontconfig cache pre-built (only if fontconfig is installed)
ENV XDG_CACHE_HOME=/usr/local/ns/.cache

RUN mkdir -p /var/www/openacs/log \
             /usr/local/ns/.cache/fontconfig \
             /usr/local/ns/.local/share/fonts \
    && chown -R nsadmin:nsadmin \
             /var/www/openacs/log \
             /usr/local/ns/.cache \
             /usr/local/ns/.local \
    && chmod 2775 /var/www/openacs/log \
    && if command -v fc-cache >/dev/null 2>&1; then \
         su -s /bin/sh nsadmin -c "HOME=/usr/local/ns fc-cache -f" \
           || echo "Warning: fc-cache failed"; \
       fi

# Startup script
COPY --chmod=0755 start-openacs.sh /scripts/start-openacs.sh

WORKDIR /var/www/openacs

# Run as the unprivileged user of the base image. For Kubernetes, set
# securityContext.runAsUser to nsadmin's numeric UID (runAsNonRoot cannot
# verify a user given by name).
USER nsadmin

# Provide the installation configuration last, so to customize it does
# not take revuilding everything.
COPY install.xml /var/www/openacs/install.xml

# nsd runs as PID 1 (exec in the script), so it receives SIGTERM directly.
ENTRYPOINT ["/scripts/start-openacs.sh"]
CMD []
