"""
Pluggable speech-to-text.

The frontend always sends 16 kHz mono 16-bit PCM WAV (base64). Every provider
below receives exactly that, so switching provider is a .env change:

    STT_PROVIDER=gemini        # gemini | wispr
    STT_API_KEY=...            # optional for gemini (falls back to GEMINI_API_KEY)
    STT_LANGUAGE=              # optional ISO 639-1 hint, e.g. "hi". Empty = auto-detect

To add a provider: write a function `_transcribe_<name>(wav_bytes, language) -> dict`
returning {"text": str, "language": str | None} and register it in PROVIDERS.
"""
import base64
import json
import os
import urllib.error
import urllib.request
from typing import Dict, Optional

from dotenv import load_dotenv

load_dotenv()

STT_PROVIDER = os.getenv("STT_PROVIDER", "gemini").strip().lower()
STT_API_KEY = os.getenv("STT_API_KEY", "").strip()
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "").strip() or None


# ---------------------------------------------------------------------------
# Gemini
# ---------------------------------------------------------------------------
_GEMINI_MODEL = os.getenv("STT_GEMINI_MODEL", "gemini-2.5-flash")
_gemini_client = None

_GEMINI_PROMPT = (
    "Transcribe this audio exactly as spoken. The speaker is giving an instruction "
    "about using a computer. They may speak English, Hindi, or any other Indian "
    "language, and may mix languages mid-sentence (e.g. Hinglish). Write each word "
    "in the script it is normally written in for that language. Do not translate, "
    "summarise, or answer the request. If there is no speech, return an empty string.\n"
    'Respond with JSON only: {"text": "<transcript>", "language": "<ISO 639-1 code of the main language>"}'
)


def _transcribe_gemini(wav_bytes: bytes, language: Optional[str]) -> Dict:
    global _gemini_client
    from google import genai
    from google.genai import types

    if _gemini_client is None:
        key = STT_API_KEY or os.getenv("GEMINI_API_KEY", "")
        if not key:
            raise EnvironmentError("Set STT_API_KEY or GEMINI_API_KEY for the gemini STT provider.")
        _gemini_client = genai.Client(api_key=key)

    prompt = _GEMINI_PROMPT
    if language:
        prompt += f"\nThe expected main language is '{language}'."

    response = _gemini_client.models.generate_content(
        model=_GEMINI_MODEL,
        contents=[
            types.Part.from_bytes(data=wav_bytes, mime_type="audio/wav"),
            prompt,
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            thinking_config=types.ThinkingConfig(thinking_budget=0),
        ),
    )
    raw = (response.text or "").strip()
    try:
        data = json.loads(raw)
        return {"text": str(data.get("text", "")).strip(), "language": data.get("language")}
    except json.JSONDecodeError:
        # Model ignored the JSON instruction; treat the whole reply as the transcript.
        return {"text": raw, "language": None}


# ---------------------------------------------------------------------------
# Wispr Flow  (https://api-docs.wisprflow.ai/) — needs an approved API key
# ---------------------------------------------------------------------------
_WISPR_URL = os.getenv("STT_WISPR_URL", "https://platform-api.wisprflow.ai/api/v1/dash/api")


def _transcribe_wispr(wav_bytes: bytes, language: Optional[str]) -> Dict:
    if not STT_API_KEY:
        raise EnvironmentError("Set STT_API_KEY to your Wispr Flow API key.")
    body = {
        "audio": base64.b64encode(wav_bytes).decode("ascii"),
        "context": {"app": {"type": "other"}},
    }
    if language:
        body["language"] = [language]

    req = urllib.request.Request(
        _WISPR_URL,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": f"Bearer {STT_API_KEY}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Wispr API error {e.code}: {detail}") from e
    return {"text": (data.get("text") or "").strip(), "language": data.get("detected_language")}


# ---------------------------------------------------------------------------
PROVIDERS = {
    "gemini": _transcribe_gemini,
    "wispr": _transcribe_wispr,
}


def transcribe(audio_b64: str) -> Dict:
    """Transcribe base64 16 kHz mono WAV. Returns {"text", "language", "provider"}."""
    fn = PROVIDERS.get(STT_PROVIDER)
    if fn is None:
        raise ValueError(f"Unknown STT_PROVIDER '{STT_PROVIDER}'. Options: {', '.join(PROVIDERS)}")
    wav_bytes = base64.b64decode(audio_b64)
    result = fn(wav_bytes, STT_LANGUAGE)
    result["provider"] = STT_PROVIDER
    return result
