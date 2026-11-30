<p align="center">
  <img src="https://github.com/1rvinn/bubble_v3/blob/main/bubble.jpg?raw=true" alt="Logo"/>
</p>

A voice-first on-screen guide that helps people (like our parents) learn to use a computer.
Ask out loud, in English, Hindi, or any Indian language, "how do I make a video call on WhatsApp?", and Bubble points at
exactly what to click next, one step at a time.

Based on [bubble_v3](https://github.com/1rvinn/bubble_v3) by 1rvinn (MIT), extended with voice input.

---
### setup (windows)
requirements: Python 3.10+, Node.js 18+

```powershell
git clone https://github.com/Murfing/Wispr.git
cd Wispr
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements_win.txt
cd ..
npm install
```

create `backend/.env` (or `cp .env.example backend/.env`):
```
GEMINI_API_KEY=your_gemini_key          # step-by-step guidance (https://aistudio.google.com/apikey)
STT_PROVIDER=sarvam                     # speech-to-text: sarvam | gemini | wispr
STT_API_KEY=your_sarvam_key
STT_LANGUAGE=                           # optional: hi, ta, bn, te, mr ... empty = auto-detect
STT_SARVAM_MODE=transcribe              # transcribe | codemix | translit | translate
```
macOS: same steps, but use `requirements.txt` and `.venv/bin/python`.

### run
```powershell
npm start
```
Bubble starts hidden in the background. Then, in any app:

| hotkey | what it does |
|---|---|
| `Ctrl+Shift+Space` | start speaking / stop speaking (or click the mic button) |
| `Ctrl+Shift+G` | open Bubble and start listening; press again to send what you said (or just start typing) |
| `Ctrl+Shift+0` | I did this step, show the next one |
| `Ctrl+Shift+1` | that didn't work, try a different step |
| `Ctrl+Shift+D` | open dev tools (debugging) |

On a Mac, use `Cmd` instead of `Ctrl`.

---
### run with Docker (any OS)

requirements: [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine + Compose v2)

```bash
git clone https://github.com/Murfing/wisprscreen.git
cd wisprscreen
cp .env.example backend/.env      # then paste your API keys into backend/.env
docker compose up --build
```

Then open **http://localhost:8080** in Chrome, Edge or Firefox.

- You get a Linux desktop in the browser with Firefox open, and Bubble running on top of it.
- **Speak:** click **🎤 Speak** at the top of the page, allow the microphone, ask your question, click **■ Stop**.
  (The container has no microphone of its own, so the page records with your computer's mic and sends the audio to Bubble.)
- **Type:** click into the desktop, press `Ctrl+Shift+G`, type, press Enter.
- **Next step / try again:** the buttons at the top of the page, or `Ctrl+Shift+0` / `Ctrl+Shift+1` inside the desktop.
- `http://localhost:6080` shows the bare desktop without the voice bar.
- Stop with `Ctrl+C`, or `docker compose down`.

In Docker, Bubble guides you through apps **inside the container's desktop** (Firefox by default).
To guide apps on your own Mac or PC, run it natively (above).

### environment variables

Put these in `backend/.env` (template: `.env.example`). Docker reads the same file; keys are never copied into the image.

| variable | required | what it does |
|---|---|---|
| `GEMINI_API_KEY` | **yes** | Google Gemini key for step-by-step guidance. Get one at https://aistudio.google.com/apikey |
| `STT_PROVIDER` | no (default `gemini`) | speech-to-text provider: `sarvam`, `gemini` or `wispr` |
| `STT_API_KEY` | for `sarvam` / `wispr` | key for the STT provider. Sarvam: https://dashboard.sarvam.ai. Not needed for `gemini` (uses `GEMINI_API_KEY`) |
| `STT_LANGUAGE` | no | language hint: `hi`, `ta`, `bn`, `te`, `mr`... empty = auto-detect |
| `STT_SARVAM_MODE` | no (default `transcribe`) | Sarvam only: `transcribe`, `codemix`, `translit`, `translate` |
| `STT_GEMINI_MODEL`, `STT_SARVAM_MODEL` | no | override the STT model names |

Docker-only settings (already set in `docker-compose.yml`):

| variable | default | what it does |
|---|---|---|
| `BUBBLE_WEB_PORT` | `8080` | port of the browser page with the Speak button |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | `1440`, `900` | size of the virtual desktop |
| `START_DEMO_APP` | `firefox` | app opened at start: `firefox`, `mousepad` or `none` |
| `DEMO_URL` | `https://www.wikipedia.org` | page Firefox opens |

### how voice works
- your words are transcribed, shown in the box, and submitted just like typed text. typing still works too.
- recordings stop automatically after 30s. very short or silent clips are ignored.
- the speech-to-text provider is chosen in `backend/.env`. to add one, write one function in `backend/stt.py` and
  register it in `PROVIDERS`. the app always sends 16 kHz mono WAV, so nothing else changes.
