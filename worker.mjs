import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { win32 } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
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

// Orca.exe in the desktop working directory is Electron, not the CLI.
// Resolve the bundled launcher explicitly and never let cmd.exe search cwd.
export function windowsCLI(proc, exists = existsSync) {
  const {env, execPath, resourcesPath} = proc
  const roots = [
    resourcesPath,
    win32.join(win32.dirname(execPath), 'resources'),
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources')
  ]
  const dirs = roots.filter(Boolean).map(root => win32.join(root, 'bin'))
  for (const entry of (env.PATH || env.Path || '').split(';')) {
    const dir = entry.trim().replace(/^"|"$/g, '')
    if (win32.isAbsolute(dir) && /[\\/]resources[\\/]bin[\\/]?$/i.test(dir)) dirs.push(dir)
  }
  for (const dir of new Set(dirs)) {
    const cli = win32.join(dir, 'orca.exe')
    if (exists(cli)) return cli
  }
  throw new Error('Orca CLI not found. Check the desktop resources/bin folder.')
}

export async function desktopQuery(proc = process, execute = run) {
  const args = ['host','list','--json']
  const cli = proc.platform === 'win32' ? windowsCLI(proc) : 'orca'
  const env = {...proc.env}
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const {stdout} = await execute(cli, args, {timeout:5000, windowsHide:true, env})
    const response = JSON.parse(stdout)
    if (!response.result) throw new Error()
    return response.result
  } catch (e) {
    let code
    try { code = JSON.parse(e.stdout).error?.code } catch {}
    const reason = e.killed ? 'timeout' : code || e.code || 'invalid response'
    throw new Error('Orca CLI '+args.slice(0,2).join(' ')+' failed ('+reason+').')
  }
}

export function hostName(id, hosts) {
  const kind = id.startsWith('ssh:') ? 'ssh' : 'environment'
  const raw = id.slice(id.indexOf(':')+1)
  return hosts.find(h => h.kind === kind && (h.id === raw || h.id === id))?.name
}

async function registeredName(id) {
  return hostName(id, (await desktopQuery()).hosts)
}

export async function resolveHost(id, aliases, lookup = registeredName) {
  if (id === 'local' || id === null) return ''
  if (!/^(ssh|runtime|workspace):.+/.test(id)) throw new Error('Unsupported workspace host.')
  const entry = aliasEntry(aliases,id)
  let host
  if (entry !== undefined) {
    host = entry.slice(entry.indexOf('=')+1).trim()
    if (!entry.includes('=') || !host) throw new Error('Invalid SSH alias for '+id)
  } else {
    let failure
    try { host = await lookup(id) } catch (e) { failure = e.message }
    if (!host && id.startsWith('ssh:')) {
      const suffix = id.slice(4)
      if (!/^(?:[0-9a-f-]{16,}|ssh-\d+-[\w-]+)$/i.test(suffix)) host = suffix
    }
    if (!host && failure) throw new Error(failure+' Set SSH aliases: '+id+'=your-alias')
  }
  if (!host) throw new Error('Set SSH aliases in GPU Monitor settings: '+id+'=your-alias')
  command(host)
  return host
}

// Orca can expose a legacy repo::path in the focus context and an
// identity:wt2:<encoded host>:<instance> in the workspace list.
function identityHost(key) {
  const match = /^(?:identity:)?wt2:([^:]+):[^:]+$/.exec(key)
  if (!match) return undefined
  const host = decodeURIComponent(match[1])
  return /^(local|(?:ssh|runtime):.+)$/.test(host) ? host : undefined
}

function normalizedPath(path) {
  return path.replaceAll('\\','/').replace(/\/$/,'').replace(/^[A-Z]:/, d=>d.toLowerCase())
}

function aliasEntry(aliases, id) {
  return aliases.split(/\r?\n/).find(line => line.split('=')[0].trim() === id)
}

export function workspaceAlias(id) {
  return 'workspace:'+createHash('sha256').update(id).digest('hex').slice(0,16)
}

export async function workspaceHost(api, aliases = '') {
  const context = await api.call('workspace.readContext', {})
  if (!context?.workspaceId) throw new Error('Select a workspace to monitor.')
  const alias = workspaceAlias(context.workspaceId)
  if (aliasEntry(aliases, alias)) return alias
  const raw = context.workspaceId.replace(/^(?:id:)?worktree:/,'')
  const scoped = /^(local|(?:ssh|runtime):[^|]+)\|(.+)$/.exec(raw)
  const key = scoped?.[2] ?? raw
  const explicit = scoped?.[1] ?? identityHost(key)
  if (explicit) return explicit

  const {workspaces, truncated} = await api.call('workspace.list', {})
  const exact = workspaces.filter(w => w.id === key || w.id === context.workspaceId)
  let matches = exact
  const sep = key.indexOf('::')
  if (!matches.length && sep > 0) {
    const project = key.slice(0,sep)
    const path = normalizedPath(key.slice(sep+2))
    matches = workspaces.filter(w => w.projectId === project &&
      w.path && normalizedPath(w.path) === path)
  }
  const rowHost = w => w.hostId ?? identityHost(w.id)
  const hosts = new Set(matches.map(rowHost))
  if (hosts.size === 1 && !hosts.has(undefined)) return [...hosts][0]

  // A worktree can lack a recorded host even when its project has one.
  const projectIds = new Set(matches.map(w => w.projectId).filter(Boolean))
  if (!matches.length && sep > 0) projectIds.add(key.slice(0,sep))
  if (projectIds.size === 1 && !matches.some(rowHost) && api.has?.('project.list')) {
    const {projects} = await api.call('project.list', {})
    const candidates = projects.filter(p => projectIds.has(p.id))
    if (candidates.length === 1 && candidates[0].hostId) return candidates[0].hostId
  }
  if (exact.length === 1 && exact[0].kind === 'folder' &&
      !exact[0].projectId && exact[0].hostId === null) return 'local'
  // Some builds return a different focus key. A name alone is not proof:
  // verify a focused terminal handle before accepting a candidate.
  const handles = new Set(context.terminals?.map(t => t.id))
  if (handles.size && api.has?.('terminal.list')) {
    const candidates = matches.length ? matches : workspaces.filter(w =>
      w.name === context.displayName && (!w.branch || w.branch === context.branch))
    for (const row of candidates.slice(0, 5)) {
      const {terminals} = await api.call('terminal.list', {workspaceId:row.id})
      const host = row.hostId ?? identityHost(row.id)
      if (host && terminals.some(t => handles.has(t.id))) return host
    }
  }
  const reason = matches.length > 1 ? 'Multiple hosts match' :
    truncated ? 'Workspace list truncated' : 'Cannot identify host'
  throw new Error(reason+'. Set SSH aliases: '+alias+'=your-alias')
}

export default function activate(orca) {
  let previous
  function report(message) {
    if (previous !== message) orca.log?.(message)
    previous = message
  }
  orca.panels.handle('gpu.snapshot', async () => {
    const version = ++generation
    let stage = 'Workspace lookup'
    try {
      const aliases = await orca.settings.get('hostAliases') || ''
      const id = await workspaceHost(orca.host, aliases)
      stage = 'Host lookup ('+id+')'
      if (version !== generation) return {error:'Workspace changed.'}
      if (cachedHost?.id !== id || cachedHost.aliases !== aliases) {
        session?.close()
        const host = await resolveHost(id, aliases)
        if (version !== generation) return {error:'Workspace changed.'}
        cachedHost = {id, aliases, host}
      }
      stage = 'Collector ('+id+' -> '+(cachedHost.host || 'local')+')'
      session ??= connect(cachedHost.host)
      const result = await session.sample()
      if (version === generation) report(stage + (result.error ? ': '+result.error : ': connected'))
      return version === generation ? result : {error:'Workspace changed.'}
    } catch (e) {
      if (version === generation) {
        session?.close()
        report(stage+': '+(e.code || e.message))
      }
      return {error: e.message}
    }
  })
}

export function deactivate() {
  generation++
  cachedHost = null
  session?.close()
}
