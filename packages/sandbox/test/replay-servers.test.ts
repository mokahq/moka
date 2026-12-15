import { describe, expect, it } from "vitest";
import { mergeDuplicateReplays, replayOf, separateReplays, serverLabel, swapInReplay, swapOutReplay } from "../web/src/servers";

const replay = (id: string, file: string) => ({ id, name: "filesystem (replay)", transport: "stdio", command: "moka:mock", args: [file] }) as any;

describe("replay servers", () => {
  it("merges replays of the same recording and points workspaces at the one kept", () => {
    const config = {
      version: 1,
      llms: [],
      mcpServers: [{ id: "fs", name: "filesystem", transport: "stdio", command: "npx", args: ["fs"] }, replay("mock-fs", "/r/a.jsonl"), replay("mock-fs-2", "/r/a.jsonl"), replay("mock-fs-3", "/r/b.jsonl")],
      workspaces: [
        { id: "w1", name: "One", mcpServerIds: ["fs", "mock-fs", "mock-fs-2"], skillIds: [] },
        { id: "w2", name: "Two", mcpServerIds: ["mock-fs-2", "mock-fs-3"], skillIds: [] },
      ],
    } as any;
    const { config: next, removed } = mergeDuplicateReplays(config);
    expect(removed).toEqual(["mock-fs-2"]);
    expect(next.mcpServers.map((s: any) => s.id)).toEqual(["fs", "mock-fs", "mock-fs-3"]);
    expect(next.workspaces.map((w: any) => w.mcpServerIds)).toEqual([["fs", "mock-fs"], ["mock-fs", "mock-fs-3"]]);
    expect(mergeDuplicateReplays(next).removed).toEqual([]);
  });

  it("tells servers with the same name apart by id, and leaves unique names alone", () => {
    const servers = [{ id: "fs", name: "filesystem" }, { id: "mock-fs", name: "filesystem (replay)" }, { id: "mock-fs-3", name: "filesystem (replay)" }];
    expect(servers.map((s) => serverLabel(s, servers))).toEqual(["filesystem", "filesystem (replay) · mock-fs", "filesystem (replay) · mock-fs-3"]);
    // A replay says when its recording was made.
    const replays = [replay("a", "/r/moka-demo/2026-12-07T04-26-11-106Z.jsonl"), replay("b", "/r/moka-demo/2026-12-09T18-02-00-000Z.jsonl")];
    const at = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    expect(replays.map((s) => serverLabel(s, replays))).toEqual([`filesystem (replay) · ${at("2026-12-07T04:26:11.106Z")}`, `filesystem (replay) · ${at("2026-12-09T18:02:00Z")}`]);
  });

  it("stands in for the live server instead of running next to it, and swaps back", () => {
    const live = { id: "filesystem", name: "filesystem", transport: "stdio", command: "npx", args: ["fs"] };
    const a = replay("mock-a", "/Users/me/.moka/recordings/filesystem/2026-12-05T03-07-52-122Z.jsonl");
    const b = replay("mock-b", "/Users/me/.moka/recordings/filesystem/2026-12-06T10-00-00-000Z.jsonl");
    const other = replay("mock-bash", "/Users/me/.moka/recordings/bash/2026-12-06T10-00-00-000Z.jsonl");
    const config = { version: 1, llms: [], mcpServers: [live, a, b, other], workspaces: [{ id: "w", name: "W", mcpServerIds: ["demo", "filesystem", "bash"], skillIds: [] }] } as any;
    expect(replayOf(a, config.mcpServers)).toBe("filesystem");
    expect(replayOf(other, config.mcpServers)).toBeUndefined(); // no live "bash" server in this config

    // The replay takes the live server's place.
    const withA = swapInReplay(config, "w", "mock-a");
    expect(withA.workspaces[0].mcpServerIds).toEqual(["demo", "mock-a", "bash"]);
    // Another recording of the same server replaces the first replay, not adds to it.
    const withB = swapInReplay(withA, "w", "mock-b");
    expect(withB.workspaces[0].mcpServerIds).toEqual(["demo", "bash", "mock-b"]);
    // Back to the live server.
    expect(swapOutReplay(withB, "w", "mock-b").workspaces[0].mcpServerIds).toEqual(["demo", "bash", "filesystem"]);
  });

  it("takes replays out of workspaces that also have their live server (configs from before)", () => {
    const live = { id: "filesystem", name: "filesystem", transport: "stdio", command: "npx", args: ["fs"] };
    const a = replay("mock-a", "/r/filesystem/2026-12-05T03-07-52-122Z.jsonl");
    const config = {
      version: 1,
      llms: [],
      mcpServers: [live, a],
      workspaces: [
        { id: "w1", name: "Both", mcpServerIds: ["filesystem", "mock-a"], skillIds: [] },
        { id: "w2", name: "Replay only", mcpServerIds: ["mock-a"], skillIds: [] },
      ],
    } as any;
    const { config: next, removed } = separateReplays(config);
    expect(removed).toEqual([{ workspace: "Both", server: "filesystem (replay)" }]);
    expect(next.workspaces.map((w: any) => w.mcpServerIds)).toEqual([["filesystem"], ["mock-a"]]);
    expect(next.mcpServers).toHaveLength(2); // still in Settings
    expect(separateReplays(next).removed).toEqual([]);
  });
});
