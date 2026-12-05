const OUTPUT_SAMPLE_RATE = 24000;
const MIC_TAIL_MS = 300; // Wait 300ms after Uncle's audio finishes before re-enabling mic transmission.

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

export interface AudioManagerCallbacks {
  onMicChunk: (base64Pcm16: string) => void;
  onSpeakingStateChange?: (uncleSpeaking: boolean) => void;
}

/**
 * Manages microphone capture (echoCancellation + noiseSuppression -> 16kHz PCM16)
 * and Uncle's 24kHz PCM16 audio playback queue with strict half-duplex echo prevention
 * and a 300ms post-playback mic tail.
 */
export class AudioManager {
  private captureCtx: AudioContext | null = null;
  private playbackCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;

  private activePlaybackNodes = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private micTailTimer: number | null = null;

  private micMutedForPlayback = false;
  private micDisabledExternally = false;
  private callbacks: AudioManagerCallbacks;

  constructor(callbacks: AudioManagerCallbacks) {
    this.callbacks = callbacks;
  }

  public setMicDisabledExternally(disabled: boolean): void {
    this.micDisabledExternally = disabled;
  }

  public isUncleSpeaking(): boolean {
    return this.micMutedForPlayback;
  }

  public async startPlaybackContext(): Promise<void> {
    if (!this.playbackCtx) {
      this.playbackCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
    }
    if (this.playbackCtx.state === 'suspended') {
      await this.playbackCtx.resume();
    }
    this.nextPlayTime = this.playbackCtx.currentTime;
  }

  public async startMicrophone(): Promise<void> {
    await this.startPlaybackContext();

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });

    this.captureCtx = new AudioContext();
    if (this.captureCtx.state === 'suspended') {
      await this.captureCtx.resume();
    }

    await this.captureCtx.audioWorklet.addModule('/pcm-worklet.js');

    this.sourceNode = this.captureCtx.createMediaStreamSource(this.mediaStream);
    this.workletNode = new AudioWorkletNode(this.captureCtx, 'pcm-capture-processor');

    this.workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (this.micDisabledExternally || this.micMutedForPlayback) {
        return;
      }
      const base64 = arrayBufferToBase64(event.data);
      this.callbacks.onMicChunk(base64);
    };

    // Connect mic -> worklet (do NOT connect worklet to destination to avoid local feedback).
    this.sourceNode.connect(this.workletNode);
  }

  /**
   * Enqueue a 24kHz PCM16 base64 chunk from Gemini Live for playback.
   * Immediately mutes outgoing mic transmission while Uncle's audio plays.
   */
  public enqueuePcmAudio(base64Pcm16: string, mimeType?: string): void {
    if (!this.playbackCtx) {
      this.playbackCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    if (this.playbackCtx.state === 'suspended') {
      void this.playbackCtx.resume();
    }

    const sampleRateMatch = mimeType?.match(/rate=(\d+)/i);
    const sampleRate = sampleRateMatch ? Number(sampleRateMatch[1]) : OUTPUT_SAMPLE_RATE;

    const pcm16 = base64ToInt16Array(base64Pcm16);
    if (pcm16.length === 0) return;

    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / 0x8000;
    }

    const audioBuffer = this.playbackCtx.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = this.playbackCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.playbackCtx.destination);

    // Cancel any pending mic-unmute tail timer since Uncle is still speaking.
    if (this.micTailTimer !== null) {
      window.clearTimeout(this.micTailTimer);
      this.micTailTimer = null;
    }
    if (!this.micMutedForPlayback) {
      this.micMutedForPlayback = true;
      this.callbacks.onSpeakingStateChange?.(true);
    }

    const now = this.playbackCtx.currentTime;
    const startAt = Math.max(now + 0.01, this.nextPlayTime);
    this.nextPlayTime = startAt + audioBuffer.duration;

    this.activePlaybackNodes.add(source);
    source.onended = () => {
      this.activePlaybackNodes.delete(source);
      if (this.activePlaybackNodes.size === 0) {
        this.scheduleMicUnmute();
      }
    };

    source.start(startAt);
  }

  private scheduleMicUnmute(): void {
    if (this.micTailTimer !== null) {
      window.clearTimeout(this.micTailTimer);
    }
    this.micTailTimer = window.setTimeout(() => {
      this.micTailTimer = null;
      if (this.activePlaybackNodes.size === 0 && this.micMutedForPlayback) {
        this.micMutedForPlayback = false;
        this.callbacks.onSpeakingStateChange?.(false);
      }
    }, MIC_TAIL_MS);
  }

  /**
   * Immediately stop and clear all queued Uncle audio playback.
   */
  public stopPlayback(): void {
    if (this.micTailTimer !== null) {
      window.clearTimeout(this.micTailTimer);
      this.micTailTimer = null;
    }

    for (const node of this.activePlaybackNodes) {
      try {
        node.onended = null;
        node.stop();
        node.disconnect();
      } catch {
        // Ignore already-stopped nodes.
      }
    }
    this.activePlaybackNodes.clear();

    if (this.playbackCtx) {
      this.nextPlayTime = this.playbackCtx.currentTime;
    }

    if (this.micMutedForPlayback) {
      this.micMutedForPlayback = false;
      this.callbacks.onSpeakingStateChange?.(false);
    }
  }

  /**
   * Stop microphone capture and close audio resources immediately (for Restart / Stop).
   */
  public async stopAll(): Promise<void> {
    this.stopPlayback();

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }

    if (this.captureCtx) {
      const ctx = this.captureCtx;
      this.captureCtx = null;
      try {
        await ctx.close();
      } catch {
        // ignore
      }
    }

    if (this.playbackCtx) {
      const ctx = this.playbackCtx;
      this.playbackCtx = null;
      try {
        await ctx.close();
      } catch {
        // ignore
      }
    }
  }
}
