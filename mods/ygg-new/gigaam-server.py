# Сервер распознавания GigaAM v4 (Сбер) для диктовки — тот же интерфейс, что у whisper-server, чтобы dictate.mjs
# говорил с обоими одинаково: GET / — жив, POST /inference (multipart, поле file — wav 16 кГц моно) — текст.
# Запуск: <venv>/bin/python gigaam-server.py <порт>. Модель — в видеочипе Mac (mps), иначе процессор.
import email.parser, email.policy, os, sys, tempfile, threading, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import gigaam, torch

port = int(sys.argv[1])
device = "mps" if torch.backends.mps.is_available() else "cpu"
model = gigaam.load_model(os.environ.get("GIGAAM_MODEL", "v4_rnnt"), device=device)
lock = threading.Lock()
LONG = 20  # секунд: длиннее — по кускам (transcribe берёт короткие записи)


def transcribe(path):
    with wave.open(path) as w:
        seconds = w.getnframes() / w.getframerate()
    with lock:
        if seconds <= LONG:
            return model.transcribe(path)["e2e"].text
        return " ".join(s.text for s in model.transcribe_longform(path)["e2e"].segments)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, text):
        body = text.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200, "gigaam")

    def do_POST(self):
        if self.path != "/inference":
            return self.reply(404, "")
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(
            b"Content-Type: " + self.headers.get("Content-Type", "").encode() + b"\r\n\r\n" + raw)
        audio = next((p.get_payload(decode=True) for p in msg.iter_parts() if p.get_param("name", header="content-disposition") == "file"), None)
        if not audio:
            return self.reply(400, "")
        fd, path = tempfile.mkstemp(suffix=".wav")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(audio)
            text = transcribe(path)
        except Exception as e:
            return self.reply(500, str(e))
        finally:
            os.unlink(path)
        self.reply(200, text)


ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
