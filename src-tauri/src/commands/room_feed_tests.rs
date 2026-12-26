//! What the room is told of a run, over the real transaction, and every way its feed ends.

use super::*;
use serde_json::Value;
use tauri::ipc::InvokeResponseBody;
#[derive(Clone, Default)]
struct Page(Arc<Mutex<Vec<Vec<u8>>>>);

impl Page {
    fn channel(&self) -> Channel {
        let frames = Arc::clone(&self.0);
        Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                frames.lock().unwrap().push(bytes);
            }
            Ok(())
        })
    }

    fn frames(&self) -> Vec<Vec<u8>> {
        self.0.lock().unwrap().clone()
    }
}

#[test]
fn the_wire_matches_the_shared_golden_fixture() {
    #[derive(serde::Deserialize)]
    struct Golden {
        layout: Value,
        seq: u32,
        leds: Vec<[u8; 3]>,
        lamps: Vec<[u8; 3]>,
        hex: String,
    }
    let golden: Golden = serde_json::from_str(include_str!(
        "../../../src/features/room-view/__tests__/roomLightsFrame.golden.json"
    ))
    .expect("the golden file parses");
    let sent = RoomLightsLayout {
        layout_revision: 3,
        strips: vec![
            RoomLightsStrip {
                id: Some("desk".into()),
                leds: 2,
            },
            RoomLightsStrip { id: None, leds: 1 },
        ],
        lamps: vec![4],
    };
    assert_eq!(serde_json::to_value(sent).unwrap(), golden.layout);

    let page = Page::default();
    let mut stream = FrameStream::new(page.channel());
    assert_eq!(
        stream.send(3, false, &golden.leds, &golden.lamps),
        Sent::Frame(golden.seq)
    );
    let hex: String = page.frames()[0]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(hex, golden.hex);
}
