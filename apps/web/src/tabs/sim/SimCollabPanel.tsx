/**
 * Multi-Viewer Live Simulation Collab & Python Bridge Panel.
 *
 * Speaks the server's `sim_*` WebSocket channel (`sim_join`, `sim_leave`,
 * `sim_request_control`, `sim_leave_queue`, `sim_release_control`,
 * `sim_steal_control`, `sim_config`, `sim_state`, `sim_state_ack`, `sim_control`)
 * via `DocSession.sendSim` / `DocSession.onSimMessage`.
 */
import { useState } from "react";
import { Check, Copy, Crown, Eye, Hand, Radio, ShieldAlert, Terminal, Users } from "lucide-react";
import type { SimWsParticipant } from "../../doc/session";
import { Badge, Button, Collapsible, Segmented, Slider, toast } from "../../ui";
import { copyText } from "../menus";

export type SimViewerRole = "controller" | "spectator" | "queued" | "local";
export type SimCameraMode = "free" | "follow";

export interface SimCollabState {
  role: SimViewerRole;
  queuePosition: number;
  controller: SimWsParticipant | null;
  queue: SimWsParticipant[];
  spectators: SimWsParticipant[];
  spectatorCount: number;
  maxSpectators: number;
  bridgeConnected: boolean;
  fullReason: string | null;
}

export interface SimCollabPanelProps {
  mode: "local" | "server";
  docId: string;
  tabId: string;
  branch?: string;
  canEdit: boolean;
  collab: SimCollabState;
  cameraMode: SimCameraMode;
  onCameraModeChange: (mode: SimCameraMode) => void;
  onRequestControl: () => void;
  onLeaveQueue: () => void;
  onReleaseControl: () => void;
  onStealControl: () => void;
  onMaxSpectatorsChange: (max: number) => void;
}

export function SimCollabPanel({
  mode,
  docId,
  tabId,
  branch = "main",
  canEdit,
  collab,
  cameraMode,
  onCameraModeChange,
  onRequestControl,
  onLeaveQueue,
  onReleaseControl,
  onStealControl,
  onMaxSpectatorsChange,
}: SimCollabPanelProps) {
  const [copied, setCopied] = useState(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
  const branchFlag = branch && branch !== "main" ? ` --branch ${branch}` : "";
  const pythonCmd = `python -m graphicad.sim --url ${origin} --doc ${docId} --tab ${tabId}${branchFlag} --model scene.xml --token <API_TOKEN>`;

  const handleCopy = async () => {
    await copyText(pythonCmd);
    setCopied(true);
    toast({ title: "Copied Python bridge command" });
    setTimeout(() => setCopied(false), 1800);
  };

  const roleBadge = (() => {
    if (collab.bridgeConnected) {
      return { label: "Python Bridge Live", tone: "merged" as const, icon: Radio };
    }
    switch (collab.role) {
      case "controller":
        return { label: "Controlling", tone: "success" as const, icon: Crown };
      case "queued":
        return { label: `Queued (#${Math.max(1, collab.queuePosition)})`, tone: "warning" as const, icon: Hand };
      case "spectator":
        return { label: "Spectating", tone: "accent" as const, icon: Eye };
      default:
        return { label: "Local session", tone: "neutral" as const, icon: Crown };
    }
  })();

  const RoleIcon = roleBadge.icon;
  const isLocal = mode === "local";

  return (
    <div className="sim-collab-panel">
      <div className="sim-section-card">
        <div className="sim-collab-header">
          <Badge tone={roleBadge.tone} icon={RoleIcon}>
            {roleBadge.label}
          </Badge>
          {!isLocal && (
            <span className="sim-collab-count num" title="Active spectators and room limit">
              <Users size={13} aria-hidden="true" />
              {collab.spectatorCount} / {collab.maxSpectators}
            </span>
          )}
        </div>

        {collab.fullReason && (
          <div className="sim-alert sim-alert--warn" role="status">
            <ShieldAlert size={14} aria-hidden="true" />
            <span>{collab.fullReason}</span>
          </div>
        )}

        {isLocal ? (
          <p className="sim-muted">
            Multi-viewer streaming and the Python live bridge require a Thrivima server session. Local MuJoCo physics runs directly in this browser tab.
          </p>
        ) : (
          <>
            <div className="sim-collab-meta">
              <div className="sim-kv">
                <span className="sim-kv-label">Controller</span>
                <span className="sim-kv-val">
                  {collab.controller
                    ? `${collab.controller.name}${collab.controller.is_bridge ? " (Python)" : ""}`
                    : "None"}
                </span>
              </div>
              <div className="sim-kv">
                <span className="sim-kv-label">Spectators</span>
                <span className="sim-kv-val num">{collab.spectatorCount}</span>
              </div>
            </div>

            {collab.bridgeConnected && (
              <p className="sim-muted">
                A local Python MuJoCo script is streaming frames into this viewport. Play, Pause, Reset, joint sliders, and Ctrl+Drag forces forward live to Python.
              </p>
            )}

            <div className="sim-btn-row">
              {collab.role === "spectator" && !collab.bridgeConnected && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={Hand}
                  disabled={!canEdit}
                  disabledReason="View-only collaborators can spectate but cannot control the simulation"
                  onClick={onRequestControl}
                >
                  Request control
                </Button>
              )}
              {collab.role === "queued" && (
                <Button size="sm" variant="secondary" onClick={onLeaveQueue}>
                  Leave queue
                </Button>
              )}
              {collab.role === "controller" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={collab.queue.length === 0 && collab.spectatorCount === 0}
                  disabledReason="No other participant is waiting to take control"
                  onClick={onReleaseControl}
                >
                  Release control
                </Button>
              )}
              {collab.role !== "controller" && canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={Crown}
                  onClick={onStealControl}
                >
                  Steal control
                </Button>
              )}
            </div>

            {collab.role === "controller" && (
              <div className="sim-field-group">
                <div className="sim-field-row">
                  <span className="sim-field-label">Max spectators</span>
                  <span className="sim-field-val num">{collab.maxSpectators}</span>
                </div>
                <Slider
                  aria-label="Max spectators"
                  min={0}
                  max={32}
                  step={1}
                  value={collab.maxSpectators}
                  onValueChange={onMaxSpectatorsChange}
                />
              </div>
            )}

            {(collab.role === "spectator" || collab.role === "queued") && (
              <div className="sim-field-group">
                <span className="sim-field-label">Camera mode</span>
                <Segmented
                  aria-label="Spectator camera mode"
                  value={cameraMode}
                  onValueChange={(v) => onCameraModeChange(v as SimCameraMode)}
                  options={[
                    { value: "free", label: "Free orbit" },
                    { value: "follow", label: "Follow controller" },
                  ]}
                />
              </div>
            )}

            {collab.queue.length > 0 && (
              <div className="sim-collab-list">
                <span className="sim-field-label">Control queue ({collab.queue.length})</span>
                <ol className="sim-queue-ol">
                  {collab.queue.map((p, idx) => (
                    <li key={`${p.client}-${idx}`} className="sim-queue-item">
                      <span className="num">#{idx + 1}</span>
                      <span>{p.name}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {collab.spectators.length > 0 && (
              <div className="sim-collab-list">
                <span className="sim-field-label">Viewers ({collab.spectators.length})</span>
                <ul className="sim-viewer-ul">
                  {collab.spectators.map((p) => (
                    <li key={p.client} className="sim-viewer-item">
                      <span>{p.name}</span>
                      {p.can_edit && <Badge tone="neutral">Editor</Badge>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      <Collapsible title="Connect local Python" defaultOpen={collab.bridgeConnected}>
        <div className="sim-python-box">
          <p className="sim-muted">
            Stream your own Python MuJoCo / RL policy into this tab and receive live browser interactions:
          </p>
          <pre className="sim-code-block">
            <code>{pythonCmd}</code>
          </pre>
          <div className="sim-btn-row">
            <Button
              size="sm"
              variant="secondary"
              icon={copied ? Check : Copy}
              onClick={() => void handleCopy()}
            >
              {copied ? "Copied" : "Copy command"}
            </Button>
            <Badge tone="neutral" icon={Terminal}>
              graphicad.sim
            </Badge>
          </div>
        </div>
      </Collapsible>
    </div>
  );
}
