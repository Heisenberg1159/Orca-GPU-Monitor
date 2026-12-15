# GPU Monitor for Orca

Monitor NVIDIA GPUs in Orca’s right sidebar. The panel follows the focused workspace and samples once per second while open. It uses the current Orca theme and switches to stacked rows in a narrow sidebar.

![GPU Monitor showing eight NVIDIA GPUs](preview.png)

## Install

Use Orca 1.4.259 or later (tested on Windows with 1.4.310). Install once on the desktop.

```sh
orca plugin install Heisenberg1159/Orca-GPU-Monitor
```

Review the trusted worker and workspace read access. If prompted, run the approval command Orca prints. Open **GPU Monitor** in the right sidebar. To upgrade a Git tag installation, run:

```sh
orca plugin update heisenberg1159.gpu-monitor
```

A development folder overrides an installed copy. Unload it with `orca plugin dev unload .` from the checkout to return to the installed version.

## How it works

- Orca’s Node worker reads the focused workspace and listens for workspace changes. The HTML panel clears old rows on change. Host discovery runs on first use and after a switch or failure.
- Local Windows uses Windows PowerShell and CIM. Local Linux and remote Linux use sh, ps and awk. The target needs NVIDIA drivers with nvidia-smi on PATH.
- For an SSH workspace, the worker matches the host ID to an Orca SSH target. For a paired Orca server outside the desktop workspace list, it checks for an exact worktree ID in SSH-backed environments and follows the deployment’s SSH target ID. Discovery can contact multiple paired runtimes. A paired server without an SSH deployment or an unlisted remote folder may be unavailable.
- Orca’s plugin API does not expose a standalone remote command channel. The worker opens one noninteractive OpenSSH session with forwarding disabled. The target name must map to a unique existing OpenSSH alias with a distinct HostName, a trusted host key and working batch authentication. The workspace directory must exist there. Keep the alias pointed at the same machine and account as Orca. The directory check cannot prove machine identity.
- No remote installation, background service, package manager or build step is required. Closing the panel stops polling. The worker releases the collector after four seconds without requests and stops it on deactivation.

## Reading the panel

Memory is reported in GiB. Yellow and red indicate usage above 85% and 95%. Mem BW is the percentage of time device memory was active. Power and temperature come directly from the driver. A dash indicates an unavailable reading.

Only compute processes whose ownership the OS can verify appear. Memory is per GPU, elapsed time comes from the OS, and the panel shows executable names only. Driver restrictions, Windows WDDM and PID namespaces can hide processes or memory figures even on busy GPUs.

## Troubleshooting and development

Check `nvidia-smi` on the target. For SSH, verify the matching OpenSSH alias and noninteractive login. Connection failures retry with increasing delays up to one minute. See `orca plugin logs heisenberg1159.gpu-monitor` for diagnostics.

```sh
node --test worker.test.mjs
orca plugin validate .
orca plugin check .
orca plugin dev load .
orca plugin dev request . gpu.snapshot
```

Use Node.js 22 or later for development tests. Orca supplies the runtime for installed plugins.

MIT licensed.
