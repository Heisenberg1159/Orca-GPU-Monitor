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

test('follow the focused workspace by id, never by display name', async () => {
  const workspaces = ['local','ssh:123','runtime:456'].map((hostId,i) =>
    ({id:String(i), name:'same name', hostId}))
  let workspaceId
  const api = {call: async name => name === 'workspace.readContext'
    ? {workspaceId} : {workspaces}}
  for (const i of [0,1,2,0]) {
    workspaceId = String(i)
    assert.equal(await main.workspaceHost(api), workspaces[i].hostId)
  }
  workspaceId = 'missing'
  await assert.rejects(main.workspaceHost(api), /identify/)
  workspaceId = undefined
  await assert.rejects(main.workspaceHost(api), /Select/)
})

test('SSH discovery, direct alias, and explicit per-host overrides', async () => {
  const lookup = async id => id === 'ssh:123' ? 'fdu2' : undefined
  assert.equal(await main.resolveHost('local','ssh:123=fdu2',lookup),'')
  assert.equal(await main.resolveHost('ssh:123','',lookup),'fdu2')
  assert.equal(await main.resolveHost('ssh:fdu3','',lookup),'fdu3')
  const aliases = 'ssh:123=lab\nruntime:456=me@fdu2'
  assert.equal(await main.resolveHost('ssh:123',aliases,lookup),'lab')
  assert.equal(await main.resolveHost('runtime:456',aliases,lookup),'me@fdu2')
})

test('unresolved remote or invalid override never starts a local collector', async () => {
  await assert.rejects(main.resolveHost('runtime:456','',async()=>null), /SSH aliases/)
  await assert.rejects(main.resolveHost('ssh:123','ssh:123='), /Invalid/)
  await assert.rejects(main.resolveHost('ssh:123','ssh:123=-V'), /Invalid/)
  await assert.rejects(main.resolveHost('wsl:other',''), /Unsupported/)
})
