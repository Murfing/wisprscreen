#!/usr/bin/env bash
# Starts the virtual desktop, the accessibility bus, VNC, a demo app, then Bubble.
set -euo pipefail

W="${SCREEN_WIDTH:-1440}"
H="${SCREEN_HEIGHT:-900}"
export DISPLAY="${DISPLAY:-:1}"
# Hosting services (Railway, Render...) tell the app which port to listen on via $PORT
export BUBBLE_WEB_PORT="${PORT:-${BUBBLE_WEB_PORT:-8080}}"

echo "[start] Bubble container starting (${W}x${H})"

if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "[start] WARNING: GEMINI_API_KEY is not set - step-by-step guidance will fail. See README."
fi
if [ -z "${STT_API_KEY:-}" ] && [ "${STT_PROVIDER:-gemini}" != "gemini" ]; then
  echo "[start] WARNING: STT_API_KEY is not set for STT_PROVIDER=${STT_PROVIDER} - voice will fail."
fi

# 1) Virtual X display
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 2>/dev/null || true
Xvfb "$DISPLAY" -screen 0 "${W}x${H}x24" -nolisten tcp >/tmp/xvfb.log 2>&1 &
for _ in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done

# 2) Session D-Bus + AT-SPI accessibility bus (how Bubble reads on-screen buttons)
eval "$(dbus-launch --sh-syntax)"
export DBUS_SESSION_BUS_ADDRESS
/usr/libexec/at-spi-bus-launcher --launch-immediately >/tmp/atspi.log 2>&1 &
sleep 1

# 3) Window manager, compositor (needed for the transparent overlay), taskbar
openbox >/tmp/openbox.log 2>&1 &
picom --backend xrender >/tmp/picom.log 2>&1 &
tint2 >/tmp/tint2.log 2>&1 &

# 4) Desktop in the browser: VNC -> noVNC (internal; served through the Bubble port)
x11vnc -display "$DISPLAY" -localhost -forever -shared -nopw -rfbport 5900 -quiet >/tmp/x11vnc.log 2>&1 &
websockify --web /usr/share/novnc 127.0.0.1:6080 localhost:5900 >/tmp/novnc.log 2>&1 &

# 5) A demo app to get guided through
if [ "${START_DEMO_APP:-firefox}" = "firefox" ]; then
  firefox-esr --new-instance "${DEMO_URL:-https://www.wikipedia.org}" >/tmp/firefox.log 2>&1 &
elif [ "${START_DEMO_APP:-}" = "mousepad" ]; then
  mousepad >/tmp/mousepad.log 2>&1 &
fi

echo "[start] Open http://localhost:${BUBBLE_WEB_PORT:-8080} in your browser"

# 6) Bubble itself (Electron spawns the Python backend). --no-sandbox is required in containers.
cd /app
exec ./node_modules/.bin/electron . --no-sandbox
