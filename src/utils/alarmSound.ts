/**
 * The kitchen timers' alarm sound: an <audio> element with a generated, looping WAV.
 *
 * Not Web Audio on purpose: Safari on the iPhone treats that like a ringtone and mutes it with the
 * silent switch, while an <audio> element counts as media playback and stays audible.
 * Browsers let a page play sound only after a tap. Playing the element once, muted, inside a tap
 * unlocks it for later; muted, so that it doesn't interrupt the music someone cooks to.
 */

const RATE = 22_050;
/** Three beeps, then a pause; the element loops this. */
const PATTERN_S = 2;
const BEEP_S = 0.2;
const BEEP_STARTS_S = [0, 0.3, 0.6];
const FADE_S = 0.01;

/** One sample of the pattern, −1…1. The overtones carry on small phone speakers. */
function sampleAt(time: number): number {
  const start = BEEP_STARTS_S.find(s => time >= s && time < s + BEEP_S);
  if (start == null) return 0;
  const t = time - start;
  const envelope = Math.min(1, t / FADE_S, (BEEP_S - t) / FADE_S);
  const wave = (freq: number) => Math.sin(2 * Math.PI * freq * t);
  return envelope * (0.55 * wave(1000) + 0.25 * wave(2000) + 0.15 * wave(3000));
}

/** 16-bit mono WAV. */
function alarmWav(): Blob {
  const samples = Math.round(RATE * PATTERN_S);
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const ascii = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); // PCM, mono
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.round(sampleAt(i / RATE) * 32_767), true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}

let element: HTMLAudioElement | undefined;
let unlocked = false;
let wanted = false;

function getElement(): HTMLAudioElement {
  if (!element) {
    element = new Audio(URL.createObjectURL(alarmWav()));
    element.loop = true;
    element.preload = 'auto';
  }
  return element;
}

function play() {
  const el = getElement();
  el.muted = false;
  void el.play().then(() => { unlocked = true; if (!wanted) el.pause(); }).catch(() => { /* blocked: the next tap tries again */ });
}

/** Call inside a tap. While the alarm should sound but was blocked, the tap starts it. */
export function unlockAlarm() {
  if (wanted) { if (getElement().paused) play(); return; }
  if (unlocked) return;
  const el = getElement();
  el.muted = true;
  void el.play().then(() => {
    unlocked = true;
    if (wanted) return;
    el.pause();
    el.currentTime = 0;
  }).catch(() => { /* not a tap the browser accepts */ });
}

export function startAlarm() {
  if (wanted && element && !element.paused) return;
  wanted = true;
  getElement().currentTime = 0;
  play();
}

export function stopAlarm() {
  wanted = false;
  element?.pause();
}

// iOS pauses the element with the page (locked, another app): carry on when it is back.
document.addEventListener('visibilitychange', () => {
  if (wanted && document.visibilityState === 'visible' && element?.paused) play();
});
