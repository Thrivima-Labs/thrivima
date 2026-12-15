/**
 * Display (plan section 2.5): Badge, StatusDot, Avatar and AvatarStack,
 * ProgressBar, Spinner, Skeleton, EmptyState, Tabs, Card and Table, each in
 * its states. Hover and focus samples are forced with ForceState. Presence
 * colours are the --presence-* tokens here; in the app the server assigns
 * them. Notification counts are accent everywhere.
 */
import {
  CircleCheck, Clock, File, FileText, GitBranch, GitMerge, MessageSquare, Plus, SearchX, Shapes, TriangleAlert, Upload,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type AvatarPerson, Avatar, AvatarStack } from "../../components/Avatar";
import { Badge } from "../../components/Badge";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { ProgressBar } from "../../components/ProgressBar";
import { Skeleton, SkeletonText } from "../../components/Skeleton";
import { Spinner } from "../../components/Spinner";
import { StatusDot } from "../../components/StatusDot";
import { Table } from "../../components/Table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/Tabs";
import { Part } from "../../icons/cad/core";
import { ensureForcedStates, ForceState } from "../ForceState";
// Inlined, not imported for their side effect: production builds drop the gallery's JS but would keep side-effect stylesheets.
import formsCss from "./forms.css?inline";
import sectionCss from "./display.css?inline";

export const title = "Display";
export const order = 40;

const PEOPLE: AvatarPerson[] = [
  { id: "1", name: "Ana López", color: "var(--presence-7)", detail: "Component 1" },
  { id: "2", name: "Kenji Watanabe", color: "var(--presence-4)", detail: "Drawing 1" },
  { id: "3", name: "Priya Raman", color: "var(--presence-1)", detail: "Assembly 1" },
  { id: "4", name: "Tomás Novak", color: "var(--presence-6)", detail: "Component 1" },
  { id: "5", name: "Lea Fischer", color: "var(--presence-8)", detail: "BOM" },
  { id: "6", name: "Omar Haddad", color: "var(--presence-5)", detail: "main.scad" },
  { id: "7", name: "hello@example.com", detail: "Viewing" },
];

const PRESENCE = Array.from({ length: 8 }, (_, i) => `--presence-${i + 1}`);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ui-gx-row">
      <span className="ui-gx-label">{label}</span>
      <div className="ui-gx-row-items">{children}</div>
    </div>
  );
}

function Badges() {
  return (
    <div className="ui-gx-panel ui-gx-rows">
      <Row label="Soft (default)">
        <Badge>Draft</Badge>
        <Badge tone="accent">In review</Badge>
        <Badge tone="success" icon={CircleCheck}>Released</Badge>
        <Badge tone="warning" icon={TriangleAlert}>Out of date</Badge>
        <Badge tone="danger">Rejected</Badge>
        <Badge tone="merged" icon={GitMerge}>Merged</Badge>
      </Row>
      <Row label="Solid">
        <Badge variant="solid">Local</Badge>
        <Badge variant="solid" tone="accent">New</Badge>
        <Badge variant="solid" tone="success">Passed</Badge>
        <Badge variant="solid" tone="warning">3 warnings</Badge>
        <Badge variant="solid" tone="danger">2 errors</Badge>
        <Badge variant="solid" tone="merged">Merged</Badge>
      </Row>
      <Row label="Outline">
        <Badge variant="outline">STEP</Badge>
        <Badge variant="outline" tone="accent" icon={GitBranch}>main</Badge>
        <Badge variant="outline" tone="success">Rev A</Badge>
        <Badge variant="outline" tone="warning">Pending</Badge>
        <Badge variant="outline" tone="danger">Obsolete</Badge>
        <Badge variant="outline" tone="merged">v12</Badge>
      </Row>
      <Row label="Counts, 16 px">
        <Badge size="sm">4</Badge>
        <span className="ui-gx-note">Panel and tab counts: neutral</span>
        <Badge size="sm" variant="solid" tone="accent">3</Badge>
        <Badge size="sm" variant="solid" tone="accent">12</Badge>
        <Badge size="sm" variant="solid" tone="accent">99+</Badge>
        <span className="ui-gx-railbtn" aria-label="Comments, 3 unread" role="img">
          <MessageSquare size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
          <Badge size="sm" variant="solid" tone="accent" className="ui-gx-railbadge">3</Badge>
        </span>
        <span className="ui-gx-note">Notifications: accent, never danger</span>
      </Row>
    </div>
  );
}

function Statuses() {
  return (
    <div className="ui-gx-panel ui-gx-rows">
      <Row label="Tones and shapes">
        <StatusDot tone="neutral" label="Offline" />
        <StatusDot tone="accent" label="Connecting" pulse />
        <StatusDot tone="success" label="Live" />
        <StatusDot tone="warning" label="2 warnings" />
        <StatusDot tone="danger" label="Rebuild failed" />
        <StatusDot tone="merged" label="Merged" />
      </Row>
      <Row label="In a status bar">
        <div className="ui-gx-statusbar">
          <StatusDot tone="success" label="Up to date" />
          <span className="ui-gx-statusmeta num">42 ms</span>
          <span className="ui-gx-statussep" aria-hidden="true" />
          <span>Face · 1 840 mm² · normal +Z</span>
          <span className="ui-gx-statussep" aria-hidden="true" />
          <StatusDot tone="danger" label="1 error" />
          <span className="ui-gx-grow" />
          <StatusDot tone="accent" label="Under-defined · 2 DOF" />
        </div>
      </Row>
      <Row label="Label hidden (shape stays)">
        <span className="ui-gx-listrow">
          <StatusDot tone="danger" label="Fillet 1 failed" hideLabel />
          Fillet 1
        </span>
        <span className="ui-gx-listrow">
          <StatusDot tone="warning" label="Sketch 2 is under-defined" hideLabel />
          Sketch 2
        </span>
        <span className="ui-gx-listrow">
          <StatusDot tone="success" label="Extrude 1 rebuilt" hideLabel />
          Extrude 1
        </span>
      </Row>
    </div>
  );
}

function Avatars() {
  const [following, setFollowing] = useState<string | null>("4");
  const people = PEOPLE.map((p) => ({ ...p, following: p.id === following }));
  return (
    <div className="ui-gx-panel ui-gx-rows">
      <Row label="Sizes 20 to 40">
        {([20, 24, 28, 32, 40] as const).map((s) => (
          <Avatar key={s} size={s} name="Ana López" color="var(--presence-7)" title={`Ana López · ${s} px`} />
        ))}
        <Avatar size={20} name="Kenji Watanabe" color="var(--presence-4)" title="20 px shows one initial" />
        <Avatar size={28} name="hello@example.com" title="No presence colour: neutral" />
        <Avatar size={28} name="Kenji Watanabe" color="var(--presence-4)" following title="Following Kenji Watanabe" />
      </Row>
      <Row label="Presence colours, --presence-1 to 8">
        {PRESENCE.map((token, i) => (
          <Avatar key={token} size={28} name={PEOPLE[i % 6].name} color={`var(${token})`} title={token} />
        ))}
      </Row>
      <Row label="Stacks, max 4 then +N">
        <AvatarStack people={PEOPLE.slice(0, 3)} aria-label="People in this document" />
        <AvatarStack people={PEOPLE} aria-label="People in this document" />
        <AvatarStack people={PEOPLE.slice(0, 5)} size={24} aria-label="Reviewers" />
      </Row>
      <Row label="Clickable: follow">
        <AvatarStack
          people={people}
          aria-label="People in this document"
          onClickPerson={(p) => setFollowing((cur) => (cur === p.id ? null : p.id))}
        />
        <ForceState state="hover">
          <Avatar size={28} name="Priya Raman" color="var(--presence-1)" onClick={() => undefined} />
        </ForceState>
        <ForceState state="focus">
          <Avatar size={28} name="Lea Fischer" color="var(--presence-8)" onClick={() => undefined} />
        </ForceState>
        <span className="ui-gx-note">
          {following ? `Following ${PEOPLE.find((p) => p.id === following)?.name}` : "Click an avatar to follow their view"}
        </span>
      </Row>
    </div>
  );
}

function Loading() {
  return (
    <div className="ui-gx-loading">
      <div className="ui-gx-panel ui-gx-rows">
        <Row label="Rebuild, 2 px">
          <div className="ui-gx-toolbar-mock">
            <div className="ui-gx-toolbar-mock-bar">
              <Spinner size={12} label="" />
              <span>Rebuilding Fillet 1…</span>
            </div>
            <ProgressBar label="Rebuilding" />
          </div>
        </Row>
        <Row label="Determinate, 4 px">
          <div className="ui-gx-progress-list">
            <div><span>Uploading bracket.step</span><ProgressBar size={4} value={35} label="Uploading bracket.step" /></div>
            <div><span>Exporting drawing</span><ProgressBar size={4} value={72} label="Exporting drawing" /></div>
            <div><span>Export finished</span><ProgressBar size={4} value={100} tone="success" label="Export finished" /></div>
            <div><span>Upload failed at 60 %</span><ProgressBar size={4} value={60} tone="danger" label="Upload failed" /></div>
          </div>
        </Row>
        <Row label="Spinner 12 to 32">
          <Spinner size={12} />
          <Spinner size={16} />
          <Spinner size={20} />
          <Spinner size={24} />
          <Spinner size={32} />
          <span className="ui-gx-inline-status">
            <Spinner size={12} label="" /> Saving…
          </span>
        </Row>
      </div>
      <div className="ui-gx-panel" aria-busy="true" aria-label="Loading documents">
        <div className="ui-gx-skeleton-cards">
          {[0, 1, 2].map((i) => (
            <div key={i} className="ui-gx-skeleton-card">
              <Skeleton height={96} radius="md" />
              <Skeleton width="70%" height={12} />
              <span className="ui-gx-skeleton-meta">
                <Skeleton circle width={20} />
                <Skeleton width={90} height={10} />
              </span>
            </div>
          ))}
        </div>
        <div className="ui-gx-skeleton-list">
          {[0, 1, 2].map((i) => (
            <span key={i} className="ui-gx-skeleton-row">
              <Skeleton width={16} height={16} radius="xs" />
              <Skeleton width={`${60 - i * 12}%`} height={10} />
            </span>
          ))}
          <SkeletonText lines={2} />
        </div>
      </div>
    </div>
  );
}

function Empties() {
  const [query, setQuery] = useState("gearbox");
  return (
    <div className="ui-gx-empties">
      <div className="ui-gx-canvas">
        <EmptyState
          icon={Shapes}
          title="Start your part"
          description="Sketch on a plane to begin, or insert an OpenSCAD feature."
          primary={{ label: "Sketch on Top plane", onClick: () => undefined, icon: Plus }}
          secondary={{ label: "Open a sample", onClick: () => undefined }}
        />
      </div>
      <div className="ui-gx-sidepanel">
        <div className="ui-gx-sidepanel-head">Comments</div>
        <EmptyState
          size="sm"
          icon={MessageSquare}
          title="No comments yet"
          description="Select a face or a feature, then add a comment to start a thread."
          primary={{ label: "Add comment", onClick: () => undefined }}
        />
      </div>
      <div className="ui-gx-sidepanel">
        <div className="ui-gx-sidepanel-head">Documents</div>
        {query ? (
          <EmptyState
            size="sm"
            icon={SearchX}
            title={`No documents match “${query}”`}
            description="Check the spelling, or search every project."
            secondary={{ label: "Clear search", onClick: () => setQuery("") }}
          />
        ) : (
          <EmptyState size="sm" icon={FileText} title="Search cleared" description="All 12 documents are listed again." secondary={{ label: "Search again", onClick: () => setQuery("gearbox") }} />
        )}
      </div>
    </div>
  );
}

function TabsDemo() {
  const [tab, setTab] = useState("code");
  return (
    <div className="ui-gx-tabs">
      <div className="ui-gx-panel ui-gx-tabpanel">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label="OpenSCAD panes">
            <TabsTrigger value="code">Code</TabsTrigger>
            <TabsTrigger value="customizer" count={4}>Customizer</TabsTrigger>
            <TabsTrigger value="console" disabled>Console</TabsTrigger>
          </TabsList>
          <TabsContent value="code" className="ui-gx-tabcontent">
            <code>{"cube([20, 10, 5], center = true);"}</code>
          </TabsContent>
          <TabsContent value="customizer" className="ui-gx-tabcontent">4 parameters: width, depth, height, wall.</TabsContent>
          <TabsContent value="console" className="ui-gx-tabcontent">No messages.</TabsContent>
        </Tabs>
      </div>
      <div className="ui-gx-panel ui-gx-rows">
        <Row label="Hover, focus">
          <Tabs defaultValue="a">
            <TabsList aria-label="States, hover">
              <TabsTrigger value="a">Conversation</TabsTrigger>
              <ForceState state="hover" target='[role="tab"]'>
                <TabsTrigger value="b">Changes</TabsTrigger>
              </ForceState>
              <ForceState state="focus" target='[role="tab"]'>
                <TabsTrigger value="c">3D</TabsTrigger>
              </ForceState>
            </TabsList>
          </Tabs>
        </Row>
        <Row label="Small, icons">
          <Tabs defaultValue="parts">
            <TabsList size="sm" aria-label="Tree">
              <TabsTrigger value="parts" icon={Part}>Parts</TabsTrigger>
              <TabsTrigger value="history" icon={Clock}>History</TabsTrigger>
              <TabsTrigger value="reviews" icon={GitMerge} count={2}>Reviews</TabsTrigger>
            </TabsList>
          </Tabs>
        </Row>
        <Row label="Pills, fill">
          <div className="ui-gx-pills">
            <Tabs defaultValue="edges">
              <TabsList variant="pills" fill aria-label="Display">
                <TabsTrigger value="shaded">Shaded</TabsTrigger>
                <TabsTrigger value="edges">With edges</TabsTrigger>
                <TabsTrigger value="wire">Wireframe</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </Row>
      </div>
    </div>
  );
}

function DocCard({ name, edited, who, color, badge, selected, state }: { name: string; edited: string; who: string; color?: string; badge?: ReactNode; selected?: boolean; state?: "hover" | "focus" }) {
  const card = (
    <Card as="article" padding="none" interactive selected={selected}>
      {/* No thumbnail yet: a document, not a part, so not the cube. */}
      <div className="ui-card-media">
        <File size={32} strokeWidth={1.5} absoluteStrokeWidth aria-hidden />
      </div>
      <div className="ui-card-body">
        <h4 className="ui-card-title">
          <a className="ui-card-link" href="#/__ui/?section=display" onClick={(e) => e.preventDefault()}>
            {name}
          </a>
        </h4>
        <div className="ui-card-meta">
          <Avatar size={20} name={who} color={color} />
          <span className="ui-truncate">{edited}</span>
          {badge}
        </div>
      </div>
    </Card>
  );
  return state ? (
    <ForceState state={state} target={state === "focus" ? ".ui-card-link" : ".ui-card"}>
      {card}
    </ForceState>
  ) : (
    card
  );
}

function Cards() {
  return (
    <div className="ui-gx-cards">
      <div>
        <span className="ui-gx-label">Default</span>
        <DocCard name="Gearbox housing" edited="Edited 2 min ago" who="Ana López" color="var(--presence-7)" />
      </div>
      <div>
        <span className="ui-gx-label">Hover</span>
        <DocCard name="Bracket, rev B" edited="Edited yesterday" who="Kenji Watanabe" color="var(--presence-4)" badge={<Badge tone="accent">Shared</Badge>} state="hover" />
      </div>
      <div>
        <span className="ui-gx-label">Selected</span>
        <DocCard name="Sensor enclosure" edited="Edited 3 days ago" who="Priya Raman" color="var(--presence-1)" selected />
      </div>
      <div>
        <span className="ui-gx-label">Focus (keyboard)</span>
        <DocCard name="Fixture plate with a very long name that truncates" edited="Edited Oct 12" who="hello@example.com" state="focus" />
      </div>
      <div>
        <span className="ui-gx-label">Plain card</span>
        <Card>
          <h4 className="ui-card-title">Import a STEP file</h4>
          <p className="ui-gx-note">Bring parts from another CAD tool. They arrive as solid bodies you can sketch on and fillet.</p>
          <div className="ui-card-actions">
            <span className="ui-gx-inline-status">
              <Upload size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden /> .step, .stp up to 200 MB
            </span>
          </div>
        </Card>
      </div>
    </div>
  );
}

const BOM = [
  ["Housing, lower", "Aluminium 6061", 1, 212.4, 18.2],
  ["Housing, upper", "Aluminium 6061", 1, 188.9, 16.75],
  ["Shaft, input", "Steel, 42CrMo4", 1, 96.0, 7.4],
  ["Spur gear, 24T", "Steel, 16MnCr5", 2, 41.25, 5.1],
  ["Bearing 6201-2RS", "Bought out", 4, 37.0, 2.85],
  ["Seal, radial 12x24x7", "NBR", 2, 3.6, 0.9],
  ["Cap screw M4x12", "Steel 8.8, zinc", 12, 1.9, 0.06],
  ["Gasket", "Cork-rubber", 1, 4.1, 1.2],
  ["Breather plug", "Brass", 1, 8.3, 2.4],
] as const;

function BomTable() {
  const wrap = useRef<HTMLDivElement>(null);
  // Scrolled a little so the screenshot shows the header staying put over the rows.
  useLayoutEffect(() => {
    ensureForcedStates();
    const frame = wrap.current?.querySelector(".ui-table-wrap");
    if (frame) frame.scrollTop = 40;
  }, []);
  const mass = BOM.reduce((s, r) => s + r[2] * r[3], 0);
  const cost = BOM.reduce((s, r) => s + r[2] * r[4], 0);
  return (
    <div ref={wrap} className="ui-gx-table">
      <Table maxHeight={260} aria-label="Bill of materials">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Part</th>
            <th>Material</th>
            <th className="num">Qty</th>
            <th className="num">Mass (g)</th>
            <th className="num">Unit cost (€)</th>
          </tr>
        </thead>
        <tbody>
          {BOM.map((r, i) => (
            <BomRow key={r[0]} i={i} r={r} selected={i === 2} hover={i === 4} />
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td />
            <td>Total</td>
            <td className="ui-table-muted">9 parts</td>
            <td className="num">{BOM.reduce((s, r) => s + r[2], 0)}</td>
            <td className="num">{mass.toFixed(1)}</td>
            <td className="num">{cost.toFixed(2)}</td>
          </tr>
        </tfoot>
      </Table>
      <p className="ui-gx-note">Shaft, input is selected (fill plus accent bar); Bearing is hovered; numbers are right-aligned and tabular.</p>
    </div>
  );
}

// ForceState's wrapper cannot sit inside <tbody>, so the hovered row carries its attribute directly.
function BomRow({ i, r, selected, hover }: { i: number; r: (typeof BOM)[number]; selected?: boolean; hover?: boolean }) {
  return (
    <tr aria-selected={selected || undefined} data-force-hover={hover ? "" : undefined}>
      <td className="num ui-table-muted">{i + 1}</td>
      <td>{r[0]}</td>
      <td className="ui-table-muted">{r[1]}</td>
      <td className="num">{r[2]}</td>
      <td className="num">{r[3].toFixed(1)}</td>
      <td className="num">{r[4].toFixed(2)}</td>
    </tr>
  );
}

export default function DisplaySection() {
  return (
    <div className="ui-gx">
      <style>{formsCss}</style>
      <style>{sectionCss}</style>
      <h3 className="ui-gx-h">Badge</h3>
      <Badges />
      <h3 className="ui-gx-h">StatusDot: a shape per tone, always with a label</h3>
      <Statuses />
      <h3 className="ui-gx-h">Avatar and AvatarStack</h3>
      <Avatars />
      <h3 className="ui-gx-h">ProgressBar, Spinner, Skeleton</h3>
      <Loading />
      <h3 className="ui-gx-h">EmptyState</h3>
      <Empties />
      <h3 className="ui-gx-h">Tabs</h3>
      <TabsDemo />
      <h3 className="ui-gx-h">Card</h3>
      <Cards />
      <h3 className="ui-gx-h">Table</h3>
      <BomTable />
    </div>
  );
}
