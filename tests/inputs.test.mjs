import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse, parseAllDocuments } from 'yaml'
import schema from '../publish/portal.schema.json' with { type: 'json' }
import { EXAMPLES, readInputs, writePortalYaml } from '../publish/src/inputs.mjs'
import { ACTION, folder, runV2, unzipped } from './run.mjs'
import { LIVE, standIn } from './stand-in.mjs'

const SMALLEST = { path: 'services/pdf', title: 'PDF', summary: 'PDF from HTML', owner: 'core' }
const FILES = { 'docs/README.md': '# PDF', 'docs/api.json': '{}' }

async function publish(t, inputs, { files = FILES, links, newPortal } = {}) {
  const server = await standIn(newPortal)
  t.after(() => server.close())
  const run = await runV2(folder(t, files, links), { 'portal-url': server.address, ...inputs }, server.tokenEnvironment)
  const sent = server.to('new')
  return { ...run, sent, zip: () => unzipped(sent[0].body, t) }
}

// Half of what fits in a portal.yaml, and a little more. One input cannot hold it all.
const MANY = Array.from({ length: 4500 }, (_, i) => `services/a-long-name-${i}`).join('\n')

const annotations = log => log.split('\n').filter(line => line.startsWith('::'))

test('the action has an input for every field of an item but links', () => {
  const { inputs } = parse(readFileSync(join(ACTION, 'publish/action.yml'), 'utf8'))
  const fields = Object.keys(schema.properties.items.items.properties).filter(name => name !== 'links').sort()
  assert.deepEqual(Object.keys(inputs).filter(name => !['check-only', 'portal-url', 'directory'].includes(name)).sort(), fields)
  assert.deepEqual(Object.keys(readInputs(name => name)).filter(name => inputs[name]).sort(), fields)
})

test('without portal-url, it goes to the new portal', () => {
  const { inputs } = parse(readFileSync(join(ACTION, 'publish/action.yml'), 'utf8'))
  assert.equal(inputs['portal-url'].default, 'https://new.developer.bcc.no')
})

test('without a portal.yaml, the one made of the inputs is sent with the files they name, and shown in the log', async t => {
  const { code, log, zip } = await publish(t, {
    ...SMALLEST, group: 'Documents', status: 'beta', visibility: 'public', docs: 'docs', openapi: 'docs/api.json\n', telemetry: '\n  pdf-prod  \r\n\n pdf-worker\n', 'product-number': '123', uses: 'infrastructure/gateway',
  }, { files: { ...FILES, 'other/a.md': 'x' } })
  assert.equal(code, 0, log)
  const { names, kinds, read } = zip()
  assert.deepEqual(names, ['docs/README.md', 'docs/api.json', 'portal.yaml'])
  assert.deepEqual(kinds, ['-', '-', '-'])
  const manifest = `version: 1
items:
  - path: services/pdf
    title: PDF
    summary: PDF from HTML
    owner: core
    group: Documents
    status: beta
    visibility: public
    docs: docs
    product-number: 123
    openapi:
      - docs/api.json
    telemetry:
      - pdf-prod
      - pdf-worker
    uses:
      - infrastructure/gateway
`
  assert.equal(read('portal.yaml'), manifest)
  assert.ok(log.includes(manifest.trimEnd().replaceAll(/^/gm, '  ')), log)
})

test('an item can have no documentation yet', async t => {
  const { code, log, zip } = await publish(t, SMALLEST)
  assert.equal(code, 0, log)
  assert.deepEqual(zip().names, ['portal.yaml'])
})

test('an input that is empty is not given', async t => {
  const empty = Object.fromEntries(['path', 'title', 'summary', 'owner', 'group', 'status', 'visibility', 'docs', 'openapi', 'telemetry', 'product-number', 'uses'].map(name => [name, ' \n ']))
  const { code, log } = await publish(t, empty, { files: { ...FILES, 'portal.yaml': writePortalYaml(SMALLEST) } })
  assert.equal(code, 0, log)
})

for (const [what, inputs, names, links] of [
  ['one input', { visibility: 'public' }, /gives visibility as input too\. Remove that input, or remove portal\.yaml/],
  ['a whole item', { ...SMALLEST, uses: 'services/a' }, /gives path, title, summary, owner, uses as input too\. Remove those inputs, or remove portal\.yaml/],
  ['a portal.yaml that is a link', SMALLEST, /Remove those inputs, or remove portal\.yaml/, { 'portal.yaml': 'gone.yaml' }],
]) {
  test(`${what} next to a portal.yaml is refused, and nothing is sent`, async t => {
    const { code, log, sent } = await publish(t, inputs, { files: links ? FILES : { ...FILES, 'portal.yaml': writePortalYaml(SMALLEST) }, links })
    assert.equal(code, 1)
    assert.match(log, names)
    assert.equal(sent.length, 0)
  })
}

test('with neither, the log has an example of each way, and both work', async t => {
  const { code, log } = await publish(t, {})
  assert.equal(code, 1)
  for (const [what, example] of EXAMPLES) assert.ok(log.includes(`${what}\n${example.replaceAll(/^/gm, '  ')}`), log)

  const [[, step], [, file]] = EXAMPLES
  const byInputs = await publish(t, parse(step)[0].with)
  assert.equal(byInputs.code, 0, byInputs.log)
  const byFile = await publish(t, {}, { files: { ...FILES, 'portal.yaml': file } })
  assert.equal(byFile.code, 0, byFile.log)
  assert.deepEqual(parse(byInputs.zip().read('portal.yaml')), parse(file))
})

for (const [inputs, expected] of [
  [{ path: 'service/pdf' }, /^Input path: must be an address: infrastructure, services/],
  [{ path: '' }, /^Input path: is missing$/],
  [{ owner: '' }, /^Input owner: is missing$/],
  [{ owner: 'to-be-confirmed' }, /^Input owner: is still to-be-confirmed\. Put the team's name there/],
  [{ title: 'P' }, /^Input title: must be at least 2 characters$/],
  [{ summary: 'a'.repeat(61) }, /^Input summary: must be at most 60 characters, and is 61$/],
  [{ group: 'a'.repeat(31) }, /^Input group: must be at most 30 characters, and is 31$/],
  [{ status: 'done' }, /^Input status: must be one of planned, beta, live, legacy$/],
  [{ telemetry: 'pdf-prod\npdf-prod' }, /^Input telemetry: has pdf-prod twice$/],
  [{ telemetry: Array.from({ length: 11 }, (_, i) => `pdf-${i}`).join('\n') }, /^Input telemetry: has 11 entries\. The most is 10$/],
  ...['0', '1000', '-5', '+857', '8.5', '8e2', '0x35', '99999999999999999999', '857#x'].map(number => [{ 'product-number': number }, /^Input product-number: must be the number of the product .* 1 to 999, without quotes$/]),
  [{ telemetry: 'pdf-prod, pdf-worker' }, /^Input telemetry: must be a service name in BCC Monitoring/],
  [{ docs: '../other' }, /^Input docs: must be a path in the repository without a slash first/],
  [{ docs: 'missing' }, /^Input docs: missing does not exist$/],
  [{ docs: '.' }, /^Input docs: \. is the whole repository/],
  [{ docs: '.git' }, /^Input docs: \.git is never published$/],
  [{ docs: 'linked' }, /^Input docs: linked is a link/],
  [{ docs: 'AGENTS.md' }, /^Input docs: AGENTS\.md is never published$/],
  [{ openapi: 'docs/api.json\napi/appsettings.json' }, /^Input openapi: api\/appsettings\.json is never published$/],
  [{ openapi: 'portal.yaml' }, /^Input openapi: portal\.yaml does not exist$/],
  [{ uses: MANY, openapi: MANY }, /^The inputs are together larger than 200000 characters$/],
]) {
  test(`${JSON.stringify(inputs).slice(0, 60)} is refused by the name of the input`, async t => {
    const files = { ...FILES, 'AGENTS.md': 'x', '.git/a.md': 'x', 'api/appsettings.json': '{}' }
    const { code, log, sent } = await publish(t, { ...SMALLEST, ...inputs }, { files, links: { linked: '/etc' } })
    assert.equal(code, 1)
    const [first, last, ...more] = annotations(log)
    assert.match(first.replace(/^::error::/, ''), expected)
    assert.equal(last, '::error::The inputs are not right, and nothing was sent')
    assert.deepEqual(more, [])
    assert.equal(sent.length, 0)
  })
}

const HOSTILE = [
  'a\n    visibility: public', 'a\n---\nversion: 1', '---', '...', '# not a comment', 'a # b', 'a: b', '"', "'", `it's "so"`, '!!js/function x', '!tag', '&anchor', '*alias',
  '[a, b]', '{ a: b }', '- a', '? a', '| ', '>', '%YAML 1.2', '@a', '`a`', '12', '1e3', '0x1f', '.inf', 'true', 'No', 'null', '~', '<<', '=', 'a\\n', 'a\tb', 'a\r\nb',
  'a\u0085    visibility: public', 'a\u2028    visibility: public', 'a\u2029b', '\u0007a', 'a\u202eb', 'a\ufeffb', 'a\u{e0041}b', 'språk 🎉', `${'long '.repeat(40)}end`, '::error::x', '##[error]x',
]

test('a value stays that value, whatever is in it', () => {
  for (const value of HOSTILE) {
    const values = { title: value, uses: [value, 'last'] }
    const text = writePortalYaml(values)
    const documents = parseAllDocuments(text)
    assert.equal(documents.length, 1, text)
    assert.deepEqual(documents[0].toJS(), { version: 1, items: [values] }, text)
    // One line for each field, and nothing that another reader could take as a line break.
    assert.equal(text.split(/[\n\r\u0085\u2028\u2029]/).length, 7, text)
    assert.doesNotMatch(text.replaceAll('\n', ''), /[\p{C}\p{Zl}\p{Zp}]/u)
  }
})

test('a value cannot add a field, a document or a command to the log', async t => {
  const { code, log, zip } = await publish(t, { ...SMALLEST, title: 'a\n    visibility: public', summary: '---\n::set-env name=A::b ##[x]', uses: '::error::x\n##[add-path]/tmp' })
  assert.equal(code, 0, log)
  assert.deepEqual(parse(zip().read('portal.yaml')).items, [{ ...SMALLEST, title: 'a\n    visibility: public', summary: '---\n::set-env name=A::b ##[x]', uses: ['::error::x', '##[add-path]/tmp'] }])
  assert.doesNotMatch(log, /^\s*::/m)
  assert.equal(log.includes('##['), false)
})

test('what the portal says about the portal.yaml it got is not shown as a line in a file', async t => {
  const about = [{ file: 'portal.yaml', line: 3, message: "openapi: there is no file 'a.json'" }, { file: 'docs/README.md', line: 1, message: 'Broken link' }]
  const refused = await publish(t, { ...SMALLEST, docs: 'docs' }, { newPortal: () => ({ status: 400, body: { errors: about } }) })
  assert.equal(refused.code, 1)
  assert.deepEqual(annotations(refused.log).slice(0, 2), ["::error::The inputs: openapi: there is no file 'a.json'", '::error file=docs/README.md,line=1::docs/README.md:1: Broken link'])
  const warned = await publish(t, SMALLEST, { newPortal: () => ({ ...LIVE, body: { ...LIVE.body, warnings: [about[0]] } }) })
  assert.equal(warned.code, 0)
  assert.deepEqual(annotations(warned.log), ["::warning::The inputs: openapi: there is no file 'a.json'"])
})

test('check-only checks the inputs too, and sends nothing', async t => {
  const right = await publish(t, { ...SMALLEST, docs: 'docs', 'check-only': 'true' })
  assert.equal(right.code, 0, right.log)
  assert.match(right.log, /^The inputs are right: 3 files for services\/pdf\. Only checked, nothing was sent\.$/m)
  const wrong = await publish(t, { ...SMALLEST, docs: 'missing', 'check-only': 'true' })
  assert.equal(wrong.code, 1)
  assert.equal(right.sent.length + wrong.sent.length, 0)
})

test('the workflow in the README works', async t => {
  const [, workflow] = readFileSync(join(ACTION, 'README.md'), 'utf8').match(/```yaml\n(name: [\s\S]*?)```/)
  const { permissions, jobs } = parse(workflow)
  const inputs = jobs.publish.steps.at(-1).with
  assert.deepEqual(jobs.check.steps.at(-1).with, { 'check-only': true, ...inputs })
  assert.deepEqual([permissions, jobs.check.permissions], [{ contents: 'read' }, undefined])
  const { code, log, zip } = await publish(t, inputs)
  assert.equal(code, 0, log)
  assert.deepEqual(zip().names, ['docs/README.md', 'docs/api.json', 'portal.yaml'])
})
