import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startSandbox } from "../src/index.js";
import { readRecording } from "../src/server.js";

const line = (o: unknown) => JSON.stringify(o);
const RECORDING = [
  line({ type: "start", v: 1, t: 1000, name: "filesystem", command: "npx", args: ["fs-server"] }),
  line({ type: "msg", t: 1001, dir: "out", msg: { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25" } } }),
  line({ type: "msg", t: 1040, dir: "in", msg: { jsonrpc: "2.0", id: 0, result: { serverInfo: { name: "fs" } } } }),
  line({ type: "msg", t: 1041, dir: "out", msg: { jsonrpc: "2.0", method: "notifications/initialized" } }),
  line({ type: "msg", t: 1100, dir: "out", msg: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_file", arguments: { path: "a.txt" } } } }),
  // The server asks Moka something with its own id 1 meanwhile: not mixed up with Moka's request 1.
  line({ type: "msg", t: 1110, dir: "in", msg: { jsonrpc: "2.0", id: 1, method: "elicitation/create", params: { message: "Allow?" } } }),
  line({ type: "msg", t: 1120, dir: "out", msg: { jsonrpc: "2.0", id: 1, result: { action: "accept" } } }),
  line({ type: "msg", t: 1350, dir: "in", msg: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "hello" }] } } }),
  line({ type: "msg", t: 1400, dir: "out", msg: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "write_file", arguments: {} } } }),
  line({ type: "msg", t: 1410, dir: "in", msg: { jsonrpc: "2.0", id: 2, error: { code: -32602, message: "path is required" } } }),
  "not json",
].join("\n");

describe("recordings", () => {
  it("pairs each request with its answer, in both directions", () => {
    const { start, calls } = readRecording(RECORDING);
    expect(start).toMatchObject({ command: "npx" });
    expect(calls.map((c) => [c.dir, c.method, c.target, c.ms])).toEqual([
      ["out", "initialize", undefined, 39],
      ["out", "notifications/initialized", undefined, undefined],
      ["out", "tools/call", "read_file", 250],
      ["in", "elicitation/create", undefined, 10],
      ["out", "tools/call", "write_file", 10],
    ]);
    expect(calls[2]).toMatchObject({ at: 100, params: { arguments: { path: "a.txt" } }, result: { content: [{ text: "hello" }] } });
    expect(calls[3]!.result).toEqual({ action: "accept" });
    expect(calls[4]!.error).toEqual({ code: -32602, message: "path is required" });
    expect(calls[1]!.notification).toBe(true);
  });

  it("serves a recording from the recordings folder, and nothing outside it", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "moka-rec-"));
    mkdirSync(path.join(home, "recordings", "fs"), { recursive: true });
    const file = path.join(home, "recordings", "fs", "2026-12-07.jsonl");
    writeFileSync(file, RECORDING);
    writeFileSync(path.join(home, "secret.jsonl"), RECORDING);
    const configPath = path.join(home, "moka.json");
    writeFileSync(configPath, JSON.stringify({ version: 1, llms: [], mcpServers: [], workspaces: [{ id: "w", name: "W", mcpServerIds: [], skillIds: [] }] }));
    const sb = await startSandbox({ port: 0, configPath, token: false, env: { ...process.env, MOKA_HOME: home }, ui: false });
    try {
      const get = (f: string) => fetch(`http://127.0.0.1:${sb.port}/api/recordings/view?file=${encodeURIComponent(f)}`);
      const ok = await get(file);
      expect((await ok.json()).calls).toHaveLength(5);
      expect((await get(path.join(home, "recordings", "..", "secret.jsonl"))).status).toBe(400);
      expect((await get("/etc/passwd")).status).toBe(400);
    } finally {
      await sb.close();
    }
  }, 30_000);
});
