import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Files, TooLarge } from './files.mjs'
import { EXAMPLES, readInputs, writePortalYaml } from './inputs.mjs'
import { annotate, print, printYaml } from './log.mjs'
import { MAX_FILES, MAX_PACKED, MAX_READ, askForToken, mayAskForToken, portalOrigin, reasonOf, send } from './portal.mjs'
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
  const values = readInputs(input)
  const names = Object.keys(values)
  const fromInputs = names.length > 0
  if (fromInputs && files.hasManifest) return fail(`This repository has a portal.yaml, and this step gives ${names.join(', ')} as input too. Remove ${names.length === 1 ? 'that input' : 'those inputs'}, or remove portal.yaml`)
  if (!fromInputs && !files.hasManifest) {
    for (const [what, example] of EXAMPLES) {
      print(what)
      printYaml(example)
    }
    return fail('There is no portal.yaml, and the step has no inputs that say what to publish. The log above shows an example of each. If the repository has a portal.yaml, check it out before this step (actions/checkout)')
  }

  let items
  if (fromInputs) {
    const text = writePortalYaml(values)
    print('The portal.yaml made of the inputs:')
    printYaml(text)
    items = files.addWrittenManifest(text)
  } else items = files.addManifest()
  const source = fromInputs ? 'The inputs are' : 'portal.yaml is'
  for (const warning of files.warnings) annotate('warning', warning, inWorkspace)
  if (files.problems.length) return fail(`${source} not right, and nothing was sent`, files.problems)

  let body
  try {
    const data = files.read(MAX_READ)
    if (files.problems.length) return fail('The portal does not take these files as they are, and nothing was sent', files.problems)
    body = zip(data)
  } catch (error) {
    if (error instanceof TooLarge) return fail(error.message)
    throw error
  }
  if (body.length > MAX_PACKED) return fail(`The zip is ${Math.ceil(body.length / 1024 / 1024)} MB, and the portal takes at most ${MAX_PACKED / 1024 / 1024} MB`)

  const what = `${files.count} files for ${items.map(item => item.path).join(', ')}`
  const checkOnly = input('check-only').toLowerCase()
  if (!['', 'true', 'false'].includes(checkOnly)) return fail('check-only must be true or false')
  if (checkOnly === 'true') {
    print(`${source} right: ${what}. Only checked, nothing was sent.`)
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
    // The portal names a line in the portal.yaml it got. When that was made of the inputs, there is no such file to show.
    if (fromInputs) answer.problems = answer.problems.map(problem => (problem.file === 'portal.yaml' ? { message: `The inputs: ${problem.message}` } : problem))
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
