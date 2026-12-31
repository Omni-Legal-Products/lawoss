"""Own a disposable Bun server and Rust process for the live parity checks."""

import json
import os
import re
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request
from contextlib import contextmanager, ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RUST = ROOT / "lawoss/rust"


def wait_for_line(child, log, pattern):
    deadline = time.monotonic() + float(os.environ.get("LAWOSS_PARITY_START_TIMEOUT", "60"))
    while time.monotonic() < deadline and child.poll() is None:
        match = re.search(pattern, log.read_text(encoding="utf-8"))
        if match:
            return int(match.group(1))
        time.sleep(0.1)
    raise RuntimeError(f"{child.args[0]} failed to start (exit {child.poll()})")


@contextmanager
def process(args, directory, env, log, *, pipe=False, shutdown_timeout=10):
    with log.open("wb") as output:
        child = subprocess.Popen(args, cwd=directory, env=env, stdout=output,
                                 stdin=subprocess.PIPE if pipe else subprocess.DEVNULL)
        try:
            yield child
        finally:
            if pipe:
                child.stdin.close()
            elif child.poll() is None:
                child.send_signal(signal.SIGINT)
            try:
                status = child.wait(timeout=shutdown_timeout)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise
            if status != 0:
                raise RuntimeError(f"{args[0]} failed on shutdown (exit {status})")


@contextmanager
def servers(*, auth_probe=False, extra_env=None, config_extra=None):
    subprocess.run(["cargo", "build", "--locked", "-q", "-p", "lawoss-server"], cwd=RUST, check=True)
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        home = Path(tmp)
        workspace = home.resolve() / "workspace"
        workspace.mkdir()
        env = {"HOME": tmp, "XDG_CONFIG_HOME": str(home / ".config"),
               "XDG_DATA_HOME": str(home / ".local/share"), "PATH": os.environ["PATH"],
               "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1",
               "NO_PROXY": "127.0.0.1,localhost", **(extra_env or {})}
        token, host = "tok-e2e", "host-e2e"
        cors = "app://lawoss,https://allowed.example" if auth_probe else "*"
        node_log = home / "node.log"
        config = home / "server.json"
        file_config = {"workspaces": [{
            "id": "synthetic", "name": "Synthetic", "path": str(workspace),
            "workspaceType": "local", "appFiles": "outside", "appFilesStorageKey": "rust-parity",
        }]}
        if config_extra:
            # Callable so tests can place folders under the disposable home.
            file_config = config_extra(home.resolve(), file_config)
        config.write_text(json.dumps(file_config), encoding="utf-8")
        # Node drains the real server's accepted background work. Hold its directory until exit.
        node = stack.enter_context(process(
            ["bun", "--no-install", "--no-env-file", "src/cli.ts", "--port", "0", "--host", "127.0.0.1",
             "--token", token, "--host-token", host, "--cors", cors, "--config", str(config),
             "--approval", "auto", "--no-log-requests"], ROOT / "apps/server", env, node_log, shutdown_timeout=60))
        node_port = wait_for_line(node, node_log, r"LegalWork server listening on http://127\.0\.0\.1:(\d+)")
        upstream = f"http://127.0.0.1:{node_port}"
        rust_log = home / "rust.log"
        args = [str(RUST / "target/debug/lawoss-server"), "--upstream", upstream]
        if auth_probe:
            # Only the test CLI supports the decision probe and restricted CORS.
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            args += ["--listen", f"127.0.0.1:{port}", "--token", token, "--host-token", host, "--cors", cors,
                     "--config", str(config)]
            front = stack.enter_context(process(args, RUST, {**env, "LAWOSS_RUST_AUTH_PROBE": "1"}, rust_log))
        else:
            front = stack.enter_context(process(args + ["--desktop-stdio"], RUST, env, rust_log, pipe=True))
            front.stdin.write((json.dumps({"clientToken": token, "hostToken": host, "configPath": str(config)}) + "\n").encode())
            front.stdin.flush()
            port = wait_for_line(front, rust_log, r"^(\d+)\n")
        for _ in range(100):
            if front.poll() is not None:
                raise RuntimeError(f"Rust front exited before readiness (exit {front.returncode})")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/lawoss/rust/health", timeout=1) as response:
                    health = json.load(response)
                    if health.get("server") != "lawoss-server" or health["upstream"].rstrip("/") != upstream:
                        raise RuntimeError("Rust front reported a different upstream")
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Rust front readiness timed out")
        yield node_port, port
