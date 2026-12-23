/** Whose ground a cook is on, what lands, and what a ticket may say. The commands of the real git are in `../checks/git.bun.ts`. */

import { describe, expect, test } from 'claude-code/testing'

import { climbs, isInside, namesProject, resolve, sharedGit, usesGitHub } from '../lib/guard.ts'
import { whereTo } from '../lib/keys.ts'
import { commandsOf, covers, leftText, needsUs, newOrder, readCap, readTicket, some, ticketText } from '../lib/ticket.ts'
import { agentOf, begin, cook, COOK, cooking, hang, kitchen, parts, say, shown, STATIONS, TAKES } from './steps.ts'
import { ROOT, world } from './world.ts'

const ticketOf = (input: Record<string, unknown>) => {
  const { ticket, problems } = readTicket(input)
  if (!ticket) throw new Error(problems.join('\n'))
  return newOrder(ticket, { id: 'm1', cap: 10 })
}

describe('the ground of a cook', () => {
  test('ends where a link leads out of its copy', async ($, on) => {
    const it = world(on)
    on('tool.call', { tool: 'Write' }, () => ({ result: {} }) as never)
    await cooking($, it)
    const [copy, agentId] = [it.copy('Basil'), agentOf(it, 'Basil')]
    it.links.set(`${copy}/assets`, `${ROOT}/src`)
    it.links.set(`${copy}/near`, `${copy}/src`)
    const write = async (path: string) => (await $.tool.call({ tool: 'Write', file_path: path, content: 'x', agentId } as never)) as { deny?: string }
    for (const path of ['assets/car.js', 'assets/new/car.js', '../../../index.html', `${ROOT}/index.html`, '~/x']) expect((await write(path)).deny).toContain('That is outside your copy.')
    for (const path of ['near/car.js', 'src/new.js', `${copy}/index.html`]) expect((await write(path)).deny).toBe(undefined)
  })

  test('a command that leaves the sandbox is always a question', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.check', () => ({ decision: 'ask' }))
    await cooking($, it)
    const agentId = agentOf(it, 'Basil')
    const ask = async (more: Record<string, unknown>) => ((await $.tool.check({ tool: 'Bash', input: { command: 'check', ...more }, agentId, agentType: COOK } as never)) as { decision: string }).decision
    expect(await ask({})).toBe('allow')
    expect(await ask({ dangerouslyDisableSandbox: false })).toBe('allow')
    expect(await ask({ dangerouslyDisableSandbox: true })).toBe('ask')
  })

  test('the words of a command say where it goes', () => {
    for (const command of ['git push', 'git -C . commit -m x', 'git --no-pager -c a=b stash', 'cd src && git worktree add x', 'git "push"', 'git checkout -b x', 'git switch -c x', 'git lfs push origin']) expect(sharedGit(command)).toBeTruthy()
    for (const command of ['git diff', 'git status', 'git checkout -- index.html', 'git log --grep push', 'echo legit push', 'git merge-base a b', 'git show HEAD:push']) expect(sharedGit(command)).toBe(undefined)
    expect(usesGitHub('cd x; gh pr list')).toBe(true)
    expect(usesGitHub('echo high noon')).toBe(false)
    const copy = '/app/.claude/worktrees/a'
    expect(namesProject('cat /app/index.html', '/app', copy)).toBe(true)
    expect(namesProject(`cat ${copy}/index.html src/app/page.tsx /apple`, '/app', copy)).toBe(false)
    expect(climbs('cd src && cat ../../b/x', copy)).toEqual(['/app/.claude/worktrees/b/x'])
    expect(climbs('(cd src) && cat ../b/x', copy)).toEqual(['/app/.claude/worktrees/b/x'])
    expect(climbs("cat > a.ts <<'EOF'\nimport x from '../../../../x'\nEOF", copy)).toEqual([])
    expect([resolve('/a/b', '../c'), resolve('/a', '/x/./y/..'), isInside('/a/b', '/a/bc')]).toEqual(['/a/c', '/x', false])
  })
})

describe('what lands', () => {
  test('is named, and so is what stays behind', async ($, on) => {
    const it = world(on)
    it.git.ignores = ['dist']
    const ui = await cooking($, it, parts(1))
    await cook($, it, 'Basil', { 'src/0/a.js': 'a\n', 'dist/app.js': 'built\n' })
    await ui.press({ key: 'open-basil' })
    expect(await shown(ui)).toContain('Will not land, since git ignores it or it has a git of its own: dist')
    expect(await say($, it, 'status')).toContain('  Will not land: dist')
    await say($, it, 'keep basil')
    expect(await shown(ui)).toContain('It is still in the copy.')
    expect(it.files.has(`${ROOT}/dist/app.js`)).toBe(false)
  })

  test('a name with control characters can not move the cursor', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, parts(1, { cooks: [{ dish: 'all', brief: 'Make all.', files: ['.'] }] }))
    await cook($, it, 'Basil', { 'a\u001b[2J\u202egnp.js': 'a\n' })
    await ui.press({ key: 'open-basil' })
    const page = await shown(ui)
    expect(page).toContain('agnp.js')
    expect(/[\u001b\u202e]/.test(page)).toBe(false)
  })

  test('a long quarrel names the first few files, and every one has to be settled', async ($, on) => {
    const it = world(on)
    const names = Array.from({ length: 40 }, (_, index) => `src/0/${String(index).padStart(2, '0')}.js`)
    for (const name of names) it.files.set(`${ROOT}/${name}`, 'old\n')
    const ui = await cooking($, it, parts(1))
    await cook($, it, 'Basil', Object.fromEntries(names.map(name => [name, 'cook\n'])))
    for (const name of names) it.files.set(`${ROOT}/${name}`, 'person\n')
    await say($, it, 'keep basil')
    expect(await shown(ui)).toContain('src/0/04.js and 35 more')
    expect(it.sent.at(-1)?.text).toContain('src/0/39.js')
    // It settles all but the last.
    await cook($, it, 'Basil', Object.fromEntries(names.slice(0, -1).map(name => [name, 'both\n'])))
    await say($, it, 'keep basil')
    expect(await say($, it, 'status')).toContain('Basil has not settled src/0/39.js with your project yet.')
    expect(it.files.get(`${ROOT}/src/0/00.js`)).toBe('person\n')
    await cook($, it, 'Basil', { 'src/0/39.js': 'both\n' })
    await say($, it, 'keep basil')
    expect(it.files.get(`${ROOT}/src/0/39.js`)).toBe('both\n')
  })

  test('a quarrel about too many files leaves the copy as it was', async ($, on) => {
    const it = world(on)
    const names = Array.from({ length: 60 }, (_, index) => `src/0/${index}.js`)
    for (const name of names) it.files.set(`${ROOT}/${name}`, 'old\n')
    const ui = await cooking($, it, parts(1))
    await cook($, it, 'Basil', Object.fromEntries(names.map(name => [name, 'cook\n'])))
    for (const name of names) it.files.set(`${ROOT}/${name}`, 'person\n')
    await say($, it, 'keep basil')
    expect(await shown(ui)).toContain('disagrees with it about 60 files. That is too much to settle')
    expect(it.look(it.copy('Basil'))['src/0/7.js']).toBe('cook\n')
    expect(it.look(ROOT)['src/0/7.js']).toBe('person\n')
    expect(it.sent).toEqual([])
  })

  test('a quarrel is told as well when the cook can not go back to it', async ($, on) => {
    const it = world(on)
    it.commands['npm ci'] = () => ({})
    await cooking($, it, parts(1, { prep: 'npm ci' }))
    await cook($, it, 'Basil', { 'src/0/a.js': 'cook\n' })
    it.files.set(`${ROOT}/src/0/a.js`, 'person\n')
    it.commands['npm ci'] = () => ({ exitCode: 1, stderr: 'no network' })
    await say($, it, 'keep basil')
    expect(await say($, it, 'status')).toContain('no network')
    expect(it.files.get(`${ROOT}/src/0/a.js`)).toBe('person\n')
    it.commands['npm ci'] = () => ({})
    await say($, it, 'tell basil try again')
    expect(it.sent.at(-1)?.text).toContain('"src/0/a.js"')
  })

  test('a change of the person on top of kept work is left alone, and the work can be struck off', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await say($, it, 'keep basil')
    it.files.set(`${ROOT}/index.html`, 'calm, and mine\n')
    await say($, it, 'undo basil')
    expect(await shown(ui)).toContain('so it was not taken out. Nothing was changed.')
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'strike' })
    await it.pass(3)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('calm, and mine\n')
    expect(await say($, it, 'status')).toContain('Basil: plated')
  })
})

describe('the ticket', () => {
  test('takes no command with something in it that does not show', async ($, on) => {
    world(on)
    await begin($)
    for (const taste of ['npm test\u200b', 'npm\u00a0test', 'npm test \u202e# ok', 'npm test\u3164']) expect(await hang($, { ...TAKES, taste })).toContain('The ticket was not hung.')
    expect(await hang($, { ...TAKES, taste: 'npm test && echo "köstlich 🍳"' })).toContain('The ticket is up')
  })

  test('says which command is whose', () => {
    const [car, road] = STATIONS.cooks
    const order = ticketOf({ ...STATIONS, prep: 'npm ci', taste: 'npm test', cooks: [{ ...car, show: 'shoot car' }, { ...road, taste: 'none' }] })
    expect(commandsOf(order)).toEqual([
      { when: 'To get a copy ready', command: 'npm ci' },
      { when: "To show Basil's work", command: 'shoot car' },
      { when: 'Before the work lands', command: 'npm test' },
    ])
    expect(ticketText(ticketOf({ ...STATIONS, taste: 'echo ```' }))).toContain('````sh\necho ```\n````')
  })

  test('gives no ground to two', () => {
    const two = (one: string[], other: string[]) => readTicket({ ...STATIONS, cooks: [{ dish: 'a', brief: 'a', files: one }, { dish: 'b', brief: 'b', files: other }] }).problems.length
    for (const [one, other] of [['src', 'src/car.js'], ['.', 'a'], ['src/**', 'src/a/b.ts'], ['src/*.ts', 'src/a*.ts']] as const) expect(two([one], [other])).toBeGreaterThan(0)
    for (const [one, other] of [['src/a', 'src/ab'], ['src/*.ts', 'src/*.css'], ['src/*.ts', 'src/a/b.ts']] as const) expect(two([one], [other])).toBe(0)
    for (const path of ['../x', '/etc', '~/x', 'a\\b', 'C:/x', 'a\nb']) expect(two([path], ['b'])).toBeGreaterThan(0)
    expect(covers(['src/**/*.ts'], 'src/a.ts')).toBe(true)
    expect(covers(['src/a.b'], 'src/aXb')).toBe(false)
  })

  test('reads money the way it is written', () => {
    expect(['5', '$5', '5$', '5 dollars', '$1.50', '.5', '4.999'].map(readCap)).toEqual([5, 5, 5, 5, 1.5, 0.5, 5])
    expect(['', '0', '-5', '5,5', '1,000', 'five', 'NaN', '1e2', '501'].map(readCap)).toEqual(Array(9).fill(undefined))
  })

  test('small words', () => {
    expect(some(['a', 'b', 'c', 'd'], 2)).toBe('a, b and 2 more')
    expect([needsUs('shoot "$PLATE"'), needsUs('serve ${PORT}'), needsUs('echo $PORTABLE')]).toEqual([true, true, false])
    const left = { orderId: 'm0', copies: ['a', 'b'], isThis: false }
    expect(leftText(null, left)).toEqual({ title: 'Another order (m0), 2 copies', warning: 'Another session may still be cooking this one.' })
  })
})

test('the keyboard goes from a button that is gone to one that does no harm', () => {
  const page = { page: 'wall', keys: ['heat', 'stop', 'close'], first: 'heat', safe: 'close' }
  expect(whereTo(undefined, page, 'stop')).toBe('heat')
  expect(whereTo(page, { ...page, keys: ['heat', 'close'] }, 'stop')).toBe('close')
  expect(whereTo(page, { ...page, keys: ['heat', 'clean', 'close'], after: { stop: 'clean' } }, 'stop')).toBe('clean')
  expect(whereTo(page, page, 'stop')).toBe(undefined)
})
