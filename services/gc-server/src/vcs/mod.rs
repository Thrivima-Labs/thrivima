//! Pure version-control logic over `gc_core` documents: op summaries,
//! structured diffs, three-way merges and per-user undo/redo stacks.

pub mod diff;
pub mod links;
pub mod merge;
pub mod refs;
pub mod summary;
pub mod tombstones;
pub mod undo;

#[cfg(test)]
pub(crate) mod testutil {
    use gc_core::{Document, Feature, ParamValue, PartStudio, ScadFile, Tab, TabKind};

    pub fn add_feature(d: &mut Document, id: &str, name: &str) {
        let order = format!("Z{id}");
        studio_mut(d).features.insert(
            id.into(),
            Feature {
                id: id.into(),
                name: name.into(),
                order,
                kind: "fillet".into(),
                params: Default::default(),
                suppressed: false,
            },
        );
    }

    /// Component `t` (features f1, f1b, f2; variable `wall`) and SCAD tab `s`.
    pub fn sample() -> Document {
        let mut d = Document::new("d", "Doc");
        d.tabs.insert(
            "t".into(),
            Tab {
                id: "t".into(),
                name: "Component 1".into(),
                order: "V".into(),
                kind: TabKind::PartStudio(PartStudio::default()),
            },
        );
        d.tabs.insert(
            "s".into(),
            Tab {
                id: "s".into(),
                name: "main.scad".into(),
                order: "W".into(),
                kind: TabKind::Scad(ScadFile {
                    source: "cube(2);\n".into(),
                }),
            },
        );
        studio_mut(&mut d)
            .variables
            .insert("wall".into(), "2 mm".into());
        for (id, name, order) in [
            ("f1", "Extrude 1", "V"),
            ("f1b", "Sketch 2", "X"),
            ("f2", "Fillet 1", "Y"),
        ] {
            studio_mut(&mut d).features.insert(
                id.into(),
                Feature {
                    id: id.into(),
                    name: name.into(),
                    order: order.into(),
                    kind: "extrude".into(),
                    params: Default::default(),
                    suppressed: false,
                },
            );
        }
        set_param(&mut d, "f1", "depth", "10 mm");
        d
    }

    pub fn studio_mut(d: &mut Document) -> &mut PartStudio {
        match &mut d.tabs.get_mut("t").unwrap().kind {
            TabKind::PartStudio(ps) => ps,
            _ => unreachable!(),
        }
    }

    pub fn studio(d: &Document) -> &PartStudio {
        match &d.tabs["t"].kind {
            TabKind::PartStudio(ps) => ps,
            _ => unreachable!(),
        }
    }

    pub fn set_param(d: &mut Document, f: &str, key: &str, v: &str) {
        studio_mut(d)
            .features
            .get_mut(f)
            .unwrap()
            .params
            .insert(key.into(), ParamValue::Expr(v.into()));
    }
}
