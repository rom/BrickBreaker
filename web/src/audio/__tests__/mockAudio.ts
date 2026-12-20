// Minimal strict fake of the Web Audio API: records node creation and throws
// on the inputs real browsers reject (non-finite values, exponential ramps to
// <= 0, starting a source twice), so synth code paths can be checked in node.

let created = 0;
export function nodesCreated() {
  return created;
}

function finite(name: string, v: number) {
  if (!Number.isFinite(v)) throw new Error(`${name}: non-finite value ${v}`);
}

class Param {
  value: number;
  events: { kind: string; v: number; t: number }[] = [];
  constructor(v = 0) {
    this.value = v;
  }
  setValueAtTime(v: number, t: number) {
    finite('setValueAtTime', v);
    finite('setValueAtTime.t', t);
    if (t < 0) throw new Error('negative time');
    this.events.push({ kind: 'set', v, t });
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    finite('linearRamp', v);
    finite('linearRamp.t', t);
    this.events.push({ kind: 'lin', v, t });
    return this;
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    finite('expRamp', v);
    finite('expRamp.t', t);
    if (v <= 0) throw new Error('exponentialRamp to <= 0');
    this.events.push({ kind: 'exp', v, t });
    return this;
  }
  setTargetAtTime(v: number, t: number, tc: number) {
    finite('setTarget', v);
    finite('setTarget.t', t);
    finite('setTarget.tc', tc);
    if (tc <= 0) throw new Error('timeConstant must be > 0');
    this.events.push({ kind: 'target', v, t });
    return this;
  }
  cancelScheduledValues(t: number) {
    finite('cancel', t);
    return this;
  }
}

class Node {
  outputs: unknown[] = [];
  constructor(readonly ctx: MockAudioContext) {
    created++;
  }
  connect<T>(dest: T): T {
    if (!dest) throw new Error('connect to nothing');
    this.outputs.push(dest);
    return dest;
  }
  disconnect() {
    this.outputs = [];
  }
}

class Source extends Node {
  started = false;
  stopped = false;
  start(t = 0) {
    finite('start', t);
    if (this.started) throw new Error('start twice');
    this.started = true;
  }
  stop(t = 0) {
    finite('stop', t);
    if (!this.started) throw new Error('stop before start');
    this.stopped = true;
  }
}

class Osc extends Source {
  type: string = 'sine';
  frequency = new Param(440);
  detune = new Param(0);
  setPeriodicWave(w: unknown) {
    if (!w) throw new Error('no wave');
    this.type = 'custom';
  }
}
class BufSrc extends Source {
  buffer: unknown = null;
  loop = false;
  playbackRate = new Param(1);
  override start(t = 0, offset = 0) {
    finite('offset', offset);
    if (!this.buffer) throw new Error('no buffer');
    super.start(t);
  }
}
class Gain extends Node {
  gain = new Param(1);
}
class Filter extends Node {
  type = 'lowpass';
  frequency = new Param(350);
  Q = new Param(1);
  gain = new Param(0);
}
class Panner extends Node {
  pan = new Param(0);
}
class Delay extends Node {
  delayTime = new Param(0);
}
class Comp extends Node {
  threshold = new Param(-24);
  knee = new Param(30);
  ratio = new Param(12);
  attack = new Param(0.003);
  release = new Param(0.25);
}
class Shaper extends Node {
  curve: Float32Array | null = null;
}
class Convolver extends Node {
  buffer: unknown = null;
}
class Buffer {
  private data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(i: number) {
    return this.data[i];
  }
}

export class MockAudioContext {
  currentTime = 0;
  sampleRate = 44100;
  state = 'running';
  destination = new Node(this);
  createGain() {
    return new Gain(this);
  }
  createOscillator() {
    return new Osc(this);
  }
  createBufferSource() {
    return new BufSrc(this);
  }
  createBiquadFilter() {
    return new Filter(this);
  }
  createStereoPanner() {
    return new Panner(this);
  }
  createDelay() {
    return new Delay(this);
  }
  createDynamicsCompressor() {
    return new Comp(this);
  }
  createWaveShaper() {
    return new Shaper(this);
  }
  createConvolver() {
    return new Convolver(this);
  }
  createBuffer(ch: number, len: number, sr: number) {
    if (!(len > 0)) throw new Error('empty buffer');
    return new Buffer(ch, len, sr);
  }
  createPeriodicWave(real: Float32Array, imag: Float32Array) {
    if (real.length !== imag.length) throw new Error('wave length mismatch');
    for (const x of real) finite('wave', x);
    return { real, imag };
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  suspend() {
    this.state = 'suspended';
    return Promise.resolve();
  }
}
