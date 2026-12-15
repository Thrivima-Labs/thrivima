/**
 * The document's standard parts library host: listens for library requests
 * (bus.ts), registers the library's commands, and mounts the lazily loaded
 * browser. In-document but outside the tabs, so it serves the Component,
 * the assembly and the "+" tab menu alike.
 */
import { Cog, Library, Wrench } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { DocSession } from "../doc/session";
import { useCommands } from "../ui";
import { libraryAssembly, onLibraryAssembly, onLibraryRequest, onLinkedRequest, requestLibrary, setLibraryHost, type LibraryRequest, type LibraryTarget } from "./bus";
import type { AssemblyInsertContext } from "../tabs/assembly/insertSources";

const LibraryBrowser = lazy(() => import("./LibraryBrowser"));
const LinkedParts = lazy(() => import("./LinkedParts"));
const ServoMountDialog = lazy(() => import("./ServoMountDialog"));

export interface LibraryHostProps {
  session: DocSession;
  /** Server mode: solids can be built. Local mode previews and makes OpenSCAD tabs. */
  server: boolean;
  activeTab: { id: string; kind: string } | null;
  readOnlyReason?: string;
  openTab: (tabId: string) => void;
}

/** What the open tab offers as a target. */
export function targetFor(active: LibraryHostProps["activeTab"]): LibraryTarget {
  const asm = libraryAssembly();
  if (active?.kind === "assembly" && asm?.tabId === active.id) return { kind: "assembly", tabId: active.id, ctx: asm };
  if (active?.kind === "part_studio") return { kind: "studio", tabId: active.id };
  return { kind: "auto" };
}

export function LibraryHost(p: LibraryHostProps) {
  const [req, setReq] = useState<LibraryRequest | null>(null);
  // Mounted once used, then kept, so its caches (pictures, meshes) last the visit.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => onLibraryRequest((r) => (setLoaded(true), setReq(r))), []);
  // Parts from other documents (LinkedParts, lazy): mounted on first use.
  const [linked, setLinked] = useState<AssemblyInsertContext | null>(null);
  const [linkedLoaded, setLinkedLoaded] = useState(false);
  useEffect(() => onLinkedRequest((ctx) => (setLinkedLoaded(true), setLinked(ctx))), []);
  // Insert sources (a belt between pulleys) read library tabs from the open document.
  useEffect(() => {
    const h = { doc: () => p.session.doc(), server: p.server };
    setLibraryHost(h);
    return () => setLibraryHost(null);
  }, [p.session, p.server]);
  // The servo mount generator (R6-G): a custom feature in the open Component, built by the server.
  const [mount, setMount] = useState<string | null>(null);
  const mountReason = !p.server
    ? "The mount is a custom feature the Thrivima server builds"
    : p.readOnlyReason ?? (p.activeTab?.kind === "part_studio" ? null : "Open a Component: the mount cuts into its part");

  // The assembly attaches after this renders: follow it, so the command is on as soon as the assembly is (R5F-23).
  const [asmOn, setAsmOn] = useState(() => !!libraryAssembly());
  useEffect(() => onLibraryAssembly((ctx) => setAsmOn(!!ctx)), []);
  const fastenReason = !p.server
    ? "Fasteners go into assembly holes, which need the Thrivima server"
    : p.readOnlyReason ?? (p.activeTab?.kind === "assembly" && asmOn ? null : "Open an assembly first: fasteners go into its holes");
  useCommands(
    "document",
    [
      {
        id: "library.open", label: "Standard parts…", group: "feature", icon: Library,
        keywords: ["library", "standard content", "toolbox", "hardware", "insert", "nema", "motor", "stepper", "servo", "bearing", "608", "screw", "bolt", "nut", "washer", "insert", "pulley", "gt2", "belt", "gear", "shaft", "rod", "extrusion", "2020"],
        description: "Browse motors, servos, bearings, fasteners, pulleys, belts, gears, shafts and extrusions, and insert one made to size",
        run: () => void requestLibrary({ target: targetFor(p.activeTab) }),
      },
      {
        id: "library.servoMount", label: "Servo mount…", group: "feature", icon: Cog,
        keywords: ["servo", "mount", "bracket", "pocket", "horn", "sts3215", "mg996r", "sg90", "so-101", "feature template", "generator"],
        description: "Cuts a servo's pocket or plate, its screw pattern and the horn interface into the part on the selected face",
        enabled: () => !mountReason, disabledReason: () => mountReason,
        run: () => setMount(p.activeTab?.id ?? null),
      },
      {
        id: "library.fasteners", label: "Insert fasteners in holes…", group: "feature", icon: Wrench,
        keywords: ["smart fastener", "screw", "bolt", "hole", "fill holes", "fastener", "hardware"],
        description: "Lists the assembly's holes and suggests the screw for each, sized to the parts it passes through",
        enabled: () => !fastenReason, disabledReason: () => fastenReason,
        run: () => {
          const asm = libraryAssembly();
          if (asm) requestLibrary({ target: { kind: "assembly", tabId: asm.tabId, ctx: asm }, fastener: { instance: asm.selection()[0] } });
        },
      },
    ],
    [p.activeTab?.id, p.activeTab?.kind, p.server, p.readOnlyReason, fastenReason, mountReason],
  );

  if (!loaded && !linkedLoaded && !mount) return null;
  return (
    <Suspense fallback={null}>
      {mount && <ServoMountDialog open onClose={() => setMount(null)} session={p.session} tabId={mount} />}
      {loaded && <LibraryBrowser request={req} onClose={() => setReq(null)} session={p.session} server={p.server} readOnlyReason={p.readOnlyReason ?? null} openTab={p.openTab} />}
      {linkedLoaded && <LinkedParts ctx={linked} onClose={() => setLinked(null)} session={p.session} />}
    </Suspense>
  );
}
