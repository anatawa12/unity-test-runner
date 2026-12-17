# syntax=docker/dockerfile:1.25

# The Unity Editor itself is not included so that one image works for every Unity version.
# scripts/install-unity-archive.sh installs it at runtime.

ARG UBUNTU_RELEASE=24.04

# xz 5.6 or later takes about half the time of 5.4 in Ubuntu 24.04 to extract Unity
FROM rockylinux/rockylinux:10-minimal AS rocky

RUN microdnf install -y xz
# Only these two files are copied, so they must not depend on anything else than glibc
RUN ldd /usr/bin/xz /usr/lib64/liblzma.so.5 > /tmp/deps && cat /tmp/deps && \
    ! grep '=>' /tmp/deps | grep -vE '^\s*(liblzma\.so\.5|libc\.so\.6) '

FROM ubuntu:${UBUNTU_RELEASE}

ENV LANG=C.UTF-8 LC_ALL=C.UTF-8

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    --mount=type=bind,from=rocky,target=/mnt \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl libarchive-tools xz-utils \
    git git-lfs openssh-client \
    build-essential clang python3 tzdata \
    jq unzip wget zip \
    xvfb xauth \
    libasound2t64 libcap2 libcurl4t64 libegl1 libgbm1 libgl1 libgl1-mesa-dri libglu1-mesa libgtk-3-0t64 \
    libicu74 libncurses6 libnotify4 libnss3 libvulkan1 libxml2 libxss1 libxtst6 mesa-vulkan-drivers && \
    cp /mnt/usr/bin/xz /usr/local/bin/ && cp -L /mnt/usr/lib64/liblzma.so.5 /usr/local/lib/ && \
    ldconfig && xz --version

COPY <<'EOF' /etc/asound.conf
pcm.!default { type null }
ctl.!default { type null }
EOF
