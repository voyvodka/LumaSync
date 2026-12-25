//! The word for a colour, as the frontend gives it (`colourName` in
//! `src/features/scenes/model/colourName.ts`): the menu names Solid's colour with no page to ask.
//! `colourName.parity.json` holds the two to the same names.

/// Where each hue name starts, in degrees; red wraps past 345°.
const HUES: [(f64, &str); 14] = [
    (0.0, "red"),
    (15.0, "orange"),
    (38.0, "amber"),
    (50.0, "yellow"),
    (68.0, "lime"),
    (90.0, "green"),
    (150.0, "teal"),
    (175.0, "cyan"),
    (200.0, "blue"),
    (235.0, "indigo"),
    (260.0, "purple"),
    (290.0, "magenta"),
    (320.0, "pink"),
    (345.0, "red"),
];

/// A `ColourName` of `src/shared/contracts/scenes.ts`.
pub(super) fn colour_name(r: u8, g: u8, b: u8) -> &'static str {
    let [r, g, b] = [r, g, b].map(|channel| f64::from(channel) / 255.0);
    let max = r.max(g).max(b);
    let chroma = max - r.min(g).min(b);
    if max == 0.0 || chroma / max < 0.18 {
        return if max > 0.75 { "white" } else { "grey" };
    }
    let sixths = if max == r {
        ((g - b) / chroma) % 6.0
    } else if max == g {
        (b - r) / chroma + 2.0
    } else {
        (r - g) / chroma + 4.0
    };
    let hue = (sixths * 60.0 + 360.0) % 360.0;
    let name = HUES
        .iter()
        .rev()
        .find(|(start, _)| hue >= *start)
        .map_or("red", |(_, name)| name);
    // A deep cyan is what people call teal.
    if name == "cyan" && max < 0.65 {
        "teal"
    } else {
        name
    }
}

#[cfg(test)]
mod tests {
    use super::colour_name;

    #[test]
    fn a_colour_has_the_name_the_frontend_gives_it() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/features/scenes/model/__tests__/fixtures/colourName.parity.json"
        ))
        .expect("fixture parses");
        let mut seen = 0;
        for (name, colours) in fixture["names"].as_object().expect("names") {
            for hex in colours.as_str().expect("hex colours").split(' ') {
                let byte = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).unwrap();
                assert_eq!(colour_name(byte(0), byte(2), byte(4)), name, "#{hex}");
                seen += 1;
            }
        }
        assert_eq!(seen, 216);
    }
}
