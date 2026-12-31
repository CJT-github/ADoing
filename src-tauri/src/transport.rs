//! Keep the existing streaming parser, with cancellation while waiting for headers or body bytes.
use crate::process::Cancel;
use std::{
    future::Future,
    io::{self, Read},
    sync::atomic::Ordering,
    time::Duration,
};
use tokio::runtime::Runtime;

pub struct Transport<'a> {
    runtime: Runtime,
    stop: &'a Cancel,
}
impl<'a> Transport<'a> {
    pub fn new(stop: &'a Cancel) -> io::Result<Self> {
        Ok(Self {
            runtime: tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?,
            stop,
        })
    }
    pub fn wait<F: Future>(&self, future: F) -> io::Result<F::Output> {
        self.runtime.block_on(async {
            let mut future = std::pin::pin!(future);
            loop {
                if self.stop.load(Ordering::Relaxed) {
                    return Err(io::Error::other("运行已停止"));
                }
                if let Ok(value) =
                    tokio::time::timeout(Duration::from_millis(60), future.as_mut()).await
                {
                    return Ok(value);
                }
            }
        })
    }
    pub fn reader(&self, response: reqwest::Response) -> impl Read + '_ {
        Body {
            transport: self,
            response,
            remaining: Default::default(),
        }
    }
}
struct Body<'a> {
    transport: &'a Transport<'a>,
    response: reqwest::Response,
    remaining: hyper::body::Bytes,
}
impl Read for Body<'_> {
    fn read(&mut self, dest: &mut [u8]) -> io::Result<usize> {
        if dest.is_empty() {
            return Ok(0);
        }
        while self.remaining.is_empty() {
            match self
                .transport
                .wait(self.response.chunk())?
                .map_err(|_| io::Error::other("模型连接已中断"))?
            {
                Some(bytes) => self.remaining = bytes,
                None => return Ok(0),
            }
        }
        let n = self.remaining.len().min(dest.len());
        dest[..n].copy_from_slice(&self.remaining.split_to(n));
        Ok(n)
    }
}
