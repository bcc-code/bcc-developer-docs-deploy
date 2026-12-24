import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { PAT } from './stand-in.mjs'

export const ACTION = dirname(dirname(fileURLToPath(import.meta.url)))
const BUNDLE = join(ACTION, 'publish/dist/index.mjs')

export function folder(t, files = {}, links = {}) {
  const path = mkdtempSync(join(tmpdir(), 'publish-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true })
    writeFileSync(join(path, name), content)
  }
  for (const [name, target] of Object.entries(links)) {
    mkdirSync(dirname(join(path, name)), { recursive: true })
    symlinkSync(target, join(path, name))
  }
  return path
}

function run(command, args, options) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''
    child.stdout.on('data', data => (log += data))
    child.stderr.on('data', data => (log += data))
    child.on('error', reject)
    child.on('close', code => resolve({ code, log, seconds: (Date.now() - started) / 1000 }))
  })
}

/** v2, started the way the runner starts it: inputs in the environment and nothing else. */
export function runV2(workspace, inputs = {}, environment = {}) {
  const env = { PATH: process.env.PATH, GITHUB_WORKSPACE: workspace, ...environment }
  for (const [name, value] of Object.entries(inputs)) env[`INPUT_${name.toUpperCase()}`] = value
  return run(process.execPath, [BUNDLE], { cwd: workspace, env })
}

/** The files in a zip with how each is stored, read with another program than the one that wrote it. */
export function unzipped(body, t) {
  const path = join(folder(t), 'sent.zip')
  writeFileSync(path, body)
  const test = spawnSync('unzip', ['-tq', path], { encoding: 'utf8' })
  if (test.status !== 0) throw new Error(test.stdout + test.stderr)
  const names = spawnSync('unzip', ['-Z1', path], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
  const kinds = spawnSync('unzip', ['-Zs', path], { encoding: 'utf8' }).stdout.split('\n').filter(line => /^[-dl?][-r]/.test(line)).map(line => line[0])
  return { names, kinds, read: name => spawnSync('unzip', ['-p', path, name], { encoding: 'utf8' }).stdout }
}

const OLD_PORTALS = /https:\/\/(new\.)?developer(\.sandbox)?\.bcc\.no/

/**
 * v1, step by step from action.yml as it is. The steps that use another action are replaced by what that action would
 * leave behind, curl reaches the stand-in in the place of the old portal, and pnpm makes a site of one page.
 */
export async function runV1(t, source, { inputs = {}, environment = {}, oldPortal, step: change = () => ({}), shims = {} }) {
  const action = parse(readFileSync(join(ACTION, 'action.yml'), 'utf8'))
  // portal-url is empty unless a test gives one: a default in action.yml would send the tests to the real portal.
  const values = { ...Object.fromEntries(Object.entries(action.inputs).map(([name, { default: value = '' }]) => [name, String(value)])), title: 'Title', description: 'Description', pat: PAT, 'portal-url': '', ...inputs }
  const workspace = folder(t)
  const bin = folder(t, {
    curl: `#!/bin/bash\nfor i in "$@"; do i="\${i/#https:\\/\\/developer.sandbox.bcc.no/${oldPortal}}"; a+=("\${i/#https:\\/\\/developer.bcc.no/${oldPortal}}"); done\n[[ " \${a[*]} " =~ ${OLD_PORTALS.source} ]] && { echo "a real address: \${a[*]}" >&2; exit 99; }\nexec /usr/bin/curl --noproxy '*' "\${a[@]}"\n`,
    pnpm: '#!/bin/bash\n[ "$1" = run ] && mkdir -p docs/.vuepress/dist && echo site > docs/.vuepress/dist/index.html\nexit 0\n',
    ...shims,
  })
  for (const name of ['curl', 'pnpm', ...Object.keys(shims)]) chmodSync(join(bin, name), 0o755)

  const outputs = {}
  const conditions = {
    "hashFiles('vuepress/pnpm-lock.yaml') != ''": () => true,
    "inputs.portal-url != '' && steps.set-domain.outputs.domain == 'https://developer.bcc.no'": () => values['portal-url'] !== '' && outputs['set-domain'].domain === 'https://developer.bcc.no',
  }
  const expression = text => text.replaceAll(/\$\{\{\s*(.*?)\s*\}\}/g, (_, code) => {
    const [, name] = code.match(/^inputs\.([\w-]+)$/) ?? []
    if (name) return values[name]
    const [, id, output] = code.match(/^steps\.([\w-]+)\.outputs\.(\w+)$/) ?? []
    if (id) return outputs[id][output]
    if (code.startsWith('inputs.debug-build == true')) return ''
    throw new Error(`The test does not know ${code}`)
  })

  const results = []
  const masked = [values.pat]
  const shown = []
  const show = line => shown.push(masked.reduce((text, secret) => text.replaceAll(secret, '***'), line))
  for (const step of action.runs.steps) {
    if (step.if && !conditions[step.if]()) continue
    if (step.uses?.startsWith('actions/checkout@')) {
      if (step.with.path === 'source') cpSync(source, join(workspace, 'source'), { recursive: true, verbatimSymlinks: true })
      else for (const [name, text] of [['vuepress/pnpm-lock.yaml', ''], ['vuepress/docs/index.md', '']]) {
        mkdirSync(dirname(join(workspace, name)), { recursive: true })
        writeFileSync(join(workspace, name), text)
      }
      continue
    }
    if (step.uses?.startsWith('pnpm/action-setup@')) continue
    const files = folder(t, { output: '', script: expression(step.run) })
    const result = await run('bash', ['--noprofile', '--norc', '-eo', 'pipefail', join(files, 'script')], {
      cwd: workspace,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_ACTION_PATH: ACTION,
        GITHUB_OUTPUT: join(files, 'output'),
        ...environment,
        ...Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, expression(value)])),
        ...change(step),
      },
    })
    results.push({ name: step.name, ...result })
    // What the runner shows: the step's own environment, then its lines, with every value masked so far as ***.
    for (const [name, value] of Object.entries(step.env ?? {})) show(`  ${name}: ${expression(value)}`)
    for (const line of result.log.split('\n')) {
      if (line.startsWith('::add-mask::')) masked.push(line.slice('::add-mask::'.length))
      else show(line)
    }
    if (step.id) outputs[step.id] = Object.fromEntries(readFileSync(join(files, 'output'), 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s)))
    if (result.code !== 0 && !step['continue-on-error']) break
  }
  const last = results.at(-1)
  return { workspace, results, last, passed: last.code === 0, log: results.map(({ log }) => log).join(''), shown: shown.join('\n') }
}
