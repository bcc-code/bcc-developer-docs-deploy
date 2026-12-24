import { Document, visit } from 'yaml'

// A repository with one item can give the values of its portal.yaml as inputs of the action. The names are the same.

const TEXTS = ['path', 'title', 'summary', 'owner', 'group', 'status', 'visibility', 'docs']
const NUMBERS = ['product-number']
const LISTS = ['openapi', 'telemetry', 'uses']

/** The inputs that have a value, by their name. A list has one value per line. */
export function readInputs(input) {
  const values = {}
  for (const name of TEXTS) if (input(name)) values[name] = input(name)
  // Written without quotes, as the portal wants a number. What is not digits stays text, and the check refuses it.
  for (const name of NUMBERS) if (input(name)) values[name] = /^[0-9]+$/.test(input(name)) ? Number(input(name)) : input(name)
  for (const name of LISTS) {
    const lines = input(name).split(/[\r\n]+/).map(line => line.trim()).filter(Boolean)
    if (lines.length) values[name] = lines
  }
  return values
}

// Characters that are not seen, or that some YAML readers take as a line break and others as text.
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]/u

/** The portal.yaml with these values as its one item. Every value stays one value, whatever is in it. */
export function writePortalYaml(values) {
  const document = new Document({ version: 1, items: [values] })
  visit(document, {
    Scalar(_, node) {
      if (typeof node.value === 'string' && UNSEEN.test(node.value)) node.type = 'QUOTE_DOUBLE'
    },
  })
  // On one line, with the line breaks in a value as \n. The other unseen characters are in quotes now, and are escaped too.
  const text = document.toString({ lineWidth: 0, doubleQuotedAsJSON: true })
  return text.replace(new RegExp(`(?!\\n)${UNSEEN.source}`, 'gu'), character => {
    const code = character.codePointAt(0).toString(16)
    return code.length > 4 ? `\\U${code.padStart(8, '0')}` : `\\u${code.padStart(4, '0')}`
  })
}

const ITEM = [
  'path: services/pdf        # services, libraries or infrastructure and a name, or applications/<area>/<name>',
  'title: PDF',
  'summary: PDF from HTML    # at most 60 characters',
  'owner: core               # the team, as in org-bcc-it-<team>',
  'docs: docs                # the folder with Markdown',
]

/** The smallest example of each way to say what is published. */
export const EXAMPLES = [
  ['Either give the values as inputs of the step in the workflow:', ['- uses: bcc-code/bcc-developer-docs-deploy/publish@v2', '  with:', ...ITEM.map(line => `    ${line}`)].join('\n')],
  ['Or put them in a portal.yaml in the root of the repository:', ['version: 1', 'items:', ...ITEM.map((line, i) => `  ${i ? ' ' : '-'} ${line}`)].join('\n')],
]
