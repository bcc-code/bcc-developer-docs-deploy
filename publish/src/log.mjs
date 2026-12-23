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

export function print(text) {
  console.log(oneLine(text).replaceAll('##[', '## [').replace(/^::/, ': :'))
}

const escapeData = text => oneLine(text).replaceAll('%', '%25').replaceAll('##[', '## [')
const escapeProperty = text => escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C')

export const place = ({ file, line }) => (file ? `${file}${line ? `:${line}` : ''}` : '')

/** One annotation, with the place in the text too, because the log shows only the text. */
export function annotate(level, problem, directory = '') {
  const file = problem.file && `${directory}${problem.file}`
  const at = file ? ` file=${escapeProperty(file)}${problem.line ? `,line=${Number(problem.line)}` : ''}` : ''
  console.log(`::${level}${at}::${escapeData(`${problem.file ? `${place(problem)}: ` : ''}${problem.message}`)}`)
}
