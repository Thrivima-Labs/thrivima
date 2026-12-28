//! Drawing data model. Serialised as JSON with `snake_case` names and string
//! ids; enums with data are tagged by `"type"` (see the crate README for
//! examples of every shape).

use crate::geom::P2;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Standard {
    #[default]
    Iso,
    Ansi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Units {
    #[default]
    Mm,
    In,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecimalSeparator {
    #[default]
    Point,
    Comma,
}

fn default_precision() -> u8 {
    2
}
fn default_font_height() -> f64 {
    3.5
}
fn one() -> f64 {
    1.0
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Drawing {
    #[serde(default)]
    pub sheets: Vec<Sheet>,
    #[serde(default)]
    pub standard: Standard,
    #[serde(default)]
    pub units: Units,
    /// Decimal places for dimension values unless a dimension overrides it.
    #[serde(default = "default_precision")]
    pub default_precision: u8,
    /// Lettering height (cap height) in sheet mm; ISO 3098 recommends 3.5.
    #[serde(default = "default_font_height")]
    pub font_height: f64,
    #[serde(default)]
    pub decimal_separator: DecimalSeparator,
    /// Millimetre values keep trailing zeros to their precision ("5.50"), as
    /// some shops print them; off by default (ISO 129-1, ASME Y14.5 metric).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub trailing_zeros: bool,
}

impl Default for Drawing {
    fn default() -> Self {
        Self {
            sheets: Vec::new(),
            standard: Standard::Iso,
            units: Units::Mm,
            default_precision: default_precision(),
            font_height: default_font_height(),
            decimal_separator: DecimalSeparator::Point,
            trailing_zeros: false,
        }
    }
}

impl Drawing {
    pub fn sheet(&self, id: &str) -> Option<&Sheet> {
        self.sheets.iter().find(|s| s.id == id)
    }
    pub fn sheet_mut(&mut self, id: &str) -> Option<&mut Sheet> {
        self.sheets.iter_mut().find(|s| s.id == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetSize {
    A4,
    A3,
    A2,
    A1,
    A0,
    AnsiA,
    AnsiB,
    AnsiC,
    AnsiD,
    AnsiE,
    /// Width and height in mm, used as given (`landscape` is ignored).
    Custom {
        w: f64,
        h: f64,
    },
}

impl SheetSize {
    /// (short side, long side) in mm.
    fn sides(self) -> [f64; 2] {
        match self {
            SheetSize::A4 => [210.0, 297.0],
            SheetSize::A3 => [297.0, 420.0],
            SheetSize::A2 => [420.0, 594.0],
            SheetSize::A1 => [594.0, 841.0],
            SheetSize::A0 => [841.0, 1189.0],
            SheetSize::AnsiA => [215.9, 279.4],
            SheetSize::AnsiB => [279.4, 431.8],
            SheetSize::AnsiC => [431.8, 558.8],
            SheetSize::AnsiD => [558.8, 863.6],
            SheetSize::AnsiE => [863.6, 1117.6],
            SheetSize::Custom { w, h } => [w, h],
        }
    }

    /// Short name printed in title blocks ("A3", "B", ...).
    pub fn name(self) -> &'static str {
        match self {
            SheetSize::A4 => "A4",
            SheetSize::A3 => "A3",
            SheetSize::A2 => "A2",
            SheetSize::A1 => "A1",
            SheetSize::A0 => "A0",
            SheetSize::AnsiA => "A",
            SheetSize::AnsiB => "B",
            SheetSize::AnsiC => "C",
            SheetSize::AnsiD => "D",
            SheetSize::AnsiE => "E",
            SheetSize::Custom { .. } => "-",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Projection {
    #[default]
    FirstAngle,
    ThirdAngle,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TitleBlock {
    pub title: String,
    pub part_number: String,
    pub revision: String,
    pub material: String,
    pub finish: String,
    pub mass: String,
    pub scale: String,
    /// "1 of N"; left empty, the renderer fills it from the sheet order.
    pub sheet: String,
    pub drawn_by: String,
    pub checked_by: String,
    pub approved_by: String,
    pub date: String,
    pub company: String,
    pub general_tolerances: String,
    pub custom: BTreeMap<String, String>,
}

impl TitleBlock {
    /// Field lookup by the names usable in `{{field}}` note substitutions.
    pub fn field(&self, key: &str) -> Option<&str> {
        let v = match key {
            "title" => &self.title,
            "part_number" => &self.part_number,
            "revision" => &self.revision,
            "material" => &self.material,
            "finish" => &self.finish,
            "mass" => &self.mass,
            "scale" => &self.scale,
            "sheet" => &self.sheet,
            "drawn_by" => &self.drawn_by,
            "checked_by" => &self.checked_by,
            "approved_by" => &self.approved_by,
            "date" => &self.date,
            "company" => &self.company,
            "general_tolerances" => &self.general_tolerances,
            other => return self.custom.get(other).map(|s| s.as_str()),
        };
        Some(v.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct RevisionRow {
    pub rev: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub author: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sheet {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub size: SheetSize,
    #[serde(default = "yes")]
    pub landscape: bool,
    #[serde(default)]
    pub projection: Projection,
    #[serde(default)]
    pub title_block: TitleBlock,
    #[serde(default)]
    pub views: Vec<View>,
    #[serde(default)]
    pub annotations: Vec<Annotation>,
    #[serde(default)]
    pub revision_table: Vec<RevisionRow>,
}

impl Sheet {
    pub fn new(id: impl Into<String>, size: SheetSize, projection: Projection) -> Self {
        Self {
            id: id.into(),
            name: String::new(),
            size,
            landscape: true,
            projection,
            title_block: TitleBlock::default(),
            views: Vec::new(),
            annotations: Vec::new(),
            revision_table: Vec::new(),
        }
    }

    /// Sheet width and height in mm (orientation applied).
    pub fn size_mm(&self) -> [f64; 2] {
        let [a, b] = self.size.sides();
        match self.size {
            SheetSize::Custom { .. } => [a, b],
            _ if self.landscape => [b, a],
            _ => [a, b],
        }
    }

    pub fn view(&self, id: &str) -> Option<&View> {
        self.views.iter().find(|v| v.id == id)
    }
    pub fn view_mut(&mut self, id: &str) -> Option<&mut View> {
        self.views.iter_mut().find(|v| v.id == id)
    }
}

/// What a base view shows: a part (or the whole Component when `part` is
/// `None`) at a configuration and version, or an Assembly tab: every shown
/// instance at its current position, edge names prefixed with the instance
/// path (`"<instance>/<edge>"`, sub-assembly children `"<a>/<b>/<edge>"`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SourceRef {
    pub document: String,
    pub tab: String,
    #[serde(default)]
    pub part: Option<String>,
    #[serde(default)]
    pub configuration: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    /// R7-B: the part's sheet-metal flat pattern instead of the part, laid in
    /// the model's XY plane with its fixed side up and its bend lines drawn.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flat: bool,
    /// Assemblies: the display state whose hidden instances the view leaves out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_state: Option<String>,
}

/// Named orientations assume a Z-up model: Front looks along +Y.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Orientation {
    Front,
    Back,
    Top,
    Bottom,
    Left,
    Right,
    Isometric,
    Dimetric,
    /// `dir`: viewing direction (eye toward model); `up`: model vector that
    /// points up on the sheet.
    Custom {
        dir: [f64; 3],
        up: [f64; 3],
    },
}

/// Where a projected view sits relative to its parent on the sheet. The
/// diagonal directions create isometric views.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjDir {
    Up,
    Down,
    Left,
    Right,
    UpLeft,
    UpRight,
    DownLeft,
    DownRight,
}

impl ProjDir {
    /// Unit-ish sheet direction (components are -1, 0 or 1).
    pub fn vector(self) -> [f64; 2] {
        match self {
            ProjDir::Up => [0.0, 1.0],
            ProjDir::Down => [0.0, -1.0],
            ProjDir::Left => [-1.0, 0.0],
            ProjDir::Right => [1.0, 0.0],
            ProjDir::UpLeft => [-1.0, 1.0],
            ProjDir::UpRight => [1.0, 1.0],
            ProjDir::DownLeft => [-1.0, -1.0],
            ProjDir::DownRight => [1.0, -1.0],
        }
    }
    pub fn is_diagonal(self) -> bool {
        let v = self.vector();
        v[0] != 0.0 && v[1] != 0.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ViewKind {
    Base {
        source: SourceRef,
        orientation: Orientation,
    },
    Projected {
        parent: String,
        direction: ProjDir,
    },
    /// `line` is in the parent's view-local coordinates (model mm). The view
    /// looks toward the right-hand side of `line[0] → line[1]`.
    ///
    /// Stepped and aligned cutting lines (R6) add `path`: every corner of the
    /// cutting line, `path[0]` and `path[1]` being `line`. Stepped: segments
    /// parallel to the first cut, the ones across them are jogs. Aligned
    /// (`aligned`): three points, the arm `path[1] → path[2]` revolved about
    /// `path[1]` into the plane of the first. Older readers see the first cut.
    Section {
        parent: String,
        line: [P2; 2],
        label: String,
        #[serde(default)]
        depth: Option<f64>,
        #[serde(default)]
        half: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        path: Vec<P2>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        aligned: bool,
        /// A cutting plane defined on the model instead of drawn on the
        /// parent: `line` is then recomputed from it (the provider stores the
        /// result as the section geometry's `cut_line`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plane: Option<CutPlane>,
        /// Hatch per body id (`"*"`: every body not listed). Empty: the
        /// classic 45°/135° alternation per region.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        hatches: BTreeMap<String, HatchStyle>,
        /// Bodies drawn whole, not cut or hatched: by convention shafts,
        /// pins, fasteners and rolling elements cut along their length. A
        /// body id, or an instance path prefix (a whole sub-assembly).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        uncut: Vec<String>,
    },
    /// `center`/`radius` in the parent's view-local coordinates; `scale` is
    /// the detail's absolute sheet scale (overrides `View::scale` when > 0).
    Detail {
        parent: String,
        center: P2,
        radius: f64,
        scale: f64,
        label: String,
        /// The parent feature the detail is centred on; `center` is then an
        /// offset from it (view-local mm), so the detail follows the
        /// feature when the model changes.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        on: Option<GeomTarget>,
        /// A rectangular detail: full width and height (parent view-local
        /// mm) of the region around `center`. Absent: the circle `radius`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rect: Option<[f64; 2]>,
    },
    /// Looks perpendicular to `edge` (an edge ref in the parent view), from
    /// the side of the edge on which the auxiliary view is placed.
    Auxiliary {
        parent: String,
        edge: String,
    },
}

/// A section's cutting plane on the model: `point` + `normal` (model mm),
/// or `datum`, a named plane (Component plane feature) or a model datum
/// letter that the geometry provider resolves. The observer looks along
/// `normal` (against it with `flip`); the plane must be seen edge-on in the
/// parent view.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct CutPlane {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub normal: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datum: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flip: bool,
}

/// Section lining patterns (ISO 128-50 general hatching; the ANSI Y14.2
/// material symbols users expect from AutoCAD's ANSI31/32/33/37).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HatchPattern {
    /// Evenly spaced thin lines (ISO general, ANSI31 iron).
    #[default]
    General,
    /// Pairs of lines (ANSI32 steel).
    Steel,
    /// Alternating solid and dashed lines (ANSI33 bronze, brass).
    Bronze,
    /// Two directions at right angles (ANSI37 plastic, rubber).
    Cross,
}

fn hatch_angle() -> f64 {
    45.0
}
fn hatch_spacing() -> f64 {
    2.5
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct HatchStyle {
    #[serde(default)]
    pub pattern: HatchPattern,
    /// Degrees from the sheet's x axis.
    #[serde(default = "hatch_angle")]
    pub angle: f64,
    /// Sheet mm between lines.
    #[serde(default = "hatch_spacing")]
    pub spacing: f64,
}

impl Default for HatchStyle {
    fn default() -> Self {
        Self {
            pattern: HatchPattern::General,
            angle: hatch_angle(),
            spacing: hatch_spacing(),
        }
    }
}

/// Which way a break shortens the view: `horizontal` removes a band of
/// view-local x, `vertical` a band of y.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BreakAxis {
    #[default]
    Horizontal,
    Vertical,
}

/// Break-line shapes (ISO 128-2 types 01.1.17/01.1.18; ASME Y14.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BreakStyle {
    /// Thin line with a zigzag (long breaks in plates and sections).
    #[default]
    Zigzag,
    /// Thin straight line.
    Straight,
    /// Thin freehand wave (round bars and shafts).
    Curve,
}

fn break_gap() -> f64 {
    6.0
}

/// One break: the band `from..to` (view-local model mm along `axis`) is
/// cut out and the two sides close up to `gap` sheet mm apart.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Break {
    #[serde(default)]
    pub axis: BreakAxis,
    pub from: f64,
    pub to: f64,
    #[serde(default = "break_gap")]
    pub gap: f64,
    #[serde(default)]
    pub style: BreakStyle,
}

/// How a section or detail view's caption reads: `inline`
/// "DETAIL A (4:1)", or `stacked` "DETAIL A" over "SCALE 4:1" (ASME Y14.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptionStyle {
    #[default]
    Inline,
    Stacked,
}

impl CaptionStyle {
    pub fn is_inline(&self) -> bool {
        *self == CaptionStyle::Inline
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct View {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub kind: ViewKind,
    /// Sheet position (mm) of the view-local origin.
    pub position: P2,
    #[serde(default = "one")]
    pub scale: f64,
    #[serde(default)]
    pub show_hidden: bool,
    #[serde(default)]
    pub show_tangent: bool,
    #[serde(default = "yes")]
    pub show_threads: bool,
    /// Assembly views: how far exploded. A number of explode steps
    /// (fractions play part of one), a step id (up to and including it),
    /// or `"all"`. Views derived from this one inherit it unless they set
    /// their own.
    #[serde(default)]
    pub exploded: Option<String>,
    /// Break lines shortening a long part (see [`crate::breaks`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub breaks: Vec<Break>,
    #[serde(default, skip_serializing_if = "CaptionStyle::is_inline")]
    pub caption: CaptionStyle,
    /// Detail views: outline the enlarged region with its circle (thin
    /// continuous line, ISO 128-3 / ASME Y14.3), so clipped edges read as
    /// cut by the boundary rather than ending in mid-air.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub boundary: bool,
    /// Crop: only what lies inside this closed polygon (view-local model
    /// mm, unbroken) is drawn; annotations on geometry cut away go too.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub crop: Vec<P2>,
    /// Broken-out sections: material inside each region is removed down to
    /// its depth, showing the cut face hatched (base, projected and
    /// auxiliary views).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub broken_out: Vec<BrokenOut>,
    /// Shaded with edges: faces filled in their part colours under the
    /// lines (and under hatch lines on section views). Base, projected,
    /// auxiliary, section and detail views; providers that cannot shade leave
    /// it plain.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shaded: bool,
}

/// One broken-out section of a view: the closed `region` (view-local model
/// mm) is cut into the part from the viewer's side. The cut reaches `depth`
/// mm behind the part's nearest extent (0: half way through the part), or,
/// with `to`, the depth of a point picked in another view (a hole centre in
/// the top view, say), so the cut follows that feature when the model
/// changes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrokenOut {
    pub region: Vec<P2>,
    #[serde(default)]
    pub depth: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<GeomRef>,
}

impl View {
    pub fn new(id: impl Into<String>, kind: ViewKind, position: P2, scale: f64) -> Self {
        Self {
            id: id.into(),
            label: None,
            kind,
            position,
            scale,
            show_hidden: false,
            show_tangent: false,
            show_threads: true,
            exploded: None,
            breaks: Vec::new(),
            caption: CaptionStyle::Inline,
            boundary: false,
            crop: Vec::new(),
            broken_out: Vec::new(),
            shaded: false,
        }
    }

    pub fn parent(&self) -> Option<&str> {
        match &self.kind {
            ViewKind::Base { .. } => None,
            ViewKind::Projected { parent, .. }
            | ViewKind::Section { parent, .. }
            | ViewKind::Detail { parent, .. }
            | ViewKind::Auxiliary { parent, .. } => Some(parent),
        }
    }

    /// Sheet mm per model mm.
    pub fn effective_scale(&self) -> f64 {
        match &self.kind {
            ViewKind::Detail { scale, .. } if *scale > 0.0 => *scale,
            _ if self.scale > 0.0 => self.scale,
            _ => 1.0,
        }
    }

    /// View-local → sheet.
    pub fn to_sheet(&self, p: P2) -> P2 {
        let s = self.effective_scale();
        [self.position[0] + s * p[0], self.position[1] + s * p[1]]
    }
}

// ---------------------------------------------------------------- annotations

/// A reference into a view's geometry. Edge/vertex ids are the provider's
/// persistent topology ids; `Point` is view-local (model mm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeomRef {
    pub view: String,
    pub target: GeomTarget,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GeomTarget {
    Edge(String),
    Vertex(String),
    Point(P2),
    /// A model face by persistent name (`ViewGeometry::faces`), or a model
    /// datum as `datum:A`.
    Face(String),
}

/// An annotation placed relative to a model feature instead of the page:
/// it sits at the feature's anchor + `offset` (sheet mm) and its leader ends
/// on the feature, so it follows the geometry when the model changes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attach {
    pub view: String,
    pub target: GeomTarget,
    #[serde(default)]
    pub offset: P2,
}

impl Attach {
    pub fn geom_ref(&self) -> GeomRef {
        GeomRef {
            view: self.view.clone(),
            target: self.target.clone(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinearOrientation {
    Horizontal,
    Vertical,
    Aligned,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DimKind {
    Linear {
        orientation: LinearOrientation,
    },
    Radius,
    Diameter,
    Angle,
    /// `refs` are the measured features. `vertical: false` measures X
    /// (leaders run vertically), `true` measures Y.
    Ordinate {
        origin: GeomRef,
        #[serde(default)]
        vertical: bool,
    },
    ArcLength,
    Chamfer,
}

/// Deviations are signed (a lower deviation of -0.05 prints "−0.05").
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Tolerance {
    #[default]
    None,
    Symmetric {
        value: f64,
    },
    Deviation {
        upper: f64,
        lower: f64,
    },
    /// Printed as the two limits of size, upper over lower.
    Limits {
        upper: f64,
        lower: f64,
    },
    /// ISO 286 fit designation, e.g. "H7" or "g6".
    Fit {
        fit: String,
        /// Print the class's deviations after it, "⌀36 H7 (+0.025/0)", for a
        /// shop without the tables (ISO 286-1 allows either form).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        deviations: bool,
    },
    Basic,
    Reference,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Dimension {
    pub id: String,
    pub kind: DimKind,
    pub refs: Vec<GeomRef>,
    /// Sheet mm. The dimension line passes through this point.
    pub text_position: P2,
    /// Replaces the measured text; `<>` inside it is replaced by the value.
    #[serde(default)]
    pub override_text: Option<String>,
    #[serde(default)]
    pub tolerance: Tolerance,
    #[serde(default)]
    pub precision: Option<u8>,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    /// May contain `{{field}}` placeholders (title-block fields and part
    /// properties) and newlines.
    pub text: String,
    /// Top-left of the first line, sheet mm.
    pub position: P2,
    /// Leader points in sheet mm; the arrow is at the last point.
    #[serde(default)]
    pub leader: Option<Vec<P2>>,
    #[serde(default)]
    pub height: Option<f64>,
    /// Leader note on a model edge or face: `position` and the leader
    /// follow the feature (see [`Attach`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attach: Option<Attach>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GdtSymbol {
    Straightness,
    Flatness,
    Circularity,
    Cylindricity,
    ProfileLine,
    ProfileSurface,
    Angularity,
    Perpendicularity,
    Parallelism,
    Position,
    Concentricity,
    Symmetry,
    CircularRunout,
    TotalRunout,
}

impl GdtSymbol {
    pub fn glyph(self) -> char {
        match self {
            GdtSymbol::Straightness => '⏤',
            GdtSymbol::Flatness => '⏥',
            GdtSymbol::Circularity => '○',
            GdtSymbol::Cylindricity => '⌭',
            GdtSymbol::ProfileLine => '⌒',
            GdtSymbol::ProfileSurface => '⌓',
            GdtSymbol::Angularity => '∠',
            GdtSymbol::Perpendicularity => '⊥',
            GdtSymbol::Parallelism => '∥',
            GdtSymbol::Position => '⌖',
            GdtSymbol::Concentricity => '◎',
            GdtSymbol::Symmetry => '⌯',
            GdtSymbol::CircularRunout => '↗',
            GdtSymbol::TotalRunout => '⌰',
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaterialModifier {
    #[default]
    None,
    Mmc,
    Lmc,
    Rfs,
}

impl MaterialModifier {
    pub fn glyph(self) -> &'static str {
        match self {
            MaterialModifier::None => "",
            MaterialModifier::Mmc => "Ⓜ",
            MaterialModifier::Lmc => "Ⓛ",
            MaterialModifier::Rfs => "Ⓢ",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtraModifier {
    FreeState,
    Projected,
    TangentPlane,
    Statistical,
}

impl ExtraModifier {
    pub fn glyph(self) -> &'static str {
        match self {
            ExtraModifier::FreeState => "Ⓕ",
            ExtraModifier::Projected => "Ⓟ",
            ExtraModifier::TangentPlane => "Ⓣ",
            ExtraModifier::Statistical => "<ST>",
        }
    }
}

/// A datum reference compartment in a feature control frame: a single datum
/// (`"A"`) or a compound datum (`"A-B"`, `"B-C"`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DatumRef {
    pub letter: String,
    #[serde(default)]
    pub modifier: MaterialModifier,
}

impl DatumRef {
    /// Individual datum letters (splitting compound references like `"A-B"` or `"B-C"`).
    pub fn letters(&self) -> impl Iterator<Item = &str> {
        self.letter
            .split(['-', '–'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }

    /// Whether this compartment references a compound datum (e.g. `"A-B"`).
    pub fn is_compound(&self) -> bool {
        self.letters().nth(1).is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FeatureControlFrame {
    pub symbol: GdtSymbol,
    #[serde(default)]
    pub diameter_zone: bool,
    pub tolerance: f64,
    #[serde(default)]
    pub material_modifier: MaterialModifier,
    #[serde(default)]
    pub modifiers: Vec<ExtraModifier>,
    #[serde(default)]
    pub datums: Vec<DatumRef>,
}

/// Several frames stack downward; consecutive frames with the same symbol
/// form a composite frame sharing one symbol compartment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Gdt {
    pub id: String,
    pub frames: Vec<FeatureControlFrame>,
    /// Top-left corner of the first frame, sheet mm.
    pub position: P2,
    #[serde(default)]
    pub leader: Option<Vec<P2>>,
    /// The toleranced feature: the frame sits at its anchor + offset and the
    /// leader ends on it (replacing `position` and `leader`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attach: Option<Attach>,
    /// Text over the frame, e.g. "4X ⌀2.7" for a feature of size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Datum {
    pub id: String,
    pub letter: String,
    /// Centre of the letter box, sheet mm.
    pub position: P2,
    pub attach: GeomRef,
    /// When set, the box sits at the feature's anchor + `offset` (sheet mm)
    /// instead of `position`, so it follows the feature.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<P2>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DatumTarget {
    pub id: String,
    /// e.g. "A1".
    pub label: String,
    /// Target area size written in the upper half, e.g. "⌀6".
    #[serde(default)]
    pub size: Option<String>,
    pub position: P2,
    pub attach: GeomRef,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FinishProcess {
    #[default]
    Optional,
    Required,
    Prohibited,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SurfaceFinish {
    pub id: String,
    /// Ra in µm (`None` when not specified).
    #[serde(default)]
    pub ra: Option<f64>,
    #[serde(default)]
    pub process: FinishProcess,
    #[serde(default)]
    pub lay: Option<String>,
    /// The symbol's tip, sheet mm.
    pub position: P2,
    #[serde(default)]
    pub attach: Option<GeomRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Balloon {
    pub id: String,
    pub item: String,
    pub position: P2,
    pub attach: GeomRef,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CenterMark {
    pub id: String,
    pub view: String,
    /// Circle edge ref.
    pub circle: String,
}

/// Holes on a pitch circle (bolt circle): the circular centre line through
/// their centres and a radial centre line through each, as SolidWorks'
/// circular centre marks draw them. Points are view-local.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoltCircle {
    pub id: String,
    pub view: String,
    pub center: P2,
    pub holes: Vec<P2>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Centerline {
    pub id: String,
    pub view: String,
    pub a: GeomTarget,
    pub b: GeomTarget,
}

// R8: the hole metadata lives in gc-core with the one callout formatter.
pub use gc_core::standards::hole::{Counterbore, Counterdrill, Countersink, HoleSpec};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HoleCallout {
    pub id: String,
    pub view: String,
    /// Circle edge the leader points at.
    #[serde(default)]
    pub edge: Option<String>,
    pub hole: HoleSpec,
    /// Number of identical holes ("4×" prefix when > 1).
    #[serde(default)]
    pub count: u32,
    /// Leader elbow / start of the text, sheet mm.
    pub position: P2,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BomColumn {
    pub key: String,
    pub header: String,
    pub width: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Corner {
    #[default]
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BomTable {
    pub id: String,
    /// The `anchor` corner of the table, sheet mm.
    pub position: P2,
    pub columns: Vec<BomColumn>,
    /// Filled by the caller (gc-bom), one string per column.
    #[serde(default)]
    pub rows: Vec<Vec<String>>,
    #[serde(default)]
    pub anchor: Corner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeldKind {
    #[default]
    Fillet,
    SquareGroove,
    VGroove,
    BevelGroove,
}

/// Basic AWS A2.4 / ISO 2553 weld symbol (reference line, arrow, one weld
/// symbol). Tail notes, contours and multi-reference lines are not modelled.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeldSymbol {
    pub id: String,
    /// Junction of the arrow leader and the reference line, sheet mm.
    pub position: P2,
    /// Arrow tip, sheet mm.
    pub arrow: P2,
    #[serde(default)]
    pub weld: WeldKind,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub length: Option<String>,
    #[serde(default)]
    pub other_side: bool,
    #[serde(default)]
    pub all_around: bool,
    #[serde(default)]
    pub field_weld: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Annotation {
    Dimension(Dimension),
    Note(Note),
    Gdt(Gdt),
    Datum(Datum),
    DatumTarget(DatumTarget),
    SurfaceFinish(SurfaceFinish),
    Balloon(Balloon),
    CenterMark(CenterMark),
    Centerline(Centerline),
    HoleCallout(HoleCallout),
    BomTable(BomTable),
    WeldSymbol(WeldSymbol),
    BoltCircle(BoltCircle),
}

impl Annotation {
    /// The JSON `type` tag ("gdt", "datum", ...).
    pub fn kind(&self) -> &'static str {
        match self {
            Annotation::Dimension(_) => "dimension",
            Annotation::Note(_) => "note",
            Annotation::Gdt(_) => "gdt",
            Annotation::Datum(_) => "datum",
            Annotation::DatumTarget(_) => "datum_target",
            Annotation::SurfaceFinish(_) => "surface_finish",
            Annotation::Balloon(_) => "balloon",
            Annotation::CenterMark(_) => "center_mark",
            Annotation::Centerline(_) => "centerline",
            Annotation::HoleCallout(_) => "hole_callout",
            Annotation::BomTable(_) => "bom_table",
            Annotation::WeldSymbol(_) => "weld_symbol",
            Annotation::BoltCircle(_) => "bolt_circle",
        }
    }

    pub fn id(&self) -> &str {
        match self {
            Annotation::Dimension(a) => &a.id,
            Annotation::Note(a) => &a.id,
            Annotation::Gdt(a) => &a.id,
            Annotation::Datum(a) => &a.id,
            Annotation::DatumTarget(a) => &a.id,
            Annotation::SurfaceFinish(a) => &a.id,
            Annotation::Balloon(a) => &a.id,
            Annotation::CenterMark(a) => &a.id,
            Annotation::Centerline(a) => &a.id,
            Annotation::HoleCallout(a) => &a.id,
            Annotation::BomTable(a) => &a.id,
            Annotation::WeldSymbol(a) => &a.id,
            Annotation::BoltCircle(a) => &a.id,
        }
    }

    /// The model features this annotation points at, per view.
    pub fn targets(&self) -> Vec<(&str, GeomTarget)> {
        fn r(g: &GeomRef) -> (&str, GeomTarget) {
            (g.view.as_str(), g.target.clone())
        }
        fn at(a: &Attach) -> (&str, GeomTarget) {
            (a.view.as_str(), a.target.clone())
        }
        match self {
            Annotation::Dimension(d) => {
                let mut v: Vec<_> = d.refs.iter().map(r).collect();
                if let DimKind::Ordinate { origin, .. } = &d.kind {
                    v.push(r(origin));
                }
                v
            }
            Annotation::Datum(d) => vec![r(&d.attach)],
            Annotation::DatumTarget(d) => vec![r(&d.attach)],
            Annotation::SurfaceFinish(s) => s.attach.iter().map(r).collect(),
            Annotation::Balloon(b) => vec![r(&b.attach)],
            Annotation::CenterMark(c) => {
                vec![(c.view.as_str(), GeomTarget::Edge(c.circle.clone()))]
            }
            Annotation::Centerline(c) => vec![
                (c.view.as_str(), c.a.clone()),
                (c.view.as_str(), c.b.clone()),
            ],
            Annotation::HoleCallout(h) => h
                .edge
                .iter()
                .map(|e| (h.view.as_str(), GeomTarget::Edge(e.clone())))
                .collect(),
            Annotation::BoltCircle(b) => vec![(b.view.as_str(), GeomTarget::Point(b.center))],
            Annotation::Note(n) => n.attach.iter().map(at).collect(),
            Annotation::Gdt(g) => g.attach.iter().map(at).collect(),
            Annotation::BomTable(_) | Annotation::WeldSymbol(_) => vec![],
        }
    }

    /// Views this annotation is attached to (used to move annotations with
    /// their view).
    pub fn views(&self) -> Vec<&str> {
        match self {
            Annotation::Dimension(d) => {
                let mut v: Vec<&str> = d.refs.iter().map(|r| r.view.as_str()).collect();
                if let DimKind::Ordinate { origin, .. } = &d.kind {
                    v.push(&origin.view);
                }
                v
            }
            Annotation::Datum(d) => vec![&d.attach.view],
            Annotation::DatumTarget(d) => vec![&d.attach.view],
            Annotation::SurfaceFinish(s) => s.attach.iter().map(|a| a.view.as_str()).collect(),
            Annotation::Balloon(b) => vec![&b.attach.view],
            Annotation::CenterMark(c) => vec![&c.view],
            Annotation::Centerline(c) => vec![&c.view],
            Annotation::HoleCallout(h) => vec![&h.view],
            Annotation::BoltCircle(b) => vec![&b.view],
            Annotation::Note(n) => n.attach.iter().map(|a| a.view.as_str()).collect(),
            Annotation::Gdt(g) => g.attach.iter().map(|a| a.view.as_str()).collect(),
            Annotation::BomTable(_) | Annotation::WeldSymbol(_) => vec![],
        }
    }
}
