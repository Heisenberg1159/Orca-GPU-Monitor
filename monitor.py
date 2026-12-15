import csv
import json
import os
import socket
import subprocess
import sys
from datetime import datetime
from pathlib import Path

FIELDS = "index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,utilization.memory"


def number(value):
    try:
        return float(value)
    except ValueError:
        return None


def parse(gpus, apps):
    cards, processes, ids = [], [], {}
    for index, uuid, name, *values in csv.reader(gpus.splitlines(), skipinitialspace=True):
        ids[uuid] = int(index)
        metrics = dict(zip("util used total temp power limit fan bw".split(), map(number, values)))
        cards.append(dict(id=int(index), name=name, **metrics))
    for uuid, pid, *name, mem in csv.reader(apps.splitlines(), skipinitialspace=True):
        if uuid in ids and pid.isdigit():
            processes.append(dict(gpu=ids[uuid], pid=int(pid), name=", ".join(name), mem=number(mem)))
    return dict(gpus=cards, processes=processes)


def own_processes(rows):
    if not rows:
        return []
    pids = sorted({str(row["pid"]) for row in rows})
    result = subprocess.run(
        ["ps", "-p", ",".join(pids), "-o", "pid=,uid=,etime=,comm="],
        capture_output=True, text=True, errors="replace", timeout=3)
    if result.returncode and (result.returncode != 1 or result.stderr):
        result.check_returncode()
    owned = {}
    for line in result.stdout.splitlines():
        pid, uid, elapsed, name = line.split(None, 3)
        if uid == str(os.geteuid()):
            owned[int(pid)] = (elapsed, name)
    visible = []
    for row in rows:
        if row["pid"] in owned:
            elapsed, name = owned[row["pid"]]
            short = Path(row["name"]).name
            if short in ("", "[Not Found]", "N/A"):
                short = name
            visible.append(dict(row, name=short, elapsed=elapsed))
    return visible


def query(kind, fields):
    return subprocess.check_output(
        ["nvidia-smi", f"--query-{kind}={fields}", "--format=csv,noheader,nounits"],
        timeout=5, text=True, errors="replace", stderr=subprocess.PIPE)


def snapshot():
    cards = query("gpu", FIELDS)
    warning = ""
    try:
        apps = query("compute-apps", "gpu_uuid,pid,process_name,used_memory")
    except (OSError, subprocess.SubprocessError):
        apps = ""
        warning = "Cannot read GPU processes"
    data = parse(cards, apps)
    try:
        data["processes"] = own_processes(data["processes"])
    except (OSError, subprocess.SubprocessError, ValueError, AttributeError):
        data["processes"] = []
        warning = "Cannot verify process ownership"
    data.update(host=socket.gethostname(), time=datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %z"), warning=warning)
    return data


if __name__ == "__main__":
    for request in sys.stdin:
        try:
            print(json.dumps(snapshot()), flush=True)
        except (OSError, ValueError, subprocess.SubprocessError):
            print(json.dumps({"error": "Cannot query nvidia-smi on this host."}), flush=True)
