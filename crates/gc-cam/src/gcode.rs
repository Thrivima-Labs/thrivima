//! A G-code reader, for checking what a post wrote: it turns a program back
//! into moves (in mm, in the same types the toolpaths use) so the motion
//! can be simulated again and compared with the part.
//!
//! It reads the subset of RS-274 / ISO the posts emit and what a person is
//! likely to add: G0–G3 (IJK or R arcs, XY plane), G17, G20/G21, G90/G91,
//! G53 and G28 (machine moves: noted, not moved), G54–G59, G43/G49/G40/G64/G94,
//! G4, canned cycles G73/G81/G82/G83 with G98/G99 and modal repeats, G80,
//! M0–M9/M30, T, S and F.

use crate::geom::{dist, P2, P3};
use crate::toolpath::{Arc, Cycle, CycleKind, Move, MoveKind};
use crate::CamError;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Segment {
    /// Tool number loaded for these moves (0 before any tool).
    pub tool: u32,
    pub rpm: f64,
    pub moves: Vec<Move>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Parsed {
    pub segments: Vec<Segment>,
    pub warnings: Vec<String>,
    /// The program switched to inches (G20) somewhere.
    pub inch: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Motion {
    Rapid,
    Linear,
    Cw,
    Ccw,
    Cycle(CycleKind),
}

/// Options for [`parse_with`].
#[derive(Debug, Clone, Copy, Default)]
pub struct ParseOptions {
    /// Override dwell (`P`) unit interpretation: `Some(true)` = milliseconds
    /// (Fanuc), `Some(false)` = seconds, `None` = auto (decimal values are
    /// seconds; integer `P >= 50` without a decimal point is milliseconds).
    pub dwell_ms: Option<bool>,
}

/// The words of one block, comments removed: `(letter, value, had_decimal_point)`.
fn words(line: &str, n: usize) -> Result<Vec<(char, f64, bool)>, CamError> {
    let mut clean = String::with_capacity(line.len());
    let mut depth = 0;
    for c in line.chars() {
        match c {
            '(' => depth += 1,
            ')' if depth > 0 => depth -= 1,
            ';' if depth == 0 => break,
            _ if depth == 0 => clean.push(c),
            _ => {}
        }
    }
    let s: Vec<char> = clean.chars().filter(|c| !c.is_whitespace()).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < s.len() {
        let letter = s[i].to_ascii_uppercase();
        if letter == '%' {
            i += 1;
            continue;
        }
        if !letter.is_ascii_alphabetic() {
            return Err(CamError::Gcode {
                line: n,
                message: format!("unexpected `{}`", s[i]),
            });
        }
        i += 1;
        let start = i;
        while i < s.len() && (s[i].is_ascii_digit() || s[i] == '.' || s[i] == '-' || s[i] == '+') {
            i += 1;
        }
        let num: String = s[start..i].iter().collect();
        let has_dot = num.contains('.');
        let v = num.parse::<f64>().map_err(|_| CamError::Gcode {
            line: n,
            message: format!("`{letter}` needs a number"),
        })?;
        out.push((letter, v, has_dot));
    }
    Ok(out)
}

struct State {
    scale: f64,
    absolute: bool,
    pos: [Option<f64>; 3],
    motion: Option<Motion>,
    feed: f64,
    rpm: f64,
    tool: u32,
    cycle_z: Option<f64>,
    cycle_r: Option<f64>,
    cycle_q: f64,
    cycle_p: f64,
    cycle_p_dot: bool,
    return_initial: bool,
}

impl State {
    fn known(&self) -> Option<P3> {
        Some([self.pos[0]?, self.pos[1]?, self.pos[2]?])
    }
}

/// Read a program into moves, one segment per tool.
pub fn parse(text: &str) -> Result<Parsed, CamError> {
    parse_with(text, ParseOptions::default())
}

/// Read a program into moves with explicit [`ParseOptions`].
pub fn parse_with(text: &str, opts: ParseOptions) -> Result<Parsed, CamError> {
    let mut out = Parsed::default();
    // A dialect with M6 changes tools there; one without (GRBL) at each T word.
    let has_m6 = text.lines().any(|l| {
        words(l, 0).is_ok_and(|w| {
            w.iter()
                .any(|(c, v, _)| *c == 'M' && (*v - 6.0).abs() < 1e-9)
        })
    });
    let mut st = State {
        scale: 1.0,
        absolute: true,
        pos: [None; 3],
        motion: None,
        feed: 0.0,
        rpm: 0.0,
        tool: 0,
        cycle_z: None,
        cycle_r: None,
        cycle_q: 0.0,
        cycle_p: 0.0,
        cycle_p_dot: false,
        return_initial: true,
    };
    let mut warned_g53 = false;
    let new_segment = |out: &mut Parsed, tool: u32| {
        if out.segments.last().is_some_and(|s| s.moves.is_empty()) {
            out.segments.pop();
        }
        out.segments.push(Segment {
            tool,
            rpm: 0.0,
            moves: Vec::new(),
        });
    };
    for (li, raw) in text.lines().enumerate() {
        let n = li + 1;
        let trimmed = raw.trim();
        if trimmed.starts_with('O') || trimmed.starts_with('o') {
            // A program number line ("O0001 (NAME)").
            continue;
        }
        let ws = words(raw, n)?;
        if ws.is_empty() {
            continue;
        }
        let (mut machine, mut home, mut dwell) = (false, false, false);
        let mut axis: [Option<f64>; 3] = [None; 3];
        let (mut i, mut j, mut r) = (None, None, None);
        let mut tool_change = false;
        let mut t_word = None;
        for &(c, v, has_dot) in &ws {
            match c {
                'G' => {
                    let g = (v * 10.0).round() as i64;
                    match g {
                        0 => st.motion = Some(Motion::Rapid),
                        10 => st.motion = Some(Motion::Linear),
                        20 => st.motion = Some(Motion::Cw),
                        30 => st.motion = Some(Motion::Ccw),
                        40 => dwell = true,
                        170 | 400 | 430 | 490 | 640 | 610 | 940 | 150 | 690 => {}
                        180 | 190 => out
                            .warnings
                            .push(format!("line {n}: only the XY plane (G17) is read")),
                        200 => {
                            st.scale = 25.4;
                            out.inch = true;
                        }
                        210 => st.scale = 1.0,
                        280 | 300 => home = true,
                        530 => machine = true,
                        540..=590 => {}
                        730 => st.motion = Some(Motion::Cycle(CycleKind::ChipBreak)),
                        800 => {
                            st.motion = None;
                            st.cycle_z = None;
                            st.cycle_r = None;
                        }
                        810 => st.motion = Some(Motion::Cycle(CycleKind::Drill)),
                        820 => st.motion = Some(Motion::Cycle(CycleKind::Dwell)),
                        830 => st.motion = Some(Motion::Cycle(CycleKind::Peck)),
                        900 => st.absolute = true,
                        910 => st.absolute = false,
                        980 => st.return_initial = true,
                        990 => st.return_initial = false,
                        _ => out.warnings.push(format!("line {n}: G{v} is not read")),
                    }
                }
                'M' => {
                    if (v - 6.0).abs() < 1e-9 {
                        tool_change = true;
                    }
                }
                'T' => t_word = Some(v as u32),
                'S' => st.rpm = v,
                'F' => st.feed = v * st.scale,
                'X' => axis[0] = Some(v),
                'Y' => axis[1] = Some(v),
                'Z' => axis[2] = Some(v),
                'I' => i = Some(v * st.scale),
                'J' => j = Some(v * st.scale),
                'R' => r = Some(v),
                'Q' => st.cycle_q = v * st.scale,
                'P' => {
                    st.cycle_p = v;
                    st.cycle_p_dot = has_dot;
                }
                'N' | 'H' | 'D' | 'K' | 'L' => {}
                _ => out.warnings.push(format!("line {n}: `{c}` is not read")),
            }
        }
        if let Some(t) = t_word {
            st.tool = t;
            if !has_m6 {
                new_segment(&mut out, t);
            }
        }
        if tool_change {
            new_segment(&mut out, st.tool);
        }
        if dwell {
            continue;
        }
        if machine {
            // Machine coordinates are unknown in the work frame; the posts only
            // use G53 to send Z home, which is up and clear of everything.
            if !warned_g53 {
                out.warnings.push(format!(
                    "line {n}: G53 machine moves are taken as a retract and not moved"
                ));
                warned_g53 = true;
            }
            continue;
        }
        if home {
            continue;
        }
        // RS-274 full-circle arcs (G2/G3 I.. J..) omit unchanged X/Y words.
        let is_arc_center =
            matches!(st.motion, Some(Motion::Cw | Motion::Ccw)) && (i.is_some() || j.is_some());
        if axis.iter().all(Option::is_none) && !is_arc_center {
            continue;
        }
        let Some(motion) = st.motion else {
            out.warnings
                .push(format!("line {n}: coordinates with no motion mode"));
            continue;
        };
        if let Motion::Cycle(kind) = motion {
            // Z and R belong to the cycle; X and Y place the hole.
            if let Some(z) = axis[2] {
                st.cycle_z = Some(z * st.scale);
            }
            if let Some(rr) = r {
                st.cycle_r = Some(rr * st.scale);
            }
            let (Some(zb), Some(rp), Some(cur)) = (st.cycle_z, st.cycle_r, st.known()) else {
                return Err(CamError::Gcode {
                    line: n,
                    message: "a drilling cycle needs Z, R and a known start".into(),
                });
            };
            let x = axis[0].map_or(cur[0], |v| v * st.scale);
            let y = axis[1].map_or(cur[1], |v| v * st.scale);
            let initial = cur[2];
            let clearance = if st.return_initial {
                initial.max(rp)
            } else {
                rp
            };
            let dwell_s = if kind == CycleKind::Dwell {
                let in_ms = match opts.dwell_ms {
                    Some(ms) => ms,
                    None => !st.cycle_p_dot && st.cycle_p >= 50.0,
                };
                if in_ms {
                    st.cycle_p / 1000.0
                } else {
                    st.cycle_p
                }
            } else {
                0.0
            };
            let m = Move {
                kind: MoveKind::Drill,
                to: [x, y, zb],
                feed: st.feed,
                arc: None,
                cycle: Some(Cycle {
                    kind,
                    retract: rp,
                    clearance,
                    peck: st.cycle_q,
                    dwell: dwell_s,
                }),
            };
            push(&mut out, &st, m);
            st.pos = [Some(x), Some(y), Some(clearance)];
            continue;
        }
        let mut target = st.pos;
        for k in 0..3 {
            if let Some(v) = axis[k] {
                let v = v * st.scale;
                target[k] = if st.absolute {
                    Some(v)
                } else {
                    st.pos[k].map(|p| p + v)
                };
            }
        }
        let from = st.known();
        st.pos = target;
        let Some(to) = st.known() else { continue };
        let m = match motion {
            Motion::Rapid => Move {
                kind: MoveKind::Rapid,
                to,
                feed: 0.0,
                arc: None,
                cycle: None,
            },
            Motion::Linear => Move {
                kind: MoveKind::Cut,
                to,
                feed: st.feed,
                arc: None,
                cycle: None,
            },
            Motion::Cw | Motion::Ccw => {
                let cw = motion == Motion::Cw;
                let Some(f) = from else {
                    return Err(CamError::Gcode {
                        line: n,
                        message: "an arc needs a known start".into(),
                    });
                };
                let center = match (i, j, r) {
                    (Some(_), _, _) | (_, Some(_), _) => {
                        [f[0] + i.unwrap_or(0.0), f[1] + j.unwrap_or(0.0)]
                    }
                    (None, None, Some(rr)) => {
                        r_center([f[0], f[1]], [to[0], to[1]], rr * st.scale, cw).ok_or_else(
                            || CamError::Gcode {
                                line: n,
                                message: "the arc's radius is shorter than half its chord".into(),
                            },
                        )?
                    }
                    _ => {
                        return Err(CamError::Gcode {
                            line: n,
                            message: "an arc needs I and J, or R".into(),
                        })
                    }
                };
                Move {
                    kind: MoveKind::Cut,
                    to,
                    feed: st.feed,
                    arc: Some(Arc { center, cw }),
                    cycle: None,
                }
            }
            Motion::Cycle(_) => continue,
        };
        push(&mut out, &st, m);
    }
    if out.segments.last().is_some_and(|s| s.moves.is_empty()) {
        out.segments.pop();
    }
    Ok(out)
}

fn push(out: &mut Parsed, st: &State, m: Move) {
    if out.segments.is_empty() {
        out.segments.push(Segment {
            tool: st.tool,
            rpm: 0.0,
            moves: Vec::new(),
        });
    }
    if let Some(s) = out.segments.last_mut() {
        if s.rpm <= 0.0 {
            s.rpm = st.rpm;
        }
        s.moves.push(m);
    }
}

/// Centre of an R-format arc: R > 0 for at most a half circle, R < 0 beyond.
fn r_center(a: P2, b: P2, r: f64, cw: bool) -> Option<P2> {
    let d = dist(a, b);
    if d < 1e-12 {
        return None;
    }
    let h2 = r * r - d * d / 4.0;
    if h2 < -1e-9 {
        return None;
    }
    let h = h2.max(0.0).sqrt();
    let m = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let u = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    // Left normal of the chord; a short clockwise arc has its centre on the right.
    let left = [-u[1], u[0]];
    let side = if cw == (r > 0.0) { -1.0 } else { 1.0 };
    Some([m[0] + left[0] * h * side, m[1] + left[1] * h * side])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_moves_arcs_and_cycles() {
        let p = parse(
            "%\nO0001 (TEST)\nG21 G90\nT1 M6\nG0 X0 Y0 Z10\nG1 Z-1 F100\nG2 X10 Y0 I5 J0 F200\nG3 X0 Y0 R5\nG98 G83 X5 Y5 Z-6 R2 Q2 F80\nX6 Y6\nG80\nG20\nG1 X1\nM30\n%",
        )
        .expect("parse");
        assert_eq!(p.segments.len(), 1);
        let m = &p.segments[0].moves;
        assert_eq!(m.len(), 7, "{m:?}");
        let a = m[2].arc.expect("arc");
        assert!(a.cw && dist(a.center, [5.0, 0.0]) < 1e-9);
        let b = m[3].arc.expect("arc");
        assert!(!b.cw && dist(b.center, [5.0, 0.0]) < 1e-9, "{:?}", b.center);
        let c = m[4].cycle.expect("cycle");
        assert_eq!(c.kind, CycleKind::Peck);
        assert!((c.clearance - (-1.0f64).max(2.0)).abs() < 1e-9 && (m[4].to[2] + 6.0).abs() < 1e-9);
        assert!((m[5].to[0] - 6.0).abs() < 1e-9 && m[5].cycle.is_some());
        assert!((m[6].to[0] - 25.4).abs() < 1e-9);
    }

    #[test]
    fn full_circle_ij_without_xy_and_fanuc_dwell_ms() {
        let p = parse(
            "G21 G90\nT1 M6\nG0 X0 Y0 Z10\nG1 Z-2 F100\nG2 I5 J0 F200\nG98 G82 X10 Y10 Z-5 R2 P500 F80\nG82 X20 Y10 Z-5 R2 P0.5\nG80\n",
        )
        .expect("parse");
        let m = &p.segments[0].moves;
        // Full-circle G2 I5 J0 with no X/Y words must NOT be dropped.
        assert_eq!(m.len(), 5, "{m:?}");
        let arc = m[2].arc.expect("full-circle arc");
        assert!(arc.cw && dist(arc.center, [5.0, 0.0]) < 1e-9);
        assert!(dist([m[2].to[0], m[2].to[1]], [0.0, 0.0]) < 1e-9);
        // Fanuc integer P500 → 0.5 s; decimal P0.5 → 0.5 s.
        assert!((m[3].cycle.unwrap().dwell - 0.5).abs() < 1e-9);
        assert!((m[4].cycle.unwrap().dwell - 0.5).abs() < 1e-9);

        // Explicit dwell_ms option overrides heuristic in both directions.
        let sec = parse_with(
            "G21 G90\nG0 X0 Y0 Z10\nG98 G82 X5 Y5 Z-5 R2 P100 F80\n",
            ParseOptions {
                dwell_ms: Some(false),
            },
        )
        .unwrap();
        assert!((sec.segments[0].moves[1].cycle.unwrap().dwell - 100.0).abs() < 1e-9);
        let ms = parse_with(
            "G21 G90\nG0 X0 Y0 Z10\nG98 G82 X5 Y5 Z-5 R2 P10 F80\n",
            ParseOptions {
                dwell_ms: Some(true),
            },
        )
        .unwrap();
        assert!((ms.segments[0].moves[1].cycle.unwrap().dwell - 0.01).abs() < 1e-9);
    }
}
