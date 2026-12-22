/**
 * Packs the project's code for the cloud, as it stands now: committed or not,
 * without what git ignores, and without anything that looks like a secret. The
 * work happens in a scratch repository beside the real one, so the real index,
 * branches and objects are not touched.
 */

import { isSecretPath, MOST_CODE_BYTES } from './home.ts'

type Ran = { exitCode: number; stdout: string; stderr: string }

/** This computer, as the packing needs it. The mod answers with `$`, the station server with Node. */
export type Computer = {
  run: (argv: string[], more?: { env?: Record<string, string>; stdin?: string; timeoutMs?: number }) => Promise<Ran>
  exists: (path: string) => Promise<boolean>
  copy: (from: string, to: string) => Promise<void>
  /** Writes a file and the folders it needs. A link that has its name is replaced, not followed. */
  write: (path: string, contents: string | Uint8Array) => Promise<void>
  size: (path: string) => Promise<number>
  /** Where a path ends once links are followed, and what is there. */
  look: (path: string) => Promise<{ realPath: string; isFile: boolean; size: number }>
  readPart: (path: string, offset: number, length: number) => Promise<Uint8Array>
  list: (path: string) => Promise<{ name: string; isFolder: boolean }[]>
  remove: (path: string) => Promise<void>
}

export type Pack = {
  /** The archive on this computer. */
  path: string
  size: number
  /** Files that stayed home because they look like secrets. */
  kept: string[]
  discard: () => Promise<void>
}

/** Sends every file as git stores it: nothing hidden, filled in or decrypted on the way. */
const ATTRIBUTES = '* -export-ignore -export-subst -filter -text -ident -working-tree-encoding\n'

/** The top of the project's repository, or nothing when it is not in one. */
export async function topOf(computer: Computer, folder: string): Promise<string | undefined> {
  try {
    const ran = await computer.run(['git', '-C', folder, 'rev-parse', '--show-toplevel'])
    return ran.exitCode === 0 ? ran.stdout.trim() || undefined : undefined
  } catch {
    return undefined
  }
}

export async function pack(computer: Computer, top: string): Promise<Pack> {
  const git = async (args: string[], more: { env?: Record<string, string>; stdin?: string } = {}): Promise<string> => {
    // The project's own hooks have no part in this.
    const quiet = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
    const ran = await computer.run(['git', '-C', top, ...quiet, ...args], { timeoutMs: 180_000, ...more })
    if (ran.exitCode !== 0) throw new Error(`git ${args.find(arg => /^[a-z][a-z-]+$/.test(arg)) ?? ''} failed: ${ran.stderr.trim().split('\n')[0] ?? ''}`)
    return ran.stdout
  }
  const absolute = async (name: string) => (await git(['rev-parse', '--path-format=absolute', '--git-path', name])).trim()

  const gitFolder = (await git(['rev-parse', '--absolute-git-dir'])).trim()
  const work = `${gitFolder}/spymaster-${crypto.randomUUID().slice(0, 8)}`
  const discard = () => removeAll(computer, work)
  try {
    await git(['init', '--quiet', '--bare', '--template=', work])
    await computer.write(`${work}/info/attributes`, ATTRIBUTES)
    const objects = await absolute('objects')
    const alternates = { GIT_ALTERNATE_OBJECT_DIRECTORIES: /[:;"]/.test(objects.replace(/^[A-Za-z]:/, '')) ? JSON.stringify(objects) : objects }
    const env = { ...alternates, GIT_INDEX_FILE: `${work}/index`, GIT_OBJECT_DIRECTORY: `${work}/objects` }

    // Starting from the real index saves reading every unchanged file again.
    const index = await absolute('index')
    if (await computer.exists(index)) await computer.copy(index, `${work}/index`)
    await git(['add', '--update'], { env })

    const untracked = split(await git(['ls-files', '--others', '--exclude-standard', '-z'], { env }))
    const kept = untracked.filter(isSecretPath)
    const wanted = untracked.filter(path => !isSecretPath(path))
    if (wanted.length) {
      await git(['--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, stdin: wanted.join('\0') })
    }
    const secrets = split(await git(['ls-files', '-z'], { env })).filter(isSecretPath)
    if (secrets.length) await git(['update-index', '--force-remove', '-z', '--stdin'], { env, stdin: secrets.join('\0') + '\0' })

    const tree = (await git(['write-tree'], { env })).trim()
    const path = `${work}/code.tar.gz`
    await git(['--git-dir', work, 'archive', '--format=tar.gz', '-o', path, tree], { env: alternates })
    const size = await computer.size(path)
    if (size > MOST_CODE_BYTES) {
      throw new Error(`The code comes to ${Math.round(size / 1024 / 1024)} MB packed, and Spymaster sends at most ${MOST_CODE_BYTES / 1024 / 1024} MB. Send it without code, or let the agent clone the repository.`)
    }
    return { path, size, kept: [...new Set([...kept, ...secrets])], discard }
  } catch (error) {
    await discard()
    throw error
  }
}

const split = (list: string): string[] => list.split('\0').filter(Boolean)

/** Clears out the scratch folder. Only ever called on one made above. */
async function removeAll(computer: Computer, folder: string): Promise<void> {
  try {
    for (const entry of await computer.list(folder)) {
      const path = `${folder}/${entry.name}`
      if (entry.isFolder) await removeAll(computer, path)
      else await computer.remove(path)
    }
    await computer.remove(folder)
  } catch {
    // Leftovers in the git folder do no harm.
  }
}
