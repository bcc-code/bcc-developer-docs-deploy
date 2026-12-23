import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { extname, join, posix, relative, sep } from 'node:path'
import { refusedNames, refusedText } from './portal-files.mjs'
import { readPortalYaml } from './portal-yaml.mjs'

const PUBLISHED = new Set(['.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.json', '.yaml', '.yml'])
const TEXT = new Set(['.md', '.json', '.yaml', '.yml', '.svg']) // What the portal counts as text.
const VUEPRESS_CONFIGURATION = /(^|\/)\.vuepress\/config\.[cm]?[jt]s$/
const FOR_AGENTS = new Set(['claude.md', 'agents.md'])
const NOT_THE_REPOSITORYS_OWN = new Set(['.git', 'node_modules'])

/** Settings, tools and credentials, which can lie in any folder. A docs folder may itself have a dot first, as `.docs`. */
const isNeverSent = name => {
  const lower = name.toLowerCase()
  return (lower.startsWith('.') && lower !== '.vuepress') || NOT_THE_REPOSITORYS_OWN.has(lower) || /^appsettings.*\.json$/.test(lower)
}

const isPublished = path =>
  !FOR_AGENTS.has(posix.basename(path).toLowerCase()) && (PUBLISHED.has(extname(path).toLowerCase()) || VUEPRESS_CONFIGURATION.test(path))

const isIn = (path, folder) => folder === '' || path === folder || path.startsWith(`${folder}/`)

const MAX_VISITED = 100_000

/**
 * Everything that is to be sent, read from one checked out repository. The zip has no links: what a link in a docs folder
 * points to is sent as files at the link's own path, when that is in the repository too. The folder around the repository
 * can hold others' files and credentials, so nothing outside it is ever read.
 */
export class Files {
  #root
  #maxFiles
  #paths = new Map() // The path in the zip, and where in the repository the file is, or its content when it is in no file.
  #visited = 0
  #folders = []
  #named = new Set() // Files that portal.yaml names one by one, and portal.yaml.
  problems = []
  warnings = []

  constructor(root, maxFiles) {
    this.#maxFiles = maxFiles
    this.#root = realpathSync(root)
  }

  get count() {
    return this.#paths.size
  }

  get hasManifest() {
    return this.#kindOf('portal.yaml') !== 'missing'
  }

  /** Adds portal.yaml and what it names. Answers its items, or nothing when the repository has no portal.yaml. */
  addManifest() {
    const kind = this.#kindOf('portal.yaml')
    if (kind === 'missing') return undefined
    if (kind !== 'file') {
      this.problems.push({ file: 'portal.yaml', message: 'must be a file, not a link or a folder' })
      return []
    }
    const text = this.#read('portal.yaml').toString('utf8')
    return this.#addItems(readPortalYaml(text), 'portal.yaml', (_, line) => ({ file: 'portal.yaml', line }))
  }

  /** The same for a portal.yaml that was written from the action's inputs, and is in the zip only. */
  addWrittenManifest(text) {
    return this.#addItems(readPortalYaml(text, { fromInputs: true }), Buffer.from(text), input => ({ input }))
  }

  #addItems({ manifest, problems }, content, at) {
    this.problems.push(...problems)
    if (!manifest) return []
    this.#paths.set('portal.yaml', content)
    this.#named.add('portal.yaml')
    for (const { docs, docsLine } of manifest.items) if (docs !== undefined) this.addDocs(docs, at('docs', docsLine))
    for (const { openapi, openapiLine } of manifest.items) for (const file of openapi) this.addFile(file, at('openapi', openapiLine))
    return manifest.items
  }

  /** The `docs` of an item: a folder, or one Markdown file. */
  addDocs(path, namedAt = {}) {
    const docs = this.#inside(path, ['folder', 'Markdown file'], namedAt)
    if (docs === undefined) return
    if (this.#kindOf(docs) === 'folder') return this.addFolder(path, namedAt)
    const name = posix.basename(docs)
    if (isNeverSent(name) || FOR_AGENTS.has(name.toLowerCase())) this.problems.push({ ...namedAt, message: `${path} is never published` })
    else this.#addNamed(docs)
  }

  addFolder(path, namedAt = {}) {
    const folder = this.#inside(path, ['folder'], namedAt)
    if (folder === undefined) return
    this.#folders.push(folder)
    if (!this.#walk(folder, folder, [folder])) this.problems.push({ ...namedAt, message: `${path} has nothing to publish` })
  }

  addFile(path, namedAt = {}) {
    const file = this.#inside(path, ['file'], namedAt)
    if (file === undefined) return
    const folder = this.#folderOf(file)
    const rest = folder === undefined ? file : file.slice(folder.length + 1)
    if (rest.split('/').some(isNeverSent)) this.problems.push({ ...namedAt, message: `${path} is never published` })
    else if (!['.json', '.yaml', '.yml'].includes(extname(file).toLowerCase())) this.problems.push({ ...namedAt, message: `${path} must be a .json, .yaml or .yml file` })
    else this.#addNamed(file)
  }

  #addNamed(file) {
    this.#paths.set(file, file)
    this.#named.add(file)
  }

  /** Whether the portal reads a file, or only takes it: in a `.vuepress` folder it reads what is in `public`, and there only at the top. */
  #isRead(path) {
    if (this.#named.has(path)) return true
    return !path.slice(this.#folderOf(path).length + 1).replace(/^\.vuepress\/public\//, '').split('/').includes('.vuepress')
  }

  /** The innermost docs folder a file is in. */
  #folderOf(file) {
    return this.#folders.filter(name => file.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0]
  }

  /** The files with their content, sorted, so the same documentation always gives the same zip. Adds a problem for each file the portal refuses. */
  read({ unpacked, text, file }) {
    let bytes = 0
    let textBytes = 0
    const paths = [...this.#paths.keys()].sort()
    this.problems.push(...refusedNames(paths))
    return paths.map(path => {
      const from = this.#paths.get(path)
      const data = Buffer.isBuffer(from) ? from : this.#read(from, size => atMost(file, size, `${path} is`))
      bytes += data.length
      atMost(unpacked, bytes, 'The files are together')
      if (TEXT.has(extname(path).toLowerCase()) && this.#isRead(path)) {
        textBytes += data.length
        atMost(text, textBytes, 'The Markdown, JSON, YAML and SVG files are together')
        const message = refusedText(data)
        if (message) this.problems.push({ file: path, message })
      }
      return { path, data }
    })
  }

  /**
   * Adds what is in the folder `real` as if it were in `folder`, and answers how many files that was. `around` has the real
   * folders this one is in, the named docs folder first.
   */
  #walk(folder, real, around) {
    let found = 0
    for (const entry of readdirSync(join(this.#root, real), { withFileTypes: true })) {
      if (++this.#visited > MAX_VISITED) throw new TooLarge('There are too many files and folders. Do links lead to the same folders again and again?')
      if (isNeverSent(entry.name)) continue
      const path = posix.join(folder, entry.name)
      if (/[\\\u0000-\u001f\u007f\ufffd]/.test(entry.name)) {
        this.warnings.push({ message: `${path} is left out because of the characters in its name` })
        continue
      }
      const target = entry.isSymbolicLink() ? this.#follow(posix.join(real, entry.name), around) : { real: posix.join(real, entry.name) }
      const kind = target.real && this.#kindOf(target.real)
      if (kind === 'folder') found += this.#walk(path, target.real, [...around, target.real])
      else if (kind === 'file' && isPublished(path)) {
        if (isPublished(target.real)) {
          this.#paths.set(path, target.real)
          found++
        } else target.refused = 'to a file that is never published'
      }
      if (target.refused) this.warnings.push({ file: path, message: `is a link and is left out, because it leads ${target.refused}` })
      if (this.count > this.#maxFiles) throw new TooLarge(`There are more than ${this.#maxFiles} files to publish, the most the portal takes`)
    }
    return found
  }

  /** Where in the repository a link ends, after every link on the way, or why it is not followed. */
  #follow(link, around) {
    let real
    try {
      real = relative(this.#root, realpathSync(join(this.#root, link))).split(sep).join('/')
    } catch {
      return { refused: 'nowhere' }
    }
    if (posix.isAbsolute(real) || real === '..' || real.startsWith('../')) return { refused: 'out of the repository' }
    if (around.some(folder => isIn(folder, real))) return { refused: 'back to a folder it is in' }
    const [named] = around
    const rest = isIn(real, named) ? real.slice(named.length + 1) : real
    if (rest.split('/').some(isNeverSent)) return { refused: 'to something that is never published' }
    return { real }
  }

  /** The path as the zip has it, when it is one of the wanted kinds and is reached without a link. */
  #inside(path, wanted, namedAt) {
    const clean = posix.normalize(path).replace(/\/+$/, '')
    const refuse = message => void this.problems.push({ ...namedAt, message: `${path} ${message}` })
    if (posix.isAbsolute(clean) || clean === '..' || clean.startsWith('../')) return refuse('is outside the repository')
    if (clean === '.') return refuse('is the whole repository. Put what is to be published in a folder of its own, and name that')
    const parts = clean.split('/')
    if (parts.some(name => NOT_THE_REPOSITORYS_OWN.has(name.toLowerCase()))) return refuse('is never published')
    for (let i = 1; i <= parts.length; i++) {
      const kind = this.#kindOf(parts.slice(0, i).join('/'))
      if (kind === 'missing') return refuse('does not exist')
      if (kind === 'link') return refuse('is a link or is reached through one. Name the real folder')
      const is = [kind, kind === 'file' && extname(clean).toLowerCase() === '.md' && 'Markdown file']
      if (!(i === parts.length ? wanted : ['folder']).some(one => is.includes(one))) return refuse(`is not a ${wanted.join(' or a ')}`)
    }
    return clean
  }

  #kindOf(path) {
    const stat = lstatSync(join(this.#root, path), { throwIfNoEntry: false })
    if (!stat) return 'missing'
    return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'other'
  }

  #read(path, checkSize = () => {}) {
    const file = openSync(join(this.#root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = fstatSync(file)
      if (!stat.isFile()) throw new Error(`${path} is not a file`)
      checkSize(stat.size)
      return readFileSync(file)
    } finally {
      closeSync(file)
    }
  }
}

export class TooLarge extends Error {}

function atMost(limit, size, what) {
  if (size > limit) throw new TooLarge(`${what} more than ${limit / 1024 / 1024} MB, the most the portal takes`)
}
