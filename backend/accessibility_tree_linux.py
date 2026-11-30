"""
Linux accessibility tree capture (AT-SPI), used by the Docker build.

Same contract as accessibility_tree.py (macOS) / accessibility_tree_win.py:
get_accessibility_tree() -> {"app", "pid", "elements", "elements_by_id"}
Each element: {id, role, title, value, placeholder, path, pos, size}
with pos/size in absolute screen pixels (top-left origin).

Requires: gir1.2-atspi-2.0, a running AT-SPI bus, and x11-utils (xprop, xdpyinfo).
"""
import json
import os
import re
import subprocess
import sys
import time
import warnings
from typing import Dict, List, Optional, Tuple

import gi

warnings.filterwarnings("ignore", category=DeprecationWarning)

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

ACTIONABLE_ROLES = {
    "push button", "toggle button", "button", "check box", "radio button",
    "menu item", "check menu item", "radio menu item", "menu",
    "entry", "password text", "text", "search box", "link",
    "combo box", "list item", "page tab", "slider", "spin button",
    "tree item", "table cell", "switch", "label", "static", "heading",
}
ANCESTOR_ROLES = {
    "frame", "window", "dialog", "alert", "tool bar", "menu bar", "menu",
    "page tab list", "page tab", "scroll pane", "split pane", "table", "tree",
    "tree table", "list", "panel", "filler", "document web", "document frame",
    "form", "section", "grouping",
}
TEXT_ROLES = {"label", "static", "heading", "text"}

MAX_DEPTH = 60
MAX_ELEMENTS = 800
MAX_WALK_SECONDS = 8.0
OVERLAY_NAMES = ("electron", "bubble")
IGNORED_WM_CLASSES = ("tint2", "openbox", "xterm-hidden")


# ---------------------------------------------------------------------------
# X11 helpers
# ---------------------------------------------------------------------------

def _run(cmd: List[str]) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout
    except Exception:
        return ""


def get_screen_dimensions() -> Tuple[float, float]:
    out = _run(["xdpyinfo"])
    m = re.search(r"dimensions:\s+(\d+)x(\d+)\s+pixels", out)
    if m:
        return float(m.group(1)), float(m.group(2))
    return float(os.getenv("SCREEN_WIDTH", 1440)), float(os.getenv("SCREEN_HEIGHT", 900))


def _is_overlay(name: str) -> bool:
    n = (name or "").lower()
    return any(o in n for o in OVERLAY_NAMES)


def _overlay_pids() -> set:
    """Our own Electron process is this backend's parent."""
    return {os.getppid()}


def _topmost_window_pid() -> Optional[Tuple[int, str]]:
    """Walk the window stack top-down; return (pid, wm_class) of the first normal,
    non-overlay window."""
    out = _run(["xprop", "-root", "_NET_CLIENT_LIST_STACKING"])
    ids = re.findall(r"0x[0-9a-fA-F]+", out)
    skip_pids = _overlay_pids()
    for wid in reversed(ids):  # list is bottom-to-top
        props = _run(["xprop", "-id", wid, "_NET_WM_PID", "WM_CLASS", "_NET_WM_STATE",
                      "_NET_WM_WINDOW_TYPE"])
        if "_NET_WM_STATE_HIDDEN" in props:
            continue
        if "_NET_WM_WINDOW_TYPE_DOCK" in props or "_NET_WM_WINDOW_TYPE_DESKTOP" in props:
            continue
        pid_m = re.search(r"_NET_WM_PID\(CARDINAL\) = (\d+)", props)
        cls_m = re.search(r'WM_CLASS\(STRING\) = "([^"]*)", "([^"]*)"', props)
        wm_class = cls_m.group(2) if cls_m else ""
        if _is_overlay(wm_class) or wm_class.lower() in IGNORED_WM_CLASSES:
            continue
        if not pid_m:
            continue
        pid = int(pid_m.group(1))
        if pid in skip_pids:
            continue
        return pid, wm_class
    return None


# ---------------------------------------------------------------------------
# AT-SPI helpers
# ---------------------------------------------------------------------------

def _desktop_apps() -> List:
    desktop = Atspi.get_desktop(0)
    apps = []
    for i in range(desktop.get_child_count()):
        try:
            app = desktop.get_child_at_index(i)
            if app is not None:
                apps.append(app)
        except Exception:
            continue
    return apps


def _safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default


def _find_target_app():
    apps = _desktop_apps()
    skip_pids = _overlay_pids()

    # 1) Topmost X11 window -> matching AT-SPI app by pid
    top = _topmost_window_pid()
    if top:
        pid, wm_class = top
        for app in apps:
            if _safe(app.get_process_id) == pid:
                return app, _safe(app.get_name, "") or wm_class
        # Fall back to name match (some toolkits report a helper pid)
        for app in apps:
            name = (_safe(app.get_name, "") or "").lower()
            if wm_class and name and (name in wm_class.lower() or wm_class.lower() in name):
                return app, _safe(app.get_name, "")

    # 2) An app with an ACTIVE frame
    for app in apps:
        if _safe(app.get_process_id) in skip_pids or _is_overlay(_safe(app.get_name, "")):
            continue
        for j in range(_safe(app.get_child_count, 0)):
            win = _safe(lambda: app.get_child_at_index(j))
            if win is not None and _safe(lambda: win.get_state_set().contains(Atspi.StateType.ACTIVE), False):
                return app, _safe(app.get_name, "")

    # 3) First app with a showing window
    for app in apps:
        if _safe(app.get_process_id) in skip_pids or _is_overlay(_safe(app.get_name, "")):
            continue
        for j in range(_safe(app.get_child_count, 0)):
            win = _safe(lambda: app.get_child_at_index(j))
            if win is not None and _safe(lambda: win.get_state_set().contains(Atspi.StateType.SHOWING), False):
                return app, _safe(app.get_name, "")
    return None, ""


def _text_of(node) -> str:
    try:
        text = node.get_text_iface()
        if text is None:
            return ""
        n = text.get_character_count()
        return (text.get_text(0, min(n, 200)) or "").strip()
    except Exception:
        return ""


def _attributes(node) -> Dict[str, str]:
    try:
        return dict(node.get_attributes() or {})
    except Exception:
        return {}


def _label(node, role: str) -> str:
    for getter in (node.get_name, node.get_description):
        v = _safe(getter, "")
        if v and v.strip():
            return v.strip()[:120]
    if role in TEXT_ROLES:
        return _text_of(node)[:120]
    return ""


def _walk(node, out: List[Dict], counter: List[int], crumbs: List[str], depth: int,
          deadline: float) -> None:
    if depth > MAX_DEPTH or len(out) >= MAX_ELEMENTS or time.time() > deadline:
        return
    states = _safe(node.get_state_set)
    if states is None:
        return
    # Hidden subtrees (other tabs, closed menus) are skipped entirely.
    if depth > 0 and not states.contains(Atspi.StateType.SHOWING):
        return

    role = (_safe(node.get_role_name, "") or "").lower()
    label = _label(node, role)

    child_crumbs = crumbs
    if role in ANCESTOR_ROLES and label and (not crumbs or crumbs[-1] != label):
        child_crumbs = crumbs + [label]

    enabled = states.contains(Atspi.StateType.ENABLED) or states.contains(Atspi.StateType.SENSITIVE)
    editable = states.contains(Atspi.StateType.EDITABLE)
    actionable = role in ACTIONABLE_ROLES and (role != "text" or editable)
    if actionable and enabled and states.contains(Atspi.StateType.VISIBLE):
        ext = _safe(lambda: node.get_extents(Atspi.CoordType.SCREEN))
        if ext is not None and ext.width > 0 and ext.height > 0:
            value = _text_of(node) if editable else ""
            if not value:
                v = _safe(lambda: node.get_value_iface())
                if v is not None:
                    value = str(_safe(v.get_current_value, "") or "")
            placeholder = _attributes(node).get("placeholder-text", "")
            if label or value or placeholder or editable:
                out.append({
                    "id": counter[0],
                    "role": role,
                    "title": label,
                    "value": value if value != label else "",
                    "placeholder": placeholder,
                    "path": " > ".join(crumbs),
                    "pos": {"x": float(ext.x), "y": float(ext.y)},
                    "size": {"width": float(ext.width), "height": float(ext.height)},
                })
                counter[0] += 1

    for i in range(_safe(node.get_child_count, 0) or 0):
        child = _safe(lambda: node.get_child_at_index(i))
        if child is not None:
            _walk(child, out, counter, child_crumbs, depth + 1, deadline)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def get_accessibility_tree() -> Dict:
    t0 = time.time()
    app, app_name = _find_target_app()
    if app is None:
        print("[ACCESSIBILITY] No target app found on the AT-SPI bus", file=sys.stderr)
        return {"app": "desktop", "pid": 0, "elements": [], "elements_by_id": {}}

    pid = _safe(app.get_process_id, 0)
    print(f"[ACCESSIBILITY] Capturing tree for: {app_name} (PID {pid})", file=sys.stderr)

    elements: List[Dict] = []
    counter = [1]
    deadline = t0 + MAX_WALK_SECONDS
    for j in range(_safe(app.get_child_count, 0) or 0):
        win = _safe(lambda: app.get_child_at_index(j))
        if win is None:
            continue
        st = _safe(win.get_state_set)
        if st is not None and not st.contains(Atspi.StateType.SHOWING):
            continue
        _walk(win, elements, counter, [], 0, deadline)

    print(f"[ACCESSIBILITY] Found {len(elements)} actionable elements in "
          f"{(time.time() - t0) * 1000:.1f}ms", file=sys.stderr)

    try:
        dump_path = os.path.join(os.path.dirname(__file__), "accessibility_tree_dump.json")
        with open(dump_path, "w") as f:
            json.dump({"app": app_name, "pid": pid, "elements": elements}, f, indent=2)
    except Exception:
        pass

    return {
        "app": app_name,
        "pid": pid,
        "elements": elements,
        "elements_by_id": {e["id"]: e for e in elements},
    }


if __name__ == "__main__":
    tree = get_accessibility_tree()
    print(f"app={tree['app']} elements={len(tree['elements'])}")
    for e in tree["elements"][:40]:
        print(e["id"], e["role"], repr(e["title"]), e["pos"], e["size"], "|", e["path"])
