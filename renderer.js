const { ipcRenderer } = require('electron');

class BubbleApp {
    constructor() {
        this.initializeElements();
        this.bindEvents();
        this.setupCanvas();
        this.currentPrompt = '';
        this.isProcessing = false;
        this.highlightingBoxes = [];
        this.lastKeyPress = null;
        this.initialPromptEntered = false;
        this.promptBoxShown = false;
        this.workflowStartTime = null; // Add timing variable
        this.taskHistory = []; // Track task history with status
        this.currentTask = null; // Track current task being displayed
        
        // Debug initial state
        console.log('BubbleApp initialized with:', {
            initialPromptEntered: this.initialPromptEntered,
            promptBoxShown: this.promptBoxShown,
            promptContainerClasses: this.promptContainer ? this.promptContainer.className : 'not found'
        });
    }

    initializeElements() {
        this.promptInput = document.getElementById('promptInput');
        this.submitBtn = document.getElementById('submitBtn');
        this.promptBar = document.getElementById('promptBar');
        this.promptContainer = document.getElementById('promptContainer');
        this.overlayCanvas = document.getElementById('overlayCanvas');
        this.overlayContainer = document.getElementById('overlayContainer');
        this.fullscreenBorder = document.getElementById('fullscreenBorder');
        this.loadingIndicator = document.getElementById('loadingIndicator');
        this.statusMessage = document.getElementById('statusMessage');

        // Voice input
        this.micBtn = document.getElementById('micBtn');
        this.voice = new VoiceRecorder({ maxDurationMs: 30000 });
        this.voice.onAutoStop = () => this.stopVoice();
        this.voiceState = 'idle'; // idle | recording | transcribing

        // Ensure prompt container is visible by default for first use
        if (this.promptContainer) {
            this.promptContainer.classList.remove('hidden');
        }
    }

    bindEvents() {
        // Submit button click
        this.submitBtn.addEventListener('click', () => this.handleSubmit());

        // Mic button click (same as the Ctrl/Cmd+Shift+Space hotkey)
        this.micBtn.addEventListener('click', () => this.toggleVoice());

        // Typing while listening means the user would rather type: drop the recording.
        this.promptInput.addEventListener('keydown', (e) => {
            if (this.voiceState !== 'recording') return;
            if (e.key === 'Enter') {
                this.stopVoice();
            } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                this.cancelVoice();
            }
        });

        // The overlay window is click-through, so clicks on the prompt bar (mic/submit
        // buttons) would fall through to the app underneath. Capture the mouse only
        // while the pointer is over the prompt bar.
        this.promptContainer.addEventListener('mouseenter', () => {
            ipcRenderer.send('set-mouse-passthrough', false);
        });
        this.promptContainer.addEventListener('mouseleave', () => {
            ipcRenderer.send('set-mouse-passthrough', true);
        });

        // Enter key in input
        this.promptInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                this.handleSubmit();
            }
        });

        // Settings button
        // this.settingsBtn.addEventListener('click', () => this.handleSettings()); // Removed

        // Input focus
        this.promptInput.addEventListener('focus', () => this.handleInputFocus());
        this.promptInput.addEventListener('blur', () => this.handleInputBlur());

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => this.handleKeyboardShortcuts(e));

        // Window resize events
        window.addEventListener('resize', () => this.handleResize());
        window.addEventListener('orientationchange', () => this.handleResize());

        // Click event to clear bounding boxes
        document.addEventListener('click', (e) => this.handleClick(e));

        // Enable clickthrough for non-interactive elements
        this.setupClickthrough();

        // IPC listeners
        this.setupIPCListeners();
    }
    
    setupClickthrough() {
        // Make overlay container clickthrough
        this.overlayContainer.style.pointerEvents = 'none';
        this.fullscreenBorder.style.pointerEvents = 'none';
        
        // Only allow interaction with prompt container
        this.promptContainer.style.pointerEvents = 'auto';
        
        // Track clickthrough state - enabled by default
        this.clickthroughEnabled = true;
        document.body.classList.add('clickthrough-mode');
        
        console.log('Renderer: Initial clickthrough setup complete');
    }
    
    enableClickthrough() {
        this.clickthroughEnabled = true;
        document.body.classList.add('clickthrough-mode');
        
        // Disable interaction with overlay elements when clickthrough is enabled
        this.overlayContainer.style.pointerEvents = 'none';
        this.fullscreenBorder.style.pointerEvents = 'none';
        
        // Allow interaction with prompt container
        this.promptContainer.style.pointerEvents = 'auto';
        
        console.log('Renderer: Clickthrough enabled');
    }
    
    disableClickthrough() {
        this.clickthroughEnabled = false;
        document.body.classList.remove('clickthrough-mode');
        
        // Allow interaction with all elements when clickthrough is disabled
        this.overlayContainer.style.pointerEvents = 'auto';
        this.fullscreenBorder.style.pointerEvents = 'auto';
        this.promptContainer.style.pointerEvents = 'auto';
        
        console.log('Renderer: Clickthrough disabled');
        this.showStatusMessage('Clickthrough disabled', 'info');
    }
    
    focusInput() {
        if (this.promptInput) {
            // Always show prompt box on first focus, regardless of state
            if (!this.initialPromptEntered) {
                this.showPromptBox();
                this.promptBoxShown = true;
                this.promptInput.focus();
                this.promptInput.select();
                console.log('First time focus - showing prompt box and focusing input');
            } else {
                // For subsequent focuses, just focus the input
                this.promptInput.focus();
                this.promptInput.select();
                console.log('Subsequent focus - input focused and text selected');
            }
        } else {
            console.warn('Prompt input element not found');
        }
    }
    
    async toggleClickthrough() {
        try {
            const isEnabled = await ipcRenderer.invoke('toggle-clickthrough');
            if (isEnabled) {
                this.enableClickthrough();
            } else {
                this.disableClickthrough();
            }
        } catch (error) {
            console.error('Failed to toggle clickthrough:', error);
            this.showStatusMessage('Failed to toggle clickthrough mode', 'error');
        }
    }
    
    handleResize() {
        console.log('Window resized, updating canvas...');
        this.resizeCanvas();
        
        // Redraw any existing highlighting boxes if they exist
        if (this.highlightingBoxes && this.highlightingBoxes.length > 0) {
            this.drawHighlightingBoxes(this.highlightingBoxes);
        }
    }
    
    handleClick(e) {
        // Don't clear boxes if clicking on the prompt container (input, buttons, etc.)
        if (e.target.closest('.prompt-container')) {
            return;
        }
        
        // Clear bounding boxes and task descriptions
        console.log('Click detected - clearing bounding boxes and descriptions');
        this.clearHighlightingBoxes();
    }
    
    // Add method to handle clicks on underlying application
    handleUnderlyingAppClick() {
        console.log('Click detected on underlying application - clearing bounding boxes');
        this.clearHighlightingBoxes();
    }
    
    cleanup() {
        console.log('Cleaning up resources...');
        this.clearCanvas();
        this.highlightingBoxes = [];
        this.isProcessing = false;
        this.showLoading(false);
        
        // Remove event listeners to prevent memory leaks
        if (this.promptInput) {
            this.promptInput.removeEventListener('keypress', this.handleSubmit);
        }
    }

    setupIPCListeners() {
        // Test IPC listener to verify communication
        ipcRenderer.on('test-ipc', () => {
            console.log('TEST: IPC communication is working!');
        });
        
        // Listen for backend results
        ipcRenderer.on('backend-result', (event, data) => {
            this.handleBackendResult(data);
        });

        // Listen for error messages
        ipcRenderer.on('backend-error', (event, error) => {
            this.showStatusMessage(error, 'error');
        });

        // Listen for processing status
        ipcRenderer.on('processing-status', (event, status) => {
            this.updateProcessingStatus(status);
        });
        
        // Voice recorded in the host browser (Docker web page), transcribed by the backend
        ipcRenderer.on('external-voice-status', (event, status) => {
            this.showPromptBox();
            this.loadingIndicator.classList.toggle('listening', status === 'listening');
            this.updateProcessingStatus(status === 'listening'
                ? 'Listening (browser mic)...'
                : 'Understanding what you said...');
            this.showLoading(true);
        });
        ipcRenderer.on('external-transcript', (event, result) => {
            this.loadingIndicator.classList.remove('listening');
            this.showLoading(false);
            this.updateProcessingStatus('Thinking...');
            if (!result || result.status !== 'success') {
                this.showStatusMessage((result && result.message) || 'Transcription failed', 'error');
                return;
            }
            const text = (result.text || '').trim();
            if (!text) {
                this.showStatusMessage("Didn't catch that, please try again", 'info');
                return;
            }
            this.promptInput.value = text;
            this.showStatusMessage(`You said: "${text}"`, 'info');
            this.handleSubmit();
        });

        // Global voice hotkey (Ctrl/Cmd+Shift+Space) from main process
        ipcRenderer.on('toggle-voice', () => {
            this.toggleVoice();
        });

        // Ctrl/Cmd+Shift+G: Bubble was hidden, open it and start listening in one press
        ipcRenderer.on('open-and-listen', () => {
            this.openAndListen();
        });

        // Ctrl/Cmd+Shift+G while Bubble is already visible
        ipcRenderer.on('open-hotkey', () => {
            this.handleOpenHotkey();
        });

        // Listen for focus input command
        ipcRenderer.on('focus-input', () => {
            this.focusInput();
        });
        
        // Listen for clickthrough mode changes
        ipcRenderer.on('clickthrough-enabled', () => {
            this.enableClickthrough();
        });
        
        ipcRenderer.on('clickthrough-disabled', () => {
            this.disableClickthrough();
        });
        
        // Listen for global shortcut trigger
        ipcRenderer.on('trigger-new-process', () => {
            console.log('Received trigger-new-process from main process');
            this.handleClearAndReprocess();
        });
        
        // Listen for clear highlighting command
        ipcRenderer.on('clear-highlighting', () => {
            console.log('Received clear-highlighting command from main process');
            this.clearHighlightingBoxes();
        });
        
        // Listen for underlying app click detection
        ipcRenderer.on('underlying-app-click', () => {
            console.log('Received underlying-app-click from main process');
            this.handleUnderlyingAppClick();
        });
        
        // Listen for step control commands
        ipcRenderer.on('mark-step-success', () => {
            console.log('=== MARK STEP SUCCESS IPC RECEIVED ===');
            console.log('Received mark-step-success from main process');
            console.log('Current task:', this.currentTask);
            console.log('Is processing:', this.isProcessing);
            console.log('Task history:', this.taskHistory);
            console.log('About to call markStepSuccess()');
            this.markStepSuccess();
            console.log('=== MARK STEP SUCCESS IPC HANDLED ===');
        });
        
        ipcRenderer.on('mark-step-failure', () => {
            console.log('=== MARK STEP FAILURE IPC RECEIVED ===');
            console.log('Received mark-step-failure from main process');
            console.log('Current task:', this.currentTask);
            console.log('Is processing:', this.isProcessing);
            console.log('Task history:', this.taskHistory);
            console.log('About to call markStepFailure()');
            this.markStepFailure();
            console.log('=== MARK STEP FAILURE IPC HANDLED ===');
        });
    }

    setupCanvas() {
        this.ctx = this.overlayCanvas.getContext('2d');
        this.resizeCanvas();
        window.addEventListener('resize', () => this.resizeCanvas());
        
        // Get actual display info from Electron
        this.getDisplayInfo();
        
        // Canvas setup complete
    }
    
    async getDisplayInfo() {
        try {
            // Try to get display info from Electron main process
            const displayInfo = await ipcRenderer.invoke('get-display-info');
            console.log('Display info from Electron:', displayInfo);
            
            // Use the primary display dimensions if available
            if (displayInfo.primary && displayInfo.primary.size) {
                this.screenWidth = displayInfo.primary.size.width;
                this.screenHeight = displayInfo.primary.size.height;
                console.log('Using Electron display dimensions:', { width: this.screenWidth, height: this.screenHeight });
            }
            
            // Store window bounds for coordinate calculations
            if (displayInfo.window) {
                this.windowBounds = displayInfo.window.bounds;
                this.windowContentBounds = displayInfo.window.contentBounds;
                console.log('Window bounds:', this.windowBounds);
                console.log('Window content bounds:', this.windowContentBounds);
                
                // Log the difference between bounds and content bounds for debugging
                if (this.windowBounds && this.windowContentBounds) {
                    const titleBarHeight = this.windowContentBounds.y - this.windowBounds.y;
                    console.log('Title bar height:', titleBarHeight);
                    console.log('Bounds difference:', {
                        x: this.windowContentBounds.x - this.windowBounds.x,
                        y: this.windowContentBounds.y - this.windowBounds.y,
                        width: this.windowBounds.width - this.windowContentBounds.width,
                        height: this.windowBounds.height - this.windowContentBounds.height
                    });
                }
            }
            
            return displayInfo;
        } catch (error) {
            console.log('Could not get display info from Electron, using window.screen');
            return null;
        }
    }
    


    resizeCanvas() {
        if (!this.overlayCanvas) {
            console.warn('Canvas not available for resizing');
            return;
        }

        // Get the device pixel ratio for high-DPI displays
        const devicePixelRatio = window.devicePixelRatio || 1;
        
        // Get the viewport dimensions (what the canvas should actually display)
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        
        // Get screen dimensions for reference
        const screenWidth = window.screen.width;
        const screenHeight = window.screen.height;
        
        // Set canvas size accounting for device pixel ratio
        this.overlayCanvas.width = viewportWidth * devicePixelRatio;
        this.overlayCanvas.height = viewportHeight * devicePixelRatio;
        
        // Set the CSS size to match the viewport
        this.overlayCanvas.style.width = `${viewportWidth}px`;
        this.overlayCanvas.style.height = `${viewportHeight}px`;
        
        // Scale the context to account for the device pixel ratio
        const ctx = this.overlayCanvas.getContext('2d');
        ctx.scale(devicePixelRatio, devicePixelRatio);
        
        // Also update the overlay container size (should already be 100vw/100vh in CSS)
        this.overlayContainer.style.width = `${viewportWidth}px`;
        this.overlayContainer.style.height = `${viewportHeight}px`;
        
        // Store both dimensions for use in drawing
        this.screenWidth = screenWidth;
        this.screenHeight = screenHeight;
        this.viewportWidth = viewportWidth;
        this.viewportHeight = viewportHeight;
        this.devicePixelRatio = devicePixelRatio;
        
        // Update window bounds if not already set
        if (!this.windowBounds) {
            this.getDisplayInfo();
        }
        
        console.log('Canvas resized to:', {
            width: this.overlayCanvas.width,
            height: this.overlayCanvas.height,
            cssWidth: this.overlayCanvas.style.width,
            cssHeight: this.overlayCanvas.style.height,
            viewport: { width: viewportWidth, height: viewportHeight },
            screen: { width: screenWidth, height: screenHeight },
            window: { width: window.innerWidth, height: window.innerHeight },
            availScreen: { width: window.screen.availWidth, height: window.screen.availHeight },
            devicePixelRatio: devicePixelRatio
        });
    }

    handleSubmit() {
        const prompt = this.promptInput.value.trim();
        if (!prompt || this.isProcessing) return;

        // Start timing for the entire workflow
        this.workflowStartTime = Date.now();
        console.log(`[TIMING] Workflow started at: ${new Date(this.workflowStartTime).toISOString()}`);

        this.currentPrompt = prompt;
        this.initialPromptEntered = true;
        this.isProcessing = true;
        this.showLoading(true);
        this.clearHighlightingBoxes();
        this.taskHistory = []; // Reset history for new workflow

        // Hide prompt box after first use and keep it hidden
        this.hidePromptBox();
        this.promptBoxShown = false;

        // Start processing workflow
        this.startProcessingWorkflow();
    }

    async startProcessingWorkflow() {
        try {
            const t0 = Date.now();
            console.log(`[TIMING] Processing workflow started at: ${new Date(t0).toISOString()}`);

            await this.sendToBackend();

            console.log(`[TIMING] sendToBackend returned in ${Date.now() - t0}ms`);
        } catch (error) {
            console.error('Processing workflow error:', error);
            this.showStatusMessage('Failed to process request', 'error');
            this.showLoading(false);
            this.isProcessing = false;
        }
    }
    
    hidePromptBox() {
        console.log('Hiding prompt box');
        this.promptContainer.classList.add('hidden');
    }
    
    showPromptBox() {
        console.log('Showing prompt box');
        this.promptContainer.classList.remove('hidden');
        // Force a reflow to ensure the change takes effect
        this.promptContainer.offsetHeight;
        console.log('Prompt container classes after show:', this.promptContainer.className);
    }

    async sendToBackend() {
        try {
            console.log('Sending to backend — prompt:', this.currentPrompt, 'history:', this.taskHistory);
            const result = await ipcRenderer.invoke('process-request', {
                prompt: this.currentPrompt,
                history: this.taskHistory,
            });
            return result;
        } catch (error) {
            throw new Error('Processing failed: ' + error.message);
        }
    }

    async handleBackendResult(data) {
        this.showLoading(false);
        this.isProcessing = false;

        const resultTime = Date.now();
        console.log(`[TIMING] Backend result received at: ${new Date(resultTime).toISOString()}`);
        if (this.workflowStartTime) {
            console.log(`[TIMING] Total time from workflow start to result: ${resultTime - this.workflowStartTime}ms`);
        }

        console.log('Backend result received:', data);
        console.log('Data type:', typeof data);
        console.log('Data keys:', Object.keys(data));
        console.log('highlighting_boxes:', data.highlighting_boxes);
        console.log('highlightingBoxes:', data.highlightingBoxes);

        // Check if the task is completed
        if (data.status === 'completed') {
            console.log('Task completed - showing completion notification');
            this.showCompletionNotification(data.message || 'Task completed successfully!');
            
            // Clear history and current task
            this.taskHistory = [];
            this.currentTask = null;
            
            // Reset the workflow state
            this.initialPromptEntered = false;
            this.currentPrompt = '';
            if (this.promptInput) {
                this.promptInput.value = ''; // Clear the input field
            }
            
            // Show the prompt box again after a short delay (after notification is shown)
            setTimeout(() => {
                this.promptBoxShown = false; // Reset this so showPromptBox will work
                this.showPromptBox();
                this.focusInput(); // Focus the input for immediate typing
            }, 1000);
            
            return;
        }

        // Check for both possible property names
        const boxes = data.highlighting_boxes || data.highlightingBoxes;
        
        // Check if this is a scroll action
        if (data.task && data.task.action && (data.task.action.toLowerCase().includes('scroll'))) {
            console.log('Scroll action detected:', data.task.action);
            this.drawScrollCommentBox(data.task.action);
            return;
        }
        
        if (boxes && Array.isArray(boxes) && boxes.length > 0) {
            console.log('Drawing highlighting boxes:', boxes);
            console.log('Current viewport dimensions:', {
                viewportWidth: this.viewportWidth || window.innerWidth,
                viewportHeight: this.viewportHeight || window.innerHeight,
                screenWidth: this.screenWidth || window.screen.width,
                screenHeight: this.screenHeight || window.screen.height
            });
            
            // Store current task for step control
            if (data.task) {
                this.currentTask = data.task;
                console.log('Current task set for step control:', this.currentTask);
            } else {
                console.log('No task data in backend result');
            }
            
            // Display step description if available
            let stepInfo = null;
            if (data.task && data.task.step && data.task.action) {
                stepInfo = { step: data.task.step, action: data.task.action };
            } else if (data.task && data.task.action) {
                stepInfo = { action: data.task.action };
            }
            
            // Animate border shrinking to bounding boxes
            const drawStartTime = Date.now();
            console.log(`[TIMING] Starting to draw bounding boxes at: ${new Date(drawStartTime).toISOString()}`);
            await this.animateBorderToBoxes(boxes, stepInfo);
            const drawEndTime = Date.now();
            console.log(`[TIMING] Bounding boxes drawn in: ${drawEndTime - drawStartTime}ms`);
            
            // Final timing summary
            if (this.workflowStartTime) {
                const totalTime = drawEndTime - this.workflowStartTime;
                console.log(`[TIMING] TOTAL TIME from prompt/trigger to bounding box drawn: ${totalTime}ms`);
                console.log(`[TIMING] Workflow completed at: ${new Date(drawEndTime).toISOString()}`);
            }
            

        } else {
            console.log('No highlighting boxes found in data. Available keys:', Object.keys(data));
            if (data.status === 'error') {
                // Surface backend errors (missing key, no accessible elements, ...) and let the user try again
                this.showStatusMessage(data.message || 'Something went wrong', 'error');
                this.initialPromptEntered = false;
                this.showPromptBox();
                this.focusInput();
            }
        }
    }
    
    async animateBorderToBoxes(boxes, stepInfo = null) {
        console.log('Animating border to bounding boxes');
        
        // Border is always visible now, just draw the highlighting boxes
        await this.drawHighlightingBoxes(boxes, stepInfo);
    }

    async drawHighlightingBoxes(boxes, stepInfo = null) {
        // Ensure canvas is properly sized before drawing
        this.resizeCanvas();
        this.clearCanvas();
        
        for (let i = 0; i < boxes.length; i++) {
            await this.drawBox(boxes[i], i, stepInfo);
        }
    }

    async drawBox(box, index, stepInfo = null) {
        const { x, y, width, height } = box;
        // Use stored dimensions or fall back to current values
        const viewportWidth = this.viewportWidth || window.innerWidth;
        const viewportHeight = this.viewportHeight || window.innerHeight;
        const screenWidth = this.screenWidth || window.screen.width;
        const screenHeight = this.screenHeight || window.screen.height;
        
        // Use content bounds instead of window bounds to account for window decorations
        const contentBounds = this.windowContentBounds || this.windowBounds || { x: 0, y: 0, width: screenWidth, height: screenHeight };
        
        // Calculate the absolute screen coordinates
        const absScreenX = x * screenWidth;
        const absScreenY = y * screenHeight;
        const absScreenWidth = width * screenWidth;
        const absScreenHeight = height * screenHeight;
        
        // Calculate the position relative to the content area (excluding window decorations)
        const relX = absScreenX - contentBounds.x;
        const relY = absScreenY - contentBounds.y;
        
        // Calculate scaling factors between window content area and viewport
        const scaleX = viewportWidth / contentBounds.width;
        const scaleY = viewportHeight / contentBounds.height;
        // Scale to viewport
        const scaledX = Math.round(relX * scaleX);
        const scaledY = Math.round(relY * scaleY);
        const scaledWidth = Math.round(absScreenWidth * scaleX);
        const scaledHeight = Math.round(absScreenHeight * scaleY);
        // Center-top of the element
        const anchorX = scaledX + scaledWidth / 2;
        const anchorY = scaledY;
        // Draw only the comment/task box with a connecting line
        if (stepInfo) {
            this.drawCommentBox(anchorX, anchorY, stepInfo.action);
            this.showNextStepCue();
        }
    }

    drawCommentBox(anchorX, anchorY, text) {
        // Settings for the comment box
        const ctx = this.ctx;
        const font = '16px Lato';
        ctx.font = font;
        const viewportWidth = this.viewportWidth || window.innerWidth;
        const maxWidth = Math.floor(viewportWidth * 0.7);
        const padding = 16;
        // Word wrap
        const words = text.split(' ');
        let lines = [];
        let currentLine = '';
        for (let i = 0; i < words.length; i++) {
            const testLine = currentLine ? currentLine + ' ' + words[i] : words[i];
            const testWidth = ctx.measureText(testLine).width;
            if (testWidth > maxWidth && currentLine) {
                lines.push(currentLine);
                currentLine = words[i];
            } else {
                currentLine = testLine;
            }
        }
        if (currentLine) lines.push(currentLine);
        // Calculate box size
        const lineHeight = 24;
        const boxWidth = Math.min(
            maxWidth,
            Math.max(...lines.map(line => ctx.measureText(line).width)) + padding * 2
        );
        const boxHeight = lines.length * lineHeight + padding * 2;
        // Position the box above the anchor point
        let boxX = anchorX - boxWidth / 2;
        const boxY = anchorY - boxHeight - 24; // 24px gap above the element
        // Clamp boxX so the box stays within the viewport
        const minX = 8; // 8px margin from left
        const maxX = viewportWidth - boxWidth - 8; // 8px margin from right
        if (boxX < minX) boxX = minX;
        if (boxX > maxX) boxX = maxX;
        // Adjust tailX so it still points to anchorX, but doesn't go outside the box
        const tailWidth = 22;
        let tailX = anchorX;
        if (tailX < boxX + tailWidth / 2) tailX = boxX + tailWidth / 2;
        if (tailX > boxX + boxWidth - tailWidth / 2) tailX = boxX + boxWidth - tailWidth / 2;
        // Draw seamless speech bubble (rounded rect + tail as one path)
        ctx.save();
        ctx.beginPath();
        const radius = 16;
        const tailHeight = 14;
        // Top left corner
        ctx.moveTo(boxX + radius, boxY);
        // Top edge
        ctx.lineTo(boxX + boxWidth - radius, boxY);
        // Top right corner
        ctx.quadraticCurveTo(boxX + boxWidth, boxY, boxX + boxWidth, boxY + radius);
        // Right edge
        ctx.lineTo(boxX + boxWidth, boxY + boxHeight - radius);
        // Bottom right corner
        ctx.quadraticCurveTo(boxX + boxWidth, boxY + boxHeight, boxX + boxWidth - radius, boxY + boxHeight);
        // Bottom edge to right of tail
        ctx.lineTo(tailX + tailWidth / 2, boxY + boxHeight);
        // Tail (downward triangle, seamlessly connected)
        ctx.lineTo(tailX, boxY + boxHeight + tailHeight);
        ctx.lineTo(tailX - tailWidth / 2, boxY + boxHeight);
        // Bottom edge to left
        ctx.lineTo(boxX + radius, boxY + boxHeight);
        // Bottom left corner
        ctx.quadraticCurveTo(boxX, boxY + boxHeight, boxX, boxY + boxHeight - radius);
        // Left edge
        ctx.lineTo(boxX, boxY + radius);
        // Top left corner
        ctx.quadraticCurveTo(boxX, boxY, boxX + radius, boxY);
        ctx.closePath();
        // Fill with dark grey background (matching "Thinking..." box)
        ctx.fillStyle = 'rgba(45, 48, 53, 0.95)';
        ctx.shadowColor = 'rgba(0,0,0,0.3)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 2;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.restore();
        // Draw text
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < lines.length; i++) {
            ctx.fillText(lines[i], boxX + boxWidth / 2, boxY + padding + lineHeight / 2 + i * lineHeight);
        }
        ctx.restore();
    }

    drawScrollCommentBox(action) {
        console.log('Drawing scroll comment box for action:', action);
        
        // Clear any existing highlighting
        this.clearCanvas();
        
        const viewportWidth = this.viewportWidth || window.innerWidth;
        const viewportHeight = this.viewportHeight || window.innerHeight;
        
        // Determine scroll direction
        const isScrollUp = action.toLowerCase().includes('up');
        const isScrollDown = action.toLowerCase().includes('down');
        
        if (!isScrollUp && !isScrollDown) {
            console.log('Unknown scroll direction:', action);
            return;
        }
        
        // Position the comment box at the top or bottom of the screen
        const anchorX = viewportWidth / 2; // Center horizontally
        const anchorY = isScrollUp ? 100 : viewportHeight - 100; // Top or bottom of screen
        
        // Create the scroll instruction text
        const scrollText = isScrollUp ? 'Scroll Up' : 'Scroll Down';
        
        // Use the same drawCommentBox method for consistent styling
        this.drawCommentBox(anchorX, anchorY, scrollText);
        
        // Show next step cue
        this.showNextStepCue();
    }

    clearCanvas() {
        if (this.ctx && this.overlayCanvas) {
            this.ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
            console.log('Canvas cleared');
        } else {
            console.warn('Canvas context not available for clearing');
        }
    }

    clearHighlightingBoxes() {
        console.log('Clearing highlighting boxes...');
        this.clearCanvas();
        this.highlightingBoxes = [];
        // Border is always visible now, no need to hide it
        
        // Don't show prompt box after first use - it should stay hidden
        // Only show if this is the very first time and prompt hasn't been shown yet
        if (!this.initialPromptEntered && !this.promptBoxShown) {
            this.showPromptBox();
            this.promptBoxShown = true;
        }
        
        // Force garbage collection if available
        if (window.gc) {
            window.gc();
        }
    }

    handleKeyboardShortcuts(e) {
        // Ctrl+Shift+0 is now handled globally by main.js
        
        // Ctrl+Shift+G - Toggle app visibility (handled by main.js)
        if (e.ctrlKey && e.shiftKey && e.key === 'G') {
            // This is handled by the main process
        }
        
        // Cmd+Shift+F - Focus input (when app is visible)
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'F') {
            e.preventDefault();
            this.focusInput();
        }
        
        // Cmd+/ - Submit prompt (when app is visible)
        if ((e.metaKey || e.ctrlKey) && e.key === '/') {
            e.preventDefault();
            this.handleSubmit();
        }
        
        // Cmd+Shift+T - Toggle clickthrough mode
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'T') {
            e.preventDefault();
            this.toggleClickthrough();
        }
        
        // Ctrl+Shift+0 - Mark current step as success and move to next
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === '0') {
            e.preventDefault();
            this.markStepSuccess();
        }
        
        // Ctrl+Shift+1 - Mark current step as failure and retry
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === '1') {
            e.preventDefault();
            this.markStepFailure();
        }
    }

    async handleClearAndReprocess() {
        if (this.isProcessing) {
            console.log('Already processing, ignoring request');
            return;
        }

        this.workflowStartTime = Date.now();
        console.log(`[TIMING] Global shortcut workflow started at: ${new Date(this.workflowStartTime).toISOString()}`);

        this.clearHighlightingBoxes();
        this.taskHistory = [];

        if (!this.currentPrompt || this.currentPrompt.trim() === '') {
            this.currentPrompt = 'Analyze this screen and identify all interactive elements';
        }

        this.isProcessing = true;
        this.showLoading(true);

        try {
            await this.startProcessingWorkflow();
        } catch (error) {
            console.error('Workflow failed:', error);
            this.showStatusMessage('Request failed: ' + error.message, 'error');
            this.isProcessing = false;
            this.showLoading(false);
        }
    }

    // ---------------- Voice input ----------------

    // Show the prompt box and start listening straight away. If the mic can't start,
    // leave the box open and focused so the user can type instead.
    async openAndListen() {
        if (this.voiceState === 'idle') {
            await this.toggleVoice();
        }
        if (this.voiceState === 'idle' && !this.isProcessing) {
            this.showPromptBox();
        }
        this.promptInput.focus();
    }

    handleOpenHotkey() {
        if (this.voiceState === 'recording') {
            this.stopVoice();
        } else if (this.voiceState === 'transcribing') {
            // already on its way, ignore
        } else if (this.promptContainer.classList.contains('hidden')) {
            this.openAndListen();
        } else {
            ipcRenderer.send('hide-overlay');
        }
    }

    cancelVoice() {
        this.voice.cancel();
        this.voiceState = 'idle';
        this.micBtn.classList.remove('recording');
        this.loadingIndicator.classList.remove('listening');
        this.showLoading(false);
    }

    async toggleVoice() {
        if (this.voiceState === 'transcribing') return;
        if (this.voiceState === 'recording') {
            await this.stopVoice();
            return;
        }
        if (this.isProcessing) {
            this.showStatusMessage('Please wait, still working on the last step', 'info');
            return;
        }

        try {
            await this.voice.start();
        } catch (error) {
            console.error('Microphone error:', error);
            let micStatus = 'unknown';
            try { micStatus = await ipcRenderer.invoke('mic-status'); } catch (_) {}
            console.error('macOS microphone permission status:', micStatus);
            if (error.name === 'NotAllowedError' || micStatus === 'denied' || micStatus === 'restricted') {
                this.showStatusMessage(
                    process.platform === 'darwin'
                        ? 'Microphone blocked. Allow it in System Settings > Privacy & Security > Microphone (for Terminal/Electron), then restart Bubble.'
                        : 'Microphone blocked. Allow microphone access in Windows Settings > Privacy > Microphone.',
                    'error'
                );
            } else if (error.name === 'NotFoundError' && process.env.BUBBLE_WEB_PORT) {
                // Docker: the virtual desktop has no microphone; the browser page records instead.
                this.showStatusMessage('Use the "Speak" button at the top of the browser page to talk to Bubble.', 'info');
            } else if (error.name === 'NotFoundError') {
                this.showStatusMessage('No microphone found. Check your input device in Sound settings.', 'error');
            } else {
                this.showStatusMessage('Microphone not available: ' + error.message, 'error');
            }
            return;
        }

        this.voiceState = 'recording';
        this.micBtn.classList.add('recording');
        this.showPromptBox();
        this.promptInput.value = '';
        this.loadingIndicator.classList.add('listening');
        this.updateProcessingStatus('Listening... press the same keys again (or Enter) when done');
        this.showLoading(true);
    }

    async stopVoice() {
        if (this.voiceState !== 'recording') return;
        this.voiceState = 'transcribing';
        this.micBtn.classList.remove('recording');
        this.loadingIndicator.classList.remove('listening');
        this.updateProcessingStatus('Understanding what you said...');

        let text = '';
        try {
            const recording = await this.voice.stop();
            if (!recording) {
                this.showStatusMessage("Didn't hear anything, please try again", 'info');
                return;
            }
            const result = await ipcRenderer.invoke('transcribe-audio', { audio: recording.audio });
            if (!result || result.status !== 'success') {
                throw new Error((result && result.message) || 'Transcription failed');
            }
            text = (result.text || '').trim();
            if (!text) {
                this.showStatusMessage("Didn't catch that, please try again", 'info');
            }
        } catch (error) {
            console.error('Voice input error:', error);
            this.showStatusMessage(error.message, 'error');
        } finally {
            this.voiceState = 'idle';
            this.showLoading(false);
            this.updateProcessingStatus('Thinking...');
        }

        if (!text) {
            this.focusInput();
            return;
        }

        // Voice goes through exactly the same path as typed text.
        this.promptInput.value = text;
        this.showStatusMessage(`You said: "${text}"`, 'info');
        this.handleSubmit();
    }

    handleInputFocus() {
        this.promptBar.style.transform = 'scale(1.02)';
    }

    handleInputBlur() {
        this.promptBar.style.transform = 'scale(1)';
    }

    showLoading(show) {
        if (show) {
            this.loadingIndicator.style.display = 'flex';
            this.loadingIndicator.style.opacity = '1';
            this.hideNextStepCue();
        } else {
            this.loadingIndicator.style.display = 'none';
            this.loadingIndicator.style.opacity = '0';
        }
    }

    showStatusMessage(message, type = 'info') {
        this.statusMessage.textContent = message;
        this.statusMessage.className = `status-message show ${type}`;
        
        setTimeout(() => {
            this.statusMessage.classList.remove('show');
        }, 3000);
    }
    
    showCompletionNotification(message) {
        // Show a special completion notification
        this.statusMessage.textContent = message;
        this.statusMessage.className = `status-message show completed`;
        
        // Keep the completion message visible longer
        setTimeout(() => {
            this.statusMessage.classList.remove('show');
        }, 5000); // 5 seconds for completion notification
        
        console.log('Completion notification shown:', message);
        this.hideNextStepCue();
    }
    
    updateProcessingStatus(status) {
        const loadingText = this.loadingIndicator.querySelector('.loading-text');
        if (loadingText) {
            loadingText.textContent = status;
        }
    }

    showNextStepCue() {
        const cue = document.getElementById('nextStepCue');
        const loader = document.getElementById('loadingIndicator');
        if (cue) {
            cue.style.display = 'flex';
            cue.style.opacity = '1';
        }
        if (loader) {
            loader.style.display = 'none';
        }
    }

    hideNextStepCue() {
        const cue = document.getElementById('nextStepCue');
        if (cue) {
            cue.style.opacity = '0';
            setTimeout(() => { cue.style.display = 'none'; }, 200);
        }
        // Always show loader when hiding cue (if processing)
        const loader = document.getElementById('loadingIndicator');
        if (loader && this.isProcessing) {
            loader.style.display = 'flex';
        }
    }

    markStepSuccess() {
        console.log('markStepSuccess called');
        console.log('Current task:', this.currentTask);
        console.log('Is processing:', this.isProcessing);
        
        if (!this.currentTask || this.isProcessing) {
            console.log('No current task or already processing - returning early');
            return;
        }
        
        console.log('Marking step as success:', this.currentTask);
        
        // Add current task to history with success status
        this.taskHistory.push({
            step: this.currentTask.step,
            action: this.currentTask.action,
            status: 'success'
        });
        
        console.log('Updated task history:', this.taskHistory);
        
        // Clear current highlighting and start processing next step
        this.clearHighlightingBoxes();
        this.hideNextStepCue();
        this.startNextStep();
    }
    
    markStepFailure() {
        if (!this.currentTask || this.isProcessing) {
            console.log('No current task or already processing');
            return;
        }
        
        console.log('Marking step as failure:', this.currentTask);
        
        // Add current task to history with failure status
        this.taskHistory.push({
            step: this.currentTask.step,
            action: this.currentTask.action,
            status: 'failure'
        });
        
        // Clear current highlighting and start processing retry
        this.clearHighlightingBoxes();
        this.hideNextStepCue();
        this.retryCurrentStep();
    }
    
    startNextStep() {
        console.log('Starting next step with history:', this.taskHistory);
        this.isProcessing = true;
        this.showLoading(true);
        this.startProcessingWorkflow();
    }

    retryCurrentStep() {
        console.log('Retrying current step with history:', this.taskHistory);
        this.isProcessing = true;
        this.showLoading(true);
        this.startProcessingWorkflow();
    }
}

// Initialize the app when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    console.log('BubbleApp: DOM loaded, initializing app...');
    const app = new BubbleApp();
    console.log('BubbleApp: App initialized successfully');
    
    // Test IPC communication on startup
    setTimeout(() => {
        console.log('BubbleApp: Testing IPC communication...');
        ipcRenderer.send('test-renderer-ready');
    }, 1000);
});

// Handle window focus/blur for better UX
window.addEventListener('focus', () => {
    document.body.classList.remove('window-blurred');
});

window.addEventListener('blur', () => {
    document.body.classList.add('window-blurred');
}); 