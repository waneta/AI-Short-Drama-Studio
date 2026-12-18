#!/usr/bin/env python3
"""Local Chinese-CLIP for Mesa Studio. No downloads or remote inference.

Run: python scripts/knowledge-images.py --root /path/to/models --port 17864
The root contains chinese-clip-vit-base-patch16/{model.safetensors,config.json,
preprocessor_config.json,vocab.txt}. Verified OFA-Sys/chinese-clip-vit-base-patch16
configuration revision 36e679e65c2a2fead755ae21162091293ad37834 with the
SFconvertbot safetensors revision f4a64596bbcf9a2a94591b74b9dc39b2e4e77e3e
(SHA-256 29cc0b2bcf6ff777f2e15742be92b110e4acbdb2068356e862c4637a4b15fe4f).
Set these in the Mesa workspace process:
MESA_KB_IMAGE_MODEL=chinese-clip-vit-base-patch16
MESA_KB_IMAGE_URL=http://127.0.0.1:17864/v1/embeddings
"""
from __future__ import annotations

import argparse
import base64
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
import json
import os
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

MODEL = "chinese-clip-vit-base-patch16"
JPEG = "data:image/jpeg;base64,"
MAX_BYTES = 1_510_000


def parse_input(body):
    """Accept exactly one text or an inline JPEG, never a URL or a file path."""
    if not isinstance(body, dict) or body.get("model") not in {MODEL, "OFA-Sys/" + MODEL}:
        raise ValueError
    messages = body["messages"]
    if not isinstance(messages, list) or len(messages) != 1 or messages[0]["role"] != "user":
        raise ValueError
    content = messages[0]["content"]
    if not isinstance(content, list) or len(content) != 1:
        raise ValueError
    part = content[0]
    if part["type"] == "text":
        text = part["text"]
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise ValueError
        return text
    if part["type"] != "image_url":
        raise ValueError
    uri = part["image_url"]["url"]
    if not isinstance(uri, str) or not uri.startswith(JPEG) or len(uri) >= 1_500_000:
        raise ValueError
    from PIL import Image
    data = base64.b64decode(uri[len(JPEG):], validate=True)
    try:
        with Image.open(BytesIO(data), formats=["JPEG"]) as picture:
            if max(picture.size) > 1024:
                raise ValueError
            return picture.convert("RGB")
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError from exc


class Clip:
    def __init__(self, root, threads):
        import torch
        from transformers import BertTokenizerFast, ChineseCLIPImageProcessor, ChineseCLIPModel

        self.torch = torch
        torch.set_num_threads(threads)
        path = root / MODEL
        self.tokenizer = BertTokenizerFast(vocab_file=str(path / "vocab.txt"))
        self.processor = ChineseCLIPImageProcessor.from_pretrained(path, local_files_only=True)
        self.model = ChineseCLIPModel.from_pretrained(
            path, use_safetensors=True, local_files_only=True, dtype=torch.float32
        ).eval()

    def encode(self, value):
        with self.torch.inference_mode():
            if isinstance(value, str):
                tokens = self.tokenizer(value, truncation=True, max_length=512, return_tensors="pt")
                # ChineseCLIP has no BERT pooler. In transformers 4.57.3 the
                # helper reads that absent field; follow the model's own forward
                # path and project the last layer's first token directly.
                cls = self.model.text_model(**tokens).last_hidden_state[:, 0, :]
                features = self.model.text_projection(cls)
            else:
                pixels = self.processor(images=value, return_tensors="pt")
                features = self.model.get_image_features(**pixels)
            return self.torch.nn.functional.normalize(features, dim=-1)[0].tolist()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, fmt, *args):
        pass  # No recording of input or request paths.

    def local(self):
        port = self.server.server_port
        return (self.headers.get("Host") in {f"127.0.0.1:{port}", f"localhost:{port}"}
                and "Origin" not in self.headers)

    def reply(self, code, payload):
        data = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "Loopback server clients only"})
        if self.path == "/health":
            return self.reply(200, {"status": "ok", "model": MODEL})
        self.reply(404, {"error": "Unknown endpoint"})

    def do_POST(self):
        if not self.local():
            return self.reply(403, {"error": "Loopback server clients only"})
        if self.path != "/v1/embeddings":
            return self.reply(404, {"error": "Unknown endpoint"})
        if self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers:
            return self.reply(415, {"error": "Send JSON with Content-Length"})
        try:
            size = int(self.headers.get("Content-Length", "-1"))
            if not 0 < size <= MAX_BYTES:
                return self.reply(413, {"error": "Invalid request size"})
            value = parse_input(json.loads(self.rfile.read(size)))
        except (ValueError, TypeError, KeyError, RecursionError, TimeoutError):
            return self.reply(400, {"error": "Expected one text or JPEG from Mesa"})
        try:
            vector = self.server.clip.encode(value)
            self.reply(200, {"object": "list", "model": MODEL, "data": [
                {"object": "embedding", "index": 0, "embedding": vector}
            ]})
        except Exception as exc:
            print("Image embeddings unavailable:", type(exc).__name__, flush=True)
            self.reply(503, {"error": "Check local image model and inference runtime"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--port", default=17864, type=int)
    parser.add_argument("--threads", default=min(os.cpu_count() or 1, 6), type=int)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or not 1 <= args.threads <= 64:
        parser.error("Invalid port or thread count")
    for filename in ["config.json", "preprocessor_config.json", "vocab.txt", "model.safetensors"]:
        if not (args.root / MODEL / filename).is_file():
            parser.error(f"Missing {MODEL}/{filename}")
    # Serial inference keeps CPU use bounded even for a large gallery.
    with HTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.clip = Clip(args.root.resolve(), args.threads)
        print(f"Mesa {MODEL} listening on 127.0.0.1:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
