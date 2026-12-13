/* Static dependency scenarios. No requests leave the viewer. */
(() => {
  const fixes = {
    handler: ["Roll back the failing function", "Restore the last working implementation, reproduce the failing input in a regression test and canary the change."],
    api: ["Route to healthy instances", "Drain unhealthy instances, roll back the bad build and check readiness before restoring traffic."],
    client: ["Restore the last working client", "Roll back the release, purge stale assets and check compatibility with the API."],
    lb: ["Fail over the ingress", "Switch to a healthy standby and verify routing and health checks."],
    db: ["Promote a healthy standby", "Fence the old writer, verify replication and reconnect the pool. Reconcile uncertain writes before retrying."],
    table: ["Restore table access", "Check locks and schema changes. Roll back the incompatible migration or restore a verified copy, then validate reads and writes."],
    workers: ["Restart consumers and replay", "Preserve queued work, repair the consumer and replay with deduplication. Check the backlog drains."],
    ext: ["Switch to a healthy provider", "Bound timeouts and open the circuit. Validate a compatible fallback and reconcile pending operations before retrying."],
    cache: ["Bypass the cache", "Limit concurrent misses and check database headroom before sending reads to the primary."],
    replica: ["Reroute reads", "Remove the unhealthy replica and verify the remaining readers can carry the load."],
  };

  function index(graph) {
    const nodes = new Map(graph.nodes.map(n => [n.id, n]));
    const incoming = new Map();
    for (const e of graph.edges) {
      if (e.kind === "tests") continue;
      if (!incoming.has(e.target)) incoming.set(e.target, []);
      incoming.get(e.target).push(e);
    }
    return { nodes, incoming };
  }

  // Traverse backwards once per mode. Prefer a synchronous path when both exist.
  function upstream(idx, ids, readOnly = false) {
    const sync = new Map(), async = new Map();
    const queue = ids.map(id => [id, false, null]);
    for (let i = 0; i < queue.length; i++) {
      const [id, delayed, next] = queue[i];
      const paths = delayed ? async : sync;
      if (paths.has(id)) continue;
      paths.set(id, next);
      for (const edge of idx.incoming.get(id) || []) {
        if (readOnly && !next && edge.kind !== "reads") continue;
        queue.push([edge.source, delayed || edge.kind === "enqueues", {id, next}]);
      }
    }
    return {sync, async};
  }

  function impact(idx, sys, target) {
    const {kind, ids} = target;
    const paths = upstream(idx, ids, kind === "cache" || kind === "replica");
    const rows = sys.costs.map(({e, w, c}) => {
      let hit = paths.sync.has(e.id), delayed = !hit && paths.async.has(e.id);
      if (kind === "workers") {
        delayed = hit || delayed || Boolean(c.jobs) || (target.queued && c.ext.length > 0);
        hit = false;
      }
      if (kind === "ext" && target.queued && hit) { delayed = true; hit = false; }
      const chain = [e.name];
      for (let link = paths.sync.get(e.id) || paths.async.get(e.id); link; link = link.next)
        chain.push(idx.nodes.get(link.id)?.name || link.id);
      return {e, w, hit, delayed, chain};
    });
    const affected = rows.filter(x => x.hit || x.delayed);
    const callers = upstream(idx, affected.map(x => x.e.id));
    const screens = [...callers.sync.keys()].map(id => idx.nodes.get(id)).filter(n => n?.kind === "page");
    return {rows, affected, screens};
  }

  // Only requests surviving the baseline can fail again. Delayed jobs do not count as HTTP errors.
  function compare(rows, baseline, rps, severity, recovery, spareRps = Infinity) {
    const share = key => rows.reduce((sum, x) => sum + (x[key] ? x.w : 0), 0);
    const stage = fraction => {
      const fail = baseline + (1 - baseline) * share("hit") * fraction;
      return {fail, failed: rps * fail, delayed: rps * (1 - baseline) * share("delayed") * fraction};
    };
    const before = stage(severity);
    const exposed = rps * (1 - baseline) * (share("hit") + share("delayed")) * severity;
    const restored = exposed > 0 ? Math.min(recovery, spareRps / exposed) : 0;
    return [before, stage(severity * (1 - restored))];
  }
  const api = {index, impact, compare, fixes};
  if (typeof module !== "undefined") module.exports = api;
  else window.keelFailures = api;
})();
