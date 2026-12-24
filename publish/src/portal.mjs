import { hide } from './log.mjs'

// The portal's limits (SourceArchive.cs in bcc-platform-portal), checked here first so that the answer comes before the upload.
const MB = 1024 * 1024
export const MAX_FILES = 5000
export const MAX_PACKED = 25 * MB
export const MAX_READ = { unpacked: 100 * MB, text: 8 * MB, file: 10 * MB }

/** The portal's address without a slash last. The job's token is made for this address and sent nowhere else. */
export function portalOrigin(address) {
  let url
  try {
    url = new URL(address)
  } catch {
    throw new Error('portal-url is not an address')
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('portal-url must start with https://')
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('portal-url must be the address alone, such as https://new.developer.bcc.no')
  return url.origin
}

/** Whether GitHub gives this job a token at all: only with `id-token: write`, and not for a pull request from a fork. */
export const mayAskForToken = () => Boolean(process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)

export async function askForToken(audience, signal) {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: address, ACTIONS_ID_TOKEN_REQUEST_TOKEN: secret } = process.env
  hide(secret)
  const url = new URL(address)
  url.searchParams.set('audience', audience)
  const response = await fetch(url, { headers: { Authorization: `Bearer ${secret}` }, signal })
  if (!response.ok) throw new Error(`GitHub gave no token (${response.status})`)
  const { value } = await response.json()
  if (!value) throw new Error('GitHub gave no token')
  hide(value)
  return value
}

const MEANING = {
  400: 'The portal refused the documentation, and nothing changed',
  401: 'The portal did not accept the job\'s token',
  403: 'The portal does not let this run publish',
  413: 'The documentation is too large for the portal',
  422: 'The portal found what looks like a secret in public documentation, and nothing changed',
  429: 'The portal is busy',
}

/** Sends the zip once. Answers what the portal said; throws when it could not be reached. */
export async function send(origin, token, body, signal) {
  const response = await fetch(`${origin}/api/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip', 'User-Agent': 'bcc-developer-docs-deploy' },
    body,
    redirect: 'manual', // The token is for this address only.
    signal,
  })
  const { status } = response
  const text = await response.text()
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    answer = undefined
  }

  if (status === 200 && typeof answer?.version === 'string') {
    const items = list(answer.items).filter(item => typeof item === 'string')
    return {
      published: true,
      status,
      message: `Published ${Number(answer.pages) || 0} pages to ${items.join(', ') || 'the portal'} (version ${answer.version})`,
      problems: list(answer.warnings).map(problem),
    }
  }
  const reason = [MEANING[status] ?? (status === 200 || status < 400 ? `${origin} answered (${status}), but not as the portal does. Is portal-url right?` : 'The portal failed'), answer?.detail]
  return {
    published: false,
    status,
    message: `${reason.filter(part => typeof part === 'string').join(': ')}${MEANING[status] || status >= 400 ? ` (${status})` : ''}`,
    problems: list(answer?.errors).map(problem),
    retryAfter: status === 429 || status >= 502 ? retryAfter(response.headers.get('retry-after')) : undefined,
  }
}

const list = value => (Array.isArray(value) ? value.filter(Boolean) : [])

const problem = ({ file, line, message }) => ({
  file: typeof file === 'string' ? file : undefined,
  line: Number.isInteger(line) && line > 0 ? line : undefined,
  message: String(message ?? 'no reason given'),
})

function retryAfter(header) {
  const seconds = /^\d+$/.test(header ?? '') ? Number(header) : (Date.parse(header ?? '') - Date.now()) / 1000
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 5
}

/** Why a request failed, without the stack: fetch hides the reason in `cause`. */
export const reasonOf = error => (error.name === 'TimeoutError' ? 'it did not answer in time' : error.cause?.code ?? error.cause?.message ?? error.message)
