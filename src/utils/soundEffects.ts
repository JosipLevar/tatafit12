// Web Audio API Synthesizer for interval training beeps & gongs
// Completely offline, zero external asset dependencies, works reliably across mobile & desktop

class SoundEffects {
  private ctx: AudioContext | null = null;
  private soundEnabled: boolean = true;
  private keepaliveOsc: OscillatorNode | null = null;
  private keepaliveGain: GainNode | null = null;

  public setSoundEnabled(enabled: boolean) {
    this.soundEnabled = enabled;
  }

  public isEnabled(): boolean {
    return this.soundEnabled;
  }

  /**
   * Unlock AudioContext synchronously inside user touch/click handlers
   */
  public unlock() {
    if (typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
    } catch (e) {
      console.warn('Audio unlock warning:', e);
    }
  }

  public getContext(): AudioContext | null {
    if (!this.soundEnabled) return null;
    try {
      if (!this.ctx && typeof window !== 'undefined') {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  /**
   * Starts a virtually silent background audio carrier (gain 0.00001)
   * This signals iOS Safari / Android Chrome that an active media session is running,
   * preventing the browser from killing the audio pipeline when the screen turns off.
   */
  public startBackgroundAudioKeepalive() {
    if (!this.soundEnabled) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (this.keepaliveOsc) return; // already active

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(40, ctx.currentTime);
      gain.gain.setValueAtTime(0.00001, ctx.currentTime);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();

      this.keepaliveOsc = osc;
      this.keepaliveGain = gain;
    } catch (err) {
      console.warn('Audio keepalive warning:', err);
    }
  }

  public stopBackgroundAudioKeepalive() {
    try {
      if (this.keepaliveOsc) {
        this.keepaliveOsc.stop();
        this.keepaliveOsc.disconnect();
        this.keepaliveOsc = null;
      }
      if (this.keepaliveGain) {
        this.keepaliveGain.disconnect();
        this.keepaliveGain = null;
      }
    } catch {
      // Ignore
    }
  }

  // Play a single synthesized tone with gentle envelope
  public playTone(freq: number, duration: number, type: OscillatorType = 'sine', volume: number = 0.25) {
    if (!this.soundEnabled) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);

      gain.gain.setValueAtTime(volume, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Audio autoplay restrictions or unsupported
    }
  }

  // 3-2-1 Countdown Beep
  public playCountdownBeep() {
    this.playTone(550, 0.12, 'sine', 0.3);
  }

  // High tone for start of minute / round (dual-tone gong)
  public playStartGong() {
    if (!this.soundEnabled) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      [880, 1320].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.08);

        gain.gain.setValueAtTime(0.35, now + idx * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.4);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.08);
        osc.stop(now + idx * 0.08 + 0.4);
      });
    } catch {
      // Audio error
    }
  }

  // Rest period start tone
  public playRestTone() {
    this.playTone(440, 0.3, 'sine', 0.25);
  }

  // Finish workout fanfare
  public playFinishFanfare() {
    if (!this.soundEnabled) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const notes = [523.25, 659.25, 783.99, 1046.5]; // C, E, G, C
      const now = ctx.currentTime;

      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.1);

        gain.gain.setValueAtTime(0.35, now + idx * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.45);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.1);
        osc.stop(now + idx * 0.1 + 0.45);
      });
    } catch {
      // Audio error
    }
  }
}

export const soundEffects = new SoundEffects();
