//! Feature overrides per configuration (R7-C, design tables).
//!
//! A configuration is a map of overrides. Variables are keyed by name, as
//! before; a feature parameter is keyed `@<feature id>.<param>` and a
//! feature's suppression `@<feature id>.suppressed` (SolidWorks design tables
//! have the same columns: `$STATE@Feature`, `D1@Sketch1`). The `@` can't start
//! a variable name, so documents saved before overrides existed read exactly
//! as they did, and `Op::SetConfigValue` (with its exact inverse) covers both.
//!
//! Only parameters a cell can hold are overridable: expressions, booleans,
//! choices and text. References and structured data stay per feature.
//!
//! A feature folder's suppression is `@folder:<folder id>.suppressed`
//! (folders.rs): it switches every member, and a member's own suppression
//! override wins over its folder's.

use crate::features::{find, ParamKind};
use crate::model::{Feature, ParamValue, PartStudio};
use std::borrow::Cow;
use std::collections::BTreeMap;

/// The pseudo-parameter for a feature's suppression state.
pub const SUPPRESSED: &str = "suppressed";

/// `@<feature>.<param>`.
pub fn override_key(feature: &str, param: &str) -> String {
    format!("@{feature}.{param}")
}

/// `(feature, param)` of an override key; None for a variable name.
pub fn parse_override(key: &str) -> Option<(&str, &str)> {
    let (f, p) = key.strip_prefix('@')?.split_once('.')?;
    (!f.is_empty() && !p.is_empty()).then_some((f, p))
}

fn parse_bool(v: &str) -> Option<bool> {
    match v.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "1" | "on" | "suppressed" => Some(true),
        "false" | "no" | "0" | "off" | "" | "active" => Some(false),
        _ => None,
    }
}

/// Why `value` can't be stored under the override `key` in `ps`, if it can't.
pub fn check_override(ps: &PartStudio, key: &str, value: &str) -> Result<(), String> {
    let (fid, param) =
        parse_override(key).ok_or_else(|| format!("`{key}` is not `@<feature>.<parameter>`"))?;
    if let Some(folder) = fid.strip_prefix(crate::folders::KEY_PREFIX) {
        let f = ps
            .feature_folders()
            .remove(folder)
            .ok_or_else(|| format!("folder `{folder}` does not exist"))?;
        if param != SUPPRESSED {
            return Err(format!(
                "folder {}: only suppression can be set per configuration, not `{param}`",
                f.name
            ));
        }
        return parse_bool(value).map(|_| ()).ok_or_else(|| {
            format!(
                "folder {}: suppressed takes true or false, not `{value}`",
                f.name
            )
        });
    }
    let f = ps
        .features
        .get(fid)
        .ok_or_else(|| format!("feature `{fid}` does not exist"))?;
    if param == SUPPRESSED {
        return parse_bool(value)
            .map(|_| ())
            .ok_or_else(|| format!("{}: suppressed takes true or false, not `{value}`", f.name));
    }
    let def =
        find(&f.kind).ok_or_else(|| format!("{} has an unknown type `{}`", f.name, f.kind))?;
    let spec = def
        .params
        .iter()
        .find(|p| p.key == param)
        .ok_or_else(|| format!("{} ({}) has no parameter `{param}`", f.name, def.label))?;
    match &spec.kind {
        ParamKind::Refs { .. } | ParamKind::Data => Err(format!(
            "{}: {} holds references or data, which a configuration can't override",
            f.name, spec.label
        )),
        ParamKind::Bool => parse_bool(value).map(|_| ()).ok_or_else(|| {
            format!(
                "{}: {} takes true or false, not `{value}`",
                f.name, spec.label
            )
        }),
        ParamKind::Choice { options } => {
            if options.iter().any(|(k, _)| k == value) {
                Ok(())
            } else {
                let keys: Vec<&str> = options.iter().map(|(k, _)| k.as_str()).collect();
                Err(format!(
                    "{}: {} is one of {}, not `{value}`",
                    f.name,
                    spec.label,
                    keys.join(", ")
                ))
            }
        }
        _ => Ok(()),
    }
}

/// The value an override gives a parameter, typed like the parameter.
fn typed(f: &Feature, param: &str, value: &str) -> Option<ParamValue> {
    let def = find(&f.kind)?;
    let spec = def.params.iter().find(|p| p.key == param)?;
    Some(match &spec.kind {
        ParamKind::Bool => ParamValue::Bool(parse_bool(value)?),
        ParamKind::Choice { .. } => ParamValue::Choice(value.to_string()),
        ParamKind::Text => ParamValue::Text(value.to_string()),
        ParamKind::Refs { .. } | ParamKind::Data => return None,
        _ => ParamValue::Expr(value.to_string()),
    })
}

impl PartStudio {
    /// Feature overrides of a configuration: feature → param → value.
    pub fn feature_overrides(
        &self,
        configuration: Option<&str>,
    ) -> BTreeMap<&str, BTreeMap<&str, &str>> {
        let mut out: BTreeMap<&str, BTreeMap<&str, &str>> = BTreeMap::new();
        if let Some(over) = configuration.and_then(|c| self.configurations.get(c)) {
            for (k, v) in over {
                if let Some((f, p)) = parse_override(k) {
                    out.entry(f).or_default().insert(p, v.as_str());
                }
            }
        }
        out
    }

    /// The Component as a configuration builds it: feature parameters and
    /// suppression overridden. Borrowed when nothing is overridden.
    pub fn configured(&self, configuration: Option<&str>) -> Cow<'_, PartStudio> {
        let over = self.feature_overrides(configuration);
        if over.is_empty() {
            return Cow::Borrowed(self);
        }
        let mut ps = self.clone();
        // Folders first, so a member's own override has the last word.
        let folder_of = self.folder_of();
        for (fid, params) in &over {
            let Some(folder) = fid.strip_prefix(crate::folders::KEY_PREFIX) else {
                continue;
            };
            let Some(b) = params.get(SUPPRESSED).and_then(|v| parse_bool(v)) else {
                continue;
            };
            for (m, _) in folder_of.iter().filter(|(_, f)| **f == folder) {
                if let Some(f) = ps.features.get_mut(*m) {
                    f.suppressed = b;
                }
            }
        }
        for (fid, params) in over {
            let Some(f) = ps.features.get_mut(fid) else {
                continue;
            };
            for (param, value) in params {
                if param == SUPPRESSED {
                    if let Some(b) = parse_bool(value) {
                        f.suppressed = b;
                    }
                } else if let Some(v) = typed(f, param, value) {
                    f.params.insert(param.to_string(), v);
                }
            }
        }
        Cow::Owned(ps)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn studio() -> PartStudio {
        let mut ps = PartStudio::default();
        ps.variables.insert("w".into(), "10 mm".into());
        ps.features.insert(
            "e1".into(),
            Feature {
                id: "e1".into(),
                name: "Extrude 1".into(),
                order: "a".into(),
                kind: "extrude".into(),
                params: [("depth".to_string(), ParamValue::Expr("5 mm".into()))]
                    .into_iter()
                    .collect(),
                suppressed: false,
            },
        );
        ps
    }

    #[test]
    fn overrides_apply_to_params_and_suppression_only_in_their_configuration() {
        let mut ps = studio();
        let c = ps.configurations.entry("Big".into()).or_default();
        c.insert("w".into(), "20 mm".into());
        c.insert(override_key("e1", "depth"), "w * 2".into());
        c.insert(override_key("e1", "flip"), "true".into());
        c.insert(override_key("e1", SUPPRESSED), "true".into());
        assert!(matches!(ps.configured(None), Cow::Borrowed(_)));
        let big = ps.configured(Some("Big"));
        let f = &big.features["e1"];
        assert_eq!(f.params["depth"], ParamValue::Expr("w * 2".into()));
        assert_eq!(f.params["flip"], ParamValue::Bool(true));
        assert!(f.suppressed);
        // Feature overrides are not variables.
        assert_eq!(
            ps.variables_for(Some("Big")).keys().collect::<Vec<_>>(),
            vec!["w"]
        );
    }

    #[test]
    fn a_folder_suppresses_its_members_and_a_member_override_wins() {
        let mut ps = studio();
        let mut e2 = ps.features["e1"].clone();
        e2.id = "e2".into();
        ps.features.insert("e2".into(), e2);
        ps.collections
            .entry(crate::folders::COLLECTION.into())
            .or_default()
            .insert(
                "fd".into(),
                serde_json::json!({ "name": "Cuts", "kind": "extrude" }),
            );
        let c = ps.configurations.entry("Plain".into()).or_default();
        c.insert(override_key("folder:fd", SUPPRESSED), "true".into());
        c.insert(override_key("e2", SUPPRESSED), "false".into());
        let plain = ps.configured(Some("Plain"));
        assert!(plain.features["e1"].suppressed);
        assert!(!plain.features["e2"].suppressed);
        assert!(!ps.configured(None).features["e1"].suppressed);
        assert!(check_override(&ps, "@folder:fd.suppressed", "on").is_ok());
        assert!(check_override(&ps, "@folder:fd.depth", "1")
            .unwrap_err()
            .contains("only suppression"));
        assert!(check_override(&ps, "@folder:nope.suppressed", "on")
            .unwrap_err()
            .contains("does not exist"));
    }

    #[test]
    fn checks_name_the_problem() {
        let ps = studio();
        assert!(check_override(&ps, "@e1.depth", "8 mm").is_ok());
        assert!(check_override(&ps, "@e1.suppressed", "yes").is_ok());
        assert!(check_override(&ps, "@e1.suppressed", "maybe")
            .unwrap_err()
            .contains("true or false"));
        assert!(check_override(&ps, "@e1.depht", "1")
            .unwrap_err()
            .contains("no parameter `depht`"));
        assert!(check_override(&ps, "@zz.depth", "1")
            .unwrap_err()
            .contains("does not exist"));
        assert!(check_override(&ps, "@e1.profiles", "x")
            .unwrap_err()
            .contains("can't override"));
        assert!(check_override(&ps, "@e1.end", "nope")
            .unwrap_err()
            .contains("one of"));
        assert_eq!(parse_override("width"), None);
    }
}
