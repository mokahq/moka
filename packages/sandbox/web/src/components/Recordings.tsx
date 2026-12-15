import { ArrowDownLeft, ArrowUpRight, ChevronRight, Circle, Play, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import type { RecordingFile } from "../types";
import { replayOf, swapInReplay, swapOutReplay } from "../servers";
import { Badge, Button, IconButton, JsonView, Modal, Spinner, cn, formatMs } from "./ui";

/**
 * Add a recording (or a proxy session log) as a server that answers from it,
 * and connect it in this workspace. The same recording twice reuses its server;
 * a second recording of the same server is told apart by when it was made.
 */
export function useReplay() {
  return useCallback(async (file: string, name: string, at?: number) => {
    const { config, workspace, saveConfig, toast, mcp } = useStore.getState();
    const ws = workspace();
    const live = (c: typeof config, id: string) => {
      const original = replayOf(c.mcpServers.find((s) => s.id === id)!, c.mcpServers);
      return original ? c.mcpServers.find((s) => s.id === original)?.name : undefined;
    };
    const existing = config.mcpServers.find((s) => s.command === "moka:mock" && s.args?.[0] === file);
    if (existing) {
      const next = swapInReplay(config, ws.id, existing.id);
      if (JSON.stringify(next.workspaces) === JSON.stringify(config.workspaces)) {
        if (mcp[existing.id]?.status !== "connected") void useStore.getState().connectServer(existing.id);
        return toast(`"${existing.name}" already answers from this recording in ${ws.name}`);
      }
      const original = live(config, existing.id);
      if (await saveConfig(next, original ? `${ws.name} now uses "${existing.name}" instead of ${original}` : `Added "${existing.name}" to ${ws.name}`)) void useStore.getState().connectServer(existing.id);
      return;
    }
    const base = `mock-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "server"}`;
    let id = base;
    for (let n = 2; config.mcpServers.some((s) => s.id === id); n++) id = `${base}-${n}`;
    const taken = (n: string) => config.mcpServers.some((s) => s.name === n);
    const when = new Date(at ?? Date.now()).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    let label = `${name} (replay)`;
    if (taken(label)) label = `${name} (replay, ${when})`;
    for (let n = 2; taken(label); n++) label = `${name} (replay, ${when}) ${n}`;
    const added = { ...config, mcpServers: [...config.mcpServers, { id, name: label, transport: "stdio" as const, command: "moka:mock", args: [file] }] };
    const next = swapInReplay(added, ws.id, id);
    const original = live(added, id);
    // The replay stands in for the live server (which leaves the workspace), so the model sees each tool once.
    const ok = await saveConfig(
      next,
      original
        ? `${ws.name} now uses "${label}" instead of ${original}: its tools answer from the recording. Switch back from the sidebar.`
        : `Added "${label}" to ${ws.name}: its tools answer from the recording, without the real server.`,
    );
    if (ok) void useStore.getState().connectServer(id);
    else toast("Couldn't add the replay server", "error");
  }, []);
}

/** Back to the live server in this workspace. */
export function useLiveServer() {
  return useCallback(async (replayId: string) => {
    const { config, workspace, saveConfig } = useStore.getState();
    const ws = workspace();
    const replay = config.mcpServers.find((s) => s.id === replayId);
    const original = replay ? replayOf(replay, config.mcpServers) : undefined;
    const name = config.mcpServers.find((s) => s.id === original)?.name;
    if (await saveConfig(swapOutReplay(config, ws.id, replayId), name ? `${ws.name} uses ${name} again` : `Removed "${replay?.name}" from ${ws.name}`)) {
      if (original) void useStore.getState().connectServer(original);
    }
  }, []);
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Recordings written by servers with Record on (Settings → MCP), newest first. */
export function Recordings() {
  const [list, setList] = useState<RecordingFile[]>([]);
  const [dir, setDir] = useState<string | null>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string>();
  const config = useStore((s) => s.config);
  const replay = useReplay();
  // Say why the list is empty (no folder, the request failed) instead of showing nothing.
  const load = useCallback(
    () =>
      api<{ dir?: string; recordings: RecordingFile[] }>("/api/recordings")
        .then((r) => (setList(r.recordings), setDir(r.dir ?? null), setError(undefined)))
        .catch((e) => setError(e?.message ?? String(e))),
    [],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);
  const recording = config.mcpServers.filter((s) => s.record);
  if (!list.length && !recording.length) return null;
  const name = (server: string) => config.mcpServers.find((s) => s.id === server)?.name ?? server;
  const viewing = list.find((r) => r.file === open);
  return (
    <div className="mt-2">
      <div className="px-1 pb-1 text-[11px] font-medium tracking-wide text-subtle uppercase">Moka recordings</div>
      <p className="px-1 pb-2 text-[11.5px] leading-relaxed text-subtle">
        A server with Record on (Settings → MCP servers) saves every message between Moka and it, one file per connection. Open one to see what was said. <b className="font-medium text-muted">Replay</b> adds a server that answers from the file, so you can test without the real server.
      </p>
      {error && <p className="px-2 py-1 text-[12px] text-err">Couldn't list recordings: {error}</p>}
      {dir === null && <p className="px-2 py-1 text-[12px] text-warn">This Moka has no recordings folder, so nothing is saved. Start it with the moka command (or npx @mokalabs/sandbox).</p>}
      {recording.map((s) => {
        const files = list.filter((r) => r.server === s.id.replace(/[^\w.-]+/g, "_")).length;
        return (
          <div key={s.id} className="flex items-center gap-2 px-2 py-1 text-[12px]">
            <Circle className="h-2 w-2 shrink-0 fill-err text-err" />
            <span className="shrink-0 whitespace-nowrap text-err">recording {s.name}</span>
            <span className="min-w-0 truncate text-subtle" title={files ? undefined : "A file appears once Moka talks to the server: connect it or call a tool."}>{files ? `· ${files} ${files === 1 ? "file" : "files"}` : "· nothing yet (connect it or call a tool)"}</span>
          </div>
        );
      })}
      {dir && (
        <p className="truncate px-2 pb-1 font-mono text-[11px] text-subtle" title={dir}>
          {dir}
        </p>
      )}
      {list.slice(0, 20).map((r) => (
        <div key={r.file} className="group flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-panel-2">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(r.file)} title="See what this recording holds">
            <div className="truncate font-mono text-[12px]">{name(r.server)}</div>
            <div className="text-[11px] text-subtle">
              {new Date(r.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {size(r.size)}
            </div>
          </button>
          <Button size="xs" variant="ghost" icon={<Play className="h-3 w-3" />} onClick={() => void replay(r.file, name(r.server), r.at)} title="Add as a server that answers from this recording">
            Replay
          </Button>
          <IconButton label="Delete recording" className="touch-show h-6 w-6 opacity-0 group-hover:opacity-100" onClick={() => void api(`/api/recordings?file=${encodeURIComponent(r.file)}`, { method: "DELETE" }).then(load)}>
            <Trash2 className="h-3 w-3" />
          </IconButton>
        </div>
      ))}
      {viewing && <RecordingView recording={viewing} name={name(viewing.server)} onClose={() => setOpen(undefined)} onReplay={() => void replay(viewing.file, name(viewing.server), viewing.at)} />}
    </div>
  );
}

interface RecordedCall {
  dir: "out" | "in";
  method: string;
  target?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
  at: number;
  ms?: number;
  notification?: boolean;
}

/** What a recording holds: each request with its answer, tool calls first-class. */
function RecordingView({ recording, name, onClose, onReplay }: { recording: RecordingFile; name: string; onClose: () => void; onReplay: () => void }) {
  const [data, setData] = useState<{ start?: { command?: string; args?: string[] }; calls: RecordedCall[]; truncated: boolean }>();
  const [error, setError] = useState<string>();
  const [toolsOnly, setToolsOnly] = useState(false);
  const [expanded, setExpanded] = useState<number>();
  useEffect(() => {
    api<any>(`/api/recordings/view?file=${encodeURIComponent(recording.file)}`).then(setData, (e) => setError(e?.message ?? String(e)));
  }, [recording.file]);
  const calls = useMemo(() => (data?.calls ?? []).map((c, i) => ({ ...c, i })).filter((c) => !toolsOnly || c.method === "tools/call"), [data, toolsOnly]);
  const toolCalls = data?.calls.filter((c) => c.method === "tools/call") ?? [];
  const errors = data?.calls.filter((c) => c.error || (c.result as any)?.isError).length ?? 0;
  const when = new Date(recording.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <Modal open onClose={onClose} className="max-w-3xl" title={`${name} · recording`} description={`${when}${data?.start?.command ? ` · ${[data.start.command, ...(data.start.args ?? [])].join(" ")}` : ""}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2.5 text-[12.5px]">
        {data && (
          <>
            <Badge>{data.calls.length} messages</Badge>
            <Badge tone="info">{toolCalls.length} tool calls</Badge>
            {errors > 0 && <Badge tone="err">{errors} errors</Badge>}
          </>
        )}
        <label className="ml-1 inline-flex items-center gap-1.5 text-muted">
          <input type="checkbox" checked={toolsOnly} onChange={(e) => setToolsOnly(e.target.checked)} /> Tool calls only
        </label>
        <span className="flex-1" />
        <Button size="xs" icon={<Play className="h-3 w-3" />} onClick={onReplay} title="Add a server that answers from this recording">
          Replay as server
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {error ? (
          <p className="px-2 py-3 text-[13px] text-err">{error}</p>
        ) : !data ? (
          <div className="flex items-center gap-2 px-2 py-3 text-[13px] text-muted">
            <Spinner /> Reading…
          </div>
        ) : calls.length === 0 ? (
          <p className="px-2 py-3 text-[13px] text-muted">{toolsOnly ? "No tool calls in this recording: the connection was made, but no tool was called." : "Nothing recorded."}</p>
        ) : (
          calls.map((c) => {
            const failed = !!c.error || (c.result as any)?.isError;
            const isOpen = expanded === c.i;
            return (
              <div key={c.i} className="border-b border-line/60 last:border-0">
                <button type="button" onClick={() => setExpanded(isOpen ? undefined : c.i)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-panel-2">
                  <ChevronRight className={cn("h-3 w-3 shrink-0 text-subtle transition-transform", isOpen && "rotate-90")} />
                  {c.dir === "out" ? <ArrowUpRight className="h-3 w-3 shrink-0 text-accent" aria-label="Moka → server" /> : <ArrowDownLeft className="h-3 w-3 shrink-0 text-info" aria-label="server → Moka" />}
                  <span className="w-14 shrink-0 font-mono text-[11px] text-subtle">+{formatMs(c.at)}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
                    {c.method}
                    {c.target && <span className="text-accent"> {c.target}</span>}
                  </span>
                  {c.notification ? <span className="text-[11px] text-subtle">notification</span> : c.ms !== undefined ? <span className={cn("font-mono text-[11px]", failed ? "text-err" : "text-muted")}>{failed ? "error · " : ""}{formatMs(c.ms)}</span> : <span className="text-[11px] text-warn">no answer</span>}
                </button>
                {isOpen && (
                  <div className="grid gap-2 px-7 pb-3 md:grid-cols-2 [&>*]:min-w-0">
                    <div>
                      <div className="mb-1 text-[11px] font-medium text-subtle uppercase">Params</div>
                      <JsonView value={c.params ?? {}} maxHeight="18rem" />
                    </div>
                    {!c.notification && (
                      <div>
                        <div className="mb-1 text-[11px] font-medium text-subtle uppercase">{c.error ? "Error" : "Result"}</div>
                        <JsonView value={c.error ?? c.result ?? null} maxHeight="18rem" />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        {data?.truncated && <p className="px-2 py-2 text-[12px] text-subtle">Showing the first 2,000 messages.</p>}
      </div>
    </Modal>
  );
}
