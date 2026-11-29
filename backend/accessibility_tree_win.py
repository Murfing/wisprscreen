"""
Windows accessibility tree capture via UI Automation (uiautomation package).
Walks the UIA tree of the frontmost non-overlay app,
flattens to numbered actionable elements with breadcrumb paths.
Output contract is identical to accessibility_tree.py (macOS).
"""
import json
import os
import sys
import time
import ctypes
from typing import Dict, List, Optional, Tuple

# ── UIA ControlTypeNames that are directly actionable ────────────────────────
ACTIONABLE_ROLES = {
    "ButtonControl", "EditControl", "DocumentControl",
    "ComboBoxControl", "CheckBoxControl", "RadioButtonControl",
    "MenuItemControl", "ListItemControl", "DataItemControl",
    "HyperlinkControl", "SliderControl", "TabItemControl",
    "SplitButtonControl", "TreeItemControl", "SpinnerControl",
    "CalendarControl", "CustomControl",
}

# ── UIA ControlTypeNames that contribute breadcrumb labels ───────────────────
ANCESTOR_ROLES = {
    "WindowControl", "PaneControl", "GroupControl", "ToolBarControl",
    "MenuControl", "MenuBarControl", "TabControl", "TableControl",
    "TreeControl", "ListControl", "DataGridControl",
}

# ── Top-level window classes that are OS chrome, not real apps ───────────────
# NOTE: ApplicationFrameWindow is intentionally absent — UWP apps use it
#       and expose their UIA tree correctly through it.
SKIP_CLASSES = {
    "Shell_TrayWnd",              # taskbar
    "DV2ControlHost",             # start menu
    "WorkerW",                    # desktop wallpaper worker
    "Progman",                    # desktop program manager
    "tooltips_class32",           # tooltips
    "SysShadow",                  # window drop-shadows
    "#32768",                     # context menus (system)
    "Button",                     # taskbar buttons
    "MSCTFIME UI",                # IME UI
    "IME",                        # input method editor
    "Windows.UI.Core.CoreWindow", # UWP shell chrome (touch keyboard, emoji panel)
}

SKIP_TITLES = {"", "Default IME", "MSCTFIME UI"}

MAX_DEPTH = 20

# Captured once at module load — Electron is Python's parent process.
# All Electron BrowserWindow objects share this PID.
_OUR_PARENT_PID: int = os.getppid()


# ── DPI awareness ─────────────────────────────────────────────────────────────
# Must be called before any GetSystemMetrics / BoundingRectangle use so that
# both return physical pixel coordinates (not virtualised logical px).

def _set_dpi_awareness() -> None:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)   # PER_MONITOR_DPI_AWARE
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()    # legacy fallback
        except Exception:
            pass


_set_dpi_awareness()


# ── Screen dimensions ─────────────────────────────────────────────────────────

def get_screen_dimensions() -> Tuple[float, float]:
    """
    Returns (physical_width, physical_height) of the primary screen in pixels.
    DPI awareness must already be set (done at module import above).

    Normalisation note: physical_x / physical_w  ==  logical_x / logical_w
    so these physical dimensions yield correct 0-1 fractions for the renderer.
    """
    w = ctypes.windll.user32.GetSystemMetrics(0)   # SM_CXSCREEN
    h = ctypes.windll.user32.GetSystemMetrics(1)   # SM_CYSCREEN
    return float(w), float(h)


# ── Frontmost app detection ───────────────────────────────────────────────────

def _is_our_overlay(hwnd: int, pid: int) -> bool:
    """
    Returns True if this window is our Electron overlay and should be skipped.
    Two checks:
    1. PID matches the Electron main process (os.getppid()).
    2. Window has WS_EX_TRANSPARENT style — set by setIgnoreMouseEvents(true).
       Normal app windows never have this style; our overlay always does.
    3. Executable name contains "electron" (catches renderer processes whose
       PID differs from the main process PID captured by os.getppid()).
    """
    import win32gui
    import win32con
    import win32process
    import win32api

    if pid == _OUR_PARENT_PID:
        return True

    try:
        ex_style = win32gui.GetWindowLong(hwnd, win32con.GWL_EXSTYLE)
        if ex_style & win32con.WS_EX_TRANSPARENT:
            return True
    except Exception:
        pass

    try:
        handle = win32api.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        exe = win32process.GetModuleFileNameEx(handle, 0).lower()
        win32api.CloseHandle(handle)
        if "electron" in exe:
            return True
    except Exception:
        pass

    return False


def _get_target_hwnd_and_info() -> Tuple[int, int, str]:
    """
    Enumerate all top-level windows via EnumWindows, sort by Z-order,
    and return the frontmost visible non-overlay window.

    Returns (hwnd, pid, window_title).
    """
    import win32gui
    import win32con
    import win32process

    # Collect candidate windows
    candidates: List[Tuple[int, int, str]] = []

    def _cb(hwnd, _):
        try:
            if not win32gui.IsWindowVisible(hwnd):
                return True
            title = win32gui.GetWindowText(hwnd)
            if title in SKIP_TITLES:
                return True
            cls = win32gui.GetClassName(hwnd)
            if cls in SKIP_CLASSES:
                return True
            rect = win32gui.GetWindowRect(hwnd)
            if rect[2] - rect[0] <= 0 or rect[3] - rect[1] <= 0:
                return True
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            candidates.append((hwnd, int(pid), title))
        except Exception:
            pass
        return True

    win32gui.EnumWindows(_cb, None)

    # Build Z-order map (lower index = closer to front)
    z_order: Dict[int, int] = {}
    try:
        cur = win32gui.GetTopWindow(0)
        pos = 0
        while cur:
            z_order[cur] = pos
            pos += 1
            cur = win32gui.GetWindow(cur, win32con.GW_HWNDNEXT)
    except Exception:
        pass

    candidates.sort(key=lambda x: z_order.get(x[0], 999999))

    for hwnd, pid, title in candidates:
        if not _is_our_overlay(hwnd, pid):
            return hwnd, pid, title

    raise RuntimeError("No suitable foreground window found. "
                       "Try focusing the target app before triggering the overlay.")


# ── Label / value helpers ─────────────────────────────────────────────────────

def _node_label(ctrl) -> str:
    """Best human-readable label for a UIA control."""
    try:
        name = (ctrl.Name or "").strip()
        if name:
            return name[:80]
    except Exception:
        pass

    # For editable controls fall back to their current text value
    try:
        ctrl_type = ctrl.ControlTypeName
        if ctrl_type in ("EditControl", "DocumentControl"):
            vp = ctrl.GetValuePattern()
            if vp:
                v = (vp.Value or "").strip()
                if v:
                    return v[:80]
    except Exception:
        pass

    return ""


def _get_value(ctrl) -> str:
    """Current value of the control (text content for edits, selection for combos)."""
    try:
        vp = ctrl.GetValuePattern()
        if vp:
            return (vp.Value or "").strip()
    except Exception:
        pass
    return ""


def _get_placeholder(ctrl) -> str:
    """Placeholder / description text via LegacyIAccessible pattern."""
    try:
        lip = ctrl.GetLegacyIAccessiblePattern()
        if lip:
            return (lip.Description or "").strip()
    except Exception:
        pass
    return ""


def _ancestor_crumb(ctrl) -> Optional[str]:
    """
    Return a breadcrumb label for this control if it is a structural ancestor
    with a meaningful name, else None.
    """
    try:
        if ctrl.ControlTypeName not in ANCESTOR_ROLES:
            return None
        label = _node_label(ctrl)
        return label or None
    except Exception:
        return None


# ── Tree walk ─────────────────────────────────────────────────────────────────

def _walk_tree(
    ctrl,
    element_list: List[Dict],
    id_counter: List[int],
    breadcrumb: List[str],
    depth: int,
    seen_runtimes: set,
) -> None:
    if depth > MAX_DEPTH:
        return

    # Guard against virtualised list cycles (Chrome, VS Code, etc.)
    try:
        rid = tuple(ctrl.GetRuntimeId())
        if rid in seen_runtimes:
            return
        seen_runtimes.add(rid)
    except Exception:
        pass  # if GetRuntimeId fails, continue without cycle detection

    # Read essential properties — skip entire subtree on COM / access error
    try:
        ctrl_type = ctrl.ControlTypeName
        is_enabled = ctrl.IsEnabled
    except Exception:
        return

    # Build breadcrumb for this node's children
    child_breadcrumb = list(breadcrumb)
    crumb = _ancestor_crumb(ctrl)
    if crumb and (not child_breadcrumb or child_breadcrumb[-1] != crumb):
        child_breadcrumb.append(crumb)

    # Emit element if actionable, enabled, and has a visible rect
    if ctrl_type in ACTIONABLE_ROLES and is_enabled:
        try:
            rect = ctrl.BoundingRectangle
            w = rect.right - rect.left
            h = rect.bottom - rect.top
            if w > 0 and h > 0:
                element_list.append({
                    "id":          id_counter[0],
                    "role":        ctrl_type,
                    "title":       _node_label(ctrl),
                    "value":       _get_value(ctrl),
                    "placeholder": _get_placeholder(ctrl),
                    "path":        " > ".join(breadcrumb),
                    "pos":         {"x": float(rect.left), "y": float(rect.top)},
                    "size":        {"width": float(w), "height": float(h)},
                })
                id_counter[0] += 1
        except Exception:
            pass  # BoundingRectangle failed — skip this element, continue walk

    # Recurse into children
    try:
        child = ctrl.GetFirstChildControl()
        while child:
            _walk_tree(child, element_list, id_counter,
                       child_breadcrumb, depth + 1, seen_runtimes)
            try:
                child = child.GetNextSiblingControl()
            except Exception:
                break
    except Exception:
        pass  # child enumeration failed — stop recursion here


# ── Public API ────────────────────────────────────────────────────────────────

def get_accessibility_tree() -> Dict:
    """
    Returns:
    {
        "app": str,
        "pid": int,
        "elements": [...],
        "elements_by_id": {id: element_dict}
    }
    Each element: {id, role, title, value, placeholder, path, pos, size}
    pos  = {"x": float, "y": float}       — physical screen pixel coords
    size = {"width": float, "height": float}
    """
    import uiautomation as auto

    t0 = time.time()
    hwnd, pid, title = _get_target_hwnd_and_info()
    app_name = title  # window title used as app label in the LLM prompt

    print(f"[ACCESSIBILITY] Capturing tree for: {app_name} (PID {pid}, HWND {hwnd})",
          file=sys.stderr)

    root = auto.ControlFromHandle(hwnd)
    if root is None:
        raise RuntimeError(
            f"uiautomation returned no control for HWND {hwnd} ({app_name}). "
            "The app may not expose a UIA tree."
        )

    element_list: List[Dict] = []
    id_counter = [1]
    seen_runtimes: set = set()

    _walk_tree(root, element_list, id_counter,
               breadcrumb=[], depth=0, seen_runtimes=seen_runtimes)

    elements_by_id = {elem["id"]: elem for elem in element_list}
    elapsed = (time.time() - t0) * 1000
    print(f"[ACCESSIBILITY] Found {len(element_list)} actionable elements in {elapsed:.1f}ms",
          file=sys.stderr)

    dump = {"app": app_name, "pid": pid, "elements": element_list}
    dump_path = os.path.join(os.path.dirname(__file__), "accessibility_tree_dump.json")
    with open(dump_path, "w") as f:
        json.dump(dump, f, indent=2)

    return {
        "app":            app_name,
        "pid":            pid,
        "elements":       element_list,
        "elements_by_id": elements_by_id,
    }