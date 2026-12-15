//! Units and dimensioned quantities.
//!
//! Internal canonical units: millimetres for length, degrees for angle.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Physical dimension as integer exponents of length and angle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Dim {
    pub length: i8,
    pub angle: i8,
}

impl Dim {
    pub const SCALAR: Dim = Dim {
        length: 0,
        angle: 0,
    };
    pub const LENGTH: Dim = Dim {
        length: 1,
        angle: 0,
    };
    pub const AREA: Dim = Dim {
        length: 2,
        angle: 0,
    };
    pub const ANGLE: Dim = Dim {
        length: 0,
        angle: 1,
    };

    pub fn pow(self, n: i8) -> Dim {
        Dim {
            length: self.length * n,
            angle: self.angle * n,
        }
    }
    pub fn is_scalar(self) -> bool {
        self == Dim::SCALAR
    }
}

impl std::ops::Mul for Dim {
    type Output = Dim;
    fn mul(self, o: Dim) -> Dim {
        Dim {
            length: self.length + o.length,
            angle: self.angle + o.angle,
        }
    }
}

impl std::ops::Div for Dim {
    type Output = Dim;
    fn div(self, o: Dim) -> Dim {
        Dim {
            length: self.length - o.length,
            angle: self.angle - o.angle,
        }
    }
}

impl fmt::Display for Dim {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.length, self.angle) {
            (0, 0) => write!(f, "scalar"),
            (1, 0) => write!(f, "length"),
            (2, 0) => write!(f, "area"),
            (3, 0) => write!(f, "volume"),
            (0, 1) => write!(f, "angle"),
            (l, a) => write!(f, "length^{l}·angle^{a}"),
        }
    }
}

/// A value with a dimension, stored in canonical units (mm, deg).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Quantity {
    pub value: f64,
    pub dim: Dim,
}

impl Quantity {
    pub fn scalar(value: f64) -> Self {
        Self {
            value,
            dim: Dim::SCALAR,
        }
    }
    pub fn length_mm(value: f64) -> Self {
        Self {
            value,
            dim: Dim::LENGTH,
        }
    }
    pub fn angle_deg(value: f64) -> Self {
        Self {
            value,
            dim: Dim::ANGLE,
        }
    }
}

/// A named unit: factor converts one unit into canonical units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Unit {
    pub name: &'static str,
    pub factor: f64,
    pub dim: Dim,
}

pub const UNITS: &[Unit] = &[
    Unit {
        name: "mm",
        factor: 1.0,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "cm",
        factor: 10.0,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "m",
        factor: 1000.0,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "um",
        factor: 0.001,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "in",
        factor: 25.4,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "ft",
        factor: 304.8,
        dim: Dim::LENGTH,
    },
    Unit {
        name: "deg",
        factor: 1.0,
        dim: Dim::ANGLE,
    },
    Unit {
        name: "rad",
        factor: 180.0 / std::f64::consts::PI,
        dim: Dim::ANGLE,
    },
];

pub fn lookup_unit(name: &str) -> Option<Unit> {
    UNITS.iter().copied().find(|u| u.name == name)
}

/// Document-level default length unit (what a bare number in a length field means).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LengthUnit {
    #[default]
    Mm,
    Cm,
    M,
    In,
    Ft,
}

impl LengthUnit {
    pub fn factor(self) -> f64 {
        match self {
            LengthUnit::Mm => 1.0,
            LengthUnit::Cm => 10.0,
            LengthUnit::M => 1000.0,
            LengthUnit::In => 25.4,
            LengthUnit::Ft => 304.8,
        }
    }
}
