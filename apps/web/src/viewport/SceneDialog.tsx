/**
 * Custom Showcase Scene Builder & AI "Best-Apt Scene" Generator modal.
 * Opens from ViewControls (Stage menu -> "Create / customize scene…") or ShowcaseBar.
 * Every tweak or AI generation applies live to the 3D viewport immediately.
 */
import { useEffect, useRef, useState } from "react";
import { BookmarkPlus, Sparkles, Trash2, Wand2 } from "lucide-react";
import { Button, Dialog, disabledOf, Field, Input, Select, toast } from "../ui";
import {
  applyCustomShowcaseScene,
  deleteCustomScene,
  generateCustomSceneWithAi,
  getShowcaseBusState,
  listSavedScenes,
  sanitizeSceneSpec,
  saveCustomScene,
  type ModelSceneContext,
} from "./customScene";
import {
  BUILT_IN_CUSTOM_SCENES,
  GROUND_OPTIONS,
  LIGHTING_OPTIONS,
  PROP_OPTIONS,
  type CustomSceneSpec,
  type GroundMaterialKind,
  type LightingMood,
  type PropTheme,
} from "./showcaseStage";
import "./sceneDialog.css";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modelContext: () => ModelSceneContext;
}

export function SceneDialog({ open, onOpenChange, modelContext }: Props) {
  const [draft, setDraft] = useState<CustomSceneSpec>(() => getShowcaseBusState().customScene);
  const [saved, setSaved] = useState<CustomSceneSpec[]>(() => listSavedScenes());
  const [prompt, setPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState<"prompt" | "auto" | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(getShowcaseBusState().customScene);
      setSaved(listSavedScenes());
      setAiNote(null);
    } else {
      abortRef.current?.abort();
      setAiBusy(null);
    }
  }, [open]);

  const patch = (next: Partial<CustomSceneSpec>) => {
    const merged = sanitizeSceneSpec({ ...draft, ...next, source: next.source ?? "custom" }, draft);
    setDraft(merged);
    applyCustomShowcaseScene(merged);
  };

  const pickPreset = (preset: CustomSceneSpec) => {
    setDraft(preset);
    setAiNote(preset.description ?? null);
    applyCustomShowcaseScene(preset);
  };

  const runAi = async (kind: "prompt" | "auto") => {
    if (aiBusy) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setAiBusy(kind);
    setAiNote(null);
    try {
      const { spec, source } = await generateCustomSceneWithAi({
        prompt: kind === "prompt" ? prompt.trim() : undefined,
        modelContext: modelContext(),
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;
      setDraft(spec);
      applyCustomShowcaseScene(spec);
      setAiNote(
        spec.description ||
          (source === "ai"
            ? `Created "${spec.name}" tailored to your model.`
            : `Applied "${spec.name}" matched to your model.`),
      );
    } catch (e) {
      if (!ac.signal.aborted) {
        toast({ tone: "danger", title: "Could not create scene", description: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      if (abortRef.current === ac) setAiBusy(null);
    }
  };

  const handleSave = () => {
    const toSave = sanitizeSceneSpec({
      ...draft,
      id: draft.id.startsWith("preset-") || draft.id.startsWith("builtin-") ? `custom-${Date.now().toString(36)}` : draft.id,
      source: "custom",
    });
    const list = saveCustomScene(toSave);
    setSaved(list);
    setDraft(toSave);
    applyCustomShowcaseScene(toSave);
    toast({ title: `Saved scene "${toSave.name}"`, description: "Available anytime from the Stage menu." });
  };

  const handleDelete = (id: string, name: string) => {
    setSaved(deleteCustomScene(id));
    toast({ title: `Removed "${name}"` });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Custom Showcase Scene"
      description="Create your own backdrop, ground surface, lighting & props — or let AI design the best scene for this model."
      size={560}
      className="sc-dialog"
    >
      <div className="sc-body">
        <div className="sc-ai-box">
          <div className="sc-ai-row">
            <Input
              size={28}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder='Describe a scene (e.g. "sunset race track", "dark marble gallery")…'
              aria-label="Describe a custom showcase scene"
              onKeyDown={(e) => {
                if (e.key === "Enter" && prompt.trim()) {
                  e.preventDefault();
                  void runAi("prompt");
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={Wand2}
              loading={aiBusy === "prompt"}
              {...disabledOf({ disabled: !prompt.trim() || aiBusy !== null, disabledReason: aiBusy ? "Generating scene…" : "Describe a scene first" })}
              onClick={() => void runAi("prompt")}
            >
              Generate
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={Sparkles}
              loading={aiBusy === "auto"}
              {...disabledOf({ disabled: aiBusy !== null, disabledReason: "Generating scene…" })}
              onClick={() => void runAi("auto")}
              title="Inspect this 3D model and automatically create the most fitting scene"
            >
              Match model
            </Button>
          </div>
          {aiNote && <p className="sc-note">{aiNote}</p>}
        </div>

        <div className="sc-section">
          <div className="sc-section-label">Curated environments</div>
          <div className="sc-presets">
            {BUILT_IN_CUSTOM_SCENES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`sc-chip${draft.id === p.id ? " is-on" : ""}`}
                onClick={() => pickPreset(p)}
                title={p.description}
              >
                <span
                  className="sc-swatch"
                  style={{ background: `linear-gradient(180deg, ${p.skyTop} 0%, ${p.skyBottom} 55%, ${p.groundColor} 56%)` }}
                  aria-hidden="true"
                />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </div>

        {saved.length > 0 && (
          <div className="sc-section">
            <div className="sc-section-label">Your saved scenes</div>
            <div className="sc-presets">
              {saved.map((s) => (
                <div key={s.id} className={`sc-chip sc-chip-saved${draft.id === s.id ? " is-on" : ""}`}>
                  <button type="button" className="sc-chip-main" onClick={() => pickPreset(s)}>
                    <span
                      className="sc-swatch"
                      style={{ background: `linear-gradient(180deg, ${s.skyTop} 0%, ${s.skyBottom} 55%, ${s.groundColor} 56%)` }}
                      aria-hidden="true"
                    />
                    <span>{s.name}</span>
                  </button>
                  <button
                    type="button"
                    className="sc-chip-del"
                    aria-label={`Delete ${s.name}`}
                    onClick={() => handleDelete(s.id, s.name)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="sc-grid">
          <Field label="Scene name">
            <Input size={28} value={draft.name} maxLength={48} onChange={(e) => patch({ name: e.target.value })} />
          </Field>
          <Field label="Lighting mood">
            <Select
              size={28}
              aria-label="Lighting mood"
              value={draft.lighting}
              onValueChange={(v) => patch({ lighting: v as LightingMood })}
              options={[...LIGHTING_OPTIONS]}
            />
          </Field>
          <Field label="Ground surface">
            <Select
              size={28}
              aria-label="Ground surface"
              value={draft.groundKind}
              onValueChange={(v) => patch({ groundKind: v as GroundMaterialKind })}
              options={[...GROUND_OPTIONS]}
            />
          </Field>
          <Field label="Contextual 3D props">
            <Select
              size={28}
              aria-label="Contextual 3D props"
              value={draft.props}
              onValueChange={(v) => patch({ props: v as PropTheme })}
              options={[...PROP_OPTIONS]}
            />
          </Field>
        </div>

        <div className="sc-colors">
          <label className="sc-color-pick">
            <span>Sky top</span>
            <input type="color" value={draft.skyTop} onChange={(e) => patch({ skyTop: e.target.value })} />
          </label>
          <label className="sc-color-pick">
            <span>Sky mid</span>
            <input type="color" value={draft.skyMid} onChange={(e) => patch({ skyMid: e.target.value })} />
          </label>
          <label className="sc-color-pick">
            <span>Horizon</span>
            <input type="color" value={draft.skyBottom} onChange={(e) => patch({ skyBottom: e.target.value })} />
          </label>
          <label className="sc-color-pick">
            <span>Ground</span>
            <input type="color" value={draft.groundColor} onChange={(e) => patch({ groundColor: e.target.value })} />
          </label>
          <label className="sc-color-pick">
            <span>Accent</span>
            <input type="color" value={draft.accentColor ?? "#e27d42"} onChange={(e) => patch({ accentColor: e.target.value })} />
          </label>
        </div>

        <div className="sc-footer">
          <Button type="button" variant="secondary" size="sm" icon={BookmarkPlus} onClick={handleSave}>
            Save custom scene
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
