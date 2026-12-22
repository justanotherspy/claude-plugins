/**
 * The pretend cloud behind a real port, held to what the API asks of a caller.
 * Point `SPYMASTER_API_URL` at it to run the mod or the station server without
 * a key: `node server/test/fake-api.ts 8787`.
 */

import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { openTrainingCloud, type TrainingCloud, type TrainingOptions } from '../../lib/training.ts'
import { API_BETA, API_VERSION } from '../../lib/wire.ts'

export type FakeApi = { url: string; cloud: TrainingCloud; requests: { method: string; path: string; body: string }[]; close: () => Promise<void> }

export async function startFakeApi(options: Partial<TrainingOptions> & { port?: number; key?: string } = {}): Promise<FakeApi> {
  const cloud = openTrainingCloud({ now: Date.now, ...options })
  const requests: FakeApi['requests'] = []
  const server: Server = createServer(async (request, response) => {
    const body = await readBody(request)
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]))
    const isForm = headers['content-type']?.startsWith('multipart/') === true
    requests.push({ method: request.method!, path: request.url!, body: isForm ? `(${body.length} bytes)` : body.toString() })
    const refuse = (status: number, message: string) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }))

    const key = headers['x-api-key'] ?? headers['authorization']?.replace('Bearer ', '')
    if (!key || (options.key !== undefined && key !== options.key)) return refuse(401, 'invalid x-api-key')
    if (headers['anthropic-version'] !== API_VERSION) return refuse(400, 'anthropic-version: wrong or missing')
    if (!headers['anthropic-beta']?.includes(API_BETA)) return refuse(400, 'anthropic-beta: managed agents is missing')

    const answer = await cloud.wire({
      method: request.method as 'GET' | 'POST' | 'DELETE',
      url: request.url!,
      headers,
      ...(body.length ? { body: isForm ? { base64: body.toString('base64') } : body.toString() } : {}),
    })
    if (answer.base64 !== undefined) return response.writeHead(answer.status, { 'content-type': 'application/octet-stream' }).end(Buffer.from(answer.base64, 'base64'))
    return response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.text)
  })
  await new Promise<void>(resolve => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    cloud,
    requests,
    close: () => new Promise(resolve => (server.closeAllConnections(), server.close(() => resolve()))),
  }
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const pieces: Buffer[] = []
  for await (const piece of request) pieces.push(piece as Buffer)
  return Buffer.concat(pieces)
}

if (import.meta.main) {
  const { url } = await startFakeApi({ port: Number(process.argv[2] ?? 8787) })
  console.log(`Pretend Managed Agents API at ${url}`)
}
