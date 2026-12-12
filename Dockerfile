# Arow hub runtime: the same Pterodactyl Node 20 base the hub already runs on (user "container", uid 988),
# plus the pieces a real headful Chrome needs: Xvfb, the X keyboard compiler and the Chrome shared libraries.
FROM ghcr.io/pterodactyl/yolks:nodejs_20

USER root
ENV DEBIAN_FRONTEND=noninteractive
# The yolks nodejs image is Alpine (its shell is /bin/ash), so this used to die at once with exit 127:
# there is no apt-get in it. Alpine package names from here on, and the check below is what proves the
# binaries landed instead of trusting apk's exit code.
RUN apk add --no-cache \
      xvfb xkeyboard-config xkbcomp \
      nss nspr at-spi2-core cups-libs \
      libxkbcommon libxcomposite libxdamage libxfixes libxrandr libxext libxshmfence \
      mesa-gbm pango cairo alsa-lib \
      ttf-liberation font-noto-emoji ca-certificates

# sanity check at build time: if either binary is missing the build fails here, not at runtime
RUN test -x /usr/bin/Xvfb && command -v xkbcomp

USER container
WORKDIR /home/container
