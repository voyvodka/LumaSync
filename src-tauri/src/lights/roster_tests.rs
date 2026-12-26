use super::super::host::{Air, Facts};
use super::super::list::snapshot;
use super::super::run_tests::two_strips;
use super::super::search::BrandsHandle;
use super::*;
use crate::commands::lighting_mode::Rig;
use crate::test_wait::wait_until;
use ::lights::driver::{Met, Pace};
use ::lights::life::Want;
use ::lights::shape::Shape;
use std::sync::atomic::AtomicUsize;
use tauri::async_runtime::block_on;

const ME: &str = "000102030405060708090a0b0c0d0e0f";

/// Threads that stand still.
struct Fake {
    started: Mutex<Vec<(LightSpec, Arc<Hosted>)>>,
    ended: Mutex<Vec<String>>,
    /// What each light was wanted to be when the app let go of it.
    left: Mutex<Vec<(String, Option<Want>)>>,
    /// Asked before there was a light of it.
    asked: Mutex<Vec<LightSpec>>,
    says: Mutex<Outcome<Looked>>,
    parts: Mutex<Vec<Part>>,
    /// What a press on a light's button comes to, and how often a pairing was stopped.
    gives: Mutex<Outcome<Secret>>,
    stops: AtomicUsize,
    /// Nobody presses one while this is held.
    press: Mutex<()>,
    /// No light says how it is while this is held.
    holds: Mutex<()>,
}

impl Default for Fake {
    fn default() -> Self {
        Self {
            started: Mutex::default(),
            ended: Mutex::default(),
            left: Mutex::default(),
            asked: Mutex::default(),
            says: Mutex::new(Ok(Looked::default())),
            parts: Mutex::default(),
            gives: Mutex::new(Err(Trouble::Silent)),
            stops: AtomicUsize::default(),
            press: Mutex::default(),
            holds: Mutex::default(),
        }
    }
}

impl Threads for Arc<Fake> {
    fn starts(&self, light: LightSpec) -> Option<Arc<Hosted>> {
        let hosted = Arc::<Hosted>::default();
        let started = (light, Arc::clone(&hosted));
        self.started.lock().unwrap().push(started);
        Some(hosted)
    }

    fn ends(&self, id: &str) {
        self.ended.lock().unwrap().push(id.to_string());
    }

    fn quits(&self, _: Duration) {
        let started = self.started.lock().unwrap();
        let word = |light: &Hosted| light.wished().map(|wish| wish.want);
        let lights = started.iter();
        let lights = lights.map(|(spec, light)| (spec.id.clone(), word(light)));
        self.left.lock().unwrap().extend(lights);
    }

    fn looks_at(&self, light: LightSpec) -> Outcome<Looked> {
        self.asked.lock().unwrap().push(light);
        drop(self.holds.lock().unwrap());
        self.says.lock().unwrap().clone()
    }

    fn parts_of(&self, light: LightSpec) -> Outcome<Vec<Part>> {
        self.asked.lock().unwrap().push(light);
        Ok(self.parts.lock().unwrap().clone())
    }

    fn begins_pairing(&self) -> u64 {
        0
    }

    fn pairs_with(&self, light: LightSpec, _: u64) -> Outcome<Secret> {
        self.asked.lock().unwrap().push(light);
        drop(self.press.lock().unwrap());
        self.gives.lock().unwrap().clone()
    }

    fn stops_pairing(&self) {
        self.stops.fetch_add(1, Ordering::SeqCst);
    }
}

impl Fake {
    fn last(&self, id: &str) -> (LightSpec, Arc<Hosted>) {
        let started = self.started.lock().unwrap();
        let mut of = started.iter().rev().filter(|(spec, _)| spec.id == id);
        of.next().cloned().expect("it was started")
    }
}

/// Two strips, and these brand lights at the launch. All that is offered is `offered`.
fn rig(offered: &[&'static str], rows: Value) -> (Rig, Arc<Fake>) {
    let fake = Arc::<Fake>::default();
    (rig_over(offered, rows, Box::new(Arc::clone(&fake))), fake)
}

fn rig_over(offered: &[&'static str], rows: Value, threads: Box<dyn Threads>) -> Rig {
    let (rig, _ports) = two_strips();
    rig.app.manage(LightsState::default());
    rig.app.manage(BrandsHandle {
        offered: offered.to_vec(),
        air: Arc::<Air>::default(),
        networks: Vec::new(),
    });
    rig.seed(json!({ "lights": { "took": [], "me": ME, "rows": rows } }));
    begin(&rig.handle(), threads, &Journal::at(nowhere("journal")));
    rig
}

#[path = "brand_adding_tests.rs"]
mod adding;
#[path = "brand_pairing_tests.rs"]
mod pairing;

/// A file no other test has.
fn nowhere(name: &str) -> std::path::PathBuf {
    let unique = format!("lumasync-roster-{name}-{}.json", uuid::Uuid::new_v4());
    std::env::temp_dir().join(unique)
}
