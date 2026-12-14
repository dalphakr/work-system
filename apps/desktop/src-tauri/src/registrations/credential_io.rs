// A synchronous macOS credential call can outlive its caller. Never run a second
// operation past an outstanding write, or queue a write to start after timeout.
use std::{
    sync::{mpsc, Arc, Condvar, Mutex, OnceLock},
    time::{Duration, Instant},
};

pub const UNAVAILABLE: &str = "The macOS keychain did not respond. Try again.";

type Task = Box<dyn FnOnce() + Send>;

struct Worker {
    submit: mpsc::Sender<Task>,
    active: Arc<(Mutex<Option<Instant>>, Condvar)>,
}

impl Worker {
    fn start() -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<Task>();
        std::thread::Builder::new()
            .name("workspace-credentials".into())
            .spawn(move || {
                for task in rx {
                    task();
                }
            })
            .map_err(|_| UNAVAILABLE)?;
        Ok(Self {
            submit: tx,
            active: Arc::default(),
        })
    }

    fn run<T: Send + 'static>(
        &self,
        limit: Duration,
        operation: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let deadline = Instant::now() + limit;
        let (active, idle) = &*self.active;
        let mut current = active.lock().map_err(|_| UNAVAILABLE)?;
        while let Some(until) = *current {
            // A slow call cannot extend the next caller's deadline. If a prior
            // write is overdue, fail closed until we know that it has returned.
            let remaining = deadline
                .min(until)
                .checked_duration_since(Instant::now())
                .ok_or(UNAVAILABLE)?;
            current = idle
                .wait_timeout(current, remaining)
                .map_err(|_| UNAVAILABLE)?
                .0;
        }
        *current = Some(deadline);
        drop(current);
        let state = self.active.clone();
        let (tx, rx) = mpsc::channel();
        self.submit
            .send(Box::new(move || {
                let result = if Instant::now() < deadline {
                    operation()
                } else {
                    Err(UNAVAILABLE.into())
                };
                let (active, idle) = &*state;
                *active.lock().unwrap() = None;
                idle.notify_all();
                // A timeout drops the receiver. Late results never reach another caller.
                if Instant::now() < deadline {
                    let _ = tx.send(result);
                }
            }))
            .map_err(|_| UNAVAILABLE)?;
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| UNAVAILABLE)?
    }
}

pub fn run<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    static WORKER: OnceLock<Result<Worker, String>> = OnceLock::new();
    let worker = WORKER
        .get_or_init(Worker::start)
        .as_ref()
        .map_err(Clone::clone)?;
    worker.run(Duration::from_secs(5), operation)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overdue_write_cannot_acknowledge_or_overtake_a_new_account() {
        let worker = Worker::start().unwrap();
        let (entered, started) = mpsc::channel();
        let (release, blocked) = mpsc::channel();
        let (finished, returned) = mpsc::channel();
        let limit = Duration::from_millis(150);
        let error = worker.run(limit, move || {
            entered.send(()).unwrap();
            blocked.recv_timeout(Duration::from_secs(3)).unwrap();
            finished.send(()).unwrap();
            Ok("old")
        });
        assert!(started.try_recv().is_ok());
        assert_eq!(error.unwrap_err(), UNAVAILABLE);
        let rejected = worker.run(Duration::from_secs(1), || -> Result<(), String> {
            panic!("must not submit while the previous write is live")
        });
        assert!(rejected.is_err());
        release.send(()).unwrap();
        returned.recv_timeout(Duration::from_secs(1)).unwrap();
        let (active, idle) = &*worker.active;
        let (state, _) = idle
            .wait_timeout_while(active.lock().unwrap(), Duration::from_secs(1), |current| {
                current.is_some()
            })
            .unwrap();
        assert!(state.is_none());
        drop(state);
        assert_eq!(worker.run(limit, || Ok("new")).unwrap(), "new");
    }

    #[test]
    fn a_short_waiter_does_not_enqueue_work_behind_a_prompt() {
        let worker = Arc::new(Worker::start().unwrap());
        let prompt = worker.clone();
        let (entered, started) = mpsc::channel();
        let (release, blocked) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            prompt.run(Duration::from_secs(3), move || {
                entered.send(()).unwrap();
                blocked.recv_timeout(Duration::from_secs(2)).unwrap();
                Err::<(), _>("cancelled".to_owned())
            })
        });
        started.recv_timeout(Duration::from_secs(1)).unwrap();
        let response = worker.run(Duration::from_millis(50), || -> Result<(), String> {
            panic!("expired waiter must not write")
        });
        release.send(()).unwrap();
        assert_eq!(handle.join().unwrap().unwrap_err(), "cancelled");
        assert_eq!(response.unwrap_err(), UNAVAILABLE);
        assert!(worker.run(Duration::from_secs(1), || Ok(())).is_ok());
    }
}
