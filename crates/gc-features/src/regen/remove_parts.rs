//! Remove parts: drop parts at a point of the feature tree. Top-down design
//! derives a Scaffold Component's parts, sketches on them and cuts from them,
//! then must drop them so they are not parts of the result. Deleting the
//! feature that made them would delete the history the later features used,
//! so this only takes them out of the list from here on.

use super::{perr, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;

impl Regen {
    pub(super) fn remove_parts(&mut self, _f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let mut ids: Vec<&str> = Vec::new();
        for r in p.required_refs("bodies").map_err(perr)? {
            match parse_ref(r) {
                Ref::Body(b) => {
                    if !ids.contains(&b) {
                        ids.push(b);
                    }
                }
                _ => return Err(format!("`{r}` is not a part")),
            }
        }
        // Every reference is checked before anything is dropped, so the error lists them all.
        let missing: Vec<String> = ids
            .iter()
            .filter(|id| self.body_index(id).is_none())
            .map(|id| format!("`{id}`"))
            .collect();
        match missing.len() {
            0 => {}
            1 => return Err(format!("part {} does not exist here", missing[0])),
            _ => return Err(format!("parts {} do not exist here", missing.join(", "))),
        }
        self.bodies.retain(|b| !ids.contains(&b.id.as_str()));
        // A frame member that is gone has no cut-list row.
        for id in &ids {
            self.r6.members.remove(*id);
        }
        Ok(None)
    }
}
