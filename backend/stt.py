"""
Pluggable speech-to-text.

The frontend always sends 16 kHz mono 16-bit PCM WAV (base64). Every provider
below receives exactly that, so switching provider is a .env change:

    STT_PROVIDER=gemini        # gemini | wispr | sarvam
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
# Sarvam AI  (https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe)
# Built for Indian languages. REST endpoint is meant for clips under ~30 s.
# ---------------------------------------------------------------------------
_SARVAM_URL = os.getenv("STT_SARVAM_URL", "https://api.sarvam.ai/speech-to-text")
_SARVAM_MODEL = os.getenv("STT_SARVAM_MODEL", "saaras:v4")
# transcribe (native script) | codemix (Hinglish-style mixed) | translit (Roman script) | translate (to English)
_SARVAM_MODE = os.getenv("STT_SARVAM_MODE", "transcribe")


def _multipart(fields: Dict[str, str], file_field: str, filename: str, file_bytes: bytes,
               file_type: str):
    boundary = "----bubble" + os.urandom(12).hex()
    parts = []
    for name, value in fields.items():
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode("utf-8")
        )
    parts.append(
        (f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
         f"Content-Type: {file_type}\r\n\r\n").encode("utf-8") + file_bytes + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _transcribe_sarvam(wav_bytes: bytes, language: Optional[str]) -> Dict:
    if not STT_API_KEY:
        raise EnvironmentError("Set STT_API_KEY to your Sarvam API key.")
    if language and "-" not in language:
        language = f"{language}-IN"  # "hi" -> "hi-IN"
    fields = {
        "model": _SARVAM_MODEL,
        "language_code": language or "unknown",  # unknown = auto-detect
    }
    if _SARVAM_MODEL.startswith("saaras"):
        fields["mode"] = _SARVAM_MODE
    body, content_type = _multipart(fields, "file", "speech.wav", wav_bytes, "audio/wav")

    req = urllib.request.Request(
        _SARVAM_URL,
        data=body,
        headers={"api-subscription-key": STT_API_KEY, "Content-Type": content_type},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Sarvam API error {e.code}: {detail}") from e
    return {"text": (data.get("transcript") or "").strip(), "language": data.get("language_code")}


# ---------------------------------------------------------------------------
PROVIDERS = {
    "gemini": _transcribe_gemini,
    "wispr": _transcribe_wispr,
    "sarvam": _transcribe_sarvam,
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
