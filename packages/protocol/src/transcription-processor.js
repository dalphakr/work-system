// The recorder deliberately has no network or workspace access. The audio
// context resamples each source to 16 kHz before it reaches this worklet.
class MeetingInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(8000);
    this.size = 0;
    this.enabled = true;
    this.port.onmessage = ({ data }) => {
      this.enabled = data === "resume";
      this.flush();
      this.port.postMessage(data);
    };
  }
  flush() {
    if (!this.size) return;
    const raw = this.samples.slice(0, this.size);
    this.size = 0;
    this.port.postMessage(raw, [raw.buffer]);
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel && this.enabled) {
      for (let i = 0; i < channel.length; i++) {
        this.samples[this.size++] = Math.max(
          -32768,
          Math.min(32767, Math.round(channel[i] * 32768)),
        );
        if (this.size === this.samples.length) this.flush();
      }
    }
    return true;
  }
}
registerProcessor("meeting-input", MeetingInput);
