/** Reads a picture's own header, so that only a real PNG of a sane size gets on the wall. */

/** The most that one drawing may hold, all its pictures together. */
export const MOST_BYTES = 2 * 1024 * 1024
/** A desktop draws no picture with more pixels a side. */
const MOST_SIDE = 4096

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type Size = { width: number; height: number }

const bytesOf = (base64: string): number => Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)

/** The size of a PNG, or what is wrong with it. */
export function readPicture(base64: string): (Size & { bytes: number; trouble?: undefined }) | { trouble: string } {
  const head = Uint8Array.from(atob(base64.slice(0, 32)), letter => letter.charCodeAt(0))
  if (head.length < 24 || SIGNATURE.some((byte, at) => head[at] !== byte)) return { trouble: 'What the show command wrote to $PLATE is not a PNG picture.' }
  const number = (at: number) => ((head[at]! << 24) | (head[at + 1]! << 16) | (head[at + 2]! << 8) | head[at + 3]!) >>> 0
  const [width, height, bytes] = [number(16), number(20), bytesOf(base64)]
  if (!width || !height) return { trouble: 'The picture is empty.' }
  if (width > MOST_SIDE || height > MOST_SIDE) return { trouble: `The picture is ${width}x${height}, too large to show. About 800x600 is right.` }
  if (bytes > MOST_BYTES) return { trouble: `The picture is ${(bytes / 1024 / 1024).toFixed(1)} MB, too large to show. About 800x600 is right.` }
  return { width, height, bytes }
}

/** The room a picture takes: as wide as it may be, no taller than it may be, in cells twice as tall as wide. */
export function fit({ width, height }: Size, most: { columns: number; rows: number }): { columns: number; rows: number } {
  const ratio = height / width / 2
  const columns = Math.max(4, Math.min(255, most.columns, Math.round(most.rows / ratio)))
  return { columns, rows: Math.max(1, Math.min(255, most.rows, Math.round(columns * ratio))) }
}
