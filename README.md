<p align="center">
  <img src="https://github.com/1rvinn/bubble_v3/blob/main/bubble.jpg?raw=true" alt="Bubble logo" width="420"/>
</p>

<h1 align="center">Bubble</h1>

<p align="center">
  <b>A voice-first on-screen guide that helps people (like our parents) use a computer on their own.</b><br/>
  Ask out loud, in English, Hindi or any Indian language, and Bubble points at exactly what to click next, one step at a time.
</p>

> [!TIP]
> watch the demo [here]([YOUTUBE_LINK]) · read the idea deck [here]([DECK_LINK])

> [!NOTE]
> built on [bubble_v3](https://github.com/1rvinn/bubble_v3) by Irvin, whose goal was to make bubble *"faster, multilingual and offline"*. this version takes on the **multilingual** part: you can now **talk** to bubble in English, Hindi or any Indian language. it also runs anywhere with `docker compose up`.

---

## Contents

- [What's new compared to bubble_v3](#-whats-new-compared-to-bubble_v3)
- [The problem](#-the-problem)
- [What Bubble does](#-what-bubble-does)
- [How it works](#️-how-it-works)
- [Quick start (Docker)](#-quick-start-docker)
- [Environment variables and API keys](#-environment-variables-and-api-keys)
- [Run natively on macOS or Windows](#-run-natively-on-macos-or-windows)
- [Hotkeys](#️-hotkeys)
- [Project structure](#-project-structure)
- [Dependencies and costs](#-dependencies-and-costs)
- [Privacy](#-privacy)
- [Troubleshooting](#️-troubleshooting)
- [Deploy online (optional)](#-deploy-online-optional)
- [Credits and license](#-credits-and-license)

---

## 🆕 What's new compared to bubble_v3

| | bubble_v3 (original) | this version |
|---|---|---|
| **Asking for help** | Type your goal | **Speak or type**, in English, Hindi and Indian languages (Hinglish too) |
| **Speech-to-text** | – | Pluggable: Sarvam AI (default), Gemini or Wispr Flow, set in `backend/.env` |
| **Platforms** | macOS, Windows | macOS, Windows, **plus Linux (AT-SPI) in Docker** |
| **Running it** | Python + Node setup by hand | Same, **or one command: `docker compose up`**, then open a browser |
| **Using it** | Hotkeys only | Hotkeys, a clickable mic button, and a browser page with Speak / Next / Retry in Docker |
| **Sharing a demo** | – | Single-port Docker image with optional password, deployable to Railway or any Docker host |

The core idea is unchanged and all Irvin's: read the screen's accessibility tree, ask Gemini for the next step, and point at it without ever clicking for the user.

---

## 💡 The problem

Computers assume you already know where to click. In India, only about **2 in 5 people aged 60+** can use the internet on any device, and **66% of seniors find technology confusing**. Help usually depends on a busy family member over the phone, who can't see the screen, or on generic YouTube tutorials that never match what's in front of you.

## ✨ What Bubble does

You ask, for example *"WhatsApp pe video call kaise karte hain?"* Bubble draws a speech bubble on the exact button to press. You click it, confirm, and Bubble shows the next step, until the task is done.

- 🎙️ **Voice first:** speak in English, Hindi, or another Indian language, or type if you prefer.
- 🎯 **Points at the real button** in whatever app is open: browser, WhatsApp, Mail, Settings…
- 🧑‍🏫 **Teaches instead of taking over:** Bubble **never clicks or types for you**, so you stay in control and learn as you go.
- 🔁 **Step by step:** confirm a step to get the next one, or ask for a different way if it didn't work.
- 🔌 **Swappable speech-to-text:** Sarvam AI (default, built for Indian languages), Gemini or Wispr Flow, chosen in one settings file.
- 🐳 **One-command demo:** `docker compose up` runs Bubble on a virtual desktop in your browser.

## ⚙️ How it works

```
 You speak ──► 1. Speech-to-text ──► 2. Read the screen ──► 3. Plan the next step ──► 4. Point at it
               (Sarvam / Gemini /     (OS accessibility       (Google Gemini picks       (a bubble on the
                Wispr Flow)            API: buttons, fields,   one action + the exact     button; you click,
                                       menus + positions)      element)                   then Next / Retry)
                                                                                                │
                                              ◄──────────── repeat until the task is done ◄─────┘
```

1. **Speech-to-text:** the app records 16 kHz mono WAV and sends it to the configured provider.
2. **Read the screen:** the Python backend reads the frontmost app's *accessibility tree* (macOS AX, Windows UI Automation, Linux AT-SPI): a list of every button, field and menu with its label and position. **No screenshots are taken.**
3. **Plan:** that list, your goal and the steps so far go to **Google Gemini**, which returns the next action and the element it applies to.
4. **Point:** a transparent, click-through Electron overlay draws the bubble on that element.

**Architecture**

| Part | Tech | Files |
|---|---|---|
| Overlay app (window, hotkeys, drawing, mic) | Electron 37, JavaScript | `main.js`, `renderer.js`, `voice.js`, `index.html`, `style.css` |
| Backend (screen reading, AI, speech) | Python 3 | `backend/main.py`, `backend/tree_agent.py`, `backend/stt.py` |
| Screen reading per OS | pyobjc / uiautomation / AT-SPI | `backend/accessibility_tree.py`, `_win.py`, `_linux.py` |
| Docker demo (virtual desktop + browser page) | Xvfb, Openbox, noVNC | `Dockerfile`, `docker-compose.yml`, `docker/start.sh`, `web/index.html` |

The overlay and backend talk over stdin/stdout using one JSON line per request.

---

## 🐳 Quick start (Docker)

The fastest way to try Bubble on any OS. **Requirements:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose v2), and about 4 GB of free RAM and 5 GB of free disk.

```bash
git clone https://github.com/Murfing/wisprscreen.git
cd wisprscreen
cp .env.example backend/.env      # then open backend/.env and paste your API keys (see below)
docker compose up --build
```

The first build takes 5–15 minutes. It's ready when you see:

```
[start] Open http://localhost:8080 in your browser
```

Open **http://localhost:8080** in Chrome, Edge or Firefox.

**What you'll see:** Docker runs a small Linux computer inside a container. Its screen is shown in your browser tab, with Firefox open on a demo page and Bubble running on top of it. A control bar sits at the top of the page.

| To… | Do this |
|---|---|
| **Ask by voice** | Click **🎤 Speak**, allow the microphone, ask your question, click **■ Stop** |
| **Ask by typing** | Click inside the desktop, press `Ctrl+Shift+G`, type, press Enter |
| **Go to the next step** | Click **Next step** (or `Ctrl+Shift+0` inside the desktop) |
| **Try a different way** | Click **Try another way** (or `Ctrl+Shift+1`) |
| **Stop the app** | `Ctrl+C` in the terminal, or `docker compose down` |

> **Why the browser page records your voice:** the container has no microphone of its own, so the page uses your computer's mic and sends the audio to Bubble inside the container.
>
> **Docker vs native:** in Docker, Bubble guides apps **inside the container's desktop**. To have it guide apps on your own Mac or PC, [run it natively](#-run-natively-on-macos-or-windows).

---

## 🔑 Environment variables and API keys

All settings live in **`backend/.env`**. Copy the template with `cp .env.example backend/.env`. Both `npm start` and `docker compose up` read this file, and keys are passed in at runtime, **never copied into the Docker image**. `.env` is git-ignored.

### API keys you need

| Key | Needed for | Where to get it | Cost |
|---|---|---|---|
| `GEMINI_API_KEY` | **Required.** Planning each step | [Google AI Studio](https://aistudio.google.com/apikey) | Free tier available; paid from $0.30 / 1M input tokens |
| `STT_API_KEY` | Voice, when `STT_PROVIDER` is `sarvam` or `wispr` | Sarvam: [dashboard.sarvam.ai](https://dashboard.sarvam.ai) · Wispr Flow: [api-docs.wisprflow.ai](https://api-docs.wisprflow.ai/) (needs approval) | Sarvam: ₹30 per hour of audio, with free starting credits |

Don't want a second key? Set `STT_PROVIDER=gemini` and voice uses your `GEMINI_API_KEY`.

### All variables

| Variable | Required | Default | What it does |
|---|---|---|---|
| `GEMINI_API_KEY` | **yes** | – | Google Gemini key for step-by-step guidance |
| `STT_PROVIDER` | no | `gemini` | Speech-to-text provider: `sarvam`, `gemini` or `wispr` |
| `STT_API_KEY` | for `sarvam` / `wispr` | – | Key for the speech-to-text provider (falls back to `GEMINI_API_KEY` for `gemini`) |
| `STT_LANGUAGE` | no | auto-detect | Language hint: `hi`, `en`, `ta`, `bn`, `te`, `mr`… |
| `STT_SARVAM_MODE` | no | `transcribe` | Sarvam only: `transcribe` (native script), `codemix` (Hinglish), `translit` (Roman script), `translate` (to English) |
| `STT_SARVAM_MODEL` | no | `saaras:v4` | Override the Sarvam model |
| `STT_GEMINI_MODEL` | no | `gemini-3.6-flash` | Override the Gemini speech model |
| `BUBBLE_PASSWORD` | no | empty | If set, the Docker web page asks for this password (any username). **Set it when deploying publicly** |

### Docker-only settings

Already set in `docker-compose.yml`; change them there if needed.

| Variable | Default | What it does |
|---|---|---|
| `BUBBLE_WEB_PORT` | `8080` | Port of the browser page (hosting services override it with `PORT`) |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | `1440`, `900` | Size of the virtual desktop |
| `START_DEMO_APP` | `firefox` | App opened at start: `firefox`, `mousepad` or `none` |
| `DEMO_URL` | `https://www.wikipedia.org` | Page Firefox opens at start |

### Example `backend/.env`

```env
GEMINI_API_KEY=your_gemini_key
STT_PROVIDER=sarvam
STT_API_KEY=your_sarvam_key
STT_LANGUAGE=
STT_SARVAM_MODE=transcribe
# BUBBLE_PASSWORD=choose-a-password   # only needed for a public deployment
```

---

## 💻 Run natively on macOS or Windows

This is how Bubble is meant to be used: on top of your real desktop, guiding your real apps.

**Requirements:** Python 3.10+ and Node.js 18+.

### macOS

```bash
git clone https://github.com/Murfing/wisprscreen.git
cd wisprscreen/backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
cd ..
npm install
cp .env.example backend/.env      # add your keys
npm start
```

**Give macOS two permissions** to the app you launch Bubble from (Terminal, iTerm or VS Code), in **System Settings → Privacy & Security**:

- **Accessibility:** lets Bubble read the buttons on screen.
- **Microphone:** lets Bubble hear you.

Then quit that app completely and reopen it.

### Windows

```powershell
git clone https://github.com/Murfing/wisprscreen.git
cd wisprscreen\backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements_win.txt
cd ..
npm install
copy .env.example backend\.env     # add your keys
npm start
```

If Windows asks for microphone access, allow it (**Settings → Privacy → Microphone**).

Bubble starts hidden in the background. Press `Ctrl+Shift+G` (`Cmd+Shift+G` on a Mac) in any app to begin.

---

## ⌨️ Hotkeys

On a Mac, use `Cmd` instead of `Ctrl`.

| Hotkey | What it does |
|---|---|
| `Ctrl+Shift+G` | Open Bubble and start listening; press again to send what you said (or just start typing) |
| `Ctrl+Shift+Space` | Start / stop speaking (or click the mic button) |
| `Ctrl+Shift+0` | I did this step, show me the next one |
| `Ctrl+Shift+1` | That didn't work, try a different way |
| `Ctrl+Shift+T` | Toggle click-through mode |
| `Ctrl+Shift+D` | Open developer tools (debugging) |

**How voice works:** your words are transcribed, shown in the box and submitted just like typed text. Recordings stop automatically after 30 seconds, and very short or silent clips are ignored. Typing while Bubble is listening cancels the recording.

---

## 📁 Project structure

```
wisprscreen/
├── main.js                      # Electron main process: window, hotkeys, backend bridge, Docker web bridge
├── renderer.js                  # Overlay UI: prompt bar, drawing the bubble, step loop, voice states
├── voice.js                     # Mic capture → 16 kHz mono WAV
├── index.html, style.css        # Overlay markup and styles
├── backend/
│   ├── main.py                  # Request dispatcher (JSON lines over stdin/stdout)
│   ├── tree_agent.py            # Gemini call: goal + screen elements → next action
│   ├── stt.py                   # Pluggable speech-to-text (Sarvam, Gemini, Wispr Flow)
│   ├── accessibility_tree.py    # Screen reading on macOS
│   ├── accessibility_tree_win.py    # … on Windows
│   ├── accessibility_tree_linux.py  # … on Linux (Docker)
│   └── requirements*.txt        # Python deps per OS
├── Dockerfile                   # Virtual desktop + Bubble image
├── docker-compose.yml           # `docker compose up` entry point
├── docker/start.sh              # Starts desktop, noVNC, demo app, then Bubble
├── web/index.html               # Browser page: desktop view + Speak / Next / Retry
├── .env.example                 # Template for backend/.env
└── TECHNICAL_REPORT.md          # Deep dive into the pipeline
```

**Adding a speech-to-text provider:** write one function `_transcribe_<name>(wav_bytes, language)` in `backend/stt.py` and register it in `PROVIDERS`. The app always sends 16 kHz mono WAV, so nothing else changes.

---

## 📦 Dependencies and costs

| Dependency | Role | Cost (Nov 2026) | Risk and mitigation |
|---|---|---|---|
| Google Gemini (`gemini-3.5-flash-lite`) | Plans each step | $0.30 in / $2.50 out per 1M tokens, plus a free tier | Price changes or rate limits → retries with backoff built in; model name in one place |
| Sarvam AI speech-to-text | Voice in Indian languages | ₹30 per hour of audio, billed per second | Single vendor → switch with `STT_PROVIDER` |
| OS accessibility APIs | Reading the screen | Free | Some apps label buttons poorly → screenshot fallback planned |
| Electron, Chromium, Python | App runtime | Free, open source | Versions pinned in lockfiles |

A typical guided task (about 6 steps plus a 10-second question) costs **under ₹1** in AI fees.

---

## 🔒 Privacy

- Bubble sends the **text labels** of on-screen controls to Gemini, never screenshots.
- Voice clips go only to the speech-to-text provider you choose.
- Bubble never clicks or types on its own.
- `backend/accessibility_tree_dump.json` (the last screen read, kept for debugging) stays on your computer and is git-ignored.

---

## 🛠️ Troubleshooting

| Problem | Fix |
|---|---|
| "Microphone blocked" on Mac | System Settings → Privacy & Security → Microphone → enable your terminal app, then restart it |
| Bubble says no elements found | Give your terminal app **Accessibility** permission (macOS), then restart it |
| "Transcription failed" | Check `STT_API_KEY`, or switch to `STT_PROVIDER=gemini` |
| `Cannot connect to the Docker daemon` | Open Docker Desktop and wait for "Engine running" |
| Docker build stops with `reading from server: EOF` | Docker ran out of disk or memory: free disk space, give Docker ≥4 GB RAM (Settings → Resources), run `docker builder prune -f` |
| `lookup registry-1.docker.io: no such host` | Network/DNS issue: restart Docker Desktop, turn off VPN, or try another network |
| Browser asks for a password at localhost:8080 | `BUBBLE_PASSWORD` is set in `backend/.env`: use it with any username, or remove the line and restart |
| `port is already allocated` | Change `"8080:8080"` to `"8081:8080"` in `docker-compose.yml`, then open port 8081 |
| Red `Failed to connect to the bus` lines in Docker logs | Harmless: Electron looks for a Linux system service that containers don't have |

---

## 🌐 Deploy online (optional)

The Docker image needs one port and about 2 GB of RAM, so it runs on any Docker host. With [Railway](https://railway.com):

1. **New Project → Deploy from GitHub repo →** pick this repo. Railway builds the `Dockerfile`.
2. In the **Variables** tab, add `GEMINI_API_KEY`, `STT_PROVIDER`, `STT_API_KEY` and a `BUBBLE_PASSWORD`.
3. **Settings → Networking → Generate Domain** (target port `8080` if asked).
4. Open the `https://….up.railway.app` link, enter the password (any username), and click **Speak**.

The link uses HTTPS, which browsers require for microphone access. Everyone who opens the link shares one virtual desktop, and usage is billed to your Railway and API accounts.

---

## 🙏 Credits and license

Based on [bubble_v3](https://github.com/1rvinn/bubble_v3) by Irvin (MIT license): the accessibility-tree approach, the overlay and the step-by-step loop are his work. This version adds voice input in Indian languages, Linux/Docker support and a browser-based demo.

Built by [Team names] for Case Guild.
