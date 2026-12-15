//! Display list: the device-independent output of rendering, consumed by the
//! SVG/DXF/PDF writers and by the browser canvas.

use crate::geom::{bbox_of, bbox_union, Bbox, ImageClip, P2};
use serde::{Deserialize, Serialize};

/// Line types and weights after ISO 128-20/-24 (ASME Y14.2 is equivalent at
/// these weights): thick 0.5 mm, thin 0.25 mm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineStyle {
    /// Visible edges and outlines (thick continuous).
    Visible,
    /// Hidden edges (thin dashed).
    Hidden,
    /// Centre lines and axes (thin chain).
    Center,
    /// Adjacent parts, extreme positions (thin double-dashed chain).
    Phantom,
    /// Tangent edges (thin continuous).
    Tangent,
    /// Thin continuous: cosmetic threads, table grids.
    Thin,
    /// Dimension, extension and leader lines (thin continuous).
    Dimension,
    /// Section hatching (thin continuous).
    Hatch,
    /// Cutting-plane line (thick chain).
    CuttingPlane,
    /// Drawing frame (0.7 mm).
    Border,
    /// Title block and zone lines.
    BorderThin,
    /// Text and filled glyphs.
    Text,
}

impl LineStyle {
    pub const ALL: [LineStyle; 12] = [
        LineStyle::Visible,
        LineStyle::Hidden,
        LineStyle::Center,
        LineStyle::Phantom,
        LineStyle::Tangent,
        LineStyle::Thin,
        LineStyle::Dimension,
        LineStyle::Hatch,
        LineStyle::CuttingPlane,
        LineStyle::Border,
        LineStyle::BorderThin,
        LineStyle::Text,
    ];

    /// Stroke width in mm.
    pub fn width(self) -> f64 {
        match self {
            LineStyle::Visible | LineStyle::CuttingPlane => 0.5,
            LineStyle::Border => 0.7,
            LineStyle::BorderThin => 0.35,
            _ => 0.25,
        }
    }

    /// Dash pattern in mm (dash, gap, ...); empty = continuous.
    pub fn dash(self) -> &'static [f64] {
        match self {
            LineStyle::Hidden => &[3.0, 1.5],
            LineStyle::Center => &[8.0, 1.5, 1.5, 1.5],
            LineStyle::Phantom => &[8.0, 1.5, 1.5, 1.5, 1.5, 1.5],
            LineStyle::CuttingPlane => &[12.0, 2.0, 2.0, 2.0],
            _ => &[],
        }
    }

    /// DXF layer.
    pub fn layer(self) -> &'static str {
        match self {
            LineStyle::Visible => "VISIBLE",
            LineStyle::Hidden => "HIDDEN",
            LineStyle::Center => "CENTER",
            LineStyle::Phantom => "PHANTOM",
            LineStyle::Tangent | LineStyle::Thin => "THIN",
            LineStyle::Dimension => "DIM",
            LineStyle::Hatch => "HATCH",
            LineStyle::CuttingPlane => "CUTTING",
            LineStyle::Border | LineStyle::BorderThin => "BORDER",
            LineStyle::Text => "TEXT",
        }
    }

    /// CSS class / short name.
    pub fn name(self) -> &'static str {
        match self {
            LineStyle::Visible => "visible",
            LineStyle::Hidden => "hidden",
            LineStyle::Center => "center",
            LineStyle::Phantom => "phantom",
            LineStyle::Tangent => "tangent",
            LineStyle::Thin => "thin",
            LineStyle::Dimension => "dim",
            LineStyle::Hatch => "hatch",
            LineStyle::CuttingPlane => "cutting",
            LineStyle::Border => "border",
            LineStyle::BorderThin => "border-thin",
            LineStyle::Text => "text",
        }
    }
}

/// Text anchor: which point of the text box `pos` refers to. `Bottom` is the
/// baseline; `Top` is the cap height.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Anchor {
    #[default]
    BottomLeft,
    BottomCenter,
    BottomRight,
    MiddleLeft,
    MiddleCenter,
    MiddleRight,
    TopLeft,
    TopCenter,
    TopRight,
}

impl Anchor {
    /// Horizontal: 0 left, 1 centre, 2 right.
    pub fn h(self) -> u8 {
        match self {
            Anchor::BottomLeft | Anchor::MiddleLeft | Anchor::TopLeft => 0,
            Anchor::BottomCenter | Anchor::MiddleCenter | Anchor::TopCenter => 1,
            _ => 2,
        }
    }
    /// Vertical: 0 baseline, 1 middle, 2 top.
    pub fn v(self) -> u8 {
        match self {
            Anchor::BottomLeft | Anchor::BottomCenter | Anchor::BottomRight => 0,
            Anchor::MiddleLeft | Anchor::MiddleCenter | Anchor::MiddleRight => 1,
            _ => 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Item {
    Line {
        a: P2,
        b: P2,
        style: LineStyle,
    },
    Polyline {
        pts: Vec<P2>,
        #[serde(default)]
        closed: bool,
        style: LineStyle,
    },
    Circle {
        center: P2,
        radius: f64,
        style: LineStyle,
    },
    /// Counter-clockwise from `start` to `end` (degrees).
    Arc {
        center: P2,
        radius: f64,
        start: f64,
        end: f64,
        style: LineStyle,
    },
    /// `height` is the cap height in mm; `rotation` degrees CCW.
    Text {
        pos: P2,
        height: f64,
        rotation: f64,
        anchor: Anchor,
        text: String,
        style: LineStyle,
    },
    /// Solid black fill (arrowheads, datum triangles, dots).
    FilledPolygon {
        pts: Vec<P2>,
        style: LineStyle,
    },
    /// A picture (a shaded view) filling `min`..`max` (sheet mm, `min` the
    /// lower left): an RGB PNG as base64 (see [`crate::geom::ShadeImage`]).
    /// Optional vector `clip` boundaries restrict visibility (sheet mm) for
    /// shaded detail views and cropped shaded views.
    Image {
        min: P2,
        max: P2,
        png: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        clip: Vec<ImageClip>,
    },
}

impl Item {
    pub fn style(&self) -> LineStyle {
        match self {
            Item::Line { style, .. }
            | Item::Polyline { style, .. }
            | Item::Circle { style, .. }
            | Item::Arc { style, .. }
            | Item::Text { style, .. }
            | Item::FilledPolygon { style, .. } => *style,
            Item::Image { .. } => LineStyle::Thin,
        }
    }

    pub fn bbox(&self) -> Option<Bbox> {
        match self {
            Item::Line { a, b, .. } => bbox_of([a, b]),
            Item::Polyline { pts, .. } | Item::FilledPolygon { pts, .. } => bbox_of(pts),
            Item::Circle { center, radius, .. } | Item::Arc { center, radius, .. } => Some([
                [center[0] - radius, center[1] - radius],
                [center[0] + radius, center[1] + radius],
            ]),
            Item::Text { pos, .. } => bbox_of([pos]),
            Item::Image { min, max, clip, .. } => {
                let mut b = [*min, *max];
                for c in clip {
                    if let Some(cb) = c.bbox() {
                        b[0][0] = b[0][0].max(cb[0][0]);
                        b[0][1] = b[0][1].max(cb[0][1]);
                        b[1][0] = b[1][0].min(cb[1][0]);
                        b[1][1] = b[1][1].min(cb[1][1]);
                    }
                }
                (b[0][0] <= b[1][0] && b[0][1] <= b[1][1]).then_some(b)
            }
        }
    }
}

/// Items of one view or annotation (for picking and SVG grouping):
/// `items[start..end]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub start: usize,
    pub end: usize,
    /// Annotation type (`"gdt"`, `"datum"`, ...) for annotation groups, so
    /// exporters can keep them together (DXF blocks).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DisplayList {
    pub items: Vec<Item>,
    #[serde(default)]
    pub groups: Vec<Group>,
    /// Problems found while rendering (missing geometry, unresolved refs).
    #[serde(default)]
    pub warnings: Vec<String>,
}

impl DisplayList {
    pub fn push(&mut self, item: Item) {
        self.items.push(item);
    }

    /// Runs `f` and records the items it adds as group `id`.
    pub fn group(&mut self, id: &str, f: impl FnOnce(&mut DisplayList)) {
        let start = self.items.len();
        f(self);
        let end = self.items.len();
        if end > start {
            self.groups.push(Group {
                id: id.to_string(),
                start,
                end,
                kind: None,
            });
        }
    }

    /// [`DisplayList::group`] that also records the group's kind.
    pub fn group_kind(&mut self, id: &str, kind: &str, f: impl FnOnce(&mut DisplayList)) {
        let before = self.groups.len();
        self.group(id, f);
        if self.groups.len() > before {
            if let Some(g) = self.groups.last_mut() {
                g.kind = Some(kind.to_string());
            }
        }
    }

    pub fn texts(&self) -> impl Iterator<Item = &str> {
        self.items.iter().filter_map(|i| match i {
            Item::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
    }

    pub fn bbox(&self) -> Option<Bbox> {
        self.items
            .iter()
            .fold(None, |acc, i| bbox_union(acc, i.bbox()))
    }
}
