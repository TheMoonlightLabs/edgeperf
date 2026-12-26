export default function (pi) {
  pi.registerTool({
    name: "edge_bench",
    description: "Run a quick multi-sample HTTP latency benchmark (min/p50/p95/max ms + status + bytes) against a public URL via EdgePerf Bench.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public https:// URL to benchmark" },
        samples: { type: "number", description: "Number of samples (1..10, default 3)" },
      },
      required: ["url"],
    },
    async execute(_toolCallId, params) {
      const { url, samples = 3 } = params || {};
      const res = await fetch("https://an-jude-edgeperf.moonlightlabs.workers.dev/api/bench", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, samples }),
      });
      const data = await res.json();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    },
  });
}
