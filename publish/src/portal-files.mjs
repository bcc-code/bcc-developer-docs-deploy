import { isUtf8 } from 'node:buffer'

// What the portal refuses in the zip because of a file's name or its text. The rules are those of SourceArchive.cs in
// bcc-platform-portal, so that a pull request hears about them too.

const LONGEST_PATH = 400

// Control characters, and those that take two UTF-16 units, as emoji do.
const NOT_IN_A_NAME = /[\p{Cc}\p{Cs}\u{10000}-\u{10ffff}\\:\ufffd]/u

/** Why the portal refuses files with these names: `{ file, message }` for each. */
export function refusedNames(paths) {
  const problems = []
  const known = new Map()
  for (const file of paths) {
    const [character] = file.match(NOT_IN_A_NAME) ?? []
    if (character) problems.push({ file, message: `has ${/\p{Cc}/u.test(character) ? 'a control character' : `'${character}'`} in its name. The portal takes no ':', emoji or control characters there` })
    if (file.length > LONGEST_PATH) problems.push({ file, message: `has a path of ${file.length} characters, and the portal takes at most ${LONGEST_PATH}` })
    const name = asOneName(file)
    if (known.has(name)) problems.push({ file, message: `has the same name as ${known.get(name)} to the portal, which does not tell upper from lower case. Rename one of them` })
    else known.set(name, file)
  }
  return problems
}

/** As .NET compares without case: one character at a time, and without these two, whose capitals are I and S. */
function asOneName(path) {
  return path.normalize('NFC').replace(/[^ıſ]/gu, character => {
    const upper = character.toUpperCase()
    return upper.length === character.length ? upper : character
  })
}

/** Why the portal refuses this text, or nothing. */
export function refusedText(data) {
  if (!isUtf8(data)) return 'is not text in UTF-8. Save it as UTF-8'
  return data.includes(0) ? 'has a NUL character in it, so the portal does not take it as text. Save it as UTF-8' : undefined
}
