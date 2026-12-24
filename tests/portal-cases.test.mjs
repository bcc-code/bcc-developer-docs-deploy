import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPortalYaml } from '../publish/src/portal-yaml.mjs'

// What the portal accepts and refuses, copied from PortalManifestTests.cs in bcc-platform-portal (branch
// claude/report-a-problem, 51127cdf), so that the two checks do not drift apart. When the portal's list changes, copy it
// again. Only whether a text is refused and on which line is compared: the messages are each one's own. The portal names
// the item's line for two specifications with one address; this action names the line of `openapi`. Its cases about the
// files themselves (`docs: .`, a specification of another kind) are checked in files.mjs and tested with it.

const ITEM = 'version: 1\nitems:\n  - path: services/pdf\n    title: PDF\n    summary: PDF from HTML\n    owner: core\n'

const lines = text => readPortalYaml(text).problems.map(problem => problem.line)
const added = field => ['owner: core', `owner: core\n    ${field}`]

const REFUSED = [
  ['version: 1', 'version: 2', 1],
  ['version: 1', 'version: "1"', 1],
  ['version: 1', 'version: 1.0', 1],
  ['version: 1', 'version: 01', 1],
  ['version: 1', 'version: 0x1', 1],
  ['version: 1', 'version: +1', 1],
  ['version: 1', 'version:', 1],
  ['version: 1\nitems:', 'version: 1\nextra: x\nitems:', 2],
  ['path: services/pdf', 'path: service/pdf', 3],
  ['path: services/pdf', 'path: /services/pdf', 3],
  ['path: services/pdf', 'path: services/PDF', 3],
  ['path: services/pdf', 'path: services/../guides', 3],
  ['path: services/pdf', 'path: "services/pdf\\n"', 3],
  ['path: services/pdf', 'path: applications/Finance/budget', 3],
  ['path: services/pdf', 'path: applications/event-planner', 3],
  ['title: PDF', 'title: P', 4],
  ['title: PDF', 'title: 2026', 4],
  ['title: PDF', 'title: !!str 123', 4],
  ['title: PDF', 'title: [PDF]', 4],
  ['title: PDF', 'titel: PDF', 4],
  ['title: PDF', 'title:', 4],
  ['title: PDF', 'title: ~', 4],
  ['title: PDF', 'title: "P\\u200BDF"', 4],
  ['title: PDF', 'title: "\\u202EPDF"', 4],
  ['title: PDF', 'title: P\u00adDF', 4],
  ['title: PDF', 'title: "P\\u0007DF"', 4],
  ['summary: PDF from HTML', 'summary: "PDF \\U000E0041"', 5],
  ['summary: PDF from HTML', 'summary: This says far more about the service than one line in a box can hold', 5],
  ['owner: core', 'owner: Core team', 6],
  ['owner: core', 'owner: to-be-confirmed', 6],
  [...added('status: done'), 7],
  [...added('status:'), 7],
  [...added('visibility: secret'), 7],
  [...added('visibility:'), 7],
  [...added('docs:'), 7],
  [...added('docs: ../other'), 7],
  [...added('docs: /etc'), 7],
  [...added('docs: [docs]'), 7],
  [...added('openapi: docs/openapi.json'), 7],
  [...added('openapi: [v1/openapi.json, v2/OpenAPI.yaml]'), 7],
  [...added('openapi: [a.yaml, a.json]'), 7],
  [...added('openapi: [A.json, a.json]'), 7],
  [...added('openapi: [docs/---.json]'), 7],
  [...added("telemetry: ['pdf\"}']"), 7],
  [...added('telemetry: [PDF_prod]'), 7],
  [...added('telemetry: [pdf, pdf]'), 7],
  [...added('telemetry: [a1, a2, a3, a4, a5, a6, a7, a8, a9, b1, b2]'), 7],
  [...added('links:\n      -'), 8],
  [...added("links:\n      - { title: Swagger, url: 'http://api.bcc.no' }"), 8],
  [...added('links:\n      - { title: Swagger }'), 8],
  [...added('links:\n      - { title: , url: https://bcc.no }'), 8],
  [...added('group: M'), 7],
  [...added('group: More than thirty characters long'), 7],
  ...['0', '1000', '-857', '+857', '8.57', '8e2', '0x35', '99999999999999999999', '"857"', '857&x=1', '857#x', 'https://bcc.no/857', '[857]', 'null', ''].map(number => [...added(`product-number: ${number}`), 7]),
]

test('what the portal refuses is refused, on the same line', () => {
  for (const [right, wrong, line] of REFUSED) assert.ok(lines(ITEM.replace(right, wrong)).includes(line), `${JSON.stringify(wrong)} on line ${line}: ${lines(ITEM.replace(right, wrong))}`)
})

test('what the portal accepts is accepted', () => {
  const paths = ['infrastructure/landing-zones', 'libraries/change-history', 'applications/a-team/a-team', 'applications/an-area-nobody-used-yet/budget', 'guides/decisions', 'guides']
  const accepted = [
    ...paths.map(path => ITEM.replace('services/pdf', path)),
    ...['1', '857', '999', '!!str 857', '!foo 857', '007'].map(number => `${ITEM}    product-number: ${number}\n`),
    ITEM.replace('title: PDF', 'title: !!str PDF'),
    ITEM.replace('title: PDF', 'title: "2026"'),
    ITEM.replace('title: PDF', 'title: "\u{1f469}\u200d\u{1f4bb} and \u2764\ufe0f"'),
    `${ITEM}    openapi: [a.json, ./a.json, b.json]\n`,
  ]
  for (const text of accepted) assert.deepEqual(readPortalYaml(text).problems, [], text)
})

test('the number of a tagged value is read as it is written', () => {
  assert.equal(readPortalYaml(`${ITEM}    openapi: [!!str a.json]\n`).manifest.items[0].openapi[0], 'a.json')
})

test('what is refused says why', () => {
  const messages = text => readPortalYaml(text).problems.map(problem => problem.message)
  assert.deepEqual(messages(`${ITEM}    status:\n`), ['status is empty. Write a value or remove the line'])
  assert.deepEqual(messages(`${ITEM}    telemetry:\n      -\n`), ['telemetry has an empty entry. Write a value or remove the line'])
  assert.deepEqual(messages(`${ITEM}    openapi: [a/openapi.json, b/openapi.json]\n`), [
    "openapi has a/openapi.json and b/openapi.json, which would both have the address services/pdf/api/openapi, made of the file's name. Rename one of them",
  ])
})

test('inputs with a character nobody can see, or two specifications with one address, are refused by name', async () => {
  const { readInputs, writePortalYaml } = await import('../publish/src/inputs.mjs')
  const values = { path: 'services/pdf', title: 'P\u200bDF', summary: 'PDF from HTML', owner: 'core', openapi: 'a.json\nb/a.yaml' }
  const problems = readPortalYaml(writePortalYaml(readInputs(name => values[name] ?? '')), { fromInputs: true }).problems
  assert.deepEqual(problems.map(problem => problem.input), ['title'])
  values.title = 'PDF'
  assert.deepEqual(readPortalYaml(writePortalYaml(readInputs(name => values[name] ?? '')), { fromInputs: true }).problems.map(problem => problem.input), ['openapi'])
})
