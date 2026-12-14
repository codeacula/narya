/**
 * The operator's cue tones (mentions, whispers, the attention feed, AutoMod holds),
 * synthesized in the dashboard and tablet. Stream audio is not here: clips and sounds
 * play in /overlay/clips (`media:play`), and /overlay/sounds speaks TTS (tts.ts).
 */

/** Synthesized cue tone. Dashboard uses these for mentions, whispers, and the attention feed. */
export function playTone(freq: number, durationMs: number, volume: number) {
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
  osc.start();
  osc.stop(ctx.currentTime + durationMs / 1000);
  osc.onended = () => void ctx.close();
}

/**
 * Two-note rise for "chat is talking to you". Louder and longer than the whisper
 * cue (520→660) it sits next to, because a mention is the one chat event the
 * operator is expected to answer — but still short enough not to talk over them.
 */
export function playMentionAlert() {
  playTone(660, 110, 0.34);
  setTimeout(() => playTone(988, 190, 0.3), 105);
}

/** Rising three-note chime, distinct from the two-note mention and whisper cues. */
export function playAttentionChime() {
  playTone(784, 90, 0.22);
  setTimeout(() => playTone(988, 90, 0.2), 95);
  setTimeout(() => playTone(1319, 160, 0.18), 195);
}

/**
 * Two-note "held for review" alert for the AutoMod queue. Deliberately lower and
 * more insistent than the attention chime so a held message reads as needs-a-decision
 * rather than nice-to-know, and distinct from the mention/whisper cues.
 */
export function playAutomodAlert() {
  playTone(587, 120, 0.26);
  setTimeout(() => playTone(880, 170, 0.24), 130);
}
