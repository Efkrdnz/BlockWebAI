//! The line to one Blockbench page: questions by number, answers by the same number.
use crate::{app::App, session::Session, util::Answer};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::{collections::HashMap, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering::Relaxed}}, time::Duration};
use tokio::{sync::{Notify, mpsc, oneshot}, time::timeout};

pub struct Frame {
    out: mpsc::UnboundedSender<String>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    next: AtomicU64,
    end: Notify,
}
impl Frame {
    pub fn send(&self, message: Value) {
        let _ = self.out.send(message.to_string());
    }
    pub async fn ask(&self, mut question: Value, patience: Duration) -> Answer {
        let id = self.next.fetch_add(1, Relaxed);
        let (answer, waiting) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, answer);
        question["id"] = id.into();
        self.send(question);
        let result = timeout(patience, waiting).await;
        self.waiting.lock().unwrap().remove(&id);
        match result {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err("The connection to Blockbench was lost.".into()),
            Err(_) => Err("Blockbench did not answer in time.".into()),
        }
    }
    pub fn close(&self) {
        self.waiting.lock().unwrap().clear();
        self.end.notify_one();
    }
}

pub async fn serve(app: Arc<App>, socket: WebSocket, key: String) {
    let session = app.sessions.lock().unwrap().values().find(|session| session.hosting(&key)).cloned();
    let Some(session) = session else { return };
    let (mut to, mut from) = socket.split();
    let (out, mut outgoing) = mpsc::unbounded_channel::<String>();
    let frame = Arc::new(Frame { out, waiting: Mutex::default(), next: AtomicU64::new(1), end: Notify::new() });
    let writer = tokio::spawn(async move {
        while let Some(text) = outgoing.recv().await {
            if to.send(Message::Text(text.into())).await.is_err() { break }
        }
        let _ = to.close().await;
    });
    let arrival = tokio::spawn({
        let (session, frame): (Arc<Session>, _) = (session.clone(), frame.clone());
        async move {
            if let Err(problem) = session.arrived(&key, &frame).await { eprintln!("[blockbench {}] {problem}", session.slot) }
        }
    });
    // One after another, in the order it happened. Not in the loop below, which has to bring the answers it waits for.
    let (news, mut heard) = mpsc::unbounded_channel::<(String, Value)>();
    let listener = tokio::spawn({
        let session = session.clone();
        async move { while let Some((event, data)) = heard.recv().await { session.heard(&event, data).await } }
    });
    loop {
        let message = tokio::select! {
            message = from.next() => message,
            () = frame.end.notified() => break,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            _ => continue,
        };
        let Ok(mut message) = serde_json::from_str::<Value>(&text) else { continue };
        if let Some(id) = message["id"].as_u64() {
            let Some(waiting) = frame.waiting.lock().unwrap().remove(&id) else { continue };
            let _ = waiting.send(match message["error"].as_str() {
                Some(problem) => Err(problem.into()),
                None => Ok(message["value"].take()),
            });
        } else if let Some(event) = message["event"].as_str() {
            let event = event.to_string();
            let _ = news.send((event, message["data"].take()));
        }
    }
    arrival.abort();
    listener.abort();
    session.lost(Some(&frame));
    frame.waiting.lock().unwrap().clear();
    writer.abort();
}
