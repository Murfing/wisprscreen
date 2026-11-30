import sys
import json
import traceback
import time

from tree_agent import generate_next_action

if sys.platform == "win32":
    from accessibility_tree_win import get_accessibility_tree, get_screen_dimensions as _win_screen_dims
elif sys.platform == "darwin":
    from accessibility_tree import get_accessibility_tree
else:  # Linux (Docker image): AT-SPI
    from accessibility_tree_linux import get_accessibility_tree, get_screen_dimensions as _linux_screen_dims

sys.stdout.reconfigure(encoding='utf-8')


def _get_screen_dimensions():
    """
    Returns (width, height) of the primary screen.
    macOS: logical points via NSScreen (same units as AXPosition).
    Windows: physical pixels via GetSystemMetrics (same units as UIA BoundingRectangle).
    In both cases physical/physical == logical/logical so the 0-1 normalisation is correct.
    """
    if sys.platform == "win32":
        return _win_screen_dims()
    if sys.platform != "darwin":
        return _linux_screen_dims()
    from AppKit import NSScreen
    frame = NSScreen.mainScreen().frame()
    return float(frame.size.width), float(frame.size.height)


def process_request(prompt: str, history: list = None) -> dict:
    if history is None:
        history = []

    t0 = time.time()
    print(f"[BACKEND TIMING] Processing started at: {time.strftime('%Y-%m-%d %H:%M:%S')}")
    print(f"[BACKEND TIMING] History: {history}")

    try:
        # Step 1: Capture accessibility tree
        tree_data = get_accessibility_tree()
        elements = tree_data["elements"]
        elements_by_id = tree_data["elements_by_id"]
        app_name = tree_data["app"]

        if not elements:
            return {
                "status": "error",
                "message": f"No interactive elements found in {app_name}. "
                           "The app may not support accessibility.",
                "highlighting_boxes": [],
            }

        # Step 2: Single LLM call — what to do and which element
        result = generate_next_action(prompt, history, elements, app_name)

        if result is None:
            print(f"[BACKEND TIMING] Task complete in {(time.time()-t0)*1000:.1f}ms")
            return {
                "status": "completed",
                "message": "Task completed",
                "highlighting_boxes": [],
            }

        # Step 3: Look up element coordinates
        element_id = result["element_id"]
        element = elements_by_id.get(element_id)
        if not element:
            return {
                "status": "error",
                "message": f"Element id {element_id} not found in accessibility tree.",
                "highlighting_boxes": [],
            }

        # Step 4: Normalise absolute pixel coords → 0-1 fractions
        screen_w, screen_h = _get_screen_dimensions()
        pos  = element["pos"]   # {"x": float, "y": float}
        size = element["size"]  # {"width": float, "height": float}

        x_norm = pos["x"]          / screen_w
        y_norm = pos["y"]          / screen_h
        w_norm = size["width"]     / screen_w
        h_norm = size["height"]    / screen_h

        highlighting_boxes = [{
            "x":          x_norm,
            "y":          y_norm,
            "width":      w_norm,
            "height":     h_norm,
            "element_id": element_id,
            "action":     result["action"],
        }]

        task = {"step": result["step"], "action": result["action"]}

        print(f"[BACKEND TIMING] TOTAL: {(time.time()-t0)*1000:.1f}ms — "
              f"element [{element_id}] '{element.get('title','')}'")

        return {
            "status": "success",
            "highlighting_boxes": highlighting_boxes,
            "task": task,
        }

    except Exception as e:
        print(f"[BACKEND TIMING] Failed after {(time.time()-t0)*1000:.1f}ms", file=sys.stderr)
        traceback.print_exc(file=sys.stderr)
        return {
            "status": "error",
            "message": f"Error: {str(e)}",
            "highlighting_boxes": [],
        }


def transcribe_audio(audio_b64: str) -> dict:
    if not audio_b64:
        return {"status": "error", "message": "No audio received"}
    t0 = time.time()
    try:
        from stt import transcribe  # lazy: a bad STT config must not break text mode
        result = transcribe(audio_b64)
        print(f"[BACKEND TIMING] STT ({result['provider']}) in {(time.time()-t0)*1000:.1f}ms: "
              f"{result['text']!r}")
        return {"status": "success", **result}
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        return {"status": "error", "message": f"Transcription failed: {e}"}


def main():
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
                action = data.get("action")

                if action == "process_request":
                    prompt  = data.get("prompt", "")
                    history = data.get("history", [])
                    result  = process_request(prompt, history)
                elif action == "transcribe":
                    result = transcribe_audio(data.get("audio", ""))
                else:
                    result = {
                        "status": "error",
                        "message": f"Unknown action: {action}",
                        "highlighting_boxes": [],
                    }

                if "request_id" in data:
                    result["request_id"] = data["request_id"]
                print(json.dumps(result))
                sys.stdout.flush()

            except json.JSONDecodeError as e:
                print(json.dumps({
                    "status": "error",
                    "message": f"Invalid JSON: {e}",
                    "highlighting_boxes": [],
                }))
                sys.stdout.flush()

    except KeyboardInterrupt:
        print(json.dumps({"status": "shutdown", "message": "Backend shutting down"}))
        sys.stdout.flush()
    except Exception as e:
        print(json.dumps({
            "status": "error",
            "message": f"Backend error: {str(e)}",
            "highlighting_boxes": [],
        }))
        sys.stdout.flush()


if __name__ == "__main__":
    main()
