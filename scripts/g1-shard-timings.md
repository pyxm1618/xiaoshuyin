# G1 shard timing snapshot

This is scheduling data, not a test manifest. `git ls-files`, the case inventory, the skip allowlist, candidate identity, report digests, and the aggregation gates retain their existing roles. Both existing G1 jobs and the aggregator read the same committed map offline; nothing downloads or updates timing data during CI.

**Current snapshot:** protected [integration push 53222768073](https://github.com/pyxm1618/xiaoshuyin/actions/runs/53222768073), attempt 1. Download its two G1 artifacts ([shard 1](https://github.com/pyxm1618/xiaoshuyin/actions/runs/53222768073/artifacts/18436556614), [shard 2](https://github.com/pyxm1618/xiaoshuyin/actions/runs/53222768073/artifacts/18435637899)); name each ZIP as below. From that directory run this script with ordinary Python 3. It prints the entries between `new Map([` and `]);` in `g1-evidence.mjs` (111 entries). The 470 remaining observed files and any new file use the existing 1-second fallback.

```python
import hashlib,json,math,posixpath
from pathlib import Path
from zipfile import ZipFile
archives=[
 ("53222768073-g1-shard-1-1.zip","d1473374542eb66b9bb87f5fc40143a80771319abb3f4384f5d3bd5f482729b8"),
 ("53222768073-g1-shard-1-2.zip","79f99688206f635fdcd56298427b306131e58c03c4acd74b096b46fdc1c74618"),
]
weights={}
for i,(filename,expected) in enumerate(archives,1):
    assert hashlib.sha256(Path(filename).read_bytes()).hexdigest()==expected
    with ZipFile(filename) as z:
        raw=z.read("vitest-results.json"); receipt=json.loads(z.read("identity.json"))
    assert receipt["reportSha256"]==hashlib.sha256(raw).hexdigest()
    identity=receipt["identity"]
    assert (receipt["count"],receipt["shard"],identity["repository"],identity["event"],identity["ref"],
            identity["runId"],identity["runAttempt"],identity["tree"],identity["checkout"])==(
        2,i,"pyxm1618/xiaoshuyin","push","refs/heads/integration/dot-v1",
        "53222768073","1","3198c01e0273b9ad4607cc831e2792eb310f7aa8","5e2893c0fcc375a723040d7835164261713c8737")
    result=json.loads(raw)
    assert result["success"]
    for row in result["testResults"]:
        path=posixpath.relpath(row["name"],receipt["workspace"])
        assert path.startswith("tests/") and path.endswith(".test.ts") and path not in weights
        elapsed=row["endTime"]-row["startTime"]
        assert math.isfinite(elapsed) and elapsed>=0
        weights[path]=max(1,math.floor(elapsed/1000+0.5))
assert len(weights)==581
for path in sorted(weights):
    if weights[path]>1: print("  ['%s', %d]," % (path,weights[path]))
```

**Updating:** use a reviewed, complete, successful protected run to construct a new snapshot offline. Check both complete artifact digests, run/attempt, checkout identity and file coverage, then replay against at least one *different, later* run. Never learn from partial/failed hosted runs or used-to-be-green cache, never use a timing entry to add/remove a test or change a timeout. Record the frozen reference, regenerated table, independent holdout comparison, and why heavy-suite regression expectations changed. If an old artifact expires, refresh from a new successful protected run. Keep the two existing independent databases and single worker per runner.

**Performance evidence for this change:** two later holdouts, not used to learn weights, on the 582-file inventory. To estimate post-repartition Vitest time, sum each assigned file's unrounded actual duration from the holdout report, then allocate total residual (sum of the two actual Vitest wall times minus sum of all file durations) evenly per file. New slow/fast estimates: for run 53261787123, 31:35 / 30:20 (old actual 39:47 / 22:09; that run failed tests, use for timings only); for green run 53270486022, 29:46 / 29:15 (old actual 35:58 / 23:03). Estimates neither include queue, DB provisioning and aggregation, nor prove that the new order passes or that a future run will take this long. Compare *actual* per-shard, queue, canonical completion and overall CI time on the PR and after merge; no 4-runner capacity is assumed.
