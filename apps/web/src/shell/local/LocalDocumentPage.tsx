import { cloud } from "../../cloud/registry";
import { phrase, t, useI18n } from "../../i18n";
import { GraduationCap, Server } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { CollabPanels } from "../../collab/panels";
import { LocalSession } from "../../doc/session";
import { orderedTabs } from "../../doc/types";
import { LessonOverlay } from "../../learn/LessonOverlay";
import type { LessonMeta as Lesson } from "../../learn/content";
import { LESSON_INDEX } from "../../learn/lessons/index";
import { useDocumentLesson } from "../../learn/lessonRun";
import { startLesson as startLessonDoc } from "../lessons";
import { DrawingTab } from "../../drawing/DrawingTab";
import { PartStudio } from "../../partstudio/PartStudio";
import { guestRegen } from "../../partstudio/guestRegen";
import { offlineProvider, type RegenProvider } from "../../partstudio/regen";
import { ScadTab } from "../../tabs/ScadTab";
import { SimTab } from "../../tabs/SimTab";
import { CanvasTab } from "../../tabs/CanvasTab";
import { CamTab } from "../../cam/CamTab";
import { EmptyState, usePhone } from "../../ui";
import type { ShellCommand } from "../commandMeta";
import { DocumentShell } from "../DocumentShell";
import { endGuest, GuestSignIn, isLocalDocPath, useGuestKernel, useGuestSession } from "../guest";
import { fallbackExports } from "../ExportMenu";
import { clearNameEditRequest, hasNameEditRequest, requestNameEdit } from "../nameEdit";
import { NotFound, PrivateDesign } from "../NotFound";
import { heldSession, leaveSession } from "../heldSessions";
import { setPaletteSelection } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { setActiveLocal } from "./activeSession";
import { loadLocalDocument, localDocName, newDocument, renameLocalDoc, saveNewLocalDoc, touchLocalDoc } from "./localDocs";
import { saveNotices } from "./saveNotices";

/** "Lesson: …" in the palette: the lesson's checklist over this document (C4, UX-D). */
export function lessonCommands(start: (l: Lesson) => void): ShellCommand[] {
  return LESSON_INDEX.map((l) => ({
    id: `lesson.${l.id}`,
    // Built from translated pieces; the English title stays findable in the palette.
    label: t("palette.lesson", { title: phrase(l.title) }),
    group: "help",
    icon: GraduationCap,
    keywords: ["lesson", "tutorial", "learn", "checklist", l.title],
    description: t("palette.lessonFollow", { title: phrase(l.title) }),
    run: () => start(l),
  }));
}

interface LocalDocumentPageProps {
  docId: string;
  tabId?: string;
  go: (p: string) => void;
  prefs: AppPrefs;
}


export function LocalDocumentPage({ docId, tabId, go, prefs }: LocalDocumentPageProps) {
  // Lesson commands are labelled in the interface language: rebuild them when it changes.
  useI18n();
  const guest = useGuestSession();
  const phone = usePhone();
  // A guest on a server that builds guests' solids (GC_GUEST_GEOMETRY) gets its kernel; otherwise sketches only.
  const guestKernelOn = useGuestKernel(guest);
  const regen: RegenProvider = useMemo(() => (guestKernelOn ? guestRegen() : offlineProvider), [guestKernelOn]);
  const session = useMemo(() => {
    // A request may still work on it: a second copy here would be written over by the first, or write over it.
    const kept = heldSession(docId, null);
    if (kept instanceof LocalSession) return kept;
    const d = loadLocalDocument(docId);
    return d ? new LocalSession(d) : null;
  }, [docId]);
  // The guest tour acts on the document open here.
  useEffect(() => {
    if (!session) return;
    setActiveLocal({ docId, session });
    return () => {
      setActiveLocal(null);
      // An edit made after this page is gone still brings the design to the front of the home's list.
      leaveSession(session, docId, null, () => touchLocalDoc({ id: docId, name: localDocName(docId) ?? session.doc().name, updated: Date.now() }));
    };
  }, [session, docId]);
  // Changed in another tab, or no room left to save it: said, instead of one of them being lost in silence.
  useEffect(() => (session ? saveNotices(session, { phone, signUp: guest ? () => endGuest("register") : null }) : undefined), [session, phone, guest]);
  const [, force] = useState(0);
  useEffect(() => session?.subscribe(() => force((n) => n + 1)), [session]);
  const [name, setName] = useState(() => localDocName(docId) ?? session?.doc().name ?? "");
  const [editName] = useState(() => hasNameEditRequest(docId));
  useEffect(() => clearNameEditRequest(docId), [docId]);
  const { lesson, run: lessonRun, start: startLesson, close: closeLesson } = useDocumentLesson(docId);

  const doc = session?.doc() ?? null;
  const openTab = useCallback((id: string) => go(`d/${docId}/${id}`), [go, docId]);
  useEffect(() => {
    if (!doc) return;
    // The list has the newest name: another tab, or the home's menu, may have changed it while this page was open.
    const now = localDocName(doc.id) ?? name;
    setName(now);
    touchLocalDoc({ id: doc.id, name: now, updated: Date.now() });
  }, [doc, name]);

  if (!session || !doc) {
    const create = () => {
      const id = saveNewLocalDoc(newDocument("Untitled document"));
      requestNameEdit(id);
      go(`d/${id}`);
    };
    // Not one of this phone's: somebody's design on the server, for which a guest is nobody.
    if (phone && guest && !isLocalDocPath(["d", docId])) return <PrivateDesign go={go} prefs={prefs} onSignIn={() => endGuest("login", `${location.hash.split("?")[0]}?signin`)} />;
    return <NotFound kind="local-document" go={go} prefs={prefs} onNewDocument={create} />;
  }

  const tabs = orderedTabs(doc);
  const active = doc.tabs[tabId ?? ""] ?? tabs[0];

  return (
    <DocumentShell
      mode="local"
      session={session}
      name={name}
      onRename={(n) => {
        renameLocalDoc(session, n);
        setName(n);
      }}
      editNameOnOpen={editName}
      activeTabId={active?.id ?? null}
      tabPath={(id) => `d/${docId}/${id}`}
      go={go}
      prefs={prefs}
      user={null}
      // A guest is on a Thrivima server, so feedback has somewhere to go; plain local mode has none.
      headerEnd={
        guest ? (
          <>
            {cloud.DocumentHeaderExtras && (
              <Suspense fallback={null}>
                <cloud.DocumentHeaderExtras guest docName={name} copyDoc={() => JSON.stringify(session.doc())} />
              </Suspense>
            )}
            <GuestSignIn />
          </>
        ) : undefined
      }
      exportFallback={() => fallbackExports(active?.kind.type)}
      panels={<CollabPanels mode="local" session={session} />}
      thumbnailKey={`local:${docId}`}
      commands={lessonCommands(startLesson)}
    >
      {active?.kind.type === "part_studio" && (
        <PartStudio
          key={active.id}
          session={session}
          tabId={active.id}
          regen={regen}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          onOpenTab={openTab}
          onSelectionChange={setPaletteSelection}
        />
      )}
      {active?.kind.type === "scad" && <ScadTab key={active.id} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} />}
      {/* R6: drawings of OpenSCAD tabs from their meshes (drawing/localViews.ts). */}
      {active?.kind.type === "drawing" && <DrawingTab key={active.id} session={session} tabId={active.id} docId={docId} views={null} regenFor={(t) => regen.regen(session.doc(), t)} local />}
      {active?.kind.type === "cam" && <CamTab key={active.id} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} mode="local" />}
      {active?.kind.type === "sim" && (
        <SimTab
          key={active.id}
          session={session}
          tabId={active.id}
          docId={docId}
          mode="local"
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          regenFor={(t, cfg, preview, signal) => regen.regen(session.doc(), t, null, cfg, preview?.length || signal ? { preview, signal } : undefined)}
          onOpenTab={openTab}
        />
      )}
      {active?.kind.type === "canvas" && (
        <CanvasTab
          key={active.id}
          session={session}
          tabId={active.id}
          docId={docId}
          mode="local"
          regenFor={(t, cfg, preview, signal) => regen.regen(session.doc(), t, null, cfg, preview?.length || signal ? { preview, signal } : undefined)}
          onOpenTab={openTab}
        />
      )}
      {active && active.kind.type !== "part_studio" && active.kind.type !== "scad" && active.kind.type !== "drawing" && active.kind.type !== "cam" && active.kind.type !== "sim" && active.kind.type !== "canvas" && (
        <EmptyState
          icon={Server}
          title={phrase("This tab needs a Thrivima server")}
          description="Assemblies and bills of materials are computed on the server. Open this document on a Thrivima server to work on it."
        />
      )}
      {lesson && <LessonOverlay key={lessonRun} lesson={lesson} session={session} docId={docId} onClose={closeLesson} onNext={(l) => void startLessonDoc(l, go)} />}
    </DocumentShell>
  );
}
