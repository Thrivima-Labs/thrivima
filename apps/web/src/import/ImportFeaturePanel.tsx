/**
 * The import feature's own part of its dialog: the file (name, size, what is
 * in it), which product to bring in, Replace file… and Download original.
 * The file's hash and name are parameters the user never types.
 */
import { phrase } from "../i18n";
import { Download, FileUp, Sparkles } from "lucide-react";
import { askAssistant } from "../ai/ask";
import { stlRebuildPrompt } from "../ai/agent/meshViews";
import type { ParamValue } from "../doc/types";
import { Button, Field, plural, Select } from "../ui";
import { IMPORT_LOCAL_REASON, importDocument, requestImport } from "./bus";
import { downloadBlob, formatBytes, unitText } from "./upload";

export interface ImportFeatureData {
  file?: string;
  size?: number;
  format?: string;
  unit?: string;
  products?: { id: string; name: string; solids: number; shells: number; faces: number; instances: number }[];
  instances?: number;
  warnings?: string[];
}

interface Props {
  tabId: string;
  featureId: string;
  params: Record<string, ParamValue>;
  data?: ImportFeatureData;
  readOnly: boolean;
  onChange: (key: string, value: ParamValue) => void;
  /** Several at once (a new file is its hash and its name); falls back to `onChange` per key. */
  onChangeMany?: (values: Record<string, ParamValue>) => void;
}

const text = (v: ParamValue | undefined) => (v && (v.t === "text" || v.t === "choice") ? v.v : "");

export function ImportFeaturePanel(p: Props) {
  const hash = text(p.params.blob);
  const name = text(p.params.file_name) || p.data?.file || "";
  const product = text(p.params.product);
  const unit = text(p.params.unit) || "auto";
  const isStl = p.data?.format === "stl" || /\.stl$/i.test(name);
  const doc = importDocument();
  const off = !doc ? IMPORT_LOCAL_REASON : p.readOnly ? "You can view this document but not change it" : undefined;
  const products = p.data?.products ?? [];
  const known = products.some((x) => x.id === product);
  // Select items cannot have an empty value: the whole file is a named choice.
  const WHOLE = "whole-file";
  const options = [
    { value: WHOLE, label: products.length ? `Whole file (${plural(products.length, "part", "parts")})` : "Whole file" },
    ...products.map((x) => ({ value: x.id, label: x.name })),
    ...(product && !known ? [{ value: product, label: product }] : []),
  ];
  return (
    <section className="im-panel" aria-label={phrase("Imported file")}>
      <div className="im-file">
        <span className="im-file-name ui-truncate" title={name}>{name || "No file"}</span>
        {p.data?.size != null && <span className="im-file-size num">{formatBytes(p.data.size)}</span>}
      </div>
      {p.data && (
        <p className="im-step">
          {[p.data.format?.toUpperCase(), p.data.unit ? `written in ${unitText(p.data.unit)}` : null, p.data.instances != null ? plural(p.data.instances, "placed part", "placed parts") : null].filter(Boolean).join(" · ")}
        </p>
      )}
      <Field label="Product" hint="Import the whole file, or one part of it.">
        <Select aria-label={phrase("Product")} value={product || WHOLE} disabled={p.readOnly} onValueChange={(v) => p.onChange("product", { t: "text", v: v === WHOLE ? "" : v })} options={options} />
      </Field>
      {isStl && (
        <Field label="File unit" hint="Unit of the coordinates in this STL file.">
          <Select
            aria-label={phrase("File unit")}
            value={unit === "auto" ? "mm" : unit}
            disabled={p.readOnly}
            onValueChange={(v) => p.onChange("unit", { t: "choice", v })}
            options={[
              { value: "mm", label: "Millimetres" },
              { value: "cm", label: "Centimetres" },
              { value: "in", label: "Inches" },
              { value: "m", label: "Metres" },
            ]}
          />
        </Field>
      )}
      <div className="im-panel-actions">
        {isStl && (
          <Button
            variant="primary"
            size="sm"
            icon={Sparkles}
            disabled={!!off || !hash}
            disabledReason={off ?? "No STL file yet"}
            onClick={() =>
              doc &&
              askAssistant({
                prompt: stlRebuildPrompt(name || "Imported STL"),
                send: true,
                target: { docId: doc.docId, tabId: p.tabId },
              })
            }
          >
            Rebuild as Parametric CAD
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={FileUp}
          disabled={!!off}
          disabledReason={off ?? ""}
          onClick={() =>
            requestImport({
              target: {
                kind: "replace",
                tabId: p.tabId,
                featureId: p.featureId,
                onUploaded: (h, n) => {
                  const values: Record<string, ParamValue> = { blob: { t: "text", v: h }, file_name: { t: "text", v: n } };
                  if (p.onChangeMany) p.onChangeMany(values);
                  else for (const [k, v] of Object.entries(values)) p.onChange(k, v);
                },
              },
            })
          }
        >
          {phrase("Replace file…")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={Download}
          disabled={!doc || !hash}
          disabledReason={!doc ? IMPORT_LOCAL_REASON : "No file yet"}
          onClick={() => doc && downloadBlob(doc.docId, hash, name)}
        >
          {phrase("Download original")}
        </Button>
      </div>
    </section>
  );
}
