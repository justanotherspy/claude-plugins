/**
 * What a cook's shell command may not do. It reads the words of a command, not
 * what they come to when it runs, so it keeps honest cooks on their own ground
 * and is no sandbox.
 */

const SHARED = [
  'push', 'pull', 'fetch', 'stash', 'worktree', 'update-ref', 'symbolic-ref', 'branch', 'tag', 'config', 'remote', 'gc', 'prune', 'repack', 'maintenance', 'submodule',
  'commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'notes', 'replace', 'reflog', 'filter-branch', 'fast-import', 'send-pack', '(?:lfs|subtree)\\s+push',
  'checkout\\s+(?:-\\S+\\s+)*(?:-[bB]|--orphan)', 'switch\\s+(?:-\\S+\\s+)*(?:-[cC]|--create|--force-create|--orphan)',
]
/** Options that come before the verb. Some take the word after them. */
const OPTIONS = '(?:\\s+(?:-[cC]|--(?:git-dir|work-tree|namespace|super-prefix|config-env))\\s+\\S+|\\s+-\\S+)*'
const SHARED_GIT = new RegExp(`\\bgit${OPTIONS}\\s+(${SHARED.join('|')})(?![\\w-])`)
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2(?=\n|$)/g

const unquoted = (command: string): string => command.replace(/["'\\]/g, '')

/** What a command asks git to do that reaches past a cook's copy, or nothing. */
export const sharedGit = (command: string): string | undefined => SHARED_GIT.exec(unquoted(command))?.[1]?.replace(/\s+/g, ' ')

export const usesGitHub = (command: string): boolean => /(?:^|[\s;&|(])gh\s/.test(unquoted(command))

/** A path made whole, from the folder it is meant from. */
export function resolve(folder: string, path: string): string {
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${folder}/${path}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

export const isInside = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}/`)

/** Where the words of a command lead that go up with `..`, whatever folder it is in by then. */
export function climbs(command: string, folder: string): string[] {
  const found: string[] = []
  const before: string[] = []
  let at = folder
  for (const piece of command.replace(HEREDOC, '').split(/([;&|\n()])/)) {
    if (piece === '(') before.push(at)
    if (piece === ')') at = before.pop() ?? at
    const words = unquoted(piece).trim().split(/\s+/)
    for (const word of words) {
      for (const part of word.split(/[=:,<>]/)) if (part.split('/').includes('..') && !part.includes('$')) found.push(resolve(at, part))
    }
    const [verb, to] = words
    if (verb === 'cd' && to && !/[$~]|^-/.test(to)) at = resolve(at, to)
  }
  return found
}

/** Whether a command names the person's own project, or anything in it but the cook's copy. */
export function namesProject(command: string, root: string, copy: string): boolean {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // The folder may be called /app, and `src/app/` is no mention of it.
  return new RegExp(`(?<![\\w./-])${escaped}(?![\\w.-])`).test(unquoted(command).replaceAll(copy, ''))
}
