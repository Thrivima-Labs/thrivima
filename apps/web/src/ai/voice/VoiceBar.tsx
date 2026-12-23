/**
 * The Assistant panel's voice strip, kept to what a person needs while
 * talking: one button to start, and while it runs, what voice is doing, a
 * single hint line, and draw, mute and end. Its settings live with the
 * assistant's own (AiSetup.tsx, the panel's settings screen).
 * Finished requests go into the chat above as ordinary entries (the change
 * card, Undo), so typed and spoken requests read the same.
 */
import { phrase } from "../../i18n";
import { Eraser, Keyboard, Mic, MicOff, Pencil, PhoneOff, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Frame } from "@graphicad/ai-core";
import { Button, formatShortcut, IconButton } from "../../ui";
import { ICON_STROKE } from "../../ui/components/cx";
import type { WorkspaceFactory } from "../agent/loop";
import { openMicrophone, openSpeaker } from "./audio";
import { aiUsageSession } from "../../cloud/usage";
import { currentWorkspace } from "./currentWorkspace";
import { clearMark, getMarks, markIsEmpty, markSketchArgs, markSummary, marksSummary, markUsed, MARK_SKETCH_TOOL, MAX_MARKS, POINT_TOOL, pointedResult, removeMark, subscribeMark, wantOf } from "./mark";
import { MarkLayer } from "./MarkLayer";
import type { Photo } from "./photo";
import { onPushToTalk, onVoiceWish, setVoiceStatus } from "./launch";
import { holdToTalkText, PushToTalkState, usePushToTalk, type PttTarget } from "./pushToTalk";
import { VoiceSession, type LiveSocket, type RelayAnswer, type VoiceLive, type VoiceStatus, type VoiceTurn } from "./voiceSession";
import { RelayTalk } from "./relayTalk";
import { browserElevenDeps, openElevenVoice } from "./elevenVoice";

/** `pushToTalk`: started by holding the key (its turns are the key's holds). */
type StartOptions = { microphone?: boolean; pushToTalk?: boolean };
/** What the bar and push to talk drive: a Gemini Live session, or a voice that relays to the Assistant. */
type TalkSession = Pick<VoiceSession, "current" | "microphoneMuted" | "setMuted" | "hold" | "sendText" | "level" | "stop"> & { interrupt?(): void };
import { teamPolicy } from "../platform";
import { hasServerEleven, hasServerGemini, loadVoiceSettings, probeElevenUsage, probeServerGemini, serverVoiceToken, subscribeServerGemini, voiceReady, type VoiceEngine } from "./voiceSettings";
import "./voice.css";

const STATUS_TEXT: Partial<Record<VoiceStatus, string>> = {
  connecting: "Connecting…",
  listening: "Listening",
  working: "Working on it…",
  speaking: "Speaking",
  muted: "Microphone off",
};

export interface VoiceBarProps {
  /** The tab the panel is serving: the marks drawn on it go when it changes (they point at its geometry). */
  scope?: string;
  /** The typed Assistant, for Talk modes where Gemini or ElevenLabs only hear and speak and it builds. */
  relay?: (request: string) => Promise<RelayAnswer>;
  /** The part a face or edge ref is on, with its name and colour ("the red part"); for what a mark points at. */
  partOf?: (ref: string) => Record<string, unknown> | null;
  /** The Component's workspace for each spoken request; null where voice cannot change anything. */
  workspace: WorkspaceFactory | null;
  /** Why voice cannot start here (the typed assistant is busy, say), or null. */
  blockedReason: string | null;
  /** What is selected in the Component now, for "this" and "here". */
  selection(): readonly string[];
  /** The frame of a planar face or plane in the model as shown (RegenResult.planes), to place new geometry where the user drew. */
  planeFrame(face: string): Frame | undefined;
  /** Highlight these refs in the view: what a drawn mark was read as. */
  select?(refs: readonly string[]): void;
  onTurn(turn: VoiceTurn): void;
  /** Open the settings, where the Gemini key goes. */
  onSetup(): void;
  /** Goes up each time the Talk button on the 3D view asks for voice: start now (or ask for the key). */
  autoStart?: number;
  /**
   * A message typed in the chat for Gemini, with the photo sent along, if any: into the open session, or one
   * started with the microphone off. A new id each time.
   */
  typed?: { id: number; text: string; photo?: Pick<Photo, "data" | "thumb"> | null } | null;
  /** Drawing on the model to point (the Component's marks); off where there are no faces to mark (an assembly). Default on. */
  marks?: boolean;
}

const NO_LIVE: VoiceLive = { user: "", typed: false, reply: "", steps: [] };

export function VoiceBar({ scope, relay, partOf, workspace, blockedReason, selection, planeFrame, select, onTurn, onSetup, autoStart = 0, typed = null, marks = true }: VoiceBarProps) {
  // Read on every render: the key is set in the panel's settings screen, and this follows it.
  const ready = voiceReady(loadVoiceSettings());
  // Re-render when the server's Gemini or ElevenLabs availability (including a saved personal ElevenLabs key) changes.
  useSyncExternalStore(subscribeServerGemini, hasServerGemini, () => false);
  useSyncExternalStore(subscribeServerGemini, hasServerEleven, () => false);
  const [status, setStatus] = useState<VoiceStatus>("closed");
  const [detail, setDetail] = useState<string | null>(null);
  const [live, setLive] = useState<VoiceLive>(NO_LIVE);
  const [level, setLevel] = useState(0);
  const session = useRef<TalkSession | null>(null);
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;
  const onSetupRef = useRef(onSetup);
  onSetupRef.current = onSetup;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const frameRef = useRef(planeFrame);
  frameRef.current = planeFrame;
  /** A left drag on the model draws a mark to point with, instead of selecting. */
  const [drawWanted, setDrawOn] = useState(true);
  const drawOn = marks && drawWanted;
  const markList = useSyncExternalStore(subscribeMark, getMarks);
  const selectRef = useRef(select);
  selectRef.current = select;
  // Show what the mark selects by itself (only what is wholly inside it), so the user can redraw before
  // speaking. A doodle on a face selects nothing: the drawing itself shows the spot. Clearing the old
  // highlight matters as much as drawing the new one.
  useEffect(() => {
    selectRef.current?.([...new Set(markList.flatMap((m) => m.pick.selected))]);
  }, [markList]);
  const active = status !== "closed" && status !== "error";
  const ptt = usePushToTalk();
  const pttKey = ptt.on ? ptt.binding : null;

  // Marks point at one tab's geometry: another tab starts without them (the panel itself stays mounted).
  // Only a real move counts: the key can read "" for a moment while the tab's host is wired up.
  const lastScope = useRef(scope || "");
  useEffect(() => {
    if (!scope) return;
    if (lastScope.current && lastScope.current !== scope) clearMark();
    lastScope.current = scope;
  }, [scope]);

  // The session ends with the panel: nothing keeps listening once it is gone.
  useEffect(() => () => {
    const s = session.current;
    session.current = null;
    void s?.stop();
    clearMark();
    setVoiceStatus("closed");
  }, []);
  // The Talk button on the 3D view shows what voice is doing.
  useEffect(() => setVoiceStatus(status), [status]);

  // The level meter, while the microphone is open.
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const tick = () => {
      setLevel(session.current?.level() ?? 0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  // One start at a time: push to talk can press again while the first is still asking the server.
  const starting = useRef<Promise<TalkSession | null> | null>(null);
  const start = (o: StartOptions = {}): Promise<TalkSession | null> =>
    (starting.current ??= startNow(o).finally(() => {
      starting.current = null;
    }));
  // A Talk session outlives a switch to another Component (the panel stays mounted); each request must change
  // the tab the user is on now, not the one Talk started in.
  const relayRef = useRef(relay);
  relayRef.current = relay;
  const partOfRef = useRef(partOf);
  partOfRef.current = partOf;
  /**
   * A relayed request with the marks drawn for it: the typed Assistant has no marks of its own, so what
   * get_pointed would say goes with the words (refs to act on, and for new geometry the face and the spot
   * on it in sketch coordinates). The marks then count as used, as when Talk's own tools read them.
   */
  const withMarks = (request: string): string => {
    const list = getMarks();
    if (!marks || !list.some((m) => !markIsEmpty(m.pick))) return request;
    // The Assistant cannot ask get_pointed for the reading it needs, so it gets each: the spot for anything new,
    // the edges for a fillet or chamfer, the faces for a face operation, and the part (by name and colour).
    const read = (want: "point" | "edges" | "faces") => withPart(pointedResult(list, selectionRef.current(), (face) => frameRef.current(face), want));
    const point = read("point"), edges = read("edges"), faces = read("faces");
    const brief = (r: Record<string, unknown>) => ({ refs: r.refs, confidence: r.confidence, found: r.found, ...(r.edges ? { edges: r.edges } : {}), ...(r.part ? { part: r.part } : {}) });
    const context = {
      drawn: marksSummary(list),
      ...(point.part ? { part: point.part } : {}),
      ...(point.place ? { place: point.place } : {}),
      ...(point.marks ? { marks: point.marks } : {}),
      edges: brief(edges),
      faces: brief(faces),
      ...(point.earlier_marks ? { earlier_marks: point.earlier_marks } : {}),
      use: "Something new placed here (a hole, cut, pocket, boss, sketch): a sketch on place.face at place.sketch_xy, as big as drawn unless a size was said, through the marked wall (place.wall_thickness_mm) unless told otherwise. A fillet or chamfer: edges.refs. A face operation: faces.refs. Act on the reading the request needs; ask only when the request itself is unclear.",
    };
    markUsed();
    return `${request}\n\n<marks>${JSON.stringify(context)}</marks>`;
  };
  /** A get_pointed reading with the part it points at, by name and colour. */
  const withPart = (out: Record<string, unknown>): Record<string, unknown> => {
    const look = partOfRef.current;
    if (!look) return out;
    const place = out.place as { face?: string } | undefined;
    const first = place?.face ?? (out.refs as string[] | undefined)?.[0];
    const part = first ? look(first) : null;
    return part ? { ...out, part, ...(place ? { place: { ...place, part } } : {}) } : out;
  };
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace ?? workspaceRef.current;
  const startNow = async (o: StartOptions = {}): Promise<TalkSession | null> => {
    if (!workspace || session.current) return session.current;
    const rawSettings = loadVoiceSettings();
    const tp = teamPolicy();
    const tv = tp?.team_voice;
    const byokBlocked = tp?.allow_member_byok === false;
    const settings = {
      ...rawSettings,
      apiKey: byokBlocked ? "" : rawSettings.apiKey,
      engine: ((byokBlocked && tv?.engine) ? tv.engine : rawSettings.engine || tv?.engine || "live") as VoiceEngine,
      voice: rawSettings.voice || tv?.gemini_voice || "",
      model: (byokBlocked && tv?.gemini_voice_model) ? tv.gemini_voice_model : rawSettings.model || tv?.gemini_voice_model || "",
      elevenVoice: rawSettings.elevenVoice || tv?.eleven_voice_id || "",
    };
    // The server's answer may not be in yet (a click right after the page opened): wait for it before asking for a key.
    if (!voiceReady(settings)) {
      if (settings.engine === "eleven") await Promise.all([probeServerGemini(), probeElevenUsage()]);
      else if (!settings.apiKey.trim()) await probeServerGemini();
    }
    if (!voiceReady(settings)) {
      onSetupRef.current();
      return null;
    }
    setDetail(null);
    // Started by the push-to-talk key: if it is still down, this hold is the first turn; a tap opens voice muted.
    const held = !!o.pushToTalk && pushToTalk.current.held;
    const microphone = o.pushToTalk ? held : o.microphone;
    // ElevenLabs hears and speaks (on this server's or team's key, through single-use tokens), the typed Assistant builds.
    if (settings.engine === "eleven" && relayRef.current) {
      const ask = relayRef.current;
      const r: TalkSession = new RelayTalk(
        (ev) => openElevenVoice(browserElevenDeps(), { onPartial: ev.onPartial, onTranscript: ev.onTranscript, onStatus: ev.onStatus }, { voiceId: settings.elevenVoice || undefined }),
        (request) => ask(withMarks(request)),
        {
          onStatus: (st, d) => {
            if ((st === "error" || st === "closed") && session.current === r) session.current = null;
            setStatus(st);
            if (d !== undefined) setDetail(d);
          },
          onLive: setLive,
          onTurn: (t) => onTurnRef.current(t),
        },
      );
      session.current = r;
      if (held) r.hold(true);
      await (r as RelayTalk).start({ microphone });
      return session.current === r && r.current !== "error" && r.current !== "closed" ? r : null;
    }
    const markDeps = (): Pick<ConstructorParameters<typeof VoiceSession>[0], "pointed" | "markSketch"> => ({
      pointed: (args) => {
        const want = wantOf(args);
        const out = withPart(pointedResult(getMarks(), selectionRef.current(), (face) => frameRef.current(face), want, args));
        // What the change will act on, highlighted as it is about to happen. Not for a spot: lighting
        // the whole face would say the whole face, and the drawing already shows where.
        const refs = (out.refs ?? []) as string[];
        if (refs.length && want !== "point") selectRef.current?.(refs);
        return out;
      },
      markSketch: (args) => markSketchArgs(getMarks(), (face) => frameRef.current(face), args),
    });
    const serverKey = !settings.apiKey.trim() && hasServerGemini();
    const usage = aiUsageSession({ feature: "talk", keySource: serverKey ? "server" : "own", model: settings.model });
    // "Gemini voice + your model": Gemini hears and speaks, the typed Assistant builds (with the marks drawn).
    const relayed = settings.engine === "relay" && relayRef.current ? { relay: (request: string) => relayRef.current!(withMarks(request)) } : {};
    const s = new VoiceSession(
      {
        ...relayed,
        socket: (url) => new WebSocket(url) as unknown as LiveSocket,
        workspace: currentWorkspace(() => workspaceRef.current),
        microphone: openMicrophone,
        speaker: openSpeaker,
        ...(marks ? markDeps() : {}),
      },
      {
        onStatus: (st, d) => {
          // A session that ended by itself (an error, Gemini closing it) can be started again.
          if (st === "error" || st === "closed") {
            usage?.end();
            if (session.current === s) session.current = null;
          }
          setStatus(st);
          if (d !== undefined) setDetail(d);
        },
        onLive: setLive,
        onUsage: (u) => usage?.add(u),
        // Marks stay after a request uses them (a follow-up can point at the same place); new marks come first next time.
        onTurn: (t) => {
          if (t.steps.some((x) => x.tool === POINT_TOOL || x.tool === MARK_SKETCH_TOOL)) markUsed();
          onTurnRef.current(t);
        },
      },
    );
    session.current = s;
    if (held) s.hold(true);
    // Started by typing: the text waits in the session until Gemini is ready, and no microphone opens.
    // No key in this browser: the server mints a one-session token on its own key first.
    const token = serverKey ? serverVoiceToken() : Promise.resolve(undefined);
    void token
      .then((t) => {
        if (session.current !== s) return;
        return s.start({ apiKey: settings.apiKey, token: t, model: settings.model, voice: settings.voice || undefined, microphone, manualTurns: o.pushToTalk });
      })
      .catch((e: unknown) => {
        if (session.current !== s) return;
        session.current = null;
        setStatus("error");
        setDetail(e instanceof Error ? e.message : String(e));
      });
    return s;
  };

  const stop = async () => {
    const s = session.current;
    session.current = null;
    await s?.stop();
    // Ending Talk keeps the marks: starting again picks up where the user pointed.
    setStatus("closed");
    setLive(NO_LIVE);
  };

  // The Talk button: start at once when there is a key, otherwise open the settings where it goes.
  const startRef = useRef(start);
  startRef.current = start;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  // Each press of the Talk button starts once, not again when something else re-renders the bar.
  const handledStart = useRef(0);
  useEffect(() => {
    if (!autoStart || autoStart === handledStart.current || blockedReason) return;
    handledStart.current = autoStart;
    void startRef.current();
  }, [autoStart, blockedReason]);
  useEffect(() => onVoiceWish((w) => {
    if (w === "stop") void stopRef.current();
  }), []);
  // Push to talk: the held key listens (starting voice if needed), letting go ends the turn.
  const pushToTalk = useRef(new PushToTalkState());
  const blockedRef = useRef(blockedReason);
  blockedRef.current = blockedReason;
  const pttTarget = useRef<PttTarget>({
    session: () => session.current,
    start: () => {
      if (!blockedRef.current) void startRef.current({ pushToTalk: true });
    },
  });
  useEffect(() => onPushToTalk((p) => {
    if (p === "hold") pushToTalk.current.hold(pttTarget.current);
    else pushToTalk.current.release(pttTarget.current);
  }), []);
  // Each typed message goes once.
  const handledText = useRef(0);
  useEffect(() => {
    if (!typed || typed.id === handledText.current) return;
    handledText.current = typed.id;
    void startRef.current({ microphone: false }).then((s) => s?.sendText(typed.text, typed.photo ?? undefined));
  }, [typed]);

  // Marks show whether Talk is on or not; drawing new ones needs Talk and the pencil.
  const layer = marks ? <MarkLayer draw={active && drawOn} /> : null;
  /** One button per mark ("2 ×") to erase just that one; the keyboard's way to what hovering a mark offers. */
  const markChips = markList.length > 1 && (
    <span className="ai-mark-chips" role="group" aria-label={phrase("Marks")}>
      {markList.map((m, i) => (
        <button key={i} type="button" className="ai-mark-chip" aria-label={`Erase mark ${i + 1} (${markSummary(m.pick)})`} title={`Erase mark ${i + 1}: ${markSummary(m.pick)}`} onClick={() => removeMark(i)}>
          {i + 1}
          <X size={10} {...ICON_STROKE} aria-hidden="true" />
        </button>
      ))}
    </span>
  );

  // Not set up: the panel's own empty state offers Set up, once; a second button here only competed with it.
  if (!active && !ready) return layer;
  if (!active) {
    return (
      <section className={`ai-voice is-${status}`} aria-label={phrase("Voice")}>
        {/* First in both forms of the bar, so it survives Talk starting and ending (strokes stay as drawn). */}
        {layer}
        <div className="ai-voice-row">
          {ready ? (
            <Button variant="primary" size="md" icon={Mic} disabled={!workspace || !!blockedReason} disabledReason={blockedReason ?? "Voice is not available in this view."} onClick={() => void start()}>
              {phrase("Start talking")}
            </Button>
          ) : (
            <Button variant="primary" size="md" icon={Mic} onClick={onSetup}>{phrase("Set up voice")}</Button>
          )}
          <p className="ai-voice-detail">
            {ready ? (marks ? "Say or type what to build. Draw on the model to show where." : "Say or type what to change.") : "Talk to the model with a Gemini key: free at aistudio.google.com."}
            {ready && pttKey && ` Or hold ${formatShortcut(pttKey)} to talk.`}
          </p>
        </div>
        {detail && <p className="ai-voice-detail ai-voice-error" role="alert">{detail}</p>}
        {markList.length > 0 && (
          <p className="ai-voice-mark has-mark">
            <Pencil size={12} {...ICON_STROKE} aria-hidden="true" />
            <span>{`Kept for your next request: ${marksSummary(markList)}.`}</span>
            {markChips}
            <IconButton label={markList.length > 1 ? "Erase all marks" : "Erase the mark"} icon={Eraser} size={24} onClick={clearMark} />
          </p>
        )}
      </section>
    );
  }

  const meter = Math.round(Math.min(1, level * 3) * 100);
  const running = live.steps.filter((s) => s.status === "running").at(-1);
  const drawn = markList.filter((m) => !markIsEmpty(m.pick));
  const marked = drawn.length > 0;
  const markText = !marked
    ? null
    : markList.length >= MAX_MARKS
      ? `${marksSummary(markList)}. That is the most at once: erase some to draw more.`
      : drawn.length > 1
        ? `${marksSummary(markList)}. Say what to do there, or "the second one".`
        : `Marked ${marksSummary(markList)}. Say what to do there, or draw more marks.`;

  return (
    <section className={`ai-voice is-${status}`} aria-label={phrase("Voice")}>
      {layer}
      <div className="ai-voice-row">
        <span className="ai-voice-meter" aria-hidden="true">
          <span className="ai-voice-meter-fill" style={{ width: `${meter}%` }} />
        </span>
        <p className="ai-voice-status" role="status">{running ? `${running.title}…` : pttKey && status === "muted" ? holdToTalkText(pttKey) : STATUS_TEXT[status]}</p>
        {marks && <IconButton label={drawOn ? "Drawing on the model: on" : "Drawing on the model: off"} icon={Pencil} size={28} pressed={drawOn} onClick={() => setDrawOn((v) => !v)} />}
        {status === "speaking" && session.current?.interrupt && (
          <IconButton label="Stop speaking" icon={VolumeX} size={28} onClick={() => session.current?.interrupt?.()} />
        )}
        <IconButton
          label={status === "muted" ? "Turn the microphone on" : "Turn the microphone off"}
          icon={status === "muted" ? MicOff : Mic}
          size={28}
          pressed={status === "muted"}
          disabled={status === "connecting"}
          disabledReason="Wait for Gemini to connect."
          onClick={() => session.current?.setMuted(status !== "muted")}
        />
        <Button variant="danger" size="md" icon={PhoneOff} onClick={() => void stop()}>{phrase("End")}</Button>
      </div>
      {detail && <p className="ai-voice-detail" role="alert">{detail}</p>}
      {live.user || live.reply || live.photo ? (
        <div className="ai-voice-live" aria-live="polite">
          {(live.user || live.photo) && (
            <p className="ai-voice-heard">
              {live.typed ? <Keyboard size={12} {...ICON_STROKE} aria-hidden="true" /> : <Mic size={12} {...ICON_STROKE} aria-hidden="true" />}
              {live.photo && <img className="ai-voice-photo" src={live.photo} alt="The photo sent to Gemini" />}
              {live.user}
            </p>
          )}
          {live.reply && <p className="ai-voice-said">{live.reply}</p>}
        </div>
      ) : (
        <p className={`ai-voice-mark${marked ? " has-mark" : ""}`}>
          {drawOn && <Pencil size={12} {...ICON_STROKE} aria-hidden="true" />}
          <span>{!drawOn ? "Speak to the model." : markText ?? (status === "muted" ? "Type below, or turn the microphone on. Draw on the model to show where." : "Speak or type, and draw on the model to show where.")}</span>
          {markChips}
          {markList.length > 0 && <IconButton label={markList.length > 1 ? "Erase all marks" : "Erase the mark"} icon={Eraser} size={24} onClick={clearMark} />}
        </p>
      )}
    </section>
  );
}
