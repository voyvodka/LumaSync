//! TCP carries bytes, a driver reads messages.
use crate::driver::{Framing, Outcome, Trouble};

/// No protocol here comes near it; without a limit a stranger's length would be held in memory.
const MOST: usize = 1 << 20;

/// Cuts what a TCP connection delivers into whole messages.
pub struct Messages {
    framing: Framing,
    held: Vec<u8>,
}

impl Messages {
    pub fn new(framing: Framing) -> Self {
        Self {
            framing,
            held: Vec::new(),
        }
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        self.held.extend_from_slice(bytes);
    }

    /// The next whole message, its head included. After an error the connection is out of step and
    /// has to be closed.
    pub fn cut(&mut self) -> Outcome<Option<Vec<u8>>> {
        let Some(head) = self.held.get(..self.framing.head) else {
            return Ok(None);
        };
        let whole = (self.framing.body)(head)
            .and_then(|body| body.checked_add(self.framing.head))
            .filter(|whole| *whole <= MOST)
            .ok_or(Trouble::Garbled("framing"))?;
        if self.held.len() < whole {
            return Ok(None);
        }
        let rest = self.held.split_off(whole);
        Ok(Some(std::mem::replace(&mut self.held, rest)))
    }
}
