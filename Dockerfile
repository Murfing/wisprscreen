# Bubble in Docker
# ----------------
# Bubble is a desktop overlay app (Electron + Python). In Docker it runs on a
# virtual Linux desktop (Xvfb + Openbox) that you open in your browser:
#   http://localhost:8080  -> desktop + "Speak" button that uses your computer's mic
# Only one port is needed, so it also deploys to Railway / Render / any Docker host.
# Works on Intel and Apple Silicon (amd64 / arm64).

FROM node:20-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# Virtual desktop, VNC-in-the-browser, accessibility bus, demo apps, Electron runtime libs, fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
        xvfb x11vnc novnc websockify openbox tint2 picom x11-utils xauth \
        dbus dbus-x11 at-spi2-core gir1.2-atspi-2.0 \
        python3 python3-venv python3-gi \
        firefox-esr mousepad \
        libgtk-3-0 libnss3 libasound2 libxss1 libgbm1 libxshmfence1 libdrm2 \
        libatk-bridge2.0-0 libcups2 libxkbfile1 libsecret-1-0 libxtst6 \
        fonts-noto-core fonts-noto-color-emoji fonts-dejavu-core \
        ca-certificates curl procps \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN chown node:node /app
USER node

# Node deps (downloads the Electron binary for this CPU architecture)
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Python deps. --system-site-packages exposes Debian's python3-gi (AT-SPI bindings).
# main.js looks for backend/.venv/bin/python, so the venv lives there.
COPY --chown=node:node backend/requirements_linux.txt backend/
RUN python3 -m venv --system-site-packages backend/.venv \
    && backend/.venv/bin/pip install --no-cache-dir -r backend/requirements_linux.txt

# App source (secrets are excluded by .dockerignore and passed in at runtime)
COPY --chown=node:node . .
RUN chmod +x docker/start.sh

ENV DISPLAY=:1 \
    SCREEN_WIDTH=1440 \
    SCREEN_HEIGHT=900 \
    BUBBLE_WEB_PORT=8080 \
    GNOME_ACCESSIBILITY=1 \
    ACCESSIBILITY_ENABLED=1 \
    NO_AT_BRIDGE=0 \
    GTK_MODULES=atk-bridge \
    MOZ_ENABLE_ACCESSIBILITY=1 \
    ELECTRON_DISABLE_SECURITY_WARNINGS=true

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
    CMD curl -fs http://localhost:${PORT:-8080}/health || exit 1

CMD ["/app/docker/start.sh"]
