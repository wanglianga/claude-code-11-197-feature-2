#!/usr/bin/env python3
"""随题复现用静态服务器：托管构建产物 dist/。

严格保留题目条件：路径包含 '/fonts/B-' 的 B 版字形响应在发送前额外 sleep 0.3s，
用于复现“B 版字形额外 300 毫秒延时”。其余静态资源（到货记录、字宽表、A 版字形）
不施加该延时。

本地用法：
    npm run build
    python3 serve.py --port 8765
然后打开 http://127.0.0.1:8765/
"""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import sleep


class FixturesHandler(SimpleHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - http.server 约定命名
        if "/fonts/B-" in self.path:
            # 随题条件：B 版字形额外约 300ms 延时
            sleep(0.3)
        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def log_message(self, fmt, *args):  # 简洁访问日志，便于核验脚本排障
        print(f"[serve] {self.address_string()} - {fmt % args}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="托管 dist 并复现 B 版字形延时")
    parser.add_argument("--host", type=str, default="127.0.0.1", help="监听地址（容器内用 0.0.0.0）")
    parser.add_argument("--port", type=int, default=8765, help="监听端口，默认 8765")
    args = parser.parse_args()

    directory = Path(__file__).resolve().parent / "dist"
    if not directory.is_dir():
        raise SystemExit(f"未找到 {directory}，请先执行 npm install && npm run build")

    server = ThreadingHTTPServer((args.host, args.port), partial(FixturesHandler, directory=str(directory)))
    print(f"[serve] http://{args.host}:{args.port}/  (root={directory}, B-font delay=300ms)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[serve] 已停止", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
