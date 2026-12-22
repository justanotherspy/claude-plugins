/** Starts the station server on stdin and stdout, the way Claude Code runs it. */

import { serveStdio } from '@modelcontextprotocol/server/stdio'

import { openFleet } from './fleet.ts'
import { readSettings } from './node.ts'
import { station } from './station.ts'
import { missionTasks } from './tasks.ts'

const fleet = openFleet({ settings: await readSettings(process.env, process.cwd()) })
const tasks = missionTasks(fleet)

serveStdio(() => station(fleet, tasks), { onerror: error => console.error(`spymaster: ${error.message}`) })
