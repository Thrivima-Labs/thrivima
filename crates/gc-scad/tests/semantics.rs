use gc_scad::csg::Node;
use gc_scad::{evaluate_big_stack as evaluate, Options, Severity};

fn echoes(src: &str) -> Vec<String> {
    let out = evaluate(src, &Options::default());
    assert!(out.ok, "evaluation failed: {:?}", out.diagnostics);
    out.echoes
}

fn echo1(src: &str) -> String {
    echoes(src).pop().expect("an echo")
}

#[test]
fn arithmetic_and_formatting() {
    assert_eq!(echo1("echo(1+2*3, 2^10, 7%3, -2^2);"), "7, 1024, 1, -4");
    assert_eq!(
        echo1("echo([1,2]+[3,4], [1,2,3]*[1,1,1], 2*[1,2]);"),
        "[4, 6], 6, [2, 4]"
    );
    assert_eq!(
        echo1(r#"echo(str("a", 1, [1, "b"]), "q");"#),
        r#""a1[1, "b"]", "q""#
    );
    assert_eq!(
        echo1("echo(a = 1/3, b = undef, c = true);"),
        "a = 0.333333, b = undef, c = true"
    );
    assert_eq!(
        echo1("echo(sin(30), cos(60), tan(45), atan2(1, 1));"),
        "0.5, 0.5, 1, 45"
    );
    assert_eq!(
        echo1("echo([0:2:6], [for (i = [0:2:6]) i]);"),
        "[0 : 2 : 6], [0, 2, 4, 6]"
    );
}

#[test]
fn last_assignment_wins_within_scope() {
    assert_eq!(echo1("a = 1; echo(a); a = 2;"), "2");
}

#[test]
fn list_comprehensions() {
    assert_eq!(echo1("echo([for (i=[1:3]) i*i]);"), "[1, 4, 9]");
    assert_eq!(echo1("echo([for (i=[1:6]) if (i%2==0) i]);"), "[2, 4, 6]");
    assert_eq!(
        echo1("echo([for (i=[1:3]) if (i>1) i else -i]);"),
        "[-1, 2, 3]"
    );
    assert_eq!(
        echo1("echo([for (i=[0:1], j=[0:1]) [i,j]]);"),
        "[[0, 0], [0, 1], [1, 0], [1, 1]]"
    );
    assert_eq!(
        echo1("echo([each [1,2], 3, each [4:5]]);"),
        "[1, 2, 3, 4, 5]"
    );
    assert_eq!(
        echo1("echo([for (i=0, s=0; i<4; i=i+1, s=s+i) s]);"),
        "[0, 1, 3, 6]"
    );
    assert_eq!(echo1("echo([let (k=10) for (i=[1:2]) i*k]);"), "[10, 20]");
}

#[test]
fn functions_closures_and_tail_recursion() {
    assert_eq!(
        echo1("function f(x, y=2) = x*y; echo(f(3), f(3, 4), f(y=5, x=1));"),
        "6, 12, 5"
    );
    assert_eq!(
        echo1("add = function(a) function(b) a + b; echo(add(2)(3));"),
        "5"
    );
    // Deep tail recursion must not overflow.
    assert_eq!(
        echo1("function sum(n, acc=0) = n == 0 ? acc : sum(n - 1, acc + n); echo(sum(100000));"),
        "5.00005e+9"
    );
    // Functions see the variables of their definition scope.
    assert_eq!(
        echo1("k = 7; function g() = k; module m() { k = 1; echo(g()); } m();"),
        "7"
    );
}

#[test]
fn special_variables_are_dynamically_scoped() {
    let src = "
        module show() echo($fn);
        module outer() { $fn = 12; show(); }
        outer();
        show($fn = 5);
        show();
    ";
    assert_eq!(echoes(src), vec!["12", "5", "0"]);
}

#[test]
fn children_and_children_count() {
    let out = evaluate(
        "module two() { echo($children); children(1); } two() { cube(1); sphere(2); }",
        &Options::default(),
    );
    assert_eq!(out.echoes, vec!["2"]);
    match out.root {
        Node::Mesh {
            prim: Some(gc_scad::csg::Prim3::Sphere { r }),
            ..
        } => assert_eq!(r, 2.0),
        other => panic!("expected sphere, got {other:?}"),
    }
}

#[test]
fn builtin_geometry_tree() {
    let out = evaluate(
        "$fn=8; difference() { cube(10, center=true); translate([0,0,1]) cylinder(h=20, r=3, center=true); }",
        &Options::default(),
    );
    assert!(out.ok);
    let Node::Difference { children } = &out.root else {
        panic!("{:?}", out.root)
    };
    assert_eq!(children.len(), 2);
    let Node::Transform { matrix, children } = &children[1] else {
        panic!()
    };
    assert_eq!(matrix[11], 1.0);
    let Node::Mesh { vertices, .. } = &children[0] else {
        panic!()
    };
    assert_eq!(vertices.len(), 16); // two rings of $fn=8
}

#[test]
fn modifiers() {
    let out = evaluate("cube(1); %sphere(5); *cylinder(); ", &Options::default());
    assert!(matches!(out.root, Node::Mesh { .. }), "{:?}", out.root);
    let out = evaluate("cube(1); !sphere(5);", &Options::default());
    assert!(matches!(
        out.root,
        Node::Mesh {
            prim: Some(gc_scad::csg::Prim3::Sphere { .. }),
            ..
        }
    ));
}

#[test]
fn use_and_include_libraries() {
    let mut o = Options::default();
    o.libraries.insert(
        "lib.scad".into(),
        "w = 3; function dbl(x) = x * w; module m() echo(\"m\"); m();".into(),
    );
    let out = evaluate("use <lib.scad>\necho(dbl(2)); m();", &o);
    assert_eq!(out.echoes, vec!["6", "\"m\""]); // `use` does not run the library's top level
    let out = evaluate("include <lib.scad>\necho(w);", &o);
    assert_eq!(out.echoes, vec!["\"m\"", "3"]);
}

#[test]
fn cyclic_use_breaks_cleanly_with_warning() {
    // Mutual cycle: a.scad -> b.scad -> a.scad
    let mut o = Options::default();
    o.libraries.insert(
        "a.scad".into(),
        "use <b.scad>\nfunction fa() = 10 + fb();".into(),
    );
    o.libraries
        .insert("b.scad".into(), "use <a.scad>\nfunction fb() = 5;".into());
    let out = evaluate("use <a.scad>\necho(fa());", &o);
    assert!(out.ok, "{:?}", out.diagnostics);
    assert_eq!(out.echoes, vec!["15"]);
    assert!(
        out.diagnostics
            .iter()
            .any(|d| d.severity == Severity::Warning && d.message.contains("cyclic")),
        "{:?}",
        out.diagnostics
    );

    // Self-use: self.scad -> self.scad
    let mut o2 = Options::default();
    o2.libraries.insert(
        "self.scad".into(),
        "use <self.scad>\nfunction f() = 42;".into(),
    );
    let out2 = evaluate("use <self.scad>\necho(f());", &o2);
    assert!(out2.ok, "{:?}", out2.diagnostics);
    assert_eq!(out2.echoes, vec!["42"]);
    assert!(
        out2.diagnostics
            .iter()
            .any(|d| d.severity == Severity::Warning && d.message.contains("cyclic")),
        "{:?}",
        out2.diagnostics
    );
}

#[test]
fn utf8_main_script_with_library_assert_and_warn_does_not_panic() {
    // Multi-byte UTF-8 characters (° = 2 bytes, × = 2 bytes, — = 3 bytes) at
    // byte offsets that match positions inside the library file.
    let utf8_main_use = "// 90° × 20 — header\nuse <lib.scad>\nboom();\n";
    let utf8_main_inc = "// 90° × 20 — header\ninclude <lib.scad>\n";
    let mut o = Options::default();
    // Place warn (unknown var) and assert(false) at byte offsets that fall inside
    // multi-byte chars of the main script if erroneously sliced against main src.
    o.libraries.insert(
        "lib.scad".into(),
        "module boom() {\n    echo(missing_var);\n    assert(false, \"from lib\");\n}\n".into(),
    );

    let out = evaluate(utf8_main_use, &o);
    assert!(!out.ok);
    assert!(
        out.diagnostics
            .iter()
            .any(|d| d.severity == Severity::Warning
                && d.message.contains("lib.scad")
                && d.message.contains("missing_var")
                && d.line == 2),
        "{:?}",
        out.diagnostics
    );
    assert!(
        out.diagnostics.iter().any(|d| d.severity == Severity::Error
            && d.message.contains("lib.scad")
            && d.message.contains("from lib")
            && d.line == 3),
        "{:?}",
        out.diagnostics
    );

    // Also test include <lib.scad> with top-level warning + assert directly in library.
    o.libraries.insert(
        "lib.scad".into(),
        "echo(undef_in_inc);\nassert(false, \"inc fail\");\n".into(),
    );
    let out_inc = evaluate(utf8_main_inc, &o);
    assert!(!out_inc.ok);
    assert!(
        out_inc
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Warning
                && d.message.contains("lib.scad")
                && d.message.contains("undef_in_inc")
                && d.line == 1),
        "{:?}",
        out_inc.diagnostics
    );
    assert!(
        out_inc
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error
                && d.message.contains("lib.scad")
                && d.message.contains("inc fail")
                && d.line == 2),
        "{:?}",
        out_inc.diagnostics
    );

    // Direct Diagnostic::at at every single byte offset (including mid-UTF-8-char) must never panic.
    let s = "a°×—b";
    for pos in 0..=s.len() + 5 {
        let d = gc_scad::Diagnostic::at(s, pos, Severity::Warning, "ok");
        assert!(d.line >= 1 && d.col >= 1);
    }
}

#[test]
fn errors_and_warnings() {
    let out = evaluate("cube(1)\nsphere(2);\nfoo(", &Options::default());
    assert!(!out.ok);
    assert_eq!(out.diagnostics[0].severity, Severity::Error);
    let out = evaluate("echo(x);", &Options::default());
    assert!(out.ok);
    assert!(out
        .diagnostics
        .iter()
        .any(|d| d.message.contains("unknown variable `x`")));
    let out = evaluate("assert(1 == 2, \"nope\");", &Options::default());
    assert!(!out.ok);
    assert!(out.diagnostics.iter().any(|d| d.message.contains("nope")));
    let out = evaluate("module r(n) r(n+1); r(0);", &Options::default());
    assert!(!out.ok, "infinite module recursion must abort");
}

#[test]
fn customizer_params_and_overrides() {
    let src = r#"
/* [Size] */
// Overall width
width = 20; // [10:2:50]
round = true;
shape = "box"; // [box, round:Rounded]
/* [Hidden] */
secret = 1;
module m() {}
after = 3;
echo(width, shape);
"#;
    let out = evaluate(src, &Options::default());
    let names: Vec<&str> = out.params.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, vec!["width", "round", "shape"]);
    assert_eq!(out.params[0].group, "Size");
    assert_eq!(out.params[0].description, "Overall width");
    let json = serde_json::to_value(&out.params[0]).unwrap();
    assert_eq!(json["widget"], "slider");
    assert_eq!(json["step"], 2.0);
    let json = serde_json::to_value(&out.params[2]).unwrap();
    assert_eq!(json["options"][1]["label"], "Rounded");

    let mut o = Options::default();
    o.overrides.insert("width".into(), serde_json::json!(42));
    assert_eq!(evaluate(src, &o).echoes, vec![r#"42, "box""#]);
}

#[test]
fn fragments_rands_and_non_finite_prims_are_capped_and_safe() {
    // Uncapped $fn / inf $fn must stay bounded.
    assert!(gc_scad::prims::fragments(10.0, 1e12, 2.0, 12.0) <= 4096);
    assert!(gc_scad::prims::fragments(10.0, f64::INFINITY, 2.0, 12.0) <= 4096);
    // Huge rands() aborts via step/limit check instead of OOM.
    let out = evaluate("x = rands(0, 1, 1e12);", &Options::default());
    assert!(!out.ok);
    // Non-finite / non-positive dimensions yield Empty.
    assert_eq!(
        evaluate("cylinder(h=10, r1=0/0, r2=5);", &Options::default()).root,
        Node::Empty
    );
    assert_eq!(
        evaluate("square([0/0, 5]);", &Options::default()).root,
        Node::Empty
    );
    assert_eq!(
        evaluate(r#"text("A", size=0/0);"#, &Options::default()).root,
        Node::Empty
    );
    assert_eq!(
        evaluate(r#"text("A", size=-5);"#, &Options::default()).root,
        Node::Empty
    );
}

#[test]
fn difference_and_intersection_preserve_empty_children() {
    // Empty first child in difference() must NOT turn cutter into a positive solid!
    assert_eq!(
        evaluate("difference() { cube(0); sphere(5); }", &Options::default()).root,
        Node::Empty
    );
    assert_eq!(
        evaluate(
            "difference() { union() {} sphere(5); }",
            &Options::default()
        )
        .root,
        Node::Empty
    );
    // Non-geometry echo/assert before base must NOT wipe out difference().
    let with_echo = evaluate(
        r#"difference() { echo("hi"); cube(10); sphere(5); }"#,
        &Options::default(),
    );
    assert!(matches!(with_echo.root, Node::Difference { ref children } if children.len() == 2));
    // Empty child in intersection() yields Empty.
    assert_eq!(
        evaluate("intersection() { cube(10); cube(0); }", &Options::default()).root,
        Node::Empty
    );
    assert_eq!(
        evaluate("intersection() { cube(0); cube(10); }", &Options::default()).root,
        Node::Empty
    );
}

#[test]
fn cross_named_args_and_negative_index_guards() {
    let out = evaluate(
        r#"
        echo(cross(a=[1,0,0], b=[0,1,0]));
        echo(cross(a=[1,2], b=[3,4]));
        echo(cross([1,2], [3,4,5]));
        echo(cross([1,2,3,4], [1,2,3,4]));
        echo(chr(-1, 65, 0/0, 66));
        "#,
        &Options::default(),
    );
    assert_eq!(
        out.echoes,
        vec!["[0, 0, 1]", "-2", "undef", "undef", "\"AB\"",]
    );
    // Negative children() index must NOT render child 0.
    let neg_child = evaluate(
        "module m() { children(-1); } m() cube(10);",
        &Options::default(),
    );
    assert_eq!(neg_child.root, Node::Empty);
    assert!(!neg_child.diagnostics.is_empty());

    // Negative polyhedron / polygon indices must be rejected (Empty + warning).
    let neg_poly = evaluate(
        "polyhedron(points=[[0,0,0],[1,0,0],[0,1,0]], faces=[[-1,1,2]]);",
        &Options::default(),
    );
    assert_eq!(neg_poly.root, Node::Empty);
    assert!(!neg_poly.diagnostics.is_empty());

    let neg_pg = evaluate(
        "polygon(points=[[0,0],[1,0],[0,1]], paths=[[-1,1,2]]);",
        &Options::default(),
    );
    assert_eq!(neg_pg.root, Node::Empty);
    assert!(!neg_pg.diagnostics.is_empty());
}

#[test]
fn customizer_string_dropdown_and_slider_validation() {
    let src = r#"
size = "10"; // [10:Small, 20:Large]
bad_step = 5; // [0:0:10]
bad_range = 5; // [50:10]
good = 5; // [0:2:10]
"#;
    let out = evaluate(src, &Options::default());
    let j0 = serde_json::to_value(&out.params[0]).unwrap();
    assert_eq!(j0["widget"], "dropdown");
    assert_eq!(j0["options"][0]["value"], serde_json::json!("10"));
    assert_eq!(j0["options"][1]["value"], serde_json::json!("20"));
    // Invalid sliders degrade to number inputs instead of emitting broken min>=max or step<=0 sliders.
    let j1 = serde_json::to_value(&out.params[1]).unwrap();
    assert_eq!(j1["widget"], "number");
    let j2 = serde_json::to_value(&out.params[2]).unwrap();
    assert_eq!(j2["widget"], "number");
    let j3 = serde_json::to_value(&out.params[3]).unwrap();
    assert_eq!(j3["widget"], "slider");
}
