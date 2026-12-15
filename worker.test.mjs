import test from 'node:test'
import assert from 'node:assert/strict'
import { parse, collector } from './collector.mjs'
import { matchTarget, resolveWorkspace } from './workspace.mjs'

const gpu = '0, GPU-A, NVIDIA Test, 99, 4096, 8192, 72, 120.5, [N/A], 81'
test('per-device memory, elapsed time and verified owners only',()=>{
  const frame=parse([gpu,gpu.replace('0, GPU-A','1, GPU-B'),'APPS',
    'GPU-A, 21, 400','GPU-B, 21, 800','GPU-A, 22, 300','OWN','  21 3665 train'])
  assert.equal(frame.gpus[0].limit,null)
  assert.equal(frame.gpus[0].bw,81)
  assert.deepEqual(frame.processes.map(p=>[p.gpu,p.mem,p.elapsed]),[[0,400,'01:01:05'],[1,800,'01:01:05']])
})
test('no GPU and unavailable compute data',()=>{
  assert.throws(()=>parse(['APPS','OWN']),/NO_GPU/)
  assert.equal(parse([gpu,'APPS','UNKNOWN','OWN']).warning,true)
})
test('SSH identity takes precedence over connection state and server names',()=>{
  const ssh={kind:'ssh',name:'lab',id:'a'}
  assert.equal(matchTarget([ssh,{kind:'environment',name:'lab',id:'b'}],'a'),'lab')
  assert.throws(()=>matchTarget([ssh,{...ssh,id:'b'}],'a'))
  assert.throws(()=>matchTarget([{...ssh,name:'-V'}],'a'))
})
test('local workspace requires an exact match',async()=>{
  const host={call:async()=>({workspaces:[{id:'one',hostId:'local'}]})}
  const signal=new AbortController().signal
  assert.deepEqual(await resolveWorkspace(host,'one',signal),{local:true})
  await assert.rejects(resolveWorkspace(host,'other',signal,async args=>args[0]==='environment'?
    {environments:[{id:'paired',orcadDeployment:{sshTargetId:'a'}}]}:
    {worktrees:[{id:'wrong',hostId:'local'}]}),/WORKSPACE_HOST/)
})
test('collector fails closed after shutdown',async()=>{
  const c=collector({local:true})
  c.stop()
  await assert.rejects(c.sample(),/STOPPED/)
})
