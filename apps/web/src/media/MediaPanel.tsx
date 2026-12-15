/**
 * R7-G: the canvas and decal dialog's own section: the image (choose,
 * replace, drop a file on it) and, for a canvas, Calibrate: pick two points
 * on the image, type the real distance (Fusion's Canvas › Calibrate). The
 * width it sets comes from ai-core's `calibrate`, which `calibrate_canvas`
 * also uses. Placement, flips and opacity are the dialog's ordinary fields;
 * the view adds handles for them (MediaLayer). Loaded lazily.
 */
import { phrase } from "../i18n";
import { Crosshair, ImageUp, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { calibrate, placementOf } from "@graphicad/ai-core";
import type { ParamValue } from "../doc/types";
import { importDocument } from "../import/bus";
import { Button, Field, Input, ProgressBar, toast } from "../ui";
import { fileBlob, isImageFile, MAX_IMAGE_MB, storeImage } from "./images";
import { mediaMode, onMediaMode, setMediaMode, type MediaMode } from "./mode";
import "./media.css";

interface Props {
  kind: "canvas" | "decal";
  featureId: string;
  params: Record<string, ParamValue>;
  readOnly: boolean;
  onChangeMany(values: Record<string, ParamValue>): void;
}

const text = (v: ParamValue | undefined) => (v?.t === "text" ? v.v : "");
export const MEDIA_LOCAL_REASON = "Reference images need the Thrivima server: images are kept in the document's file store";

export default function MediaPanel(p: Props) {
  const doc = importDocument();
  const off = !doc ? MEDIA_LOCAL_REASON : p.readOnly ? "You can view this document but not change it" : null;
  const shown = text(p.params.display) || text(p.params.image);
  const [thumb, setThumb] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [mode, setMode] = useState<MediaMode>(mediaMode);
  const [distance, setDistance] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => onMediaMode(setMode), []);
  // Leaving the dialog ends a calibration in progress.
  useEffect(() => () => setMediaMode((m) => (m.calibrate?.feature === p.featureId ? { ...m, calibrate: undefined } : m)), [p.featureId]);

  useEffect(() => {
    if (!doc || !shown) return setThumb(null);
    let url: string | null = null;
    let live = true;
    void fileBlob(doc.docId, shown).then((b) => {
      if (!live) return;
      url = URL.createObjectURL(b);
      setThumb(url);
    }, () => undefined);
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc?.docId, shown]);

  const choose = async (file: File | undefined) => {
    if (!file || !doc || off) return;
    setProgress(0);
    try {
      const s = await storeImage(doc.docId, file, (sent, total) => setProgress(total ? sent / total : 0));
      p.onChangeMany({ image: { t: "text", v: s.image }, display: { t: "text", v: s.display }, file_name: { t: "text", v: s.file_name }, pixels: { t: "json", v: s.pixels }, calibration: { t: "json", v: null } });
    } catch (e) {
      toast({ tone: "danger", title: "The image was not inserted", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setProgress(null);
    }
  };
  const onDrop = (e: DragEvent) => {
    const f = [...e.dataTransfer.files].find(isImageFile);
    if (!f) return;
    e.preventDefault();
    void choose(f);
  };

  const pl = placementOf(p.params);
  const cal = mode.calibrate?.feature === p.featureId ? mode.calibrate : null;
  const prev = p.params.calibration?.t === "json" ? (p.params.calibration.v as { distance?: number } | null) : null;
  const dist = Number.parseFloat(distance.replace(",", "."));
  const apply = () => {
    if (!cal || cal.points.length < 2 || !pl) return;
    const r = calibrate(pl, cal.points[0], cal.points[1], dist);
    if ("error" in r) {
      toast({ tone: "danger", title: "Not calibrated", description: r.error });
      return;
    }
    const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
    p.onChangeMany({ width: { t: "expr", v: `${r6(r.width)} mm` }, calibration: { t: "json", v: { a: cal.points[0].map(r6), b: cal.points[1].map(r6), distance: dist } } });
    setMediaMode((m) => ({ ...m, calibrate: undefined }));
    setDistance("");
  };

  return (
    <section className="r7-media-panel" aria-label={phrase("Image")} onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()} onDrop={onDrop}>
      <div className="r7-media-file">
        {thumb ? <img className="r7-media-thumb" src={thumb} alt="" /> : <span className="r7-media-thumb" aria-hidden="true" />}
        <span className="r7-media-name" title={text(p.params.file_name)}>
          {text(p.params.file_name) || "No image yet"}
          {pl ? ` · ${pl.px.width}×${pl.px.height} px` : ""}
        </span>
      </div>
      {progress != null && <ProgressBar value={progress} max={1} label="Uploading the image" />}
      <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.heic,.heif" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="r7-media-actions">
        <Button size="sm" variant="secondary" icon={ImageUp} onClick={() => input.current?.click()} disabled={!!off || progress != null} disabledReason={off ?? "Uploading…"}>
          {shown ? "Replace image…" : "Choose image…"}
        </Button>
        {p.kind === "canvas" && !cal && (
          <Button size="sm" variant="secondary" icon={Crosshair} onClick={() => setMediaMode((m) => ({ ...m, calibrate: { feature: p.featureId, points: [] } }))} disabled={!!off || !pl} disabledReason={off ?? "Choose an image first."}>
            {phrase("Calibrate")}
          </Button>
        )}
      </div>
      {cal && (
        <div className="r7-media-panel" role="group" aria-label={phrase("Calibrate")}>
          <p className="r7-media-note" role="status">
            {cal.points.length < 2 ? `Click point ${cal.points.length + 1} of 2 on the image, at the ends of a length you know.` : "Type the real distance between the two points."}
          </p>
          {cal.points.length >= 2 && (
            <Field label="Distance" hint="Millimetres">
              <Input value={distance} inputMode="decimal" autoFocus onChange={(e) => setDistance(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), apply())} />
            </Field>
          )}
          <div className="r7-media-actions">
            <Button size="sm" variant="primary" onClick={apply} disabled={cal.points.length < 2 || !(dist > 0)} disabledReason={cal.points.length < 2 ? "Pick two points on the image first." : "Type a distance above 0."}>{phrase("Apply")}</Button>
            <Button size="sm" variant="ghost" icon={X} onClick={() => setMediaMode((m) => ({ ...m, calibrate: undefined }))}>{phrase("Cancel")}</Button>
          </div>
        </div>
      )}
      {prev?.distance != null && !cal && <p className="r7-media-note">{phrase("Calibrated:")} {prev.distance} mm between two points.</p>}
      <p className="r7-media-note">
        {p.kind === "canvas"
          ? "Shows under sketches and is never picked. Drag its handles to move, scale or turn it."
          : `Projected along the first face's normal; appearance only. Images up to ${MAX_IMAGE_MB} MB.`}
      </p>
    </section>
  );
}
