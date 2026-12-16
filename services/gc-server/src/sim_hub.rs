//! Multi-viewer live simulation hub (Phase 2).
//!
//! Coordinates per-room (`(doc_id, branch, tab_id)`) Controller / Spectator
//! roles, a FIFO control queue, idle handoff, authorized control-command
//! forwarding (e.g. browser editor driving a connected Python SDK bridge),
//! and latest-wins ACK-backpressured simulation state streaming.
//!
//! All rooms live in memory and are keyed by authenticated WebSocket clients
//! connected through `ws.rs`.

use crate::session::Participant;
use axum::extract::ws::Utf8Bytes;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// Default spectator cap per simulation room (excluding the Controller).
pub const DEFAULT_MAX_SPECTATORS: u32 = 8;
/// Maximum allowed `max_spectators` setting configurable by the Controller.
pub const MAX_SPECTATORS_LIMIT: u32 = 32;
/// How long an idle Controller holds control before handing off to a queued editor.
pub const IDLE_HANDOFF_TIMEOUT: Duration = Duration::from_secs(90);
/// Maximum unacked frame gap before intermediate frames are dropped.
pub const MAX_UNACKED_FRAMES: u64 = 5;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SimRoomKey {
    pub doc_id: String,
    pub branch: String,
    pub tab_id: String,
}

impl SimRoomKey {
    pub fn new(
        doc_id: impl Into<String>,
        branch: impl Into<String>,
        tab_id: impl Into<String>,
    ) -> Self {
        Self {
            doc_id: doc_id.into(),
            branch: branch.into(),
            tab_id: tab_id.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SimRole {
    Controller,
    Spectator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinResult {
    Joined { role: SimRole },
    Full { max_spectators: u32 },
}

#[derive(Debug, Clone)]
pub struct SimClient {
    pub id: u32,
    pub participant: Participant,
    pub can_edit: bool,
    pub last_activity: Instant,
    pub is_bridge: bool,
}

#[derive(Debug, Clone)]
pub struct SimStateFrame {
    pub seq: u64,
    pub payload: Value,
    pub encoded: Arc<Utf8Bytes>,
}

pub struct SimClientEntry {
    pub participant: Participant,
    pub can_edit: bool,
    pub tx: mpsc::Sender<Arc<Utf8Bytes>>,
    pub last_ack_seq: u64,
    pub in_flight_seq: u64,
    pub is_bridge: bool,
    pub last_seen: Instant,
    joined_seq: u64,
}

struct SimRoom {
    controller: Option<SimClient>,
    queue: VecDeque<u32>,
    clients: HashMap<u32, SimClientEntry>,
    max_spectators: u32,
    latest_state: Option<SimStateFrame>,
    next_join_seq: u64,
}

impl Default for SimRoom {
    fn default() -> Self {
        Self {
            controller: None,
            queue: VecDeque::new(),
            clients: HashMap::new(),
            max_spectators: DEFAULT_MAX_SPECTATORS,
            latest_state: None,
            next_join_seq: 0,
        }
    }
}

impl SimRoom {
    fn controller_id(&self) -> Option<u32> {
        self.controller.as_ref().map(|c| c.id)
    }

    fn spectator_count(&self) -> u32 {
        let ctrl = self.controller_id();
        self.clients
            .keys()
            .filter(|id| ctrl != Some(**id))
            .count() as u32
    }

    fn make_controller(&self, id: u32, now: Instant) -> Option<SimClient> {
        let entry = self.clients.get(&id)?;
        if !entry.can_edit {
            return None;
        }
        Some(SimClient {
            id,
            participant: entry.participant.clone(),
            can_edit: entry.can_edit,
            last_activity: now,
            is_bridge: entry.is_bridge,
        })
    }

    fn reset_ack_tracking(&mut self) {
        for entry in self.clients.values_mut() {
            entry.last_ack_seq = 0;
            entry.in_flight_seq = 0;
        }
    }

    fn promote_from_queue(&mut self, now: Instant) -> bool {
        while let Some(next_id) = self.queue.pop_front() {
            if let Some(ctrl) = self.make_controller(next_id, now) {
                self.controller = Some(ctrl);
                self.reset_ack_tracking();
                return true;
            }
        }
        false
    }

    fn promote_next_editor(&mut self, now: Instant) -> bool {
        if self.promote_from_queue(now) {
            return true;
        }
        let next = self
            .clients
            .iter()
            .filter(|(_, e)| e.can_edit)
            .min_by_key(|(_, e)| e.joined_seq)
            .map(|(id, _)| *id);
        if let Some(next_id) = next {
            if let Some(ctrl) = self.make_controller(next_id, now) {
                self.queue.retain(|&q| q != next_id);
                self.controller = Some(ctrl);
                self.reset_ack_tracking();
                return true;
            }
        }
        false
    }

    fn roles_message(&self, tab_id: &str) -> Arc<Utf8Bytes> {
        let ctrl_id = self.controller_id();
        let controller = self.controller.as_ref().map(|c| {
            json!({
                "client": c.id,
                "id": c.participant.id,
                "name": c.participant.name,
                "color": c.participant.color,
                "is_bridge": c.is_bridge,
            })
        });
        let queue: Vec<Value> = self
            .queue
            .iter()
            .filter_map(|id| {
                let e = self.clients.get(id)?;
                Some(json!({
                    "client": id,
                    "id": e.participant.id,
                    "name": e.participant.name,
                    "color": e.participant.color,
                    "is_bridge": e.is_bridge,
                }))
            })
            .collect();
        let mut spec_entries: Vec<(u64, u32, &SimClientEntry)> = self
            .clients
            .iter()
            .filter(|(id, _)| ctrl_id != Some(**id))
            .map(|(id, e)| (e.joined_seq, *id, e))
            .collect();
        spec_entries.sort_by_key(|(seq, _, _)| *seq);
        let spectators: Vec<Value> = spec_entries
            .into_iter()
            .map(|(_, id, e)| {
                json!({
                    "client": id,
                    "id": e.participant.id,
                    "name": e.participant.name,
                    "color": e.participant.color,
                    "is_bridge": e.is_bridge,
                    "can_edit": e.can_edit,
                })
            })
            .collect();
        let bridge_connected = self.clients.values().any(|e| e.is_bridge);
        let msg = json!({
            "t": "sim_roles",
            "tab": tab_id,
            "controller": controller,
            "queue": queue,
            "spectators": spectators,
            "spectator_count": spectators.len(),
            "max_spectators": self.max_spectators,
            "bridge_connected": bridge_connected,
        });
        Arc::new(Utf8Bytes::from(msg.to_string()))
    }

    fn broadcast_roles(&self, tab_id: &str) {
        let msg = self.roles_message(tab_id);
        for entry in self.clients.values() {
            let _ = entry.tx.try_send(msg.clone());
        }
    }
}

fn sim_full_message(tab_id: &str, max_spectators: u32) -> Arc<Utf8Bytes> {
    Arc::new(Utf8Bytes::from(
        json!({
            "t": "sim_full",
            "tab": tab_id,
            "max_spectators": max_spectators,
        })
        .to_string(),
    ))
}

#[derive(Default)]
struct SimHubInner {
    rooms: Mutex<HashMap<SimRoomKey, SimRoom>>,
}

/// Thread-safe registry of active live simulation rooms.
#[derive(Clone, Default)]
pub struct SimHub {
    inner: Arc<SimHubInner>,
}

impl SimHub {
    pub fn new() -> Self {
        Self::default()
    }

    fn rooms(&self) -> std::sync::MutexGuard<'_, HashMap<SimRoomKey, SimRoom>> {
        self.inner
            .rooms
            .lock()
            .unwrap_or_else(|p| p.into_inner())
    }

    /// Spawn a background task that checks every open simulation room for
    /// 90-second Controller idle handoffs. Stops automatically once the
    /// `SimHub` is dropped.
    pub fn spawn_idle_sweep(&self) {
        let weak = Arc::downgrade(&self.inner);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(10));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                let Some(inner) = weak.upgrade() else {
                    break;
                };
                SimHub { inner }.check_all_idle_handoffs(Instant::now());
            }
        });
    }

    /// Join a simulation room.
    ///
    /// - If no Controller exists and `can_edit`, automatically grants Controller.
    /// - Otherwise checks `spectator_count < max_spectators`; if full, sends
    ///   `sim_full` to `tx` and returns `JoinResult::Full`.
    /// - Otherwise joins as Spectator, broadcasts `sim_roles`, and sends
    ///   `latest_state` if one is cached.
    pub fn join(
        &self,
        key: SimRoomKey,
        client_id: u32,
        participant: Participant,
        can_edit: bool,
        tx: mpsc::Sender<Arc<Utf8Bytes>>,
        is_bridge: bool,
    ) -> JoinResult {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let existed = rooms.contains_key(&key);
        let room = rooms.entry(key.clone()).or_default();

        // Idempotent re-join for an already-connected client.
        if let Some(existing) = room.clients.get_mut(&client_id) {
            existing.participant = participant.clone();
            existing.can_edit = can_edit;
            existing.tx = tx.clone();
            existing.is_bridge = is_bridge;
            existing.last_seen = now;
            if let Some(ctrl) = room.controller.as_mut() {
                if ctrl.id == client_id {
                    if can_edit {
                        ctrl.participant = participant;
                        ctrl.is_bridge = is_bridge;
                        ctrl.last_activity = now;
                    } else {
                        room.controller = None;
                        room.promote_next_editor(now);
                    }
                }
            } else if can_edit {
                room.queue.retain(|&q| q != client_id);
                room.controller = Some(SimClient {
                    id: client_id,
                    participant,
                    can_edit: true,
                    last_activity: now,
                    is_bridge,
                });
                room.reset_ack_tracking();
            }
            if !can_edit {
                room.queue.retain(|&q| q != client_id);
            }
            let role = if room.controller_id() == Some(client_id) {
                SimRole::Controller
            } else {
                SimRole::Spectator
            };
            room.broadcast_roles(&key.tab_id);
            return JoinResult::Joined { role };
        }

        let become_controller = room.controller.is_none() && can_edit;
        if !become_controller && room.spectator_count() >= room.max_spectators {
            let max_spectators = room.max_spectators;
            let _ = tx.try_send(sim_full_message(&key.tab_id, max_spectators));
            if !existed && room.clients.is_empty() {
                rooms.remove(&key);
            }
            return JoinResult::Full { max_spectators };
        }

        room.next_join_seq += 1;
        let joined_seq = room.next_join_seq;
        room.clients.insert(
            client_id,
            SimClientEntry {
                participant: participant.clone(),
                can_edit,
                tx: tx.clone(),
                last_ack_seq: 0,
                in_flight_seq: 0,
                is_bridge,
                last_seen: now,
                joined_seq,
            },
        );

        let role = if become_controller {
            room.queue.retain(|&q| q != client_id);
            room.controller = Some(SimClient {
                id: client_id,
                participant,
                can_edit: true,
                last_activity: now,
                is_bridge,
            });
            room.reset_ack_tracking();
            SimRole::Controller
        } else {
            SimRole::Spectator
        };

        room.broadcast_roles(&key.tab_id);

        if role == SimRole::Spectator {
            if let Some(ref frame) = room.latest_state {
                if let Some(entry) = room.clients.get_mut(&client_id) {
                    if entry.tx.try_send(frame.encoded.clone()).is_ok() {
                        entry.in_flight_seq = frame.seq;
                    }
                }
            }
        }

        JoinResult::Joined { role }
    }

    fn remove_client_from_room(
        rooms: &mut HashMap<SimRoomKey, SimRoom>,
        key: &SimRoomKey,
        client_id: u32,
        now: Instant,
    ) {
        let Some(room) = rooms.get_mut(key) else {
            return;
        };
        if room.clients.remove(&client_id).is_none() {
            return;
        }
        room.queue.retain(|&q| q != client_id);
        if room.controller_id() == Some(client_id) {
            room.controller = None;
            room.promote_next_editor(now);
        }
        if room.clients.is_empty() {
            rooms.remove(key);
        } else {
            room.broadcast_roles(&key.tab_id);
        }
    }

    /// Leave a specific simulation room. Promotes the next queued/eligible
    /// editor if the leaving client was Controller, and cleans up empty rooms.
    pub fn leave(&self, key: &SimRoomKey, client_id: u32) {
        let mut rooms = self.rooms();
        Self::remove_client_from_room(&mut rooms, key, client_id, Instant::now());
    }

    /// Remove `client_id` from every simulation room belonging to `(doc_id, branch)`.
    /// Used on WebSocket disconnect (since WS `client_id` is scoped per branch session).
    pub fn leave_branch(&self, doc_id: &str, branch: &str, client_id: u32) {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let keys: Vec<SimRoomKey> = rooms
            .iter()
            .filter(|(k, r)| {
                k.doc_id == doc_id && k.branch == branch && r.clients.contains_key(&client_id)
            })
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys {
            Self::remove_client_from_room(&mut rooms, &key, client_id, now);
        }
    }

    /// Remove `client_id` from all rooms across the hub and clean up empty rooms.
    pub fn leave_all(&self, client_id: u32) {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let keys: Vec<SimRoomKey> = rooms
            .iter()
            .filter(|(_, r)| r.clients.contains_key(&client_id))
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys {
            Self::remove_client_from_room(&mut rooms, &key, client_id, now);
        }
    }

    /// Sync a live permission change (e.g. Editor downgraded to Viewer) across
    /// all simulation rooms this `(doc_id, branch, client_id)` belongs to.
    pub fn update_can_edit(&self, doc_id: &str, branch: &str, client_id: u32, can_edit: bool) {
        let now = Instant::now();
        let mut rooms = self.rooms();
        for (key, room) in rooms.iter_mut() {
            if key.doc_id != doc_id || key.branch != branch {
                continue;
            }
            let Some(entry) = room.clients.get_mut(&client_id) else {
                continue;
            };
            if entry.can_edit == can_edit {
                continue;
            }
            entry.can_edit = can_edit;
            let mut changed = true;
            if !can_edit {
                room.queue.retain(|&q| q != client_id);
                if room.controller_id() == Some(client_id) {
                    room.controller = None;
                    room.promote_next_editor(now);
                }
            } else if room.controller.is_none() {
                if let Some(ctrl) = room.make_controller(client_id, now) {
                    room.controller = Some(ctrl);
                    room.reset_ack_tracking();
                }
            } else {
                changed = true;
            }
            if changed {
                room.broadcast_roles(&key.tab_id);
            }
        }
    }

    /// Request Controller role: only `can_edit` clients may request control.
    /// Promotes immediately if no Controller exists; else appends to FIFO queue.
    pub fn request_control(&self, key: &SimRoomKey, client_id: u32) -> Result<(), &'static str> {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return Err("not in simulation room");
        };
        let Some(entry) = room.clients.get(&client_id) else {
            return Err("not in simulation room");
        };
        if !entry.can_edit {
            return Err("editor permission required to request control");
        }
        if room.controller_id() == Some(client_id) {
            return Ok(());
        }
        if room.controller.is_none() {
            room.queue.retain(|&q| q != client_id);
            room.controller = room.make_controller(client_id, now);
            room.reset_ack_tracking();
            room.broadcast_roles(&key.tab_id);
            return Ok(());
        }
        if !room.queue.contains(&client_id) {
            room.queue.push_back(client_id);
            room.broadcast_roles(&key.tab_id);
        }
        Ok(())
    }

    /// Leave the FIFO control queue.
    pub fn leave_queue(&self, key: &SimRoomKey, client_id: u32) {
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return;
        };
        let before = room.queue.len();
        room.queue.retain(|&q| q != client_id);
        if room.queue.len() != before {
            room.broadcast_roles(&key.tab_id);
        }
    }

    /// Release control if `client_id` is the current Controller.
    /// Promotes head of queue (if any) else sets `controller = None`.
    pub fn release_control(&self, key: &SimRoomKey, client_id: u32) {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return;
        };
        if room.controller_id() != Some(client_id) {
            return;
        }
        room.controller = None;
        if !room.promote_from_queue(now) {
            room.reset_ack_tracking();
        }
        room.broadcast_roles(&key.tab_id);
    }

    /// Immediately steal Controller role (only `can_edit` clients).
    /// Demotes previous Controller to Spectator, removes stealer from queue.
    pub fn steal_control(&self, key: &SimRoomKey, client_id: u32) -> Result<(), &'static str> {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return Err("not in simulation room");
        };
        let Some(entry) = room.clients.get(&client_id) else {
            return Err("not in simulation room");
        };
        if !entry.can_edit {
            return Err("editor permission required to take control");
        }
        if room.controller_id() == Some(client_id) {
            return Ok(());
        }
        room.queue.retain(|&q| q != client_id);
        room.controller = room.make_controller(client_id, now);
        room.reset_ack_tracking();
        room.broadcast_roles(&key.tab_id);
        Ok(())
    }

    /// Adjust `max_spectators` (`0..=32`). Only current Controller may call.
    /// Excess spectators are disconnected newest-first (receiving `sim_full`
    /// and removed from the sim room without closing their document WS).
    pub fn set_max_spectators(
        &self,
        key: &SimRoomKey,
        client_id: u32,
        max: u32,
    ) -> Result<(), &'static str> {
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return Err("not in simulation room");
        };
        if room.controller_id() != Some(client_id) {
            return Err("only the simulation controller can change max_spectators");
        }
        let max = max.min(MAX_SPECTATORS_LIMIT);
        room.max_spectators = max;

        let mut spectators: Vec<(u64, u32)> = room
            .clients
            .iter()
            .filter(|(id, _)| **id != client_id)
            .map(|(id, e)| (e.joined_seq, *id))
            .collect();
        // Sort newest-first so we evict the most recently joined spectators first.
        spectators.sort_by_key(|a| std::cmp::Reverse(a.0));
        let excess = spectators.len().saturating_sub(max as usize);
        if excess > 0 {
            let full_msg = sim_full_message(&key.tab_id, max);
            for (_, victim_id) in spectators.into_iter().take(excess) {
                room.queue.retain(|&q| q != victim_id);
                if let Some(victim) = room.clients.remove(&victim_id) {
                    let _ = victim.tx.try_send(full_msg.clone());
                }
            }
        }
        room.broadcast_roles(&key.tab_id);
        Ok(())
    }

    /// Publish a simulation state frame from the current Controller.
    ///
    /// Caches `latest_state` and relays to every other room participant whose
    /// `in_flight_seq <= last_ack_seq + 1` (latest-wins ACK backpressure;
    /// drops intermediate frames without blocking when unacked or channel full).
    pub fn publish_state(
        &self,
        key: &SimRoomKey,
        client_id: u32,
        payload: Value,
        seq: u64,
    ) -> bool {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return false;
        };
        let Some(ctrl) = room.controller.as_mut() else {
            return false;
        };
        if ctrl.id != client_id {
            return false;
        }
        ctrl.last_activity = now;
        if let Some(entry) = room.clients.get_mut(&client_id) {
            entry.last_seen = now;
        }

        let encoded = Arc::new(Utf8Bytes::from(
            json!({
                "t": "sim_state",
                "tab": key.tab_id,
                "seq": seq,
                "from": client_id,
                "payload": payload,
            })
            .to_string(),
        ));
        room.latest_state = Some(SimStateFrame {
            seq,
            payload,
            encoded: encoded.clone(),
        });

        for (&other_id, entry) in room.clients.iter_mut() {
            if other_id == client_id {
                continue;
            }
            // If sequence counter restarted (e.g. sim reset), reset per-client ack window.
            if seq < entry.in_flight_seq {
                entry.last_ack_seq = 0;
                entry.in_flight_seq = 0;
            }
            // Latest-wins ACK backpressure: allow at most 1 frame pipelined ahead of last ACK
            // and drop if the client is more than MAX_UNACKED_FRAMES behind without ACKing.
            let unacked_gap = entry.in_flight_seq.saturating_sub(entry.last_ack_seq);
            if entry.in_flight_seq <= entry.last_ack_seq.saturating_add(1)
                && unacked_gap < MAX_UNACKED_FRAMES
                && entry.tx.try_send(encoded.clone()).is_ok()
            {
                entry.in_flight_seq = seq;
            }
        }
        true
    }

    /// Record a spectator's state frame ACK. If a newer `latest_state` was
    /// skipped while waiting for this ACK, immediately delivers it (latest-wins).
    pub fn ack_state(&self, key: &SimRoomKey, client_id: u32, seq: u64) {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return;
        };
        let ctrl_id = room.controller_id();
        let latest = room
            .latest_state
            .as_ref()
            .map(|f| (f.seq, f.encoded.clone()));
        let Some(entry) = room.clients.get_mut(&client_id) else {
            return;
        };
        entry.last_ack_seq = entry.last_ack_seq.max(seq);
        entry.last_seen = now;

        if ctrl_id != Some(client_id) {
            if let Some((latest_seq, encoded)) = latest {
                if latest_seq > entry.in_flight_seq
                    && entry.in_flight_seq <= entry.last_ack_seq.saturating_add(1)
                    && entry.tx.try_send(encoded).is_ok()
                {
                    entry.in_flight_seq = latest_seq;
                }
            }
        }
    }

    /// Forward a simulation control command (`play`, `pause`, `reset`, `set_ctrl`,
    /// etc.) from an authorized `can_edit` client to the current Controller
    /// (or to connected `is_bridge` peers if the sender is itself the Controller).
    pub fn send_control(
        &self,
        key: &SimRoomKey,
        client_id: u32,
        action: Value,
    ) -> Result<(), &'static str> {
        let now = Instant::now();
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return Err("not in simulation room");
        };
        let Some(sender) = room.clients.get_mut(&client_id) else {
            return Err("not in simulation room");
        };
        if !sender.can_edit {
            return Err("editor permission required to send control commands");
        }
        sender.last_seen = now;
        let user = sender.participant.clone();

        let msg = Arc::new(Utf8Bytes::from(
            json!({
                "t": "sim_control",
                "tab": key.tab_id,
                "from": client_id,
                "user": {
                    "id": user.id,
                    "name": user.name,
                    "color": user.color,
                },
                "action": action,
            })
            .to_string(),
        ));

        let Some(ctrl_id) = room.controller_id() else {
            return Err("no active simulation controller");
        };
        if ctrl_id != client_id {
            if let Some(ctrl_entry) = room.clients.get(&ctrl_id) {
                let _ = ctrl_entry.tx.try_send(msg);
            }
            if let Some(ctrl) = room.controller.as_mut() {
                ctrl.last_activity = now;
            }
            return Ok(());
        }

        // Sender IS the Controller: forward to any connected Python SDK bridge peers.
        if let Some(ctrl) = room.controller.as_mut() {
            ctrl.last_activity = now;
        }
        for (&other_id, entry) in room.clients.iter() {
            if other_id != client_id && entry.is_bridge {
                let _ = entry.tx.try_send(msg.clone());
            }
        }
        Ok(())
    }

    fn check_idle_handoff_room(room: &mut SimRoom, tab_id: &str, now: Instant) -> bool {
        let Some(ctrl) = room.controller.as_ref() else {
            return false;
        };
        if room.queue.is_empty() {
            return false;
        }
        if now.saturating_duration_since(ctrl.last_activity) < IDLE_HANDOFF_TIMEOUT {
            return false;
        }
        if room.promote_from_queue(now) {
            room.broadcast_roles(tab_id);
            return true;
        }
        false
    }

    /// If the room's Controller has been idle for >= 90 seconds and `queue` is
    /// non-empty, hand off control to the head of `queue` and broadcast `sim_roles`.
    pub fn check_idle_handoff(&self, key: &SimRoomKey, now: Instant) -> bool {
        let mut rooms = self.rooms();
        let Some(room) = rooms.get_mut(key) else {
            return false;
        };
        Self::check_idle_handoff_room(room, &key.tab_id, now)
    }

    /// Check all rooms for idle handoffs. Returns how many rooms handed off control.
    pub fn check_all_idle_handoffs(&self, now: Instant) -> usize {
        let mut rooms = self.rooms();
        let mut handed_off = 0;
        for (key, room) in rooms.iter_mut() {
            if Self::check_idle_handoff_room(room, &key.tab_id, now) {
                handed_off += 1;
            }
        }
        handed_off
    }

    /// Number of currently active simulation rooms (primarily for diagnostics/tests).
    pub fn room_count(&self) -> usize {
        self.rooms().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn participant(id: &str, name: &str) -> Participant {
        Participant {
            id: id.into(),
            name: name.into(),
            color: "#3cb44b".into(),
        }
    }

    fn room_key() -> SimRoomKey {
        SimRoomKey::new("doc1", "br1", "sim1")
    }

    fn drain(rx: &mut mpsc::Receiver<Arc<Utf8Bytes>>) -> Vec<Value> {
        let mut out = Vec::new();
        while let Ok(raw) = rx.try_recv() {
            out.push(serde_json::from_str(raw.as_str()).unwrap());
        }
        out
    }

    #[test]
    fn join_auto_controller_queue_release_steal_and_leave() {
        let hub = SimHub::new();
        let key = room_key();

        // Viewer joins first: cannot become Controller, joins as Spectator.
        let (tx_v, mut rx_v) = mpsc::channel(32);
        assert_eq!(
            hub.join(
                key.clone(),
                10,
                participant("v", "Viewer"),
                false,
                tx_v,
                false
            ),
            JoinResult::Joined {
                role: SimRole::Spectator
            }
        );
        let msgs = drain(&mut rx_v);
        assert_eq!(msgs.last().unwrap()["t"], "sim_roles");
        assert!(msgs.last().unwrap()["controller"].is_null());
        assert_eq!(msgs.last().unwrap()["spectator_count"], 1);

        // First editor joins: automatically promoted to Controller.
        let (tx1, mut rx1) = mpsc::channel(32);
        assert_eq!(
            hub.join(key.clone(), 1, participant("u1", "Alice"), true, tx1, false),
            JoinResult::Joined {
                role: SimRole::Controller
            }
        );
        let m1 = drain(&mut rx1).pop().unwrap();
        assert_eq!(m1["controller"]["client"], 1);

        // Second editor joins: becomes Spectator.
        let (tx2, mut rx2) = mpsc::channel(32);
        assert_eq!(
            hub.join(key.clone(), 2, participant("u2", "Bob"), true, tx2, false),
            JoinResult::Joined {
                role: SimRole::Spectator
            }
        );
        drain(&mut rx1);
        drain(&mut rx2);
        drain(&mut rx_v);

        // Viewer cannot request or steal control.
        assert!(hub.request_control(&key, 10).is_err());
        assert!(hub.steal_control(&key, 10).is_err());

        // Bob queues for control, then leaves queue, then re-queues.
        hub.request_control(&key, 2).unwrap();
        let m = drain(&mut rx2).pop().unwrap();
        assert_eq!(m["queue"].as_array().unwrap().len(), 1);
        assert_eq!(m["queue"][0]["client"], 2);

        hub.leave_queue(&key, 2);
        let m = drain(&mut rx2).pop().unwrap();
        assert!(m["queue"].as_array().unwrap().is_empty());

        hub.request_control(&key, 2).unwrap();
        drain(&mut rx1);
        drain(&mut rx2);

        // Alice releases control -> Bob promoted from queue.
        hub.release_control(&key, 1);
        let m = drain(&mut rx2).pop().unwrap();
        assert_eq!(m["controller"]["client"], 2);
        assert!(m["queue"].as_array().unwrap().is_empty());

        // Bob releases control with empty queue -> controller becomes None.
        hub.release_control(&key, 2);
        let m = drain(&mut rx2).pop().unwrap();
        assert!(m["controller"].is_null());

        // Alice requests control when controller is None -> promoted immediately.
        hub.request_control(&key, 1).unwrap();
        let m = drain(&mut rx1).pop().unwrap();
        assert_eq!(m["controller"]["client"], 1);

        // Bob steals control -> Bob becomes Controller immediately.
        hub.steal_control(&key, 2).unwrap();
        let m = drain(&mut rx1).pop().unwrap();
        assert_eq!(m["controller"]["client"], 2);

        // Bob leaves -> Alice (next eligible editor) auto-promoted.
        hub.leave(&key, 2);
        let m = drain(&mut rx1).pop().unwrap();
        assert_eq!(m["controller"]["client"], 1);

        // Everyone leaves -> room cleaned up.
        hub.leave(&key, 1);
        hub.leave(&key, 10);
        assert_eq!(hub.room_count(), 0);
    }

    #[test]
    fn max_spectators_enforced_and_newest_evicted() {
        let hub = SimHub::new();
        let key = room_key();

        let (tx1, mut rx1) = mpsc::channel(32);
        hub.join(key.clone(), 1, participant("u1", "Ctrl"), true, tx1, false);
        // Clamp test: >32 clamps to 32.
        hub.set_max_spectators(&key, 1, 99).unwrap();
        let m = drain(&mut rx1).pop().unwrap();
        assert_eq!(m["max_spectators"], MAX_SPECTATORS_LIMIT);

        // Lower to 2, join 2 spectators, 3rd gets sim_full.
        hub.set_max_spectators(&key, 1, 2).unwrap();
        let (tx2, mut rx2) = mpsc::channel(32);
        let (tx3, mut rx3) = mpsc::channel(32);
        let (tx4, mut rx4) = mpsc::channel(32);
        assert_eq!(
            hub.join(key.clone(), 2, participant("u2", "S1"), false, tx2, false),
            JoinResult::Joined {
                role: SimRole::Spectator
            }
        );
        assert_eq!(
            hub.join(key.clone(), 3, participant("u3", "S2"), false, tx3, false),
            JoinResult::Joined {
                role: SimRole::Spectator
            }
        );
        assert_eq!(
            hub.join(key.clone(), 4, participant("u4", "S3"), false, tx4, false),
            JoinResult::Full { max_spectators: 2 }
        );
        let full = drain(&mut rx4).pop().unwrap();
        assert_eq!(full["t"], "sim_full");
        assert_eq!(full["max_spectators"], 2);

        // Non-controller cannot change max_spectators.
        assert!(hub.set_max_spectators(&key, 2, 1).is_err());

        // Controller shrinks max_spectators from 2 -> 1: newest spectator (3) evicted!
        drain(&mut rx2);
        drain(&mut rx3);
        hub.set_max_spectators(&key, 1, 1).unwrap();
        let evicted = drain(&mut rx3).pop().unwrap();
        assert_eq!(evicted["t"], "sim_full");
        assert_eq!(evicted["max_spectators"], 1);
        let kept = drain(&mut rx2).pop().unwrap();
        assert_eq!(kept["t"], "sim_roles");
        assert_eq!(kept["spectator_count"], 1);
    }

    #[test]
    fn publish_state_backpressure_latest_wins_and_late_join() {
        let hub = SimHub::new();
        let key = room_key();

        let (tx1, _rx1) = mpsc::channel(32);
        let (tx2, mut rx2) = mpsc::channel(32);
        hub.join(key.clone(), 1, participant("u1", "Ctrl"), true, tx1, false);
        hub.join(key.clone(), 2, participant("u2", "Spec"), false, tx2, false);
        drain(&mut rx2);

        // Non-controller publish is rejected.
        assert!(!hub.publish_state(&key, 2, json!({"t": 0.0}), 1));

        // Publish frames 1..=5 without ACKs from spectator 2:
        // Frame 1 (in_flight 0 <= 1) and frame 2 (in_flight 1 <= 1) sent; 3..=5 dropped!
        for seq in 1..=5 {
            assert!(hub.publish_state(&key, 1, json!({"time": seq}), seq));
        }
        let received = drain(&mut rx2);
        let seqs: Vec<u64> = received
            .iter()
            .map(|v| v["seq"].as_u64().unwrap())
            .collect();
        assert_eq!(seqs, vec![1, 2]);

        // Spectator ACKs frame 1 -> immediately receives latest cached frame 5!
        hub.ack_state(&key, 2, 1);
        let catchup = drain(&mut rx2);
        assert_eq!(catchup.len(), 1);
        assert_eq!(catchup[0]["seq"], 5);
        assert_eq!(catchup[0]["payload"]["time"], 5);

        // Late-joining spectator immediately receives latest cached state (seq 5).
        let (tx3, mut rx3) = mpsc::channel(32);
        hub.join(key.clone(), 3, participant("u3", "Late"), false, tx3, false);
        let m3 = drain(&mut rx3);
        assert_eq!(m3.len(), 2);
        assert_eq!(m3[0]["t"], "sim_roles");
        assert_eq!(m3[1]["t"], "sim_state");
        assert_eq!(m3[1]["seq"], 5);
    }

    #[test]
    fn send_control_and_idle_handoff() {
        let hub = SimHub::new();
        let key = room_key();

        let (tx_b, mut rx_b) = mpsc::channel(32);
        let (tx_e, mut rx_e) = mpsc::channel(32);
        let (tx_v, _rx_v) = mpsc::channel(32);
        // Python bridge joins first as Controller.
        hub.join(
            key.clone(),
            1,
            participant("bot", "Bridge"),
            true,
            tx_b,
            true,
        );
        hub.join(
            key.clone(),
            2,
            participant("u2", "Editor"),
            true,
            tx_e,
            false,
        );
        hub.join(
            key.clone(),
            3,
            participant("u3", "Viewer"),
            false,
            tx_v,
            false,
        );
        drain(&mut rx_b);
        drain(&mut rx_e);

        // Viewer cannot send control commands.
        assert!(hub.send_control(&key, 3, json!({"cmd": "play"})).is_err());

        // Editor sends control command -> forwarded to Bridge Controller.
        hub.send_control(&key, 2, json!({"cmd": "set_ctrl", "values": [1.0]}))
            .unwrap();
        let ctrl_msg = drain(&mut rx_b).pop().unwrap();
        assert_eq!(ctrl_msg["t"], "sim_control");
        assert_eq!(ctrl_msg["from"], 2);
        assert_eq!(ctrl_msg["action"]["cmd"], "set_ctrl");

        // Queue Editor for control, test idle handoff before and after 90s.
        hub.request_control(&key, 2).unwrap();
        drain(&mut rx_e);
        let now = Instant::now();
        assert!(!hub.check_idle_handoff(&key, now + Duration::from_secs(30)));
        assert!(hub.check_idle_handoff(&key, now + Duration::from_secs(91)));
        let roles = drain(&mut rx_e).pop().unwrap();
        assert_eq!(roles["controller"]["client"], 2);

        // Now Editor (Controller) sends control -> forwarded to Bridge peer!
        drain(&mut rx_b);
        hub.send_control(&key, 2, json!({"cmd": "reset"})).unwrap();
        let peer_msg = drain(&mut rx_b).pop().unwrap();
        assert_eq!(peer_msg["t"], "sim_control");
        assert_eq!(peer_msg["action"]["cmd"], "reset");
    }

    #[test]
    fn leave_branch_does_not_affect_other_branches_with_same_client_id() {
        let hub = SimHub::new();
        let k1 = SimRoomKey::new("doc1", "br1", "sim1");
        let k2 = SimRoomKey::new("doc2", "br2", "sim1");
        let (tx1, _rx1) = mpsc::channel(8);
        let (tx2, _rx2) = mpsc::channel(8);
        hub.join(k1, 1, participant("u1", "A"), true, tx1, false);
        hub.join(k2, 1, participant("u2", "B"), true, tx2, false);
        assert_eq!(hub.room_count(), 2);
        hub.leave_branch("doc1", "br1", 1);
        assert_eq!(hub.room_count(), 1);
        hub.leave_branch("doc2", "br2", 1);
        assert_eq!(hub.room_count(), 0);
    }
}
