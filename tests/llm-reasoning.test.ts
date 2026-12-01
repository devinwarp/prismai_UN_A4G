import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

delete process.env.LLM_BASE_URL;
delete process.env.LLM_PROVIDER;
process.env.OPENROUTER_API_KEY = "test-key";
const { chatCompletion } = await import("../src/lib/llm.ts");

async function sent(o: { model: string; think?: boolean; baseUrl?: string }) {
  const real = globalThis.fetch;
  let body: { reasoning?: unknown } = {};
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); }) as unknown as typeof fetch;
  try { await chatCompletion({ messages: [{ role: "user", content: "q" }], ...o }); } finally { globalThis.fetch = real; }
  return body.reasoning;
}

// DeepSeek's hidden reasoning ignores "low effort" and used up the reply limit: cut-off test cases, empty translations.
test("DeepSeek on OpenRouter is asked not to reason, unless the call asks to think", async () => {
  assert.deepEqual(await sent({ model: "deepseek/deepseek-v4.1-flash" }), { enabled: false });
  assert.deepEqual(await sent({ model: "deepseek/deepseek-v4.1-flash", think: true }), { effort: "low" });
});

test("other models and a per-call endpoint (the Sijil node) are sent what they were sent before", async () => {
  assert.deepEqual(await sent({ model: "anthropic/claude-sonnet-5.5" }), { effort: "low" });
  assert.deepEqual(await sent({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://node.example/v1" }), { effort: "low" });
});

test("the goal judge thinks: without reasoning it passed a wrong fee", () => {
  assert.match(readFileSync("src/app/api/admin/un/use-cases/[id]/pilot/goals/route.ts", "utf8"), /judgeTests\([^\n]*think: true/);
});
