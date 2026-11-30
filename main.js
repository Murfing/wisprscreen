const { app, BrowserWindow, globalShortcut, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';

let win = null;
let pythonProcess = null;
let clickthroughEnabled = false;

function createWindow() {
  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.size;

  // Hide dock on macOS
  if (process.platform === 'darwin' && app.dock) {
    app.dock.hide();
  }

  win = new BrowserWindow({
    width: width,
    height: height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true, // Hidden from taskbar
    hasShadow: false,
    focusable: true,
    backgroundColor: '#00000000', // Fully transparent
    hiddenInMissionControl: true, // macOS only, Electron 25+
    webPreferences: { 
      nodeIntegration: true, 
      contextIsolation: false,
      enableRemoteModule: true
    }
  });

  // Makes window click-through - user can interact with content behind it
  win.setIgnoreMouseEvents(true, { forward: true });
  clickthroughEnabled = true;
  
  // Listen for mouse events that pass through
  win.webContents.on('did-start-loading', () => {
    win.webContents.executeJavaScript(`
      document.addEventListener('mouseup', (e) => {
        // Only detect clicks that are not on our overlay elements
        if (!e.target.closest('.prompt-container') && !e.target.closest('.overlay-container')) {
          // Send IPC message directly since nodeIntegration is enabled
          require('electron').ipcRenderer.send('underlying-app-click');
        }
      }, true);
    `);
  });

  // Suppress DevTools warnings
  win.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (message.includes('Autofill.enable') || message.includes('SharedImageManager')) {
      event.preventDefault();
    }
  });
  win.loadFile('index.html');

  // Hide window initially
  win.hide();

  // Close window when it loses focus (only when not in clickthrough mode)
  win.on('blur', () => {
    console.log('Window blur event triggered, clickthrough enabled:', clickthroughEnabled);
    if (!clickthroughEnabled) {
      console.log('Hiding window due to blur (clickthrough disabled)');
      win.hide();
    } else {
      console.log('Keeping window visible due to clickthrough mode - clicks will pass through');
      // When clickthrough is enabled, keep the window visible and let clicks pass through
      // Don't hide the window - this ensures the overlay stays visible
      // Clear bounding boxes when user clicks through
      win.webContents.send('clear-highlighting');
    }
  });
  
  // Detect clicks on underlying application when in clickthrough mode
  let lastBlurTime = 0;
  let clickDetectionTimeout = null;
  
  win.on('blur', () => {
    if (clickthroughEnabled) {
      lastBlurTime = Date.now();
      
      // Clear any existing timeout
      if (clickDetectionTimeout) {
        clearTimeout(clickDetectionTimeout);
      }
      
      // Set a timeout to detect if this was a click on underlying app
      clickDetectionTimeout = setTimeout(() => {
        // If window is still blurred after a delay, it was likely a click on underlying app
        if (!win.isFocused() && (Date.now() - lastBlurTime) > 50) {
          console.log('Click detected on underlying application - clearing highlighting');
          win.webContents.send('underlying-app-click');
        }
      }, 150); // 150ms delay to distinguish between focus changes and actual clicks
    }
  });
  
  win.on('focus', () => {
    // Clear timeout if window regains focus
    if (clickDetectionTimeout) {
      clearTimeout(clickDetectionTimeout);
      clickDetectionTimeout = null;
    }
  });

  // Debug focus events
  win.on('focus', () => {
    console.log('Window focus event triggered');
  });
}

function startPythonBackend() {
  const backendPath = path.join(__dirname, 'backend');
  const mainPyPath = path.join(backendPath, 'main.py');
  
  // Check if Python backend exists
  if (!fs.existsSync(mainPyPath)) {
    console.error('Python backend not found at:', mainPyPath);
    return;
  }

  // Change to backend directory and start Python process
  const venvPython = isWin
    ? path.join(backendPath, '.venv', 'Scripts', 'python.exe')
    : path.join(backendPath, '.venv', 'bin', 'python');
  const fallbackPython = isWin ? 'python' : 'python3';
  const pythonBin = fs.existsSync(venvPython) ? venvPython : fallbackPython;
  pythonProcess = spawn(pythonBin, ['main.py'], {
    cwd: backendPath,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  pythonProcess.stdout.on('data', (data) => {
    console.log('Python stdout:', data.toString());
  });

  pythonProcess.stderr.on('data', (data) => {
    console.error('Python stderr:', data.toString());
  });

  pythonProcess.on('close', (code) => {
    console.log('Python process exited with code:', code);
  });

  pythonProcess.on('error', (error) => {
    console.error('Python process error:', error);
  });
}

let nextRequestId = 1;

// Send one JSON request to the Python backend and resolve with the JSON line
// that echoes the same request_id (so concurrent requests can't get mixed up).
function sendBackendRequest(payload, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    if (!pythonProcess) {
      reject(new Error('Python backend not running'));
      return;
    }

    if (pythonProcess.killed) {
      reject(new Error('Python backend process has died'));
      return;
    }

    const requestId = nextRequestId++;
    let responseBuffer = '';
    let timeout = null;

    const cleanup = () => {
      clearTimeout(timeout);
      pythonProcess.stdout.removeListener('data', responseHandler);
      pythonProcess.removeListener('error', errorHandler);
    };

    const responseHandler = (data) => {
      responseBuffer += data.toString();
      const lines = responseBuffer.split('\n');
      responseBuffer = lines.pop(); // keep any partial trailing line
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!(line.startsWith('{') && line.endsWith('}'))) continue;
        let response;
        try {
          response = JSON.parse(line);
        } catch (error) {
          console.error('Failed to parse JSON line:', line);
          continue;
        }
        if (response.request_id !== requestId) continue;
        cleanup();
        resolve(response);
        return;
      }
    };

    const errorHandler = (error) => {
      cleanup();
      reject(new Error('Python process error: ' + error.message));
    };

    pythonProcess.stdout.on('data', responseHandler);
    pythonProcess.on('error', errorHandler);

    timeout = setTimeout(() => {
      console.error('Backend request timeout:', payload.action);
      cleanup();
      reject(new Error('Backend processing timeout'));
    }, timeoutMs);

    try {
      pythonProcess.stdin.write(JSON.stringify({ ...payload, request_id: requestId }) + '\n');
    } catch (error) {
      cleanup();
      reject(new Error('Failed to send data to Python backend: ' + error.message));
    }
  });
}

function processRequestWithBackend(prompt, history) {
  return sendBackendRequest({ action: 'process_request', prompt, history });
}

function transcribeWithBackend(audio) {
  return sendBackendRequest({ action: 'transcribe', audio }, 60000);
}

function showOverlay() {
  win.show();
  win.focus();
  clickthroughEnabled = true;
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.send('clickthrough-enabled');
}

function hideOverlay() {
  win.hide();
  clickthroughEnabled = false;
  win.setIgnoreMouseEvents(true, { forward: true });
}

// Show the overlay (if hidden) and ask the renderer to start/stop voice capture.
function toggleVoice() {
  if (!win.isVisible()) {
    showOverlay();
    setTimeout(() => win.webContents.send('toggle-voice'), 50);
  } else {
    win.webContents.send('toggle-voice');
  }
}

app.whenReady().then(async () => {
  // Allow the overlay to use the microphone for voice input.
  const { session, systemPreferences } = require('electron');
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media');
  });
  if (process.platform === 'darwin') {
    try {
      await systemPreferences.askForMediaAccess('microphone');
    } catch (error) {
      console.error('Microphone access request failed:', error);
    }
  }

  createWindow();
  startPythonBackend();

  // Register global shortcut (Ctrl+Shift+Space) - Start / stop voice input
  if (!globalShortcut.register('CommandOrControl+Shift+Space', toggleVoice)) {
    console.error('Could not register Ctrl/Cmd+Shift+Space for voice input (taken by another app?)');
  }

  // Register global shortcut (Ctrl+Shift+G) - one press opens Bubble and starts listening.
  // While Bubble is open the renderer decides what the press means (it knows the voice state):
  // listening -> stop and send, prompt box closed -> start listening, otherwise -> hide Bubble.
  globalShortcut.register('CommandOrControl+Shift+G', () => {
    if (!win.isVisible()) {
      showOverlay();
      setTimeout(() => win.webContents.send('open-and-listen'), 50);
    } else {
      win.webContents.send('open-hotkey');
    }
  });

  ipcMain.on('hide-overlay', () => hideOverlay());
  
  // Register global shortcut (Ctrl+Shift+T) - Toggle clickthrough mode
  globalShortcut.register('CommandOrControl+Shift+T', () => {
    if (win.isVisible()) {
      clickthroughEnabled = !clickthroughEnabled;
      console.log('Clickthrough mode:', clickthroughEnabled ? 'enabled' : 'disabled');
      
      if (clickthroughEnabled) {
        // Enable clickthrough - mouse events pass through to underlying windows
        win.setIgnoreMouseEvents(true, { forward: true });
        win.webContents.send('clickthrough-enabled');
        console.log('Mouse events now pass through to underlying windows');
      } else {
        // Disable clickthrough - mouse events are captured by this window
        win.setIgnoreMouseEvents(false);
        win.webContents.send('clickthrough-disabled');
        console.log('Mouse events now captured by this window');
      }
    } else {
      // If window is not visible, show it and enable clickthrough
      win.show();
      win.focus();
      clickthroughEnabled = true;
      win.setIgnoreMouseEvents(true, { forward: true });
      win.webContents.send('clickthrough-enabled');
      console.log('Window shown and clickthrough enabled');
    }
  });

  // Register global shortcut (Ctrl+Shift+0) - Take new screenshot and process OR mark step as success
  globalShortcut.register('CommandOrControl+Shift+0', async () => {
    console.log('Global shortcut Ctrl+Shift+0 triggered');
    
    if (win.isVisible()) {
      // If window is visible, mark step as success
      console.log('Window is visible, sending mark-step-success IPC message');
      console.log('Window webContents ready:', win.webContents.isLoading() ? 'loading' : 'ready');
      console.log('Window webContents destroyed:', win.webContents.isDestroyed());
      
      try {
        win.webContents.send('mark-step-success');
        console.log('mark-step-success IPC message sent successfully');
        
        // Test IPC communication
        console.log('Sending test IPC message');
        win.webContents.send('test-ipc');
        console.log('test-ipc message sent successfully');
      } catch (error) {
        console.error('Error sending IPC message:', error);
      }
    } else {
      // If window is hidden, show it and trigger new screenshot
      console.log('Window is hidden, showing window and triggering new screenshot');
      try {
        win.show();
        win.focus();

        setTimeout(() => {
          win.webContents.send('trigger-new-process');
        }, 200);
      } catch (error) {
        console.error('Error handling global shortcut:', error);
      }
    }
  });

  // Register global shortcut (Ctrl+Shift+1) - Mark step as failure
  globalShortcut.register('CommandOrControl+Shift+1', () => {
    console.log('Global shortcut Ctrl+Shift+1 (failure) triggered');
    if (win.isVisible()) {
      console.log('Window is visible, sending mark-step-failure IPC message');
      console.log('Window webContents ready:', win.webContents.isLoading() ? 'loading' : 'ready');
      console.log('Window webContents destroyed:', win.webContents.isDestroyed());
      
      try {
        win.webContents.send('mark-step-failure');
        console.log('mark-step-failure IPC message sent successfully');
      } catch (error) {
        console.error('Error sending IPC message:', error);
      }
    } else {
      console.log('Window is not visible, ignoring mark-step-failure');
    }
  });

  // Register global shortcut (Ctrl+Shift+D) - Open Developer Tools for debugging
  globalShortcut.register('CommandOrControl+Shift+D', () => {
    console.log('Global shortcut Ctrl+Shift+D (DevTools) triggered');
    if (win.isVisible()) {
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools();
        console.log('Developer Tools closed');
      } else {
        win.webContents.openDevTools();
        console.log('Developer Tools opened');
      }
    } else {
      console.log('Window not visible, cannot open DevTools');
    }
  });

  // IPC handler for processing requests with backend (accessibility tree based)
  ipcMain.handle('process-request', async (event, data) => {
    try {
      const { prompt, history } = data;

      console.log('IPC process-request:', { prompt, historyLength: (history || []).length });

      win.webContents.send('processing-status', 'Thinking...');

      const result = await processRequestWithBackend(prompt, history || []);

      win.webContents.send('backend-result', result);

      return result;
    } catch (error) {
      console.error('Backend processing error:', error);
      win.webContents.send('backend-error', error.message);
      throw error;
    }
  });

  // IPC handler for voice: renderer sends base64 16 kHz WAV, gets back {status, text, language}
  ipcMain.handle('transcribe-audio', async (event, data) => {
    try {
      return await transcribeWithBackend(data.audio);
    } catch (error) {
      console.error('Transcription error:', error);
      return { status: 'error', message: error.message };
    }
  });

  // IPC handler for clearing highlighting boxes
  ipcMain.handle('clear-highlighting', async () => {
    win.webContents.send('clear-highlighting');
  });

  // IPC handler for getting display info
  ipcMain.handle('get-display-info', async () => {
    const { screen } = require('electron');
    const primaryDisplay = screen.getPrimaryDisplay();
    const allDisplays = screen.getAllDisplays();
    
    // Get the actual window bounds
    const windowBounds = win.getBounds();
    const windowContentBounds = win.getContentBounds();
    
    return {
      primary: {
        size: primaryDisplay.size,
        workArea: primaryDisplay.workArea,
        bounds: primaryDisplay.bounds,
        scaleFactor: primaryDisplay.scaleFactor
      },
      all: allDisplays.map(display => ({
        size: display.size,
        workArea: display.workArea,
        bounds: display.bounds,
        scaleFactor: display.scaleFactor
      })),
      window: {
        bounds: windowBounds,
        contentBounds: windowContentBounds,
        isFullScreen: win.isFullScreen(),
        isMaximized: win.isMaximized()
      }
    };
  });
  
  // IPC handler for toggling clickthrough mode
  ipcMain.handle('toggle-clickthrough', () => {
    clickthroughEnabled = !clickthroughEnabled;
    console.log('IPC: Clickthrough mode:', clickthroughEnabled ? 'enabled' : 'disabled');
    
    if (clickthroughEnabled) {
      // Ensure window is visible and clickthrough is enabled
      if (!win.isVisible()) {
        win.show();
        win.focus();
      }
      win.setIgnoreMouseEvents(true, { forward: true });
      win.webContents.send('clickthrough-enabled');
      console.log('IPC: Mouse events now pass through to underlying windows');
    } else {
      win.setIgnoreMouseEvents(false);
      win.webContents.send('clickthrough-disabled');
      console.log('IPC: Mouse events now captured by this window');
    }
    return clickthroughEnabled;
  });
  
  // IPC handler for underlying app click detection
  ipcMain.on('underlying-app-click', () => {
    console.log('Underlying app click detected via IPC');
    win.webContents.send('underlying-app-click');
  });
  
  // Test IPC communication from renderer
  ipcMain.on('test-renderer-ready', () => {
    console.log('Renderer is ready and communicating!');
    win.webContents.send('test-ipc');
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('before-quit', () => {
  // Clean up Python process
  if (pythonProcess) {
    pythonProcess.kill();
  }
}); 