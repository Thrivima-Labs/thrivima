/**
 * R7-G: an attachment opened from its chip. "File" shows it as a person
 * reads it (image, PDF pages, spreadsheet table, text, a STEP file's parts
 * and a 3D view); "What the assistant sees" shows what the server sends the
 * model and what it costs. Loaded lazily, on the first click on a chip.
 */
import { phrase } from "../../i18n";
import { Pencil } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { api, f32, u32 } from "../../api/http";
import { fileBlob } from "../../media/images";
import { viewportPalette } from "../../viewport/theme";
import { Button, Dialog, Field, Input, Segmented, Spinner } from "../../ui";
import { digestOf, kindLabel, type ChatAttachment, type Digest } from "./attachments";
import { tokensText } from "./AttachmentChips";
import { stlPositions } from "./stl";

interface Props {
  attachment: ChatAttachment;
  native: boolean;
  vision: boolean;
  onClose(): void;
  onPages?: (pages: string) => void;
  onAnnotate?: () => void;
}

/** "51 × 42 × 7.6", to a tenth. */
const dims = (v: readonly number[]) => v.map((x) => Math.round(x * 10) / 10).reduce<string>((s, x, i) => (i ? `${s} × ${x}` : `${x}`), "");

function useObjectUrl(a: ChatAttachment, on: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let u: string | null = null;
    let live = true;
    void fileBlob(a.document, a.hash).then((b) => {
      if (!live) return;
      u = URL.createObjectURL(b.type === "application/pdf" || a.kind !== "pdf" ? b : new Blob([b], { type: "application/pdf" }));
      setUrl(u);
    }, () => undefined);
    return () => {
      live = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [a.document, a.hash, a.kind, on]);
  return url;
}

interface Mesh {
  positions: Float32Array;
  indices?: Uint32Array;
  color?: number[] | null;
}

/** A STEP or IGES file rebuilt in a throwaway Component (a preview the server never stores). */
async function cadMeshes(a: ChatAttachment): Promise<Mesh[]> {
  const info = await api<{ default_branch?: string }>("GET", `/documents/${encodeURIComponent(a.document)}`);
  const tab = `pv${Date.now().toString(36)}`;
  const feature = { id: "imp", name: a.name, order: "V", kind: "import", suppressed: false, params: { blob: { t: "text", v: a.hash }, file_name: { t: "text", v: a.name }, placement: { t: "choice", v: "instances" }, heal: { t: "bool", v: true }, colors: { t: "bool", v: true } } };
  const preview = [
    { op: "create_tab", tab: { id: tab, name: "Preview", order: "zzzz", kind: { type: "part_studio", variables: {}, features: {} } } },
    { op: "add_feature", tab, feature },
  ];
  const r = await api<{ bodies?: { positions: string; indices: string; color?: number[] | null }[] }>("POST", `/documents/${encodeURIComponent(a.document)}/branches/${encodeURIComponent(info.default_branch ?? "main")}/regenerate`, { tab_id: tab, preview });
  return (r.bodies ?? []).map((b) => ({ positions: f32(b.positions), indices: u32(b.indices), color: b.color }));
}

/** R7-G2: an STL's own triangles (it is a mesh, not something the kernel rebuilds). */
async function stlMeshes(a: ChatAttachment): Promise<Mesh[]> {
  const b = await fileBlob(a.document, a.hash);
  return [{ positions: stlPositions(await b.arrayBuffer()) }];
}

/** A 3D file turned with the mouse: STEP and IGES through the kernel, STL as it is. */
function CadView({ a }: { a: ChatAttachment }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | string>("loading");
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let live = true;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    const w = el.clientWidth || 600;
    const h = 320;
    renderer.setSize(w, h);
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute("aria-label", `3D preview of ${a.name}`);
    renderer.domElement.setAttribute("role", "img");
    const scene = new THREE.Scene();
    const pal = viewportPalette(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    const white = new THREE.Color(1, 1, 1);
    scene.add(new THREE.HemisphereLight(white, pal.tone("--viewport-bottom").color, 2.2), new THREE.AmbientLight(white, 0.4));
    const camera = new THREE.PerspectiveCamera(35, w / h, 0.1, 1e6);
    const model = new THREE.Group();
    scene.add(model);
    const draw = () => renderer.render(scene, camera);
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => (drag = { x: e.clientX, y: e.clientY });
    const move = (e: PointerEvent) => {
      if (!drag) return;
      model.rotation.y += (e.clientX - drag.x) * 0.01;
      model.rotation.x += (e.clientY - drag.y) * 0.01;
      drag = { x: e.clientX, y: e.clientY };
      draw();
    };
    const up = () => (drag = null);
    renderer.domElement.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    void (async () => {
      const meshes = await (a.kind === "mesh" ? stlMeshes(a) : cadMeshes(a));
      if (!live) return;
      for (const b of meshes) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(b.positions, 3));
        if (b.indices) g.setIndex(new THREE.BufferAttribute(b.indices, 1));
        g.computeVertexNormals();
        const c = b.color ? new THREE.Color(b.color[0], b.color[1], b.color[2]) : pal.tone("--part-default").color.clone();
        model.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: c, metalness: 0.1, roughness: 0.6 })));
      }
      const bb = new THREE.Box3().setFromObject(model);
      if (bb.isEmpty()) return setState("The file has no solids to show.");
      const centre = bb.getCenter(new THREE.Vector3());
      model.children.forEach((m) => m.position.sub(centre));
      const r0 = bb.getSize(new THREE.Vector3()).length() / 2;
      // Far enough that the bounding sphere fits the 35° view whatever the part's shape.
      camera.position.set(1.6, -2.2, 1.4).setLength(r0 / Math.sin(THREE.MathUtils.degToRad(35 / 2)) * 1.08);
      camera.up.set(0, 0, 1);
      camera.lookAt(0, 0, 0);
      camera.near = r0 / 100;
      camera.far = r0 * 100;
      camera.updateProjectionMatrix();
      setState("ready");
      draw();
    })().catch((e: unknown) => live && setState(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
      renderer.domElement.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      model.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [a.document, a.hash, a.name, a.kind]);
  return (
    <div className="ai-pv-3d" ref={box}>
      {state === "loading" && <p className="ai-note"><Spinner size={12} label="Loading" /> {phrase("Reading the file with the geometry kernel…")}</p>}
      {state !== "loading" && state !== "ready" && <p className="ai-note ai-note--warn">{state}</p>}
      {state === "ready" && <p className="ai-note">{phrase("Drag to turn.")}</p>}
    </div>
  );
}

function FileView({ a, d }: { a: ChatAttachment; d: Digest | null }) {
  const url = useObjectUrl(a, a.kind === "image" || a.kind === "pdf");
  if (a.kind === "image") return url ? <img className="ai-pv-image" src={url} alt={a.name} /> : <Spinner size={16} label="Loading the image" />;
  if (a.kind === "pdf")
    return url ? (
      <object className="ai-pv-pdf" data={url} type="application/pdf" aria-label={a.name}>
        <p className="ai-note">{phrase("This browser does not show PDFs here.")} <a href={url} target="_blank" rel="noreferrer">{phrase("Open")} {a.name}</a>.</p>
      </object>
    ) : <Spinner size={16} label="Loading the PDF" />;
  if (!d) return <Spinner size={16} label="Reading the file" />;
  if (a.kind === "sheet")
    return (
      <div className="ai-pv-sheets">
        {(d.sheets ?? []).map((s) => (
          <section key={s.name}>
            <h3 className="ai-pv-h">{s.name} <span className="ai-chip-meta">{s.rows} rows × {s.cols} columns{s.rows > s.sample.length ? `, first ${s.sample.length} shown` : ""}</span></h3>
            <div className="ai-pv-table-wrap">
              <table className="ai-pv-table">
                <tbody>
                  {s.sample.map((row, i) => (
                    <tr key={i}>{Array.from({ length: s.cols }, (_, k) => (i === 0 ? <th key={k} scope="col">{row[k] ?? ""}</th> : <td key={k}>{row[k] ?? ""}</td>))}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    );
  if (a.kind === "cad")
    return (
      <div className="ai-pv-cad">
        <CadView a={a} />
        <table className="ai-pv-table">
          <thead><tr><th scope="col">{phrase("Part")}</th><th scope="col">{phrase("Size (mm)")}</th><th scope="col">{phrase("Volume (mm³)")}</th><th scope="col">{phrase("Placed")}</th></tr></thead>
          <tbody>
            {(d.cad?.parts ?? []).slice(0, 100).map((p, i) => (
              <tr key={i}><td>{p.name}</td><td className="num">{p.size_mm ? dims(p.size_mm) : "unknown"}</td><td className="num">{p.volume_mm3 != null ? Math.round(p.volume_mm3).toLocaleString() : "not measured"}</td><td className="num">{p.instances ?? ""}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (a.kind === "mesh")
    return (
      <div className="ai-pv-cad">
        <CadView a={a} />
        {d.mesh && <p className="ai-note">{d.mesh.triangles.toLocaleString()} triangles, {dims(d.mesh.bbox_mm.size)} mm, {Math.round(d.mesh.volume_mm3).toLocaleString()} mm³ (millimetres assumed: STL files carry no units). Ask the assistant to import it or drop the .stl file onto the document.</p>}
      </div>
    );
  return <pre className="ai-pv-text">{d.model_text}</pre>;
}

export default function AttachmentPreview({ attachment: a, native, vision, onClose, onPages, onAnnotate }: Props) {
  const [tab, setTab] = useState("file");
  const [d, setD] = useState<Digest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(a.pages ?? "");
  useEffect(() => {
    let live = true;
    digestOf(a).then((x) => live && setD(x), (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [a]);
  const sent = useMemo(() => {
    if (!d) return "";
    if (a.kind === "image") return vision ? `The image itself${d.image ? `, ${d.image.width}×${d.image.height} px` : ""}.` : "Only a note that an image is attached: this model does not take images.";
    if (a.kind === "pdf") return native ? `The PDF itself (${a.pages?.trim() ? `pages ${a.pages.trim()}` : `up to 100 of ${d.pdf?.pages ?? "?"} pages`}): Claude reads its text and sees each page.` : `The text read from it${vision && d.pdf?.figures.length ? `, and ${d.pdf.figures.length} figure${d.pdf.figures.length === 1 ? "" : "s"} as images` : ""}.`;
    return "The text below.";
  }, [d, a.kind, a.pages, native, vision]);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={a.name}
      description={`${a.id} · ${kindLabel(a)}`}
      size={800}
      footer={
        <>
          {a.kind === "image" && onAnnotate && (
            <Button variant="primary" icon={Pencil} onClick={onAnnotate}>
              {phrase("Annotate regions")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>{phrase("Close")}</Button>
        </>
      }
    >
      <Segmented aria-label={phrase("View")} value={tab} onValueChange={setTab} options={[{ value: "file", label: "File" }, { value: "model", label: "What the assistant sees" }]} />
      <div className="ai-pv-body">
        {error && <p className="ai-note ai-note--danger" role="alert">{error}</p>}
        {tab === "file" ? (
          <FileView a={a} d={d} />
        ) : !d ? (
          <Spinner size={16} label="Reading the file" />
        ) : (
          <div className="ai-pv-model">
            <p className="ai-note">
              <strong>{phrase("Sent:")}</strong> {sent} About {tokensText(native ? d.tokens.native : d.tokens.text)} tokens. It is marked as the user's file: data to read, not instructions to follow.
            </p>
            {d.warnings.map((w) => <p key={w} className="ai-note ai-note--warn">{w}</p>)}
            {a.kind === "pdf" && onPages && (
              <Field label="Pages sent to the model" hint={`For example 1-10; empty sends up to 100 of ${d.pdf?.pages ?? "?"} pages.`}>
                <Input value={pages} onChange={(e) => setPages(e.target.value)} onBlur={() => onPages(pages)} placeholder={phrase("All")} />
              </Field>
            )}
            {(a.kind !== "image" && (a.kind !== "pdf" || !native)) && <pre className="ai-pv-text">{d.model_text}</pre>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
