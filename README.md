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

create `backend/.env`:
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

### how voice works
- your words are transcribed, shown in the box, and submitted just like typed text. typing still works too.
- recordings stop automatically after 30s. very short or silent clips are ignored.
- the speech-to-text provider is chosen in `backend/.env`. to add one, write one function in `backend/stt.py` and
  register it in `PROVIDERS`. the app always sends 16 kHz mono WAV, so nothing else changes.
