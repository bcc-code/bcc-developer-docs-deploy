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

// A whole number as the portal reads one: digits alone, without quotes, a sign, a point or an exponent.
const isWholeNumber = (node, rule) =>
  isScalar(node) && node.type === 'PLAIN' && /^[0-9]+$/.test(node.source) && node.value >= rule.minimum && node.value <= rule.maximum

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
    line = node?.range ? lineOf(node) : line

    if (rule.type === 'integer') return isWholeNumber(node, rule) ? undefined : report(line, name, `must be ${rule.description ?? 'a whole number'}`)

    const type = isMap(node) ? 'object' : isSeq(node) ? 'array' : typeof node?.value
    if (rule.type && type !== rule.type) return report(line, name, `must be ${TYPES[rule.type]}${type === 'number' || type === 'boolean' ? '; put it in quotes' : ''}`)

    if ('const' in rule && node?.value !== rule.const) report(line, name, `must be ${rule.const}`)
    if (rule.enum && !rule.enum.includes(node?.value)) report(line, name, `must be one of ${rule.enum.join(', ')}`)

    if (type === 'string') {
      const length = [...node.value].length
      if (length < rule.minLength) report(line, name, `must be at least ${rule.minLength} characters`)
      if (length > rule.maxLength) report(line, name, `must be at most ${rule.maxLength} characters, and is ${length}`)
      if (rule.pattern && !new RegExp(rule.pattern, 'u').test(node.value)) report(line, name, `must be ${rule.description ?? `text that matches ${rule.pattern}`}`)
    }

    if (name === 'owner' && node?.value === NO_OWNER_YET) report(line, name, `is still ${NO_OWNER_YET}. Put the team's name there, as in org-bcc-it-<team>`)

    if (type === 'array') {
      if (node.items.length < rule.minItems) report(line, name, `must have at least ${rule.minItems} entry`)
      if (node.items.length > rule.maxItems) return report(line, name, `has ${node.items.length} entries. The most is ${rule.maxItems}`)
      const seen = new Set()
      for (const item of node.items) {
        if (rule.uniqueItems && isScalar(item)) {
          if (seen.has(item.value)) report(lineOf(item), name, `has ${item.value} twice`)
          seen.add(item.value)
        }
        if (rule.items) check(item, rule.items, name === 'items' ? 'an item' : name, line)
      }
    }

    if (type === 'object') {
      const keys = new Map(node.items.map(pair => [String(pair.key?.value ?? pair.key), pair]))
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
    const lines = key => lineOf(item.items.find(pair => pair.key.value === key)?.key ?? item)
    const { path, docs, openapi = [] } = item.toJS(document)
    return { path, docs, openapi, line: lines('path'), docsLine: lines('docs'), openapiLine: lines('openapi') }
  })
  const used = new Map()
  const once = (name, value, line) => {
    const key = `${name} ${value}`
    if (used.has(key)) report(line, name, `${value} is used by another item, on line ${used.get(key)}`)
    else used.set(key, line)
  }
  for (const { path, line, docs, docsLine } of items) {
    once('path', path, line)
    if (docs !== undefined) once('docs', posix.normalize(docs).replace(/\/+$/, ''), docsLine)
  }
  return problems.length ? { problems } : { manifest: { items }, problems }
}
