# GraphiCAD server image: Rust server + OCCT geometry + web app, one container.
# Build OCCT once, then the image:
#   docker build -f deploy/docker/occt.Dockerfile -t graphicad-occt:7.9.3 deploy/docker
#   docker build -f deploy/docker/Dockerfile -t graphicad:latest .
# (OCCT_IMAGE names another copy of that image, e.g. one pushed to a registry.)
ARG OCCT_IMAGE=graphicad-occt:7.9.3
FROM ${OCCT_IMAGE} AS occt

# ---------- web + wasm ----------
FROM rust:1-bookworm AS web
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
 && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
 && apt-get install -y --no-install-recommends nodejs && rm -rf /var/lib/apt/lists/* \
 && npm i -g pnpm@9 && rustup target add wasm32-unknown-unknown \
 && cargo install wasm-bindgen-cli --version 0.2.130 --locked
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
# The workspace pins the x64 binary. Make the matching optional binary explicit on ARM64.
RUN if [ "$(dpkg --print-architecture)" = arm64 ]; then \
      pnpm add -Dw --ignore-scripts @wasm-opt/linux-arm64@2.0.1 \
      && node_modules/.bin/wasm-opt --version; \
    fi
RUN node tools/build-wasm.mjs && cd apps/web && npx vite build
# The MCP sidecar behind /api/mcp (R7-H, docs/adr/0011): the published @graphicad/mcp package, installed from
# its own tarball with its one npm dependency, so the image needs no network at run time.
RUN node packages/mcp/scripts/build.mjs && cd packages/mcp/dist && npm pack --pack-destination /tmp \
 && mkdir -p /opt/graphicad-mcp && cd /opt/graphicad-mcp && cp /tmp/graphicad-mcp-*.tgz graphicad-mcp.tgz \
 && npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund ./graphicad-mcp.tgz

# ---------- server ----------
FROM rust:1-bookworm AS server
RUN apt-get update && apt-get install -y --no-install-recommends \
      clang libfreetype6 libfontconfig1 libx11-6 libxext6 libxi6 && rm -rf /var/lib/apt/lists/*
COPY --from=occt /opt/occt /opt/occt
ENV OCCT_INCLUDE_DIR=/opt/occt/include/opencascade OCCT_LIB_DIR=/opt/occt/lib LD_LIBRARY_PATH=/opt/occt/lib
WORKDIR /src
COPY . .
RUN cargo build --release -p gc-server && strip target/release/gc-server

# ---------- runtime ----------
FROM debian:bookworm-slim
# OCCT 7.9.3's shared libraries (LGPL, linked dynamically) and what they load: freetype, fontconfig, X11 client libs.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libfreetype6 libfontconfig1 libx11-6 libxext6 libxi6 ca-certificates tini curl \
 && rm -rf /var/lib/apt/lists/* && useradd --system --home /data --uid 10001 graphicad \
 && mkdir -p /data && chown graphicad /data
COPY --from=occt /opt/occt/lib /opt/occt/lib
COPY --from=occt /opt/occt/share/licenses /opt/occt/share/licenses
# Apache-2.0 section 4: every copy carries the licence and the NOTICE file; the brand licence goes with them.
COPY --from=server /src/LICENSE /src/NOTICE /src/LICENSE-BRAND /usr/share/doc/thrivima/
RUN echo /opt/occt/lib > /etc/ld.so.conf.d/occt.conf && ldconfig
COPY --from=server /src/target/release/gc-server /usr/local/bin/gc-server
COPY --from=web /src/apps/web/dist /srv/web
# Node.js for the MCP sidecar (Debian's is too old); gc-server starts it on the first /api/mcp request.
COPY --from=node:22.19.0-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=web /opt/graphicad-mcp /opt/graphicad-mcp
USER graphicad
ENV GC_BIND=0.0.0.0:8080 GC_DB=/data/graphicad.db GC_STATIC_DIR=/srv/web GC_DATA_DIR=/data \
    GC_MCP_SCRIPT=/opt/graphicad-mcp/node_modules/@graphicad/mcp/graphicad-mcp.mjs
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/gc-server"]
