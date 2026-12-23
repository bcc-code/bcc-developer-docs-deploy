import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { ACTION, folder, runV1, unzipped } from './run.mjs'
import { ID_TOKEN, PAT, REQUEST_TOKEN, nobody, standIn } from './stand-in.mjs'

const DOCS = { 'docs/README.md': '# Title', 'docs/images/a.png': 'png', 'docs/CLAUDE.md': 'x', 'docs/notes.txt': 'x', 'src/components/A.vue': '<template/>' }
const NEW_STEP = 'Publish to the new developer portal too (if its address is set)'
const OLD_REQUESTS = [
  'POST /UploadMdContainer?aggregateContainer=mddocs&root=false',
  'POST /UploadDoc?isPublic=false&customContainerName=components',
  'GET /GetDoc?container=mddocs',
  'GET /GetDoc?container=components',
  'POST /UploadDoc?customContainerName=docs',
]

async function setUp(t, newPortal) {
  const server = await standIn(newPortal)
  t.after(() => server.close())
  return server
}

/** What the old portal and the job must look like whatever the new portal does. */
function assertUnaffected(server, run) {
  assert.equal(run.passed, true, run.log)
  assert.deepEqual(server.to('old').map(({ method, url }) => `${method} ${url}`), OLD_REQUESTS)
  for (const { headers } of server.to('old')) assert.equal(headers.authorization, `Bearer ${ID_TOKEN}`)
  const [step] = run.results.filter(({ name }) => name === NEW_STEP)
  assert.equal(step.code, 0)
  for (const line of step.log.trim().split('\n')) assert.match(line, /^New developer portal: |: line 1: +\d+ Killed /)
  for (const secret of [ID_TOKEN, REQUEST_TOKEN, PAT]) assert.equal(step.log.includes(secret), false)
  return step
}

test('without an address nothing is sent to the new portal and the step does not run', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment })
  assert.equal(run.passed, true, run.log)
  assert.deepEqual(server.to('old').map(({ method, url }) => `${method} ${url}`), OLD_REQUESTS)
  assert.equal(server.to('new').length, 0)
  assert.deepEqual(server.to('github').map(({ audience }) => audience), ['https://github.com/bcc-code'])
  assert.equal(run.results.some(({ name }) => name === NEW_STEP), false)
})

test('the token is never shown in the log, and the later steps still get it', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment })
  assert.equal(run.passed, true, run.log)
  assert.match(run.shown, /^  token: \*\*\*$/m)
  for (const secret of [ID_TOKEN, REQUEST_TOKEN, PAT]) assert.equal(run.shown.includes(secret), false, run.shown)
  assert.equal(server.to('old').length, OLD_REQUESTS.length)
  for (const { headers } of server.to('old')) assert.equal(headers.authorization, `Bearer ${ID_TOKEN}`)
})

test('without a token there is nothing to mask, and the word null stays readable', async t => {
  const server = await setUp(t)
  const environment = { ...server.tokenEnvironment, ACTIONS_ID_TOKEN_REQUEST_URL: `${server.address}/none?x=1` }
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment })
  assert.equal(run.log.includes('::add-mask::'), false)
})

test('publishes to both portals', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  const step = assertUnaffected(server, run)
  assert.match(step.log, /Published 2 pages to services\/pdf \(version v-1\)/)

  const [sent] = server.to('new')
  assert.equal(sent.method, 'POST')
  assert.equal(sent.headers['content-type'], 'application/zip')
  assert.equal(sent.headers.authorization, `Bearer ${ID_TOKEN}`)
  assert.equal(server.to('github').at(-1).audience, server.address)
  assert.deepEqual(unzipped(sent.body, t).names, ['docs/README.md', 'docs/images/a.png'])
})

for (const env of ['sandbox', '', 'Prod']) {
  test(`a run that publishes to the old sandbox, with env "${env}", sends nothing to the new portal`, async t => {
    const server = await setUp(t)
    const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address, env } })
    assert.equal(run.passed, true, run.log)
    assert.equal(server.to('old').length, OLD_REQUESTS.length)
    assert.equal(server.to('new').length, 0)
  })
}

test('sends another docs folder at its own path', async t => {
  const server = await setUp(t)
  const source = folder(t, { '.docs/README.md': '# Title', 'docs/other.md': '# Other', 'src/components/A.vue': '' })
  const run = await runV1(t, source, { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address, 'docs-dir': '.docs' } })
  assertUnaffected(server, run)
  assert.deepEqual(unzipped(server.to('new')[0].body, t).names, ['.docs/README.md'])
})

test('a docs-dir that is the whole repository is skipped with a line in the log', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, { ...DOCS, 'config.json': '{}' }), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address, 'docs-dir': '.' } })
  assert.match(assertUnaffected(server, run).log, /New developer portal: \. is the whole repository.*\n.*not published/)
  assert.equal(server.to('new').length, 0)
})

test('sends what portal.yaml names when the repository has one', async t => {
  const server = await setUp(t)
  const source = folder(t, { ...DOCS, 'guide/a.md': '# A', 'portal.yaml': 'version: 1\nitems:\n  - { path: services/pdf, title: PDF, summary: PDF from HTML, owner: core, docs: guide }\n' })
  const run = await runV1(t, source, { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  assertUnaffected(server, run)
  assert.deepEqual(unzipped(server.to('new')[0].body, t).names, ['guide/a.md', 'portal.yaml'])
})

test('a portal.yaml with a mistake does not touch the job', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, { ...DOCS, 'portal.yaml': 'version: 2\nitems: []\n' }), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  const step = assertUnaffected(server, run)
  assert.match(step.log, /portal\.yaml:1 version must be 1/)
  assert.equal(server.to('new').length, 0)
})

test('a file the portal refuses does not touch the job', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, { ...DOCS, 'docs/a: b.md': 'x' }), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  assert.match(assertUnaffected(server, run).log, /docs\/a: b\.md has ':' in its name.*\n.*not published/)
  assert.equal(server.to('new').length, 0)
})

test('the new portal is down', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': await nobody() } })
  assert.match(assertUnaffected(server, run).log, /not published, ECONNREFUSED\. This job is not affected/)
})

for (const [how, answer] of [['does not answer', { hang: true }], ['never finishes its answer', { trickle: true }]]) {
  test(`the new portal ${how}`, async t => {
    const server = await setUp(t, () => answer)
    const run = await runV1(t, folder(t, DOCS), {
      oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address },
      step: ({ name }) => (name === NEW_STEP ? { SECONDS_AT_MOST: '1' } : {}),
    })
    const step = assertUnaffected(server, run)
    assert.match(step.log, /not published, it did not answer in time/)
    assert.ok(step.seconds < 5, `${step.seconds} s`)
  })
}

test('the step is stopped from outside when it does not stop itself', async t => {
  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), {
    oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address },
    shims: {
      node: "#!/bin/bash\ntrap '' TERM\nwhile :; do /bin/sleep 0.2; done\n",
      // The real limits are 55 s and 5 s more; the same command with shorter ones.
      timeout: '#!/bin/bash\n[ "$1 $2" = "--kill-after=5s 55s" ] || exit 98\nexec /usr/bin/timeout --kill-after=1s 1s "${@:3}"\n',
    },
  })
  const step = assertUnaffected(server, run)
  assert.match(step.log, /it was stopped/)
  assert.ok(step.seconds < 6, `${step.seconds} s`)
})

test('a job without id-token: write skips the new portal with one line', async t => {
  const server = await setUp(t)
  // The old portal needs the token too, so only the new step is without it here.
  const run = await runV1(t, folder(t, DOCS), {
    oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address },
    step: ({ name }) => (name === NEW_STEP ? { ACTIONS_ID_TOKEN_REQUEST_URL: '', ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' } : {}),
  })
  assert.equal(assertUnaffected(server, run).log, 'New developer portal: skipped, this job has no id-token: write.\n')
  assert.equal(server.to('new').length, 0)
})

test('a refusal is written in the log, without a command or a token of ours in it', async t => {
  const errors = [{ file: 'docs/README.md', line: 3, message: `bad\n::error::take over\n##[add-path]/tmp ${ID_TOKEN}` }]
  const server = await setUp(t, () => ({ status: 400, body: { detail: 'Not right', errors } }))
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  const step = assertUnaffected(server, run)
  assert.match(step.log, /docs\/README\.md:3 bad ::error::take over ## \[add-path\]\/tmp \*\*\*/)
  assert.match(step.log, /nothing changed: Not right \(400\)/)
})

test('linked folders of the repository are sent, and links out of it are not', async t => {
  const server = await setUp(t)
  // As in bcc-platform-sdks. The old portal gets what the link out of the repository points to, as it does today.
  const source = folder(t, { ...DOCS, 'libraries/docs/a.md': '# A' }, { 'docs/library': '../libraries/docs', 'docs/hosts.md': '/etc/hosts' })
  const run = await runV1(t, source, { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': server.address } })
  assert.match(assertUnaffected(server, run).log, /docs\/hosts\.md is a link and is left out/)
  assert.deepEqual(unzipped(server.to('new')[0].body, t).names, ['docs/README.md', 'docs/images/a.png', 'docs/library/a.md'])
})

test('no input is part of a shell line', async t => {
  const { runs } = parse(readFileSync(join(ACTION, 'action.yml'), 'utf8'))
  const expressions = new Set(runs.steps.flatMap(({ run = '' }) => run.match(/\$\{\{.*?\}\}/g) ?? []))
  // These two were there before: a fixed address, and words of our own when debug-build is on.
  for (const expression of expressions) assert.match(expression, /^\$\{\{ (steps\.set-domain\.outputs\.domain|inputs\.debug-build == true && '[^']*' \|\| '') \}\}$/)

  const server = await setUp(t)
  const run = await runV1(t, folder(t, DOCS), { oldPortal: server.address, environment: server.tokenEnvironment, inputs: { 'portal-url': `${server.address}/$(touch taken)"; touch taken; "` } })
  assert.match(assertUnaffected(server, run).log, /portal-url must be the address alone/)
  assert.equal(existsSync(join(run.workspace, 'taken')), false)
})
