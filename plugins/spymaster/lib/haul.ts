/** What a mission left behind, made safe to keep and quick to read. */

import type { MissionFile, MissionHaul } from '../types/index.d.ts'
import { PATCH, REPORT, slug } from './dossier.ts'
import { clip, hidesText } from './mission.ts'
import { topOf, type Computer } from './pack.ts'
import { utf8, type Api } from './wire.ts'

/** Where missions put their files, in the project. Git ignores all of it. */
export const HAULS = '.spymaster'

const LONGEST_NAME = 60

/** A cloud file's name as one safe name here, whatever the agent called it: no path, and no room for a sentence. */
export function safeName(filename: string, taken: string[]): string {
  const whole = filename.split(/[\\/]/).pop()!.replace(/[^\w.-]+/g, '_').replace(/^\.+|\.+$/g, '') || 'file'
  const ending = /\.\w{1,10}$/.exec(whole)?.[0] ?? ''
  const plain = whole.length > LONGEST_NAME ? whole.slice(0, LONGEST_NAME - ending.length) + ending : whole
  let name = plain
  for (let count = 2; taken.some(other => other.toLowerCase() === name.toLowerCase()); count++) name = `${count}-${plain}`
  return name
}

/** Brings the files a mission left into the project, in a folder git ignores. Nothing else is touched. */
export async function collect(from: {
  api: Api
  computer: Computer
  root: string
  mission: { id: string; codename: string }
  /** The largest file to fetch. */
  most: number
}): Promise<{ files: MissionFile[]; haul: MissionHaul }> {
  const { api, computer, root, mission, most } = from
  const outputs = await api.outputs(mission.id)
  const folder = `${HAULS}/${slug(mission.codename)}`
  await checkFolder(computer, root, folder)
  if (!(await computer.exists(`${root}/${HAULS}/.gitignore`))) await computer.write(`${root}/${HAULS}/.gitignore`, '*\n')

  const files: string[] = []
  const missed: string[] = []
  let report: string | undefined
  for (const file of outputs) {
    const name = safeName(file.filename, files)
    if (file.size_bytes > most) {
      missed.push(`${name} (${Math.round(file.size_bytes / 1_000_000)} MB; download it from the Console)`)
      continue
    }
    const bytes = await api.download(file.id)
    await computer.write(`${root}/${folder}/${name}`, bytes)
    files.push(name)
    if (name === REPORT) report = clip(new TextDecoder().decode(bytes), 12_000)
  }
  const patch = files.includes(PATCH) ? await readPatch(computer, root, `${folder}/${PATCH}`) : undefined
  return { files: outputs, haul: { folder, files, missed, ...(report ? { report } : {}), ...(patch ? { patch } : {}) } }
}

/** A project can carry a link by the folder's name, and what is written there would land somewhere else. */
async function checkFolder(computer: Computer, root: string, folder: string): Promise<void> {
  const real = async (path: string) => (await computer.look(path)).realPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const top = await real(root)
  for (const path of [HAULS, folder]) {
    if ((await computer.exists(`${root}/${path}`)) && (await real(`${root}/${path}`)) !== `${top}/${path}`) {
      throw new Error(`${path} in this project is a link to another place, so nothing was written. Remove it, then try again.`)
    }
  }
}

async function readPatch(computer: Computer, root: string, path: string): Promise<MissionHaul['patch']> {
  const full = `${root}/${path}`
  if (!(await computer.size(full))) return undefined
  const ran = await computer.run(['git', '-C', (await topOf(computer, root)) ?? root, 'apply', '--numstat', '-z', full], { timeoutMs: 60_000 })
  // The ones worth a look come first, so that a long list does not hide them.
  const files = readNumstat(ran.stdout).sort((one, other) => Number(other.isRisky) - Number(one.isRisky))
  return { path, files, isApplied: false }
}

/** Files that act by themselves once they are in a project: worth a look before a patch goes in. */
const RISKY = /(^|\/)(\.claude|\.github|\.husky|\.githooks|\.vscode|\.devcontainer|\.circleci|\.cursor)\/|(^|\/)(\.envrc|\.mcp\.json|\.gitattributes|\.gitmodules|\.npmrc|CLAUDE\.md|AGENTS\.md|Makefile|justfile|package\.json|conftest\.py|setup\.py|build\.rs)$/i

export type PatchFile = { path: string; added: number; removed: number; isRisky: boolean }

/** Reads what `git apply --numstat -z` says of a patch. */
export function readNumstat(output: string): PatchFile[] {
  return output.split('\0').flatMap(line => {
    const [, added, removed, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line) ?? []
    return path ? [{ path: clip(path, 300), added: Number(added) || 0, removed: Number(removed) || 0, isRisky: RISKY.test(path) }] : []
  })
}

/** One file's part of a patch: what git says of it, and its hunks. */
export type PatchPart = { path: string; notes: string[]; hunks: string; isCut: boolean }

const MOST_LINES = 600
const MOST_PARTS = 60
const MOST_CHARACTERS = 60_000

/** Reads a path git put in quotes, where a backslash and three digits stand for a byte. */
function unquote(path: string): string {
  const plain = Array.from(utf8(path), byte => String.fromCharCode(byte)).join('')
  const read = plain.replace(/\\([0-7]{3}|.)/g, (_, code: string) => (code.length === 3 ? String.fromCharCode(parseInt(code, 8) & 255) : (ESCAPES[code] ?? code)))
  return new TextDecoder().decode(Uint8Array.from(read, character => character.charCodeAt(0)))
}

const ESCAPES: Record<string, string> = { t: '\t', n: '\n', r: '\r', a: '\u0007', b: '\b', f: '\f', v: '\v' }

/** The path a patch gives a file: from its new name, else its old one, else its first line. */
function pathOf(head: string): string {
  for (const pattern of [/^\+\+\+ ("?)b\/(.+?)\1\t?$/m, /^--- ("?)a\/(.+?)\1\t?$/m, /^rename to ("?)(.+?)\1$/m, /^diff --git "?a\/.+?"? ("?)b\/(.+?)\1$/m]) {
    const [, quote, path] = pattern.exec(head) ?? []
    if (path) return quote ? unquote(path) : path
  }
  return 'a file'
}

/**
 * The changes in a patch that `splitPatch` shows nothing of, going by git's own
 * list. Git also takes forms of patch that this does not read.
 */
export function unshown(parts: PatchPart[], files: PatchFile[]): PatchFile[] {
  const seen = parts.map(part => part.path)
  return files.filter(file => {
    const at = seen.indexOf(file.path)
    if (at >= 0) seen.splice(at, 1)
    return at < 0
  })
}

/** Splits a patch by file, for reading. A long one is cut between hunks, so what is left still reads as a diff. */
export function splitPatch(patch: string): PatchPart[] {
  const parts = patch.split(/^(?=diff --git )/m).filter(part => part.startsWith('diff --git '))
  return parts.slice(0, MOST_PARTS).map(part => {
    const start = part.search(/^@@ /m)
    const head = (start < 0 ? part : part.slice(0, start)).split('\n')
    const kept: string[] = []
    let lines = 0
    let isCut = false
    for (const hunk of start < 0 ? [] : part.slice(start).split(/^(?=@@ )/m)) {
      const length = hunk.split('\n').length
      if (kept.length && lines + length > MOST_LINES) {
        isCut = true
        break
      }
      kept.push(hunk)
      lines += length
    }
    const hunks = kept.join('').trimEnd()
    return {
      path: clip(pathOf(head.join('\n')), 300),
      notes: [
        ...head.flatMap(line => {
          const note = NOTES.find(([pattern]) => pattern.test(line))
          return note ? [clip(line.replace(note[0], note[1]), 300)] : []
        }),
        ...(hidesText(hunks) ? ['It has characters that do not show or that turn text around. They are left out below'] : []),
      ],
      hunks: clip(hunks, MOST_CHARACTERS),
      isCut: isCut || hunks.length > MOST_CHARACTERS,
    }
  })
}

const NOTES: [RegExp, string][] = [
  [/^new file mode 100755$/, 'New file, and it can be run'],
  [/^new file mode 120000$/, 'New symbolic link'],
  [/^new file mode .*$/, 'New file'],
  [/^deleted file mode .*$/, 'Deleted'],
  [/^rename from (.*)$/, 'Renamed from $1'],
  [/^new mode 100755$/, 'Can now be run'],
  [/^new mode 100644$/, 'Can no longer be run'],
  [/^(GIT binary patch|Binary files .*)$/, 'Not text, so there is nothing to read here'],
]
