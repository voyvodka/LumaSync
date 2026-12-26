//! The lights with a thread of their own, as far as the transaction asks for them. No brand is lit yet, so
//! there is none. docs/architecture/lighting-transaction.md, "A mode can run with no output named".

#[cfg(test)]
use std::sync::Mutex;

#[derive(Default)]
pub(crate) struct Driven {
    /// Each by its id, and whether it is on.
    #[cfg(test)]
    lights: Mutex<Vec<(String, bool)>>,
}

impl Driven {
    /// One is switched on, so a mode has something to run on whatever its targets say.
    pub(crate) fn any_on(&self) -> bool {
        self.lights().iter().any(|(_, on)| *on)
    }

    pub(crate) fn has(&self, id: &str) -> bool {
        self.lights().iter().any(|(light, _)| light == id)
    }

    /// One of `ids` is switched on.
    pub(crate) fn any_on_of(&self, ids: &[String]) -> bool {
        let lights = self.lights();
        lights.iter().any(|(light, on)| *on && ids.contains(light))
    }

    #[cfg(not(test))]
    fn lights(&self) -> Vec<(String, bool)> {
        Vec::new()
    }

    #[cfg(test)]
    fn lights(&self) -> Vec<(String, bool)> {
        self.lights.lock().unwrap().clone()
    }

    /// The light `id` is there from here on, switched `on` or off.
    #[cfg(test)]
    pub(crate) fn put_for_tests(&self, id: &str, on: bool) {
        let mut lights = self.lights.lock().unwrap();
        lights.retain(|(light, _)| light != id);
        lights.push((id.to_string(), on));
    }
}
