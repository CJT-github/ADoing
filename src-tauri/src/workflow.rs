//! A job holds one slot across phases. Queued work never reserves a slot while paused.
use crate::{
    field,
    process::{self, Cancel},
    V,
};
use anyhow::{ensure, Result};
use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
    time::Duration,
};

#[derive(Default)]
pub struct Scheduler {
    state: Mutex<(usize, VecDeque<String>)>,
    wake: Condvar,
}
pub struct Permit<'a>(&'a Scheduler);
impl Drop for Permit<'_> {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().0 -= 1;
        self.0.wake.notify_all();
    }
}
impl Scheduler {
    pub fn enqueue(&self, key: &str) {
        self.state.lock().unwrap().1.push_back(key.to_string());
    }
    #[cfg(test)]
    pub fn waiting(&self) -> Vec<String> {
        self.state.lock().unwrap().1.iter().cloned().collect()
    }
    pub fn enter(&self, key: &str, stop: &Cancel) -> Result<Permit<'_>> {
        let mut q = self.state.lock().unwrap();
        loop {
            if let Err(err) = process::alive(stop) {
                q.1.retain(|item| item != key);
                self.wake.notify_all();
                return Err(err);
            }
            if q.0 < 4 && q.1.front().is_some_and(|x| x == key) {
                q.1.pop_front();
                q.0 += 1;
                self.wake.notify_all();
                return Ok(Permit(self));
            }
            q = self
                .wake
                .wait_timeout(q, Duration::from_millis(120))
                .unwrap()
                .0;
        }
    }
}

// Resume only from a recorded phase. Publication is never replayed implicitly.
pub fn phases<'a>(op: &'a str, t: &V) -> Vec<&'a str> {
    let mut list = Vec::new();
    if op == "ship" {
        list.extend([
            "build",
            "submit",
            "check",
            "review",
            "isolate",
            "integrate",
            "recheck",
        ]);
    } else if matches!(op, "pipeline" | "repair") {
        list.extend(["build", "submit"]);
        if !field(t, "command").is_empty() {
            list.push("check")
        }
        list.push("review");
    } else if op == "deliver" {
        list.extend(["check", "review"]);
        if t["browserRequired"] == true {
            list.push("browser")
        }
        list.extend(["isolate", "integrate", "recheck"]);
    } else {
        list.push(op)
    }
    list
}

pub fn validate_resume(t: &V) -> Result<()> {
    ensure!(
        t["paused"] == true && t["job"].is_object(),
        "没有暂停的执行"
    );
    let phase = field(t, "next");
    let op = field(&t["job"], "op");
    ensure!(phases(op, t).contains(&phase), "执行阶段已变化");
    ensure!(
        (op != "deliver" && op != "ship")
            || phase == "recheck"
            || (op == "ship" && phase == "build" && t["question"].is_string()),
        "自动交付需重新核对候选版本并授权"
    );
    ensure!(
        match phase {
            "plan" => t["stage"] == "draft",
            "chat" => true,
            "submit" | "build" => t["stage"] == "work",
            "check" | "review" | "browser" => t["stage"] == "review",
            "recheck" => t["stage"] == "done",
            _ => false,
        },
        "任务与执行阶段不符"
    );
    Ok(())
}

#[derive(Debug)]
pub struct Decision(pub String);
impl std::fmt::Display for Decision {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "等待确认 · {}", self.0)
    }
}
impl std::error::Error for Decision {}
