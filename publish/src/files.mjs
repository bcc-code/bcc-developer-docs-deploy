import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { extname, join, posix } from 'node:path'
import { readPortalYaml } from './portal-yaml.mjs'

const PUBLISHED = new Set(['.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.json', '.yaml', '.yml'])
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

/** Everything that is to be sent, read from one checked out repository. A link is never followed and never sent. */
export class Files {
  #root
  #paths = new Set()
  #folders = []
  problems = []
  warnings = []

  constructor(root) {
    this.#root = realpathSync(root)
  }

  get count() {
    return this.#paths.size
  }

  /** Adds portal.yaml and what it names. Answers its items, or nothing when the repository has no portal.yaml. */
  addManifest() {
    const kind = this.#kindOf('portal.yaml')
    if (kind === 'missing') return undefined
    if (kind !== 'file') {
      this.problems.push({ file: 'portal.yaml', message: 'must be a file, not a link or a folder' })
      return []
    }
    const { manifest, problems } = readPortalYaml(this.#read('portal.yaml').toString('utf8'))
    this.problems.push(...problems)
    if (!manifest) return []
    this.#paths.add('portal.yaml')
    const at = line => ({ file: 'portal.yaml', line })
    for (const { docs, docsLine } of manifest.items) if (docs !== undefined) this.addFolder(docs, at(docsLine))
    for (const { openapi, openapiLine } of manifest.items) for (const file of openapi) this.addFile(file, at(openapiLine))
    return manifest.items
  }

  addFolder(path, namedAt = {}) {
    const folder = this.#inside(path, 'folder', namedAt)
    if (folder === undefined) return
    this.#folders.push(folder)
    if (!this.#walk(folder)) this.problems.push({ ...namedAt, message: `${path} has nothing to publish` })
  }

  addFile(path, namedAt = {}) {
    const file = this.#inside(path, 'file', namedAt)
    if (file === undefined) return
    const [folder] = this.#folders.filter(name => file.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)
    const rest = folder === undefined ? file : file.slice(folder.length + 1)
    if (rest.split('/').some(isNeverSent)) this.problems.push({ ...namedAt, message: `${path} is never published` })
    else if (!['.json', '.yaml', '.yml'].includes(extname(file).toLowerCase())) this.problems.push({ ...namedAt, message: `${path} must be a .json, .yaml or .yml file` })
    else this.#paths.add(file)
  }

  /** The files with their content, sorted, so the same documentation always gives the same zip. */
  read(maxFiles, maxBytes) {
    if (this.count > maxFiles) throw new TooLarge(`There are ${this.count} files to publish, and the portal takes at most ${maxFiles}`)
    let bytes = 0
    return [...this.#paths].sort().map(path => {
      const data = this.#read(path)
      bytes += data.length
      if (bytes > maxBytes) throw new TooLarge(`The files are together more than ${maxBytes / 1024 / 1024} MB, the most the portal takes`)
      return { path, data }
    })
  }

  /** Adds what is in the folder, and answers how many files that was. */
  #walk(folder) {
    let found = 0
    for (const entry of readdirSync(join(this.#root, folder), { withFileTypes: true })) {
      const path = posix.join(folder, entry.name)
      if (isNeverSent(entry.name)) continue
      if (/[\\\u0000-\u001f\u007f]/.test(entry.name)) this.warnings.push({ message: `${path} is left out because of the characters in its name` })
      else if (entry.isSymbolicLink()) this.warnings.push({ file: path, message: 'is a link and is left out. To publish what it points to, name that folder in portal.yaml' })
      else if (entry.isDirectory()) found += this.#walk(path)
      else if (entry.isFile() && isPublished(path)) {
        this.#paths.add(path)
        found++
      }
    }
    return found
  }

  /** The path as the zip has it, when it is what it should be and is reached without a link. */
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
      if (kind !== (i === parts.length ? wanted : 'folder')) return refuse(`is not a ${wanted}`)
    }
    return clean
  }

  #kindOf(path) {
    const stat = lstatSync(join(this.#root, path), { throwIfNoEntry: false })
    if (!stat) return 'missing'
    return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'other'
  }

  #read(path) {
    const file = openSync(join(this.#root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!fstatSync(file).isFile()) throw new Error(`${path} is not a file`)
      return readFileSync(file)
    } finally {
      closeSync(file)
    }
  }
}

export class TooLarge extends Error {}
