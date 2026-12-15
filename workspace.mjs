import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'

const run = promisify(execFile)
const bundled = join(dirname(process.execPath), 'resources', 'bin', 'orca.exe')

async function cli(args, signal) {
  const exe = process.env.ORCA_CLI_COMMAND ||
    (process.platform === 'win32' && existsSync(bundled) ? bundled : 'orca')
  const env = { ...process.env }
  for (const key of ['ELECTRON_RUN_AS_NODE','ORCA_ENVIRONMENT','ORCA_PAIRING_CODE']) delete env[key]
  const { stdout } = await run(exe, [...args, '--json'], {
    signal, env, windowsHide: true, timeout: 8000, maxBuffer: 8 << 20
  })
  return JSON.parse(stdout).result
}

export function matchTarget(hosts, id) {
  const target = hosts.find(h => h.kind === 'ssh' && h.id === id)
  if (!target || !/^[a-z0-9_][a-z0-9_.-]*$/i.test(target.name) ||
      hosts.filter(h => h.kind === 'ssh' && h.name.toLowerCase() === target.name.toLowerCase()).length !== 1)
    throw Error('SSH_TARGET')
  return target.name
}

export async function resolveWorkspace(host, id, signal, query = cli) {
  if (!id) throw Error('NO_WORKSPACE')
  const { workspaces } = await host.call('workspace.list', {}, { signal })
  const row = workspaces.find(w => w.id === id)
  let hostId = row?.hostId
  if (row?.projectId && !hostId) {
    const { projects } = await host.call('project.list', {}, { signal })
    hostId = projects.find(p => p.id === row.projectId)?.hostId
  }
  if (hostId === 'local') return { local: true }
  let target, path = row?.path
  if (hostId?.startsWith('ssh:')) target = hostId.slice(4)
  else {
    // The desktop can focus a worktree owned by a different Orca runtime.
    const { environments } = await query(['environment','list'], signal)
    const matches = await Promise.all(environments.filter(e => e.orcadDeployment?.sshTargetId &&
      (!hostId || hostId === 'runtime:' + e.runtimeId)).map(async e => {
      try {
        const { worktrees } = await query(['worktree','list','--environment',e.id,'--limit','10000'], signal)
        const tree = worktrees.find(t => t.hostId === 'local' &&
          (t.id === id || (t.identity?.key && 'identity:' + t.identity.key === id)))
        if (tree) return { target: e.orcadDeployment.sshTargetId, path: tree.path }
      } catch { signal.throwIfAborted() }
    }))
    const found = matches.filter(Boolean)
    if (found.length !== 1) throw Error('WORKSPACE_HOST')
    target = found[0].target
    path = found[0].path
  }
  const { hosts } = await query(['host','list'], signal)
  const alias = matchTarget(hosts, target)
  // A display name alone is insufficient. Require an OpenSSH mapping and
  // check that the selected workspace exists before running any GPU query.
  const { stdout } = await run('ssh', ['-G','-T',alias], { signal, windowsHide:true, timeout:5000 })
  const hostname = /^hostname (.+)$/mi.exec(stdout)?.[1].trim()
  if (!hostname || hostname.toLowerCase() === alias.toLowerCase() || !path?.startsWith('/'))
    throw Error('SSH_CONFIG')
  return { alias, path }
}
