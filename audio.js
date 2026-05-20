/**
 * audio.js
 * Premium Web Audio API stone-click synthesizer.
 * Simulates the acoustic transient of a slate (black) or shell (white) stone
 * striking a thick Kaya wood board without external audio file dependencies.
 */

class StoneAudioSynthesizer {
    constructor() {
        this.ctx = null;
        this.enabled = true;
    }

    /**
     * Lazy initialize the AudioContext (required by modern browser security policies)
     */
    init() {
        if (!this.ctx) {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (AudioContextClass) {
                this.ctx = new AudioContextClass();
            }
        }
    }

    toggle(state) {
        this.enabled = state;
        if (state) {
            this.init();
        }
    }

    /**
     * Synthesize a realistic wood-on-slate click
     */
    playStonePlacement() {
        if (!this.enabled) return;
        this.init();
        if (!this.ctx) return;

        // Resume context if suspended (browser security)
        if (this.ctx.state === 'suspended') {
            this.ctx.resume();
        }

        const now = this.ctx.currentTime;

        // 1. transient high-frequency impact crack (Slate/Shell contact)
        const clickOsc = this.ctx.createOscillator();
        const clickGain = this.ctx.createGain();
        
        clickOsc.type = 'triangle';
        clickOsc.frequency.setValueAtTime(1400, now);
        clickOsc.frequency.exponentialRampToValueAtTime(800, now + 0.015);

        clickGain.gain.setValueAtTime(0.25, now);
        clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.015);

        // Bandpass filter for the click to give it a tight hollow resonance
        const clickFilter = this.ctx.createBiquadFilter();
        clickFilter.type = 'bandpass';
        clickFilter.frequency.value = 1200;
        clickFilter.Q.value = 4.0;

        clickOsc.connect(clickFilter);
        clickFilter.connect(clickGain);
        clickGain.connect(this.ctx.destination);

        // 2. Deep wooden board resonance (Kaya wood block thud)
        const woodOsc = this.ctx.createOscillator();
        const woodGain = this.ctx.createGain();
        const woodFilter = this.ctx.createBiquadFilter();

        woodOsc.type = 'sine';
        // Pitch drop replicates the compression effect of the wood impact
        woodOsc.frequency.setValueAtTime(320, now);
        woodOsc.frequency.exponentialRampToValueAtTime(160, now + 0.08);

        woodGain.gain.setValueAtTime(0.55, now);
        woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

        woodFilter.type = 'lowpass';
        woodFilter.frequency.setValueAtTime(450, now);
        woodFilter.frequency.exponentialRampToValueAtTime(250, now + 0.1);

        woodOsc.connect(woodFilter);
        woodFilter.connect(woodGain);
        woodGain.connect(this.ctx.destination);

        // 3. Noise crackle (simulates surface friction)
        try {
            const bufferSize = this.ctx.sampleRate * 0.01; // very short burst (10ms)
            const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) {
                data[i] = Math.random() * 2 - 1;
            }

            const noiseSource = this.ctx.createBufferSource();
            noiseSource.buffer = buffer;

            const noiseFilter = this.ctx.createBiquadFilter();
            noiseFilter.type = 'highpass';
            noiseFilter.frequency.value = 2200;

            const noiseGain = this.ctx.createGain();
            noiseGain.gain.setValueAtTime(0.08, now);
            noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.008);

            noiseSource.connect(noiseFilter);
            noiseFilter.connect(noiseGain);
            noiseGain.connect(this.ctx.destination);

            noiseSource.start(now);
        } catch (e) {
            // Fallback if buffer creation fails
        }

        // Start and stop oscillators
        clickOsc.start(now);
        clickOsc.stop(now + 0.03);

        woodOsc.start(now);
        woodOsc.stop(now + 0.15);
    }
}

// Export singleton
const StoneAudio = new StoneAudioSynthesizer();
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { StoneAudio };
} else {
    window.StoneAudio = StoneAudio;
}
