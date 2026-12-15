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

function focused(workspaceId, workspaces=[]) {
  return main.workspaceHost({call: async method =>
    method==='workspace.readContext' ? {workspaceId} : {workspaces}})
}

test('host-qualified and encoded Orca identities work without a list entry', async () => {
  assert.equal(await focused('identity:wt2:ssh%3Afdu2:instance'), 'ssh:fdu2')
  assert.equal(await focused('wt2:runtime%3Aserver:instance'), 'runtime:server')
  assert.equal(await focused('worktree:ssh:fdu2|repo::/workspace'), 'ssh:fdu2')
  assert.equal(await focused('identity:wt2:local:instance'), 'local')
})

test('legacy project paths match only an unambiguous project and path', async () => {
  const row = {id:'identity:wt2:ssh%3Afdu2:x',projectId:'proj',path:'/home/project'}
  assert.equal(await focused('proj::/home/project',[row]),'ssh:fdu2')
  assert.equal(await focused('worktree:proj::C:\\code',[{...row,path:'c:/code',hostId:'local'}]),'local')
  await assert.rejects(focused('other::/home/project',[row]),/identify/)
  await assert.rejects(focused('proj::/home/project',[row,{...row,hostId:'local'}]),/Multiple/)
})

test('same names require a matching terminal handle', async () => {
  const api = {
    has: name => name === 'terminal.list',
    call: async (name, args) => ({
      'workspace.readContext': {workspaceId:'legacy',displayName:'repo',terminals:[{id:'B'}]},
      'workspace.list': {workspaces:[{name:'repo',id:'A',hostId:'local'},{name:'repo',id:'B',hostId:'ssh:fdu2'}]},
      'terminal.list': {terminals:[{id:args.workspaceId}]}
    })[name]
  }
  assert.equal(await main.workspaceHost(api),'ssh:fdu2')
})

test('Orca CLI raw ids are scoped by target kind, including same-name hosts', async () => {
  const id = 'ssh-1234567890123-abc123'
  const rows = [{kind:'environment',id:'server',name:'FDU2'},
    {kind:'ssh',id,name:'FDU2'}, {kind:'environment',id,name:'other'}]
  assert.equal(main.hostName('ssh:'+id, rows),'FDU2')
  assert.equal(main.hostName('runtime:'+id, rows),'other')
  assert.equal(main.hostName('runtime:server', rows),'FDU2')
  assert.equal(main.hostName('ssh:server', rows),undefined)
  await assert.rejects(main.resolveHost('ssh:'+id,'',async()=>null), /SSH aliases/)
})

test('missing worktree host resolves through the exact project without CLI or cwd', async () => {
  const row = {id:'repo::/path',projectId:'repo',hostId:null,kind:'worktree'}
  for (const workspaces of [[row],[]]) {
    const api={has: name => name==='project.list',call: async name=>({
      'workspace.readContext':{workspaceId:row.id},
      'workspace.list':{workspaces},
      'project.list':{projects:[{id:'other',hostId:'local'},{id:'repo',hostId:'ssh:lab'}]}
    })[name]}
    assert.equal(await main.workspaceHost(api),'ssh:lab')
  }
})

test('workspace mapping applies only to that focused ID, without CLI access', async () => {
  const api={call: async name => {
    assert.equal(name,'workspace.readContext')
    return {workspaceId:'opaque'}
  }}
  const key=main.workspaceAlias('opaque')
  const aliases=key+'=lab'
  assert.equal(await main.workspaceHost(api,aliases),key)
  assert.equal(await main.resolveHost(key,aliases),'lab')
  assert.notEqual(key,main.workspaceAlias('another'))
})

test('Windows picks the bundled CLI, never the desktop Orca.exe', () => {
  const dir = 'C:\\Program Files\\Orca'
  const exe = dir+'\\Orca.exe'
  const cli = dir+'\\resources\\bin\\orca.exe'
  const proc = {execPath:exe,env:{}}
  assert.equal(main.windowsCLI(proc, path=>[exe,cli].includes(path)),cli)
  assert.throws(()=>main.windowsCLI(proc, path=>path===exe),/not found/)
  proc.execPath='D:\\Node\\node.exe'
  proc.env.Path=dir+';'+dir+'\\resources\\bin'
  assert.equal(main.windowsCLI(proc, path=>[exe,cli].includes(path)),cli)
})

test('CLI receives separate arguments without Electron mode and errors stay short', async () => {
  const proc = {platform:'linux',env:{ELECTRON_RUN_AS_NODE:'1'}}
  await main.desktopQuery(proc,async (exe,args,opts)=>{
    assert.equal(exe,'orca')
    assert.deepEqual(args,['host','list','--json'])
    assert.equal(opts.env.ELECTRON_RUN_AS_NODE,undefined)
    return {stdout:'{"result":{}}'}
  })
  await assert.rejects(main.desktopQuery(proc,async()=>{
    throw Object.assign(new Error('sensitive stack trace'),{code:1})
  }),{message:'Orca CLI host list failed (1).'})
})

test('missing metadata does not resolve by shell directory or leak a private path',async()=>{
  const id='repo::/private/location'
  await assert.rejects(focused(id),{message:'Cannot identify host. Set SSH aliases: '+main.workspaceAlias(id)+'=your-alias'})
})

test('CLI errors keep structured error codes without paths or stacks',async()=>{
  await assert.rejects(main.desktopQuery({platform:'linux',env:{}},async()=>{
    throw Object.assign(new Error('private path'),{code:1,stdout:JSON.stringify({error:{code:'selector_not_found'}})})
  }),{message:'Orca CLI host list failed (selector_not_found).'})
})
