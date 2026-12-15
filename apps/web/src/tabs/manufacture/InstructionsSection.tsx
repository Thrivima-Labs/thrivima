import { phrase } from "../../i18n";
import { buildSteps, prepareInstructions, type ManufactureDoc } from "@graphicad/ai-core/src/manufacture";
import { useMemo, useState } from "react";
import { Button, Field, ProgressBar, Segmented, Select, toast } from "../../ui";
import { deflate, download, fileSlug } from "./files";
import { Notes } from "./parts";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export function InstructionsSection({ doc }: { doc: ManufactureDoc }) {
  const [assembly, setAssembly] = useState(doc.assemblies[0]?.id ?? "");
  const [direction, setDirection] = useState<"assemble" | "disassemble">("assemble");
  const [progress, setProgress] = useState<number | null>(null);
  const [made, setMade] = useState<{ pages: number; bytes: number } | null>(null);
  const plan = useMemo(() => buildSteps(doc, { assembly, direction }), [doc, assembly, direction]);
  const make = async () => {
    const p = prepareInstructions(doc, { assembly, direction, deflate });
    if ("error" in p) return toast({ tone: "danger", title: "No instructions", description: p.error });
    setProgress(0);
    setMade(null);
    try {
      const pages = [];
      for (let i = 0; i < p.pages; i++) {
        await tick();
        pages.push(p.page(i));
        setProgress((i + 1) / p.pages);
      }
      const pdf = p.finish(pages);
      download(`${fileSlug(doc.name)}-${fileSlug(p.plan.assembly.name)}-instructions.pdf`, pdf, "application/pdf");
      setMade({ pages: p.pages, bytes: pdf.length });
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="mfg-section" data-testid="mfg-instructions" data-steps={"error" in plan ? 0 : plan.steps.length}>
      <p className="mfg-lead">{phrase("One page per explode step: the exploded state (what the step moves in colour, with an arrow), the parts with quantities and the fasteners involved. Pictures are drawn by the built-in renderer, so they are the same as the MCP tool's.")}</p>
      {doc.assemblies.length > 1 && (
        <Field label="Assembly" orientation="horizontal"><Select size={28} aria-label={phrase("Assembly")} value={assembly} onValueChange={setAssembly} options={doc.assemblies.map((a) => ({ value: a.id, label: a.name }))} /></Field>
      )}
      <Field label="Order" orientation="horizontal" hint="Assemble plays the explode steps backwards.">
        <Segmented size={28} aria-label={phrase("Order")} value={direction} onValueChange={(v) => setDirection(v as "assemble" | "disassemble")} options={[{ value: "assemble", label: "Assemble" }, { value: "disassemble", label: "Disassemble" }]} />
      </Field>
      {"error" in plan ? <p className="mfg-empty" data-testid="mfg-instr-error">{plan.error}</p> : (
        <>
          <ol className="mfg-steps">
            {plan.steps.map((s) => (
              <li key={s.step_id} data-testid="mfg-step">
                <strong>{s.title}</strong> <span className="mfg-dim">{s.motion}</span>
                {s.fasteners.length > 0 && <div className="mfg-dim">{phrase("Fasteners:")} {s.fasteners.map((f) => `${f.quantity} × ${f.name}${f.via === "mated" ? " (joined)" : ""}`).join("; ")}</div>}
              </li>
            ))}
          </ol>
          <div className="mfg-bar">
            {progress != null && <ProgressBar value={progress * 100} label="Drawing pages" size={4} className="mfg-progress" />}
            <span className="mfg-spacer" />
            <Button variant="primary" size="md" onClick={() => void make()} loading={progress != null} data-testid="mfg-pdf">{progress != null ? "Drawing pages…" : "Download PDF"}</Button>
          </div>
          {made && <p className="mfg-total" data-testid="mfg-pdf-done" data-pages={made.pages}>{made.pages} page{made.pages === 1 ? "" : "s"}, {Math.round(made.bytes / 1024)} KB</p>}
          <Notes warnings={plan.warnings} />
        </>
      )}
    </div>
  );
}
