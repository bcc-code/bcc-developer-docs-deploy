import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Files, TooLarge } from './files.mjs'
import { annotate, print } from './log.mjs'
import { MAX_FILES, MAX_PACKED, MAX_UNPACKED, askForToken, mayAskForToken, portalOrigin, reasonOf, send } from './portal.mjs'
import { zip } from './zip.mjs'

// v2, the action in publish/. Fails the job for everything but a published version.

const ATTEMPTS = 3
const LONGEST_WAIT = 60
const REQUEST_LIMIT = 120_000

const input = name => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim()

export async function publish() {
  const workspace = process.env.GITHUB_WORKSPACE || process.cwd()
  const directory = (input('directory') || '.').replace(/^\.\/|\/+$/g, '')
  const inWorkspace = directory === '.' || directory === '' ? '' : `${directory}/`
  const fail = (message, problems = []) => {
    for (const problem of problems) annotate('error', problem, inWorkspace)
    annotate('error', { message })
    return 1
  }

  const files = new Files(resolve(workspace, directory || '.'), MAX_FILES)
  const items = files.addManifest()
  if (!items) return fail('There is no portal.yaml. Check the repository out before this step (actions/checkout), and add a portal.yaml in its root')
  for (const warning of files.warnings) annotate('warning', warning, inWorkspace)
  if (files.problems.length) return fail('portal.yaml is not right, and nothing was sent', files.problems)

  let body
  try {
    body = zip(files.read(MAX_UNPACKED))
  } catch (error) {
    if (error instanceof TooLarge) return fail(error.message)
    throw error
  }
  if (body.length > MAX_PACKED) return fail(`The zip is ${Math.ceil(body.length / 1024 / 1024)} MB, and the portal takes at most ${MAX_PACKED / 1024 / 1024} MB`)

  const what = `${files.count} files for ${items.map(item => item.path).join(', ')}`
  const checkOnly = input('check-only').toLowerCase()
  if (!['', 'true', 'false'].includes(checkOnly)) return fail('check-only must be true or false')
  if (checkOnly === 'true') {
    print(`portal.yaml is right: ${what}. Only checked, nothing was sent.`)
    return 0
  }

  const origin = portalOrigin(input('portal-url'))
  if (!mayAskForToken()) return fail('This job gets no token from GitHub. Give it the permission id-token: write. A pull request from a fork never gets one; use check-only there')
  print(`Sending ${what} to ${origin}.`)

  for (let attempt = 1; ; attempt++) {
    let answer
    let again
    try {
      const signal = AbortSignal.timeout(REQUEST_LIMIT)
      answer = await send(origin, await askForToken(origin, signal), body, signal)
      again = answer.retryAfter
    } catch (error) {
      if (error.name === 'TimeoutError') return fail(`${origin} did not answer in ${REQUEST_LIMIT / 60_000} minutes. Look whether the pages changed before you run this again`)
      answer = { message: `Could not publish: ${reasonOf(error)}`, problems: [] }
      again = 2 * attempt
    }
    if (answer.published) {
      for (const warning of answer.problems) annotate('warning', warning, inWorkspace)
      print(`${answer.message}.`)
      return 0
    }
    if (again === undefined || again > LONGEST_WAIT || attempt === ATTEMPTS) return fail(answer.message, answer.problems)
    print(`${answer.message}. Trying again in ${Math.ceil(again)} seconds.`)
    await wait(again * 1000)
  }
}
