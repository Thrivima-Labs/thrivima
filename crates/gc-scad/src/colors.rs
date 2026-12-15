//! Colour names (CSS/SVG subset) and `#rgb[a]` / `#rrggbb[aa]` parsing.

const NAMED: &[(&str, [u8; 3])] = &[
    ("black", [0, 0, 0]),
    ("white", [255, 255, 255]),
    ("red", [255, 0, 0]),
    ("green", [0, 128, 0]),
    ("lime", [0, 255, 0]),
    ("blue", [0, 0, 255]),
    ("yellow", [255, 255, 0]),
    ("cyan", [0, 255, 255]),
    ("aqua", [0, 255, 255]),
    ("magenta", [255, 0, 255]),
    ("fuchsia", [255, 0, 255]),
    ("gray", [128, 128, 128]),
    ("grey", [128, 128, 128]),
    ("silver", [192, 192, 192]),
    ("lightgray", [211, 211, 211]),
    ("lightgrey", [211, 211, 211]),
    ("darkgray", [169, 169, 169]),
    ("darkgrey", [169, 169, 169]),
    ("dimgray", [105, 105, 105]),
    ("orange", [255, 165, 0]),
    ("darkorange", [255, 140, 0]),
    ("gold", [255, 215, 0]),
    ("brown", [165, 42, 42]),
    ("maroon", [128, 0, 0]),
    ("olive", [128, 128, 0]),
    ("navy", [0, 0, 128]),
    ("teal", [0, 128, 128]),
    ("purple", [128, 0, 128]),
    ("pink", [255, 192, 203]),
    ("hotpink", [255, 105, 180]),
    ("violet", [238, 130, 238]),
    ("indigo", [75, 0, 130]),
    ("tan", [210, 180, 140]),
    ("khaki", [240, 230, 140]),
    ("beige", [245, 245, 220]),
    ("coral", [255, 127, 80]),
    ("salmon", [250, 128, 114]),
    ("tomato", [255, 99, 71]),
    ("crimson", [220, 20, 60]),
    ("chocolate", [210, 105, 30]),
    ("sienna", [160, 82, 45]),
    ("peru", [205, 133, 63]),
    ("steelblue", [70, 130, 180]),
    ("skyblue", [135, 206, 235]),
    ("lightblue", [173, 216, 230]),
    ("dodgerblue", [30, 144, 255]),
    ("royalblue", [65, 105, 225]),
    ("darkblue", [0, 0, 139]),
    ("darkgreen", [0, 100, 0]),
    ("forestgreen", [34, 139, 34]),
    ("seagreen", [46, 139, 87]),
    ("limegreen", [50, 205, 50]),
    ("lightgreen", [144, 238, 144]),
    ("darkred", [139, 0, 0]),
    ("firebrick", [178, 34, 34]),
    ("slategray", [112, 128, 144]),
    ("slategrey", [112, 128, 144]),
    ("wheat", [245, 222, 179]),
    ("ivory", [255, 255, 240]),
    ("lavender", [230, 230, 250]),
    ("turquoise", [64, 224, 208]),
    ("orchid", [218, 112, 214]),
    ("plum", [221, 160, 221]),
];

pub fn parse_color(s: &str) -> Option<[f64; 4]> {
    let s = s.trim();
    if let Some(hex) = s.strip_prefix('#') {
        let digits: Vec<u8> = hex
            .chars()
            .map(|c| c.to_digit(16).map(|d| d as u8))
            .collect::<Option<_>>()?;
        let ch = |v: u8| v as f64 / 255.0;
        return match digits.len() {
            3 | 4 => {
                let g = |i: usize| ch(digits[i] * 17);
                Some([g(0), g(1), g(2), if digits.len() == 4 { g(3) } else { 1.0 }])
            }
            6 | 8 => {
                let g = |i: usize| ch(digits[2 * i] * 16 + digits[2 * i + 1]);
                Some([g(0), g(1), g(2), if digits.len() == 8 { g(3) } else { 1.0 }])
            }
            _ => None,
        };
    }
    let lower = s.to_ascii_lowercase();
    NAMED.iter().find(|(n, _)| *n == lower).map(|(_, c)| {
        [
            c[0] as f64 / 255.0,
            c[1] as f64 / 255.0,
            c[2] as f64 / 255.0,
            1.0,
        ]
    })
}
