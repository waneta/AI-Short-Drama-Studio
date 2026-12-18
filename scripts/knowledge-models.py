#!/usr/bin/env python3
"""Offline Qwen3 service for Mesa Studio.

Run with a CPU PyTorch + transformers 4.57.3 environment:
  python scripts/knowledge-models.py --root /path/to/models --port 17863

The root contains Qwen3-Embedding-0.6B/ and Qwen3-Reranker-0.6B/ with
tokenizer files, config.json and model.safetensors. There are no downloads.
Set MESA_KB_EMBED_URL=http://127.0.0.1:17863/v1/embeddings and
MESA_KB_RERANK_URL=http://127.0.0.1:17863/rerank in the workspace process.
"""
from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import threading
import time

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

EMBED = "Qwen3-Embedding-0.6B"
RERANK = "Qwen3-Reranker-0.6B"
MAX_BYTES = 512 * 1024
MAX_RECORDS = 50
MAX_TOKENS = 2048
TASK = "Given a question about a Chinese novel, retrieve passages that contain relevant supporting details."
PREFIX = ("<|im_start|>system\nJudge whether the Document meets the requirements "
          "based on the Query and the Instruct provided. Note that the answer can only be "
          "\"yes\" or \"no\".<|im_end|>\n<|im_start|>user\n")
SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def validate_text(text):
    if not isinstance(text, str) or not text.strip() or len(text) > 4096:
        raise ValueError("Each text must contain 1 to 4096 characters")
    return text


def validate_batch(items):
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_RECORDS:
        raise ValueError("Expected between 1 and 50 input records")
    return [validate_text(item) for item in items]


class Models:
    def __init__(self, root: Path, threads: int):
        self.root = root
        self.threads = threads
        self.cache = {}
        self.lock = threading.Lock()

    def get(self, name):
        if name not in self.cache:
            import torch
            from transformers import AutoModel, AutoModelForCausalLM, AutoTokenizer

            torch.set_num_threads(self.threads)
            directory = self.root / name
            common = {"local_files_only": True, "trust_remote_code": False}
            tokenizer = AutoTokenizer.from_pretrained(directory, padding_side="left", **common)
            if tokenizer.pad_token_id is None:
                tokenizer.pad_token = tokenizer.eos_token
            cls = AutoModel if name == EMBED else AutoModelForCausalLM
            model = cls.from_pretrained(directory, use_safetensors=True,
                                        dtype=torch.float32, **common).eval()
            self.cache[name] = (torch, tokenizer, model)
        return self.cache[name]

    def predict(self, name, texts, query, until):
        # Serialize all inference to bound CPU and activation memory; reject
        # contention instead of leaving stale canvas requests queued forever.
        if not self.lock.acquire(timeout=2):
            raise TimeoutError("Local inference is busy, retry after the current batch")
        try:
            torch, tokenizer, model = self.get(name)
            if name == RERANK:
                prefix = tokenizer.encode(PREFIX, add_special_tokens=False)
                suffix = tokenizer.encode(SUFFIX, add_special_tokens=False)
                query_tokens = tokenizer.encode(
                    f"<Instruct>: {TASK}\n<Query>: {query}\n<Document>: ",
                    add_special_tokens=False, truncation=True, max_length=512)
                prefix += query_tokens
                no = tokenizer.convert_tokens_to_ids("no")
                yes = tokenizer.convert_tokens_to_ids("yes")
            else:
                prefix, suffix = [], []

            outputs = []
            with torch.inference_mode():
                for offset in range(0, len(texts), 4):
                    if time.monotonic() >= until:
                        raise TimeoutError("CPU batch exceeded the inference deadline")
                    ids = tokenizer(texts[offset:offset + 4], add_special_tokens=False,
                                    truncation=True, max_length=MAX_TOKENS - len(prefix) - len(suffix))
                    rows = [{"input_ids": prefix + row + suffix} for row in ids["input_ids"]]
                    batch = tokenizer.pad(rows, padding=True, return_tensors="pt")
                    if name == EMBED:
                        # Qwen3 embedding uses the last unmasked token. Padding
                        # is always on the left, including batches of unequal lengths.
                        pooled = model(**batch, use_cache=False).last_hidden_state[:, -1]
                        outputs.extend(torch.nn.functional.normalize(pooled, p=2, dim=1).tolist())
                    else:
                        # Avoid the full sequence × vocabulary output tensor.
                        logits = model(**batch, use_cache=False, logits_to_keep=1).logits
                        scores = logits[:, -1, [no, yes]].float().softmax(dim=1)
                        outputs.extend(scores[:, 1].tolist())
            return outputs
        finally:
            self.lock.release()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def log_message(self, fmt, *args):
        # Never print questions or passages.
        pass

    def reply(self, status, payload):
        body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass

    def local(self):
        port = self.server.server_port
        return (self.headers.get("Host") in {f"127.0.0.1:{port}", f"localhost:{port}"}
                and "Origin" not in self.headers)

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "Loopback server clients only"})
        if self.path != "/health":
            return self.reply(404, {"error": "Unknown endpoint"})
        runtime = self.server.models
        self.reply(200, {"status": "ok", "loaded": sorted(runtime.cache),
                         "busy": runtime.lock.locked(),
                         "installed": [name for name in (EMBED, RERANK)
                                       if (runtime.root / name / "config.json").is_file()]})

    def do_POST(self):
        if not self.local():
            return self.reply(403, {"error": "Loopback server clients only"})
        if self.path not in ("/v1/embeddings", "/rerank", "/v1/rerank"):
            return self.reply(404, {"error": "Unknown endpoint"})
        if self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers:
            return self.reply(415, {"error": "Send application/json with Content-Length"})
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            if not 0 < length <= MAX_BYTES:
                return self.reply(413, {"error": "Invalid request size"})
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError
            name = EMBED if self.path == "/v1/embeddings" else RERANK
            if body.get("model", name) not in (name, f"Qwen/{name}"):
                raise ValueError
            if name == EMBED:
                items = body.get("input")
                texts = validate_batch([items] if isinstance(items, str) else items)
                query = None
            else:
                texts = validate_batch(body.get("documents"))
                query = validate_text(body.get("query"))
                top_n = body.get("top_n", len(texts))
                if type(top_n) is not int or not 1 <= top_n <= len(texts):
                    raise ValueError
        except (ValueError, TypeError, RecursionError, TimeoutError):
            return self.reply(400, {"error": "Invalid model name, input or batch size"})
        try:
            output = self.server.models.predict(name, texts, query, time.monotonic() + 210)
            if name == EMBED:
                rows = [{"embedding": vec, "index": i, "object": "embedding"}
                        for i, vec in enumerate(output)]
                return self.reply(200, {"object": "list", "model": name, "data": rows})
            rows = [{"index": i, "relevance_score": val} for i, val in enumerate(output)]
            rows.sort(key=lambda row: row["relevance_score"], reverse=True)
            self.reply(200, {"model": name, "results": rows[:top_n]})
        except TimeoutError as exc:
            self.reply(503, {"error": str(exc)})
        except Exception as exc:
            print("Model unavailable:", name, type(exc).__name__, flush=True)
            self.reply(503, {"error": f"{name} unavailable. Check local files and inference runtime."})


class Server(ThreadingHTTPServer):
    # ThreadingHTTPServer allows health checks during CPU inference.
    slots = threading.BoundedSemaphore(8)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--port", type=int, default=17863)
    parser.add_argument("--threads", type=int, default=min(8, os.cpu_count() or 1))
    args = parser.parse_args()
    if not args.root.is_dir() or not 1 <= args.port <= 65535 or not 1 <= args.threads <= 64:
        parser.error("Provide a valid local models directory, port and thread count")
    with Server(("127.0.0.1", args.port), Handler) as server:
        server.models = Models(args.root.resolve(), args.threads)
        print(f"Mesa knowledge models listening at 127.0.0.1:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
