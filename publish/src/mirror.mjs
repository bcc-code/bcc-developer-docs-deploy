import { Files } from './files.mjs'
import { place, print } from './log.mjs'
import { MAX_FILES, MAX_PACKED, MAX_READ, askForToken, mayAskForToken, portalOrigin, reasonOf, send } from './portal.mjs'
import { zip } from './zip.mjs'

// The last step of v1: what was just published to the old portal, sent to the new one too. It only writes to the log, in
// plain lines, because a problem here is not the problem of the repository whose job this is.

const MOST_LINES = 20

const say = text => print(`New developer portal: ${text}`)

export async function mirror() {
  try {
    say(await outcome())
  } catch (error) {
    say(`not published, ${reasonOf(error)}. This job is not affected.`)
  }
}

async function outcome() {
  if (!process.env.PORTAL_URL) return 'skipped, no address is set.'
  if (!mayAskForToken()) return 'skipped, this job has no id-token: write.'
  const origin = portalOrigin(process.env.PORTAL_URL)
  const signal = AbortSignal.timeout(Number(process.env.SECONDS_AT_MOST || 45) * 1000)

  const files = new Files(process.env.SOURCE_DIR, MAX_FILES)
  if (!files.addManifest()) files.addFolder(process.env.DOCS_DIR)
  list(files.warnings)
  const data = files.problems.length ? [] : files.read(MAX_READ)
  list(files.problems)
  if (files.problems.length) return 'not published, because of the lines above. This job is not affected.'

  const body = zip(data)
  if (body.length > MAX_PACKED) return 'not published, the zip is too large. This job is not affected.'
  const answer = await send(origin, await askForToken(origin, signal), body, signal)
  list(answer.problems)
  return answer.published ? `${answer.message}.` : `not published. ${answer.message}. This job is not affected.`
}

function list(problems) {
  for (const problem of problems.slice(0, MOST_LINES)) say(`${place(problem)} ${problem.message}`.trim())
  if (problems.length > MOST_LINES) say(`and ${problems.length - MOST_LINES} more.`)
}
