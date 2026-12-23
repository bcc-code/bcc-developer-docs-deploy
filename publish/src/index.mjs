import { annotate } from './log.mjs'
import { mirror } from './mirror.mjs'
import { publish } from './publish.mjs'

/** Exits without waiting for a connection that is still open, but not before the whole log is written. */
async function exit(code) {
  await new Promise(done => process.stdout.write('', done))
  process.exit(code)
}

if (process.argv[2] === 'mirror') {
  await mirror()
  await exit(0)
}
try {
  await exit(await publish())
} catch (error) {
  annotate('error', { message: `Could not publish: ${error.message}` })
  await exit(1)
}
