/**
 * The git half on real repositories, since this is where work could get lost.
 * Run it with `bun test ./checks/git.bun.ts`; `claude plugin test` has no git.
 */

import { afterAll, beforeEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  addMess, catchUp, changes, copyPlace, findRepo, gitTrouble, ignoredIn, land, leftovers, makeCopy, makeRepo, messAfter, placeOf, readVersion, saveTrouble, snap, snapAt, sweep, treeOf, unsettled, without,
  type Place, type Run, type Shot,
} from '../lib/git.ts'
import type { Mess, Repo, Snap } from '../types'

const run: Run = async (argv, { cwd, env, stdin } = {}) => {
  const { status, stdout, stderr } = spawnSync(argv[0]!, argv.slice(1), { cwd, env: { ...process.env, ...env }, input: stdin, maxBuffer: 64 * 1024 * 1024 })
  return { exitCode: status ?? 1, stdout: stdout.toString(), stderr: stderr.toString() }
}

const made: string[] = []
let root = ''
let repo: Repo

const at = (...path: string[]) => join(root, ...path)
const put = (path: string, text: string | Buffer) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text))
const get = (path: string) => readFileSync(path, 'utf8')
const git = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root })
  if (status !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`)
  return stdout.toString()
}
const LINES = Array.from({ length: 30 }, (_, at) => `line ${at + 1}`)
const page = (edits: Record<number, string> = {}) => `${LINES.map((line, at) => edits[at + 1] ?? line).join('\n')}\n`

beforeEach(async () => {
  root = spawnSync('realpath', [mkdtempSync(join(tmpdir(), 'megacook-'))]).stdout.toString().trim()
  made.push(root)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Pat')
  git('config', 'user.email', 'pat@example.com')
  put(at('page.txt'), page())
  put(at('.gitignore'), 'secret.env\n')
  git('add', '-A')
  git('commit', '-qm', 'first')
  repo = (await findRepo(run, root))!
})

afterAll(() => {
  for (const path of made) rmSync(path, { recursive: true, force: true })
})

/** A cook's copy, cut from a save point. */
async function copyOf(name: string, save: Snap): Promise<{ dir: string; shot: () => Promise<Shot>; mess: Mess; place: Place; base: Snap }> {
  const dir = at('.claude/worktrees', `megacook-order-${name}`)
  await makeCopy(run, repo, dir, save.commit)
  const place = await copyPlace(run, repo, dir, 'order')
  const cook = {
    dir, place, base: save, mess: {} as Mess,
    shot: () => snap(run, place, { ref: `refs/megacook/order/${name}`, message: name, parent: cook.base, mess: cook.mess }),
  }
  return cook
}

/** Brings a change into the project as it is now, or takes it out again. */
const bring = async (from: Snap, to: Snap) => land(run, repo, await placeOf(run, root, 'order'), { now: await saveHome(from), from: from.commit, to: to.commit })
const catching = async (cook: { place: Place; base: Snap; shot: () => Promise<Snap> }, name: string, save: Snap) =>
  catchUp(run, repo, cook.place, { base: cook.base, work: await cook.shot(), save, ref: `refs/megacook/order/${name}` })

const saveHome = async (parent?: Snap) => snap(run, await placeOf(run, root, 'order'), { ref: 'refs/megacook/order/save', message: 'save', ...(parent ? { parent } : {}) })

test('reads versions, and wants 2.38', async () => {
  expect(readVersion('git version 2.39.5 (Apple Git-154)')).toEqual([2, 39])
  expect(await gitTrouble(run)).toBeUndefined()
  expect(await gitTrouble(async () => ({ exitCode: 0, stdout: 'git version 2.34.1\n', stderr: '' }))).toContain('2.38')
  expect(await gitTrouble(async () => Promise.reject(new Error('ENOENT')))).toContain('needs git')
})

test('a save point holds the folder as it is and touches nothing of the person’s', async () => {
  put(at('page.txt'), page({ 3: 'staged' }))
  git('add', 'page.txt')
  put(at('page.txt'), page({ 3: 'staged', 5: 'not staged' }))
  put(at('new.txt'), 'untracked\n')
  put(at('secret.env'), 'KEY=1\n')
  put(at('node_modules/x/index.js'), 'x\n')
  put(at('web/node_modules/y/index.js'), 'y\n')
  const before = [git('status', '--porcelain=v2', '--branch'), git('rev-parse', 'HEAD'), git('diff', '--cached'), git('diff')]
  const save = await saveHome()
  expect([git('status', '--porcelain=v2', '--branch'), git('rev-parse', 'HEAD'), git('diff', '--cached'), git('diff')]).toEqual(before)
  expect(git('ls-tree', '-r', '--name-only', save.commit).trim().split('\n')).toEqual(['.gitignore', 'new.txt', 'page.txt'])
  expect(git('show', `${save.commit}:page.txt`)).toBe(page({ 3: 'staged', 5: 'not staged' }))
  expect(git('log', '-1', '--format=%an %ae', save.commit).trim()).toBe('megacook megacook@localhost')
  // The same files make the same save point.
  expect(await saveHome(save)).toEqual(save)
  expect(await snapAt(run, repo, save.commit)).toEqual({ commit: save.commit, tree: save.tree })
})

test('sees a change of the same length, made in the second in which git last looked', async () => {
  put(at('page.txt'), page({ 5: 'one' }))
  git('add', 'page.txt')
  put(at('page.txt'), page({ 5: 'two' }))
  await Bun.sleep(1100)
  const save = await saveHome()
  expect(git('show', `${save.commit}:page.txt`)).toBe(page({ 5: 'two' }))
})

test('keeps what git tracks although it is ignored', async () => {
  put(at('secret.env'), 'SAMPLE=1\n')
  git('add', '-f', 'secret.env')
  git('commit', '-qm', 'a sample')
  put(at('secret.env'), 'SAMPLE=2\n')
  const save = await saveHome()
  expect(git('show', `${save.commit}:secret.env`)).toBe('SAMPLE=2\n')
})

test('starts from nothing: no repository, no commits, no files', async () => {
  const bare = spawnSync('realpath', [mkdtempSync(join(tmpdir(), 'megacook-'))]).stdout.toString().trim()
  made.push(bare)
  expect(await findRepo(run, bare)).toBeUndefined()
  root = bare
  repo = await makeRepo(run, bare)
  expect(repo).toEqual({ root: bare, prefix: '', common: join(bare, '.git') })
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'index.html'), '<h1>Hi</h1>\n')
  const shot = await cook.shot()
  expect(await bring(save, shot)).toBe(true)
  expect(get(at('index.html'))).toBe('<h1>Hi</h1>\n')
  expect(git('status', '--porcelain')).toBe('?? .claude/\n?? index.html\n')
})

test('a repository git refuses to read is not one to start over', async () => {
  const refusing: Run = async () => ({ exitCode: 128, stdout: '', stderr: `fatal: detected dubious ownership in repository at '${root}'` })
  await expect(findRepo(refusing, root)).rejects.toThrow('dubious ownership')
})

test('says no to a folder full of files git does not know', async () => {
  expect(await saveTrouble(run, repo)).toBeUndefined()
  for (let one = 0; one < 5001; one++) put(at('data', `${one}.txt`), '')
  expect(await saveTrouble(run, repo)).toContain('.gitignore')
  put(at('.gitignore'), 'data/\n')
  expect(await saveTrouble(run, repo)).toBeUndefined()
  expect(await saveTrouble(run, (await findRepo(run, at('data')))!)).toContain('ignores this folder')
})

test('lands every kind of change on the working files, and takes it back', async () => {
  put(at('old.txt'), 'old\n')
  put(at('run.sh'), 'echo hi\n')
  put(at('odd name — ü.txt'), 'odd\n')
  git('add', '-A')
  git('commit', '-qm', 'second')
  // Settings that change how a diff is written must not get in the way.
  git('config', 'diff.noprefix', 'true')
  git('config', 'diff.external', '/bin/false')
  git('config', 'color.ui', 'always')
  put(at('page.txt'), page({ 2: 'mine, not committed' }))
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255, 254, 0, 10, 13])
  put(join(cook.dir, 'page.txt'), page({ 2: 'mine, not committed', 25: 'by basil' }))
  put(join(cook.dir, 'art/logo.png'), png)
  put(join(cook.dir, 'odd name — ü.txt'), 'odder\n')
  rmSync(join(cook.dir, 'old.txt'))
  chmodSync(join(cook.dir, 'run.sh'), 0o755)
  symlinkSync('page.txt', join(cook.dir, 'link'))
  const shot = await cook.shot()
  expect((await changes(run, repo, save.commit, shot.commit)).map(({ path }) => path).sort()).toEqual(['art/logo.png', 'link', 'odd name — ü.txt', 'old.txt', 'page.txt', 'run.sh'])

  expect(await bring(save, shot)).toBe(true)
  expect(get(at('page.txt'))).toBe(page({ 2: 'mine, not committed', 25: 'by basil' }))
  expect(readFileSync(at('art/logo.png')).equals(png)).toBe(true)
  expect(get(at('odd name — ü.txt'))).toBe('odder\n')
  expect(existsSync(at('old.txt'))).toBe(false)
  expect(statSync(at('run.sh')).mode & 0o111).not.toBe(0)
  expect(lstatSync(at('link')).isSymbolicLink()).toBe(true)
  expect(git('diff', '--cached', '--no-ext-diff')).toBe('')
  expect(existsSync(at('.git', `megacook-${shot.commit.slice(0, 12)}.patch`))).toBe(false)
  // The save point after it has just what the cook made.
  expect((await saveHome(save)).tree).toBe(shot.tree)

  put(at('page.txt'), page({ 2: 'mine, not committed', 12: 'mine, since', 25: 'by basil' }))
  expect(await bring(shot, save)).toBe(true)
  expect(get(at('page.txt'))).toBe(page({ 2: 'mine, not committed', 12: 'mine, since' }))
  expect(existsSync(at('art'))).toBe(false)
  expect(get(at('old.txt'))).toBe('old\n')
})

test('lands whole or not at all', async () => {
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'aaa.txt'), 'new\n')
  put(join(cook.dir, 'page.txt'), page({ 10: 'by basil' }))
  const shot = await cook.shot()
  put(at('page.txt'), page({ 10: 'mine, a moment ago' }))
  await expect(bring(save, shot)).rejects.toThrow('nothing was changed')
  expect(existsSync(at('aaa.txt'))).toBe(false)
  expect(get(at('page.txt'))).toBe(page({ 10: 'mine, a moment ago' }))
})

test('a file git ignores is never written over', async () => {
  put(at('secret.env'), 'KEY=mine\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  expect(existsSync(join(cook.dir, 'secret.env'))).toBe(false)
  put(join(cook.dir, '.gitignore'), '')
  put(join(cook.dir, 'secret.env'), 'KEY=cook\n')
  const shot = await cook.shot()
  await expect(bring(save, shot)).rejects.toThrow('already exists')
  expect(get(at('secret.env'))).toBe('KEY=mine\n')
  expect(get(at('.gitignore'))).toBe('secret.env\n')
})

test('works from a folder inside the repository', async () => {
  put(at('apps/web/index.html'), 'web\n')
  mkdirSync(at('apps/empty'), { recursive: true })
  const inside = (await findRepo(run, at('apps/web')))!
  expect(inside).toEqual({ root, prefix: 'apps/web', common: at('.git') })
  const save = await saveHome()
  const dir = at('.claude/worktrees/megacook-order-basil')
  await makeCopy(run, (await findRepo(run, at('apps/empty')))!, dir, save.commit)
  expect(statSync(join(dir, 'apps/empty')).isDirectory()).toBe(true)
  expect(get(join(dir, 'apps/web/index.html'))).toBe('web\n')
})

test('two stations land one after the other', async () => {
  const save = await saveHome()
  const [basil, miso] = [await copyOf('basil', save), await copyOf('miso', save)]
  put(join(basil.dir, 'page.txt'), page({ 2: 'by basil' }))
  put(join(miso.dir, 'page.txt'), page({ 28: 'by miso' }))
  await bring(save, await basil.shot())
  const newer = await saveHome(save)
  const { merged, conflicts } = await catching(miso, 'miso', newer)
  expect(conflicts).toEqual([])
  expect(get(join(miso.dir, 'page.txt'))).toBe(page({ 2: 'by basil', 28: 'by miso' }))
  miso.base = newer
  expect((await miso.shot()).tree).toBe(merged.tree)
  await bring(newer, merged)
  expect(get(at('page.txt'))).toBe(page({ 2: 'by basil', 28: 'by miso' }))
})

test('a change that was taken back stays in the copy that made it', async () => {
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'page.txt'), page({ 5: 'by basil' }))
  const first = await cook.shot()
  await bring(save, first)
  // The project moves on, the copy catches up, and the cook goes on.
  put(at('page.txt'), page({ 5: 'by basil', 20: 'by hand' }))
  const next = await saveHome(save)
  const { merged } = await catching(cook, 'basil', next)
  expect(merged).toEqual(next)
  cook.base = next
  put(join(cook.dir, 'page.txt'), page({ 5: 'by basil', 12: 'more', 20: 'by hand' }))

  await bring(first, save)
  expect(get(at('page.txt'))).toBe(page({ 20: 'by hand' }))
  const base = await without(run, repo, { base: next, from: save.commit, to: first.commit, ref: 'refs/megacook/order/base-basil' })
  expect(git('show', `${base.commit}:page.txt`)).toBe(page({ 20: 'by hand' }))
  cook.base = base
  // The project moves on once more, and the copy keeps all of its own when it catches up.
  put(at('page.txt'), page({ 20: 'by hand', 28: 'again' }))
  const last = await saveHome(base)
  const again = await catching(cook, 'basil', last)
  expect(again.conflicts).toEqual([])
  expect(get(join(cook.dir, 'page.txt'))).toBe(page({ 5: 'by basil', 12: 'more', 20: 'by hand', 28: 'again' }))
  expect(await changes(run, repo, last.commit, again.merged.commit)).toEqual([{ path: 'page.txt', added: 2, removed: 2, isBinary: false }])
  expect(git('status', '--porcelain')).toBe(' M page.txt\n?? .claude/\n')
})

test('files that did not change keep their times when a copy catches up', async () => {
  put(at('still.txt'), 'still\n')
  const save = await saveHome()
  const miso = await copyOf('miso', save)
  put(join(miso.dir, 'mine.txt'), 'by miso\n')
  const before = [statSync(join(miso.dir, 'still.txt')).mtimeMs, statSync(join(miso.dir, 'mine.txt')).mtimeMs]
  put(at('page.txt'), page({ 2: 'since' }))
  const newer = await saveHome(save)
  await Bun.sleep(1100)
  await catching(miso, 'miso', newer)
  expect([statSync(join(miso.dir, 'still.txt')).mtimeMs, statSync(join(miso.dir, 'mine.txt')).mtimeMs]).toEqual(before)
  expect(get(join(miso.dir, 'page.txt'))).toBe(page({ 2: 'since' }))
})

test('two stations that disagree leave markers in the copy, never in the project', async () => {
  const save = await saveHome()
  const [basil, miso] = [await copyOf('basil', save), await copyOf('miso', save)]
  put(join(basil.dir, 'page.txt'), page({ 10: 'by basil' }))
  put(join(miso.dir, 'page.txt'), page({ 10: 'by miso' }))
  put(join(miso.dir, 'mine.txt'), 'miso\n')
  await bring(save, await basil.shot())
  const newer = await saveHome(save)
  const { conflicts } = await catching(miso, 'miso', newer)
  expect(conflicts).toEqual(['page.txt'])
  expect(get(join(miso.dir, 'page.txt'))).toContain('<<<<<<<')
  expect(get(join(miso.dir, 'mine.txt'))).toBe('miso\n')
  expect(get(at('page.txt'))).toBe(page({ 10: 'by basil' }))
  miso.base = newer
  expect(await unsettled(run, repo, (await miso.shot()).commit, conflicts)).toEqual(['page.txt'])
  // The cook settles it.
  put(join(miso.dir, 'page.txt'), page({ 10: 'by basil and miso' }))
  const settled = await miso.shot()
  expect(await unsettled(run, repo, settled.commit, conflicts)).toEqual([])
  await bring(newer, settled)
  expect(get(at('page.txt'))).toBe(page({ 10: 'by basil and miso' }))
  expect(get(at('mine.txt'))).toBe('miso\n')
})

test('what the commands left does not land, and what the cook wrote does', async () => {
  put(at('lock.json'), '{"v":1}\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  const command = async (work: () => void) => {
    const before = await treeOf(run, cook.place)
    work()
    cook.mess = await addMess(run, repo, cook.mess, before, await treeOf(run, cook.place))
  }
  put(join(cook.dir, 'game.js'), 'one\n')
  await command(() => {
    put(join(cook.dir, 'lock.json'), '{"v":2}\n')
    put(join(cook.dir, 'dist/out.js'), 'built\n')
    rmSync(join(cook.dir, '.gitignore'))
  })
  await command(() => put(join(cook.dir, 'dist/out.js'), 'built again\n'))
  expect(Object.keys(cook.mess).sort()).toEqual(['.gitignore', 'dist/out.js', 'lock.json'])
  expect((await changes(run, repo, save.commit, (await cook.shot()).commit)).map(({ path }) => path)).toEqual(['game.js'])
  // The cook changes one of them itself, so it is the cook's.
  put(join(cook.dir, 'lock.json'), '{"v":3}\n')
  expect((await changes(run, repo, save.commit, (await cook.shot()).commit)).map(({ path }) => path)).toEqual(['game.js', 'lock.json'])
  // A command that puts a file back leaves no mess of it.
  await command(() => put(join(cook.dir, '.gitignore'), 'secret.env\n'))
  expect(Object.keys(cook.mess).sort()).toEqual(['dist/out.js', 'lock.json'])
})

test('a mess does not stop a copy from catching up', async () => {
  put(at('lock.json'), '{"v":1}\n')
  const save = await saveHome()
  const cook = await copyOf('miso', save)
  put(join(cook.dir, 'game.js'), 'one\n')
  const before = await treeOf(run, cook.place)
  put(join(cook.dir, 'lock.json'), '{"v":2,"by":"npm"}\n')
  put(join(cook.dir, 'dist/out.js'), 'built\n')
  put(join(cook.dir, 'dist/two.js'), 'built\n')
  cook.mess = await addMess(run, repo, cook.mess, before, await treeOf(run, cook.place))
  put(at('lock.json'), '{"v":1,"by":"basil"}\n')
  put(at('dist/two.js'), 'by hand\n')
  const newer = await saveHome(save)
  const { merged } = await catching(cook, 'miso', newer)
  cook.mess = await messAfter(run, repo, cook.mess, merged.commit)
  cook.base = newer
  expect(get(join(cook.dir, 'lock.json'))).toBe('{"v":1,"by":"basil"}\n')
  expect(get(join(cook.dir, 'dist/two.js'))).toBe('by hand\n')
  expect(Object.keys(cook.mess)).toEqual(['dist/out.js'])
  expect((await changes(run, repo, newer.commit, (await cook.shot()).commit)).map(({ path }) => path)).toEqual(['game.js'])
})

test('too much mess is said, not carried along', async () => {
  const cook = await copyOf('basil', await saveHome())
  const before = await treeOf(run, cook.place)
  for (let one = 0; one < 1001; one++) put(join(cook.dir, 'out', `${one}.txt`), '')
  await expect(addMess(run, repo, {}, before, await treeOf(run, cook.place))).rejects.toThrow('.gitignore')
})

test('finds what orders left and deletes only the one asked for', async () => {
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  await cook.shot()
  put(join(cook.dir, 'node_modules/x.js'), 'x\n')
  await makeCopy(run, repo, at('.claude/worktrees/megacook-other-miso'), save.commit)
  await makeCopy(run, repo, at('.claude/worktrees/somebody-else'), save.commit)
  const found = await leftovers(run, repo)
  expect(found.map(({ orderId, paths, refs }) => [orderId, paths.length, refs.length]).sort()).toEqual([['order', 1, 2], ['other', 1, 0]])
  await sweep(run, repo, found.find(({ orderId }) => orderId === 'order')!)
  expect(existsSync(cook.dir)).toBe(false)
  expect(existsSync(at('.claude/worktrees/megacook-other-miso'))).toBe(true)
  expect(existsSync(at('.claude/worktrees/somebody-else'))).toBe(true)
  expect((await leftovers(run, repo)).map(({ orderId }) => orderId)).toEqual(['other'])
  expect(git('for-each-ref', 'refs/megacook/')).toBe('')
  expect(existsSync(at('.git/megacook-order.index'))).toBe(false)
  expect(get(at('page.txt'))).toBe(page())
})

// Every one of these went wrong once.

const state = () => [git('symbolic-ref', 'HEAD'), git('rev-parse', 'HEAD'), git('diff', '--cached'), git('diff')]

test('a copy that has lost its .git, or was given another, leads nobody to the person’s repository', async () => {
  put(at('page.txt'), page({ 3: 'staged' }))
  git('add', 'page.txt')
  put(at('page.txt'), page({ 3: 'staged', 5: 'not staged' }))
  git('worktree', 'add', '-q', '-b', 'side', at('../', `${root.split('/').at(-1)}-side`))
  made.push(`${root}-side`)
  const before = state()
  const cook = await copyOf('basil', await saveHome())
  const link = get(join(cook.dir, '.git'))
  const other = mkdtempSync(join(tmpdir(), 'megacook-'))
  made.push(other)
  spawnSync('git', ['init', '-q'], { cwd: other })
  for (const text of [undefined, 'gitdir: ../../../.git\n', `gitdir: ${join(other, '.git')}\n`, get(join(`${root}-side`, '.git'))]) {
    if (text === undefined) rmSync(join(cook.dir, '.git'))
    else put(join(cook.dir, '.git'), text)
    await expect(copyPlace(run, repo, cook.dir, 'order')).rejects.toThrow('lost its .git')
  }
  // One that was found before still works on its own files alone.
  put(join(cook.dir, 'mine.txt'), 'by basil\n')
  rmSync(join(cook.dir, '.git'))
  await catching(cook, 'basil', await saveHome())
  expect(state()).toEqual(before)
  git('worktree', 'repair')
  expect(get(join(cook.dir, '.git'))).toBe(link)
  expect((await copyPlace(run, repo, cook.dir, 'order')).gitDir).toBe(cook.place.gitDir)
})

test('a landing that stops half way puts everything back, or says what is not', async () => {
  put(at('zeta.txt'), 'zeta\n')
  git('add', '-A')
  git('commit', '-qm', 'second')
  put(at('zeta.txt'), 'zeta, edited\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'sound.wav'), 'la la la\n')
  put(join(cook.dir, 'zeta.txt'), 'zeta, edited by basil\n')
  rmSync(join(cook.dir, 'page.txt'))
  const shot = await cook.shot()
  const place = await placeOf(run, root, 'order')
  const before = git('status', '--porcelain')
  let isBroken = false
  const full: Run = async (argv, init) => {
    if (isBroken && argv.includes('checkout-index')) return { exitCode: 1, stdout: '', stderr: 'error: unable to write file' }
    if (!argv.includes('apply') || argv.includes('--check')) return run(argv, init)
    for (const name of ['zeta.txt', 'page.txt']) rmSync(at(name))
    put(at('sound.wav'), 'la')
    return { exitCode: 1, stdout: '', stderr: "error: failed to write to 'sound.wav': No space left on device\n" }
  }
  const change = { now: save, from: save.commit, to: shot.commit }
  await expect(land(full, repo, place, change)).rejects.toThrow(/put back as they were\.\nfailed to write to 'sound.wav': No space/)
  expect(git('status', '--porcelain')).toBe(before)
  expect([get(at('zeta.txt')), get(at('page.txt')), existsSync(at('sound.wav'))]).toEqual(['zeta, edited\n', page(), false])
  isBroken = true
  await expect(land(full, repo, place, change)).rejects.toThrow(/not as they were: page.txt, zeta.txt\. .*git restore --source=/)
  git('restore', `--source=${save.commit}`, '--', 'page.txt', 'zeta.txt')
  expect(git('status', '--porcelain')).toBe(before)
})

test('a change finds its own place in a file that has moved on', async () => {
  const steps = (...names: string[]) => names.map(name => `- name: ${name}\n  run: make\n  with:\n    depth: 0\n`).join('')
  const plus = (text: string, name: string) => text.replace(`- name: ${name}\n  run: make\n`, `- name: ${name}\n  run: make\n  timeout: 10\n`)
  put(at('ci.yml'), steps('lint', 'build', 'test', 'deploy'))
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'ci.yml'), plus(steps('lint', 'build', 'test', 'deploy'), 'build'))
  const shot = await cook.shot()
  // The person takes that step out before it lands. The next step looks just the same.
  put(at('ci.yml'), steps('lint', 'test', 'deploy'))
  await expect(bring(save, shot)).rejects.toThrow('disagree about ci.yml')
  expect(get(at('ci.yml'))).toBe(steps('lint', 'test', 'deploy'))
  // It lands, and the person moves the line to another step.
  put(at('ci.yml'), steps('lint', 'build', 'test', 'deploy'))
  await bring(save, shot)
  put(at('ci.yml'), plus(steps('lint', 'build', 'test', 'deploy'), 'test'))
  expect(await bring(shot, save)).toBe(false)
  expect(get(at('ci.yml'))).toBe(plus(steps('lint', 'build', 'test', 'deploy'), 'test'))
})

test('what the person has thrown away by hand is no longer there to take back', async () => {
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'page.txt'), page({ 9: 'by basil' }))
  put(join(cook.dir, 'new.txt'), 'new\n')
  const shot = await cook.shot()
  await bring(save, shot)
  put(at('new.txt'), 'new, and mine\n')
  await expect(bring(shot, save)).rejects.toThrow('disagree about new.txt')
  expect(get(at('page.txt'))).toBe(page({ 9: 'by basil' }))
  rmSync(at('new.txt'))
  git('checkout', '-q', '--', 'page.txt')
  expect(await bring(shot, save)).toBe(false)
})

test('a copy keeps a change that was taken back, also where nobody can tell it from what came after', async () => {
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'page.txt'), page({ 5: 'by basil' }))
  const first = await cook.shot()
  await bring(save, first)
  put(at('page.txt'), page({ 5: 'by basil', 6: 'a try of mine' }))
  const next = await saveHome(save)
  await catching(cook, 'basil', next)
  put(at('page.txt'), page({ 5: 'by basil' }))
  await bring(first, save)
  cook.base = await without(run, repo, { base: next, from: save.commit, to: first.commit, ref: 'refs/megacook/order/base-basil' })
  await catching(cook, 'basil', await saveHome(next))
  expect(get(join(cook.dir, 'page.txt'))).toContain('by basil')
})

test('git’s settings of the person’s do not get in the way', async () => {
  for (const [name, value] of [['diff.context', '0'], ['core.safecrlf', 'true'], ['core.splitIndex', 'true'], ['merge.conflictStyle', 'zdiff3'], ['worktree.useRelativePaths', 'true'], ['commit.gpgSign', 'true']]) git('config', name!, value!)
  put(at('run.bat'), 'echo one\r\necho two\r\n')
  const save = await saveHome()
  const [basil, miso] = [await copyOf('basil', save), await copyOf('miso', save)]
  put(join(basil.dir, 'page.txt'), page({ 2: 'by basil' }))
  put(join(miso.dir, 'page.txt'), page({ 28: 'by miso' }))
  await bring(save, await basil.shot())
  const newer = await saveHome(save)
  const { merged } = await catching(miso, 'miso', newer)
  await bring(newer, merged)
  expect(get(at('page.txt'))).toBe(page({ 2: 'by basil', 28: 'by miso' }))
})

test('line endings stay as they are on disk', async () => {
  put(at('.gitattributes'), '* text=auto\n')
  git('add', '-A')
  git('commit', '-qm', 'second')
  put(at('run.bat'), '@echo off\r\necho one\r\necho two\r\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'run.bat'), '@echo off\necho ONE\necho two\n')
  const shot = await cook.shot()
  await bring(save, shot)
  expect(get(at('run.bat'))).toBe('@echo off\r\necho ONE\r\necho two\r\n')
  await bring(shot, save)
  expect(get(at('run.bat'))).toBe('@echo off\r\necho one\r\necho two\r\n')
})

test('says what will not land: files git ignores, and repositories inside the copy', async () => {
  put(at('.gitignore'), 'lib/\ndist/\n')
  put(at('fixtures/node_modules/dep/index.js'), 'one\n')
  git('add', '-f', '-A')
  git('commit', '-qm', 'second')
  put(at('fixtures/node_modules/dep/index.js'), 'two\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  // What git tracks comes along, also where it leaves the rest out.
  expect(get(join(cook.dir, 'fixtures/node_modules/dep/index.js'))).toBe('two\n')
  put(join(cook.dir, 'fixtures/node_modules/dep/index.js'), 'three\n')
  put(join(cook.dir, 'web/lib/api.ts'), 'api\n')
  put(join(cook.dir, 'web/app.ts'), 'app\n')
  put(join(cook.dir, 'web/node_modules/x/x.js'), 'x\n')
  put(join(cook.dir, '.megacook/.gitignore'), '*\n')
  for (const name of ['shop', 'empty']) {
    put(join(cook.dir, name, 'app.rb'), 'app\n')
    spawnSync('git', ['init', '-q'], { cwd: join(cook.dir, name) })
  }
  spawnSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', 'commit', '-qm', 'x', '--allow-empty'], { cwd: join(cook.dir, 'shop') })
  const shot = await cook.shot()
  expect(shot.nested.sort()).toEqual(['empty', 'shop'])
  expect(await ignoredIn(run, cook.place)).toEqual(['web/lib/'])
  expect((await changes(run, repo, save.commit, shot.commit)).map(({ path }) => path)).toEqual(['fixtures/node_modules/dep/index.js', 'web/app.ts'])
  await bring(save, shot)
  expect(get(at('fixtures/node_modules/dep/index.js'))).toBe('three\n')
})

test('submodules stay what they are, and no program of theirs runs', async () => {
  const other = spawnSync('realpath', [mkdtempSync(join(tmpdir(), 'megacook-'))]).stdout.toString().trim()
  made.push(other)
  for (const args of [['init', '-q'], ['-c', 'user.name=a', '-c', 'user.email=a@b.c', 'commit', '-qm', 'x', '--allow-empty']]) spawnSync('git', args, { cwd: other })
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', other, 'vendor/lib')
  git('commit', '-qm', 'a submodule')
  git('config', 'submodule.recurse', 'true')
  const save = await saveHome()
  const [basil, miso] = [await copyOf('basil', save), await copyOf('miso', save)]
  // A program in the copy puts a repository of its own where the submodule belongs.
  const inside = join(miso.dir, 'vendor/lib')
  put(join(inside, 'a.txt'), 'a\n')
  put(join(inside, '.gitattributes'), '* filter=x\n')
  for (const args of [['init', '-q'], ['config', 'filter.x.clean', `touch ${at('ran')}; cat`], ['config', 'core.fsmonitor', `touch ${at('ran')}`]]) spawnSync('git', args, { cwd: inside })
  put(join(basil.dir, 'page.txt'), page({ 2: 'by basil' }))
  put(join(miso.dir, 'page.txt'), page({ 28: 'by miso' }))
  await bring(save, await basil.shot())
  const newer = await saveHome(save)
  const { merged, conflicts } = await catching(miso, 'miso', newer)
  expect(conflicts).toEqual([])
  await bring(newer, merged)
  expect(get(at('page.txt'))).toBe(page({ 2: 'by basil', 28: 'by miso' }))
  expect(existsSync(at('ran'))).toBe(false)
  expect(git('status', '--porcelain', 'vendor')).toBe('')
})

test('conflict markers of any length are seen', async () => {
  put(at('.gitattributes'), '*.txt conflict-marker-size=32\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'page.txt'), page({ 10: 'by basil' }))
  put(at('page.txt'), page({ 10: 'mine' }))
  const newer = await saveHome(save)
  const { conflicts, merged } = await catching(cook, 'basil', newer)
  expect(conflicts).toEqual(['page.txt'])
  expect(await unsettled(run, repo, merged.commit, conflicts)).toEqual(['page.txt'])
})

test('works in a sparse checkout, and keeps what is not checked out', async () => {
  put(at('in/a.txt'), 'a\n')
  put(at('out/b.txt'), 'b\n')
  git('add', '-A')
  git('commit', '-qm', 'second')
  git('sparse-checkout', 'set', '--cone', 'in')
  put(at('out/loose.txt'), 'loose\n')
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  put(join(cook.dir, 'in/a.txt'), 'by basil\n')
  put(join(cook.dir, 'elsewhere/c.txt'), 'c\n')
  const shot = await cook.shot()
  expect((await changes(run, repo, save.commit, shot.commit)).map(({ path }) => path)).toEqual(['elsewhere/c.txt', 'in/a.txt'])
  await bring(save, shot)
  expect([get(at('in/a.txt')), get(at('elsewhere/c.txt')), existsSync(at('out/b.txt'))]).toEqual(['by basil\n', 'c\n', false])
  expect(git('show', `${save.commit}:out/b.txt`)).toBe('b\n')
})

test('works with ids of 64 digits', async () => {
  root = spawnSync('realpath', [mkdtempSync(join(tmpdir(), 'megacook-'))]).stdout.toString().trim()
  made.push(root)
  git('init', '-q', '--object-format=sha256')
  put(at('page.txt'), page())
  repo = (await findRepo(run, root))!
  const save = await saveHome()
  const cook = await copyOf('basil', save)
  const before = await treeOf(run, cook.place)
  put(join(cook.dir, 'dist/out.js'), 'built\n')
  cook.mess = await addMess(run, repo, {}, before, await treeOf(run, cook.place))
  put(join(cook.dir, 'page.txt'), page({ 4: 'by basil' }))
  await bring(save, await cook.shot())
  expect(git('status', '--porcelain')).toBe('?? .claude/\n?? page.txt\n')
})

test('says no where the copies would go through a link, and is not fooled by a file name', async () => {
  for (let one = 0; one < 5001; one++) put(at('data', `${one}.txt`), '')
  put(at('--version'), '')
  expect(await saveTrouble(run, repo)).toContain('.gitignore')
  rmSync(at('data'), { recursive: true })
  mkdirSync(at('src'))
  mkdirSync(at('.claude'))
  symlinkSync('../src', at('.claude/worktrees'))
  expect(await saveTrouble(run, repo)).toContain('.claude/worktrees is a link here')
})

test('cleans up from any worktree, also a copy without its .git, and leaves the worktrees of others alone', async () => {
  const away = `${root}-away`
  git('worktree', 'add', '-q', '-b', 'away', away)
  spawnSync('git', ['checkout', '-q', '--detach'], { cwd: away })
  put(join(away, 'page.txt'), page({ 1: 'only there' }))
  spawnSync('git', ['add', 'page.txt'], { cwd: away })
  const here = `${root}-here`
  git('worktree', 'add', '-q', '-b', 'here', here)
  made.push(away, `${away}-unplugged`, here)
  // The order runs in one worktree, and is cleaned from the main one while a third is on a disk that is not there.
  const main = root
  root = here
  repo = (await findRepo(run, here))!
  const [basil, miso] = [await copyOf('basil', await saveHome()), await copyOf('miso', await saveHome())]
  await basil.shot()
  rmSync(join(basil.dir, '.git'))
  spawnSync('git', ['worktree', 'remove', '--force', miso.dir], { cwd: main })
  spawnSync('mv', [away, `${away}-unplugged`])
  const index = (await placeOf(run, here, 'order')).index
  expect(existsSync(index)).toBe(true)
  root = main
  repo = (await findRepo(run, main))!
  for (const one of await leftovers(run, repo)) await sweep(run, repo, one)
  expect([existsSync(basil.dir), existsSync(index)]).toEqual([false, false])
  spawnSync('mv', [`${away}-unplugged`, away])
  expect(spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: away }).stdout.toString()).toBe('page.txt\n')
})
