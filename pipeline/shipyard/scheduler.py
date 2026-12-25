"""One host scheduler: reservations, start-by leases, watchdog, pause/stop/takeover."""
import fcntl, os, signal, subprocess, time
from contextlib import contextmanager
from pathlib import Path
from . import util


def capacity():
    cfg = util.load(util.HOME / "config.json")["host"]
    cpus = len(os.sched_getaffinity(0))
    mem = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // 2**20
    return {"cpu": cpus - cfg["headroom_cpu"], "mem_mb": mem - cfg["headroom_mem_mb"],
            "gpu": cfg["gpu"], "vram_mb": cfg["vram_mb"], "vms": cfg["max_vms"]}


def alive(pgid):
    """True while any non-zombie process remains in the group."""
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            fields = stat.read_text().rsplit(")", 1)[1].split()
        except OSError:
            continue
        if int(fields[2]) == pgid and fields[0] != "Z":
            return True
    return False


class Scheduler:
    def __init__(self, path=None, clock=time.time, cap=None):
        self.path = Path(path or util.state_dir() / "scheduler.json")
        self.clock, self.cap, self.procs = clock, cap or capacity(), {}
        self.cfg = util.load(util.HOME / "config.json")

    @contextmanager
    def state(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(str(self.path) + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            s = util.load(self.path) if self.path.exists() else {"jobs": {}, "paused": False, "notices": []}
            yield s
            util.write_json(self.path, s)

    def _need(self, job):
        n = {"cpu": 0, "mem_mb": 0, "gpu": 0, "vram_mb": 0, "vms": 0, **job}
        if n["kind"] == "vm":
            n["vms"] = 1
            n["mem_mb"] += self.cfg["host"]["vm_overhead_mem_mb"]
        return {k: n[k] for k in self.cap}

    def _used(self, s):
        held = [j for j in s["jobs"].values() if j["state"] in ("granted", "running", "stopping", "taken-over")]
        return {k: sum(j["need"][k] for j in held) for k in self.cap}

    def _admit(self, s):
        if s["paused"]:
            return
        for job in sorted((j for j in s["jobs"].values() if j["state"] == "queued"), key=lambda j: j["seq"]):
            used = self._used(s)
            if all(used[k] + job["need"][k] <= self.cap[k] for k in self.cap):
                job.update(state="granted", start_by=self.clock() + self.cfg["lease"]["start_by_s"])
                s["notices"].append(f"{job['id']}: granted")

    def request(self, job_id, branch, kind="local", **res):
        need = self._need({"kind": kind, **res})
        with self.state() as s:
            if job_id in s["jobs"]:
                return s["jobs"][job_id]["state"]
            over = [k for k in self.cap if need[k] > self.cap[k]]
            s["jobs"][job_id] = {"id": job_id, "branch": branch, "kind": kind, "need": need,
                                 "seq": len(s["jobs"]), "state": "refused" if over else "queued"}
            if over:
                s["notices"].append(f"{job_id}: host cannot provide {over}; needs an isolated runner")
            self._admit(s)
            return s["jobs"][job_id]["state"]

    def start(self, job_id, argv, progress_file, checkpoint=None):
        with self.state() as s:
            job = s["jobs"][job_id]
            if s["paused"] or job["state"] != "granted":
                raise RuntimeError(f"{job_id} cannot start: state={job['state']} paused={s['paused']}")
            cores = sorted(os.sched_getaffinity(0))
            busy = {c for j in s["jobs"].values() if j["state"] in ("running", "taken-over") for c in j.get("cores", [])}
            mine = [c for c in cores if c not in busy][:max(1, job["need"]["cpu"])]
            p = subprocess.Popen(argv, start_new_session=True, preexec_fn=lambda: os.sched_setaffinity(0, mine or cores))
            self.procs[job_id] = p
            job.update(state="running", pid=p.pid, cores=mine, progress_file=str(progress_file),
                       checkpoint=str(checkpoint) if checkpoint else None, seen=None, heartbeat=self.clock())

    def _finish(self, s, job, state):
        """Capacity returns only once the whole process group is gone."""
        p = self.procs.get(job["id"])
        if p:
            p.poll()
        if "pid" in job and alive(job["pid"]):
            return False
        job["state"] = state
        return True

    def tick(self):
        """Watchdog pass: every watchdog_every_s, and on each exit event."""
        with self.state() as s:
            for job in s["jobs"].values():
                if job["state"] == "granted" and self.clock() >= job["start_by"]:
                    job["state"] = "expired"
                    s["notices"].append(f"{job['id']}: start-by lease expired, reservation released")
                    util.event("exception", job=job["id"], why="did not start in time")
                elif job["state"] in ("running", "stopping"):
                    p = self.procs.get(job["id"])
                    if (p and p.poll() is not None) or not alive(job["pid"]):
                        self._finish(s, job, "done" if job["state"] == "running" else "stopped")
                        continue
                    mark = Path(job["progress_file"])
                    now_seen = mark.read_text() if mark.exists() else None
                    if now_seen != job["seen"]:
                        job.update(seen=now_seen, heartbeat=self.clock(), stalled=False)
                    elif self.clock() - job["heartbeat"] >= self.cfg["lease"]["watchdog_every_s"] and not job.get("stalled"):
                        job["stalled"] = True  # flag for the owner; never kill on low CPU
                        util.event("exception", job=job["id"], why="no progress since last watchdog pass")
            self._admit(s)
            return {j["id"]: j["state"] for j in s["jobs"].values()}

    def stop(self, branch=None, grace=5):
        """Stop one branch (or all). Files and checkpoints are left in place."""
        with self.state() as s:
            targets = [j for j in s["jobs"].values() if branch in (None, j["branch"])
                       and j["state"] in ("queued", "granted", "running", "stopping")]
            for job in targets:
                if job["state"] in ("queued", "granted"):
                    job["state"] = "stopped"
                    continue
                job["state"] = "stopping"
                for sig in (signal.SIGTERM, signal.SIGKILL):
                    if alive(job["pid"]):
                        os.killpg(job["pid"], sig)
                    end = time.time() + grace
                    while alive(job["pid"]) and time.time() < end:
                        if p := self.procs.get(job["id"]):
                            p.poll()
                        time.sleep(0.05)
                self._finish(s, job, "stopped")
            self._admit(s)
            return [j["id"] for j in targets]

    def pause_all(self):
        with self.state() as s:
            s["paused"] = True
        return self.stop()

    def resume(self):
        with self.state() as s:
            s["paused"] = False
            self._admit(s)

    def takeover(self, branch):
        """Owner takes a branch: agents stop, nothing is re-dispatched onto it."""
        stopped = self.stop(branch)
        with self.state() as s:
            for job in s["jobs"].values():
                if job["branch"] == branch:
                    job["state"] = "taken-over"
                    job["need"] = {k: 0 for k in self.cap}
        return stopped
