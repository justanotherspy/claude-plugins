/**
 * What the mod keeps for the session. The contract in `../types` says what each
 * value means. The engine lists the values a module uses by reading its source,
 * and an atom may not leave its file, so every value is read and edited here.
 */

import { atom, read, update } from 'claude-code'

import type { Dossier, Mission, SpymasterDiff, SpymasterPage, SpymasterRecruit, SpymasterReply, SpymasterSession } from '../types'
import type { Engine } from './cloud.ts'

const STATION: SpymasterPage = { at: 'station' }

// A `shape` tag changes with the fields of its value: it turns away what an
// earlier version of the mod left behind in a session that is still open.
const missions = atom({ plugin: 'spymaster', key: 'missions' } as const, [], { shape: 'missions-2' })
const page = atom({ plugin: 'spymaster', key: 'page' } as const, STATION, { shape: 'page-3' })
const dossier = atom({ plugin: 'spymaster', key: 'dossier' } as const, null, { shape: 'dossier-2' })
const replies = atom({ plugin: 'spymaster', key: 'replies' } as const, {}, { shape: 'replies-1' })
const diffs = atom({ plugin: 'spymaster', key: 'diffs' } as const, [], { shape: 'diffs-1' })
const recruits = atom({ plugin: 'spymaster', key: 'recruits' } as const, [], { shape: 'recruits-1' })
const roster = atom({ plugin: 'spymaster', key: 'roster' } as const, [], { shape: 'roster-1' })
const sessions = atom({ plugin: 'spymaster', key: 'sessions' } as const, [], { shape: 'sessions-1' })
const busy = atom({ plugin: 'spymaster', key: 'busy' } as const, null)
const notice = atom({ plugin: 'spymaster', key: 'notice' } as const, null, { shape: 'notice-1' })
const isOpen = atom({ plugin: 'spymaster', key: 'isOpen' } as const, false)
const now = atom({ plugin: 'spymaster', key: 'now' } as const, 0)

export async function readMissions($: Engine): Promise<Mission[]> {
  return read($, missions)
}

export async function editMissions($: Engine, edit: (now: Mission[]) => Mission[]): Promise<void> {
  await update($, missions, edit)
}

export async function readPage($: Engine): Promise<SpymasterPage> {
  return read($, page)
}

export async function editPage($: Engine, edit: (now: SpymasterPage) => SpymasterPage): Promise<void> {
  await update($, page, edit)
}

export async function readDossier($: Engine): Promise<Dossier | null> {
  return read($, dossier)
}

export async function editDossier($: Engine, edit: (now: Dossier | null) => Dossier | null): Promise<void> {
  await update($, dossier, edit)
}

export async function readReplies($: Engine): Promise<Record<string, SpymasterReply>> {
  return read($, replies)
}

export async function editReplies($: Engine, edit: (now: Record<string, SpymasterReply>) => Record<string, SpymasterReply>): Promise<void> {
  await update($, replies, edit)
}

export async function readDiffs($: Engine): Promise<SpymasterDiff[]> {
  return read($, diffs)
}

export async function editDiffs($: Engine, edit: (now: SpymasterDiff[]) => SpymasterDiff[]): Promise<void> {
  await update($, diffs, edit)
}

export async function readRecruits($: Engine): Promise<SpymasterRecruit[]> {
  return read($, recruits)
}

export async function editRecruits($: Engine, edit: (now: SpymasterRecruit[]) => SpymasterRecruit[]): Promise<void> {
  await update($, recruits, edit)
}

export async function readRoster($: Engine): Promise<{ id: string; name: string }[]> {
  return read($, roster)
}

export async function editRoster($: Engine, edit: (now: { id: string; name: string }[]) => { id: string; name: string }[]): Promise<void> {
  await update($, roster, edit)
}

export async function readSessions($: Engine): Promise<SpymasterSession[]> {
  return read($, sessions)
}

export async function editSessions($: Engine, edit: (now: SpymasterSession[]) => SpymasterSession[]): Promise<void> {
  await update($, sessions, edit)
}

export async function readBusy($: Engine): Promise<string | null> {
  return read($, busy)
}

export async function editBusy($: Engine, edit: (now: string | null) => string | null): Promise<void> {
  await update($, busy, edit)
}

export async function readNotice($: Engine): Promise<{ text: string; isBad: boolean } | null> {
  return read($, notice)
}

export async function editNotice($: Engine, edit: (now: { text: string; isBad: boolean } | null) => { text: string; isBad: boolean } | null): Promise<void> {
  await update($, notice, edit)
}

export async function readIsOpen($: Engine): Promise<boolean> {
  return read($, isOpen)
}

export async function editIsOpen($: Engine, edit: (now: boolean) => boolean): Promise<void> {
  await update($, isOpen, edit)
}

export async function readNow($: Engine): Promise<number> {
  return read($, now)
}

export async function editNow($: Engine, edit: (now: number) => number): Promise<void> {
  await update($, now, edit)
}
