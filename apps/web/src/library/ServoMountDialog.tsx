/**
 * "Servo mount…" (lazy): the servo mount generator's dialog
 * (ai-core library/servoMount.ts). Select a flat face of the part (and a
 * round edge, a hole's wall or a sketch point for the servo's axis), then
 * run it: one custom feature cuts the pocket or plate, the screw pattern
 * and the horn interface, parametric on the servo. Like any feature, it
 * works on the selection made first;
 * every size stays editable in the feature's own dialog afterwards.
 */
import { phrase } from "../i18n";
import { MOUNT_KINDS, planServoMount, resolveItem, type MountKind, type PlanContext } from "@graphicad/ai-core/src/library";
import { useEffect, useState } from "react";
import type { DocSession } from "../doc/session";
import type { Op } from "../doc/types";
import { local } from "../kernel/local";
import { paletteSelection } from "../shell/palette/state";
import { newId } from "../tabs/assembly/model";
import { offWhen } from "../tabs/offWhen";
import { Button, Checkbox, Dialog, Field, NumberInput, Segmented, Select, toast } from "../ui";

const SERVOS = [
  { value: "sts3215", label: "Feetech STS3215" },
  { value: "mg996r", label: "TowerPro MG996R" },
  { value: "sg90", label: "TowerPro SG90" },
];
const ANGLES = [0, 90, 180, 270].map((a) => ({ value: String(a), label: `${a}°` }));

/** The mount's face and axis from a Component selection: the first face, then a round edge, a second face or a sketch point. */
export function mountPicks(refs: readonly string[]): { face?: string; axis?: string } {
  const face = refs.find((r) => r.startsWith("face:"));
  const axis = refs.find((r) => r !== face && (r.startsWith("edge:") || r.startsWith("face:") || r.startsWith("spoint:") || r.startsWith("axis:")));
  return { ...(face ? { face } : {}), ...(axis ? { axis } : {}) };
}

export default function ServoMountDialog({ open, onClose, session, tabId }: { open: boolean; onClose: () => void; session: DocSession; tabId: string | null }) {
  const [servo, setServo] = useState("sts3215");
  const [kind, setKind] = useState<MountKind>("pocket");
  const [clearance, setClearance] = useState(0.3);
  const [depth, setDepth] = useState(0);
  const [plate, setPlate] = useState(4);
  const [recess, setRecess] = useState(0);
  const [angle, setAngle] = useState(0);
  const [flip, setFlip] = useState(false);
  const [picks, setPicks] = useState(() => mountPicks(paletteSelection()));
  useEffect(() => {
    if (!open) return;
    setPicks(mountPicks(paletteSelection()));
    const t = window.setInterval(() => setPicks((p) => {
      const n = mountPicks(paletteSelection());
      return n.face === p.face && n.axis === p.axis ? p : n;
    }), 400);
    return () => window.clearInterval(t);
  }, [open]);
  const reason = !tabId ? "Open a Component: the mount cuts into its part" : !picks.face ? "Select a flat face of the part first (and a round edge or hole for the servo's axis), then open Servo mount" : null;
  const info = MOUNT_KINDS.find((k) => k.value === kind)!;
  const insert = () => {
    if (reason || !tabId) return;
    try {
      const r = resolveItem("servo", servo);
      if (!r.pick) throw new Error(r.error);
      const ctx: PlanContext = { doc: session.doc() as unknown as PlanContext["doc"], newId, between: local.orderKeyBetween };
      const plan = planServoMount(ctx, tabId, r.pick, { face: picks.face!, ...(picks.axis ? { axis: picks.axis } : {}), angle, flip }, { kind, clearance, depth, plate, hornRecess: recess });
      if (!session.apply({ op: "batch", ops: plan.ops as unknown as Op[] })) throw new Error("The Component could not be changed");
      toast({ title: `Added ${plan.feature.name}`, description: "Its sizes are parameters: open the feature to change them. Undo removes it." });
      onClose();
    } catch (e) {
      toast({ tone: "danger", title: "Not added", description: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={phrase("Servo mount")} size={560} className="lib-mount"
      description="Cuts a servo's mount into the part on the selected face: pocket or plate, its screw pattern and the horn interface."
      onSubmit={(e) => (e.preventDefault(), insert())}
      footer={<>
        <Button type="button" variant="ghost" size="md" onClick={onClose}>{phrase("Cancel")}</Button>
        <Button type="submit" variant="primary" size="md" {...offWhen(reason)}>{phrase("Add mount")}</Button>
      </>}>
      <Field label="Servo" orientation="horizontal">
        <Select size={28} aria-label={phrase("Servo")} value={servo} onValueChange={setServo} options={SERVOS} />
      </Field>
      <Field label="Mount" orientation="horizontal" hint={info.help}>
        <Segmented aria-label={phrase("Mount")} size={28} value={kind} onValueChange={(v) => setKind(v as MountKind)} options={MOUNT_KINDS.map((k) => ({ value: k.value, label: k.label }))} />
      </Field>
      <dl className="lib-mount-picks" data-face={picks.face ?? ""} data-axis={picks.axis ?? ""}>
        <dt>{phrase("Face")}</dt><dd>{picks.face ? "Selected face" : "None selected"}</dd>
        <dt>{phrase("Axis")}</dt><dd>{picks.axis ? (picks.axis.startsWith("spoint:") ? "Selected point" : "Selected edge or round face") : "The face's centre"}</dd>
      </dl>
      <Field label="Clearance" orientation="horizontal">
        <NumberInput size={28} aria-label={phrase("Clearance")} value={clearance} unit="mm" min={0} max={2} step={0.05} onChange={(_t, v) => v != null && setClearance(v)} />
      </Field>
      {kind === "pocket" ? (
        <Field label="Pocket depth" orientation="horizontal" hint="0: the servo's whole depth">
          <NumberInput size={28} aria-label={phrase("Pocket depth")} value={depth} unit="mm" min={0} max={80} step={0.5} onChange={(_t, v) => v != null && setDepth(v)} />
        </Field>
      ) : (
        <Field label="Plate thickness" orientation="horizontal">
          <NumberInput size={28} aria-label={phrase("Plate thickness")} value={plate} unit="mm" min={1} max={30} step={0.5} onChange={(_t, v) => v != null && setPlate(v)} />
        </Field>
      )}
      {kind === "horn" && (
        <Field label="Horn recess" orientation="horizontal" hint="0: the horn sits on the face">
          <NumberInput size={28} aria-label={phrase("Horn recess")} value={recess} unit="mm" min={0} max={10} step={0.1} onChange={(_t, v) => v != null && setRecess(v)} />
        </Field>
      )}
      <Field label="Turn" orientation="horizontal" hint="The case's direction about the face's normal">
        <Select size={28} aria-label={phrase("Turn")} value={String(angle)} onValueChange={(v) => setAngle(Number(v))} options={ANGLES} />
      </Field>
      <Checkbox label="Flip" description="Cut from the other side of the face" checked={flip} onCheckedChange={setFlip} />
    </Dialog>
  );
}
