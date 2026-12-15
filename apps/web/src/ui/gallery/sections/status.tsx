/**
 * StatusBar (plan section 2.5, W2/W3): the Component bar idle, rebuilding
 * and with errors, the sketch bar, and the bar squeezed to 440 px, where text
 * truncates instead of wrapping. The state text is the role=status item; its
 * mark is StatusDot's shape for the tone. Display units are a menu ("mm ▾").
 */
import { AlertCircle, Ruler } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { MenuItem } from "../../components/Menu";
import { StatusBar, StatusDivider, StatusItem } from "../../components/StatusBar";
import demoCss from "../layout-demo/demo.css?inline";
import sectionCss from "./status.css?inline";

export const title = "Status bar";
export const order = 73;

function Row({ caption, width, children }: { caption: string; width?: number; children: ReactNode }) {
  return (
    <figure className="ui-lgx-figure" style={width ? { maxWidth: width } : undefined}>
      <figcaption className="ui-lgx-caption"><strong>{caption}</strong></figcaption>
      <div className="ui-lgx-statusframe">{children}</div>
    </figure>
  );
}

type Unit = "mm" | "cm" | "in";
const UNIT_NAMES: Record<Unit, string> = { mm: "Millimetres", cm: "Centimetres", in: "Inches" };

export default function StatusSection() {
  const [units, setUnits] = useState<Unit>("mm");
  const [last, setLast] = useState<string | null>(null);
  const unitItems = (): MenuItem[] =>
    (Object.keys(UNIT_NAMES) as Unit[]).map((u) => ({ kind: "radio", group: "units", value: u, label: UNIT_NAMES[u], checked: units === u, onSelect: () => setUnits(u) }));
  const unitButton = (
    <StatusItem title="Display units" aria-label={`Display units: ${units}`} menu={unitItems}>
      {units}
    </StatusItem>
  );
  const measure = units === "mm" ? "1 840 mm²" : units === "cm" ? "18.4 cm²" : "2.85 in²";
  return (
    <div className="ui-lgx ui-lgx-status">
      <style>{demoCss + sectionCss}</style>
      <p className="ui-lgx-lead">
        24 px with left, centre and right slots. Items that do something are buttons (the error jump) or menu buttons (the unit switch); the state
        text is the one role=status item, so screen readers hear "Rebuilding" and "Up to date" but not every timing. Status is never colour alone:
        each tone has StatusDot's shape (a triangle for warnings, a square for errors).
      </p>
      <p className="ui-lgx-log" role="status">
        Last action: <strong>{last ?? "none yet"}</strong>
      </p>
      <Row caption="Component, idle, one face selected">
        <StatusBar
          left={
            <>
              <StatusItem tone="success" live>Up to date</StatusItem>
              <StatusItem muted numeric>42 ms</StatusItem>
            </>
          }
          center={
            <>
              <StatusItem icon={Ruler}>Face</StatusItem>
              <StatusItem numeric>{measure}</StatusItem>
              <StatusItem muted>normal +Z</StatusItem>
            </>
          }
          right={unitButton}
        />
      </Row>
      <Row caption="Rebuilding">
        <StatusBar left={<StatusItem tone="busy" live>Rebuilding…</StatusItem>} right={unitButton} />
      </Row>
      <Row caption="Feature errors">
        <StatusBar
          left={
            <>
              <StatusItem tone="danger" live>2 feature errors</StatusItem>
              <StatusDivider />
              <StatusItem icon={AlertCircle} title="Go to the first failing feature" onClick={() => setLast("Show first error")}>
                Fillet 1 failed · Show
              </StatusItem>
            </>
          }
          right={unitButton}
        />
      </Row>
      <Row caption="Sketch (W3)">
        <StatusBar
          left={<StatusItem tone="accent" live>Under-defined · 2 DOF</StatusItem>}
          center={<StatusItem>Line: click the start point · Shift turns off snapping</StatusItem>}
          right={
            <>
              <StatusItem muted numeric>Grid 5 mm</StatusItem>
              <StatusItem muted>2 regions</StatusItem>
            </>
          }
        />
      </Row>
      <Row caption="Local mode, offline">
        <StatusBar left={<StatusItem tone="warning" live>Offline: changes are kept on this device</StatusItem>} right={unitButton} />
      </Row>
      <Row caption="440 px: text truncates, nothing wraps" width={440}>
        <StatusBar
          left={<StatusItem tone="success" live>Up to date</StatusItem>}
          center={<StatusItem>Line: click the start point · Shift turns off snapping · Tab types a length</StatusItem>}
          right={unitButton}
        />
      </Row>
    </div>
  );
}
