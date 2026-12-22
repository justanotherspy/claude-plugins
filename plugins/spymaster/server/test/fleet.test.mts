/** The missions of a project, as the station server keeps them, against the pretend cloud. */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'

import { homeOf } from '../../lib/launch.ts'
import { isOver } from '../../lib/mission.ts'
import { openTrainingCloud, speak, type TrainingOptions } from '../../lib/training.ts'
import { type NewSession, type Wire, type WireRequest, type WireResponse } from '../../lib/wire.ts'
import { MOST_OUT, openFleet, type Plan } from '../src/fleet.ts'

const PLAN: Plan = { title: 'Fix the parser', brief: 'Fix it.', checks: [], cap: 5, sendsCode: false }

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'spymaster-fleet-'))
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git(root, 'init', '-q')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'first')
  return root
}

const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })

/** A server's view of an account. `before` hears each request, and can answer in the cloud's place. */
function station(options: { story?: TrainingOptions['story']; before?: (request: WireRequest) => WireResponse | void | Promise<WireResponse | void> } = {}) {
  let at = Date.now()
  const now = () => at
  const pass = (ms: number) => void (at += ms)
  const root = repository()
  const cloud = openTrainingCloud({ now, ...(options.story ? { story: options.story } : {}) })
  const wire: Wire = async request => (await options.before?.(request)) ?? cloud.wire(request)
  const settings = { apiKey: 'k', model: 'claude-opus-5-6', cap: 5, confirms: false, baseUrl: 'https://api.anthropic.com', root, owner: 'me', home: homeOf(root, 'me') }
  const start = (more: Partial<typeof settings> = {}) => openFleet({ settings: { ...settings, ...more }, wire, now, sleep: async ms => pass(ms) })
  return { fleet: start(), start, cloud, root, pass }
}

const isUpload = (request: WireRequest) => request.method === 'POST' && request.url.endsWith('/v1/files')
const twoRounds: TrainingOptions['story'] = leave => [
  { after: 100, type: 'session.status_idle', effect: () => leave('round.txt', 'one') },
]

describe('sending', () => {
  test('called off while the code goes up, it starts nothing and leaves nothing on the account', async () => {
    const call = new AbortController()
    const { fleet, cloud } = station({ before: request => void (isUpload(request) && call.abort()) })
    await assert.rejects(fleet.send({ ...PLAN, sendsCode: true }, { signal: call.signal }), /called off/)
    assert.equal(cloud.sessions.size, 0)
    assert.equal(cloud.files.size, 0)
  })

  test('refused by the API, its upload goes too', async () => {
    const refusal = { status: 400, text: '{"type":"error","error":{"type":"invalid_request_error","message":"no"}}' }
    const { fleet, cloud } = station({ before: request => (request.method === 'POST' && request.url.endsWith('/v1/sessions') ? refusal : undefined) })
    await assert.rejects(fleet.send({ ...PLAN, sendsCode: true }))
    assert.equal(cloud.files.size, 0)
  })

  test('a mission that is out is told of, even when its events cannot be read yet', async () => {
    const { fleet, cloud } = station({ before: ({ url }) => (/\/events(\?|$)/.test(url) ? { status: 429, text: '' } : undefined) })
    const { mission } = await fleet.send(PLAN)
    assert.equal(cloud.sessions.size, 1)
    assert.equal((await fleet.look(mission.id, Infinity)).codename, mission.codename)
  })

  test('sent all at once, no more than the limit go out', async () => {
    const { fleet, cloud } = station()
    const sent = await Promise.allSettled(Array.from({ length: MOST_OUT + 2 }, () => fleet.send(PLAN)))
    assert.equal(sent.filter(one => one.status === 'fulfilled').length, MOST_OUT)
    assert.equal(cloud.sessions.size, MOST_OUT)
    await fleet.rehearse()
  })

  test('without a repository there is no code to send', async () => {
    const { start } = station()
    const fleet = start({ root: mkdtempSync(join(tmpdir(), 'spymaster-bare-')) })
    await assert.rejects(fleet.send({ ...PLAN, sendsCode: true }), /not a git repository/)
  })
})

describe('finding', () => {
  test('a server that starts again finds its missions among many newer sessions of others', async () => {
    const { fleet, start, cloud, pass } = station()
    const { mission } = await fleet.send(PLAN)
    const { agent, metadata, ...rest } = [...cloud.sessions.values()][0]!
    for (let count = 0; count < 250; count++) {
      pass(1)
      const wanted: NewSession = { agent: { type: 'agent', id: agent.id, version: 1 }, environment_id: 'e', title: rest.title!, metadata: count % 2 ? {} : { ...metadata, spymaster_home: 'another' }, initial_events: [] }
      await cloud.wire({ method: 'POST', url: 'https://api.anthropic.com/v1/sessions', headers: {}, body: JSON.stringify(wanted) })
    }
    const again = start()
    assert.deepEqual((await again.scan()).map(one => one.id), [mission.id])
    assert.equal((await again.find(mission.codename.toUpperCase())).id, mission.id)
    assert.deepEqual(await start({ owner: 'someone', home: homeOf(mission.root!, 'someone') }).scan(), [])
  })

  test('another worktree is the same project, and another repository is not', async () => {
    const { fleet, root } = station()
    const tree = join(mkdtempSync(join(tmpdir(), 'spymaster-side-')), 'side')
    git(root, 'worktree', 'add', '-q', tree)
    assert.equal(await fleet.folderFor(`${tree}/`), tree)
    assert.equal(await fleet.folderFor(), root)
    await assert.rejects(fleet.folderFor(repository()), /another project/)
    await assert.rejects(fleet.folderFor(tmpdir()), /another project/)

    const { mission } = await fleet.send(PLAN, { root: tree })
    assert.equal(mission.root, tree)
    assert.equal((await fleet.scan(0)).length, 1)
  })

  test('without a sign-in a rehearsal still shows', async () => {
    const { fleet } = station({ before: () => { throw new Error('no way out') } })
    const { codename } = await fleet.rehearse()
    const { missions, trouble } = await fleet.survey()
    assert.deepEqual(missions.map(mission => mission.codename), [codename])
    assert.match(String(trouble), /no way out/)
    await assert.rejects(fleet.scan(), /no way out/)
  })
})

describe('coming home', () => {
  test('sent on again, a mission brings the files of its new round', async () => {
    const { fleet, cloud, root, pass } = station({ story: twoRounds })
    const { mission } = await fleet.send(PLAN)
    assert.equal((await fleet.bring(mission.id)).haul, undefined, 'it is still out')
    pass(5_000)
    const first = await fleet.bring(mission.id)
    const path = join(root, first.haul!.folder, 'round.txt')
    assert.equal(readFileSync(path, 'utf8'), 'one')

    assert.equal((await fleet.say(mission.id, 'Once more.')).haul, undefined)
    const [file] = [...cloud.files.values()]
    Object.assign(file!, { bytes: new TextEncoder().encode('two') })
    pass(60_000)
    assert.ok(isOver(await fleet.look(mission.id)))
    await fleet.bring(mission.id)
    assert.equal(readFileSync(path, 'utf8'), 'two')
  })

  test('files that arrive after it was sent on are not taken for the new ones', async () => {
    let says: (() => Promise<unknown>) | undefined
    const { fleet, pass } = station({
      story: twoRounds,
      before: async ({ url }) => {
        if (!url.endsWith('/content')) return
        const say = says
        says = undefined
        await say?.()
      },
    })
    const { mission } = await fleet.send(PLAN)
    pass(5_000)
    await fleet.look(mission.id)
    says = () => fleet.say(mission.id, 'Wait, one more thing.')
    const now = await fleet.bring(mission.id)
    assert.equal(now.status, 'running')
    assert.equal(now.haul, undefined)
  })

  test('the code it was given stays behind, and is not taken for a file it left when that one is listed late', async () => {
    let lists = 0
    const { fleet, cloud, pass } = station({
      story: twoRounds,
      before: async request => {
        if (!request.url.includes('scope_id=') || ++lists > 1) return
        const [session] = [...cloud.sessions.values()]
        const { outputs } = session!
        session!.outputs = []
        const answer = await cloud.wire(request)
        session!.outputs = outputs
        return answer
      },
    })
    const { mission } = await fleet.send({ ...PLAN, sendsCode: true })
    assert.equal(cloud.sessions.get(mission.id)!.resources.length, 1)
    pass(5_000)
    assert.deepEqual((await fleet.bring(mission.id)).haul?.files, ['round.txt'])
    assert.equal(lists, 2)
  })

  test('what it has cost is read while it works', async () => {
    const { fleet, pass } = station({ story: () => [speak(1_000, 'One.', 40), speak(600_000, 'Two.')] })
    const { mission } = await fleet.send(PLAN)
    pass(40_000)
    assert.equal((await fleet.look(mission.id)).spentCents, 40)
  })
})
