import { posix } from 'node:path'
import { LineCounter, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'
import schema from '../portal.schema.json' with { type: 'json' }

// The portal checks portal.yaml again when it is published. This is the same check for a pull request, against a copy of
// the portal's schema (plan/contracts/portal.schema.json in bcc-platform-portal). It reads the keywords that schema uses,
// and refuses a schema with others, so a newer copy cannot be checked by half.

const KNOWN = new Set([
  '$schema', '$defs', '$ref', 'title', 'description', 'default', 'type', 'const', 'enum', 'pattern', 'minLength', 'maxLength',
  'maxItems', 'required', 'properties', 'additionalProperties', 'items', 'minItems', 'uniqueItems', 'minimum', 'maximum',
])

const MAX_LENGTH = 200_000

// What stands for the owner in a portal.yaml that was proposed to a repository. It looks like a team's name.
const NO_OWNER_YET = 'to-be-confirmed'

const TYPES = { object: 'a group of fields', array: 'a list', string: 'text' }

// The portal reads a value by how it is written and pays no attention to a tag (ManifestSchema.cs), so this does too:
// `!!str 123` is a number there, and `!!str 857` is one as a product number. A value's text is `source`, not `value`,
// which a tag changes.
const NULL = /^(|~|null|Null|NULL)$/
const BOOLEAN = /^(true|True|TRUE|false|False|FALSE)$/
const NUMBER = /^(0x[0-9a-fA-F]+|0o[0-7]+|[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?|[-+]?\.(inf|Inf|INF)|\.(nan|NaN|NAN))$/

const typeOf = node => {
  if (isMap(node)) return 'object'
  if (isSeq(node)) return 'array'
  if (!node) return 'null'
  if (node.type !== 'PLAIN') return 'string'
  if (NULL.test(node.source)) return 'null'
  if (BOOLEAN.test(node.source)) return 'boolean'
  return NUMBER.test(node.source) ? 'number' : 'string'
}

const textOf = node => (isScalar(node) ? node.source : undefined)

// A whole number as the portal reads one: digits alone, without quotes, a sign, a point or an exponent.
const isWholeNumber = (node, rule) =>
  typeOf(node) === 'number' && /^[0-9]+$/.test(node.source) && Number(node.source) >= rule.minimum && Number(node.source) <= rule.maximum

// What takes no place on a page: the portal's Invisible.cs. A line break and a tab are allowed, and so are the joiner and
// the selectors where they make an emoji.
const UNSEEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\u180b-\u180f\ufe00-\ufe0f\u2065\ufff0-\ufff8\u{e0000}-\u{e0fff}]/u
const SYMBOL = /\p{So}/u
const isEmoji = character => character === '\ufe0f' || /[\u{1f3fb}-\u{1f3ff}]|\p{So}/u.test(character)

function isPartOfEmoji(before, character, next) {
  if (character === '\u200d') return isEmoji(before) && isEmoji(next)
  if (character !== '\ufe0e' && character !== '\ufe0f') return false
  if (/^[#*0-9]$/.test(before)) return next === '\u20e3'
  return /[\u203c\u2049\u2139\u2194\u25fb-\u25fe\u2934\u2935\u3030\u303d]/.test(before) || SYMBOL.test(before)
}

const holdsUnseen = text =>
  [...text].some((character, i, all) => UNSEEN.test(character) && !isPartOfEmoji(all[i - 1] ?? '', character, all[i + 1] ?? ''))

// The name the portal makes of a specification's file, for its address (DocumentationAddress.cs). The schema allows only
// ASCII in a path.
const addressPart = file => posix.basename(file).replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9._]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')

/**
 * Answers `{ manifest, problems }`; `manifest` only when there is no problem. A problem in a portal.yaml that was written
 * from the action's inputs names the input, because its lines are in no file.
 */
export function readPortalYaml(text, { fromInputs = false } = {}) {
  const problems = []
  const report = (line, name, message) => problems.push(fromInputs ? { input: name, message } : { file: 'portal.yaml', line, message: name ? `${name} ${message}` : message })
  if (text.length > MAX_LENGTH) {
    report(1, undefined, fromInputs ? `The inputs are together larger than ${MAX_LENGTH} characters` : `is larger than ${MAX_LENGTH} characters`)
    return { problems }
  }
  const lineCounter = new LineCounter()
  const document = parseDocument(text, { lineCounter })
  const lineAt = offset => lineCounter.linePos(offset ?? 0).line || 1
  const lineOf = node => lineAt(node?.range?.[0])

  for (const error of document.errors) report(lineAt(error.pos[0]), undefined, error.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, ''))
  if (problems.length) return { problems }
  if (!document.contents) {
    report(1, undefined, 'is empty')
    return { problems }
  }

  const anchored = node => {
    report(lineOf(node), undefined, 'anchors and aliases (& and *) are not supported; write the value out')
    return visit.BREAK
  }
  visit(document, { Alias: (_, node) => anchored(node), Value: (_, node) => (node.anchor ? anchored(node) : undefined) })
  if (problems.length) return { problems }

  function check(node, rule, name, line) {
    for (const keyword of Object.keys(rule)) if (!KNOWN.has(keyword)) throw new Error(`The schema uses ${keyword}, which this action does not check`)
    if (rule.$ref) return check(node, rule.$ref.slice(2).split('/').reduce((at, key) => at[key], schema), name, line)
    const type = typeOf(node)
    // An empty value's place is on the line after it, so the line of its name is kept.
    if (node?.range && type !== 'null') line = lineOf(node)
    if (rule.type === 'integer') return isWholeNumber(node, rule) ? undefined : report(line, name, `must be ${rule.description ?? 'a whole number'}`)
    if (type === 'null') return report(line, name, 'is empty. Write a value or remove the line')
    const text = textOf(node)

    if (rule.type && type !== rule.type) return report(line, name, `must be ${TYPES[rule.type]}${type === 'number' || type === 'boolean' ? '; put it in quotes' : ''}`)

    if ('const' in rule && !(type === 'number' && text === String(rule.const))) report(line, name, `must be ${rule.const}`)
    if (rule.enum && !(type === 'string' && rule.enum.includes(text))) report(line, name, `must be one of ${rule.enum.join(', ')}`)

    if (rule.type === 'string') {
      if (holdsUnseen(text)) return report(line, name, 'holds a character that nobody can see, such as a control character or one without width. Write the text again without it')
      const length = [...text].length
      if (length < rule.minLength) report(line, name, `must be at least ${rule.minLength} characters`)
      if (length > rule.maxLength) report(line, name, `must be at most ${rule.maxLength} characters, and is ${length}`)
      if (rule.pattern && !new RegExp(rule.pattern, 'u').test(text)) report(line, name, `must be ${rule.description ?? `text that matches ${rule.pattern}`}`)
    }

    if (name === 'owner' && text === NO_OWNER_YET) report(line, name, `is still ${NO_OWNER_YET}. Put the team's name there, as in org-bcc-it-<team>`)

    if (type === 'array') {
      if (node.items.length < rule.minItems) report(line, name, `must have at least ${rule.minItems} entry`)
      if (node.items.length > rule.maxItems) return report(line, name, `has ${node.items.length} entries. The most is ${rule.maxItems}`)
      const seen = new Set()
      for (const item of node.items) {
        if (typeOf(item) === 'null') {
          report(item?.range ? lineOf(item) : line, name, 'has an empty entry. Write a value or remove the line')
          continue
        }
        if (rule.uniqueItems && isScalar(item)) {
          if (seen.has(item.source)) report(lineOf(item), name, `has ${item.source} twice`)
          seen.add(item.source)
        }
        if (rule.items) check(item, rule.items, name === 'items' ? 'an item' : name, line)
      }
    }

    if (type === 'object') {
      const keys = new Map(node.items.map(pair => [textOf(pair.key) ?? String(pair.key), pair]))
      for (const key of rule.required ?? []) if (!keys.has(key)) report(line, ...(fromInputs ? [key, 'is missing'] : [name, `must have ${key}`]))
      for (const [key, pair] of keys) {
        const known = rule.properties && Object.hasOwn(rule.properties, key)
        if (known) check(pair.value, rule.properties[key], key, lineOf(pair.key))
        else if (rule.additionalProperties === false) report(lineOf(pair.key), name, `cannot have ${key}; it can have ${Object.keys(rule.properties).join(', ')}`)
      }
    }
  }
  check(document.contents, schema, 'portal.yaml', 1)
  if (problems.length) return { problems }

  const items = document.get('items').items.map(item => {
    const pair = key => item.items.find(pair => textOf(pair.key) === key)
    const lines = key => lineOf(pair(key)?.key ?? item)
    return {
      path: textOf(pair('path').value),
      docs: textOf(pair('docs')?.value),
      openapi: pair('openapi')?.value.items.map(textOf) ?? [],
      line: lines('path'),
      docsLine: lines('docs'),
      openapiLine: lines('openapi'),
    }
  })
  const used = new Map()
  const once = (name, value, line) => {
    const key = `${name} ${value}`
    if (used.has(key)) report(line, name, `${value} is used by another item, on line ${used.get(key)}`)
    else used.set(key, line)
  }
  for (const { path, line, docs, docsLine, openapi, openapiLine } of items) {
    once('path', path, line)
    if (docs !== undefined) once('docs', posix.normalize(docs).replace(/\/+$/, ''), docsLine)
    const addresses = new Map()
    for (const file of new Set(openapi.map(file => posix.normalize(file)))) {
      const part = addressPart(file)
      if (!part) report(openapiLine, 'openapi', `has ${file}, whose name needs a letter from a to z or a digit, to make an address of`)
      else if (addresses.has(part)) report(openapiLine, 'openapi', `has ${addresses.get(part)} and ${file}, which would both have the address ${path}/api/${part}, made of the file's name. Rename one of them`)
      else addresses.set(part, file)
    }
  }
  return problems.length ? { problems } : { manifest: { items }, problems }
}
