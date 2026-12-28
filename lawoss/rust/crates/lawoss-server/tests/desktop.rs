//! Exercise the real child process and inherited desktop pipe.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const LIMIT: Duration = Duration::from_secs(5);

struct Front(Child);

impl Front {
    fn launch() -> Self {
        Self(
            Command::new(env!("CARGO_BIN_EXE_lawoss-server"))
                .args(["--desktop-stdio", "--upstream", "http://127.0.0.1:12345"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        )
    }

    fn wait(&mut self) -> bool {
        let start = Instant::now();
        loop {
            if let Some(exit) = self.0.try_wait().unwrap() {
                return exit.success();
            }
            assert!(start.elapsed() < LIMIT, "front did not exit");
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Front {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn desktop_authenticates_from_private_input_and_exits_when_parent_pipe_closes() {
    let mut front = Front::launch();
    let mut input = front.0.stdin.take().unwrap();
    let output = front.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        BufReader::new(output.take(7)).read_line(&mut line).unwrap();
        let _ = tx.send(line);
    });
    input
        .write_all(b"{\"clientToken\":\"fixture-client\",\"hostToken\":\"fixture-host\"}\n")
        .unwrap();
    let line = rx.recv_timeout(LIMIT).unwrap();
    let port = line.trim().parse::<u16>().unwrap();
    let mut socket = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), LIMIT).unwrap();
    socket.set_read_timeout(Some(LIMIT)).unwrap();
    socket.write_all(b"GET /lawoss/rust/whoami HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer fixture-client\r\nConnection: close\r\n\r\n").unwrap();
    let mut response = String::new();
    socket.take(4096).read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(response.contains("x-lawoss-served-by: rust"));
    drop(input);
    assert!(front.wait());
}

#[test]
fn incomplete_desktop_credentials_are_rejected_before_binding() {
    let mut front = Front::launch();
    let mut input = front.0.stdin.take().unwrap();
    input.write_all(b"{\"clientToken\":\"fixture\"}\n").unwrap();
    drop(input);
    assert!(!front.wait());
    let mut output = Vec::new();
    front
        .0
        .stdout
        .take()
        .unwrap()
        .read_to_end(&mut output)
        .unwrap();
    assert!(output.is_empty());
}
