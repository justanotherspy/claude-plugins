/** What a mission left behind, made safe to keep and quick to read. */

import type { MissionFile, MissionHaul } from '../types/index.d.ts'
import { PATCH, REPORT, slug } from './dossier.ts'
import { clip } from './mission.ts'
import { topOf, type Computer } from './pack.ts'
import type { Api } from './wire.ts'

/** Where missions put their files, in the project. Git ignores all of it. */
export const HAULS = '.spymaster'

/** A cloud file's name as one safe name here, whatever the agent called it. */
export function safeName(filename: string, taken: string[]): string {
  const plain = filename.split(/[\\/]/).pop()!.replace(/[^\w.\- ]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 100) || 'file'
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

async function readPatch(computer: Computer, root: string, path: string): Promise<MissionHaul['patch']> {
  const full = `${root}/${path}`
  if (!(await computer.size(full))) return undefined
  const ran = await computer.run(['git', '-C', (await topOf(computer, root)) ?? root, 'apply', '--numstat', '-z', full], { timeoutMs: 60_000 })
  return { path, files: readNumstat(ran.stdout), isApplied: false }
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
    const path =
      /^\+\+\+ "?b\/(.+?)"?\t?$/m.exec(head.join('\n'))?.[1] ??
      /^--- "?a\/(.+?)"?\t?$/m.exec(head.join('\n'))?.[1] ??
      /^diff --git "?a\/.+?"? "?b\/(.+?)"?$/.exec(head[0]!)?.[1] ??
      'a file'
    return {
      path: clip(path, 300),
      notes: head.flatMap(line => {
        const note = NOTES.find(([pattern]) => pattern.test(line))
        return note ? [clip(line.replace(note[0], note[1]), 300)] : []
      }),
      hunks: clip(kept.join('').trimEnd(), 60_000),
      isCut,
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
