import { describe, expect, it } from "vitest";
import { cutText, fitToolResults, largestToolResult, reportedContextWindow } from "../src/fit-results.js";
import type { ModelMessage } from "ai";

const toolMessage = (id: string, tool: string, output: any): ModelMessage => ({ role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: tool, output }] }) as any;
const big = (n: number) => Array.from({ length: n }, (_, i) => `- row ${i} of the snapshot`).join("\n");

describe("fitting tool results into the context window", () => {
  const messages: ModelMessage[] = [
    { role: "user", content: "Look at the page" },
    toolMessage("a", "browser_snapshot", { type: "text", value: big(20000) }),
    toolMessage("b", "get_time", { type: "text", value: "12:00" }),
    toolMessage("c", "list_files", { type: "json", value: { files: big(2000).split("\n") } }),
  ];

  it("leaves messages that fit alone", () => {
    expect(fitToolResults(messages, 10_000_000)).toEqual({ messages, trimmed: [] });
  });

  it("cuts the biggest result first, keeps its start and end, and leaves small ones and the original alone", () => {
    const { messages: out, trimmed } = fitToolResults(messages, 30_000);
    expect(trimmed.map((t) => t.tool)).toEqual(["browser_snapshot"]);
    const text = (out[1] as any).content[0].output.value as string;
    expect(text.startsWith("- row 0 of the snapshot")).toBe(true);
    expect(text.endsWith("- row 19999 of the snapshot")).toBe(true);
    expect(text).toMatch(/Moka cut about [\d,]+ tokens from the middle of this browser_snapshot result/);
    expect((out[2] as any).content[0].output.value).toBe("12:00");
    expect(Math.ceil(JSON.stringify(out).length / 4) * 1.3).toBeLessThanOrEqual(30_000);
    expect((messages[1] as any).content[0].output.value.length).toBeGreaterThan(text.length); // not mutated
  });

  it("cuts more than one result when one isn't enough, JSON included", () => {
    const { messages: out, trimmed } = fitToolResults(messages, 4_000);
    expect(trimmed.map((t) => t.tool)).toEqual(["browser_snapshot", "list_files"]);
    expect((out[3] as any).content[0].output.type).toBe("text");
  });

  it("cuts the text of MCP content and keeps images", () => {
    const content = toolMessage("d", "browser_take_screenshot", { type: "content", value: [{ type: "text", text: big(20000) }, { type: "file", data: "iVBOR", mediaType: "image/png" }] });
    const { messages: out } = fitToolResults([content], 3_000);
    const value = (out[0] as any).content[0].output.value;
    expect(value[1]).toEqual({ type: "file", data: "iVBOR", mediaType: "image/png" });
    expect(value[0].text.length).toBeLessThan(big(20000).length);
  });

  it("names the biggest result", () => {
    expect(largestToolResult(messages)?.tool).toBe("browser_snapshot");
    expect(cutText("short", 100, "x")).toBe("short");
  });

  it("reads the window a server reports when the prompt is too big", () => {
    expect(reportedContextWindow("This model's maximum context length is 262144 tokens, but the prompt alone has 268324 tokens")).toBe(262144);
    expect(reportedContextWindow("This model's maximum context length is 8192 tokens. However, your messages resulted in 9001 tokens.")).toBe(8192);
    expect(reportedContextWindow("The number of tokens to keep from the initial prompt is greater than the context length.")).toBeUndefined();
  });
});
