"""
Zero-Dependency Local Launcher for the PDF Study Suite (runs on your device; nothing is uploaded).
Serves the workspace on http://127.0.0.1:8765 with strict no-cache headers
and exposes /local-larson.pdf for instant loading.
"""
import http.server
import os
import socket
import threading
import webbrowser

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
# Optional shortcut: point LARSON_PDF at a local copy to get a one-click "Recent" link.
LARSON_PATH = os.environ.get("LARSON_PDF") or os.path.join(
    os.path.expanduser("~"), "Downloads", "Larson-Calculus-of-a-Single-Variable-10th-Edition-c2014-txtbk.pdf"
)
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))


class StudySuiteHandler(http.server.SimpleHTTPRequestHandler):
    # Fixed types for the optional handwriting runtime and math font: older Pythons and the Windows registry
    # can map these wrongly, and browsers refuse ES modules / streaming WebAssembly with the wrong type.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".woff2": "font/woff2",
        ".onnx": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        # Cross-origin isolation: the page gets shared memory, so the on-device page reader can use several
        # WebAssembly threads. Everything the app loads is on this origin, so nothing is blocked by it.
        # NO_ISOLATION=1 leaves the headers out, to measure the one-thread speed a static host would give.
        if os.environ.get("NO_ISOLATION") != "1":
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def do_GET(self):
        path_only, _, query = self.path.partition("?")
        if path_only == "/local-larson.pdf":
            if "probe=1" in query.split("&"):
                if os.path.exists(LARSON_PATH):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain; charset=utf-8")
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"ok")
                else:
                    self.send_response(204)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                return
            if os.path.exists(LARSON_PATH):
                file_size = os.path.getsize(LARSON_PATH)
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(file_size))
                self.end_headers()
                try:
                    with open(LARSON_PATH, "rb") as f:
                        while chunk := f.read(262144):
                            self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            self.send_error(404, "Larson Calculus PDF not found on disk")
            return
        super().do_GET()


class StudySuiteServer(http.server.ThreadingHTTPServer):
    """The page requests ~75 small files at once; the default backlog of 5 refuses some of them."""

    request_queue_size = 128
    daemon_threads = True


def find_free_port(start_port: int = DEFAULT_PORT) -> int:
    for port in range(start_port, start_port + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            if sock.connect_ex((HOST, port)) != 0:
                return port
    return start_port


def main() -> None:
    port = find_free_port(DEFAULT_PORT)
    url = f"http://{HOST}:{port}/index.html?v=20261112a"
    server = StudySuiteServer((HOST, port), StudySuiteHandler)

    print("=" * 64)
    print(" PDF Study Suite (Slides & Textbooks)")
    print(" Runs on your device; nothing is uploaded.")
    print(f" Running locally at: {url}")
    print(" Press Ctrl+C to stop.")
    print("=" * 64)

    if os.environ.get("NO_BROWSER") != "1":
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down local server.")
        server.server_close()


if __name__ == "__main__":
    main()
