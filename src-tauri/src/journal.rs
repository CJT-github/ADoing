//! Process-wide lifecycle diagnostics, independent of project chat and command output.
use anyhow::{ensure, Result};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::Mutex,
};

pub struct Journal {
    dir: PathBuf,
    fault: Mutex<bool>,
    limit: u64,
}
impl Journal {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            fault: Mutex::new(false),
            limit: 10 * 1024 * 1024,
        }
    }
    fn file(&self, i: usize) -> PathBuf {
        self.dir.join(format!("service.{i}.log"))
    }
    fn append(&self, msg: &str) -> Result<()> {
        fs::create_dir_all(&self.dir)?;
        let path = self.file(0);
        if path.try_exists()? && path.metadata()?.len() + msg.len() as u64 > self.limit {
            for i in (0..4).rev() {
                let from = self.file(i);
                if from.try_exists()? {
                    fs::rename(from, self.file(i + 1))?
                }
            }
        }
        let mut f = OpenOptions::new().create(true).append(true).open(path)?;
        f.write_all(msg.as_bytes())?;
        Ok(())
    }
    pub fn event(&self, action: &str, ok: bool, ms: u128) {
        let mut failed = self.fault.lock().unwrap();
        let msg = format!(
            "{} {} {} {}ms\n",
            crate::now(),
            if ok { "INFO" } else { "ERROR" },
            action,
            ms
        );
        if self.append(&msg).is_err() {
            *failed = true
        }
        #[cfg(not(feature = "desktop"))]
        eprint!("{msg}");
    }
    pub fn read(&self, full: bool) -> Result<String> {
        let failed = self.fault.lock().unwrap();
        ensure!(!*failed, "服务日志写入异常，本次记录可能不完整");
        let mut remaining = if full { 5 * self.limit } else { 128 * 1024 };
        let mut parts = Vec::new();
        for i in 0..5 {
            let path = self.file(i);
            if !path.try_exists()? {
                break;
            }
            let mut file = File::open(path)?;
            let len = file.metadata()?.len();
            let take = len.min(remaining);
            file.seek(SeekFrom::Start(len - take))?;
            let mut part = Vec::new();
            file.take(take).read_to_end(&mut part)?;
            parts.push(part);
            remaining -= take;
            if remaining == 0 {
                break;
            }
        }
        parts.reverse();
        Ok(String::from_utf8_lossy(&parts.concat()).into_owned())
    }
}

#[cfg(test)]
#[test]
fn rotation_and_tail_are_bounded() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut j = Journal::new(dir.path().to_owned());
    j.limit = 64000;
    for i in 0..7 {
        j.append(&format!("{i}{}\n", "a".repeat(63000)))?;
    }
    let all = j.read(true)?;
    assert!(all.starts_with('2') && all.contains("6aa"));
    assert_eq!(j.read(false)?, all[all.len() - 131072..]);
    assert_eq!(fs::read_dir(dir.path())?.count(), 5);
    Ok(())
}
