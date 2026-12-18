from __future__ import annotations

import json
import os
import subprocess
import sys


def send(**message: object) -> None:
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def serve() -> None:
    for line in sys.stdin:
        request = json.loads(line)
        method = request["method"]
        if method == "initialize":
            send(id=request["id"], result={"protocolVersion": request["params"]["protocolVersion"], "capabilities": {}})
        elif method == "tools/call":
            rpc_id = request["id"]
            arguments = request["params"]["arguments"]
            if arguments.get("tree"):
                child = subprocess.Popen([sys.executable, "-S", __file__, "child"], stdout=subprocess.PIPE)
                assert child.stdout is not None
                with child.stdout:
                    child_pid, grandchild_pid = map(int, child.stdout.readline().split())
                result = {"pid": os.getpid(), "child": child_pid, "grandchild": grandchild_pid}
            elif arguments.get("fail"):
                send(id=rpc_id, error={"code": -32000, "message": "Falló la herramienta"})
                continue
            else:
                send(id=rpc_id)
                send(id=str(rpc_id), result={"structuredContent": {"wrong_id": True}})
                for index in range(128):
                    send(method="notifications/progress", params={"progressToken": "test", "progress": index})
                send(id=rpc_id, method="roots/list")
                send(id="server-roots", method="roots/list")
                result = {"replies": [json.loads(sys.stdin.readline()), json.loads(sys.stdin.readline())]}
            send(id=rpc_id, result={"structuredContent": result})


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else None
    if mode == "child":
        grandchild = subprocess.Popen([sys.executable, "-S", "-c", "import time; time.sleep(120)"], stdout=subprocess.DEVNULL)
        print(os.getpid(), grandchild.pid, flush=True)
        grandchild.wait()
    elif mode is None:
        serve()
