import { createServer } from 'node:http'
import { once } from 'node:events'
import { zip } from '../publish/src/zip.mjs'

export const ID_TOKEN = 'stand-in-id-token-4f1c'
export const REQUEST_TOKEN = 'stand-in-request-token-9b2e'
export const PAT = 'stand-in-pat-77aa'
export const LIVE = { status: 200, body: { version: 'v-1', pages: 2, items: ['services/pdf'], warnings: [] } }

/** One small server in the place of GitHub's token endpoint, the old portal and the new one. */
export async function standIn(newPortal = () => LIVE) {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const url = new URL(request.url, 'http://stand-in')
    const seen = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks) }
    if (url.pathname === '/token') {
      if (request.headers.authorization?.toLowerCase() !== `bearer ${REQUEST_TOKEN}`) return response.writeHead(401).end()
      requests.push({ ...seen, to: 'github', audience: url.searchParams.get('audience') })
      return response.end(JSON.stringify({ value: ID_TOKEN }))
    }
    if (url.pathname === '/none') return response.end('{ "message": "no token" }')
    if (url.pathname === '/GetDoc') {
      requests.push({ ...seen, to: 'old' })
      const path = url.searchParams.get('container') === 'mddocs' ? 'bcc-developer-docs/README.md' : 'Component.vue'
      return response.end(zip([{ path, data: Buffer.from('x') }]))
    }
    if (url.pathname === '/api/publish') {
      const sent = requests.filter(({ to }) => to === 'new').length
      requests.push({ ...seen, to: 'new' })
      const { status, body, headers, hang, trickle, drop } = newPortal(sent)
      if (drop) return request.socket.destroy()
      if (hang) return
      if (trickle) {
        response.writeHead(200)
        return void setInterval(() => response.write(' '), 100).unref()
      }
      return response.writeHead(status, headers).end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    requests.push({ ...seen, to: 'old' })
    response.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = `http://127.0.0.1:${server.address().port}`
  return {
    address,
    requests,
    to: name => requests.filter(request => request.to === name),
    tokenEnvironment: { ACTIONS_ID_TOKEN_REQUEST_URL: `${address}/token?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN },
    close() {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** An address where nothing listens. */
export async function nobody() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = `http://127.0.0.1:${server.address().port}`
  server.close()
  return address
}
