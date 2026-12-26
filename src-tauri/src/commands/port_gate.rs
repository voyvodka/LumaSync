//! One attempt per serial port at a time. An open asserts DTR and resets the board, and a second
//! open of a port being opened fails on the OS lock, which would be recorded against a strip that
//! is fine. docs/architecture/device-output.md ("One attempt per port").

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};

use super::device_connection::SerialConnectionStatus;

/// What an attempt came to.
pub(super) enum Attempted {
    /// The answer of every caller that waited for it.
    Answered(SerialConnectionStatus),
    /// Given up on its caller's own account: whoever waited opens the port for itself.
    Dropped(SerialConnectionStatus),
}

#[derive(Default)]
struct PortGate {
    /// Held for the whole attempt; keeps what the last connect answered.
    last_connect: tokio::sync::Mutex<Option<SerialConnectionStatus>>,
    /// How many connects have finished, so one that waited knows an answer came meanwhile.
    connects: AtomicU64,
}

#[derive(Default)]
pub(super) struct PortGates(Mutex<HashMap<String, Arc<PortGate>>>);

impl PortGates {
    fn of(&self, port: &str) -> Arc<PortGate> {
        let mut gates = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A gate nobody is at has nothing to share: names come over IPC, and must not pile up.
        gates.retain(|_, gate| Arc::strong_count(gate) > 1);
        Arc::clone(gates.entry(port.to_string()).or_default())
    }

    /// Runs `attempt` in `port`'s turn. A caller that waited for another connect gets that one's
    /// answer instead of opening the port again.
    pub(super) async fn connect(
        &self,
        port: &str,
        attempt: impl Future<Output = Attempted>,
    ) -> SerialConnectionStatus {
        let gate = self.of(port);
        let seen = gate.connects.load(Ordering::SeqCst);
        let mut last = gate.last_connect.lock().await;
        if gate.connects.load(Ordering::SeqCst) != seen {
            if let Some(status) = last.as_ref() {
                log::info!("[serial-connect] {port}: joined the attempt already under way");
                return status.clone();
            }
        }
        let status = match attempt.await {
            Attempted::Answered(status) => status,
            Attempted::Dropped(status) => return status,
        };
        gate.connects.fetch_add(1, Ordering::SeqCst);
        *last = Some(status.clone());
        status
    }

    /// Runs `check` in `port`'s turn. Its answer is not a connect's, so nobody shares it.
    pub(super) async fn check<T>(&self, port: &str, check: impl Future<Output = T>) -> T {
        let gate = self.of(port);
        let _turn = gate.last_connect.lock().await;
        check.await
    }
}

/// Who has a port open, or is about to: any number of a strip's opens, or one kit.
#[derive(Clone, Copy)]
enum Opener {
    Strips(usize),
    Kit,
}

/// By the port's name. One table for the process, because the ports are the process's.
static OPENERS: LazyLock<Mutex<HashMap<String, Opener>>> = LazyLock::new(Mutex::default);

fn openers() -> MutexGuard<'static, HashMap<String, Opener>> {
    OPENERS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A port held from before it is opened until it is closed. A strip and a kit are never at one port
/// together: docs/architecture/light-host.md, "Who owns a port".
#[derive(Debug)]
pub(crate) struct PortHold {
    port: String,
}

impl PortHold {
    /// `None` while a kit has the port. A strip's own opens keep each other off by their turn and by
    /// the system's lock, as ever.
    pub(crate) fn for_a_strip(port: &str) -> Option<Self> {
        let mut openers = openers();
        let count = match openers.get(port) {
            None => 1,
            Some(Opener::Strips(count)) => count + 1,
            Some(Opener::Kit) => return None,
        };
        openers.insert(port.to_string(), Opener::Strips(count));
        Some(Self {
            port: port.to_string(),
        })
    }

    /// `None` while anybody has it.
    pub(crate) fn for_a_kit(port: &str) -> Option<Self> {
        let mut openers = openers();
        if openers.contains_key(port) {
            return None;
        }
        openers.insert(port.to_string(), Opener::Kit);
        Some(Self {
            port: port.to_string(),
        })
    }
}

impl Drop for PortHold {
    fn drop(&mut self) {
        let mut openers = openers();
        match openers.get_mut(&self.port) {
            Some(Opener::Strips(count)) if *count > 1 => *count -= 1,
            _ => drop(openers.remove(&self.port)),
        }
    }
}

/// What a strip's open is told while a kit has the port.
pub(crate) const HELD_BY_A_KIT: &str = "Another light of this app has the port.";

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    use tokio::sync::Semaphore;

    use super::super::device_connection::failed_connect_status;
    use super::*;

    struct Port {
        gates: PortGates,
        opened: AtomicUsize,
        /// Each attempt waits for a permit before it answers.
        answer: Semaphore,
    }

    impl Port {
        fn new(permits: usize) -> Arc<Self> {
            Arc::new(Self {
                gates: PortGates::default(),
                opened: AtomicUsize::new(0),
                answer: Semaphore::new(permits),
            })
        }

        /// Opens and answers with which open it was.
        async fn open(&self) -> Attempted {
            let nth = self.opened.fetch_add(1, Ordering::SeqCst) + 1;
            self.answer.acquire().await.unwrap().forget();
            Attempted::Answered(failed_connect_status(
                "P",
                "CONNECT_FAILED",
                &format!("open {nth}"),
                None,
            ))
        }

        async fn connect(self: Arc<Self>, port: &str) -> String {
            let status = self.gates.connect(port, self.open()).await;
            status.status.message
        }
    }

    async fn let_others_run() {
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
    }

    #[test]
    fn a_strip_and_a_kit_are_never_at_one_port() {
        const PORT: &str = "COM-HELD";
        let strip = PortHold::for_a_strip(PORT).unwrap();
        let writer = PortHold::for_a_strip(PORT).unwrap();
        assert!(PortHold::for_a_kit(PORT).is_none());
        drop(strip);
        assert!(PortHold::for_a_kit(PORT).is_none(), "its writer has it");
        drop(writer);
        let kit = PortHold::for_a_kit(PORT).unwrap();
        assert!(PortHold::for_a_strip(PORT).is_none());
        assert!(PortHold::for_a_kit(PORT).is_none(), "one kit alone");
        assert!(PortHold::for_a_strip("COM-ANOTHER").is_some());
        drop(kit);
        assert!(PortHold::for_a_strip(PORT).is_some());
    }

    #[tokio::test]
    async fn two_connects_of_one_port_open_it_once() {
        let port = Port::new(0);
        let first = tokio::spawn(Arc::clone(&port).connect("COM3"));
        let second = tokio::spawn(Arc::clone(&port).connect("COM3"));
        let_others_run().await;
        port.answer.add_permits(2);

        assert_eq!(first.await.unwrap(), "open 1");
        assert_eq!(second.await.unwrap(), "open 1");
        assert_eq!(port.opened.load(Ordering::SeqCst), 1);

        // One made after the answer is an attempt of its own.
        assert_eq!(Arc::clone(&port).connect("COM3").await, "open 2");
    }

    #[tokio::test]
    async fn a_connect_behind_a_health_check_waits_and_opens_for_itself() {
        let port = Port::new(1);
        let checking = Arc::clone(&port);
        let release = Arc::new(Semaphore::new(0));
        let held = Arc::clone(&release);
        let check = tokio::spawn(async move {
            checking
                .gates
                .check("COM3", async { held.acquire().await.unwrap().forget() })
                .await
        });
        let_others_run().await;
        let connect = tokio::spawn(Arc::clone(&port).connect("COM3"));
        let_others_run().await;
        assert_eq!(
            port.opened.load(Ordering::SeqCst),
            0,
            "opened under a check"
        );

        release.add_permits(1);
        check.await.unwrap();
        assert_eq!(connect.await.unwrap(), "open 1");
    }

    #[tokio::test]
    async fn two_ports_do_not_wait_for_each_other() {
        let port = Port::new(0);
        let first = tokio::spawn(Arc::clone(&port).connect("COM3"));
        let second = tokio::spawn(Arc::clone(&port).connect("COM4"));
        let_others_run().await;
        assert_eq!(port.opened.load(Ordering::SeqCst), 2);
        port.answer.add_permits(2);
        first.await.unwrap();
        second.await.unwrap();
    }

    #[tokio::test]
    async fn a_name_nobody_is_at_is_not_kept() {
        let port = Port::new(9);
        for name in ["COM3", "COM4", "COM5"] {
            Arc::clone(&port).connect(name).await;
        }
        assert_eq!(port.gates.0.lock().unwrap().len(), 1);
    }
}
