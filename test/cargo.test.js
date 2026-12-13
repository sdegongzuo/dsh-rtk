import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { apply, filterCargoTests } from '../index.js'

const fixture = name => readFileSync(new URL(`fixtures/${name}.txt`, import.meta.url), 'utf8')

async function run(stdout, { stderr = '', exitCode = 0, config, save, command = 'cargo test 2>&1', session = 'test' } = {}) {
  let hook, saved
  const store = { saveText(input) {
    saved = input.content
    return save ? save() : { locator: 'fixture.txt', retrievalHint: 'Use read' }
  } }
  await apply({
    on: (_, callback) => { hook = callback },
    get: () => store,
    logger: { info() {}, warn() {} },
  }, config).next()
  const value = { stdout: { text: stdout }, stderr: { text: stderr }, exitCode, signal: null }
  const raw = stdout + (stderr ? '[stderr]\n' + stderr : '') + (exitCode ? '[exit code: 101]' : '')
  const exec = { name: 'pwsh', arguments: Object.freeze({ command }), agent: { session: { header: { id: session } } } }
  const decision = { kind: 'accept' }
  const result = await hook(exec, { value, content: [{ type: 'text', text: raw }] }, async () => decision)
  if (result === decision) return { saved }
  assert.equal(result.value.stderr, value.stderr)
  assert.equal(result.value.exitCode, exitCode)
  assert.equal(saved, raw)
  assert.match(result.value.stdout.text, /Full output: fixture\.txt\./)
  return { saved, text: result.value.stdout.text.split('[rtk filter:')[0] }
}

for (const name of ['cold', 'ignored', 'stdout']) {
  test(`C1 C2 C4 C6: ${name} preserves every line except 69 passing names`, async () => {
    const stdout = fixture(name)
    const lines = stdout.split('\n')
    const kept = lines.filter(line => !(line.startsWith('test ') && line.trimEnd().endsWith(' ... ok')))
    assert.equal(lines.length - kept.length, 69)
    const options = name === 'stdout' ? { stderr: fixture('stderr'), command: 'cargo test' } : {}
    const { text } = await run(stdout, options)
    assert.equal(text, kept.join('\n'))
  })
}

test('C5 C6: neither filter touches failed commands', async () => {
  for (const name of ['assertion', 'type']) {
    assert.deepEqual(await run(fixture(name), { exitCode: 101, config: { maxLines: 2, spillMinBytes: 1 } }), { saved: undefined })
  }
})

test('C6: quiet and disabled Cargo filtering bypass generic elision', async () => {
  assert.equal((await run(fixture('quiet'), { config: { maxLines: 1 } })).saved, undefined)
  assert.equal((await run(fixture('cold'), { config: { semantic: false } })).saved, undefined)
  assert.equal(filterCargoTests('test a ... ok\r\nwarning: x\ntest b ... ignored\ntest c ... ok'), 'warning: x\ntest b ... ignored\n')
})

test('C2 C3: keep original on unavailable, failed or late spill', async () => {
  for (const opts of [{ session: null }, { config: { spill: false } }, { save: () => ({}) },
    { save: async () => { throw Error('offline') } }, { save: () => new Promise(() => {}) }]) {
    assert.equal((await run(fixture('cold'), opts)).text, undefined)
  }
})

test('C2 C3: small changes stay intact unless saved, even with long stderr', async () => {
  const small = 'test a ... ok\n'
  assert.equal((await run(small, { stderr: fixture('stderr'), config: { spillMinBytes: 1 } })).saved, undefined)
  const generic = 'x'.repeat(600) + '\n\n\ny'
  assert.equal((await run(generic, { command: 'echo' })).saved, undefined)
  assert.equal((await run(generic, { command: 'echo', config: { spillMinBytes: 1 } })).saved, generic)
})

test('C3: Cargo never spawns and other filters start once with a capped timeout', async t => {
  const timeouts = []
  const stub = t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    timeouts.push(options.timeout)
    callback(null, 'summary')
    return { on() {} }
  })
  syncBuiltinESMExports()
  t.after(() => {
    stub.mock.restore()
    syncBuiltinESMExports()
  })
  await run(fixture('cold'))
  await run('collected 1 item', { command: 'pytest' })
  assert.deepEqual(timeouts, [])
  for (const pipeTimeoutMs of [undefined, 2000, 90]) {
    await run('collected 20 items\n' + 'x'.repeat(1500), { command: 'pytest', config: { pipeTimeoutMs } })
  }
  assert.deepEqual(timeouts, [200, 200, 90])
})
