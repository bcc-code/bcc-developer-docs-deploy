import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ACTION, folder, runV2, unzipped } from './run.mjs'
import { ID_TOKEN, LIVE, REQUEST_TOKEN, nobody, standIn } from './stand-in.mjs'

const yaml = (rest = 'docs: docs') => `version: 1\nitems:\n  - path: services/pdf\n    title: PDF\n    summary: PDF from HTML\n    owner: core\n    ${rest}\n`

async function publish(t, newPortal, files, { links, inputs, environment } = {}) {
  const server = await standIn(newPortal)
  t.after(() => server.close())
  const run = await runV2(folder(t, files, links), { 'portal-url': server.address, ...inputs }, { ...server.tokenEnvironment, ...environment })
  for (const secret of [ID_TOKEN, REQUEST_TOKEN]) assert.equal(run.log.includes(secret), false)
  return { ...run, server, sent: server.to('new') }
}

test('sends portal.yaml, its docs folder and its specification, and nothing else', async t => {
  const server = await standIn()
  t.after(() => server.close())
  const workspace = folder(t, { 'other/secret.md': 'x', 'README.md': 'x', 'docs/data.csv': 'x', 'docs/node_modules/a/README.md': 'x', 'docs/AGENTS.md': 'x', 'docs/.vuepress/config.ts': 'export default {}' })
  cpSync(join(ACTION, 'tests/fixtures/repository'), workspace, { recursive: true })
  const { code, log } = await runV2(workspace, { 'portal-url': `${server.address}/` }, server.tokenEnvironment)
  assert.equal(code, 0, log)
  assert.match(log, /Published 2 pages to services\/pdf \(version v-1\)/)
  const [sent] = server.to('new')
  const { names, kinds, read } = unzipped(sent.body, t)
  assert.deepEqual(names, ['docs/.vuepress/config.ts', 'docs/README.md', 'openapi/pdf.json', 'portal.yaml'])
  assert.deepEqual(kinds, ['-', '-', '-', '-'])
  assert.equal(read('docs/README.md'), '# PDF\n\nPDF from HTML.\n')
  assert.equal(server.to('github')[0].audience, server.address)
  assert.equal(sent.headers.authorization, `Bearer ${ID_TOKEN}`)
  assert.equal(sent.headers['content-type'], 'application/zip')
})

test('the same files give the same zip, and names keep their letters', async t => {
  const files = { 'portal.yaml': yaml(), 'docs/språk æøå.md': '# Språk', 'docs/b.md': 'b' }
  const [first, second] = [await publish(t, undefined, files), await publish(t, undefined, files)]
  assert.deepEqual(first.sent[0].body, second.sent[0].body)
  assert.deepEqual(unzipped(first.sent[0].body, t).names, ['docs/b.md', 'docs/språk æøå.md', 'portal.yaml'])
})

test('what a link to another place in the repository points to is sent as files at the path of the link', async t => {
  const { code, log, sent } = await publish(t, undefined, {
    'portal.yaml': yaml(), 'docs/a.md': '# A', 'README.md': 'root', 'guide/b.md': '# B', 'guide/sub/c.png': 'c', 'guide/.hidden.md': 'x', 'other/d.md': '# D',
  }, { links: { 'docs/guide': '../guide', 'docs/README.md': '../README.md', 'guide/other': '../other', 'docs/twice': 'guide/sub' } })
  assert.equal(code, 0, log)
  const { names, kinds, read } = unzipped(sent[0].body, t)
  assert.deepEqual(names, ['docs/README.md', 'docs/a.md', 'docs/guide/b.md', 'docs/guide/other/d.md', 'docs/guide/sub/c.png', 'docs/twice/c.png', 'portal.yaml'])
  assert.deepEqual([...new Set(kinds)], ['-'])
  assert.equal(read('docs/README.md'), 'root')
  assert.doesNotMatch(log, /::warning/)
})

test('a link is left out with a warning when it leads outside, to something never sent, round in a circle or nowhere', async t => {
  const outside = folder(t, { 'secret.md': 'secret', 'folder/a.md': 'secret' })
  const files = {
    'portal.yaml': yaml(), 'docs/a.md': '# A', 'docs/sub/b.md': '# B', '.git/config.json': '{}', '.git/hooks/a.md': 'x', 'node_modules/p/a.md': 'x',
    '.github/a.yml': 'a: 1', 'api/appsettings.json': '{}', 'api/key.txt': 'x', 'loop/c.md': '# C',
  }
  const left = {
    'docs/secret.md': join(outside, 'secret.md'), 'docs/folder': join(outside, 'folder'), 'docs/chain': '../out', 'docs/config.json': '../.git/config.json',
    'docs/hooks': '../.git/hooks', 'docs/package': '../node_modules/p', 'docs/workflows': '../.github', 'docs/settings.json': '../api/appsettings.json',
    'docs/key.md': '../api/key.txt', 'docs/self': '.', 'docs/root': '..', 'docs/sub/up': '..', 'docs/gone.md': 'missing.md', 'docs/ring.md': 'ring.md',
  }
  const { code, log, sent } = await publish(t, undefined, files, { links: { ...left, out: outside, 'docs/loop': '../loop', 'loop/back': '../docs' } })
  assert.equal(code, 0, log)
  assert.deepEqual(unzipped(sent[0].body, t).names, ['docs/a.md', 'docs/loop/c.md', 'docs/sub/b.md', 'portal.yaml'])
  for (const link of [...Object.keys(left), 'docs/loop/back']) assert.ok(log.includes(`::warning file=${link}::${link}: is a link and is left out`), `${link}\n${log}`)
})

test('links that multiply the files are stopped at the limit', async t => {
  const files = { 'portal.yaml': yaml(), 'docs/a.md': 'a' }
  const links = { 'docs/l': '../f0' }
  for (let i = 0; i < 30; i++) {
    files[`f${i}/a.md`] = 'a'
    if (i < 29) for (const side of ['x', 'y']) links[`f${i}/${side}`] = `../f${i + 1}`
  }
  const { code, log, sent, seconds } = await publish(t, undefined, files, { links })
  assert.equal(code, 1)
  assert.match(log, /more than 5000 files/)
  assert.equal(sent.length, 0)
  assert.ok(seconds < 10, `${seconds} s`)
})

test('links that multiply empty folders are stopped too', async t => {
  const links = { 'docs/l': '../f0' }
  for (let i = 0; i < 30; i++) for (const side of ['x', 'y']) links[`f${i}/${side}`] = `../f${i + 1}`
  const { code, log } = await publish(t, undefined, { 'portal.yaml': yaml(), 'docs/a.md': 'a', 'f30/a.txt': 'x' }, { links })
  assert.equal(code, 1)
  assert.match(log, /too many files and folders/)
})

for (const [what, rest, links, message] of [
  ['a folder outside the repository', 'docs: ../other', {}, /portal\.yaml:7: docs must be a path in the repository/],
  ['an absolute folder', 'docs: /etc', {}, /portal\.yaml:7: docs must be a path in the repository/],
  ['a folder that is a link', 'docs: linked', { linked: '/etc' }, /portal\.yaml:7: linked is a link/],
  ['a folder reached through a link', 'docs: linked/ssl', { linked: '/etc' }, /portal\.yaml:7: linked\/ssl is a link or is reached through one/],
  ['a specification that is a link', 'openapi: [a.json]', { 'a.json': '/etc/hosts' }, /portal\.yaml:7: a\.json is a link/],
  ['a folder that is not there', 'docs: missing', {}, /portal\.yaml:7: missing does not exist/],
  ['the whole repository', 'docs: .', {}, /portal\.yaml:7: \. is the whole repository/],
  ['the whole repository in other words', 'docs: ./', {}, /portal\.yaml:7: \.\/ is the whole repository/],
  ['.git', 'docs: .git', {}, /portal\.yaml:7: \.git is never published/],
  ['a folder in node_modules', 'docs: node_modules/a/docs', {}, /portal\.yaml:7: node_modules\/a\/docs is never published/],
  ['a specification in .git', 'openapi: [.git/a.json]', {}, /portal\.yaml:7: \.git\/a\.json is never published/],
  ['a specification in node_modules', 'openapi: [node_modules/a/docs/a.json]', {}, /portal\.yaml:7: node_modules\/a\/docs\/a\.json is never published/],
  ['a specification with a dot first', 'openapi: [.secrets.json]', {}, /portal\.yaml:7: \.secrets\.json is never published/],
  ['application settings as a specification', 'openapi: [api/appsettings.Production.json]', {}, /portal\.yaml:7: api\/appsettings\.Production\.json is never published/],
  ['a folder with nothing but links to elsewhere', 'docs: guide', { 'guide/a.md': '/etc/hosts' }, /portal\.yaml:7: guide has nothing to publish/],
  ['a file that is not Markdown', 'docs: data.json', {}, /portal\.yaml:7: data\.json is not a folder or a Markdown file/],
  ['a page that is a link', 'docs: page.md', { 'page.md': '/etc/hosts' }, /portal\.yaml:7: page\.md is a link/],
  ['a page reached through a link', 'docs: linked/page.md', { linked: '/etc' }, /portal\.yaml:7: linked\/page\.md is a link or is reached through one/],
  ['a page that is not there', 'docs: missing.md', {}, /portal\.yaml:7: missing\.md does not exist/],
  ['instructions for agents as a page', 'docs: AGENTS.md', {}, /portal\.yaml:7: AGENTS\.md is never published/],
  ['a page with a dot first', 'docs: .notes.md', {}, /portal\.yaml:7: \.notes\.md is never published/],
  ['a page in node_modules', 'docs: node_modules/a/docs/a.md', {}, /portal\.yaml:7: node_modules\/a\/docs\/a\.md is never published/],
  ['a specification of another type', 'openapi: [README.md]', {}, /portal\.yaml:7: README\.md must be a \.json/],
]) {
  test(`${what} is refused, and nothing is sent`, async t => {
    const { code, log, sent, server } = await publish(t, undefined, {
      'portal.yaml': yaml(rest), 'README.md': 'x', 'data.json': '{}', 'AGENTS.md': 'x', '.notes.md': 'x', '.git/a.json': '{}', '.git/a.md': 'x', '.secrets.json': '{}',
      'node_modules/a/docs/a.json': '{}', 'node_modules/a/docs/a.md': 'x', 'api/appsettings.Production.json': '{}',
    }, { links })
    assert.equal(code, 1)
    assert.match(log, message)
    assert.match(log, /^::error file=portal\.yaml,line=7::/m)
    assert.equal(sent.length + server.to('github').length, 0)
  })
}

test('leaves out names with a dot first and application settings, but not .vuepress or a docs folder with a dot first', async t => {
  const { code, log, sent } = await publish(t, undefined, {
    'portal.yaml': yaml('docs: .docs').replace(/$/, '    openapi: [.docs/api/pdf.json]\n'),
    '.docs/README.md': 'a', '.docs/api/pdf.json': '{}', '.docs/.vuepress/config.ts': 'x', '.docs/.vuepress/public/logo.png': 'x', '.docs/sub/a.yml': 'a: 1',
    '.docs/.hidden.md': 'x', '.docs/.secret/a.json': '{}', '.docs/.vuepress/.cache/a.json': '{}', '.docs/.git/a.md': 'x',
    '.docs/appsettings.json': '{}', '.docs/sub/AppSettings.Development.json': '{}', '.docs/node_modules/a.md': 'x',
  })
  assert.equal(code, 0, log)
  assert.deepEqual(unzipped(sent[0].body, t).names, ['.docs/.vuepress/config.ts', '.docs/.vuepress/public/logo.png', '.docs/README.md', '.docs/api/pdf.json', '.docs/sub/a.yml', 'portal.yaml'])
})

test('docs may be one Markdown file, and only that file is sent, also when it lies in another item\'s folder', async t => {
  const one = await publish(t, undefined, { 'portal.yaml': yaml('docs: guide/server.md'), 'guide/server.md': '# Server', 'guide/other.md': 'x' })
  assert.equal(one.code, 0, one.log)
  assert.deepEqual(unzipped(one.sent[0].body, t).names, ['guide/server.md', 'portal.yaml'])

  const second = '  - path: infrastructure/database\n    title: Database\n    summary: Shared Postgres\n    owner: core\n    docs: docs/server.md\n'
  const both = await publish(t, undefined, { 'portal.yaml': yaml() + second, 'docs/README.md': 'a', 'docs/server.md': 'b' })
  assert.equal(both.code, 0, both.log)
  assert.deepEqual(unzipped(both.sent[0].body, t).names, ['docs/README.md', 'docs/server.md', 'portal.yaml'])
})

test('an item may have a folder inside another item\'s', async t => {
  const inner = '  - { path: services/other, title: Other, summary: Another one, owner: core, docs: ./docs/other/ }\n'
  const { code, log, sent } = await publish(t, undefined, { 'portal.yaml': `${yaml()}${inner}`, 'docs/other/a.md': 'a' })
  assert.equal(code, 0, log)
  assert.deepEqual(unzipped(sent[0].body, t).names, ['docs/other/a.md', 'portal.yaml'])
})

test('portal.yaml itself may not be a link', async t => {
  const { code, log } = await publish(t, undefined, { 'other.yaml': yaml(), 'docs/a.md': 'a' }, { links: { 'portal.yaml': 'other.yaml' } })
  assert.equal(code, 1)
  assert.match(log, /must be a file, not a link/)
})

test('a refusal names each place as an annotation and fails the job', async t => {
  const errors = [{ file: 'docs/a.md', line: 12, message: 'Broken link: b.md' }, { file: 'docs/a,b.md', line: 1, message: 'x\n::set-env name=PATH::y' }]
  const { code, log } = await publish(t, () => ({ status: 400, body: { title: 'Bad', detail: 'Two problems', errors } }), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(code, 1)
  assert.match(log, /^::error file=docs\/a\.md,line=12::docs\/a\.md:12: Broken link: b\.md$/m)
  assert.match(log, /^::error file=docs\/a%2Cb\.md,line=1::/m)
  assert.doesNotMatch(log, /^::set-env/m)
  assert.match(log, /nothing changed: Two problems \(400\)/)
})

for (const status of [401, 403, 413, 422, 500]) {
  test(`${status} fails the job at once with the portal's reason`, async t => {
    const { code, log, sent } = await publish(t, () => ({ status, body: { detail: 'The reason' } }), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
    assert.equal(code, 1)
    assert.match(log, new RegExp(`^::error::.*The reason \\(${status}\\)$`, 'm'))
    assert.equal(sent.length, 1)
  })
}

test('waits as long as a busy portal asks, then publishes', async t => {
  const { code, log, sent } = await publish(t, n => (n === 0 ? { status: 429, body: {}, headers: { 'retry-after': '1' } } : LIVE), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(code, 0, log)
  assert.equal(sent.length, 2)
  assert.match(log, /Trying again in 1 seconds/)
})

test('gives up when the portal asks for a long wait', async t => {
  const { code, sent } = await publish(t, () => ({ status: 429, body: {}, headers: { 'retry-after': '3600' } }), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(code, 1)
  assert.equal(sent.length, 1)
})

test('tries again when the connection breaks', async t => {
  const { code, sent } = await publish(t, n => (n === 0 ? { drop: true } : LIVE), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(code, 0)
  assert.equal(sent.length, 2)
})

test('fails when the portal is down', async t => {
  const { code, log } = await publish(t, undefined, { 'portal.yaml': yaml(), 'docs/a.md': 'a' }, { inputs: { 'portal-url': await nobody() } })
  assert.equal(code, 1)
  assert.match(log, /^::error::Could not publish: ECONNREFUSED/m)
})

test('does not send the token on when the address redirects or is another site', async t => {
  const elsewhere = await standIn()
  t.after(() => elsewhere.close())
  const redirected = await publish(t, () => ({ status: 307, body: '', headers: { location: `${elsewhere.address}/api/publish` } }), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(redirected.code, 1)
  assert.equal(elsewhere.requests.length, 0)
  const website = await publish(t, () => ({ status: 200, body: '<html>' }), { 'portal.yaml': yaml(), 'docs/a.md': 'a' })
  assert.equal(website.code, 1)
  assert.match(website.log, /not as the portal does/)
})

test('without id-token: write it says which permission is missing', async t => {
  const { code, log, sent } = await publish(t, undefined, { 'portal.yaml': yaml(), 'docs/a.md': 'a' }, { environment: { ACTIONS_ID_TOKEN_REQUEST_URL: '', ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' } })
  assert.equal(code, 1)
  assert.match(log, /^::error::.*id-token: write/m)
  assert.equal(sent.length, 0)
})

test('an address without https is refused', async t => {
  const { code, log } = await publish(t, undefined, { 'portal.yaml': yaml(), 'docs/a.md': 'a' }, { inputs: { 'portal-url': 'http://developer.bcc.no' } })
  assert.equal(code, 1)
  assert.match(log, /must start with https/)
})

test('without portal.yaml it says what is missing', async t => {
  const { code, log } = await publish(t, undefined, { 'docs/a.md': 'a' })
  assert.equal(code, 1)
  assert.match(log, /There is no portal\.yaml/)
})

test('more files than the portal takes are refused before they are sent', async t => {
  const files = { 'portal.yaml': yaml() }
  for (let i = 0; i < 5000; i++) files[`docs/${i}.md`] = ''
  const { code, log, sent } = await publish(t, undefined, files)
  assert.equal(code, 1)
  assert.match(log, /more than 5000 files/)
  assert.equal(sent.length, 0)
})

const MB = 1024 * 1024
/** Bytes that a zip cannot make smaller. */
const noise = size => randomBytes(size)

for (const [what, files, message] of [
  ['one file over 10 MB', { 'docs/a.png': Buffer.alloc(10 * MB + 1) }, /^::error::docs\/a\.png is more than 10 MB, the most the portal takes$/m],
  ['text over 8 MB together', { 'docs/a.md': Buffer.alloc(4 * MB, 'a'), 'docs/b.JSON': Buffer.alloc(2 * MB, 'a'), 'docs/c.svg': Buffer.alloc(2 * MB, 'a') }, /^::error::The Markdown, JSON, YAML and SVG files are together more than 8 MB/m],
  ['files over 100 MB together', Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`docs/${i}.png`, Buffer.alloc(10 * MB)])), /^::error::The files are together more than 100 MB/m],
  ['a zip over 25 MB', { 'docs/a.png': noise(9 * MB), 'docs/b.png': noise(9 * MB), 'docs/c.png': noise(9 * MB) }, /^::error::The zip is 28 MB, and the portal takes at most 25 MB$/m],
]) {
  test(`${what} is refused before it is sent`, async t => {
    const { code, log, sent } = await publish(t, undefined, { 'portal.yaml': yaml(), ...files })
    assert.equal(code, 1)
    assert.match(log, message)
    assert.equal(sent.length, 0)
  })
}

test('what is just within the limits is sent', async t => {
  const { code, log } = await publish(t, undefined, { 'portal.yaml': yaml(), 'docs/a.png': noise(10 * MB), 'docs/b.png': noise(10 * MB), 'docs/a.md': Buffer.alloc(8 * MB - yaml().length, 'a') })
  assert.equal(code, 0, log)
})

const utf16 = Buffer.from('\ufeff# Språk', 'utf16le')

for (const [what, files, lines] of [
  ["a ':' in a file name", { 'docs/a: b.md': 'x' }, [/file=docs\/a%3A b\.md::docs\/a: b\.md: has ':' in its name/]],
  ['an emoji in a file name', { 'docs/🎉.md': 'x' }, [/docs\/🎉\.md: has '🎉' in its name/]],
  ['an emoji in a folder name', { 'docs/🎉/a.png': 'x' }, [/docs\/🎉\/a\.png: has '🎉' in its name/]],
  ['a control character that is not in ASCII', { 'docs/a\u0085.md': 'x' }, [/has a control character in its name/]],
  ['names that differ only in case', { 'docs/A.md': 'x', 'docs/a.md': 'x', 'docs/Å/b.png': 'x', 'docs/å/b.png': 'x' }, [/docs\/a\.md: has the same name as docs\/A\.md/, /docs\/å\/b\.png: has the same name as docs\/Å\/b\.png/]],
  ['a name written in two forms', { 'docs/\u00e5.md': 'x', 'docs/a\u030a.md': 'x' }, [/has the same name as/]],
  ['a path over 400 characters', { [`docs/${'a'.repeat(200)}/${'b'.repeat(200)}.md`]: 'x' }, [/has a path of 409 characters, and the portal takes at most 400/]],
  ['text that is not UTF-8', { 'docs/a.md': utf16, 'docs/b.json': Buffer.from('"å"', 'latin1'), 'docs/.vuepress/public/c.svg': utf16 }, [/public\/c\.svg: is not text in UTF-8/, /docs\/a\.md: is not text in UTF-8/, /docs\/b\.json: is not text in UTF-8/]],
  ['text with a NUL character', { 'docs/a.md': 'a\0b' }, [/docs\/a\.md: has a NUL character/]],
  ['a specification that is not UTF-8', { 'docs/a.md': 'x', 'api.json': utf16 }, [/api\.json: is not text in UTF-8/]],
]) {
  test(`check-only finds ${what}`, async t => {
    const rest = files['api.json'] ? 'docs: docs\n    openapi: [api.json]' : undefined
    const { code, log } = await runV2(folder(t, { 'portal.yaml': yaml(rest), ...files }), { 'check-only': 'true' })
    assert.equal(code, 1, log)
    const errors = log.split('\n').filter(line => line.startsWith('::'))
    assert.equal(errors.length, lines.length + 1, log)
    lines.forEach((line, i) => assert.match(errors[i], line))
    assert.equal(errors.at(-1), '::error::The portal does not take these files as they are, and nothing was sent')
  })
}

test('names and text the portal takes are not refused', async t => {
  const { code, log } = await publish(t, undefined, {
    'portal.yaml': yaml(), 'docs/språk ł ß 日本.md': '\ufeffspråk 🎉', 'docs/ı.md': 'x', 'docs/i.md': 'x', 'docs/a.png': utf16,
    // Not read by the portal, so what is in them does not matter to it.
    'docs/.vuepress/notes.json': utf16, 'docs/sub/.vuepress/public/a.json': utf16,
  })
  assert.equal(code, 0, log)
})

test('check-only needs no token and sends nothing', async t => {
  const right = await runV2(join(ACTION, 'tests/fixtures'), { 'check-only': 'true', directory: './repository/' })
  assert.equal(right.code, 0, right.log)
  assert.match(right.log, /portal\.yaml is right: 3 files for services\/pdf/)
  const wrong = await runV2(folder(t, { 'sub/portal.yaml': yaml('docs: missing') }), { 'check-only': 'true', directory: 'sub' })
  assert.equal(wrong.code, 1)
  assert.match(wrong.log, /^::error file=sub\/portal\.yaml,line=7::portal\.yaml:7: missing does not exist$/m)
})
