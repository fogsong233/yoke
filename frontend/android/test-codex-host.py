"""Run on Linux with Python 3 and qemu-user. No credentials or device required."""
import http.server
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import zipfile


class Probe(http.server.BaseHTTPRequestHandler):
    def mcp(self, request):
        method = request["method"]
        if "id" not in request:
            self.send_response(202)
            self.end_headers()
            return
        if method == "initialize":
            result = dict(protocolVersion=request["params"]["protocolVersion"], capabilities={"tools": {}},
                          serverInfo=dict(name="android", version="1"))
        elif method == "tools/list":
            result = dict(tools=[
                dict(name="android_shell", description="android_shell", inputSchema={"type": "object"}),
                dict(name="android_snapshot", description="android_snapshot", inputSchema={
                    "type": "object", "properties": {"intent": {"type": "string"}}, "required": ["intent"],
                }),
            ])
        elif method == "tools/call":
            name = request["params"]["name"]
            self.server.calls.append(name)
            if name == "android_shell":
                # Fixed interpreter probe only. Never execute data from a request.
                value = subprocess.check_output([sys.executable, "-I", "-c", "print(61873 * 13)"], text=True)
            else:
                assert request["params"]["arguments"]["intent"] == "Inspect the test screen"
                value = "snapshot-fixture"
            result = dict(content=[dict(type="text", text=value)])
        else:
            result = {}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(dict(jsonrpc="2.0", id=request["id"], result=result)).encode())

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/mcp":
            return self.mcp(request)
        if self.path != "/v1/responses":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def emit(kind, **fields):
            data = json.dumps(dict(type=kind, **fields))
            self.wfile.write(f"event: {kind}\ndata: {data}\n\n".encode())

        emit("response.created", response={"id": "resp"})
        if self.server.output is None:
            self.server.output = ""
            item = dict(type="custom_tool_call", id="ct1", call_id="call1", name="exec",
                        input="text(await tools.mcp__android__android_shell({}));"
                              'text(await tools.mcp__android__android_snapshot({intent:"Inspect the test screen"}))')
        else:
            self.server.output = json.dumps([i for i in request["input"] if i.get("type") == "custom_tool_call_output"])
            item = dict(type="message", role="assistant", id="msg", content=[dict(type="output_text", text="done")])
        emit("response.output_item.done", item=item, output_index=0)
        emit("response.completed", response=dict(id="resp", status="completed", output=[item],
                                                usage=dict(input_tokens=1, output_tokens=1, total_tokens=2)))


def run(root, api):
    host = "libcodexmode_host.so"
    with zipfile.ZipFile(sys.argv[1]) as apk:
        for name in ("libcodex.so", host):
            with apk.open("lib/arm64-v8a/" + name) as src, (root / name).open("wb") as dst:
                shutil.copyfileobj(src, dst)
    (root / host).chmod(0o700)
    (root / "libcodex.so").chmod(0o700)
    direct = False
    try:
        direct = subprocess.run(
            [root / "libcodex.so", "--version"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
        ).returncode == 0
    except OSError:
        direct = False
    host_err = root / "host.stderr"
    if direct:
        prefix = []
    else:
        qemu = shutil.which("qemu-aarch64-static") or shutil.which("qemu-aarch64")
        if not qemu:
            raise SystemExit("qemu-user required")
        # QEMU user-mode needs a trampoline for child execve on hosts without binfmt_misc.
        (root / host).rename(root / "host.arm64")
        (root / host).write_text(
            f'#!/bin/sh\nexec {shlex.quote(qemu)} {shlex.quote(str(root / "host.arm64"))} "$@" 2>>{shlex.quote(str(host_err))}\n'
        )
        (root / host).chmod(0o700)
        prefix = [qemu]
    (root / "tmp").mkdir()
    url = f"http://127.0.0.1:{api.server_port}"
    api.calls = []
    api.output = None
    threading.Thread(target=api.serve_forever, daemon=True).start()
    env = dict(HOME=str(root), CODEX_HOME=str(root), TMPDIR=str(root / "tmp"), PATH="/usr/bin:/bin",
               HTTPS_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1,localhost", TOKIO_WORKER_THREADS="2")
    settings = ['model_provider="mock"',
                f'model_providers.mock={{name="Mock",base_url="{url}/v1",wire_api="responses",supports_websockets=false}}',
                f'mcp_servers.android.url="{url}/mcp"', 'mcp_servers.android.required=true',
                'mcp_servers.android.default_tools_approval_mode="approve"', 'approval_policy="never"',
                'features.code_mode=false', 'features.code_mode_only=true']
    cmd = prefix + [root / "libcodex.so", "exec", "--skip-git-repo-check", "--ephemeral",
                    "--disable", "shell_tool", "--disable", "unified_exec", "-m", "gpt-5.4"]
    for setting in settings:
        cmd.extend(["-c", setting])
    subprocess.run(cmd + ["test"], env=env, cwd=root, timeout=100, stdin=subprocess.DEVNULL, check=True)
    if (api.calls != ["android_shell", "android_snapshot"] or not api.output
            or "804349" not in api.output or "snapshot-fixture" not in api.output):
        diag = host_err.read_text(errors="replace")[:700] if host_err.exists() else ""
        raise SystemExit(f"Tool execution failed: {api.calls} {str(api.output)[:700]} host_stderr={diag!r}")
    print("APK ARM64 Codex -> Code Mode host -> MCP: Python result and snapshot fixture received")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Probe) as server:
        run(Path(directory), server)
