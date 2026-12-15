import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { clearContextWindowCache } from "@mokalabs/core";
import { startSandbox } from "../src/index.js";

const WINDOW = 12_000;

/** A model server with a small window that, like vLLM or MTPLX, refuses a prompt that's too big and says how big its window is. */
async function smallModel() {
  const sent: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.method === "GET") return void res.end("{}");
    const body = JSON.parse(raw);
    sent.push(body);
    const tokens = Math.ceil(raw.length / 3);
    if (tokens > WINDOW) {
      res.writeHead(400, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ error: { message: `This model's maximum context length is ${WINDOW} tokens, but the prompt alone has ${tokens} tokens, leaving no room to generate. Reduce the prompt.`, type: "invalid_request_error", code: "context_length_exceeded" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (o: unknown) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "small", ...(o as object) })}\n\n`);
    const answered = body.messages.some((m: any) => m.role === "tool");
    if (!answered) {
      send({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${sent.length}`, type: "function", function: { name: "browser__browser_snapshot", arguments: "{}" } }] } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    } else {
      send({ choices: [{ index: 0, delta: { role: "assistant", content: "The page is a long list of sections." } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, sent, close: () => server.close() };
}

describe("a tool result bigger than the model's context window", () => {
  it("says which result filled it, learns the window from the server's error, and fits the retry", async () => {
    clearContextWindowCache({ reported: true });
    const model = await smallModel();
    const home = mkdtempSync(path.join(os.tmpdir(), "moka-huge-"));
    const configPath = path.join(home, "moka.json");
    const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "huge-page-server.mjs");
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      llms: [{ id: "s", name: "Small", provider: "openai-compatible", model: "small-1", baseURL: model.url }],
      mcpServers: [{ id: "browser", name: "Browser", transport: "stdio", command: process.execPath, args: [fixture] }],
      workspaces: [{ id: "w", name: "W", llmId: "s", mcpServerIds: ["browser"], skillIds: [], formatHints: false }],
    }));
    const sb = await startSandbox({ port: 0, configPath, token: false, env: { ...process.env, MOKA_HOME: home }, ui: false });
    try {
      const ask = async () => {
        const chunks: any[] = [];
        for await (const c of sb.engine.chat({ messages: [{ role: "user", content: "What's on the page?" }] })) chunks.push(c);
        return chunks;
      };
      // First time the window isn't known: the request after the snapshot fails. The error blames the snapshot, not "the conversation".
      const first = await ask();
      const error = first.at(-1);
      expect(error).toMatchObject({ type: "error", errorKind: "context-overflow" });
      expect(error.message).toMatch(/of which ≈[\d.,k]+ is one browser_snapshot result/);
      expect(error.message).toMatch(/Moka now knows this window and cuts oversized tool results to fit it: Retry should go through/);
      expect(error.message).toMatch(/The server reports a 12k-token context window/);

      // Retry: the snapshot is cut to fit, start and end kept, and the run finishes.
      const second = await ask();
      expect(second.find((c) => c.type === "error")).toBeUndefined();
      expect(second.map((c) => (c.type === "text" ? c.text : "")).join("")).toBe("The page is a long list of sections.");
      const last = model.sent.at(-1);
      const toolMessage = last.messages.find((m: any) => m.role === "tool");
      expect(toolMessage.content).toMatch(/^### Page/);
      expect(toolMessage.content).toMatch(/Moka cut about [\d,]+ tokens from the middle of this browser__browser_snapshot result/);
      expect(toolMessage.content).toMatch(/END OF PAGE/);
      expect(JSON.stringify(last).length / 3).toBeLessThan(WINDOW);
      // The chat still has the whole result.
      const result = second.find((c) => c.type === "tool-result");
      expect(JSON.stringify(result.output)).toMatch(/Section 3999/);
      expect(sb.engine.bus.history().some((e) => e.kind === "log" && /cut browser__browser_snapshot/.test(e.title))).toBe(true);
    } finally {
      await sb.close();
      model.close();
      clearContextWindowCache({ reported: true });
    }
  }, 60_000);
});
