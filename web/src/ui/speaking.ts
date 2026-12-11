/** Empfangspegel (audioLevel, 0 bis 1), ab dem ein Teilnehmer als sprechend gilt. */
export const SPEAKING_LEVEL = 0.01;
/**
 * So lange bleibt „spricht“ nach dem letzten lauten Messwert stehen. Ohne Nachlauf schaltet jede Pause zwischen
 * Silben oder Wörtern die Anzeige aus und wieder an, der Rahmen flackert.
 */
export const SPEAKING_HOLD_MS = 700;

/** Merkt sich je Teilnehmer, wann er zuletzt laut war, und meldet „spricht“ mit Nachlauf. */
export class SpeakingHold {
  private readonly lastLoud = new Map<string, number>();

  update(levels: Record<string, number>, now: number): Set<string> {
    for (const id of this.lastLoud.keys()) if (!(id in levels)) this.lastLoud.delete(id);
    const out = new Set<string>();
    for (const [id, level] of Object.entries(levels)) {
      if (level > SPEAKING_LEVEL) this.lastLoud.set(id, now);
      const t = this.lastLoud.get(id);
      if (t !== undefined && now - t < SPEAKING_HOLD_MS) out.add(id);
    }
    return out;
  }
}
