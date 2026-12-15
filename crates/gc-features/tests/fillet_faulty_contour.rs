//! Production incident 2026-12-01: a lesson document's Fillet 1 (5 mm on the side face of an
//! extruded L profile) took gc-server down 22 times with SIGSEGV. The fillet fails, and the
//! diagnosis that says why (gc-occt `fillet_check`) asked OCCT for the status of each faulty
//! contour. `FaultyContour` answers 0 for a faulty stripe that never made it into the contour
//! list, and `StripeStatus(0)` dereferences a null stripe: a segfault, not an exception. The
//! fillet must now fail as an ordinary feature error.
use gc_core::model::{Document, PartStudio, Tab, TabKind};
use gc_core::ops::{apply, Op};
use gc_features::regen::regenerate;

/// The document's ops that matter at seq 17, as production stored them (tab renamed `t`):
/// Sketch 2 added (seq 2), Extrude 1 (15), Sketch 2's L profile (16), Fillet 1 (17).
const OPS: &str = r#"[
 {
  "op": "add_feature",
  "tab": "t",
  "feature": {
   "id": "fmwhztdckln9i",
   "name": "Sketch 2",
   "order": "l",
   "kind": "sketch",
   "params": {
    "construction": {
     "t": "json",
     "v": []
    },
    "geometry": {
     "t": "json",
     "v": {
      "constraints": [],
      "entities": [],
      "points": []
     }
    },
    "origin": {
     "t": "choice",
     "v": "projected"
    },
    "plane": {
     "t": "refs",
     "v": [
      "plane:top"
     ]
    }
   },
   "suppressed": false
  }
 },
 {
  "op": "add_feature",
  "tab": "t",
  "feature": {
   "id": "fmx4h6kuwqonc",
   "name": "Extrude 1",
   "order": "z",
   "kind": "extrude",
   "params": {
    "depth": {
     "t": "expr",
     "v": "50 mm"
    },
    "draft": {
     "t": "expr",
     "v": "0 deg"
    },
    "draft_rule": {
     "t": "json",
     "v": 2
    },
    "end": {
     "t": "choice",
     "v": "blind"
    },
    "flip": {
     "t": "bool",
     "v": false
    },
    "flip_rule": {
     "t": "json",
     "v": 2
    },
    "merge_scope": {
     "t": "refs",
     "v": []
    },
    "operation": {
     "t": "choice",
     "v": "new"
    },
    "profiles": {
     "t": "refs",
     "v": [
      "region:fmwhztdckln9i:l1+l2+l3+l4+l5+l6+l7"
     ]
    },
    "start_offset": {
     "t": "expr",
     "v": "0 mm"
    },
    "up_to": {
     "t": "refs",
     "v": []
    }
   },
   "suppressed": false
  }
 },
 {
  "op": "batch",
  "ops": [
   {
    "op": "set_param",
    "tab": "t",
    "feature": "fmwhztdckln9i",
    "key": "geometry",
    "value": {
     "t": "json",
     "v": {
      "constraints": [
       {
        "line": "ref-x",
        "p": "p1",
        "type": "point_on_line"
       },
       {
        "line": "l1",
        "type": "vertical"
       },
       {
        "line": "l3",
        "type": "horizontal"
       },
       {
        "line": "l4",
        "type": "vertical"
       },
       {
        "a": "l4",
        "b": "l3",
        "type": "equal"
       },
       {
        "line": "l5",
        "type": "horizontal"
       },
       {
        "a": "l6",
        "b": "l5",
        "type": "perpendicular"
       },
       {
        "line": "l7",
        "type": "horizontal"
       },
       {
        "d": 20,
        "line": "l6",
        "type": "length"
       },
       {
        "at": [
         -29.85948,
         32.607536
        ],
        "d": 5,
        "line": "l5",
        "type": "length"
       },
       {
        "at": [
         -39.211084,
         42.943516
        ],
        "d": 10,
        "line": "l3",
        "type": "length"
       },
       {
        "at": [
         -20.951037,
         51.806737
        ],
        "d": 50,
        "line": "l2",
        "type": "length"
       },
       {
        "at": [
         -89.726734,
         16.072746
        ],
        "d": 55,
        "line": "l1",
        "type": "length"
       }
      ],
      "entities": [
       {
        "id": "l1",
        "p1": "p1",
        "p2": "p2",
        "type": "line"
       },
       {
        "id": "l2",
        "p1": "p2",
        "p2": "p3",
        "type": "line"
       },
       {
        "id": "l3",
        "p1": "p3",
        "p2": "p4",
        "type": "line"
       },
       {
        "id": "l4",
        "p1": "p4",
        "p2": "p5",
        "type": "line"
       },
       {
        "id": "l5",
        "p1": "p5",
        "p2": "p6",
        "type": "line"
       },
       {
        "id": "l6",
        "p1": "p6",
        "p2": "p7",
        "type": "line"
       },
       {
        "id": "l7",
        "p1": "p7",
        "p2": "p1",
        "type": "line"
       },
       {
        "id": "ref-x",
        "p1": "ref-o",
        "p2": "ref-ox",
        "type": "line"
       },
       {
        "id": "ref-y",
        "p1": "ref-o",
        "p2": "ref-oy",
        "type": "line"
       }
      ],
      "points": [
       {
        "fixed": false,
        "id": "p1",
        "x": -65.17896274045128,
        "y": -1.733841563740064e-15
       },
       {
        "fixed": false,
        "id": "p2",
        "x": -65.1789627404513,
        "y": 55.00000000000004
       },
       {
        "fixed": false,
        "id": "p3",
        "x": -43.384468022748045,
        "y": 10.00000000000004
       },
       {
        "fixed": false,
        "id": "p4",
        "x": -33.38446802274803,
        "y": 10.000000000000083
       },
       {
        "fixed": false,
        "id": "p5",
        "x": -33.38446802274808,
        "y": 20.000000000000146
       },
       {
        "fixed": false,
        "id": "p6",
        "x": -28.384468022748145,
        "y": 19.999999999999908
       },
       {
        "fixed": false,
        "id": "p7",
        "x": -28.38446802277681,
        "y": -4.7535275153205033e-14
       },
       {
        "fixed": true,
        "id": "ref-o",
        "x": 0,
        "y": 0
       },
       {
        "fixed": true,
        "id": "ref-ox",
        "x": 1,
        "y": 0
       },
       {
        "fixed": true,
        "id": "ref-oy",
        "x": 0,
        "y": 1
       }
      ]
     }
    }
   },
   {
    "op": "set_param",
    "tab": "t",
    "feature": "fmwhztdckln9i",
    "key": "construction",
    "value": {
     "t": "json",
     "v": [
      "ref-x",
      "ref-y"
     ]
    }
   }
  ]
 },
 {
  "op": "add_feature",
  "tab": "t",
  "feature": {
   "id": "fmx4ieucga0n6",
   "name": "Fillet 1",
   "order": "zV",
   "kind": "fillet",
   "params": {
    "edges": {
     "t": "refs",
     "v": [
      "face:fmx4h6kuwqonc.side.l3"
     ]
    },
    "radius": {
     "t": "expr",
     "v": "5 mm"
    },
    "skip_failing": {
     "t": "bool",
     "v": false
    }
   },
   "suppressed": false
  }
 }
]"#;

#[test]
fn fillet_whose_faulty_contour_is_not_a_contour_fails_without_crashing() {
    let mut d = Document::new("d", "Lesson: Your first part");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "Component 1".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(PartStudio::default()),
        },
    );
    let ops: Vec<Op> = serde_json::from_str(OPS).unwrap();
    for op in &ops {
        apply(&mut d, op).unwrap();
    }
    let rg = regenerate(&d, "t", None).unwrap();
    let ext = &rg.status["fmx4h6kuwqonc"];
    assert_eq!(ext.status, "ok", "Extrude 1: {:?}", ext.message);
    let fillet = &rg.status["fmx4ieucga0n6"];
    assert_eq!(fillet.status, "error", "Fillet 1 cannot be built at 5 mm");
    let msg = fillet.message.clone().unwrap_or_default();
    assert!(msg.to_lowercase().contains("fillet"), "{msg}");
    // The body before the fillet is still there to show.
    assert_eq!(rg.bodies.len(), 1);
}
