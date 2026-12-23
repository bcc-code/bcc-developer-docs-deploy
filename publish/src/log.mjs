// What this action prints comes partly from file names and from the portal's answer. A line must not be able to give
// the runner a command (`::add-path::`, `##[command]`), and no token may end up in the log.

const secrets = new Set()

export function hide(secret) {
  if (secret) secrets.add(secret)
}

function redact(text) {
  let result = String(text)
  for (const secret of secrets) result = result.replaceAll(secret, '***')
  return result
}

const oneLine = text => redact(text).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').trim()
const withoutOldCommand = text => text.replaceAll('##[', '## [')
const harmless = text => withoutOldCommand(oneLine(text)).replace(/^::/, ': :')

export function print(text) {
  console.log(harmless(text))
}

/** YAML, with its lines and their indentation. */
export function printYaml(text) {
  for (const line of text.trimEnd().split('\n')) console.log(`  ${line.match(/^ */)[0]}${harmless(line)}`)
}

const escapeData = text => withoutOldCommand(oneLine(text).replaceAll('%', '%25'))
const escapeProperty = text => escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C')

export const place = ({ file, line, input }) => (input ? `Input ${input}` : file ? `${file}${line ? `:${line}` : ''}` : '')

/** One annotation, with the place in the text too, because the log shows only the text. */
export function annotate(level, problem, directory = '') {
  const file = problem.file && `${directory}${problem.file}`
  const at = file ? ` file=${escapeProperty(file)}${problem.line ? `,line=${Number(problem.line)}` : ''}` : ''
  console.log(`::${level}${at}::${escapeData(`${place(problem) && `${place(problem)}: `}${problem.message}`)}`)
}
