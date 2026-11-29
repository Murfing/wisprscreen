// Microphone capture for Bubble voice input.
// Records with MediaRecorder, then converts to 16 kHz mono 16-bit PCM WAV (base64),
// a format every STT provider accepts, so the backend provider can be swapped freely.

class VoiceRecorder {
    constructor({ maxDurationMs = 60000 } = {}) {
        this.maxDurationMs = maxDurationMs;
        this.mediaRecorder = null;
        this.stream = null;
        this.chunks = [];
        this.autoStopTimer = null;
        this.stopPromise = null;
    }

    get isRecording() {
        return !!this.mediaRecorder && this.mediaRecorder.state === 'recording';
    }

    async start() {
        if (this.isRecording) return;
        this.stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
        this.chunks = [];
        this.mediaRecorder = new MediaRecorder(this.stream);
        this.mediaRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) this.chunks.push(e.data);
        };
        this.stopPromise = new Promise((resolve) => {
            this.mediaRecorder.onstop = () => resolve();
        });
        this.mediaRecorder.start();
        this.autoStopTimer = setTimeout(() => this.onAutoStop && this.onAutoStop(), this.maxDurationMs);
    }

    // Stops recording and resolves with { audio: base64 WAV, durationSec } or null if too short.
    async stop() {
        if (!this.mediaRecorder) return null;
        clearTimeout(this.autoStopTimer);
        if (this.mediaRecorder.state !== 'inactive') this.mediaRecorder.stop();
        await this.stopPromise;
        this._releaseMic();

        const blob = new Blob(this.chunks, { type: this.mediaRecorder.mimeType || 'audio/webm' });
        this.mediaRecorder = null;
        this.chunks = [];
        if (blob.size === 0) return null;

        const samples = await VoiceRecorder._decodeTo16kMono(blob);
        const durationSec = samples.length / 16000;
        if (durationSec < 0.4) return null;
        return { audio: VoiceRecorder._encodeWavBase64(samples, 16000), durationSec };
    }

    cancel() {
        clearTimeout(this.autoStopTimer);
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') this.mediaRecorder.stop();
        this.mediaRecorder = null;
        this.chunks = [];
        this._releaseMic();
    }

    _releaseMic() {
        if (this.stream) {
            this.stream.getTracks().forEach((t) => t.stop());
            this.stream = null;
        }
    }

    static async _decodeTo16kMono(blob) {
        const arrayBuffer = await blob.arrayBuffer();
        const ctx = new AudioContext();
        let decoded;
        try {
            decoded = await ctx.decodeAudioData(arrayBuffer);
        } finally {
            ctx.close();
        }
        const targetRate = 16000;
        const length = Math.max(1, Math.ceil(decoded.duration * targetRate));
        // A 1-channel offline context downmixes stereo and resamples in one pass.
        const offline = new OfflineAudioContext(1, length, targetRate);
        const source = offline.createBufferSource();
        source.buffer = decoded;
        source.connect(offline.destination);
        source.start();
        const rendered = await offline.startRendering();
        return rendered.getChannelData(0);
    }

    static _encodeWavBase64(samples, sampleRate) {
        const dataBytes = samples.length * 2;
        const buffer = new ArrayBuffer(44 + dataBytes);
        const view = new DataView(buffer);
        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
        };
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + dataBytes, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);            // fmt chunk size
        view.setUint16(20, 1, true);             // PCM
        view.setUint16(22, 1, true);             // mono
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true); // byte rate
        view.setUint16(32, 2, true);             // block align
        view.setUint16(34, 16, true);            // bits per sample
        writeStr(36, 'data');
        view.setUint32(40, dataBytes, true);
        let offset = 44;
        for (let i = 0; i < samples.length; i++, offset += 2) {
            const s = Math.max(-1, Math.min(1, samples[i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        }
        // nodeIntegration is enabled in this app, so Node's Buffer is available.
        return Buffer.from(buffer).toString('base64');
    }
}
