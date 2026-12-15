//! Roles and effective access.
//!
//! Effective document role = max over: direct user ACL entries, ACL entries of
//! teams the user belongs to (transitively: members of a sub-team are members
//! of its ancestors), project-level entries, and the org role (org admin →
//! editor on everything in the org, org owner → owner).

use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Viewer = 1,
    Commenter = 2,
    Editor = 3,
    Owner = 4,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Commenter => "commenter",
            Role::Editor => "editor",
            Role::Owner => "owner",
        }
    }
}

impl fmt::Display for Role {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Role {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, String> {
        Ok(match s {
            "viewer" => Role::Viewer,
            "commenter" => Role::Commenter,
            "editor" => Role::Editor,
            "owner" => Role::Owner,
            _ => return Err(format!("unknown role `{s}`")),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrgRole {
    Guest = 1,
    Member = 2,
    Admin = 3,
    Owner = 4,
}

impl OrgRole {
    pub fn as_str(self) -> &'static str {
        match self {
            OrgRole::Guest => "guest",
            OrgRole::Member => "member",
            OrgRole::Admin => "admin",
            OrgRole::Owner => "owner",
        }
    }

    /// What an org role alone grants on every project/document in the org.
    pub fn implied_role(self) -> Option<Role> {
        match self {
            OrgRole::Owner => Some(Role::Owner),
            OrgRole::Admin => Some(Role::Editor),
            _ => None,
        }
    }

    pub fn is_admin(self) -> bool {
        self >= OrgRole::Admin
    }
}

impl fmt::Display for OrgRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for OrgRole {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, String> {
        Ok(match s {
            "guest" => OrgRole::Guest,
            "member" => OrgRole::Member,
            "admin" => OrgRole::Admin,
            "owner" => OrgRole::Owner,
            _ => return Err(format!("unknown org role `{s}`")),
        })
    }
}

/// A user's effective access to a document or project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Access {
    pub role: Role,
    pub can_export: bool,
    /// Org admin/owner of the owning org: may bypass branch protection and
    /// manage permissions.
    pub org_admin: bool,
    /// The free plan keeps this document read-only: it is not one of its creator's
    /// first documents (api/billing.rs `apply_plan`). Reading, exporting, sharing and
    /// the trash still work; editing does not.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub plan_locked: bool,
    /// The free plan's most Components and Assemblies in this document; `None`: no limit.
    #[serde(skip)]
    pub tab_limits: Option<TabLimits>,
}

/// The free plan's tab limits for one document (`GC_FREE_COMPONENT_LIMIT`,
/// `GC_FREE_ASSEMBLY_LIMIT`), enforced where edits are applied (session.rs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct TabLimits {
    pub components: i64,
    pub assemblies: i64,
}

impl TabLimits {
    /// Why a document with these counts is over the limits, or `None`. Only a
    /// kind that is being added counts (`adding_*`), so a document that was over
    /// before the trial ended can still be edited, just not grown.
    pub fn over(
        &self,
        components: i64,
        assemblies: i64,
        adding_components: bool,
        adding_assemblies: bool,
    ) -> Option<String> {
        let say = |n: i64, one: &str, many: &str| {
            let what = if n == 1 { one } else { many };
            format!(
                "The free plan allows {n} {what} in a document. Choose a plan to add more, or delete one first."
            )
        };
        if adding_components && components > self.components {
            Some(say(self.components, "Component", "Components"))
        } else if adding_assemblies && assemblies > self.assemblies {
            Some(say(self.assemblies, "Assembly", "Assemblies"))
        } else {
            None
        }
    }
}

impl Access {
    pub fn can_edit(&self) -> bool {
        self.role >= Role::Editor && !self.plan_locked
    }
    pub fn can_comment(&self) -> bool {
        self.role >= Role::Commenter
    }
    /// Manage sharing, protection, trash: document owners and org admins.
    pub fn can_manage(&self) -> bool {
        self.role == Role::Owner || self.org_admin
    }
}

/// Fold ACL grants and org role into an effective access, or `None` if nothing grants access.
pub fn effective(grants: &[(Role, bool)], org_role: Option<OrgRole>) -> Option<Access> {
    let org_admin = org_role.is_some_and(OrgRole::is_admin);
    let mut best: Option<Role> = org_role.and_then(OrgRole::implied_role);
    let mut can_export = org_admin;
    for &(r, ex) in grants {
        best = Some(best.map_or(r, |b| b.max(r)));
        can_export |= ex;
    }
    best.map(|role| Access {
        role,
        can_export: can_export || role == Role::Owner,
        org_admin,
        plan_locked: false,
        tab_limits: None,
    })
}

/// Default export permission when an ACL entry is created without one.
pub fn default_can_export(role: Role) -> bool {
    role >= Role::Editor
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effective_is_max() {
        assert_eq!(effective(&[], None), None);
        assert_eq!(effective(&[], Some(OrgRole::Member)), None);
        let a = effective(&[(Role::Viewer, false), (Role::Editor, false)], None).unwrap();
        assert_eq!(a.role, Role::Editor);
        assert!(!a.can_export);
        let a = effective(&[(Role::Viewer, false)], Some(OrgRole::Admin)).unwrap();
        assert_eq!(a.role, Role::Editor);
        assert!(a.org_admin && a.can_export && a.can_manage());
        let a = effective(&[], Some(OrgRole::Owner)).unwrap();
        assert_eq!(a.role, Role::Owner);
        let a = effective(&[(Role::Commenter, true)], Some(OrgRole::Guest)).unwrap();
        assert!(a.can_comment() && !a.can_edit() && a.can_export);
    }
}
