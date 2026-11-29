"""
macOS accessibility tree capture.
Walks the AX tree of the frontmost non-overlay app,
flattens to numbered actionable elements with breadcrumb paths.
"""
import json
import os
import re
import sys
import time
from typing import Dict, List, Any, Optional, Tuple

ACTIONABLE_ROLES = {
    "AXButton", "AXTextField", "AXTextArea", "AXSearchField",
    "AXLink", "AXCheckBox", "AXRadioButton", "AXMenuItem",
    "AXMenuBarItem", "AXComboBox", "AXPopUpButton", "AXSlider",
    "AXTab", "AXCell", "AXRow", "AXIncrementor",
    "AXDisclosureTriangle", "AXColorWell", "AXDateField",
    "AXMenuButton", "AXToggle", "AXSwitch", "AXStaticText",
}

# Roles that contribute meaningful breadcrumb labels
ANCESTOR_ROLES = {
    "AXWindow", "AXSheet", "AXDialog", "AXToolbar",
    "AXMenuBar", "AXMenu", "AXMenuBarItem",
    "AXSplitGroup", "AXTabGroup", "AXScrollArea",
    "AXTable", "AXOutline", "AXList", "AXBrowser",
    "AXGroup",
}

SCALAR_ATTRS = [
    "AXRole", "AXSubrole", "AXRoleDescription",
    "AXTitle", "AXDescription", "AXValue",
    "AXEnabled", "AXPosition", "AXSize",
    "AXIdentifier", "AXHelp", "AXPlaceholderValue",
]

MAX_DEPTH = 50
OUR_APP_NAME = "Electron"
SYSTEM_APPS = {"Window Server", "Dock", "SystemUIServer", "loginwindow", "Electron",
               "Notification Center", "Control Centre", "Control Center"}


# ---------------------------------------------------------------------------
# AXValue parsing — CGPoint / CGSize come back as opaque strings in pyobjc
# ---------------------------------------------------------------------------

def _parse_ax_point(value) -> Optional[Dict[str, float]]:
    if isinstance(value, dict) and "x" in value and "y" in value:
        return {"x": float(value["x"]), "y": float(value["y"])}
    s = str(value)
    m = re.search(r'x:([0-9.eE+-]+)\s+y:([0-9.eE+-]+)', s)
    if m:
        return {"x": float(m.group(1)), "y": float(m.group(2))}
    try:
        if hasattr(value, "x") and hasattr(value, "y"):
            return {"x": float(value.x), "y": float(value.y)}
    except Exception:
        pass
    return None


def _parse_ax_size(value) -> Optional[Dict[str, float]]:
    if isinstance(value, dict) and "width" in value and "height" in value:
        return {"width": float(value["width"]), "height": float(value["height"])}
    s = str(value)
    m = re.search(r'w:([0-9.eE+-]+)\s+h:([0-9.eE+-]+)', s)
    if m:
        return {"width": float(m.group(1)), "height": float(m.group(2))}
    try:
        if hasattr(value, "width") and hasattr(value, "height"):
            return {"width": float(value.width), "height": float(value.height)}
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# Attribute helpers
# ---------------------------------------------------------------------------

def _get_element_attrs(element) -> Dict[str, Any]:
    from ApplicationServices import (
        AXUIElementCopyAttributeNames,
        AXUIElementCopyAttributeValue,
        kAXErrorSuccess,
    )
    err, names = AXUIElementCopyAttributeNames(element, None)
    if err != kAXErrorSuccess or not names:
        return {}
    names_set = set(names)
    attrs: Dict[str, Any] = {}
    for attr in SCALAR_ATTRS:
        if attr not in names_set:
            continue
        err2, val = AXUIElementCopyAttributeValue(element, attr, None)
        if err2 == kAXErrorSuccess and val is not None:
            attrs[attr] = val  # keep raw for position/size; plain types pass through
    return attrs


def _node_label(attrs: Dict[str, Any]) -> str:
    for key in ("AXTitle", "AXDescription", "AXHelp", "AXPlaceholderValue"):
        v = attrs.get(key)
        if v and isinstance(v, str) and v.strip():
            return v.strip()
    v = attrs.get("AXValue")
    if v and isinstance(v, str) and v.strip():
        return v.strip()[:80]
    return ""


def _is_actionable(attrs: Dict[str, Any]) -> bool:
    role = attrs.get("AXRole", "")
    if role not in ACTIONABLE_ROLES:
        return False
    enabled = attrs.get("AXEnabled")
    if enabled is False:
        return False
    return True


def _ancestor_crumb(attrs: Dict[str, Any]) -> Optional[str]:
    """Return a crumb string for this node if it should appear in a breadcrumb path, else None."""
    role = attrs.get("AXRole", "")
    if role not in ANCESTOR_ROLES:
        return None
    label = _node_label(attrs)
    if label:
        return label
    role_desc = attrs.get("AXRoleDescription", "")
    if role_desc and role_desc not in ("group", ""):
        return role_desc
    return None


# ---------------------------------------------------------------------------
# Tree walk
# ---------------------------------------------------------------------------

def _walk_tree(
    element,
    element_list: List[Dict],
    id_counter: List[int],
    breadcrumb: List[str],
    depth: int = 0,
) -> None:
    from ApplicationServices import (
        AXUIElementCopyAttributeValue,
        kAXErrorSuccess,
    )
    if depth > MAX_DEPTH:
        return

    attrs = _get_element_attrs(element)
    if not attrs:
        return

    # Build breadcrumb for children of this node
    child_breadcrumb = list(breadcrumb)
    crumb = _ancestor_crumb(attrs)
    if crumb and (not child_breadcrumb or child_breadcrumb[-1] != crumb):
        child_breadcrumb.append(crumb)

    if _is_actionable(attrs):
        raw_pos = attrs.get("AXPosition")
        raw_size = attrs.get("AXSize")
        pos = _parse_ax_point(raw_pos) if raw_pos is not None else None
        size = _parse_ax_size(raw_size) if raw_size is not None else None

        if pos and size:
            label = _node_label(attrs)
            value_str = attrs.get("AXValue", "")
            if not isinstance(value_str, str):
                value_str = ""
            placeholder = attrs.get("AXPlaceholderValue", "")
            if not isinstance(placeholder, str):
                placeholder = ""

            element_list.append({
                "id": id_counter[0],
                "role": attrs.get("AXRole", ""),
                "title": label,
                "value": value_str,
                "placeholder": placeholder,
                "path": " > ".join(breadcrumb),  # parent's breadcrumb (not including self)
                "pos": pos,
                "size": size,
            })
            id_counter[0] += 1

    # Recurse into children
    err, children = AXUIElementCopyAttributeValue(element, "AXChildren", None)
    if err == kAXErrorSuccess and children:
        for child in children:
            _walk_tree(child, element_list, id_counter, child_breadcrumb, depth + 1)


# ---------------------------------------------------------------------------
# Target app detection
# ---------------------------------------------------------------------------

def _get_target_pid() -> Tuple[int, str]:
    """
    Returns (pid, app_name) of the frontmost non-overlay app.
    Uses CGWindowList (Z-ordered front-to-back) to find the first
    on-screen window that doesn't belong to our overlay or system processes.
    """
    try:
        from Quartz import (
            CGWindowListCopyWindowInfo,
            kCGWindowListOptionOnScreenOnly,
            kCGNullWindowID,
        )
        window_list = CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly, kCGNullWindowID
        )
        seen_pids = set()
        for window in window_list:
            owner = window.get("kCGWindowOwnerName", "")
            layer = window.get("kCGWindowLayer", 999)
            pid = window.get("kCGWindowOwnerPID")
            if not pid or owner in SYSTEM_APPS:
                continue
            # Normal window layer is 0; our alwaysOnTop overlay is on a higher layer
            if layer == 0 and pid not in seen_pids:
                seen_pids.add(pid)
                return int(pid), str(owner)
    except Exception as e:
        print(f"[ACCESSIBILITY] CGWindowList error: {e}, falling back to NSWorkspace", file=sys.stderr)

    # Fallback: NSWorkspace frontmost app, skip our own
    from AppKit import NSWorkspace
    workspace = NSWorkspace.sharedWorkspace()
    active = workspace.frontmostApplication()
    name = str(active.localizedName())
    pid = int(active.processIdentifier())
    if name == OUR_APP_NAME:
        for app in workspace.runningApplications():
            app_name = str(app.localizedName())
            if app_name != OUR_APP_NAME and int(app.activationPolicy()) == 0:
                return int(app.processIdentifier()), app_name
    return pid, name


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def get_accessibility_tree() -> Dict:
    """
    Returns:
    {
        "app": str,
        "pid": int,
        "elements": [...],          # flat list, id starts at 1
        "elements_by_id": {id: element_dict}
    }
    Each element: {id, role, title, value, placeholder, path, pos, size}
    pos  = {"x": float, "y": float}       — absolute screen coords (top-left origin, pts)
    size = {"width": float, "height": float}
    """
    from ApplicationServices import AXUIElementCreateApplication

    t0 = time.time()
    pid, app_name = _get_target_pid()
    print(f"[ACCESSIBILITY] Capturing tree for: {app_name} (PID {pid})")

    root = AXUIElementCreateApplication(pid)
    element_list: List[Dict] = []
    id_counter = [1]

    _walk_tree(root, element_list, id_counter, breadcrumb=[])

    elements_by_id = {elem["id"]: elem for elem in element_list}
    elapsed = (time.time() - t0) * 1000
    print(f"[ACCESSIBILITY] Found {len(element_list)} actionable elements in {elapsed:.1f}ms")

    dump = {"app": app_name, "pid": pid, "elements": element_list}
    dump_path = os.path.join(os.path.dirname(__file__), "accessibility_tree_dump.json")
    with open(dump_path, "w") as f:
        json.dump(dump, f, indent=2)

    return {
        "app": app_name,
        "pid": pid,
        "elements": element_list,
        "elements_by_id": elements_by_id,
    }
