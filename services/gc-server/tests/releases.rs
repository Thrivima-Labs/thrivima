//! Release management: approval workflow, revision letters, permissions.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

struct Fixture {
    s: TestServer,
    author: Client,
    approver1: Client,
    approver2: Client,
    editor: Client,
    viewer: Client,
    org: String,
    doc: String,
    tab: String,
    version: String,
}

async fn fixture() -> Fixture {
    let s = TestServer::start().await;
    let author = s.register("Author", "author@acme.test").await;
    let org = author.first_org().await;
    let (_, doc) = author.new_doc(&org, "default").await;
    let tab = tab_of(&author.head(&doc, "main").await["doc"], "part_studio");
    author
        .op(&doc, "main", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    let v = author
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V1" }),
        )
        .await;
    let approver1 = s.register("Approver One", "a1@acme.test").await;
    let approver2 = s.register("Approver Two", "a2@acme.test").await;
    let editor = s.register("Editor", "ed@acme.test").await;
    let viewer = s.register("Viewer", "view@acme.test").await;
    author.share(&doc, "a1@acme.test", "commenter").await;
    author.share(&doc, "a2@acme.test", "editor").await;
    author.share(&doc, "ed@acme.test", "editor").await;
    author.share(&doc, "view@acme.test", "viewer").await;
    Fixture {
        s,
        author,
        approver1,
        approver2,
        editor,
        viewer,
        org,
        doc,
        tab,
        version: v["id"].as_str().unwrap().to_string(),
    }
}

impl Fixture {
    fn path(&self, rest: &str) -> String {
        format!("/api/documents/{}{rest}", self.doc)
    }

    async fn release(
        &self,
        by: &Client,
        items: Value,
        approvers: Vec<&str>,
    ) -> (StatusCode, Value) {
        by.post(
            &self.path("/releases"),
            json!({
                "version_id": self.version, "title": "Release", "notes": "for production",
                "items": items, "approvers": approvers,
            }),
        )
        .await
    }

    async fn approve(&self, by: &Client, rid: &str) -> (StatusCode, Value) {
        by.post(
            &self.path(&format!("/releases/{rid}/approve")),
            json!({ "comment": "LGTM" }),
        )
        .await
    }
}

fn kinds(n: &Value) -> Vec<String> {
    n.as_array()
        .unwrap()
        .iter()
        .map(|x| x["kind"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn release_lifecycle_and_permissions() {
    let f = fixture().await;
    let (a1, a2) = (&f.approver1, &f.approver2);
    let items = json!([
        { "tab_id": f.tab, "part_number": "PN-100" },
        { "tab_id": f.tab, "part_id": "body-1", "part_number": "PN-101" },
    ]);

    // Validation and permissions on create.
    let (st, _) = f.release(&f.viewer, items.clone(), vec![&a1.id]).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "viewers cannot create releases");
    let (st, _) = f
        .release(&f.author, items.clone(), vec![&f.viewer.id])
        .await;
    assert_eq!(
        st,
        StatusCode::BAD_REQUEST,
        "approvers need commenter access"
    );
    let (st, _) = f
        .release(&f.author, items.clone(), vec![&f.author.id])
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "no self-approval");
    let (st, _) = f
        .release(&f.author, json!([{ "tab_id": "no-such-tab" }]), vec![])
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = f
        .release(
            &f.author,
            json!([{ "tab_id": f.tab }, { "tab_id": f.tab }]),
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "duplicate item");
    let (st, _) = f
        .author
        .post(
            &f.path("/releases"),
            json!({ "version_id": "nope", "title": "x", "items": [{ "tab_id": f.tab }] }),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Create: pending, revision A for both items, approvers notified.
    let (st, r) = f
        .release(&f.author, items.clone(), vec![&a1.id, &a2.id])
        .await;
    assert_eq!(st, StatusCode::CREATED, "{r}");
    let rid = r["id"].as_str().unwrap().to_string();
    assert_eq!(r["state"], "pending");
    assert_eq!(r["version_id"], f.version.as_str());
    assert_eq!(r["version_name"], "V1");
    assert_eq!(r["items"][0]["item_key"], f.tab.as_str());
    assert_eq!(r["items"][0]["revision"], "A");
    assert_eq!(r["items"][1]["item_key"], format!("{}/body-1", f.tab));
    assert_eq!(r["items"][1]["revision"], "A");
    assert_eq!(r["approvers"].as_array().unwrap().len(), 2);
    assert!(kinds(&a1.ok_get("/api/notifications").await)
        .contains(&"release_approval_requested".to_string()));

    // Only listed approvers decide.
    let approve = |c, rid| f.approve(c, rid);
    let (st, _) = approve(&f.editor, &rid).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "editor who is not an approver");
    let (st, _) = approve(&f.author, &rid).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "author");
    let (st, _) = f
        .viewer
        .post(&f.path(&format!("/releases/{rid}/approve")), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "viewer");

    // First approval: still pending; author notified.
    let (st, r) = approve(a1, &rid).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["state"], "pending");
    let a1_state = r["approvers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["user"]["id"] == a1.id.as_str())
        .unwrap()
        .clone();
    assert_eq!(a1_state["state"], "approved");
    assert_eq!(a1_state["comment"], "LGTM");
    // Cannot release or obsolete before approval.
    let (st, _) = f
        .author
        .post(&f.path(&format!("/releases/{rid}/obsolete")), json!({}))
        .await;
    assert_eq!(st, StatusCode::CONFLICT);

    // Last approval: approved and (auto) released.
    let (st, r) = approve(a2, &rid).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(r["state"], "released");
    assert!(r["approved_at"].is_i64() && r["released_at"].is_i64());
    let (st, _) = approve(a2, &rid).await;
    assert_eq!(st, StatusCode::CONFLICT, "released revisions are immutable");
    let (st, _) = f
        .approver1
        .post(
            &f.path(&format!("/releases/{rid}/reject")),
            json!({ "comment": "late" }),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
    let n = kinds(&f.author.ok_get("/api/notifications").await);
    assert!(n.contains(&"release_approved".to_string()));
    assert!(n.contains(&"release_released".to_string()));

    // Next release of the same items: revision B. Rejection needs a comment
    // and frees the revision.
    let (_, r2) = f.release(&f.author, items.clone(), vec![&a1.id]).await;
    let rid2 = r2["id"].as_str().unwrap().to_string();
    assert_eq!(r2["items"][0]["revision"], "B");
    let (st, _) = a1
        .post(
            &f.path(&format!("/releases/{rid2}/reject")),
            json!({ "comment": " " }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = f
        .editor
        .post(
            &f.path(&format!("/releases/{rid2}/reject")),
            json!({ "comment": "no" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "non-approver cannot reject");
    let (st, r2) = a1
        .post(
            &f.path(&format!("/releases/{rid2}/reject")),
            json!({ "comment": "wrong material" }),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(r2["state"], "rejected");
    assert!(kinds(&f.author.ok_get("/api/notifications").await)
        .contains(&"release_rejected".to_string()));
    let (_, r3) = f.release(&f.author, items.clone(), vec![&a1.id]).await;
    assert_eq!(
        r3["items"][0]["revision"], "B",
        "rejected revisions are reused"
    );

    // An explicit revision that is taken conflicts.
    let (st, _) = f
        .release(
            &f.author,
            json!([{ "tab_id": f.tab, "revision": "B" }]),
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);

    // Obsolete the released A (editor).
    let (st, r) = f
        .editor
        .post(
            &f.path(&format!("/releases/{rid}/obsolete")),
            json!({ "comment": "superseded by B" }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["state"], "obsolete");
    assert_eq!(r["obsoleted_by"], f.editor.id.as_str());
    let (st, _) = f
        .viewer
        .post(&f.path(&format!("/releases/{rid}/obsolete")), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Revision history per item, in revision order.
    let h = f
        .viewer
        .ok_get(&f.path(&format!("/revisions?tab_id={}&part_id=body-1", f.tab)))
        .await;
    let revs: Vec<(&str, &str)> = h
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["revision"].as_str().unwrap(),
                e["state"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        revs,
        vec![("A", "obsolete"), ("B", "rejected"), ("B", "pending")]
    );
    assert_eq!(h[0]["part_number"], "PN-101");
    assert_eq!(h[0]["version_id"], f.version.as_str());
    let all = f.viewer.ok_get(&f.path("/revisions")).await;
    assert_eq!(all.as_array().unwrap().len(), 6);

    // Listing and filtering.
    let list = f.viewer.ok_get(&f.path("/releases")).await;
    assert_eq!(list.as_array().unwrap().len(), 3);
    let pending = f.viewer.ok_get(&f.path("/releases?state=pending")).await;
    assert_eq!(pending.as_array().unwrap().len(), 1);
    let one = f.viewer.ok_get(&f.path(&format!("/releases/{rid}"))).await;
    assert_eq!(one["id"], rid.as_str());
    let (st, _) =
        f.s.register("Stranger", "x@else.test")
            .await
            .get(&f.path("/releases"))
            .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Everything is audited.
    let log = f.author.ok_get(&format!("/api/orgs/{}/audit", f.org)).await;
    let actions: Vec<&str> = log
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["action"].as_str().unwrap())
        .collect();
    for a in [
        "release.create",
        "release.approve",
        "release.release",
        "release.reject",
        "release.obsolete",
    ] {
        assert!(actions.contains(&a), "{a} in {actions:?}");
    }
}

#[tokio::test]
async fn revision_letters_and_manual_release() {
    let f = fixture().await;
    let item = || json!([{ "tab_id": f.tab, "part_id": "p" }]);
    // No approvers: released immediately.
    let (st, r) = f.release(&f.author, item(), vec![]).await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(r["state"], "released");
    assert_eq!(r["items"][0]["revision"], "A");
    // Jump to Y explicitly, then the sequence continues Z, AA, AB.
    let (_, r) = f
        .release(
            &f.author,
            json!([{ "tab_id": f.tab, "part_id": "p", "revision": "Y" }]),
            vec![],
        )
        .await;
    assert_eq!(r["items"][0]["revision"], "Y");
    for want in ["Z", "AA", "AB"] {
        let (_, r) = f.release(&f.author, item(), vec![]).await;
        assert_eq!(r["items"][0]["revision"], want);
    }
    let (st, _) = f
        .release(
            &f.author,
            json!([{ "tab_id": f.tab, "revision": "not valid!" }]),
            vec![],
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // auto_release: false waits in `approved` until the author releases.
    let (_, r) = f
        .author
        .post(
            &f.path("/releases"),
            json!({ "version_id": f.version, "title": "Manual", "items": item(),
                    "approvers": [f.approver1.id], "auto_release": false }),
        )
        .await;
    let rid = r["id"].as_str().unwrap().to_string();
    assert_eq!(r["items"][0]["revision"], "AC");
    let (_, r) = f
        .approver1
        .post(&f.path(&format!("/releases/{rid}/approve")), json!({}))
        .await;
    assert_eq!(r["state"], "approved");
    let (st, _) = f
        .approver1
        .post(&f.path(&format!("/releases/{rid}/release")), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "commenter cannot release");
    let (st, _) = f
        .editor
        .post(&f.path(&format!("/releases/{rid}/release")), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "only the author or an owner");
    let (st, r) = f
        .author
        .post(&f.path(&format!("/releases/{rid}/release")), json!({}))
        .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(r["state"], "released");
    assert_eq!(r["released_by"], f.author.id.as_str());
    let (st, _) = f
        .author
        .post(&f.path(&format!("/releases/{rid}/release")), json!({}))
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
}
