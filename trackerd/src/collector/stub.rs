use super::{ActiveWindow, ActivityCollector};
use crate::py::PyResult;
#[derive(Default)]
pub struct MockCollector {
    pub window: Option<ActiveWindow>,
    pub idle: Option<u64>,
    pub locked: Option<bool>,
}
impl ActivityCollector for MockCollector {
    fn name(&self) -> &'static str {
        "unsupported"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        Ok(self.window.clone())
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        Ok(self.idle)
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        Ok(self.locked)
    }
}
