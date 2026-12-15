# syntax=docker/dockerfile:1
# keel in a container. Two stages: the first builds the viewer bundle and the release wheel,
# the second keeps only Python, git and the installed wheel (which brings its own Node runtime).
#
#   docker build -t keel .            (or use a release image: ghcr.io/saheersk/keel)
#   docker run --rm -v "$PWD:/repo:ro" -v "$PWD/.keel-map:/out" keel analyze /repo --out /out --quiet
#
# See "Run in Docker" in the README for serving the map and comparing branches.

ARG PYTHON_VERSION=3.12
ARG NODE_VERSION=22

# The viewer bundle and the wheel are the same on every CPU, so this stage runs on the build machine's own
# platform even when the image is built for another one; only the runtime stage below is per platform.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# Dependencies first, so editing keel's code does not reinstall them.
COPY package.json package-lock.json ./
COPY viewer/src viewer/src
RUN npm ci --no-audit --no-fund
COPY . .
RUN python3 -m venv /venv \
 && /venv/bin/python scripts/build_wheel.py

FROM python:${PYTHON_VERSION}-slim AS runtime
ARG KEEL_EXTRAS=architecture
LABEL org.opencontainers.image.title="keel" \
      org.opencontainers.image.description="Map a codebase from screens to API to database and see what a change touches." \
      org.opencontainers.image.source="https://github.com/saheersk/keel" \
      org.opencontainers.image.licenses="MIT"
# git reads history for comparisons; a mounted repository belongs to another user, so trust every path.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system --add safe.directory '*'
COPY --from=build /src/dist/ /tmp/dist/
RUN wheel="$(ls /tmp/dist/keel_code_map-*.whl)" \
 && pip install --no-cache-dir "${wheel}${KEEL_EXTRAS:+[$KEEL_EXTRAS]}" \
 && rm -rf /tmp/dist \
 && useradd --create-home --uid 10001 keel
# Listen on every interface inside the container; publish the port on the host's 127.0.0.1 only.
ENV KEEL_HOST=0.0.0.0 \
    KEEL_CACHE=/tmp/keel-cache \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
USER keel
WORKDIR /repo
EXPOSE 7357
ENTRYPOINT ["keel"]
CMD ["--help"]
