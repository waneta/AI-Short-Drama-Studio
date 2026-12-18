"""Exercise the real local Chinese-CLIP HTTP contract using generated colour cards.
Usage: python tests/knowledge-images.py --root /path/to/models
"""
import argparse
import base64
from http.client import HTTPConnection
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from PIL import Image, ImageDraw

parser = argparse.ArgumentParser()
parser.add_argument("--root", type=Path, required=True)
parser.add_argument("--port", type=int, default=17864)
args = parser.parse_args()
model = "chinese-clip-vit-base-patch16"
entry = Path(__file__).resolve().parents[1] / "scripts" / "knowledge-images.py"


def image(colour):
    card = Image.new("RGB", (256, 256), "white")
    ImageDraw.Draw(card).ellipse((16, 16, 240, 240), fill=colour)
    buffer = io.BytesIO()
    card.save(buffer, format="JPEG")
    uri = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()
    return {"type": "image_url", "image_url": {"url": uri}}


def request(item=None, status=200, headers=None):
    connection = HTTPConnection("127.0.0.1", args.port, timeout=30)
    try:
        if item:
            data = {"model": model, "messages": [{"role": "user", "content": [item]}]}
            connection.request("POST", "/v1/embeddings", json.dumps(data),
                               {"Content-Type": "application/json", **(headers or {})})
        else:
            connection.request("GET", "/health")
        response = connection.getresponse()
        body = json.loads(response.read())
        assert response.status == status, body
        if status == 200 and item:
            vector = body["data"][0]["embedding"]
            assert len(vector) == 512 and abs(sum(v*v for v in vector)-1) < 1e-5
            return vector
        return body
    finally:
        connection.close()


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


# Start and stop only this subprocess. Do not call any other existing service.
process = subprocess.Popen([sys.executable, str(entry), "--root", str(args.root), "--port", str(args.port)],
                           stdout=subprocess.PIPE, text=True, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
try:
    assert "listening" in process.stdout.readline(), "Image model failed to start"
    assert request()["model"] == model
    start = time.monotonic()
    red = request(image("red"))
    blue = request(image("blue"))
    for text, good, bad in [("白色背景上的红色圆形", red, blue), ("白色背景上的蓝色圆形", blue, red)]:
        query = request({"type": "text", "text": text})
        print(text, "correct vs other", round(dot(query, good), 4), round(dot(query, bad), 4), flush=True)
        assert dot(query, good) > dot(query, bad)
    request({"type": "image_url", "image_url": {"url": "https://example.invalid/"}}, 400)
    request({"type": "text", "text": "圆形"}, 403, {"Origin": "https://example.invalid"})
    print(f"PASS 512-dimensional image and Chinese text embeddings, loopback input restrictions, {time.monotonic()-start:.2f}s")
finally:
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
