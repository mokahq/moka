import { AlertTriangle, Bot, CheckCircle2, ChevronLeft, Clock, Download, MessageSquare, Pause, Play, RotateCcw, Scissors, Server, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { eventsOfRun, runFileName, summarizeRuns } from "../runs";
import { buildRunMap, formatBytes, formatTok, runSpans, type MapCall, type MapStep, type RunMapData } from "../runMap";
import { RunPicker } from "./Inspector";
import { Button, IconButton, JsonView, Spinner, Tabs, cn, formatMs } from "./ui";

/**
 * The run map: one run drawn from its events. The flow (message → model steps
 * → tool calls → servers → how it ended), what each node did, how full the
 * context was at each step, the run's time by actor, and a replay.
 */

type Ref = string; // "msg" | "step:N" | "call:ID" | "server:NAME" | "end"
type Tab = "map" | "timeline";

const NODE_H = 52;

/** Column positions for the space there is: the three columns share it, within limits; narrower than that, the map scrolls. */
function columns(available: number) {
  const gap = available < 760 ? 40 : 56;
  const room = Math.max(520, available) - 48 - 2 * gap;
  const stepW = Math.round(Math.min(240, Math.max(148, room * 0.27)));
  const serverW = Math.round(Math.min(230, Math.max(136, room * 0.26)));
  const callW = Math.round(Math.min(340, Math.max(176, room - stepW - serverW)));
  const stepX = 24;
  const callX = stepX + stepW + gap;
  const serverX = callX + callW + gap;
  return { STEP_X: stepX, STEP_W: stepW, CALL_X: callX, CALL_W: callW, SERVER_X: serverX, SERVER_W: serverW };
}
const ROW = 66;

interface Placed {
  ref: Ref;
  x: number;
  y: number;
  w: number;
  h: number;
  start: number;
  end?: number;
}

interface Edge {
  from: Ref;
  to: Ref;
  d: string;
  start: number;
  tone?: "err" | "warn";
}

function layout(map: RunMapData, available: number) {
  const { STEP_X, STEP_W, CALL_X, CALL_W, SERVER_X, SERVER_W } = columns(available);
  const nodes = new Map<Ref, Placed>();
  const edges: Edge[] = [];
  const put = (p: Placed) => nodes.set(p.ref, p);
  put({ ref: "msg", x: STEP_X, y: 24, w: CALL_X + CALL_W - STEP_X, h: NODE_H, start: 0 });
  let y = 24 + NODE_H + 40;
  let prev: Placed = nodes.get("msg")!;
  let prevX = STEP_X + STEP_W / 2;
  for (const s of map.steps) {
    const step: Placed = { ref: `step:${s.n}`, x: STEP_X, y, w: STEP_W, h: NODE_H, start: s.start, end: s.end };
    put(step);
    const cx = STEP_X + STEP_W / 2;
    edges.push({ from: prev.ref, to: step.ref, d: `M ${prevX} ${prev.y + prev.h} L ${cx} ${y - 2}`, start: s.start, ...(s.failed ? { tone: "err" as const } : {}) });
    const sy = y + NODE_H / 2;
    s.calls.forEach((c, i) => {
      const cy = y + i * ROW;
      put({ ref: `call:${c.id}`, x: CALL_X, y: cy, w: CALL_W, h: NODE_H, start: c.start, end: c.end });
      const ty = cy + NODE_H / 2;
      edges.push({ from: step.ref, to: `call:${c.id}`, d: i === 0 ? `M ${STEP_X + STEP_W} ${sy} L ${CALL_X - 2} ${ty}` : `M ${STEP_X + STEP_W} ${sy} C ${STEP_X + STEP_W + 40} ${sy} ${CALL_X - 40} ${ty} ${CALL_X - 2} ${ty}`, start: c.start, ...(c.status === "error" ? { tone: "err" as const } : c.oversized ? { tone: "warn" as const } : {}) });
    });
    // How the run ended, beside its last step.
    const last = s === map.steps[map.steps.length - 1];
    if (last && !s.calls.length && (s.failed || map.answer)) {
      put({ ref: "end", x: CALL_X, y, w: SERVER_X + SERVER_W - CALL_X, h: NODE_H, start: s.end ?? s.start });
      edges.push({ from: step.ref, to: "end", d: `M ${STEP_X + STEP_W} ${sy} L ${CALL_X - 2} ${sy}`, start: s.end ?? s.start, ...(s.failed ? { tone: "err" as const } : {}) });
    }
    y += Math.max(1, s.calls.length) * ROW + 28;
    prev = step;
    prevX = cx;
  }
  // Each server beside the calls that went to it, kept clear of the others.
  const servers = map.servers
    .map((srv) => {
      const calls = map.steps.flatMap((s) => s.calls).filter((c) => c.server === srv.name);
      const ys = calls.map((c) => nodes.get(`call:${c.id}`)!.y + NODE_H / 2);
      return { srv, calls, want: ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length), first: Math.min(...calls.map((c) => c.start)) };
    })
    .sort((a, b) => a.want - b.want);
  let floor = 0;
  for (const { srv, calls, want, first } of servers) {
    const h = 96;
    const top = Math.max(want - h / 2, floor);
    floor = top + h + 20;
    const ref = `server:${srv.name}`;
    put({ ref, x: SERVER_X, y: top, w: SERVER_W, h, start: first });
    for (const c of calls) {
      const n = nodes.get(`call:${c.id}`)!;
      const fy = n.y + NODE_H / 2;
      const ty = Math.min(top + h - 12, Math.max(top + 12, fy));
      edges.push({ from: `call:${c.id}`, to: ref, d: `M ${CALL_X + CALL_W} ${fy} C ${CALL_X + CALL_W + 40} ${fy} ${SERVER_X - 40} ${ty} ${SERVER_X - 2} ${ty}`, start: c.start, ...(c.status === "error" ? { tone: "err" as const } : {}) });
    }
  }
  const height = Math.max(y, floor) + 24;
  return { nodes, edges, width: SERVER_X + SERVER_W + 24, height };
}

/** The run map overlay: opened from the inspector or under a reply. */
export function RunMap({ embedded = false }: { embedded?: boolean }) {
  const runMapId = useStore((s) => s.runMapId);
  const events = useStore((s) => s.events);
  const set = useStore((s) => s.set);
  const runs = useMemo(() => summarizeRuns(events), [events]);
  const run = runs.find((r) => r.runId === runMapId);
  const map = useMemo(() => (runMapId ? buildRunMap(events, runMapId) : undefined), [events, runMapId]);
  const [tab, setTab] = useState<Tab>("map");
  const [selected, setSelected] = useState<Ref>();
  const close = () => set({ runMapId: undefined });

  useEffect(() => {
    if (!runMapId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("input, textarea") && set({ runMapId: undefined });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runMapId, set]);

  // Open on what matters: the failure, the biggest result, else the message.
  useEffect(() => {
    if (!map) return;
    const calls = map.steps.flatMap((s) => s.calls);
    const big = calls.filter((c) => c.oversized).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))[0];
    setSelected(big ? `call:${big.id}` : map.status === "error" ? "end" : (calls.find((c) => c.status === "error") ? `call:${calls.find((c) => c.status === "error")!.id}` : "msg"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map?.runId]);

  const replay = useReplay(map?.durationMs ?? 0, map?.runId);

  if (!runMapId) return null;
  const download = () => {
    if (!run) return;
    const blob = new Blob([JSON.stringify({ run: { runId: run.runId, message: run.hasPrompt ? run.label : undefined, model: run.model, startedAt: new Date(run.startedAt).toISOString(), status: run.status, durationMs: run.durationMs, tokens: run.tokens }, events: eventsOfRun(events, run.runId) }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = runFileName(run);
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className={cn("animate-in flex flex-col bg-bg", embedded ? "absolute inset-0 z-20" : "fixed inset-0 z-50")} role="region" aria-label="Run map">
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel/60 px-4 py-2">
        <Button size="sm" variant="ghost" icon={<ChevronLeft className="h-4 w-4" />} onClick={close} title="Back (Esc)">
          Back
        </Button>
        <span className="h-4 w-px bg-line" aria-hidden="true" />
        <h2 className="text-[13px] font-semibold">Run map</h2>
        <div className="w-full max-w-xl min-w-0 flex-1 basis-80">
          <RunPicker runs={runs} current={run} clearable={false} onPick={(id) => id && set({ runMapId: id })} />
        </div>
        <span className="flex-1" />
        <Tabs size="sm" value={tab} onChange={setTab} items={[{ value: "map", label: "Map" }, { value: "timeline", label: "Timeline" }]} />
        <Button size="sm" variant="outline" icon={<Download className="h-3.5 w-3.5" />} onClick={download}>
          Download
        </Button>
      </header>
      {!map ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted">This run's events aren't in the inspector anymore.</div>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <div className="min-h-0 min-w-0 flex-1 overflow-auto">
              {tab === "map" ? <Flow map={map} t={replay.t} selected={selected} onSelect={setSelected} /> : <Timeline map={map} t={replay.t} selected={selected} onSelect={setSelected} />}
            </div>
            <aside className="flex max-h-[45vh] w-full shrink-0 flex-col overflow-y-auto border-t border-line bg-panel/60 lg:max-h-none lg:w-[340px] lg:border-t-0 lg:border-l 2xl:w-[380px]">
              <Details map={map} selected={selected} />
              <ContextMeter map={map} t={replay.t} onSelect={setSelected} />
            </aside>
          </div>
          <ReplayBar map={map} replay={replay} />
        </>
      )}
    </div>
  );
}

/** Replay time: the whole run until you press play or drag the playhead. */
function useReplay(duration: number, key?: string) {
  const [t, setT] = useState(duration);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const frame = useRef<number>(undefined);
  useEffect(() => {
    setT(duration);
    setPlaying(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) * speed;
      last = now;
      setT((prev) => {
        const next = Math.min(duration, prev + dt);
        if (next >= duration) setPlaying(false);
        return next;
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current!);
  }, [playing, speed, duration]);
  return {
    t,
    playing,
    speed,
    setSpeed,
    seek: (ms: number) => setT(Math.max(0, Math.min(duration, ms))),
    toggle: () => {
      if (playing) return setPlaying(false);
      if (t >= duration) setT(0);
      setPlaying(true);
    },
    restart: () => {
      setT(0);
      setPlaying(true);
    },
  };
}

type Replay = ReturnType<typeof useReplay>;

function Flow({ map, t, selected, onSelect }: { map: RunMapData; t: number; selected?: Ref; onSelect: (r: Ref) => void }) {
  // Fit the columns to the space beside the details panel.
  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(900);
  useEffect(() => {
    const el = host.current?.parentElement;
    if (!el) return;
    const measure = () => setAvailable(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { nodes, edges, width, height } = useMemo(() => layout(map, available), [map, available]);
  const steps = new Map(map.steps.map((s) => [`step:${s.n}`, s]));
  const calls = new Map(map.steps.flatMap((s) => s.calls).map((c) => [`call:${c.id}`, c]));
  const servers = new Map(map.servers.map((s) => [`server:${s.name}`, s]));
  const shown = (p: Placed) => p.start <= t + 1;
  const live = (p: Placed) => p.start <= t && (p.end === undefined ? false : t < p.end);
  const linked = (e: Edge) => selected !== undefined && (e.from === selected || e.to === selected);
  return (
    <div ref={host} className="relative mx-auto" style={{ width, height }}>
      <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden="true">
        <defs>
          {(["line", "accent", "err", "warn"] as const).map((k) => (
            <marker key={k} id={`run-map-head-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0 L8 4 L0 8 Z" fill={`var(--${k === "line" ? "line-strong" : k})`} />
            </marker>
          ))}
        </defs>
        {edges.map((e, i) => {
          const k = linked(e) ? "accent" : e.tone ?? "line";
          return <path key={i} d={e.d} fill="none" stroke={`var(--${k === "line" ? "line-strong" : k})`} strokeWidth={linked(e) ? 1.75 : 1.25} markerEnd={`url(#run-map-head-${k})`} style={{ opacity: e.start <= t + 1 ? 1 : 0.12, transition: "opacity .25s" }} />;
        })}
      </svg>
      {[...nodes.values()].map((p) => {
        const common = { p, selected: selected === p.ref, shown: shown(p), live: live(p), onClick: () => onSelect(p.ref) };
        if (p.ref === "msg") return <MessageNode key={p.ref} {...common} map={map} />;
        if (p.ref === "end") return <EndNode key={p.ref} {...common} map={map} />;
        if (steps.has(p.ref)) return <StepNode key={p.ref} {...common} step={steps.get(p.ref)!} />;
        if (calls.has(p.ref)) return <CallNode key={p.ref} {...common} call={calls.get(p.ref)!} window={map.contextWindow} />;
        const srv = servers.get(p.ref)!;
        return (
          <NodeBox key={p.ref} {...common} label={`MCP server ${srv.name}`}>
            <span className="flex h-full flex-col justify-center gap-1">
              <span className="flex items-center gap-2 font-medium">
                <Server className="h-3.5 w-3.5 text-info" />
                <span className="truncate">{srv.name}</span>
              </span>
              <span className="font-mono text-[11px] text-muted">
                {srv.calls} {srv.calls === 1 ? "call" : "calls"}
                {srv.failed ? ` · ${srv.failed} failed` : ""}
              </span>
              {srv.approvals > 0 && <span className="font-mono text-[11px] text-subtle">{formatMs(srv.approvalMs)} waiting for you</span>}
            </span>
          </NodeBox>
        );
      })}
    </div>
  );
}

function NodeBox({ p, selected, shown, live, onClick, tone, label, children }: { p: Placed; selected: boolean; shown: boolean; live: boolean; onClick: () => void; tone?: "err" | "warn"; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "absolute rounded-lg border bg-panel px-3 text-left text-[12.5px] transition-[opacity,box-shadow,border-color] duration-300 hover:border-line-strong",
        tone === "err" ? "border-err/40" : tone === "warn" ? "border-warn/45" : "border-line",
        selected && "border-accent shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_18%,transparent)]",
        live && !selected && "border-accent/60",
      )}
      style={{ left: p.x, top: p.y, width: p.w, height: p.h, opacity: shown ? 1 : 0.14 }}
    >
      {children}
    </button>
  );
}

function MessageNode(props: { p: Placed; selected: boolean; shown: boolean; live: boolean; onClick: () => void; map: RunMapData }) {
  return (
    <NodeBox {...props} label="Your message">
      <span className="flex h-full items-center gap-2.5">
        <MessageSquare className="h-4 w-4 shrink-0 text-accent" />
        <span className="min-w-0">
          <span className="block text-[11px] text-subtle">You asked</span>
          <span className="block truncate font-medium">{props.map.prompt ?? "(no message recorded)"}</span>
        </span>
      </span>
    </NodeBox>
  );
}

function StepNode(props: { p: Placed; selected: boolean; shown: boolean; live: boolean; onClick: () => void; step: MapStep }) {
  const s = props.step;
  return (
    <NodeBox {...props} tone={s.failed ? "err" : undefined} label={`Model step ${s.n}`}>
      <span className="flex h-full items-center gap-2.5">
        {props.live ? <Spinner className="text-violet" /> : s.failed ? <XCircle className="h-4 w-4 shrink-0 text-err" /> : <Bot className="h-4 w-4 shrink-0 text-violet" />}
        <span className="min-w-0">
          <span className="block font-medium">Step {s.n}</span>
          <span className={cn("block truncate font-mono text-[11px]", s.failed ? "text-err" : "text-muted")}>
            {s.inputTokens !== undefined ? `${formatTok(s.inputTokens)} in` : "—"}
            {s.failed ? " · refused" : s.end !== undefined ? ` · ${formatMs((s.calls[0]?.start ?? s.end) - s.start)}` : ""}
          </span>
        </span>
      </span>
    </NodeBox>
  );
}

function CallNode(props: { p: Placed; selected: boolean; shown: boolean; live: boolean; onClick: () => void; call: MapCall; window?: number }) {
  const c = props.call;
  const ran = c.end !== undefined ? c.end - (c.approval?.end ?? c.start) : undefined;
  return (
    <NodeBox {...props} tone={c.status === "error" ? "err" : c.oversized ? "warn" : undefined} label={`Tool call ${c.tool}`}>
      <span className="flex h-full items-center gap-2.5">
        {c.status === "running" ? <Spinner className="text-accent" /> : c.status === "error" ? <XCircle className="h-4 w-4 shrink-0 text-err" /> : c.oversized ? <AlertTriangle className="h-4 w-4 shrink-0 text-warn" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-mono text-[12px] font-medium">{c.tool}</span>
            {c.attempt && <span className="shrink-0 rounded border border-line px-1 text-[10px] text-muted">attempt {c.attempt}</span>}
            {c.trimmed && <Scissors className="h-3 w-3 shrink-0 text-subtle" aria-label="cut to fit the context window" />}
          </span>
          <span className={cn("flex items-center gap-2 truncate font-mono text-[11px]", c.status === "error" ? "text-err" : "text-muted")}>
            {c.status === "error" ? <span className="truncate">{(c.error ?? "failed").replace(/^#+\s*Error\s*/i, "").split("\n").find((l) => l.trim()) ?? "failed"}</span> : <span>{ran !== undefined ? formatMs(ran) : "running"}</span>}
            {c.bytes !== undefined && c.status !== "error" && <span className={c.oversized ? "text-warn" : undefined}>{formatBytes(c.bytes)}</span>}
            {c.approval && (
              <span className="inline-flex items-center gap-0.5 text-subtle">
                <Clock className="h-3 w-3" />
                {formatMs((c.approval.end ?? c.approval.start) - c.approval.start)}
              </span>
            )}
          </span>
        </span>
      </span>
    </NodeBox>
  );
}

function EndNode(props: { p: Placed; selected: boolean; shown: boolean; live: boolean; onClick: () => void; map: RunMapData }) {
  const m = props.map;
  const failed = m.status === "error";
  return (
    <NodeBox {...props} tone={failed ? "err" : undefined} label={failed ? "How the run failed" : "The reply"}>
      <span className="flex h-full items-center gap-2.5">
        {failed ? <XCircle className="h-4 w-4 shrink-0 text-err" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />}
        <span className="min-w-0">
          <span className="block font-medium">{failed ? (m.overflow ? "Context overflow" : "Run failed") : "Replied"}</span>
          <span className={cn("block truncate text-[11.5px]", failed ? "text-err" : "text-muted")}>
            {m.overflow?.prompt && m.overflow.window ? `${m.overflow.prompt.toLocaleString("en-US")} tokens for a ${m.overflow.window.toLocaleString("en-US")}-token window` : failed ? m.error : m.answer?.split("\n").find((l) => l.trim())}
          </span>
        </span>
      </span>
    </NodeBox>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-subtle">{k}</dt>
      <dd className="min-w-0 font-mono text-[12px] break-words">{children}</dd>
    </>
  );
}

function Details({ map, selected }: { map: RunMapData; selected?: Ref }) {
  const inspect = useStore((s) => s.inspect);
  const set = useStore((s) => s.set);
  const show = (eventId?: string) => eventId && (set({ runMapId: undefined }), inspect(eventId));
  const step = selected?.startsWith("step:") ? map.steps.find((s) => `step:${s.n}` === selected) : undefined;
  const call = selected?.startsWith("call:") ? map.steps.flatMap((s) => s.calls).find((c) => `call:${c.id}` === selected) : undefined;
  const server = selected?.startsWith("server:") ? map.servers.find((s) => `server:${s.name}` === selected) : undefined;
  const pct = (tok?: number) => (tok !== undefined && map.contextWindow ? ` · ${Math.round((tok / map.contextWindow) * 100)}% of the window` : "");
  let title = "Your message";
  let body: React.ReactNode = null;
  if (call) {
    title = call.tool;
    const ran = call.end !== undefined ? call.end - (call.approval?.end ?? call.start) : undefined;
    body = (
      <>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
          <Row k="server">{call.server || "—"}</Row>
          <Row k="status">{call.status === "error" ? `failed${call.errorClass ? ` (${call.errorClass})` : ""}` : call.status}</Row>
          {call.attempt && <Row k="attempt">{call.attempt}</Row>}
          {call.approval && <Row k="waited for you">{`${formatMs((call.approval.end ?? call.approval.start) - call.approval.start)} · ${call.approval.outcome ?? "waiting"}`}</Row>}
          {ran !== undefined && <Row k="ran">{formatMs(ran)}</Row>}
          {call.bytes !== undefined && <Row k="result">{`${formatBytes(call.bytes)} · ≈${formatTok(call.tokens ?? 0)} tokens${pct(call.tokens)}`}</Row>}
          {call.trimmed && <Row k="cut to fit">{`≈${formatTok(call.trimmed.from)} → ${formatTok(call.trimmed.to)} tokens`}</Row>}
        </dl>
        {call.oversized && (
          <p className="rounded-lg border border-warn/30 bg-warn/[0.06] px-3 py-2 text-[12.5px] leading-relaxed">
            A large share of the context.{call.trimmed ? " Moka cut it to fit, keeping its start and end; the chat has the whole result." : " The requests after it carry all of it; ask for a narrower result, or set the model's context window so Moka cuts it to fit."}
          </p>
        )}
        {call.error && <p className="rounded-lg border border-err/25 bg-err/[0.05] px-3 py-2 text-[12.5px] break-words whitespace-pre-wrap text-muted">{call.error.slice(0, 600)}</p>}
        <div>
          <div className="mb-1 text-[11px] font-medium tracking-wide text-subtle uppercase">Arguments</div>
          <JsonView value={call.input ?? {}} maxHeight="12rem" />
        </div>
        <Button size="xs" variant="outline" onClick={() => show(call.eventId)}>
          Show in inspector
        </Button>
      </>
    );
  } else if (step) {
    title = `Model step ${step.n}`;
    body = (
      <>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
          {step.inputTokens !== undefined && <Row k="input">{`${step.inputTokens.toLocaleString("en-US")} tokens${pct(step.inputTokens)}`}</Row>}
          {step.outputTokens !== undefined && <Row k="output">{`${step.outputTokens.toLocaleString("en-US")} tokens`}</Row>}
          {step.end !== undefined && <Row k="took">{formatMs((step.calls[0]?.start ?? step.end) - step.start)}</Row>}
          {step.finish && <Row k="finished">{step.finish}</Row>}
          {step.calls.length > 0 && <Row k="called">{step.calls.map((c) => c.tool).join(", ")}</Row>}
        </dl>
        {step.failed && map.error && <p className="rounded-lg border border-err/25 bg-err/[0.05] px-3 py-2 text-[12.5px] leading-relaxed break-words text-muted">{map.error}</p>}
        {(step.reasoning || step.text) && (
          <div>
            <div className="mb-1 text-[11px] font-medium tracking-wide text-subtle uppercase">{step.text ? "Said" : "Thought"}</div>
            <p className="max-h-40 overflow-y-auto rounded-lg bg-panel-2/60 px-3 py-2 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{(step.text || step.reasoning)!.slice(0, 1200)}</p>
          </div>
        )}
        {step.eventId && (
          <Button size="xs" variant="outline" onClick={() => show(step.eventId)}>
            Show in inspector
          </Button>
        )}
      </>
    );
  } else if (server) {
    title = server.name || "Tools";
    body = (
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
        <Row k="calls">{server.calls}</Row>
        <Row k="failed">{server.failed}</Row>
        <Row k="approvals">{server.approvals ? `${server.approvals} · ${formatMs(server.approvalMs)} waiting` : "none"}</Row>
        {server.largest && <Row k="largest result">{`${formatBytes(server.largest.bytes)} · ${server.largest.tool}`}</Row>}
      </dl>
    );
  } else if (selected === "end") {
    title = map.status === "error" ? (map.overflow ? "Context overflow" : "Run failed") : "Reply";
    body = map.status === "error" ? <p className="text-[12.5px] leading-relaxed break-words text-muted">{map.error}</p> : <p className="max-h-60 overflow-y-auto text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{map.answer}</p>;
  } else {
    body = (
      <>
        <p className="text-[13px] leading-relaxed">{map.prompt ?? "(no message recorded)"}</p>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
          <Row k="started">{new Date(map.startedAt).toLocaleTimeString()}</Row>
          {map.model && <Row k="model">{map.model}</Row>}
          <Row k="took">{formatMs(map.durationMs)}</Row>
          <Row k="steps">{map.steps.length}</Row>
          <Row k="tool calls">{map.steps.reduce((n, s) => n + s.calls.length, 0)}</Row>
          {map.contextWindow && <Row k="context window">{`${map.contextWindow.toLocaleString("en-US")} tokens`}</Row>}
        </dl>
      </>
    );
  }
  return (
    <section className="space-y-3 border-b border-line p-4">
      <div className="text-[11px] font-medium tracking-wide text-subtle uppercase">Selected</div>
      <h3 className="truncate font-mono text-[14px] font-semibold" title={title}>
        {title}
      </h3>
      {body}
    </section>
  );
}

/** How full the context was at each step: what it carried over, and what the step added. */
function ContextMeter({ map, t, onSelect }: { map: RunMapData; t: number; onSelect: (r: Ref) => void }) {
  const steps = map.steps.filter((s) => s.inputTokens !== undefined);
  if (!steps.length) return null;
  const top = Math.max(map.contextWindow ?? 0, ...steps.map((s) => s.inputTokens!)) * 1.08;
  const H = 150;
  const h = (tok: number) => Math.max(1, Math.round((tok / top) * H));
  const added = (i: number) => {
    // The biggest result that came back between this step and the one before.
    const prev = map.steps.find((s) => s.n === steps[i]!.n - 1);
    return prev?.calls.reduce<MapCall | undefined>((a, c) => ((c.tokens ?? 0) > (a?.tokens ?? 0) ? c : a), undefined);
  };
  return (
    <section className="space-y-2 p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] font-medium tracking-wide text-subtle uppercase">Context per step</span>
        <span className="font-mono text-[11px] text-muted">{map.contextWindow ? `${map.contextWindow.toLocaleString("en-US")}-token window` : "window not known"}</span>
      </div>
      <div className="relative border-b border-line-strong" style={{ height: H + 8 }}>
        {map.contextWindow && (
          <div className="absolute inset-x-0 border-t border-dashed border-err/70" style={{ bottom: h(map.contextWindow) }}>
            <span className="absolute right-0 -top-4 text-[10.5px] text-err">window</span>
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 flex h-full items-end justify-around gap-1.5 px-1">
          {steps.map((s, i) => {
            const before = i > 0 ? Math.min(steps[i - 1]!.inputTokens!, s.inputTokens!) : s.inputTokens!;
            const grew = s.inputTokens! - before;
            const big = added(i);
            const over = map.contextWindow !== undefined && s.inputTokens! > map.contextWindow;
            return (
              <button
                key={s.n}
                type="button"
                onClick={() => onSelect(`step:${s.n}`)}
                title={`Step ${s.n}: ${s.inputTokens!.toLocaleString("en-US")} tokens${grew > 0 ? ` (+${grew.toLocaleString("en-US")}${big?.tokens ? `, mostly ${big.tool}` : ""})` : ""}`}
                className="flex w-full max-w-10 flex-col justify-end transition-opacity"
                style={{ opacity: s.start <= t + 1 ? 1 : 0.15, height: "100%" }}
              >
                {grew > 0 && <span className={cn("block rounded-t-[3px]", over ? "bg-err" : big?.oversized ? "bg-warn" : "bg-violet/80")} style={{ height: h(grew) }} />}
                <span className={cn("block bg-violet/35", grew > 0 ? "" : "rounded-t-[3px]")} style={{ height: h(before) }} />
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex justify-around gap-1.5 px-1">
        {steps.map((s) => (
          <span key={s.n} className="w-full max-w-10 text-center font-mono text-[10.5px] leading-tight text-subtle">
            {s.n}
            <br />
            <span className={map.contextWindow && s.inputTokens! > map.contextWindow ? "text-err" : undefined}>{formatTok(s.inputTokens!)}</span>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-violet/35" />
          carried over
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-violet/80" />
          added this step
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-warn" />
          oversized result
        </span>
      </div>
    </section>
  );
}

const SPAN_CLASS: Record<string, string> = {
  model: "bg-violet/30 border-violet/50",
  approval: "bg-warn/15 border-warn/35",
  tool: "bg-ok/20 border-ok/45",
  error: "bg-err/20 border-err/55",
  oversized: "bg-warn/30 border-warn/60",
};

function ticks(duration: number): number[] {
  const steps = [100, 200, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 120_000, 300_000];
  const step = steps.find((s) => duration / s <= 10) ?? 600_000;
  const out: number[] = [];
  for (let v = 0; v <= duration; v += step) out.push(v);
  return out;
}

/** Spans of one lane in rows, so ones that overlap (parallel calls, two approvals at once) sit one under the other. */
function packRows<T extends { start: number; end: number }>(items: T[]): Array<T & { row: number }> {
  const ends: number[] = [];
  return [...items]
    .sort((x, y) => x.start - y.start)
    .map((it) => {
      let row = ends.findIndex((e) => e <= it.start);
      if (row < 0) row = ends.push(0) - 1;
      ends[row] = it.end;
      return { ...it, row };
    });
}

function tickLabel(ms: number): string {
  return ms === 0 ? "0" : ms < 1000 ? `${ms}ms` : ms < 60_000 ? `${+(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m${ms % 60_000 ? ` ${Math.round((ms % 60_000) / 1000)}s` : ""}`;
}

function Timeline({ map, t, selected, onSelect }: { map: RunMapData; t: number; selected?: Ref; onSelect: (r: Ref) => void }) {
  const { lanes, spans } = useMemo(() => runSpans(map), [map]);
  const D = Math.max(1, map.durationMs);
  const pct = (ms: number) => `${(ms / D) * 100}%`;
  const tiles = [
    { label: "Model thinking", ms: map.totals.modelMs, dot: "bg-violet" },
    { label: "Waiting for you", ms: map.totals.approvalMs, dot: "bg-warn" },
    { label: "Tools running", ms: map.totals.toolMs, dot: "bg-ok" },
  ];
  const rows = lanes.map((lane) => ({ lane, spans: packRows(spans.filter((s) => s.lane === lane)) }));
  const ROW_H = 34;
  const marks = ticks(D);
  return (
    <div className="space-y-5 p-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-xl border border-line bg-panel px-4 py-3">
            <div className="flex items-center gap-2 text-[12px] text-muted">
              <span className={cn("h-2 w-2 rounded-sm", tile.dot)} />
              {tile.label}
            </div>
            <div className="mt-1 font-mono text-[20px]">{formatMs(tile.ms)}</div>
            <div className="text-[11.5px] text-subtle">{Math.round((tile.ms / D) * 100)}% of the run</div>
          </div>
        ))}
      </div>
      <div className="overflow-hidden rounded-xl border border-line bg-panel">
        <div className="grid grid-cols-[150px_1fr]">
          {rows.map(({ lane, spans: laneSpans }) => {
            const n = Math.max(1, ...laneSpans.map((s) => s.row + 1));
            return (
              <div key={lane} className="contents">
                <div className="flex items-center border-r border-b border-line px-4 text-[12.5px] font-medium" style={{ height: n * ROW_H + 16 }}>
                  <span className="truncate">{lane}</span>
                </div>
                <div className="relative border-b border-line" style={{ height: n * ROW_H + 16 }}>
                  {marks.map((v) => (
                    <span key={v} className="absolute inset-y-0 w-px bg-line/60" style={{ left: pct(v) }} />
                  ))}
                  {laneSpans.map((s, i) => {
                    const wide = (s.end - s.start) / D > 0.07;
                    const top = 8 + s.row * ROW_H;
                    return (
                      <div key={i} className="contents">
                        <button
                          type="button"
                          onClick={() => onSelect(s.ref)}
                          title={`${s.label} · ${formatMs(s.end - s.start)}`}
                          className={cn("absolute flex h-[26px] min-w-[4px] items-center overflow-hidden rounded-md border px-1.5 text-left font-mono text-[11px] whitespace-nowrap transition-opacity", SPAN_CLASS[s.kind], selected === s.ref && "ring-2 ring-accent")}
                          style={{ left: pct(s.start), width: pct(s.end - s.start), top, opacity: s.start <= t + 1 ? 1 : 0.2 }}
                        >
                          {wide && <span className="truncate">{s.label}</span>}
                        </button>
                        {!wide && (
                          <span className="pointer-events-none absolute font-mono text-[11px] whitespace-nowrap text-muted" style={{ left: `calc(${pct(s.start)} + max(4px, ${pct(s.end - s.start)}) + 8px)`, top: top + 5, opacity: s.start <= t + 1 ? 1 : 0.2 }}>
                            {s.label}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  <span className="pointer-events-none absolute inset-y-0 w-px bg-fg/70" style={{ left: pct(Math.min(D, t)) }} />
                </div>
              </div>
            );
          })}
          <div className="border-r border-line" />
          <div className="relative h-7 overflow-hidden">
            {marks.map((v, i) => (
              <span key={v} className={cn("absolute top-1.5 font-mono text-[10.5px] text-subtle", i > 0 && "-translate-x-1/2")} style={{ left: i === 0 ? "4px" : pct(v) }}>
                {(v / D) * 100 > 96 ? "" : tickLabel(v)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ReplayBar({ map, replay }: { map: RunMapData; replay: Replay }) {
  const { spans } = useMemo(() => runSpans(map), [map]);
  const D = Math.max(1, map.durationMs);
  const track = useRef<HTMLDivElement>(null);
  const seekAt = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (r) replay.seek(((clientX - r.left) / r.width) * D);
  };
  return (
    <div className="flex items-center gap-3 border-t border-line bg-panel px-4 py-3">
      <button type="button" aria-label={replay.playing ? "Pause" : "Replay the run"} title={replay.playing ? "Pause" : "Replay the run"} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-opacity hover:opacity-90" onClick={replay.toggle}>
        {replay.playing ? <Pause className="h-3.5 w-3.5" fill="currentColor" /> : <Play className="ml-0.5 h-3.5 w-3.5" fill="currentColor" />}
      </button>
      <IconButton label="From the start" className="h-8 w-8" onClick={replay.restart}>
        <RotateCcw className="h-3.5 w-3.5" />
      </IconButton>
      <div className="flex rounded-md border border-line p-0.5">
        {[1, 2, 5].map((s) => (
          <button key={s} type="button" onClick={() => replay.setSpeed(s)} className={cn("rounded px-1.5 py-0.5 font-mono text-[11px]", replay.speed === s ? "bg-panel-2 text-fg" : "text-subtle hover:text-fg")}>
            {s}×
          </button>
        ))}
      </div>
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label="Replay position"
        aria-valuemin={0}
        aria-valuemax={D}
        aria-valuenow={Math.round(replay.t)}
        onPointerDown={(e) => {
          seekAt(e.clientX);
          const move = (ev: PointerEvent) => seekAt(ev.clientX);
          const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") replay.seek(replay.t + D / 50);
          if (e.key === "ArrowLeft") replay.seek(replay.t - D / 50);
        }}
        className="relative h-7 min-w-0 flex-1 cursor-pointer rounded-md bg-panel-2/70"
      >
        {spans.map((s, i) => (
          <span key={i} className={cn("absolute h-1.5 rounded-full border-0", SPAN_CLASS[s.kind]?.split(" ")[0])} style={{ left: `${(s.start / D) * 100}%`, width: `${Math.max(0.3, ((s.end - s.start) / D) * 100)}%`, top: s.lane === "Model" ? 6 : s.lane === "You" ? 12 : 18 }} />
        ))}
        <span className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 rounded bg-fg" style={{ left: `${Math.min(100, (replay.t / D) * 100)}%` }} />
      </div>
      <span className="w-28 shrink-0 text-right font-mono text-[11.5px] text-muted">
        {formatMs(replay.t)} / {formatMs(D)}
      </span>
    </div>
  );
}
