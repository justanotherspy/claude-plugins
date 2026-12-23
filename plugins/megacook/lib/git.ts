/**
 * Everything megacook does with git. The person's own index, branch and commits
 * are never touched: a save point is a commit made through an index of our own
 * and kept under `refs/megacook/`, each cook works in a worktree cut from one,
 * and what a cook made is merged with the project as it is and written to the
 * working files.
 *
 * It takes the command runner as an argument, so the tests run it on real
 * repositories.
 */

import type { Change, Mess, Repo, Snap } from '../types'

export type Ran = { exitCode: number; stdout: string; stderr: string }
export type RunInit = { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }
export type Run = (argv: string[], init?: RunInit) => Promise<Ran>

/**
 * A folder to photograph, the git folder that is its own, and the index of ours
 * that holds the photograph. Git is told all of it and never looks for itself:
 * the copies lie inside the project, so one that has lost its `.git` would lead
 * it to the person's repository.
 */
export type Place = { dir: string; gitDir: string; common?: string; index: string }

export class GitError extends Error {}

/** `git merge-tree --write-tree` came with this one. */
const OLDEST = [2, 38] as const
const MOST_LOOSE_FILES = 5000
const MOST_LOOSE_BYTES = 300 * 1024 * 1024
const MOST_MESS = 1000
const MOST_NESTED = 20
/** More disagreements than this are no job for a cook. */
export const MOST_CONFLICTS = 50
const CHUNK = 200

/** What never belongs in a save point, even in a project whose .gitignore forgot it. */
const CLUTTER = ['node_modules', '.venv', '__pycache__', '.next', '.turbo', '.pytest_cache']
const LEAVE_OUT = [':(exclude,top,glob).claude/worktrees/**', ':(exclude,top,glob).megacook/**', ...CLUTTER.map(name => `:(exclude,top,glob)**/${name}/**`)]

/** The person's settings are for the person. These change what our calls do, or run a program of somebody's. */
const OURS = ['git', ...[
  'core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.quotePath=false', 'core.safecrlf=false', 'core.splitIndex=false', 'gc.auto=0', 'maintenance.auto=false',
  'apply.whitespace=nowarn', 'apply.ignoreWhitespace=no', 'diff.context=3', 'submodule.recurse=false', 'worktree.useRelativePaths=false',
].flatMap(setting => ['-c', setting])]

/** Save points are ours, so they carry no name of the person's. */
const WHO = {
  GIT_AUTHOR_NAME: 'megacook', GIT_AUTHOR_EMAIL: 'megacook@localhost',
  GIT_COMMITTER_NAME: 'megacook', GIT_COMMITTER_EMAIL: 'megacook@localhost',
}

const DIFF = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all']

type Init = Omit<RunInit, 'cwd'>

/** Keeps git in this place, or in this folder, which is the top of a repository. */
function bounds(where: string | Place): Record<string, string> {
  if (typeof where === 'string') return { LC_ALL: 'C', GIT_CEILING_DIRECTORIES: where.slice(0, where.lastIndexOf('/')) || '/' }
  return { LC_ALL: 'C', GIT_DIR: where.gitDir, GIT_WORK_TREE: where.dir, ...(where.common ? { GIT_COMMON_DIR: where.common } : {}) }
}

async function tryGit(run: Run, where: string | Place, args: string[], init: Init = {}): Promise<Ran> {
  return run([...OURS, ...args], { timeoutMs: 120_000, ...init, cwd: typeof where === 'string' ? where : where.dir, env: { ...bounds(where), ...init.env } })
}

async function git(run: Run, where: string | Place, args: string[], init: Init = {}): Promise<string> {
  const { exitCode, stdout, stderr } = await tryGit(run, where, args, init)
  if (exitCode !== 0) throw new GitError(`git ${args.find(word => !word.startsWith('-')) ?? ''} failed: ${lastLines(stderr || stdout, 4) || `exit ${exitCode}`}`)
  return stdout
}

/** The same, on the index of ours. */
const onOurs = ({ index }: Place, init: Init = {}): Init => ({ ...init, env: { GIT_INDEX_FILE: index } })

function lastLines(text: string, count: number): string {
  return text.trim().split('\n').slice(-count).join('\n')
}

const words = (text: string) => text.split('\0').filter(Boolean)
const listed = (paths: string[]) => paths.map(path => `${path}\0`).join('')

// -------------------------------------------------------------------- finding out

export function readVersion(text: string): [number, number] | undefined {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(text) ?? []
  return major === undefined || minor === undefined ? undefined : [Number(major), Number(minor)]
}

/** Why this git will not do, or nothing. */
export async function gitTrouble(run: Run): Promise<string | undefined> {
  const { exitCode, stdout } = await run(['git', '--version']).catch(() => ({ exitCode: 127, stdout: '', stderr: '' }))
  const version = exitCode === 0 ? readVersion(stdout) : undefined
  if (!version) return 'Megacook needs git, and there is none here.'
  const isOld = version[0] < OLDEST[0] || (version[0] === OLDEST[0] && version[1] < OLDEST[1])
  return isOld ? `Megacook needs git ${OLDEST.join('.')} or later. This is ${version.join('.')}.` : undefined
}

/** The repository a folder is in, or nothing when it is in none. The one call that may look further up. */
export async function findRepo(run: Run, cwd: string): Promise<Repo | undefined> {
  const { exitCode, stdout, stderr } = await run([...OURS, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel', '--show-prefix'], { cwd, env: { LC_ALL: 'C' }, timeoutMs: 120_000 })
  if (exitCode !== 0) {
    // Any other complaint is about a repository that is there, and must not get a second one made on top.
    if (/not a git repository/.test(stderr)) return undefined
    throw new GitError(`Git can not work in this folder: ${lastLines(stderr, 4)}`)
  }
  const [common = '', root = '', prefix = ''] = stdout.split('\n')
  return root ? { root, prefix: prefix.replace(/\/$/, ''), common } : undefined
}

export async function makeRepo(run: Run, cwd: string): Promise<Repo> {
  await git(run, cwd, ['init', '-q'])
  const repo = await findRepo(run, cwd)
  if (!repo) throw new GitError('git init ran, and git still finds no repository here.')
  return repo
}

/** Why a save point of this folder would be a bad idea, or nothing. */
export async function saveTrouble(run: Run, { root, prefix }: Repo): Promise<string | undefined> {
  if (prefix && (await tryGit(run, root, ['check-ignore', '-q', '--', prefix])).exitCode === 0) {
    return `Git ignores this folder (${prefix}), so nothing made here could be brought back. Open Claude Code somewhere git looks after.`
  }
  // The copies go in there. Through a link they would end up somewhere nobody looks for them.
  const { stdout: links } = await run(['sh', '-c', 'for one in "$@"; do if [ -L "$one" ]; then echo "$one"; fi; done', 'sh', '.claude', '.claude/worktrees', '.megacook'], { cwd: root })
  if (links.trim()) return `${links.trim().split('\n').join(' and ')} is a link here, and the cooks' copies need a folder of their own there. Megacook does not work in this project.`
  // Files git does not know yet go into the save point too, so their number and weight matter.
  const listing = [...OURS, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...LEAVE_OUT]
  const script = '"$@" | xargs -0 ls -lnd -- 2>/dev/null | awk \'{ n++; s += $5 } END { printf "%d %.0f", n, s }\''
  const { stdout } = await run(['sh', '-c', script, 'sh', ...listing], { cwd: root, timeoutMs: 120_000 })
  const [count = 0, bytes = 0] = stdout.trim().split(' ').map(Number)
  if (count <= MOST_LOOSE_FILES && bytes <= MOST_LOOSE_BYTES) return undefined
  return `Git does not know ${count.toLocaleString('en-US')} files here (${Math.round(bytes / 1024 / 1024)} MB) and nothing tells it to ignore them, so a save point would copy them all. Add what does not belong to .gitignore first.`
}

// ------------------------------------------------------------------ the places

const indexIn = (gitDir: string, orderId: string): string => `${gitDir}/megacook-${orderId}.index`

/** The project's own folder. */
export async function placeOf(run: Run, dir: string, orderId: string): Promise<Place> {
  const gitDir = (await git(run, dir, ['rev-parse', '--absolute-git-dir'])).trim()
  return { dir, gitDir, index: indexIn(gitDir, orderId) }
}

/**
 * A cook's copy. Its `.git` file has to say what git wrote there: a cook may
 * have deleted it, or a program in the copy may have pointed it somewhere else.
 */
export async function copyPlace(run: Run, { common }: Repo, dir: string, orderId: string): Promise<Place> {
  const read = async (path: string): Promise<string> => (await run(['cat', '--', path])).stdout.trim().normalize('NFC')
  const gitDir = (await read(`${dir}/.git`)).replace(/^gitdir: /, '')
  const [name = '', ...more] = gitDir.startsWith(`${common}/worktrees/`.normalize('NFC')) ? gitDir.slice(common.normalize('NFC').length + 11).split('/') : []
  if (!name || name.startsWith('.') || more.length || (await read(`${gitDir}/gitdir`)) !== `${dir}/.git`.normalize('NFC')) {
    throw new GitError(`This cook's copy has lost its .git file, so Megacook leaves it alone. Its files are still in ${dir}. If they are all there, "git worktree repair" in your project's folder makes the copy work again.`)
  }
  return { dir, gitDir, common, index: indexIn(gitDir, orderId) }
}

// -------------------------------------------------------------------- save points

/** The folders in our index that are repositories of their own, such as submodules. */
async function nestedIn(run: Run, place: Place): Promise<string[]> {
  const flip = "tr '\\000\\n' '\\n\\000'"
  const { stdout } = await run(['sh', '-c', `"$@" | ${flip} | grep -a '^160000 ' | ${flip}`, 'sh', ...OURS, 'ls-files', '-s', '-z'], {
    cwd: place.dir, env: { ...bounds(place), GIT_INDEX_FILE: place.index }, timeoutMs: 120_000,
  })
  return words(stdout).map(line => line.slice(line.indexOf('\t') + 1))
}

/**
 * Fills our index with the folder as it is now. What lies in a repository inside
 * it can not come along, so git is kept out of those. Answers with the ones that
 * are new.
 */
async function photograph(run: Run, place: Place): Promise<string[]> {
  // Starting from the folder's own index keeps what git tracks although it is ignored, and is quick.
  // Its time goes with it: that is how git sees that a file may have changed in the very second it was read.
  const { exitCode, stderr } = await run(['sh', '-c', 'if [ -f "$1" ]; then cp -p "$1" "$2"; else rm -f "$2"; fi', 'sh', `${place.gitDir}/index`, place.index])
  if (exitCode !== 0) throw new GitError(`Could not start a save point: ${lastLines(stderr, 2)}`)
  const known = await nestedIn(run, place)
  const empty: string[] = []
  const init = onOurs(place, { timeoutMs: 300_000 })
  const around = () => [...known, ...empty].map(path => `:(exclude,top,literal)${path}`)
  // What git tracks belongs, also in a folder that is left out below. Without a path that is all of it, and an
  // index that holds nothing is fine; the newest git calls `:/` an error there.
  await git(run, place, ['add', '--sparse', '-u', ...(known.length ? ['--', ':/', ...around()] : [])], init)
  for (;;) {
    const added = await tryGit(run, place, ['add', '--sparse', '-A', '--', ':/', ...LEAVE_OUT, ...around()], init)
    if (added.exitCode === 0) break
    // A repository without a commit stops git altogether.
    const [, path] = /'(.+?)\/?' does not have a commit checked out/.exec(added.stderr) ?? []
    if (!path || empty.includes(path) || empty.length >= MOST_NESTED) throw new GitError(`git add failed: ${lastLines(added.stderr, 4)}`)
    empty.push(path)
  }
  const made = (await nestedIn(run, place)).filter(path => !known.includes(path))
  if (made.length) await git(run, place, ['update-index', '--force-remove', '-z', '--stdin'], onOurs(place, { stdin: listed(made) }))
  return [...empty, ...made]
}

async function writeTree(run: Run, place: Place): Promise<string> {
  return (await git(run, place, ['write-tree'], onOurs(place))).trim()
}

/** The tree of a folder as it is now, the messes included. */
export async function treeOf(run: Run, place: Place): Promise<string> {
  await photograph(run, place)
  return writeTree(run, place)
}

/** A save point, and the folders in it that have a git of their own and so are not in it. */
export type Shot = Snap & { nested: string[] }

/** Saves a folder as a commit under one of our refs. The same files as the parent make no new commit. */
export async function snap(run: Run, place: Place, { ref, message, parent, mess = {} }: { ref: string; message: string; parent?: Snap; mess?: Mess }): Promise<Shot> {
  const nested = await photograph(run, place)
  await putBack(run, place, mess)
  const tree = await writeTree(run, place)
  if (parent?.tree !== tree) return { ...(await keep(run, place, { tree, ref, message, parent })), nested }
  await pin(run, place, ref, parent.commit)
  return { commit: parent.commit, tree, nested }
}

/** Keeps a commit from being cleared away. */
export async function pin(run: Run, where: string | Place, ref: string, commit: string): Promise<void> {
  await git(run, where, ['update-ref', ref, commit])
}

async function commitOf(run: Run, where: string | Place, tree: string, message: string, parent?: string): Promise<string> {
  return (await git(run, where, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], { env: WHO })).trim()
}

async function keep(run: Run, where: string | Place, { tree, ref, message, parent }: { tree: string; ref: string; message: string; parent?: Snap | undefined }): Promise<Snap> {
  const commit = await commitOf(run, where, tree, message, parent?.commit)
  await pin(run, where, ref, commit)
  return { commit, tree }
}

/** A save point by its commit alone. */
export async function snapAt(run: Run, { root }: Repo, commit: string): Promise<Snap> {
  return { commit, tree: (await git(run, root, ['rev-parse', '--verify', `${commit}^{tree}`])).trim() }
}

/** What git ignores in a folder, a whole folder as one, but for what lies about in every project. */
export async function ignoredIn(run: Run, place: Place): Promise<string[]> {
  const found = words(await git(run, place, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', ':/', ...LEAVE_OUT], onOurs(place)))
  return found.filter(path => !/^\.(?:megacook|claude\/worktrees)\//.test(path) && !path.split('/').some(part => CLUTTER.includes(part)))
}

// ------------------------------------------------------ what the commands left

type Difference = { path: string; was: string | null; now: string | null }

/** The entries that differ between two trees, as `mode id`, or `null` for no file. */
async function differences(run: Run, { root }: Repo, from: string, to: string): Promise<Difference[]> {
  if (from === to) return []
  const fields = words(await git(run, root, ['diff-tree', '-r', '-z', '--raw', '--full-index', '--no-renames', from, to]))
  const list = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [oldMode = '', newMode = '', oldId = '', newId = ''] = fields[at]!.slice(1).split(' ')
    const entry = (mode: string, id: string) => (mode === '000000' ? null : `${mode} ${id}`)
    list.push({ path: fields[at + 1]!, was: entry(oldMode, oldId), now: entry(newMode, newId) })
  }
  return list
}

/**
 * Adds what a command left to the mess of a copy. Files made by installing,
 * showing or testing are not the cook's work, so they do not land.
 */
export async function addMess(run: Run, repo: Repo, mess: Mess, before: string, after: string): Promise<Mess> {
  const next = { ...mess }
  for (const { path, was, now } of await differences(run, repo, before, after)) {
    const first = next[path]?.now === was && next[path] ? next[path].was : was
    if (first === now) delete next[path]
    else next[path] = { was: first, now }
  }
  if (Object.keys(next).length > MOST_MESS) {
    throw new GitError(`The commands of this order left more than ${MOST_MESS} files that git does not ignore. Add them to .gitignore, or they would land with the work.`)
  }
  return next
}

/** Takes files that are still just as a command left them back to what they were, in our index alone. */
async function putBack(run: Run, place: Place, mess: Mess): Promise<void> {
  const paths = Object.keys(mess)
  if (!paths.length) return
  const held = new Map<string, string>()
  for (let at = 0; at < paths.length; at += CHUNK) {
    for (const line of words(await git(run, place, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--full-name', '--', ...paths.slice(at, at + CHUNK)], onOurs(place)))) {
      const [, mode = '', id = '', path = ''] = /^(\d+) (\w+) \d\t([\s\S]*)$/.exec(line) ?? []
      held.set(path, `${mode} ${id}`)
    }
  }
  // No file is a mode of 0 with an id of zeros, as many as the repository's ids are long.
  const nothing = (now: string | null) => `0 ${'0'.repeat(now?.split(' ')[1]?.length ?? 40)}`
  const lines = paths.flatMap(path => {
    const { was, now } = mess[path]!
    return (held.get(path) ?? null) === now ? [`${was ?? nothing(now)}\t${path}`] : []
  })
  if (lines.length) await git(run, place, ['update-index', '-z', '--index-info'], onOurs(place, { stdin: listed(lines) }))
}

// ------------------------------------------------------------------ the copies

/** Cuts a cook's own copy of the project out of a save point. */
export async function makeCopy(run: Run, { root, prefix }: Repo, path: string, commit: string): Promise<void> {
  await git(run, root, ['worktree', 'add', '-q', '--detach', path, commit], { timeoutMs: 300_000 })
  // A folder with nothing in it that git knows is not in the copy.
  if (prefix) await run(['mkdir', '-p', '--', `${path}/${prefix}`])
}

export async function changes(run: Run, { root }: Repo, from: string, to: string): Promise<Change[]> {
  if (from === to) return []
  return words(await git(run, root, ['diff', '--numstat', '-z', ...DIFF, from, to])).map(line => {
    const [added = '', removed = '', path = ''] = splitTabs(line)
    return { path, added: Number(added) || 0, removed: Number(removed) || 0, isBinary: added === '-' }
  })
}

function splitTabs(line: string): [string, string, string] {
  const first = line.indexOf('\t')
  const second = line.indexOf('\t', first + 1)
  return [line.slice(0, first), line.slice(first + 1, second), line.slice(second + 1)]
}

/** Puts two versions of the same files together. All three are trees, and `base` is what the two started from. */
async function mix(run: Run, { root }: Repo, { base, ours, theirs }: { base: string; ours: string; theirs: string }): Promise<{ tree: string; conflicts: string[] }> {
  if (theirs === base || theirs === ours) return { tree: ours, conflicts: [] }
  if (ours === base) return { tree: theirs, conflicts: [] }
  // Git looks for the common version among the parents. It can be told which one it is only since 2.40.
  const start = await commitOf(run, root, base, 'megacook: before both')
  const [one, other] = [await commitOf(run, root, ours, 'megacook: one', start), await commitOf(run, root, theirs, 'megacook: the other', start)]
  const { exitCode, stdout, stderr } = await tryGit(run, root, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', one, other])
  const [tree, ...conflicts] = words(stdout)
  if (exitCode > 1 || !tree || !/^[0-9a-f]{40,64}$/.test(tree)) throw new GitError(`Git could not put the two versions together: ${lastLines(stderr || stdout, 3)}`)
  return { tree, conflicts }
}

/**
 * Brings a copy up to the newest save point, its own work on top. Where the two
 * disagree, the copy gets git's conflict markers for its cook to settle.
 * `work` is the copy as it is, saved a moment ago, and `base` what it stood on.
 */
export async function catchUp(run: Run, repo: Repo, copy: Place, { base, work, save, ref }: { base: Snap; work: Snap; save: Snap; ref: string }): Promise<{ merged: Snap; conflicts: string[] }> {
  const { tree, conflicts } = await mix(run, repo, { base: base.tree, ours: save.tree, theirs: work.tree })
  if (conflicts.length > MOST_CONFLICTS) throw new GitError(`The project has moved on, and this work disagrees with it about ${conflicts.length} files. That is too much to settle, so the copy was left as it is: ${copy.dir}`)
  const merged = tree === save.tree ? save : await keep(run, copy, { tree, ref, message: 'megacook: caught up', parent: save })
  await git(run, copy, ['update-ref', '--no-deref', 'HEAD', work.commit])
  await git(run, copy, ['read-tree', work.commit])
  // Files that did not change keep their times, so a running dev server sees only what did.
  await tryGit(run, copy, ['update-index', '-q', '--refresh'])
  await git(run, copy, ['checkout', '-q', '-f', '--detach', merged.commit], { timeoutMs: 300_000 })
  return { merged, conflicts }
}

/** What is left of a copy's mess after it caught up: files the save point knows are its own again. */
export async function messAfter(run: Run, { root }: Repo, mess: Mess, merged: string): Promise<Mess> {
  const kept: Mess = {}
  const paths = Object.keys(mess)
  for (let at = 0; at < paths.length; at += CHUNK) {
    const some = paths.slice(at, at + CHUNK)
    const known = new Set(words(await git(run, root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', '--full-tree', merged, '--', ...some])))
    for (const path of some) if (!known.has(path)) kept[path] = { was: null, now: mess[path]!.now }
  }
  return kept
}

/** The files, out of these, that still have conflict markers in them. A repository may ask for longer ones than the usual seven. */
export async function unsettled(run: Run, { root }: Repo, commit: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return []
  const { stdout } = await tryGit(run, root, ['--literal-pathspecs', 'grep', '-l', '-z', '-I', '-E', '^(<{7,}|>{7,}) ', commit, '--', ...paths])
  return words(stdout).map(name => name.slice(commit.length + 1))
}

// --------------------------------------------------------------------- landing

/** The project and a cook's work changed the same lines. */
export class Clash extends GitError {
  constructor(readonly files: string[]) {
    super(`Your project and this work disagree about ${files.join(', ')}, so nothing was changed.`)
  }
}

/**
 * Brings the change between two save points into the project. `now` is the
 * project as it is, saved a moment ago. Git merges the two, so the change finds
 * its place in files that have moved on, and one that is there already is no
 * change. To take something back, turn `from` and `to` round.
 */
export async function land(run: Run, repo: Repo, place: Place, { now, from, to }: { now: Snap; from: string; to: string }): Promise<boolean> {
  const [base, theirs] = [await snapAt(run, repo, from), await snapAt(run, repo, to)]
  const { tree, conflicts } = await mix(run, repo, { base: base.tree, ours: now.tree, theirs: theirs.tree })
  if (conflicts.length) throw new Clash(conflicts)
  if (tree === now.tree) return false
  await writeOut(run, repo, place, now, tree)
  return true
}

/** Turns the person's files from one version into another, whole or not at all. Nothing is staged or committed. */
async function writeOut(run: Run, repo: Repo, place: Place, was: Snap, tree: string): Promise<void> {
  const file = `${place.gitDir}/megacook-${tree.slice(0, 12)}.patch`
  const list = await differences(run, repo, was.tree, tree)
  const old = list.filter(one => one.was !== null).map(({ path }) => path)
  await git(run, repo.root, ['diff', '--binary', '--full-index', ...DIFF, '--src-prefix=a/', '--dst-prefix=b/', `--output=${file}`, was.tree, tree])
  try {
    const { exitCode, stderr } = await tryGit(run, place, ['apply', '--check', file])
    if (exitCode !== 0) throw new GitError(`It does not fit your folder as it is now, so nothing was changed.\n${reasonsIn(stderr)}`)
    const crlf = await withCrlf(run, place, was.tree, old)
    // Git removes the old files before it writes the new ones, so a full disk can stop it between the two.
    const written = await tryGit(run, place, ['apply', file], { timeoutMs: 300_000 })
    const stuck = await stillThere(run, place, list.filter(one => one.now === null).map(({ path }) => path))
    if (written.exitCode === 0 && !stuck.length) return await checkOut(run, place, tree, list.filter(({ path, now }) => now !== null && crlf.has(path)).map(({ path }) => path), true)
    const why = reasonsIn(written.stderr) || `Git could not delete ${stuck.join(', ')}.`
    await putOld(run, place, was, list, crlf)
    const lost = await differences(run, repo, was.tree, await treeOf(run, place))
    if (!lost.length) throw new GitError(`Git could not write all of it, so your files were put back as they were.\n${why}`)
    throw new GitError(`Git stopped half way, and these files of yours are not as they were: ${lost.map(({ path }) => path).join(', ')}. They are safe in a save point. When the cause is gone, this brings them back: git restore --source=${was.commit.slice(0, 12)} -- <file>\n${why}`)
  } finally {
    await run(['rm', '-f', '--', file])
  }
}

const reasonsIn = (stderr: string): string => stderr.replace(/^(?:error|fatal): /gm, '').trim().split('\n').slice(0, 4).join('\n')

/** Which of these files have Windows line endings on disk that git would write back without. */
async function withCrlf(run: Run, place: Place, tree: string, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  await git(run, place, ['read-tree', tree], onOurs(place))
  for (let at = 0; at < paths.length; at += CHUNK) {
    for (const line of words(await git(run, place, ['--literal-pathspecs', 'ls-files', '--eol', '-z', '--', ...paths.slice(at, at + CHUNK)], onOurs(place)))) {
      const [, path] = /^i\/lf\s+w\/crlf\s[^\t]*\t([\s\S]*)$/.exec(line) ?? []
      if (path !== undefined) found.add(path)
    }
  }
  return found
}

async function stillThere(run: Run, { dir }: Place, paths: string[]): Promise<string[]> {
  const found: string[] = []
  for (let at = 0; at < paths.length; at += CHUNK) {
    const { stdout } = await run(['sh', '-c', 'for one in "$@"; do if [ -L "$one" ] || [ -f "$one" ]; then printf "%s\\000" "$one"; fi; done', 'sh', ...paths.slice(at, at + CHUNK).map(path => `./${path}`)], { cwd: dir })
    found.push(...words(stdout).map(path => path.slice(2)))
  }
  return found
}

/** Writes these files of a tree over what is there. */
async function checkOut(run: Run, place: Place, tree: string, paths: string[], hasCrlf: boolean): Promise<void> {
  if (!paths.length) return
  await git(run, place, ['read-tree', tree], onOurs(place))
  await git(run, place, [...(hasCrlf ? ['-c', 'core.autocrlf=true'] : []), 'checkout-index', '-f', '-z', '--stdin'], onOurs(place, { stdin: listed(paths) }))
}

/** Undoes a landing that stopped half way: out with what it added, and the old files over what it changed. */
async function putOld(run: Run, place: Place, was: Snap, list: Difference[], crlf: Set<string>): Promise<void> {
  const added = list.filter(one => one.was === null).map(({ path }) => `./${path}`)
  for (let at = 0; at < added.length; at += CHUNK) await run(['rm', '-f', '--', ...added.slice(at, at + CHUNK)], { cwd: place.dir })
  const old = list.filter(one => one.was !== null).map(({ path }) => path)
  // One that can not be written must not keep the others from coming back. What is missing after this is looked for and named.
  for (const hasCrlf of [false, true]) await checkOut(run, place, was.tree, old.filter(path => crlf.has(path) === hasCrlf), hasCrlf).catch(() => {})
}

/**
 * The save point a cook builds on, without a change of its own that was taken
 * back. Else the next catching up would take that change out of its copy too.
 */
export async function without(run: Run, repo: Repo, { base, from, to, ref }: { base: Snap; from: string; to: string; ref: string }): Promise<Snap> {
  const [before, after] = [await snapAt(run, repo, from), await snapAt(run, repo, to)]
  const { tree, conflicts } = await mix(run, repo, { base: after.tree, ours: base.tree, theirs: before.tree })
  // What came in since can not be told apart from the change. Then all of it counts as the cook's, and none is lost.
  if (conflicts.length) return before
  return keep(run, repo.root, { tree, ref, message: 'megacook: taken back', parent: base })
}

// ----------------------------------------------------------------- cleaning up

export type Leftover = { orderId: string; paths: string[]; refs: string[] }

const REFS = 'refs/megacook/'
const COPY = /^(.*)\/\.claude\/worktrees\/megacook-([a-z0-9]+)-[a-z0-9]+$/

/** Every order that left copies or save points in this repository. */
export async function leftovers(run: Run, { root }: Repo): Promise<Leftover[]> {
  const found = new Map<string, Leftover>()
  const of = (orderId: string) => {
    const one = found.get(orderId) ?? { orderId, paths: [], refs: [] }
    found.set(orderId, one)
    return one
  }
  for (const line of words(await git(run, root, ['worktree', 'list', '--porcelain', '-z']))) {
    const path = line.startsWith('worktree ') ? line.slice(9) : ''
    const [, , orderId] = COPY.exec(path) ?? []
    if (orderId) of(orderId).paths.push(path)
  }
  for (const ref of (await git(run, root, ['for-each-ref', '--format=%(refname)', REFS])).split('\n')) {
    const [orderId] = ref.slice(REFS.length).split('/')
    if (ref.startsWith(REFS) && orderId) of(orderId).refs.push(ref)
  }
  return [...found.values()]
}

/**
 * Deletes an order's copies and save points. Whatever a cook made and nobody kept
 * is gone after this. Worktrees that are not ours are not looked at, also not
 * to tidy up: one on a disk that is not there right now would not survive it.
 */
export async function sweep(run: Run, { root }: Repo, { orderId, paths, refs }: Leftover): Promise<void> {
  // The order may have run in another worktree of this repository than the one it is cleaned from.
  const homes = new Set([root])
  for (const path of paths) {
    homes.add(COPY.exec(path)![1]!)
    const remove = ['worktree', 'remove', '--force', '--force', path]
    if ((await tryGit(run, root, remove, { timeoutMs: 300_000 })).exitCode === 0) continue
    // Git does not remove a copy that has lost its .git file, only what it noted about one that is gone.
    await run(['rm', '-rf', '--', path], { timeoutMs: 300_000 })
    await git(run, root, remove, { timeoutMs: 300_000 })
  }
  if (refs.length) await git(run, root, ['update-ref', '--stdin'], { stdin: refs.map(ref => `delete ${ref}\n`).join('') })
  for (const home of homes) {
    const place = await placeOf(run, home, orderId).catch(() => undefined)
    if (place) await run(['rm', '-f', '--', place.index])
  }
}
