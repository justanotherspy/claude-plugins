/** Small drawings made of characters. */

const LEVELS = '▁▂▃▄▅▆▇'

const strip = (counts: number[]) => counts.map(count => LEVELS[Math.min(count, LEVELS.length - 1)]).join('')

/** A mission's signal: how much happened in each slice of the last while, newest at the right. */
export function signal(beats: number[], now: number, columns: number, sliceMs = 3000): string {
  const counts = new Array<number>(columns).fill(0)
  for (const at of beats) {
    const slot = columns - 1 - Math.floor((now - at) / sliceMs)
    if (slot >= 0 && slot < columns) counts[slot]!++
  }
  return strip(counts)
}

/** The same for a mission that is over, from its first event to its last. */
export function wave(beats: number[], columns: number): string {
  const first = beats[0]
  const last = beats.at(-1)
  if (first === undefined || last === undefined) return LEVELS[0]!.repeat(columns)
  const counts = new Array<number>(columns).fill(0)
  const span = Math.max(1, last - first)
  for (const at of beats) counts[Math.min(columns - 1, Math.max(0, Math.floor(((at - first) / span) * columns)))]!++
  const most = Math.max(...counts)
  return strip(counts.map(count => Math.round((count / most) * (LEVELS.length - 1))))
}

/** The room a field's own hint takes beside its text while it has the focus. */
const HINT = 24

/** How tall a field has to be to show some text while it is being edited, within reason. */
export function answerRows(text: string, columns: number, most = 8): number {
  const width = Math.max(20, columns - HINT)
  const rows = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0)
  return Math.min(most, Math.max(1, rows))
}
