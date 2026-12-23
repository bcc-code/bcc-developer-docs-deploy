import { annotate } from './log.mjs'
import { mirror } from './mirror.mjs'
import { publish } from './publish.mjs'

if (process.argv[2] === 'mirror') {
  await mirror()
  process.exit(0) // Not waiting for a connection that is still open.
}
try {
  process.exit(await publish())
} catch (error) {
  annotate('error', { message: `Could not publish: ${error.message}` })
  process.exit(1)
}
