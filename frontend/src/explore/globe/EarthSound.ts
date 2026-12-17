/**
 * "The sound of the Earth turning", made with the Web Audio API.
 * A deep rumble and a slow, beating drone and a thin wind of space are made
 * live; on top plays a real recording of Earth's "chorus": radio waves in
 * the magnetosphere, captured by the EMFISIS instrument on NASA's Van Allen
 * Probes and shifted into the range we can hear (public domain, NASA, via
 * Wikimedia Commons). It loops with a slow crossfade so there is no seam.
 * Spinning the globe faster makes the rumble swell and open up.
 *
 * The recording is only downloaded when the sound button is first pressed.
 * Browsers only allow sound after a click, so it starts from the sound button.
 */

const CHORUS_URL = "/audio/earth-chorus.mp3";
const FADE = 3; // seconds of crossfade between loops of the recording

export class EarthSound {
  private ctx: AudioContext;
  private master: GainNode;
  private verb: ConvolverNode;
  private rumble: GainNode;
  private rumbleTone: BiquadFilterNode;
  private droneTone: BiquadFilterNode;
  private chorus: GainNode;
  private chorusBuf: Promise<AudioBuffer | null> | null = null;
  private chorusTimer = 0;
  private voices: AudioBufferSourceNode[] = [];
  private on = false;

  constructor() {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // a very long, dark space for everything to ring in
    this.verb = ctx.createConvolver();
    const len = ctx.sampleRate * 6;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    this.verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.7;
    this.verb.connect(wet).connect(this.master);

    // brown noise: the rumble of a huge thing turning
    const noiseLen = ctx.sampleRate * 4;
    const brown = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const bd = brown.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < noiseLen; i++) {
      lastOut = (lastOut + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      bd[i] = lastOut * 3.5;
    }
    const rs = ctx.createBufferSource();
    rs.buffer = brown;
    rs.loop = true;
    this.rumbleTone = ctx.createBiquadFilter();
    this.rumbleTone.type = "lowpass";
    this.rumbleTone.frequency.value = 260;
    this.rumble = ctx.createGain();
    this.rumble.gain.value = 0.55;
    rs.connect(this.rumbleTone).connect(this.rumble).connect(this.master);
    rs.start();

    // the drone: open fifths, slightly detuned so they slowly beat (pitched so laptop speakers can play it)
    this.droneTone = ctx.createBiquadFilter();
    this.droneTone.type = "lowpass";
    this.droneTone.frequency.value = 700;
    const lfo = ctx.createOscillator();
    const lfoAmt = ctx.createGain();
    lfo.frequency.value = 0.03;
    lfoAmt.gain.value = 300;
    lfo.connect(lfoAmt).connect(this.droneTone.frequency);
    lfo.start();
    const drone = ctx.createGain();
    drone.gain.value = 0.22;
    this.droneTone.connect(drone);
    drone.connect(this.master);
    drone.connect(this.verb);
    [[110, 0.42], [164.8, 0.3], [220, 0.22], [329.6, 0.1], [440, 0.05]].forEach(([f, g], i) => {
      for (const det of [-4, 5]) {
        const o = ctx.createOscillator();
        o.type = i === 0 ? "sine" : "triangle";
        o.frequency.value = f;
        o.detune.value = det + (i % 2 ? 2 : -2);
        const og = ctx.createGain();
        og.gain.value = g;
        o.connect(og).connect(this.droneTone);
        o.start();
      }
    });

    // a thin wind of space: band-passed noise drifting in pitch
    const white = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const wd = white.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) wd[i] = Math.random() * 2 - 1;
    const ws = ctx.createBufferSource();
    ws.buffer = white;
    ws.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 900;
    band.Q.value = 6;
    const sweep = ctx.createOscillator();
    const sweepAmt = ctx.createGain();
    sweep.frequency.value = 0.045;
    sweepAmt.gain.value = 500;
    sweep.connect(sweepAmt).connect(band.frequency);
    sweep.start();
    const wind = ctx.createGain();
    wind.gain.value = 0.05;
    ws.connect(band).connect(wind);
    wind.connect(this.master);
    wind.connect(this.verb);
    ws.start();

    // the NASA chorus recording, a little of it ringing in the space
    this.chorus = ctx.createGain();
    this.chorus.gain.value = 0.9;
    this.chorus.connect(this.master);
    const chorusVerb = ctx.createGain();
    chorusVerb.gain.value = 0.25;
    this.chorus.connect(chorusVerb).connect(this.verb);
  }

  get playing() { return this.on; }

  async start() {
    this.on = true;
    await this.ctx.resume();
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0.45, t + 3);
    const buf = await this.loadChorus();
    if (buf && this.on && !this.voices.length) this.playChorus(buf, this.ctx.currentTime + 0.5);
  }

  stop() {
    this.on = false;
    clearTimeout(this.chorusTimer);
    const t = this.ctx.currentTime;
    const old = this.voices;
    this.voices = [];
    old.forEach((v) => { try { v.stop(t + 1.1); } catch { /* already stopped */ } });
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0, t + 1);
    window.setTimeout(() => { if (!this.on) this.ctx.suspend(); }, 1100);
  }

  /** 0 = still, 1 = spinning hard: the rumble swells and brightens. */
  setSpin(s: number) {
    if (!this.on) return;
    const t = this.ctx.currentTime;
    s = Math.max(0, Math.min(1, s));
    this.rumble.gain.setTargetAtTime(0.5 + s * 0.9, t, 0.15);
    this.rumbleTone.frequency.setTargetAtTime(260 + s * 640, t, 0.15);
    this.droneTone.frequency.setTargetAtTime(650 + s * 900, t, 0.3);
  }

  private loadChorus() {
    if (!this.chorusBuf) {
      this.chorusBuf = fetch(CHORUS_URL)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((data) => this.ctx.decodeAudioData(data))
        .catch(() => { this.chorusBuf = null; return null; }); // the rumble still plays without it
    }
    return this.chorusBuf;
  }

  // play the recording once with soft edges, and line up the next copy to
  // start while this one fades out, so the loop never has a gap or a click
  private playChorus(buf: AudioBuffer, at: number) {
    if (!this.on) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const env = ctx.createGain();
    const end = at + buf.duration;
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(1, at + FADE);
    env.gain.setValueAtTime(1, end - FADE);
    env.gain.linearRampToValueAtTime(0, end);
    src.connect(env).connect(this.chorus);
    src.start(at);
    src.onended = () => { this.voices = this.voices.filter((v) => v !== src); env.disconnect(); };
    this.voices.push(src);
    const next = end - FADE;
    clearTimeout(this.chorusTimer);
    this.chorusTimer = window.setTimeout(() => this.playChorus(buf, next), Math.max(0, (next - ctx.currentTime - 1) * 1000));
  }

  destroy() {
    this.on = false;
    clearTimeout(this.chorusTimer);
    this.ctx.close().catch(() => undefined);
  }
}
