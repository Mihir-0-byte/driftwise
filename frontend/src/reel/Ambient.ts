/**
 * Quiet generative music for the reel, made live with the Web Audio API
 * (no audio files, nothing to license). Each place has its own chord, held as
 * a soft, slowly breathing pad; changing place crossfades to the next chord.
 * Now and then a single bell note from the chord rings out into the reverb,
 * and each cut gets a faint airy swell that follows the scroll.
 *
 * Browsers only allow sound after a click, so it starts from the sound button.
 */

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

// one chord per place (MIDI notes), and one for the closing screen
const CHORDS = [
  [50, 57, 64, 66, 73], // ocean at sunset: D add9, open and warm
  [47, 54, 62, 69, 71], // the Alps: B minor 7, cold and high
  [43, 50, 59, 66, 69], // the coast road: G major 7, easy
  [40, 47, 55, 62, 66], // Venice at night: E minor 9, dusky
  [45, 52, 61, 64, 68], // the bay: A major 7, bright
  [50, 57, 62, 66, 69], // the end: home on D
];

interface Voice { gain: GainNode; oscs: OscillatorNode[] }

export class Ambient {
  private ctx: AudioContext;
  private master: GainNode;
  private pad: GainNode;
  private tone: BiquadFilterNode;
  private wet: GainNode;
  private verb: ConvolverNode;
  private air: GainNode;
  private airFilter: BiquadFilterNode;
  private voices: Voice[] = [];
  private place = -1;
  private bellTimer = 0;
  private on = false;

  constructor() {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new AC());

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // a long, dark hall made from decaying noise
    const verb = (this.verb = ctx.createConvolver());
    const len = ctx.sampleRate * 5;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    verb.buffer = ir;
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.9;
    verb.connect(this.wet).connect(this.master);

    // the pad: soft low-passed chord that slowly opens and closes
    this.tone = ctx.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.frequency.value = 1500;
    this.tone.Q.value = 0.4;
    const lfo = ctx.createOscillator();
    const lfoAmt = ctx.createGain();
    lfo.frequency.value = 0.05;
    lfoAmt.gain.value = 500;
    lfo.connect(lfoAmt).connect(this.tone.frequency);
    lfo.start();
    this.pad = ctx.createGain();
    this.pad.gain.value = 0.8;
    this.pad.connect(this.tone);
    this.tone.connect(this.master);
    this.tone.connect(verb);

    // air for the cuts: filtered noise, silent until a cut happens
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    this.airFilter = ctx.createBiquadFilter();
    this.airFilter.type = "bandpass";
    this.airFilter.frequency.value = 600;
    this.airFilter.Q.value = 0.8;
    this.air = ctx.createGain();
    this.air.gain.value = 0;
    src.connect(this.airFilter).connect(this.air);
    this.air.connect(this.master);
    this.air.connect(verb);
    src.start();

    this.bell = this.bell.bind(this);
    this.setPlace(0);
  }

  get playing() { return this.on; }

  async start() {
    this.on = true;
    await this.ctx.resume();
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0.55, t + 2);
    this.scheduleBell(1.2);
  }

  stop() {
    this.on = false;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0, t + 0.8);
    clearTimeout(this.bellTimer);
    window.setTimeout(() => { if (!this.on) this.ctx.suspend(); }, 900);
  }

  /** Crossfade the pad to a place's chord. */
  setPlace(k: number) {
    k = Math.max(0, Math.min(CHORDS.length - 1, k));
    if (k === this.place) return;
    this.place = k;
    const ctx = this.ctx, t = ctx.currentTime;
    // old chord fades away
    for (const v of this.voices) {
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setValueAtTime(v.gain.gain.value, t);
      v.gain.gain.linearRampToValueAtTime(0, t + 3.5);
      v.oscs.forEach((o) => o.stop(t + 3.7));
    }
    // new chord swells in, each note a pair of slightly detuned oscillators
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + 3.5);
    g.connect(this.pad);
    const oscs: OscillatorNode[] = [];
    CHORDS[k].forEach((n, i) => {
      const f = midi(n + 12); // an octave up, so laptop speakers can play it
      const level = i === 0 ? 0.16 : 0.09 / (1 + i * 0.25);
      for (const [type, det] of [["sine", -5], ["triangle", 6]] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        o.detune.value = det;
        const og = ctx.createGain();
        og.gain.value = type === "sine" ? level : level * 0.45;
        o.connect(og).connect(g);
        o.start(t);
        oscs.push(o);
      }
    });
    this.voices = [{ gain: g, oscs }];
  }

  /** 0..1 how far into a cut we are, peaking mid-cut. */
  setCut(e: number) {
    const t = this.ctx.currentTime;
    this.air.gain.setTargetAtTime(e * 0.22, t, 0.08);
    this.airFilter.frequency.setTargetAtTime(500 + e * 2200, t, 0.1);
  }

  private scheduleBell(delay = 3 + Math.random() * 4) {
    clearTimeout(this.bellTimer);
    this.bellTimer = window.setTimeout(this.bell, delay * 1000);
  }

  // one soft bell note from the current chord, two octaves up
  private bell() {
    if (!this.on) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const notes = CHORDS[this.place];
    const n = notes[1 + Math.floor(Math.random() * (notes.length - 1))] + 12 + (Math.random() < 0.4 ? 12 : 0);
    const o = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    o.type = "sine";
    o2.type = "sine";
    o.frequency.value = midi(n);
    o2.frequency.value = midi(n) * 2.01;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.09, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    o.connect(g);
    o2.connect(g2).connect(g);
    g.connect(this.master);
    g.connect(this.verb);
    o.start(t);
    o2.start(t);
    o.stop(t + 4.1);
    o2.stop(t + 4.1);
    this.scheduleBell();
  }

  destroy() {
    this.on = false;
    clearTimeout(this.bellTimer);
    this.ctx.close().catch(() => undefined);
  }
}
