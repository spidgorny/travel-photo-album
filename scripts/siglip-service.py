import base64
import hashlib
import importlib.metadata
import io
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import torch
from PIL import Image
from transformers import AutoProcessor, Siglip2Model

MODEL_PATH = os.environ.get("SIGLIP_MODEL_PATH", "/models/siglip2")
REVISION = os.environ.get("SIGLIP_MODEL_REVISION", "").strip()
if not REVISION:
    raise RuntimeError("Set SIGLIP_MODEL_REVISION to the exact model revision")
model_dir = Path(MODEL_PATH)
if not model_dir.is_dir():
    raise RuntimeError("SIGLIP_MODEL_PATH must be a local model directory")
digest = hashlib.sha256()
for file in sorted(model_dir.rglob("*")):
    if file.is_file() and file.suffix in {".json", ".safetensors", ".bin", ".model", ".txt"}:
        digest.update(str(file.relative_to(model_dir)).encode())
        with file.open("rb") as source:
            while chunk := source.read(1024 * 1024):
                digest.update(chunk)
versions = ":".join(
    f"{package}={importlib.metadata.version(package)}"
    for package in ("torch", "transformers", "Pillow", "tokenizers", "numpy")
)
MODEL_ID = f"siglip2-base-patch16-224:{REVISION}:{versions}:{digest.hexdigest()}"
torch.set_num_threads(int(os.environ.get("SIGLIP_THREADS", "2")))
processor = AutoProcessor.from_pretrained(MODEL_PATH, local_files_only=True)
model = Siglip2Model.from_pretrained(MODEL_PATH, local_files_only=True).eval()


def vector(features):
    if not isinstance(features, torch.Tensor):
        features = features.pooler_output
    result = torch.nn.functional.normalize(features.float(), dim=-1)[0].tolist()
    return {"model_id": MODEL_ID, "vector": result}


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, value):
        data = json.dumps(value, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.respond(200, {"model_id": MODEL_ID})
        else:
            self.respond(404, {"error": "Not found"})

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size < 1 or size > 16 * 1024 * 1024:
                raise ValueError("Invalid request size")
            body = json.loads(self.rfile.read(size))
            with torch.inference_mode():
                if self.path == "/text":
                    text = body.get("text")
                    if not isinstance(text, str) or not text.strip() or len(text) > 4000:
                        raise ValueError("Invalid text")
                    inputs = processor(text=[text], padding="max_length", truncation=True, return_tensors="pt")
                    result = vector(model.get_text_features(**inputs))
                elif self.path == "/image":
                    raw = base64.b64decode(body["image"], validate=True)
                    with Image.open(io.BytesIO(raw)) as image:
                        inputs = processor(images=image.convert("RGB"), return_tensors="pt")
                        result = vector(model.get_image_features(**inputs))
                else:
                    self.respond(404, {"error": "Not found"})
                    return
            self.respond(200, result)
        except (ValueError, KeyError, TypeError, OSError) as error:
            self.respond(400, {"error": str(error)})
        except Exception as error:
            self.respond(500, {"error": str(error)})


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", int(os.environ.get("SIGLIP_PORT", "8091"))), Handler).serve_forever()
