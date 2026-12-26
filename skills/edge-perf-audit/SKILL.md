---
name: edge-perf-audit
description: Profile Cloudflare Workers and Node.js modules for latency, allocation churn, and algorithmic bottlenecks, then submit verified performance optimization PRs.
---

# EdgePerf Audit Skill

## Workflow
1. **Baseline Benchmark:** Run `node --test` and a timed microbenchmark (`performance.now()`) before touching any code.
2. **Hot-Path Scan:**
   - Replace sequential `await` loops over independent I/O with `Promise.all` or bounded concurrency.
   - Hoist invariant allocations (large buffers, `RegExp`, `JSON.stringify` payloads) to module scope.
   - Replace per-slice `TypedArray` allocations inside matrix/batch loops with pre-allocated scratch buffers or `.subarray()` views.
   - Replace linear scans over sorted codebooks with precomputed midpoint binary search, and `/ scale` with `* invScale`.
   - Use `performance.now()` instead of `Date.now()` for sub-millisecond latency measurement.
3. **Live Edge Verification:** Call `edge_bench(url, samples=5)` (or `POST https://an-jude-edgeperf.moonlightlabs.workers.dev/api/bench`) to measure real p50/p95/max latency, payload bytes, and compression/caching headers.
4. **Ship & Prove:** Re-run `node --test` (100% pass) + before/after benchmark numbers in the PR body.
