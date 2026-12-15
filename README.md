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

## Select the GPU machine

- Local by default. The collector runs as the Orca worker's OS user.
- For remote monitoring set **SSH host** under Settings → Plugins → GPU Monitor to a trusted OpenSSH alias or user@host. Configure ports, jump hosts and keys in the desktop's SSH config. Verify `ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes my-alias nvidia-smi` works first. The worker starts a separate SSH session and reuses it. No passwords or keys are stored in the plugin.
- The setting applies across workspaces. Check the hostname beside the clock. Clear the setting to switch back to local monitoring.

The GPU host needs Python 3.8+ as python3, NVIDIA drivers with nvidia-smi, and Unix ps. The worker sends monitor.py over stdin. It closes the collector after 20 seconds without requests. The worker runs with your OS account's privileges. Orca settings access is used only for the SSH destination.

Only compute PIDs verified against the collector's effective UID appear. Elapsed measures time since process start. Container PID namespaces can prevent matching. Mem BW reports memory read/write activity. Hover a GPU row for fan speed.

## Checks

```sh
orca plugin check .
node --test worker.test.mjs
python3 -B -m unittest
```

The CLI check validates the manifest. Test HTML panel rendering in Orca Desktop.
