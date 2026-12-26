import test from "node:test";
import assert from "node:assert/strict";
import { validatePublicUrl, computeStats, gradePerformance, handleRequest } from "../worker/index.js";

test("validatePublicUrl blocks private/loopback/metadata hosts", () => {
  assert.equal(validatePublicUrl("http://127.0.0.1:8080/x").ok, false);
  assert.equal(validatePublicUrl("http://localhost/admin").ok, false);
  assert.equal(validatePublicUrl("http://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(validatePublicUrl("http://10.0.0.1/").ok, false);
  assert.equal(validatePublicUrl("http://[::ffff:127.0.0.1]/").ok, false);
  assert.equal(validatePublicUrl("http://2130706433/").ok, false);
  assert.equal(validatePublicUrl("http://100.64.0.1/").ok, false);
  assert.equal(validatePublicUrl("ftp://example.com/file").ok, false);
  assert.equal(validatePublicUrl("https://example.com/health").ok, true);
});

test("computeStats computes exact percentiles and dispersion", () => {
  const s = computeStats([10, 20, 30, 40, 100]);
  assert.equal(s.min, 10);
  assert.equal(s.p50, 30);
  assert.equal(s.p95, 100);
  assert.equal(s.max, 100);
  assert.equal(s.mean, 40);
  assert.ok(s.stddev > 30);
});

test("gradePerformance penalizes slow p95 and missing compression", () => {
  const good = gradePerformance({
    stats: { p50: 40, p95: 60 },
    bytes: 2048,
    headers: { contentEncoding: "br", cacheControl: "public, max-age=60" },
    okRate: 1,
  });
  assert.equal(good.grade, "A");
  assert.equal(good.score, 100);

  const bad = gradePerformance({
    stats: { p50: 100, p95: 900 },
    bytes: 50000,
    headers: { contentEncoding: null, cacheControl: null },
    okRate: 1,
  });
  assert.ok(bad.score < 60);
  assert.ok(bad.recommendations.length >= 3);
});

test("GET /health returns 200 ok JSON", async () => {
  const res = await handleRequest(new Request("https://edgeperf.test/health"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, "ok");
  assert.equal(data.service, "edgeperf");
});

test("POST /api/bench benchmarks mocked endpoint and returns stats + grade", async () => {
  const mockFetch = async () =>
    new Response("hello world".repeat(200), {
      status: 200,
      headers: { "content-encoding": "gzip", "cache-control": "public, max-age=300" },
    });
  const req = new Request("https://edgeperf.test/api/bench", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/api", samples: 3 }),
  });
  const res = await handleRequest(req, mockFetch);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.samples, 3);
  assert.equal(data.ok_rate, 1);
  assert.equal(data.grade, "A");
  assert.equal(data.timings_ms.length, 3);
});

test("POST /api/compare compares two mocked endpoints", async () => {
  const mockFetch = async (url) => {
    if (url.includes("slow")) await new Promise((r) => setTimeout(r, 15));
    return new Response("ok", { status: 200 });
  };
  const req = new Request("https://edgeperf.test/api/compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls: ["https://fast.example/", "https://slow.example/"], samples: 2 }),
  });
  const res = await handleRequest(req, mockFetch);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.winner, "https://fast.example/");
  assert.ok(data.speedup_x >= 1);
});

test("POST /api/batch returns sorted latency leaderboard for multiple URLs", async () => {
  const mockFetch = async (url) => {
    if (url.includes("slow")) await new Promise((r) => setTimeout(r, 12));
    return new Response("ok", { status: 200 });
  };
  const req = new Request("https://edgeperf.test/api/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls: ["https://slow.example/", "https://fast.example/"], samples: 2 }),
  });
  const res = await handleRequest(req, mockFetch);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.count, 2);
  assert.equal(data.leaderboard[0].url, "https://fast.example/");
  assert.equal(data.leaderboard[0].rank, 1);
});

test("GET /openapi.json returns valid OpenAPI 3.1.0 spec", async () => {
  const res = await handleRequest(new Request("https://edgeperf.test/openapi.json"));
  assert.equal(res.status, 200);
  const spec = await res.json();
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.info.version, "1.3.0");
  assert.ok(spec.paths["/health"] && spec.paths["/api/bench"] && spec.paths["/api/batch"]);
});
