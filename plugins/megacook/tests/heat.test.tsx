/** What a cook costs and who may stop it, in the moments when things cross. */

import { describe, expect, test } from 'claude-code/testing'

import { agentOf, begin, cook, cooking, fill, gate, hang, kitchen, memory, parts, requests, say, shown, STATIONS, step, TAKES } from './steps.ts'
import { PANE, ROOT, world, type World } from './world.ts'

/** Runs every cook into the cap, and ends its turn there. */
async function burn($: Parameters<typeof step>[0], it: World, names: string[], usd: number): Promise<void> {
  for (const name of names) Object.assign(it.agent(agentOf(it, name)), { cost: { usd } })
  for (const name of names) {
    const { answer } = await step($, agentOf(it, name))
    await cook($, it, name, {}, { usd, says: answer })
  }
}

describe('one agent for each cook', () => {
  for (const [first, second] of [['stop basil', 'tell basil make it blue'], ['fire basil', 'rehire basil']] as const) {
    test(`${first} and then ${second} while its copy gets ready`, async ($, on) => {
      const it = world(on)
      const out = requests(on)
      const slow = gate()
      let prepped = 0
      it.commands['npm ci'] = async () => (prepped++, await slow.wait, {})
      await cooking($, it, parts(1, { prep: 'npm ci' }))
      await say($, it, first)
      await say($, it, second)
      expect(prepped).toBe(1)
      slow.open()
      await it.pass(5)
      const working = it.agents.filter(({ taskStatus }) => taskStatus === 'running')
      expect(working.length).toBe(1)
      expect(await say($, it, 'status')).toContain('Basil: cooking')
      // Whoever works in the copy is held to the cap.
      Object.assign(working[0]!, { cost: { usd: 40 } })
      expect((await step($, working[0]!.id)).answer).toContain('the heat cap of $10.00 was reached')
      expect(out).toEqual([])
    })
  }

  test('one that is sent back while its agent is being started', async ($, on) => {
    const it = world(on)
    const out = requests(on)
    const slow = gate()
    it.hold = slow.wait
    await cooking($, it, parts(1))
    await say($, it, 'stop basil')
    await say($, it, 'tell basil make it blue')
    slow.open()
    it.hold = undefined
    await it.pass(5)
    const working = it.agents.filter(({ taskStatus }) => taskStatus === 'running')
    expect(working.length).toBe(1)
    for (const { id } of it.agents.filter(one => one !== working[0])) expect((await step($, id)).answer).toContain('Megacook stopped this cook')
    expect(out).toEqual([])
    expect([...it.spawned.map(({ prompt }) => prompt), ...it.sent.map(({ text }) => text)].join()).toContain('make it blue')
  })

  test('takes its first step before anyone here knows its id', async ($, on) => {
    const it = world(on)
    const out = requests(on)
    const started = gate()
    it.hold = started.wait
    await cooking($, it, parts(1))
    const id = agentOf(it, 'Basil')
    const first = step($, id)
    await it.clock.advance(100)
    expect(out).toEqual([])
    started.open()
    await it.pass(1)
    expect((await first).answer).toBe('on it')
    expect(out).toEqual([id])
  })

  test('takes its first step just as its id is written down', async ($, on) => {
    const it = world(on)
    const out = requests(on)
    const [started, listed] = [gate(), gate()]
    it.hold = started.wait
    await cooking($, it, parts(1))
    const id = agentOf(it, 'Basil')
    // The step has read the order, without the id, and now asks whose agent this is.
    it.lists = [undefined, listed.wait]
    const first = step($, id)
    await it.clock.advance(1)
    expect(it.lists).toEqual([])
    started.open()
    await it.clock.advance(1)
    listed.open()
    await it.pass(1)
    expect((await first).answer).toBe('on it')
    expect(out).toEqual([id])
  })

  test('that is held back has not plated anything', async ($, on) => {
    const it = world(on)
    requests(on)
    await cooking($, it, parts(1))
    it.isLost = true
    const { answer } = await step($, agentOf(it, 'Basil'))
    it.isLost = false
    await cook($, it, 'Basil', {}, { says: answer })
    expect(await say($, it, 'status')).toContain('Basil: stopped, part 0, $0.50. It was held back before its next step.')
  })

  test('hears what was said while it was being started', async ($, on) => {
    const it = world(on)
    const slow = gate()
    it.hold = slow.wait
    await cooking($, it, parts(1))
    await say($, it, 'tell basil use no canvas')
    slow.open()
    it.hold = undefined
    await it.pass(3)
    expect(it.spawned.length).toBe(1)
    expect(it.sent).toEqual([{ agentId: agentOf(it, 'Basil'), text: 'use no canvas' }])
  })
})

describe('the cap', () => {
  test('stops a cook whose order a rewind has taken away, and stop finds it too', async ($, on) => {
    const it = world(on)
    const out = requests(on)
    const kept = memory(on)
    await begin($)
    await hang($, parts(2))
    const ticket = kept.get('order')
    await say($, it, 'status')
    await say($, it, 'go')
    expect(it.spawned.length).toBe(2)
    kept.put('order', ticket)
    expect((await step($, agentOf(it, 'Basil'))).answer).toContain('it is on no order any more')
    expect(out).toEqual([])
    expect(await say($, it, 'stop')).toContain('Every cook is stopped.')
    expect(it.stopped.length).toBe(2)
  })

  test('holds a request that it can not check, and lets everyone else go on', async ($, on) => {
    const it = world(on)
    const out = requests(on)
    await cooking($, it, parts(1))
    const id = agentOf(it, 'Basil')
    it.isLost = true
    expect((await step($, id)).answer).toContain('it could not check the heat')
    expect((await step($, 'someone-else')).answer).toBe('on it')
    it.isLost = false
    expect((await step($, id)).answer).toBe('on it')
    expect(out).toEqual(['someone-else', id])
  })

  test('goes to what the button says, however often it is pressed', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, parts(3))
    for (const { id } of it.agents) Object.assign(it.agent(id), { cost: { usd: 2.5 } })
    await it.pass(5)
    expect(await shown(ui)).toContain('Turn the heat up to $20.00')
    await Promise.all([ui.press({ key: 'heat' }), ui.press({ key: 'heat' })])
    await it.pass(2)
    expect(await shown(ui)).toContain('$7.50 of $20.00')
  })

  test('does not bring back who was stopped after it', async ($, on) => {
    const it = world(on)
    requests(on)
    await cooking($, it, parts(3))
    await burn($, it, ['Basil', 'Miso', 'Pepper'], 4)
    expect(await say($, it, 'status')).toContain('Basil: out of heat')
    await say($, it, 'stop')
    expect(await say($, it, 'cap 20')).toContain('$20.00')
    expect(it.sent).toEqual([])
    expect(await say($, it, 'status')).toContain('Miso: stopped')
  })

  test('does not bring back the takes that were not chosen', async ($, on) => {
    const it = world(on)
    kitchen(it)
    requests(on)
    await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' }, { usd: 3 })
    await burn($, it, ['Miso', 'Pepper'], 4)
    await say($, it, 'keep basil')
    await say($, it, 'cap 20')
    expect(it.sent).toEqual([])
    expect(await say($, it, 'status')).toContain("Pepper: stopped, paper, $4.00. Basil's version was kept.")
  })

  test('stays with the order when its ticket is written again, and not with the next one', async ($, on) => {
    const it = world(on)
    await begin($)
    await hang($, parts(2))
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await say($, it, 'cap 2')).toContain('This order may cost $2.00 now.')
    await hang($, parts(2, { title: 'A better game' }))
    expect((await ui.find({ type: 'Input' }))?.props.value).toBe('2')
    await fill(ui, 'Heat cap in dollars', '200', 'change')
    await ui.press({ key: 'tear' })
    await hang($, parts(2, { title: 'Another' }))
    await ui.press({ key: 'go' })
    await it.pass(3)
    expect(await shown(ui)).toContain('$0.00 of $10.00')
  })

  test('typed in its field counts for a typed go as well', async ($, on) => {
    const it = world(on)
    await begin($)
    await hang($, parts(2))
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await fill(ui, 'Heat cap in dollars', 'lots', 'change')
    expect(await say($, it, 'go')).toContain('has to be a number of dollars, up to 500. Nothing has started.')
    await fill(ui, 'Heat cap in dollars', '2', 'change')
    await say($, it, 'go')
    expect(it.spawned.length).toBe(2)
    expect(await shown(ui)).toContain('$0.00 of $2.00')
  })
})

describe('who is at work', () => {
  test('a question is off the wall once it has its answer', async ($, on) => {
    const it = world(on)
    const asked: string[] = []
    on('tool.check', (_, e) => (asked.push(e.tool), { decision: 'ask' }) as never)
    const ui = await cooking($, it, parts(1))
    // The engine asks in the middle of the call. Nobody is there to say yes, which is a no.
    await $.tool.call({ tool: 'Bash', command: 'npm install left-pad', agentId: agentOf(it, 'Basil') } as never).catch(() => {})
    await it.pass(1)
    expect(asked).toContain('Bash')
    expect(await shown(ui)).not.toContain('Waits for')
  })

  test('a cook that failed and is woken by someone else is on the wall again, and stop stops it', async ($, on) => {
    const it = world(on)
    requests(on)
    await cooking($, it, parts(1))
    await cook($, it, 'Basil', {}, { reason: 'error', says: '' })
    expect(await say($, it, 'status')).toContain('The model could not be reached.')
    const id = agentOf(it, 'Basil')
    Object.assign(it.agent(id), { taskStatus: 'running' })
    await step($, id)
    expect(await say($, it, 'status')).toContain('Basil: cooking')
    await say($, it, 'stop')
    expect(it.stopped).toEqual([id])
  })

  test('a reload leaves the line as it was', { options: { at_once: 1 } }, async ($, on) => {
    const it = world(on)
    await cooking($, it, parts(3))
    await begin($)
    await it.pass(2)
    const status = await say($, it, 'status')
    for (const words of ['Basil: cooking', 'Miso: in line', 'Pepper: in line']) expect(status).toContain(words)
    await cook($, it, 'Basil', { 'src/0/a.js': 'a\n' })
    expect(it.spawned.length).toBe(2)
  })

  test('one whose agent went away gives its stove to the next', { options: { at_once: 1 } }, async ($, on) => {
    const it = world(on)
    await cooking($, it, parts(2))
    // A list that can not be had once must not end the looking.
    it.isLost = true
    await it.pass(3)
    it.isLost = false
    Object.assign(it.agent(agentOf(it, 'Basil')), { taskStatus: 'killed' })
    await it.pass(12)
    expect(await say($, it, 'status')).toContain('Its agent went away.')
    expect(it.spawned.length).toBe(2)
  })

  test('the bell rings once for two that are done at once', async ($, on) => {
    const it = world(on)
    await cooking($, it, parts(2))
    for (const name of ['Basil', 'Miso']) await $.turn.complete({ turnId: 't', agentId: agentOf(it, name), answer: 'done', reason: 'answer' } as never)
    await it.pass(3)
    expect(it.notes).toEqual(['Megacook: A game. 2 plates are on the wall.'])
  })

  test('the bell rings once, when the last one is done, and not for who was stopped', async ($, on) => {
    const it = world(on)
    await cooking($, it, parts(3))
    await cook($, it, 'Basil', { 'src/0/a.js': 'a\n' })
    expect(it.notes).toEqual([])
    const left = ['Miso', 'Pepper'].map(name => agentOf(it, name))
    await say($, it, 'stop')
    for (const agentId of left) await $.turn.complete({ turnId: 't', agentId, answer: '', reason: 'aborted' } as never)
    await it.pass(3)
    expect(it.notes).toEqual([])
    await say($, it, 'tell miso go on')
    await cook($, it, 'Miso', { 'src/1/a.js': 'a\n' })
    expect(it.notes).toEqual(['Megacook: A game. 2 plates are on the wall.'])
  })
})

describe('a change of mind', () => {
  for (const [words, stands] of [['fire basil', 'Basil: fired'], ['close', 'Basil: plated']] as const) {
    test(`${words} during the taste test keeps the work out`, async ($, on) => {
      const it = world(on)
      const slow = gate()
      it.commands.check = async () => (await slow.wait, {})
      await cooking($, it, parts(1, { taste: 'check' }))
      await cook($, it, 'Basil', { 'src/0/a.js': 'a\n' })
      await say($, it, 'keep basil')
      await say($, it, words)
      slow.open()
      await it.pass(3)
      const status = await say($, it, 'status')
      for (const one of [stands, 'Nothing was kept, since Basil was stopped, fired or sent back meanwhile.']) expect(status).toContain(one)
      expect(it.files.has(`${ROOT}/src/0/a.js`)).toBe(false)
    })
  }

  test('work that a rewind took the order away from ends without a word', async ($, on) => {
    const it = world(on)
    const kept = memory(on)
    const ui = await cooking($, it, parts(1))
    await $.turn.complete({ turnId: 't', agentId: agentOf(it, 'Basil'), answer: 'done', reason: 'answer' } as never)
    kept.put('order', { ...(kept.get('order') as object), value: null })
    await it.pass(3)
    expect(kept.get('notice')).toMatchObject({ value: null })
    expect(it.toasts).toEqual([])
    expect(await shown(ui)).not.toContain('no copy to work with')
  })

  test('what an order that is gone still had running says nothing on the next one', async ($, on) => {
    const it = world(on)
    const slow = gate()
    it.commands.shoot = async () => (await slow.wait, {})
    const ui = await cooking($, it, TAKES)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    const [, id] = /megacook-(\w+)-basil$/.exec(it.copy('Basil'))!
    await say($, it, 'close')
    await say($, it, `clean ${id}`)
    await hang($, STATIONS)
    await ui.press({ key: 'go' })
    await it.pass(2)
    slow.open()
    await it.pass(3)
    const wall = await shown(ui)
    expect(wall).toContain('2 cooking')
    expect(wall).not.toContain('no copy to work with')
  })
})
