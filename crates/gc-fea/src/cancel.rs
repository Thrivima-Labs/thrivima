//! Stopping a run nobody is waiting for: the caller installs a flag for the
//! thread the analysis runs on, and the mesher and solver look at it wherever
//! they look at the deadline (both only do so on the calling thread). A
//! thread-local keeps every signature between here and the solver as it is.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

thread_local! {
    static FLAG: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

struct Restore(Option<Arc<AtomicBool>>);
impl Drop for Restore {
    fn drop(&mut self) {
        FLAG.with(|f| *f.borrow_mut() = self.0.take());
    }
}

/// Run `work` so that setting `flag` stops it with `FeaError::Cancelled`.
pub fn scope<T>(flag: Arc<AtomicBool>, work: impl FnOnce() -> T) -> T {
    let _restore = Restore(FLAG.with(|f| f.borrow_mut().replace(flag)));
    work()
}

pub fn cancelled() -> bool {
    FLAG.with(|f| {
        f.borrow()
            .as_ref()
            .is_some_and(|x| x.load(Ordering::Relaxed))
    })
}
