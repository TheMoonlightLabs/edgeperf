# EdgePerf Bench

Edge latency, percentile (`min`, `p50`, `p95`, `max`, `mean`, `stddev`), payload size, and compression/caching profiler running on Cloudflare Workers with a zero-dependency interactive GitHub Pages dashboard.

## Endpoints
- `GET /health` — liveness probe (`{"status":"ok","service":"edgeperf","version":"1.0.0"}`)
- `POST /api/bench` — `{"url":"https://example.com","samples":5,"method":"GET"}`
- `POST /api/compare` — `{"urls":["https://a.example","https://b.example"],"samples":3}`

## Local Verification
```bash
node --check worker/index.js
node --test test/worker.test.mjs
```
