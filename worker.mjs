import { resolveWorkspace } from './workspace.mjs'
import { collector } from './collector.mjs'

const messages = {
  NO_WORKSPACE:'Select a workspace.',
  WORKSPACE_HOST:'Check the workspace’s paired Orca server.',
  SSH_TARGET:'Check the SSH target name in Orca.',
  SSH_CONFIG:'Check the matching OpenSSH Host alias.',
  SSH_PATH:'Workspace missing on SSH host. Check the alias.',
  SSH:'Check SSH access and the host key.',
  NO_SMI:'nvidia-smi not found. Check the NVIDIA driver.',
  NO_GPU:'No NVIDIA GPU detected.',
  DRIVER:'No accessible NVIDIA GPU. Check the driver.',
  TIMEOUT:'GPU query timed out.',
  ENOENT:'Required executable missing. Check Orca and OpenSSH.'
}
let current, subscription
function reset() {
  if (!current) return
  clearTimeout(current.idle)
  current.controller.abort()
  current.source?.stop()
  current = undefined
}

async function sample(state, orca) {
  const { signal } = state.controller
  try {
    const context = await orca.host.call('workspace.readContext', {}, {signal})
    signal.throwIfAborted()
    if (state.target && state.id !== context?.workspaceId) {
      reset()
      return { changed:true }
    }
    state.id = context?.workspaceId
    const target = state.target ??= await resolveWorkspace(orca.host,state.id,signal)
    signal.throwIfAborted()
    if (!state.source) {
      state.source = collector(target)
      if (!state.failures) orca.log('Sampling ' + (target.local ? 'local' : 'SSH') + ' GPUs')
    }
    const frame = await state.source.sample()
    signal.throwIfAborted()
    state.failures = 0
    state.error = null
    if (frame.warning && !state.warned) orca.log('Compute process query unavailable')
    state.warned = frame.warning
    return frame
  } catch (e) {
    if (signal.aborted) return { changed:true }
    state.source?.stop()
    state.source = state.target = undefined
    const code = /^[A-Z_0-9]+$/.test(e.message) ? e.message : String(e.code ?? 'HOST_API')
    if (state.code !== code || !state.error)
      orca.log('GPU '+(state.id ? 'query' : 'context')+' failed ['+code+'] '+(e.syscall?.split(' ')[0] ?? ''))
    state.code = code
    state.error = (messages[code] || 'GPU query failed. Check plugin logs.') + ' ['+code+']'
    state.retry = Date.now() + Math.min(60000,3000 * 2 ** state.failures++)
    return { error:state.error }
  }
}

export default function activate(orca) {
  subscription = orca.events.on('workspace.changed', ({context})=>{
    if (current && context?.workspaceId !== current.id) reset()
  })
  orca.panels.handle('gpu.snapshot', async ()=>{
    const state = current ??= { controller:new AbortController(), failures:0 }
    clearTimeout(state.idle)
    try {
      if (Date.now() < state.retry) return { error:state.error }
      state.pending ??= sample(state,orca).finally(()=>{ state.pending = null })
      const frame = await state.pending
      return current === state ? frame : { changed:true }
    } finally {
      if (current === state) {
        clearTimeout(state.idle)
        state.idle = setTimeout(reset,4000)
      }
    }
  })
}
export function deactivate() {
  subscription?.dispose()
  reset()
}
