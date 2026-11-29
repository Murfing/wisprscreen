<p align="center">
  <img src="https://github.com/1rvinn/bubble_v3/blob/main/bubble.jpg?raw=true" alt="Logo"/>
</p>

> [!TIP]
> watch the demo [here](https://youtu.be/WdP8bOORbTs)

> [!NOTE]
> working to make bubble faster, multilingual and offline. so it can make an even bigger difference.

---
### instructions to run:
1. clone the repo and cd into it
2. add your Gemini API key to `backend/.env`: `GEMINI_API_KEY=your_key_here`
3. create a virtual env inside `backend/` and install dependencies:
   - macOS: `pip install -r backend/requirements.txt`
   - windows: `pip install -r backend/requirements_win.txt`
4. run `npm install` then `npm start`
5. press `Ctrl/Cmd+Shift+G` to toggle bubble
6. press `Ctrl/Cmd+Shift+0` for the next step, `Ctrl/Cmd+Shift+1` to retry

### voice input
- press `Ctrl/Cmd+Shift+Space` (or click the mic button) to start speaking, press it again to stop. it works from any app, and opens bubble if it's hidden.
- your words are transcribed, shown in the box, and submitted just like typed text. typing still works as before.
- speak in English, Hindi, or any Indian language (mixing is fine). recordings stop automatically after 60s.

speech-to-text provider is configured in `backend/.env` (defaults to Gemini with your existing key):
```
STT_PROVIDER=gemini      # gemini | wispr
STT_API_KEY=             # optional for gemini (uses GEMINI_API_KEY); required for wispr
STT_LANGUAGE=            # optional hint like hi, ta, bn; empty = auto-detect
```
to add another provider, add one function in `backend/stt.py` and register it in `PROVIDERS`. the app always sends 16 kHz mono WAV, so nothing else changes.

