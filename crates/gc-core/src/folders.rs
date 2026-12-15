//! Feature folders: named groups of features in a Component's list.
//!
//! A folder only groups rows in the feature list. It never changes the
//! rebuild order, so it may gather features from anywhere in the history
//! (every sketch, every fillet). It lives in `collections.feature_folders`
//! and is written with `Op::SetEntry`, so undo, merge and collaboration
//! treat it like any other entry:
//!
//! ```json
//! { "name": "Sketches", "kind": "sketch", "members": ["f2"], "exclude": ["f9"] }
//! ```
//!
//! `members` are filed by hand. `kind` makes the folder collect every feature
//! of that type, including ones added later, except those in `exclude`. A
//! feature is in at most one folder: one filed by hand belongs to that folder
//! even if a typed folder would also collect it, and ties go to the folder
//! with the smaller id.
//!
//! A configuration can suppress a folder: `@folder:<id>.suppressed` applies
//! to every member, and a member's own `@<feature>.suppressed` wins
//! (configs.rs). `packages/ai-core/src/featureFolders.ts` is the TypeScript
//! twin of `folder_of`.

use crate::model::PartStudio;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The collection that holds the folders.
pub const COLLECTION: &str = "feature_folders";
/// The prefix that marks a folder in a configuration override key.
pub const KEY_PREFIX: &str = "folder:";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FeatureFolder {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exclude: Vec<String>,
}

impl PartStudio {
    /// The folders that parse, by id. An entry that doesn't parse is skipped
    /// rather than failing the list.
    pub fn feature_folders(&self) -> BTreeMap<&str, FeatureFolder> {
        self.collections
            .get(COLLECTION)
            .into_iter()
            .flatten()
            .filter_map(|(id, v)| {
                serde_json::from_value(v.clone())
                    .ok()
                    .map(|f| (id.as_str(), f))
            })
            .collect()
    }

    /// Feature id → id of the folder it is in.
    pub fn folder_of(&self) -> BTreeMap<&str, &str> {
        let folders = self.feature_folders();
        let mut out: BTreeMap<&str, &str> = BTreeMap::new();
        for (&id, f) in &folders {
            for m in &f.members {
                if let Some((m, _)) = self.features.get_key_value(m.as_str()) {
                    out.entry(m.as_str()).or_insert(id);
                }
            }
        }
        for (&id, f) in &folders {
            let Some(kind) = f.kind.as_deref() else {
                continue;
            };
            for (m, feat) in &self.features {
                if feat.kind == kind && !f.exclude.iter().any(|x| x == m) {
                    out.entry(m.as_str()).or_insert(id);
                }
            }
        }
        out
    }

    /// The features in one folder, in id order.
    pub fn folder_members(&self, folder: &str) -> Vec<&str> {
        self.folder_of()
            .into_iter()
            .filter(|(_, f)| *f == folder)
            .map(|(m, _)| m)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Feature;
    use serde_json::json;

    fn studio() -> PartStudio {
        let mut ps = PartStudio::default();
        for (id, kind) in [
            ("s1", "sketch"),
            ("e1", "extrude"),
            ("s2", "sketch"),
            ("r1", "fillet"),
            ("s3", "sketch"),
        ] {
            ps.features.insert(
                id.into(),
                Feature {
                    id: id.into(),
                    name: id.into(),
                    order: id.into(),
                    kind: kind.into(),
                    params: Default::default(),
                    suppressed: false,
                },
            );
        }
        ps
    }

    fn put(ps: &mut PartStudio, id: &str, v: serde_json::Value) {
        ps.collections
            .entry(COLLECTION.into())
            .or_default()
            .insert(id.into(), v);
    }

    #[test]
    fn a_typed_folder_collects_its_kind_and_hand_filing_wins() {
        let mut ps = studio();
        put(
            &mut ps,
            "a",
            json!({ "name": "Sketches", "kind": "sketch", "exclude": ["s3"] }),
        );
        put(
            &mut ps,
            "b",
            json!({ "name": "Profile", "members": ["s2", "e1", "gone"] }),
        );
        put(&mut ps, "c", json!({ "oops": 1 }));
        let of = ps.folder_of();
        assert_eq!(of.get("s1"), Some(&"a"));
        assert_eq!(
            of.get("s2"),
            Some(&"b"),
            "filed by hand beats the typed folder"
        );
        assert_eq!(of.get("e1"), Some(&"b"));
        assert_eq!(of.get("s3"), None, "excluded");
        assert_eq!(of.get("r1"), None);
        assert_eq!(
            of.get("gone"),
            None,
            "members that no longer exist are ignored"
        );
        assert_eq!(ps.folder_members("b"), vec!["e1", "s2"]);
        assert_eq!(
            ps.feature_folders().len(),
            2,
            "an entry that does not parse is skipped"
        );
    }

    #[test]
    fn a_feature_filed_twice_belongs_to_the_smaller_id() {
        let mut ps = studio();
        put(&mut ps, "z", json!({ "name": "Z", "members": ["r1"] }));
        put(&mut ps, "y", json!({ "name": "Y", "members": ["r1"] }));
        assert_eq!(ps.folder_of().get("r1"), Some(&"y"));
    }
}
