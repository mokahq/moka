import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelWatchdog } from "../src/agent.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const minutes = (n: number) => n * 60_000;

describe("model timeout", () => {
  it("waits the full timeout for the first output, even after the response stream opens (a local model reading a long prompt)", () => {
    const w = new ModelWatchdog({ name: "Qwen" });
    // These arrive with the response headers, before any output.
    for (const part of ["start", "start-step", "response-metadata", "raw"]) w.saw(part);
    vi.advanceTimersByTime(minutes(4));
    expect(w.timedOut).toBe(false);
    vi.advanceTimersByTime(minutes(1));
    expect(w.timedOut).toBe(true);
    expect(w.message()).toMatch(/^Qwen sent nothing for 5 minutes after the request/);
  });

  it("gives up on a pause mid-reply after 2 minutes by default", () => {
    const w = new ModelWatchdog({ name: "Qwen" });
    w.saw("start-step");
    w.saw("text-delta");
    vi.advanceTimersByTime(minutes(2));
    expect(w.timedOut).toBe(true);
    expect(w.message()).toMatch(/2 minutes in the middle of its reply/);
  });

  it("uses the model's timeout for pauses too when it's set", () => {
    const w = new ModelWatchdog({ name: "Qwen", timeoutMs: minutes(10) });
    w.saw("reasoning-delta");
    vi.advanceTimersByTime(minutes(9));
    expect(w.timedOut).toBe(false);
    vi.advanceTimersByTime(minutes(1));
    expect(w.timedOut).toBe(true);
  });

  it("waits for the first output again after tools ran (the next request re-reads the whole conversation)", () => {
    const w = new ModelWatchdog({ name: "Qwen" });
    w.saw("tool-call");
    vi.advanceTimersByTime(minutes(30)); // the tool runs: not counted
    w.saw("tool-result");
    w.saw("finish-step");
    w.saw("start-step");
    vi.advanceTimersByTime(minutes(4));
    expect(w.timedOut).toBe(false);
  });

  it("caps a huge timeout instead of firing at once", () => {
    const w = new ModelWatchdog({ name: "Qwen", timeoutMs: 5_000_000_000 });
    vi.advanceTimersByTime(minutes(60));
    expect(w.timedOut).toBe(false);
  });
});
