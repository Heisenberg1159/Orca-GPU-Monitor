import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { promisify } from "node:util"

// Send the bundled collector once, then one newline per sample. EOF ends the
// collector even if the worker exits without running deactivate().
const source = readFileSync(new URL('./monitor.py', import.meta.url), 'utf8')
const bootstrap = 'import sys,json;exec(json.loads(sys.stdin.readline()))'
const run = promisify(execFile)
let session, cachedHost, generation = 0

export function command(host) {
  if (!host) return ['python3', ['-u', '-c', bootstrap]]
  if (!/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]*$/.test(host))
    throw new Error('Invalid SSH host. Use an OpenSSH alias or user@host.')
  return ['ssh', ['-T', '-oBatchMode=yes', '-oConnectTimeout=6',
    '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', host,
    "python3 -u -c '" + bootstrap + "'"]]
}

function connect(host) {
  const [file, args] = command(host)
  const child = spawn(file, args, { windowsHide: true, stdio: ['pipe','pipe','ignore'] })
  const lines = createInterface({ input: child.stdout })
  let pending, timeout, idle, closed = false
  const error = host ? 'Check SSH access, known_hosts and python3 on '+host+'.' : 'Cannot start local python3.'
  function finish(result) {
    clearTimeout(timeout)
    const resolve = pending?.resolve
    pending = null
    resolve?.(result)
  }
  function close() {
    if (closed) return
    closed = true
    clearTimeout(idle)
    finish({error})
    lines.close()
    child.stdin.end()
    child.kill()
    if (session?.child === child) session = null
  }
  child.on('error', close)
  child.on('close', close)
  child.stdin.on('error', close)
  lines.on('line', line => {
    if (!pending) return
    try {
      const result = JSON.parse(line)
      if (result.error || Array.isArray(result.gpus)) finish(result)
    } catch { /* Ignore SSH login banners. */ }
  })
  child.stdin.write(JSON.stringify(source)+'\n')
  function sample() {
    if (pending) return pending.promise
    clearTimeout(idle)
    let resolve
    const promise = new Promise(done => { resolve = done })
    pending = { promise, resolve }
    timeout = setTimeout(close, 16000)
    idle = setTimeout(close, 20000)
    child.stdin.write('\n')
    return promise
  }
  return {host, child, sample, close}
}

async function registeredName(id) {
  const {stdout} = await run('orca', ['host','list','--json'], {timeout:4000, windowsHide:true})
  const row = JSON.parse(stdout).result.hosts.find(h => h.id === id)
  return row?.name
}

export async function resolveHost(id, aliases, lookup = registeredName) {
  if (id === 'local' || id === null) return ''
  if (!/^(ssh|runtime):.+/.test(id)) throw new Error('Unsupported workspace host.')
  const entry = aliases.split(/\r?\n/).find(line => line.split('=')[0].trim() === id)
  let host
  if (entry !== undefined) {
    host = entry.slice(entry.indexOf('=')+1).trim()
    if (!entry.includes('=') || !host) throw new Error('Invalid SSH alias for '+id)
  } else {
    try { host = await lookup(id) } catch { /* The desktop CLI may be absent. */ }
    if (!host && id.startsWith('ssh:')) {
      const suffix = id.slice(4)
      if (!/^[0-9a-f-]{16,}$/i.test(suffix)) host = suffix
    }
  }
  if (!host) throw new Error('Set SSH aliases in GPU Monitor settings: '+id+'=your-alias')
  command(host)
  return host
}

export async function workspaceHost(api) {
  const context = await api.call('workspace.readContext', {})
  if (!context?.workspaceId) throw new Error('Select a workspace to monitor.')
  const {workspaces} = await api.call('workspace.list', {})
  const row = workspaces.find(w => w.id === context.workspaceId)
  if (!row || row.hostId === undefined) throw new Error('Cannot identify the active workspace host.')
  return row.hostId
}

export default function activate(orca) {
  orca.panels.handle('gpu.snapshot', async () => {
    const version = ++generation
    try {
      const id = await workspaceHost(orca.host)
      const aliases = await orca.settings.get('hostAliases') || ''
      if (version !== generation) return {error:'Workspace changed.'}
      if (cachedHost?.id !== id || cachedHost.aliases !== aliases) {
        session?.close()
        const host = await resolveHost(id, aliases)
        if (version !== generation) return {error:'Workspace changed.'}
        cachedHost = {id, aliases, host}
      }
      session ??= connect(cachedHost.host)
      const result = await session.sample()
      return version === generation ? result : {error:'Workspace changed.'}
    } catch (e) {
      if (version === generation) session?.close()
      return {error: e.message}
    }
  })
}

export function deactivate() {
  generation++
  cachedHost = null
  session?.close()
}
