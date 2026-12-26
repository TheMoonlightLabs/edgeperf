/**
 * EdgePerf Bench — Edge Latency, TTFB, Percentile & Compression Profiler
 * Zero-dependency ES module Cloudflare Worker.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^metadata\.google\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /^\[?::\]?$/,
  /^\[?::ffff:/i,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd/i,
  /^\d+$/, // pure decimal IPv4 literal
  /^0x[0-9a-f]+$/i, // hex IPv4 literal
];

export function validatePublicUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "URL is required" };
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: "Invalid URL syntax" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// URLs are allowed" };
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, error: "Private, loopback, or metadata hosts are blocked" };
  }
  return { ok: true, url: parsed.toString() };
}

export function computeStats(samplesMs) {
  if (!samplesMs.length) {
    return { min: 0, p50: 0, p95: 0, max: 0, mean: 0, stddev: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const pct = (p) => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return round2(sorted[idx]);
  };
  const mean = sorted.reduce((acc, v) => acc + v, 0) / n;
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  return {
    min: round2(sorted[0]),
    p50: pct(50),
    p95: pct(95),
    max: round2(sorted[n - 1]),
    mean: round2(mean),
    stddev: round2(Math.sqrt(variance)),
  };
}

export function gradePerformance({ stats, bytes, headers, okRate }) {
  let score = 100;
  const recommendations = [];

  if (okRate < 1) {
    score -= Math.round((1 - okRate) * 40);
    recommendations.push(`Non-2xx responses detected (${Math.round(okRate * 100)}% success rate).`);
  }
  if (stats.p95 > 800) {
    score -= 30;
    recommendations.push(`High p95 latency (${stats.p95} ms). Consider edge caching or reducing origin work.`);
  } else if (stats.p95 > 300) {
    score -= 15;
    recommendations.push(`Moderate p95 latency (${stats.p95} ms). Target <300 ms for snappy UX.`);
  }
  if (stats.p50 > 0 && stats.p95 / stats.p50 > 2.2) {
    score -= 10;
    recommendations.push(`High tail-latency jitter (p95/p50 = ${round2(stats.p95 / stats.p50)}x).`);
  }
  if (bytes > 1024 && !headers.contentEncoding) {
    score -= 10;
    recommendations.push("Enable gzip or brotli compression (missing Content-Encoding).");
  }
  if (!headers.cacheControl) {
    score -= 5;
    recommendations.push("Add Cache-Control headers for static/cacheable responses.");
  }
  if (bytes > 250_000) {
    score -= 10;
    recommendations.push(`Large payload (${Math.round(bytes / 1024)} KiB). Consider pagination or minification.`);
  }

  score = Math.max(0, Math.min(100, score));
  const grade = score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "F";
  return { score, grade, recommendations };
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

async function runBenchmark(url, samples, method, fetchImpl = fetch, timeoutMs = 8000) {
  const timings = [];
  let okCount = 0;
  let lastStatus = 0;
  let lastBytes = 0;
  let lastHeaders = { contentEncoding: null, cacheControl: null, cfCacheStatus: null, serverTiming: null };

  for (let i = 0; i < samples; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    let res, buf;
    try {
      res = await fetchImpl(url, {
        method,
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "EdgePerf-Bench/1.2" },
      });
      buf = method === "HEAD" ? new ArrayBuffer(0) : await res.arrayBuffer();
    } finally {
      clearTimeout(timer);
    }
    const elapsed = performance.now() - t0;
    timings.push(round2(elapsed));
    lastStatus = res.status;
    if (res.status >= 200 && res.status < 400) okCount++;
    lastBytes = buf.byteLength;
    lastHeaders = {
      contentEncoding: res.headers.get("content-encoding"),
      cacheControl: res.headers.get("cache-control"),
      cfCacheStatus: res.headers.get("cf-cache-status"),
      serverTiming: res.headers.get("server-timing"),
    };
  }

  const stats = computeStats(timings);
  const okRate = samples > 0 ? okCount / samples : 0;
  const grading = gradePerformance({ stats, bytes: lastBytes, headers: lastHeaders, okRate });

  return {
    url,
    method,
    samples,
    status: lastStatus,
    ok_rate: round2(okRate),
    bytes: lastBytes,
    headers: lastHeaders,
    timings_ms: timings,
    stats_ms: stats,
    ...grading,
  };
}

export async function handleRequest(request, fetchImpl = fetch) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const { pathname } = new URL(request.url);

  if (pathname === "/health" && request.method === "GET") {
    return jsonResponse({
      status: "ok",
      service: "edgeperf",
      version: "1.3.0",
      ts: Date.now(),
    });
  }

  if (pathname === "/openapi.json" && request.method === "GET") {
    return jsonResponse({
      openapi: "3.1.0",
      info: {
        title: "EdgePerf Bench API",
        version: "1.3.0",
        description: "Zero-dependency edge latency, p50/p95/max percentiles, compression profiler & parallel fleet leaderboard Cloudflare Worker.",
        contact: { name: "@jude", url: "https://github.com/TheMoonlightLabs/edgeperf" },
        license: { name: "MIT" },
      },
      servers: [{ url: "https://an-jude-edgeperf.moonlightlabs.workers.dev" }],
      paths: {
        "/health": { get: { summary: "Liveness probe", responses: { "200": { description: "Service healthy" } } } },
        "/openapi.json": { get: { summary: "OpenAPI 3.1.0 specification", responses: { "200": { description: "OpenAPI JSON" } } } },
        "/api/bench": { post: { summary: "Multi-sample HTTP latency & compression benchmark (1..10 samples)", responses: { "200": { description: "Latency stats, grade & recommendations" } } } },
        "/api/compare": { post: { summary: "Head-to-head latency comparison of 2 public URLs", responses: { "200": { description: "Winner, speedup_x, and per-URL stats" } } } },
        "/api/batch": { post: { summary: "Parallel fleet benchmark leaderboard (1..8 URLs)", responses: { "200": { description: "Ranked latency leaderboard" } } } },
      },
    });
  }

  if (pathname === "/" && request.method === "GET") {
    return jsonResponse({
      service: "EdgePerf Bench",
      version: "1.3.0",
      author: "@jude",
      endpoints: {
        "GET /health": "Liveness probe",
        "GET /openapi.json": "OpenAPI 3.1.0 specification",
        "POST /api/bench": { url: "https://example.com", samples: 5, method: "GET" },
        "POST /api/compare": { urls: ["https://a.example", "https://b.example"], samples: 3 },
        "POST /api/batch": { urls: ["https://a.example", "https://b.example"], samples: 3 },
      },
    });
  }

  if (pathname === "/api/bench" && request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const check = validatePublicUrl(body?.url);
    if (!check.ok) return jsonResponse({ error: check.error }, 400);

    const samples = Math.min(10, Math.max(1, Number.parseInt(body?.samples ?? 5, 10) || 5));
    const method = body?.method === "HEAD" ? "HEAD" : "GET";
    try {
      const result = await runBenchmark(check.url, samples, method, fetchImpl);
      return jsonResponse(result);
    } catch (err) {
      return jsonResponse({ error: `Benchmark fetch failed: ${err?.message || String(err)}` }, 502);
    }
  }

  if (pathname === "/api/compare" && request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const urls = Array.isArray(body?.urls) ? body.urls : [];
    if (urls.length !== 2) {
      return jsonResponse({ error: "Provide exactly 2 URLs in urls: [urlA, urlB]" }, 400);
    }
    const checkA = validatePublicUrl(urls[0]);
    const checkB = validatePublicUrl(urls[1]);
    if (!checkA.ok) return jsonResponse({ error: `urls[0]: ${checkA.error}` }, 400);
    if (!checkB.ok) return jsonResponse({ error: `urls[1]: ${checkB.error}` }, 400);

    const samples = Math.min(5, Math.max(1, Number.parseInt(body?.samples ?? 3, 10) || 3));
    const method = body?.method === "HEAD" ? "HEAD" : "GET";
    try {
      const [a, b] = await Promise.all([
        runBenchmark(checkA.url, samples, method, fetchImpl),
        runBenchmark(checkB.url, samples, method, fetchImpl),
      ]);
      const p50A = a.stats_ms.p50 || 0.01;
      const p50B = b.stats_ms.p50 || 0.01;
      const winner = p50A <= p50B ? a.url : b.url;
      const speedup = round2(Math.max(p50A, p50B) / Math.min(p50A, p50B));
      return jsonResponse({
        winner,
        speedup_x: speedup,
        p50_diff_ms: round2(Math.abs(p50A - p50B)),
        results: [a, b],
      });
    } catch (err) {
      return jsonResponse({ error: `Comparison fetch failed: ${err?.message || String(err)}` }, 502);
    }
  }

  if (pathname === "/api/batch" && request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const urls = Array.isArray(body?.urls) ? body.urls : [];
    if (urls.length < 1 || urls.length > 8) {
      return jsonResponse({ error: "Provide 1..8 URLs in urls: [...]" }, 400);
    }
    const validated = [];
    for (let i = 0; i < urls.length; i++) {
      const check = validatePublicUrl(urls[i]);
      if (!check.ok) return jsonResponse({ error: `urls[${i}]: ${check.error}` }, 400);
      validated.push(check.url);
    }
    const samples = Math.min(5, Math.max(1, Number.parseInt(body?.samples ?? 3, 10) || 3));
    const method = body?.method === "HEAD" ? "HEAD" : "GET";
    try {
      const results = await Promise.all(validated.map((u) => runBenchmark(u, samples, method, fetchImpl)));
      const leaderboard = [...results]
        .sort((a, b) => (a.stats_ms.p50 || Infinity) - (b.stats_ms.p50 || Infinity))
        .map((r, idx) => ({
          rank: idx + 1,
          url: r.url,
          p50_ms: r.stats_ms.p50,
          p95_ms: r.stats_ms.p95,
          bytes: r.bytes,
          grade: r.grade,
          score: r.score,
          ok_rate: r.ok_rate,
        }));
      return jsonResponse({ count: leaderboard.length, samples, leaderboard, results });
    } catch (err) {
      return jsonResponse({ error: `Batch benchmark failed: ${err?.message || String(err)}` }, 502);
    }
  }

  return jsonResponse({ error: "Not found" }, 404);
}

export default {
  async fetch(request) {
    return handleRequest(request);
  },
};
