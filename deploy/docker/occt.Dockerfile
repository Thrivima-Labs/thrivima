# OCCT 7.9.3 (Open CASCADE Technology), built from source: Debian packages only 7.6.
# The server image (Dockerfile) copies /opt/occt from this one, so OCCT is compiled once, not on every build.
# Build: docker build -f deploy/docker/occt.Dockerfile -t graphicad-occt:7.9.3-p1 deploy/docker
# (-p1: patches/V7_9_3-torus-mesh.patch applied)
#
# Licence: LGPL 2.1 with the OCCT exception (LICENSE_LGPL_21.txt and OCCT_LGPL_EXCEPTION.txt, kept in
# /opt/occt/share/licenses). The server links these shared libraries dynamically, never statically (ADR 0005).
FROM debian:bookworm AS build
ARG OCCT_TAG=V7_9_3
ARG OCCT_SHA256=5ecf094ec6b12d5413dfb851d8c3590c354058aee556e32e408bdfbf8c357d57
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build curl ca-certificates \
      libfreetype-dev libfontconfig1-dev libx11-dev libxext-dev libxi-dev libgl-dev libegl-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSL -o occt.tar.gz "https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/${OCCT_TAG}.tar.gz" \
 && echo "${OCCT_SHA256}  occt.tar.gz" | sha256sum -c - \
 && mkdir src && tar -xzf occt.tar.gz -C src --strip-components=1 && rm occt.tar.gz
# Our fixes to OCCT itself (LGPL: the patches are the changed source), tagged -pN on the image.
COPY patches/ /build/patches/
RUN for p in /build/patches/${OCCT_TAG}-*.patch; do \
      [ -e "$p" ] || continue; echo "applying $p"; patch -d src -p1 --forward < "$p" || exit 1; done
# Modelling, data exchange (STEP, IGES, XDE) and the application framework. Visualization is on only because
# TKXCAF links TKService and TKV3d; no Draw test harness, no optional third-party libraries.
RUN cmake -G Ninja -S src -B out -DCMAKE_BUILD_TYPE=Release -DINSTALL_DIR=/opt/occt -DBUILD_LIBRARY_TYPE=Shared \
      -DBUILD_MODULE_Draw=OFF -DBUILD_MODULE_DETools=OFF -DBUILD_MODULE_Visualization=ON \
      -DBUILD_MODULE_ApplicationFramework=ON -DBUILD_MODULE_DataExchange=ON \
      -DUSE_FREEIMAGE=OFF -DUSE_RAPIDJSON=OFF -DUSE_DRACO=OFF -DUSE_TBB=OFF -DUSE_VTK=OFF -DUSE_TK=OFF \
      -DUSE_FFMPEG=OFF -DUSE_OPENVR=OFF -DUSE_GLES2=OFF -DBUILD_DOC_Overview=OFF -DBUILD_USE_PCH=OFF \
 && ninja -C out install \
 && mkdir -p /opt/occt/share/licenses && cp src/LICENSE_LGPL_21.txt src/OCCT_LGPL_EXCEPTION.txt /opt/occt/share/licenses/ \
 && rm -rf out src

FROM scratch
COPY --from=build /opt/occt /opt/occt
