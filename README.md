# GPU Monitor for Orca

A native Orca sidebar contribution with an HTML frame and a trusted Node worker. The panel uses Orca theme tokens and refreshes once a second. It shows GPU load, memory, memory activity, power, temperature, and your compute processes. No HTTP service, port forwarding, npm install or build step is required.

![GPU Monitor](preview.png)

## Load on the Orca desktop

Download and extract the [latest release](https://github.com/Heisenberg1159/Orca-GPU-Monitor/releases/latest) on the machine running Orca Desktop (1.4.246 or newer). Enable plugins in Settings → Plugins. From the plugin directory run:

```sh
orca plugin validate .
orca plugin dev load .
```

Review the requested access. Run the approval command printed by Orca with its fingerprint, then select GPU Monitor in the right sidebar. Development folders reload edits automatically. Only load a folder you trust. To remove it, run `orca plugin dev unload .`.

## Follow the active workspace

Approve workspace read access when upgrading to v0.2.0. The plugin follows the focused workspace automatically. It uses the workspace ID and host ID, never a folder name or terminal contents. The previous global SSH host setting is ignored.

- Local workspaces use the desktop machine.
- SSH and paired remote workspaces use a separate OpenSSH connection. The worker looks up the host name with `orca host list --json` on the desktop. For a direct ID such as `ssh:fdu2`, it can also use `fdu2` without the CLI.
- If the Orca host name differs from your OpenSSH alias or the desktop CLI cannot resolve an ID, add an entry under Settings → Plugins → GPU Monitor → SSH aliases. Use one exact host ID per line, for example `ssh:target-id=fdu2` or `runtime:server-id=me@fdu3`. An unresolved remote never falls back to local GPUs.

If Orca omits the host and project metadata, the panel shows a workspace-specific key. Copy that key into SSH aliases, replacing the example value with your SSH alias, e.g. `workspace:0123456789abcdef=fdu2`. This explicit override applies only to that workspace. The plugin never infers focus from the shell working directory.

Use trusted SSH aliases with noninteractive authentication. Check access from the desktop with `ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes fdu2 nvidia-smi`. Configure ports, jump hosts and identity files in your OpenSSH config. No passwords or keys are stored in the plugin.

The GPU host needs Python 3.8+ as python3, NVIDIA drivers with nvidia-smi, and Unix ps. The worker sends monitor.py over stdin. It closes the collector after 20 seconds without requests. The worker runs with your OS account's privileges. Orca settings access is used only for the SSH destination.

Only compute PIDs verified against the collector's effective UID appear. Elapsed measures time since process start. Container PID namespaces can prevent matching. Mem BW reports memory read/write activity. Hover a GPU row for fan speed.

## Checks

```sh
orca plugin check .
node --test worker.test.mjs
python3 -B -m unittest
```

The CLI check validates the manifest. Test HTML panel rendering in Orca Desktop.
