# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:22-bookworm-slim
ARG RUNTIME_IMAGE=debian:bookworm-slim

# Build and dependency stages use the official Node image and pinned pnpm.
FROM ${NODE_IMAGE} AS toolchain
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.18.2 --activate

# Stage 1 — build
FROM toolchain AS build

# Install dependencies (layer cache: only re-run when lockfile changes)
COPY package.json pnpm-lock.yaml ./
# Copy the postinstall entrypoint and all its local imports before install.
COPY scripts/ensure-secure-adm-zip.mjs scripts/adm-zip-security-lib.mjs scripts/ip-address-security-lib.mjs scripts/
RUN pnpm install --frozen-lockfile

# Copy source and compile
COPY tsconfig.json ./
COPY src/ src/
COPY apps/ apps/
COPY scripts/build-skills.mjs scripts/preload-hf-model.mjs scripts/
RUN pnpm build

# Bake the local-search embedding model into the image (~23MB)
ENV HARNESS_HF_CACHE_DIR=/app/.cache/hf
RUN node scripts/preload-hf-model.mjs /app/.cache/hf

# Stage 2 — production dependencies
FROM toolchain AS production-dependencies

COPY package.json pnpm-lock.yaml ./
COPY scripts/ensure-secure-adm-zip.mjs scripts/adm-zip-security-lib.mjs scripts/ip-address-security-lib.mjs scripts/
RUN pnpm install --frozen-lockfile --prod

# Stage 3 — production runtime
# ONNX Runtime's Node binding needs glibc and libgomp. Start from Debian and
# copy only the Node executable so npm, npx, Corepack, pnpm, and Yarn never
# enter the production image.
FROM ${RUNTIME_IMAGE} AS production
WORKDIR /app

# The GHA build cache replays this layer until a referenced ARG changes, so a
# Debian security update never lands. Bump the date when a new apt CVE appears.
ARG DEBIAN_SECURITY_REFRESH=2026-12-09
RUN echo "debian-security-refresh=${DEBIAN_SECURITY_REFRESH}" \
  && apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends ca-certificates libgomp1 libstdc++6 libpcre2-8-0 libssl3 openssl \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge 2.6.2 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libapt-pkg6.0)" ge 2.6.2 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3)" ge 3.0.22-1~deb12u2 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' openssl)" ge 3.0.22-1~deb12u2 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam0g)" ge 1.5.2-6+deb12u3 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam-modules)" ge 1.5.2-6+deb12u3 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam-modules-bin)" ge 1.5.2-6+deb12u3 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam-runtime)" ge 1.5.2-6+deb12u3 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' bsdutils)" ge 1:2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libblkid1)" ge 2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libmount1)" ge 2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libsmartcols1)" ge 2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libuuid1)" ge 2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' mount)" ge 2.38.1-5+deb12u4 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge 2.36-9+deb12u15 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge 2.36-9+deb12u15 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge 1.5.4+dfsg2-5+deb12u1 \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge 1:1.2.13.dfsg-1+deb12u1 \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 1000 node \
  && useradd --uid 1000 --gid node --shell /bin/bash --create-home node \
  && chown node:node /app

COPY --from=toolchain /usr/local/bin/node /usr/local/bin/node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HARNESS_HF_CACHE_DIR=/app/.cache/hf

# Copy only runtime application artifacts into the package-manager-free image.
COPY --chown=node:node package.json ./
COPY --from=production-dependencies --chown=node:node /app/node_modules node_modules/
COPY --from=build --chown=node:node /app/build build/
COPY --from=build --chown=node:node /app/.cache/hf /app/.cache/hf

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const port=process.env.PORT||'3000';fetch(`http://127.0.0.1:${port}/health`).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

ENTRYPOINT ["node", "build/index.js", "http"]
