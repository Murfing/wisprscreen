# Bubble v3 — Technical Report

> **Audience:** AI/ML engineers designing fine-tuning datasets, RAG pipelines, or model specialisation for enterprise deployments.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [System Architecture](#2-system-architecture)
3. [Full Pipeline Walkthrough](#3-full-pipeline-walkthrough)
4. [Data Structures Reference](#4-data-structures-reference)
5. [Accessibility Tree Layer](#5-accessibility-tree-layer)
6. [LLM Integration](#6-llm-integration)
7. [Scroll Action Handling](#7-scroll-action-handling)
8. [Coordinate Normalization](#8-coordinate-normalization)
9. [Frontend Rendering](#9-frontend-rendering)
10. [Configuration & Constants](#10-configuration--constants)
11. [Fine-Tuning & RAG Recommendations](#11-fine-tuning--rag-recommendations)

---

## 1. Project Overview

**Bubble** is a cross-platform (macOS + Windows) AI-powered on-screen assistant. It runs as a fullscreen transparent overlay over any application. When the user presses a hotkey and types a goal, Bubble:

1. Captures a live snapshot of the **accessibility tree** of the frontmost app — a structured list of every interactive UI element (buttons, fields, menus, etc.) with their labels, roles, current values, and screen coordinates.
2. Sends the element list to **Google Gemini 2.5 Flash** alongside the user's goal and any step history.
3. Receives back the next atomic action to take (which element to interact with, and what to do).
4. Draws a **speech-bubble comment box** on screen pointing at that element.
5. The user confirms (Ctrl+Shift+0 = success) or rejects (Ctrl+Shift+1 = retry), and the loop repeats until the goal is complete.

Bubble does **not** automate mouse/keyboard actions — it is a guided step-by-step advisor. The human remains in the loop at every step.

> **v3 vs v4 note:** v3 is a text-only pipeline. It does not capture screenshots or send images to the LLM. All context comes from the accessibility tree and step history. Screenshot multimodal support was added in v4.

### Enterprise Context

Legacy enterprise software (ERP, CRM, HRIS, mainframe terminals, etc.) often has:
- Sparse or poorly labelled accessibility trees
- Non-standard UI frameworks not covered by generic LLM training data
- Proprietary workflows that generic models don't know

The goal of fine-tuning/RAG is to give the Gemini call deep knowledge of specific software, so Bubble can suggest correct steps without hallucinating element names or workflows.

---

## 2. System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  User's Desktop                                                 │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Bubble Electron App (fullscreen transparent overlay)    │   │
│  │                                                          │   │
│  │  ┌─────────────────┐      ┌──────────────────────────┐   │   │
│  │  │  main.js        │      │  renderer.js             │   │   │
│  │  │  (Main Process) │◄────►│  (Renderer Process)      │   │   │
│  │  │                 │ IPC  │                          │   │   │
│  │  │  - Window mgmt  │      │  - Prompt input UI       │   │   │
│  │  │  - Hotkeys      │      │  - Canvas drawing        │   │   │
│  │  │  - Python IPC   │      │  - Step control          │   │   │
│  │  │                 │      │  - Task history          │   │   │
│  │  └────────┬────────┘      └──────────────────────────┘   │   │
│  │           │ stdin/stdout (JSON lines)                    │   │
│  │  ┌────────▼──────────────────────────────────────────┐   │   │
│  │  │  Python Backend  (backend/)                       │   │   │
│  │  │                                                   │   │   │
│  │  │  main.py ──► accessibility_tree[_win].py          │   │   │
│  │  │         └──► tree_agent.py ──► Gemini API         │   │   │
│  │  └───────────────────────────────────────────────────┘   │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                 │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │  Target Application  (any foreground app)               │    │
│  │  e.g. SAP GUI, Salesforce, Oracle, Mainframe terminal   │    │
│  └─────────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────────┘

                        ▲
                        │ HTTPS
                        ▼
              ┌─────────────────┐
              │  Google Gemini  │
              │  2.5 Flash API  │
              └─────────────────┘
```

### Component Summary

| Component | Tech | File | Role |
|-----------|------|------|------|
| Main Process | Node.js / Electron 37 | `main.js` | Window, hotkeys, Python IPC |
| Renderer Process | Vanilla JS | `renderer.js` | UI, canvas drawing, step loop |
| HTML Shell | HTML5 | `index.html` | DOM skeleton |
| Styles | CSS3 | `style.css` | Glassmorphic overlay styling |
| Backend Entry | Python 3 | `backend/main.py` | stdin/stdout dispatcher, orchestrator |
| Action Planner | Python 3 | `backend/tree_agent.py` | Gemini API call, prompt construction |
| macOS Tree | Python 3 | `backend/accessibility_tree.py` | AX API capture |
| Windows Tree | Python 3 | `backend/accessibility_tree_win.py` | UIA capture |

---

## 3. Full Pipeline Walkthrough

```
[1] User presses Ctrl+Shift+G
        │
        ▼
[2] main.js shows Electron window, sends 'focus-input' IPC
        │
        ▼
[3] renderer.js focuses prompt input
        │
        ▼
[4] User types goal + presses Enter
        │
        ▼
[5] renderer.js: clearHighlightingBoxes()  ← canvas is now empty
    renderer.js: ipcRenderer.invoke('process-request', {prompt, history})
        │
        ▼
[6] main.js: process-request IPC handler
    → sends 'processing-status' ("Thinking...") to renderer
    → calls processRequestWithBackend(prompt, history)
    → writes JSON line to pythonProcess.stdin
        │
        ▼
[7] backend/main.py: reads JSON from stdin
    → extracts prompt, history
    → calls process_request(prompt, history)
        │
        ▼
[8] accessibility_tree[_win].py: get_accessibility_tree()
    → detect frontmost non-overlay app (Z-order / CGWindowList)
    → walk entire UIA/AX tree up to depth 20/50
    → filter to actionable roles only
    → return flat list of elements + elements_by_id dict
        │
        ▼
[9] tree_agent.py: generate_next_action(goal, history, elements, app)
    → build text prompt from element list + history
    → call Gemini 2.5 Flash (text-only) with system instruction + prompt
    → retry up to 4× on 503/429 with 3s/6s/12s backoff
    → parse JSON response: {step, action, element_id}  or  {done:true}
        │
        ▼
[10] backend/main.py: look up element_id in elements_by_id
    → normalize coordinates: x/screen_w, y/screen_h, w/screen_w, h/screen_h
    → return JSON to stdout: {status, highlighting_boxes, task}
        │
        ▼
[11] main.js: reads stdout line, sends 'backend-result' IPC to renderer
        │
        ▼
[12] renderer.js: handleBackendResult()
    → if scroll action: drawScrollCommentBox()
    → else: drawHighlightingBoxes() → drawBox() → drawCommentBox()
    → shows "Ctrl+Shift+0 to confirm / Ctrl+Shift+1 to retry"
        │
        ▼
[13] User performs the suggested action on the underlying app
        │
        ├─ Ctrl+Shift+0 (success)
        │       → markStepSuccess(): push {step, action, status:'success'} to history
        │       → startNextStep() → back to step [5] with updated history
        │
        └─ Ctrl+Shift+1 (failure)
                → markStepFailure(): push {step, action, status:'failure'} to history
                → retryCurrentStep() → back to step [5] with updated history

[14] When Gemini returns {done:true}:
    → backend returns {status:'completed'}
    → renderer shows completion notification, resets UI and history
```

---

## 4. Data Structures Reference

### 4.1 stdin Request (Electron → Python)

```json
{
  "action": "process_request",
  "prompt": "Open the customer record for John Smith",
  "history": [
    {
      "step": 1,
      "action": "Click the Search field",
      "status": "success"
    },
    {
      "step": 2,
      "action": "Type 'John Smith' into the search field",
      "status": "failure"
    }
  ]
}
```

| Field | Type | Notes |
|-------|------|-------|
| `action` | `string` | Always `"process_request"` in current version |
| `prompt` | `string` | Raw user goal, no preprocessing |
| `history` | `array` | May be empty `[]` on first step |
| `history[].step` | `int` | 1-indexed |
| `history[].action` | `string` | The action string Gemini suggested |
| `history[].status` | `"success"\|"failure"` | User-confirmed outcome |

### 4.2 stdout Response (Python → Electron)

**Success:**
```json
{
  "status": "success",
  "highlighting_boxes": [
    {
      "x": 0.412,
      "y": 0.237,
      "width": 0.083,
      "height": 0.031,
      "element_id": 14,
      "action": "Click the 'New Record' button"
    }
  ],
  "task": {
    "step": 3,
    "action": "Click the 'New Record' button"
  }
}
```

**Completion:**
```json
{
  "status": "completed",
  "message": "Task completed",
  "highlighting_boxes": []
}
```

**Error:**
```json
{
  "status": "error",
  "message": "No interactive elements found in SAP Logon. The app may not support accessibility.",
  "highlighting_boxes": []
}
```

| Field | Type | Notes |
|-------|------|-------|
| `status` | `"success"\|"completed"\|"error"` | |
| `highlighting_boxes` | `array` | Always present; empty on completion/error |
| `highlighting_boxes[].x/y/width/height` | `float` | 0–1 normalized fractions, top-left origin |
| `highlighting_boxes[].element_id` | `int` | ID from the accessibility tree |
| `highlighting_boxes[].action` | `string` | Human-readable instruction |
| `task.step` | `int` | Current step number |
| `task.action` | `string` | Same as `highlighting_boxes[0].action` |

### 4.3 Accessibility Element Object

Produced by both `accessibility_tree.py` (macOS) and `accessibility_tree_win.py` (Windows). Identical schema.

```json
{
  "id": 14,
  "role": "AXButton",
  "title": "New Record",
  "value": "",
  "placeholder": "",
  "path": "SAP Easy Access > Toolbar",
  "pos": { "x": 843.0, "y": 192.0 },
  "size": { "width": 170.0, "height": 32.0 }
}
```

| Field | Type | macOS source | Windows source |
|-------|------|-------------|---------------|
| `id` | `int` | 1-indexed counter during walk | Same |
| `role` | `string` | `AXRole` attribute | `ControlTypeName` property |
| `title` | `string` | AXTitle → AXDescription → AXHelp → AXPlaceholderValue → AXValue | Name → ValuePattern |
| `value` | `string` | `AXValue` (string-coerced) | `ValuePattern.Value` |
| `placeholder` | `string` | `AXPlaceholderValue` | `LegacyIAccessiblePattern.Description` |
| `path` | `string` | Ancestor names joined by ` > ` | Same |
| `pos.x/y` | `float` | Logical points (NSScreen origin) | Physical pixels (DPI-aware) |
| `size.width/height` | `float` | Logical points | Physical pixels |

### 4.4 Gemini LLM Response

```json
{ "step": 3, "action": "Click the 'New Record' button", "element_id": 14 }
```
or on completion:
```json
{ "done": true }
```

### 4.5 IPC Channels (Electron main ↔ renderer)

| Channel | Direction | Payload | Trigger |
|---------|-----------|---------|---------|
| `process-request` | renderer → main | `{prompt, history}` | User submits prompt |
| `processing-status` | main → renderer | `string` | Before backend call |
| `backend-result` | main → renderer | stdout response object | Backend returns |
| `backend-error` | main → renderer | `string` | Backend throws |
| `clear-highlighting` | main → renderer | — | Various |
| `get-display-info` | renderer → main | — | On init and resize |
| `toggle-clickthrough` | renderer → main | — | UI button |
| `focus-input` | main → renderer | — | After Ctrl+Shift+G |
| `clickthrough-enabled/disabled` | main → renderer | — | Mode change |
| `trigger-new-process` | main → renderer | — | Ctrl+Shift+0 when idle |
| `mark-step-success` | main → renderer | — | Ctrl+Shift+0 mid-task |
| `mark-step-failure` | main → renderer | — | Ctrl+Shift+1 mid-task |
| `underlying-app-click` | bidirectional | — | Click passthrough detected |
| `test-ipc` | main → renderer | — | IPC health check |
| `test-renderer-ready` | renderer → main | — | Startup IPC probe |

---

## 5. Accessibility Tree Layer

### 5.1 macOS — AX API (`accessibility_tree.py`)

**Framework:** `ApplicationServices` (PyObjC) — `AXUIElementCreateApplication(pid)`

**Actionable Roles captured:**
```
AXButton, AXTextField, AXTextArea, AXSearchField, AXLink,
AXCheckBox, AXRadioButton, AXMenuItem, AXMenuBarItem,
AXComboBox, AXPopUpButton, AXSlider, AXTab, AXCell, AXRow,
AXIncrementor, AXDisclosureTriangle, AXColorWell,
AXDateField, AXMenuButton, AXToggle, AXSwitch, AXStaticText
```

**Breadcrumb ancestor roles:**
```
AXWindow, AXSheet, AXDialog, AXToolbar, AXMenuBar, AXMenu,
AXMenuBarItem, AXSplitGroup, AXTabGroup, AXScrollArea,
AXTable, AXOutline, AXList, AXBrowser, AXGroup
```

**Attributes read per element:** `AXRole`, `AXSubrole`, `AXRoleDescription`, `AXTitle`, `AXDescription`, `AXValue`, `AXEnabled`, `AXPosition`, `AXSize`, `AXIdentifier`, `AXHelp`, `AXPlaceholderValue`

**Tree walk:** recursive, max depth 50. Only elements with `AXEnabled = True` and non-zero bounding rect are emitted.

**Coordinate parsing:** `AXPosition` and `AXSize` return opaque objects. Parsing handles three forms:
- Python dict: `{"x": float, "y": float}`
- Opaque string: regex `r'x:([0-9.eE+-]+)\s+y:([0-9.eE+-]+)'`
- Object attributes: `.x`, `.y`

**Target app detection:**
1. `CGWindowListCopyWindowInfo()` — Z-ordered front-to-back
2. Skip windows owned by system apps (Dock, SystemUIServer, loginwindow, etc.)
3. Skip windows on layer ≠ 0 (our Electron overlay)
4. Return PID of first surviving window

**Coordinate units:** Logical points (same as `NSScreen.mainScreen().frame()`). On Retina displays these are half the physical pixel count.

### 5.2 Windows — UIA (`accessibility_tree_win.py`)

**Framework:** `uiautomation` Python package + `win32` APIs

**DPI setup:** `SetProcessDpiAwareness(2)` called at module load. Ensures all metrics are physical pixels.

**Actionable control types:**
```
ButtonControl, EditControl, DocumentControl, ComboBoxControl,
CheckBoxControl, RadioButtonControl, MenuItemControl,
ListItemControl, DataItemControl, HyperlinkControl,
SliderControl, TabItemControl, SplitButtonControl,
TreeItemControl, SpinnerControl, CalendarControl, CustomControl
```

**Breadcrumb ancestor types:**
```
WindowControl, PaneControl, GroupControl, ToolBarControl,
MenuControl, MenuBarControl, TabControl, TableControl,
TreeControl, ListControl, DataGridControl
```

**Target window detection:**
1. `EnumWindows()` → collect all visible, non-trivially-sized top-level windows
2. Build Z-order map from `GetTopWindow()` chain
3. Sort by Z-order (front first)
4. For each candidate, run overlay checks:
   - PID == `os.getppid()` → skip (our Electron main process)
   - `WS_EX_TRANSPARENT` style flag → skip (our overlay sets this)
   - Executable path contains `"electron"` → skip (renderer processes)
5. Return first surviving `(hwnd, pid, title)`

**Tree walk:** iterative via `GetFirstChildControl()` / `GetNextSiblingControl()`. Max depth 20. Cycle detection via `GetRuntimeId()` set (handles virtualised lists in Chrome, VS Code, etc.).

**Coordinate units:** Physical pixels post-DPI-awareness. `BoundingRectangle.left/top/right/bottom` maps directly to physical screen pixels.

### 5.3 Platform Differences

| Concern | macOS | Windows |
|---------|-------|---------|
| API | AX (ApplicationServices) | UIA (uiautomation) |
| Coordinate units | Logical points | Physical pixels |
| Max depth | 50 | 20 |
| Cycle detection | None needed | `GetRuntimeId()` set |
| App detection | CGWindowList Z-order | EnumWindows + Z-sort |
| Overlay exclusion | Layer check (≠ 0) | PID + WS_EX_TRANSPARENT + exe name |
| Label source | AXTitle chain (5 fallbacks) | Name → ValuePattern |
| Value source | AXValue (string-coerced) | ValuePattern.Value |
| Placeholder source | AXPlaceholderValue | LegacyIAccessiblePattern.Description |

---

## 6. LLM Integration

### 6.1 Model

- **Model ID:** `gemini-2.5-flash`
- **Client:** `google.genai.Client` (google-genai Python package)
- **Modality:** Text-only (accessibility tree + history; no screenshot in v3)
- **Response MIME type:** `application/json` (enforced, prevents prose responses)

### 6.2 System Instruction

```
You are a UI automation assistant. You receive:
1. A user's high-level goal.
2. A flat numbered list of interactive UI elements currently visible in the frontmost app.
   Each element has an id, role, title, current value, placeholder, and a breadcrumb path
   showing where it sits in the UI hierarchy.
3. A history of previously completed atomic steps, each with a 'success' or 'failure' status.

Your job: determine the next single atomic action and which element to interact with.

Rules:
- If the previous step succeeded, move on to the next logical step toward the goal.
- If the previous step failed, try a different element or approach for the same logical step.
- If the overall goal is already complete based on the history, output: {"done": true}
- Otherwise output exactly: {"step": <int>, "action": <str>, "element_id": <int>}
  - step: 1-indexed step number, incrementing from the last successful step
  - action: clear, specific description (e.g. "Click the Save button",
    "Type 'hello world' into the search field")
  - element_id: integer id from the element list
- Output ONLY the JSON object. No other text.
```

### 6.3 Prompt Construction

The user-facing prompt sent to Gemini (single text part):

```
User goal: {user_goal}

Interactive UI elements in {app_name} ({N} total):
[{id}] {role:<22} "{title or placeholder or value}"  value="..."  placeholder="..."  | {breadcrumb path}
[{id}] ...

Completed steps so far:
[JSON array of history, or "No steps completed yet."]
```

Element list format example:
```
[1]  AXButton               "Save"                           | Window > Toolbar
[2]  AXTextField            "Search"  placeholder="Search…"  | Window > Search Bar
[3]  AXMenuItem             "File"                           | Menu Bar > File Menu
```

### 6.4 Request Construction

v3 sends a **text-only** request. The `contents` list contains a single `user` turn with one `Part.from_text`:

```python
contents = [
    types.Content(
        role="user",
        parts=[types.Part.from_text(text=prompt)],
    )
]
```

There is no image part. All context for the LLM comes from the formatted element list and step history.

### 6.5 Safety Settings

All four harm categories set to `BLOCK_ONLY_HIGH`:
- `HARM_CATEGORY_HARASSMENT`
- `HARM_CATEGORY_HATE_SPEECH`
- `HARM_CATEGORY_SEXUALLY_EXPLICIT`
- `HARM_CATEGORY_DANGEROUS_CONTENT`

### 6.6 Retry Logic

| Parameter | Value |
|-----------|-------|
| Max attempts | 4 |
| Base delay | 3.0 s |
| Backoff multiplier | 2× exponential |
| Retry delays | 3 s → 6 s → 12 s |
| Retryable error strings | `"503"`, `"UNAVAILABLE"`, `"429"`, `"RESOURCE_EXHAUSTED"` |

Non-retryable errors raise `RuntimeError` immediately, which propagates as `{status: "error"}` to the frontend.

### 6.7 Response Parsing

1. `json.loads(response.text.strip())` — primary
2. Fallback: regex `r'\{.*\}'` with `re.DOTALL` to extract first JSON object from prose
3. Validation: must contain `step`, `action`, `element_id` — or `done: true`

---

## 7. Scroll Action Handling

v3 includes special handling for scroll actions that have no associated target element with screen coordinates.

**Detection:** `handleBackendResult()` in `renderer.js` checks whether `data.task.action` contains the substring `"scroll"` (case-insensitive) before attempting to draw a bounding box.

**Rendering (`drawScrollCommentBox`):**
- Clears canvas.
- Determines direction from `"up"` / `"down"` substring in the action string.
- Positions the comment bubble at the **top** of the viewport (y = 100px) for scroll-up, or the **bottom** (y = viewportHeight − 100px) for scroll-down.
- Anchors horizontally at `viewportWidth / 2`.
- Calls the standard `drawCommentBox()` with the simplified label `"Scroll Up"` or `"Scroll Down"`.
- Calls `showNextStepCue()` so the user sees the step-control prompts.

**Why a special path:** Scroll actions don't map to a discrete element with a bounding rectangle in the accessibility tree. Without this path, coordinate normalization would attempt to draw a box at coordinates `{x:0, y:0}`, placing the bubble incorrectly in the top-left corner.

---

## 8. Coordinate Normalization

The same normalization pipeline runs on both platforms:

```
Raw element coord (abs pixels or logical pts)
        │  ÷ screen_w / screen_h
        ▼
Normalized fraction  (0–1, top-left origin)
        │  sent over JSON
        ▼
Frontend receives fraction + display metadata
        │
        ├─ × screenWidth / screenHeight          → absolute screen coords
        ├─ − contentBounds.x / contentBounds.y   → relative to content area
        └─ × (viewportW / contentBoundsW)         → scaled to canvas viewport
              (viewportH / contentBoundsH)
        ▼
Canvas pixel coordinate  (used by drawCommentBox)
```

### Why both platforms normalize correctly

- **macOS:** AX tree coords and `NSScreen.mainScreen().frame().size` are both in logical points → ratio is correct. Canvas uses `devicePixelRatio` to map logical → physical for Retina.
- **Windows:** DPI awareness set before any API call. Both `GetSystemMetrics` (screen dims) and `BoundingRectangle` (element coords) return physical pixels → ratio is correct.

### Window Decoration Offset

`renderer.js` requests window bounds (`win.getBounds()`) and content bounds (`win.getContentBounds()`) from the main process via `get-display-info`. The difference `contentBounds.y − bounds.y` is the title-bar height. The canvas pipeline subtracts `contentBounds.x/y` from absolute screen coordinates so that element positions are expressed relative to the drawable content area, not the OS window frame.

---

## 9. Frontend Rendering

### 9.1 Canvas Setup

- Element: `<canvas id="overlayCanvas">` fills the entire viewport.
- Context: `2d`, scaled by `window.devicePixelRatio` for crisp rendering on HiDPI.
- CSS size: matches viewport; canvas pixel size = CSS size × devicePixelRatio.
- Cleared by `clearHighlightingBoxes()` before every new request.

### 9.2 Comment Box Anatomy

```
                ┌──────────────────────────────────┐
                │  Click the 'New Record' button   │  ← text, 16px Lato, white
                │  in the toolbar                  │
                └──────────────┬───────────────────┘  ← border-radius 16px
                               │ ▼                    ← tail: 22px wide, 14px tall
                          [target element]
```

| Property | Value |
|----------|-------|
| Background | `rgba(45, 48, 53, 0.95)` |
| Text color | `rgba(255, 255, 255, 0.92)` |
| Font | `16px Lato` |
| Line height | 24px |
| Padding | 16px |
| Border radius | 16px |
| Max width | 70% of viewport width |
| Shadow | blur 10px, offset (0, 2px) |
| Tail | 22px × 14px triangle, centered on element |

### 9.3 Step Control Loop (renderer.js state machine)

```
IDLE
  │  user submits prompt
  ▼
PROCESSING  (isProcessing = true)
  │  backend returns {status:'success'}
  ▼
AWAITING_CONFIRMATION  (comment box visible, nextStepCue shown)
  │
  ├── Ctrl+Shift+0 → markStepSuccess()
  │     push {step, action, status:'success'} to taskHistory[]
  │     clearHighlightingBoxes()
  │     → PROCESSING (startNextStep)
  │
  └── Ctrl+Shift+1 → markStepFailure()
        push {step, action, status:'failure'} to taskHistory[]
        clearHighlightingBoxes()
        → PROCESSING (retryCurrentStep)

PROCESSING  (backend returns {status:'completed'})
  ▼
IDLE  (taskHistory reset, prompt box reappears)
```

**taskHistory** persisted in-memory within a session. Passed to backend on every request so Gemini has full context of what succeeded and failed.

### 9.4 Animated Border

The overlay maintains a permanently visible `<div id="fullscreenBorder">` with:
- **`borderRotate`** animation: 3 s infinite, cycles hue pink → purple → blue → cyan → green → yellow → orange.
- **`borderGlow`** animation: 2 s alternating brightness/blur effect.

The border has `pointer-events: none` in all modes so it never intercepts mouse events meant for the underlying app.

---

## 10. Configuration & Constants

| Constant | Value | File | Line |
|----------|-------|------|------|
| Gemini model | `gemini-2.5-flash` | `backend/tree_agent.py` | 22 |
| Gemini max retries | `4` | `backend/tree_agent.py` | 119 |
| Gemini base retry delay | `3.0 s` | `backend/tree_agent.py` | 120 |
| Retry backoff | `2× exponential` | `backend/tree_agent.py` | 157 |
| Safety threshold (all) | `BLOCK_ONLY_HIGH` | `backend/tree_agent.py` | 49–52 |
| Response MIME type | `application/json` | `backend/tree_agent.py` | 54 |
| Backend timeout | `90,000 ms` | `main.js` | 187 |
| macOS max tree depth | `50` | `backend/accessibility_tree.py` | 36 |
| Windows max tree depth | `20` | `backend/accessibility_tree_win.py` | 49 |
| Label max length | `80 chars` | both tree files | — |
| Comment box font | `16px Lato` | `renderer.js` | 605 |
| Comment box max width | `70% viewport` | `renderer.js` | 608 |
| Comment box padding | `16px` | `renderer.js` | 609 |
| Comment box line height | `24px` | `renderer.js` | 626 |
| Tail width / height | `22px / 14px` | `renderer.js` | 641 / 649 |
| Hotkey: show/hide | `Ctrl+Shift+G` | `main.js` | 224 |
| Hotkey: step success | `Ctrl+Shift+0` | `main.js` | 272 |
| Hotkey: step failure | `Ctrl+Shift+1` | `main.js` | 309 |
| Hotkey: toggle clickthrough | `Ctrl+Shift+T` | `main.js` | 244 |
| Hotkey: DevTools | `Ctrl+Shift+D` | `main.js` | 328 |
| Electron version | `^37.2.4` | `package.json` | 13 |

### Environment Variables

| Variable | Required | Used by |
|----------|----------|---------|
| `GEMINI_API_KEY` | Yes | `backend/tree_agent.py` — loaded via `python-dotenv` from `backend/.env` |

---

## 11. Fine-Tuning & RAG Recommendations

This section is directed at AI/ML engineers building enterprise-specific capabilities on top of Bubble.

### 11.1 Where Generic Models Fall Short

The current Gemini 2.5 Flash call has no knowledge of:
- **Proprietary field names** — e.g. SAP's `T-code` fields, Oracle's module-specific form labels
- **Workflow sequences** — multi-step processes specific to a company's configuration (custom tabs, custom fields, non-standard navigation)
- **App-specific quirks** — legacy apps often expose elements with no label (`title: ""`) or misleading roles
- **Failure patterns** — which elements look right but don't respond, which workflows have traps

### 11.2 RAG: Recommended Attachment Points

RAG (Retrieval-Augmented Generation) can inject app-specific context into the existing prompt at **step [9]** in the pipeline, inside `tree_agent.py`'s `generate_next_action()`, by appending a retrieved context block to the prompt string.

**Retrieval key candidates:**
- `app_name` — match documentation, workflow guides, and known element mappings for that app
- `user_goal` — semantic similarity search to find relevant workflow guides
- Top-N element titles/roles from the current tree — find similar UI states in past sessions

**What to store in a vector DB:**
| Document type | Content | Metadata |
|---------------|---------|----------|
| Workflow guide | Step-by-step instructions for a known task | `{app, goal_type, steps}` |
| Element glossary | `{app, role, title} → human meaning` | `{app, version}` |
| Known failure | `{app, goal, failed_element, reason, correct_element}` | `{app}` |
| Session replay | Full session JSON (goal + history + element snapshot per step) | `{app, outcome}` |

**Injection point in code** (`backend/tree_agent.py`, inside `generate_next_action`):
```python
# After building `prompt`, before building `contents`:
retrieved_context = rag_retrieve(user_goal, app_name, elements[:10])
if retrieved_context:
    prompt = f"Relevant context for {app_name}:\n{retrieved_context}\n\n" + prompt
```

### 11.3 Fine-Tuning: Dataset Shape

For supervised fine-tuning of a model to replace or augment Gemini, each training example should capture one decision point:

```json
{
  "input": {
    "goal": "Create a new purchase order for vendor V001",
    "app": "SAP GUI",
    "elements": [...],
    "history": [
      {"step": 1, "action": "Click Transaction field", "status": "success"},
      {"step": 2, "action": "Type 'ME21N'", "status": "success"}
    ]
  },
  "output": {
    "step": 3,
    "action": "Press Enter to navigate to the Purchase Order creation screen",
    "element_id": 7
  }
}
```

**Dataset collection strategy:** Add a logging hook in `backend/main.py` inside `process_request()` after a successful result is returned. Log the full input to `generate_next_action` and the confirmed outcome (only `status: "success"` examples are clean supervision signal).

### 11.4 Instrumentation to Add for Data Collection

In `backend/main.py`, after `process_request()` returns a `status: "success"` result, write to a JSONL log:

```python
import jsonlines  # pip install jsonlines

def _log_training_example(prompt, history, elements, app_name, result, confirmed_status):
    if confirmed_status != "success":
        return
    record = {
        "goal": prompt,
        "app": app_name,
        "elements": elements,
        "history": history,
        "output": result,
        "timestamp": time.time(),
    }
    with jsonlines.open("training_log.jsonl", mode="a") as writer:
        writer.write(record)
```

The confirmed status (success/failure) comes back from the frontend in the **next** request's history array — so the training log is best built by post-processing session history at task completion.

### 11.5 Known Weak Points in Current Architecture

| Weakness | Impact | Mitigation |
|----------|--------|-----------|
| Elements with `title: ""` | Gemini picks wrong element | Fine-tune on app-specific element glossary; add fallback to `path` field |
| No screenshot / visual context | Gemini cannot see layout, highlighted state, or off-tree content | Add screenshot capture + multimodal Gemini call (implemented in v4) |
| Deep breadcrumb paths | Context window fills quickly on dense UIs | Trim path to last 2 ancestors during formatting |
| Single-element highlighting | User can't see alternate choices | Future: return top-3 candidates with confidence |
| No semantic memory across sessions | Gemini re-discovers the same steps | Session log → RAG → inject past successful paths |
| 503 retries add latency | UX degradation | Fine-tuned smaller model as fallback |
| History grows unbounded | Long sessions exceed context | Summarise history every N steps; keep only last 5 + summary |
| Hardcoded meeting workflow in system prompt | Prompt leaks product-specific logic into the system instruction | Move to RAG-injected context for the relevant app |

### 11.6 Suggested Fine-Tuning Architecture for Enterprise Deployment

```
                        ┌──────────────────────────────────┐
                        │  Enterprise Knowledge Layer       │
                        │                                   │
                        │  Vector DB                        │
                        │  ├── workflow_guides (per app)    │
                        │  ├── element_glossary (per app)   │
                        │  └── session_replays (per goal)   │
                        └──────────────┬───────────────────┘
                                       │ RAG retrieval
                                       ▼
User Goal + Elements ──────────────► Augmented Prompt ──► Gemini 2.5 Flash
                                                           (or fine-tuned model)
                                                                 │
                                                                 ▼
                                                        {step, action, element_id}
```

For a fully offline/on-premise deployment, replace Gemini with a fine-tuned open-weights model (e.g. Qwen2.5-VL, InternVL2, or a text-only model like Mistral/LLaMA for v3's text-only pipeline) served via a local inference endpoint. The `generate_next_action()` function in `backend/tree_agent.py` is the single swap point — its signature and return contract are well-defined and isolated from the rest of the system.

---

*Report generated for Bubble v3. Code base: `/Users/irvinsachdeva/Documents/bubble_v3/`*
