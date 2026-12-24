import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPortalYaml } from '../publish/src/portal-yaml.mjs'

const RIGHT = `version: 1
items:
  - path: services/pdf            # layer/item, or applications/<area>/<item>
    title: PDF
    summary: PDF from HTML
    owner: core
    status: live
    visibility: public
    docs: docs
    openapi: [docs/openapi.json]
    telemetry: [pdf-prod]
    uses: [infrastructure/gateway]
    links:
      - { title: Swagger, url: https://api.bcc.no/pdf }
`

const problems = text => (readPortalYaml(text).problems ?? []).map(({ line, message }) => `${line}: ${message}`)

test('the example of the contract is right', () => {
  assert.deepEqual(readPortalYaml(RIGHT).problems, [])
  assert.deepEqual(readPortalYaml(RIGHT).manifest.items.map(({ path, docs, openapi }) => ({ path, docs, openapi })), [{ path: 'services/pdf', docs: 'docs', openapi: ['docs/openapi.json'] }])
})

test('an area nobody used yet and a group are right', () => {
  assert.deepEqual(problems(RIGHT.replace('services/pdf ', 'applications/new-area/pdf ').replace('title: PDF', 'title: PDF\n    group: Messages')), [])
})

for (const [change, to, expected] of [
  ['version: 1', 'version: 2', '1: version must be 1'],
  ['services/pdf ', 'service/pdf ', /^3: path must be an address: infrastructure, services/],
  ['services/pdf ', 'applications/pdf ', /^3: path must be an address: .*applications, an area and a name/],
  ['title: PDF', 'group: M\n    title: PDF', '4: group must be at least 2 characters'],
  ['title: PDF', 'title: 12', '4: title must be text; put it in quotes'],
  ['summary: PDF from HTML', `summary: ${'a'.repeat(61)}`, '5: summary must be at most 60 characters, and is 61'],
  ['    owner: core\n', '', '3: an item must have owner'],
  ['owner: core', 'owner: to-be-confirmed', "6: owner is still to-be-confirmed. Put the team's name there, as in org-bcc-it-<team>"],
  ['status: live', 'status: done', '7: status must be one of planned, beta, live, legacy'],
  ['visibility: public', 'visibilty: public', /^8: an item cannot have visibilty; it can have path, title/],
  ['docs: docs', 'docs: ../x', /^9: docs must be a path in the repository without a slash first/],
  ['openapi: [docs/openapi.json]', 'openapi: docs/openapi.json', '10: openapi must be a list'],
  ['[pdf-prod]', '[pdf-prod, pdf-prod]', '11: telemetry has pdf-prod twice'],
  ['https://api', 'http://api', '14: url must be an address that starts with https://'],
  ['title: PDF', 'title: PDF\n    title: PDF', /^5: Map keys must be unique/],
  ['title: PDF', 'title: &name PDF', '4: anchors and aliases (& and *) are not supported; write the value out'],
  ['items:', 'items: [', /^\d+: /],
]) {
  test(`${JSON.stringify(to).slice(0, 40)} is refused with its line`, () => {
    const [first] = problems(RIGHT.replace(change, to))
    if (expected instanceof RegExp) assert.match(first, expected)
    else assert.equal(first, expected)
  })
}

test('an empty file, a file that is not a map and an address or folder used twice are refused', () => {
  assert.deepEqual(problems(''), ['1: is empty'])
  assert.deepEqual(problems('text'), ['1: portal.yaml must be a group of fields'])
  const item = '  - { path: services/pdf, title: PDF, summary: PDF from HTML, owner: core }\n'
  assert.deepEqual(problems(`version: 1\nitems:\n${item}${item}`), ['4: path services/pdf is used by another item, on line 3'])
  const docs = (path, folder) => `  - { path: services/${path}, title: PDF, summary: PDF from HTML, owner: core, docs: ${folder} }\n`
  assert.deepEqual(problems(`version: 1\nitems:\n${docs('a', 'docs')}${docs('b', './docs/')}`), ['4: docs docs is used by another item, on line 3'])
})

test('a product number is 1 to 999, digits without quotes', () => {
  const withNumber = written => problems(RIGHT.replace('owner: core', `owner: core\n    product-number: ${written}`))
  for (const written of ['1', '857', '999', '007']) assert.deepEqual(withNumber(written), [], written)
  for (const written of ['0', '1000', '-857', '+857', '8.57', '8e2', '0x35', '99999999999999999999', '"857"', "'857'", '857&x=1', 'null', '[857]', '']) {
    const [first, ...more] = withNumber(written)
    assert.match(first ?? '', /^7: product-number must be the number of the product in the IT Service Portal \(it\.bcc\.no\): 1 to 999, without quotes$/, written)
    assert.deepEqual(more, [], written)
  }
})

test('there are at most 10 service names and 20 links', () => {
  const services = count => problems(RIGHT.replace('[pdf-prod]', `[${Array.from({ length: count }, (_, i) => `pdf-${i}`)}]`))
  assert.deepEqual(services(10), [])
  assert.deepEqual(services(11), ['11: telemetry has 11 entries. The most is 10'])
  const link = i => `      - { title: ${i}x, url: 'https://bcc.no/${i}' }`
  const links = count => problems(RIGHT.replace(/      - \{ title: Swagger.*\n/, `${Array.from({ length: count }, (_, i) => link(i + 1)).join('\n')}\n`))
  assert.deepEqual(links(20), [])
  assert.deepEqual(links(21), ['14: links has 21 entries. The most is 20'])
})
