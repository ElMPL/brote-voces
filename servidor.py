"""Servidor local para Brote Voces.

El navegador solo deja usar micrófono y cámara en https o en localhost,
por eso la app se sirve desde aquí. Uso:  python servidor.py [puerto] [--abrir]
"""
import functools
import http.server
import os
import sys
import threading
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
PORT = int(args[0]) if args else 8770


class Handler(http.server.SimpleHTTPRequestHandler):
    # En Windows el registro a veces sirve .js como text/plain y rompe los módulos.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".html": "text/html; charset=utf-8",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", PORT), functools.partial(Handler, directory=ROOT)
    )
    url = f"http://localhost:{PORT}"
    print(f"Brote Voces en {url}  (Ctrl+C para cerrar)")
    if "--abrir" in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
