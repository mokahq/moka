import type { McpServerConfig, MokaConfig } from "./types";

type Named = Pick<McpServerConfig, "id" | "name"> & Partial<Pick<McpServerConfig, "command" | "args">>;

/** When a replay's recording was made, from its file name (`2026-12-07T04-26-11-106Z.jsonl`). */
export function recordedAt(server: Named): string | undefined {
  if (server.command !== "moka:mock") return undefined;
  const m = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z\.jsonl$/.exec(server.args?.[0] ?? "");
  if (!m) return undefined;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5] ?? "000"}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * A server's name, told apart from others with the same name: a replay by when
 * its recording was made, anything else by its id.
 */
export function serverLabel(server: Named, servers: Named[]): string {
  if (!servers.some((s) => s.id !== server.id && s.name === server.name)) return server.name;
  return `${server.name} · ${recordedAt(server) ?? server.id}`;
}

/**
 * Replay servers made more than once from the same recording (before Replay
 * reused them) are the same server: keep the first, point workspaces at it.
 */
export function mergeDuplicateReplays(config: MokaConfig): { config: MokaConfig; removed: string[] } {
  const keep = new Map<string, string>();
  const replaced = new Map<string, string>();
  for (const s of config.mcpServers) {
    if (s.command !== "moka:mock" || !s.args?.[0]) continue;
    const key = JSON.stringify([s.args, s.env ?? null]);
    const first = keep.get(key);
    if (first) replaced.set(s.id, first);
    else keep.set(key, s.id);
  }
  if (!replaced.size) return { config, removed: [] };
  return {
    removed: [...replaced.keys()],
    config: {
      ...config,
      mcpServers: config.mcpServers.filter((s) => !replaced.has(s.id)),
      workspaces: config.workspaces.map((w) => ({ ...w, mcpServerIds: [...new Set(w.mcpServerIds.map((id) => replaced.get(id) ?? id))] })),
    },
  };
}

/** A recording lives in a folder named after the server it recorded (its id, made file-safe). */
const folderOf = (file: string) => file.split(/[\\/]/).slice(-2, -1)[0] ?? "";
const safeId = (id: string) => id.replace(/[^\w.-]+/g, "_");

/** The live server a replay stands in for, when it's still in the config. */
export function replayOf(server: Partial<Pick<McpServerConfig, "command" | "args">>, servers: Array<Pick<McpServerConfig, "id" | "command">>): string | undefined {
  if (server.command !== "moka:mock" || !server.args?.[0]) return undefined;
  const folder = folderOf(server.args[0]);
  return servers.find((s) => s.command !== "moka:mock" && (s.id === folder || safeId(s.id) === folder))?.id;
}

/**
 * Use `replayId` in place of the server it replays, in one workspace: the live
 * server (and any other replay of it) leaves the workspace, the replay takes its
 * place in the list. With no live server in the workspace, the replay is added.
 */
export function swapInReplay(config: MokaConfig, workspaceId: string, replayId: string): MokaConfig {
  const replay = config.mcpServers.find((s) => s.id === replayId);
  const original = replay ? replayOf(replay, config.mcpServers) : undefined;
  const standIns = new Set(config.mcpServers.filter((s) => s.id !== replayId && original && replayOf(s, config.mcpServers) === original).map((s) => s.id));
  return {
    ...config,
    workspaces: config.workspaces.map((w) => {
      if (w.id !== workspaceId) return w;
      const ids = w.mcpServerIds.filter((id) => !standIns.has(id));
      const at = original ? ids.indexOf(original) : -1;
      const next = at >= 0 ? ids.map((id) => (id === original ? replayId : id)) : ids.includes(replayId) ? ids : [...ids, replayId];
      return { ...w, mcpServerIds: [...new Set(next)] };
    }),
  };
}

/** Back to the live server: the replay leaves the workspace, the server it replays takes its place. */
export function swapOutReplay(config: MokaConfig, workspaceId: string, replayId: string): MokaConfig {
  const replay = config.mcpServers.find((s) => s.id === replayId);
  const original = replay ? replayOf(replay, config.mcpServers) : undefined;
  return {
    ...config,
    workspaces: config.workspaces.map((w) => (w.id !== workspaceId ? w : { ...w, mcpServerIds: [...new Set(w.mcpServerIds.flatMap((id) => (id === replayId ? (original ? [original] : []) : [id])))] })),
  };
}

/**
 * Workspaces from before Replay swapped servers: a replay running next to the
 * live server it replays (the model saw every tool twice). Keep the live one.
 */
export function separateReplays(config: MokaConfig): { config: MokaConfig; removed: Array<{ workspace: string; server: string }> } {
  const removed: Array<{ workspace: string; server: string }> = [];
  const workspaces = config.workspaces.map((w) => {
    const keep = w.mcpServerIds.filter((id) => {
      const s = config.mcpServers.find((x) => x.id === id);
      const original = s ? replayOf(s, config.mcpServers) : undefined;
      if (original && w.mcpServerIds.includes(original)) {
        removed.push({ workspace: w.name, server: s!.name });
        return false;
      }
      return true;
    });
    return keep.length === w.mcpServerIds.length ? w : { ...w, mcpServerIds: keep };
  });
  return { config: removed.length ? { ...config, workspaces } : config, removed };
}
