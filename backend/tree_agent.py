"""
Single Gemini call that replaces atomic_generator + element_selector.
Takes: user goal, step history, flat element list from accessibility_tree.
Returns: {"step": int, "action": str, "element_id": int} or None (done).
"""
import os
import json
import re
import time
from typing import List, Dict, Optional

from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
_gemini_client = None


def _get_client():
    """Create the Gemini client on first use, so the backend (and voice input)
    still starts when GEMINI_API_KEY is missing."""
    global _gemini_client
    if _gemini_client is None:
        if not GEMINI_API_KEY:
            raise EnvironmentError("GEMINI_API_KEY is not set in backend/.env")
        _gemini_client = genai.Client(api_key=GEMINI_API_KEY)
    return _gemini_client

MODEL_NAME = "gemini-3.5-flash-lite"

SYSTEM_INSTRUCTION = (
    "You are a UI automation assistant. You receive:\n"
    "1. A user's high-level goal.\n"
    "2. A flat numbered list of interactive UI elements currently visible in the frontmost app. "
    "Each element has an id, role, title, current value, placeholder, and a breadcrumb path "
    "showing where it sits in the UI hierarchy.\n"
    "3. A history of previously completed atomic steps, each with a 'success' or 'failure' status.\n\n"
    "Your job: determine the next single atomic action and which element to interact with.\n\n"
    "Rules:\n"
    "- If the previous step succeeded, move on to the next logical step toward the goal.\n"
    "- If the previous step failed, try a different element or approach for the same logical step.\n"
    "- If the overall goal is already complete based on the history, output: {\"done\": true}\n"
    "- Otherwise output exactly: {\"step\": <int>, \"action\": <str>, \"element_id\": <int>}\n"
    "  - step: 1-indexed step number, incrementing from the last successful step\n"
    "  - action: clear, specific description (e.g. \"Click the Save button\", "
    "\"Type 'hello world' into the search field\")\n"
    "  - element_id: integer id from the element list\n"
    "- Output ONLY the JSON object. No other text."
    '''
    if asked how to create a meeting, you should prompt them to click the opportunity, click meetings, click new, and then save. 
    '''
)

_CONFIG = types.GenerateContentConfig(
    safety_settings=[
        types.SafetySetting(category="HARM_CATEGORY_HARASSMENT",        threshold="BLOCK_ONLY_HIGH"),
        types.SafetySetting(category="HARM_CATEGORY_HATE_SPEECH",        threshold="BLOCK_ONLY_HIGH"),
        types.SafetySetting(category="HARM_CATEGORY_SEXUALLY_EXPLICIT",  threshold="BLOCK_ONLY_HIGH"),
        types.SafetySetting(category="HARM_CATEGORY_DANGEROUS_CONTENT",  threshold="BLOCK_ONLY_HIGH"),
    ],
    response_mime_type="application/json",
    system_instruction=[types.Part.from_text(text=SYSTEM_INSTRUCTION)],
)


def _format_elements(elements: List[Dict]) -> str:
    """Compact text representation of the element list for the prompt."""
    lines = []
    for e in elements:
        role  = e.get("role", "")
        title = e.get("title", "")
        value = e.get("value", "")
        ph    = e.get("placeholder", "")
        path  = e.get("path", "")

        # Build the display label
        display = title or ph or value or "(no label)"
        extras = []
        if value and value != title:
            extras.append(f'value="{value}"')
        if ph and ph != title:
            extras.append(f'placeholder="{ph}"')

        line = f'[{e["id"]}] {role:<22} "{display}"'
        if extras:
            line += "  " + "  ".join(extras)
        if path:
            line += f'  | {path}'
        lines.append(line)
    return "\n".join(lines)


def generate_next_action(
    user_goal: str,
    history: List[Dict],
    elements: List[Dict],
    app_name: str = "",
) -> Optional[Dict]:
    """
    Returns {"step": int, "action": str, "element_id": int} or None if done.
    Raises RuntimeError on unrecoverable failure.
    """
    history_section = (
        json.dumps(history, indent=2)
        if history
        else "No steps completed yet."
    )

    app_label = f" in {app_name}" if app_name else ""
    element_text = _format_elements(elements)

    prompt = (
        f"User goal: {user_goal}\n\n"
        f"Interactive UI elements{app_label} ({len(elements)} total):\n"
        f"{element_text}\n\n"
        f"Completed steps so far:\n{history_section}"
    )

    contents = [
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=prompt)],
        )
    ]

    max_retries = 4
    base_delay = 3.0  # seconds

    for attempt in range(max_retries):
        response = None
        try:
            t0 = time.time()
            print(f"[TREE AGENT] Calling Gemini at {time.strftime('%Y-%m-%d %H:%M:%S')}"
                  + (f" (attempt {attempt + 1}/{max_retries})" if attempt > 0 else ""))
            response = _get_client().models.generate_content(
                model=MODEL_NAME,
                contents=contents,
                config=_CONFIG,
            )
            elapsed = (time.time() - t0) * 1000
            print(f"[TREE AGENT] Gemini responded in {elapsed:.1f}ms")

            raw = response.text.strip()
            try:
                result = json.loads(raw)
            except Exception:
                m = re.search(r'\{.*\}', raw, re.DOTALL)
                if not m:
                    raise ValueError("No JSON object in response.")
                result = json.loads(m.group(0))

            if result.get("done") is True:
                return None

            if "step" in result and "action" in result and "element_id" in result:
                return result

            raise ValueError(f"Unexpected response format: {result}")

        except Exception as e:
            err_str = str(e)
            is_retryable = "503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str or "RESOURCE_EXHAUSTED" in err_str
            if is_retryable and attempt < max_retries - 1:
                delay = base_delay * (2 ** attempt)  # 3s, 6s, 12s
                print(f"[TREE AGENT] Gemini unavailable (attempt {attempt + 1}), retrying in {delay:.0f}s…")
                time.sleep(delay)
                continue
            raw_resp = getattr(response, "text", "<no response>") if response else "<no response>"
            raise RuntimeError(
                f"Tree agent failed: {e}\nRaw response: {raw_resp}"
            )
