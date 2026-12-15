//! Per-user undo/redo stacks derived from the op log.
//!
//! Each record is `do`, `undo` (reverts a `do`/`redo`) or `redo` (reverts an
//! `undo`). Undo applies the target record's stored inverse as a new record;
//! redo does the same to an undo record. A new `do` clears the user's redo
//! stack. Other users' records never enter a user's stacks.

use crate::store::vcs::{OpKind, UndoMeta};
use std::collections::HashMap;

const MAX_DEPTH: usize = 500;

#[derive(Debug, Default)]
struct UserStack {
    undo: Vec<u64>,
    redo: Vec<u64>,
}

#[derive(Debug, Default)]
pub struct UndoStacks {
    users: HashMap<String, UserStack>,
}

impl UndoStacks {
    pub fn rebuild(meta: &[UndoMeta]) -> Self {
        let mut s = Self::default();
        for m in meta {
            s.record(&m.user_id, m.seq, m.kind, m.undo_of);
        }
        s
    }

    pub fn record(&mut self, user: &str, seq: u64, kind: OpKind, undo_of: Option<u64>) {
        let st = self.users.entry(user.to_string()).or_default();
        match kind {
            OpKind::Do => {
                st.undo.push(seq);
                st.redo.clear();
            }
            OpKind::Undo => {
                if let Some(x) = undo_of {
                    st.undo.retain(|&s| s != x);
                }
                st.redo.push(seq);
            }
            OpKind::Redo => {
                if let Some(u) = undo_of {
                    st.redo.retain(|&s| s != u);
                }
                st.undo.push(seq);
            }
        }
        if st.undo.len() > MAX_DEPTH {
            st.undo.remove(0);
        }
        if st.redo.len() > MAX_DEPTH {
            st.redo.remove(0);
        }
    }

    /// The record the user's next undo would revert.
    pub fn next_undo(&self, user: &str) -> Option<u64> {
        self.users.get(user).and_then(|s| s.undo.last().copied())
    }

    /// The undo record the user's next redo would revert.
    pub fn next_redo(&self, user: &str) -> Option<u64> {
        self.users.get(user).and_then(|s| s.redo.last().copied())
    }

    /// The user's undo stack, oldest first (ascending seq).
    pub fn undo_stack(&self, user: &str) -> &[u64] {
        self.users.get(user).map_or(&[], |s| s.undo.as_slice())
    }

    /// The user's redo stack (undo records), oldest first.
    pub fn redo_stack(&self, user: &str) -> &[u64] {
        self.users.get(user).map_or(&[], |s| s.redo.as_slice())
    }

    /// Drop an entry whose inverse no longer applies (e.g. someone else
    /// deleted the feature), so the user is not stuck on it forever.
    pub fn discard(&mut self, user: &str, seq: u64) {
        if let Some(s) = self.users.get_mut(user) {
            s.undo.retain(|&x| x != seq);
            s.redo.retain(|&x| x != seq);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undo_redo_cycle() {
        let mut s = UndoStacks::default();
        s.record("a", 1, OpKind::Do, None);
        s.record("b", 2, OpKind::Do, None);
        s.record("a", 3, OpKind::Do, None);
        assert_eq!(s.next_undo("a"), Some(3));
        s.record("a", 4, OpKind::Undo, Some(3));
        assert_eq!(s.next_undo("a"), Some(1));
        assert_eq!(s.next_redo("a"), Some(4));
        s.record("a", 5, OpKind::Redo, Some(4));
        assert_eq!(s.next_undo("a"), Some(5));
        assert_eq!(s.next_redo("a"), None);
        // Undo of a redo is an undo again.
        s.record("a", 6, OpKind::Undo, Some(5));
        assert_eq!(s.next_redo("a"), Some(6));
        // A new edit clears redo.
        s.record("a", 7, OpKind::Do, None);
        assert_eq!(s.next_redo("a"), None);
        assert_eq!(s.next_undo("b"), Some(2));
        let rebuilt = UndoStacks::rebuild(&[
            UndoMeta {
                seq: 1,
                user_id: "a".into(),
                kind: OpKind::Do,
                undo_of: None,
            },
            UndoMeta {
                seq: 2,
                user_id: "a".into(),
                kind: OpKind::Undo,
                undo_of: Some(1),
            },
        ]);
        assert_eq!(rebuilt.next_undo("a"), None);
        assert_eq!(rebuilt.next_redo("a"), Some(2));
    }
}
