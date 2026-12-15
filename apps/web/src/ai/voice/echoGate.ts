/**
 * Keeps the model from hearing itself. Browser echo cancellation removes
 * most of the reply from the microphone, but not all of it (laptop speakers,
 * a loud room, a browser that leaves Web Audio out of its echo reference),
 * and Gemini's voice detection takes what is left for the user talking over
 * it: it stops mid-sentence and answers its own words.
 *
 * So while a reply plays, and for a short tail after it, microphone audio is
 * held back unless it is clearly louder than the echo heard so far: the user
 * talking over the reply on purpose. The echo level is learnt live, so it
 * follows the speaker volume; with headphones there is no echo and ordinary
 * speech gets through at once.
 */

/** A chunk is about 100 ms (audio.ts). */
export const ECHO = {
  /** Louder than this many times the echo counts as the user talking. */
  ratio: 3,
  /** And never quieter than this RMS: breath and keyboard noise are not a barge-in. */
  minRms: 0.02,
  /** Chunks in a row that must be loud: one clap or cough is not a barge-in. */
  loudChunks: 3,
  /** Chunks at the start of each reply that only teach the echo level. */
  warmupChunks: 2,
  /** Room echo outlasts the last sample played. */
  tailMs: 400,
} as const;

export class EchoGate {
  private echo = 0;
  private heard = 0;
  private loud = 0;
  private open = false;
  private held: string[] = [];
  private tailUntil = -Infinity;

  /**
   * The chunks to send now for this microphone chunk: none while it is held
   * back as echo; the held ones too once the user is heard talking over the
   * reply, so the start of what they said is not lost.
   */
  admit(chunk: string, rms: number, playing: boolean, now: number): string[] {
    if (playing) this.tailUntil = now + ECHO.tailMs;
    if (now >= this.tailUntil) {
      this.reset();
      return [chunk];
    }
    if (this.open) return [chunk];
    this.held.push(chunk);
    if (this.held.length > ECHO.loudChunks) this.held.shift();
    this.heard++;
    if (this.heard <= ECHO.warmupChunks) {
      this.echo = Math.max(this.echo, rms);
      return [];
    }
    if (rms > Math.max(ECHO.minRms, this.echo * ECHO.ratio)) {
      if (++this.loud >= ECHO.loudChunks) {
        this.open = true;
        return this.held.splice(0);
      }
    } else {
      this.loud = 0;
      // Only quiet chunks teach the echo level, so the user's own voice never raises the bar against itself.
      this.echo = this.echo * 0.8 + rms * 0.2;
    }
    return [];
  }

  /** Whether the user has talked over the reply now playing. */
  get bargedIn(): boolean {
    return this.open;
  }

  private reset(): void {
    this.echo = 0;
    this.heard = 0;
    this.loud = 0;
    this.open = false;
    this.held = [];
  }
}

export function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}
