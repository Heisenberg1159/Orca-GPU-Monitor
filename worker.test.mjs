import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as main from './worker.mjs'

test('local and remote collectors have fixed arguments', () => {
  assert.equal(main.command('')[0], 'python3')
  const [bin, args] = main.command('me@gpu-box')
  assert.equal(bin, 'ssh')
  assert.equal(args.at(-2), 'me@gpu-box')
  for (const bad of ['-V', 'host;id', 'abc def', 'x@-x'])
    assert.throws(() => main.command(bad))
})

test('reject invalid hosts before launching a collector', async () => {
  let sample
  main.default({
    settings: { get: () => '-V' },
    panels: { handle(name, fn) { assert.equal(name, 'gpu.snapshot'); sample = fn } }
  })
  assert.match((await sample()).error, /Invalid SSH host/)
})
