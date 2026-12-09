"""
Google Cloud Vision OCR (DOCUMENT_TEXT_DETECTION) returning positioned words in the same shape as Tesseract.

Auth, in order:
  GOOGLE_VISION_API_KEY                 API key (simplest)
  GOOGLE_APPLICATION_CREDENTIALS        service-account JSON file (needs the google-auth package)
Endpoint: GOOGLE_VISION_ENDPOINT (default https://vision.googleapis.com). Google offers eu-/us- regional
endpoints only; there is no India-region endpoint, so bill images leave India when this engine is used.
"""
from __future__ import annotations

import base64
import io
import json
import os
import time
import urllib.error
import urllib.request
from typing import Any

from PIL import Image

ENDPOINT = os.environ.get("GOOGLE_VISION_ENDPOINT", "https://vision.googleapis.com").rstrip("/")
API_KEY = os.environ.get("GOOGLE_VISION_API_KEY", "")
CREDS = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "")
MAX_SIDE = 4000


def available() -> bool:
    return bool(API_KEY or (CREDS and os.path.exists(CREDS)))


def _token() -> str | None:
    if API_KEY or not CREDS:
        return None
    from google.auth.transport.requests import Request  # type: ignore
    from google.oauth2 import service_account  # type: ignore

    creds = service_account.Credentials.from_service_account_file(CREDS, scopes=["https://www.googleapis.com/auth/cloud-vision"])
    creds.refresh(Request())
    return creds.token


def _prepare(png: bytes) -> tuple[bytes, int, int, float]:
    img = Image.open(io.BytesIO(png)).convert("RGB")
    w, h = img.size
    scale = 1.0
    if max(w, h) > MAX_SIDE:
        scale = MAX_SIDE / max(w, h)
        img = img.resize((int(w * scale), int(h * scale)))
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=90)
    return out.getvalue(), w, h, scale


def parse_response(resp: dict[str, Any], scale: float = 1.0) -> tuple[list[dict[str, Any]], float]:
    """Flatten fullTextAnnotation into words with boxes (in the caller's original pixel space)."""
    words: list[dict[str, Any]] = []
    confs: list[float] = []
    full = resp.get("fullTextAnnotation") or {}
    for page in full.get("pages", []):
        for block in page.get("blocks", []):
            for para in block.get("paragraphs", []):
                for word in para.get("words", []):
                    text = "".join(s.get("text", "") for s in word.get("symbols", []))
                    if not text.strip():
                        continue
                    vs = word.get("boundingBox", {}).get("vertices", [])
                    xs = [v.get("x", 0) for v in vs] or [0]
                    ys = [v.get("y", 0) for v in vs] or [0]
                    conf = float(word.get("confidence", 0.9))
                    confs.append(conf)
                    words.append({
                        "text": text,
                        "x0": min(xs) / scale, "y0": min(ys) / scale,
                        "x1": max(xs) / scale, "y1": max(ys) / scale,
                        "conf": round(conf, 3),
                    })
    return words, (round(sum(confs) / len(confs), 3) if confs else 0.0)


def ocr_google(png: bytes) -> dict[str, Any]:
    if not available():
        raise RuntimeError("Google Vision is not configured (set GOOGLE_VISION_API_KEY or GOOGLE_APPLICATION_CREDENTIALS)")
    data, w, h, scale = _prepare(png)
    body = {
        "requests": [{
            "image": {"content": base64.b64encode(data).decode()},
            "features": [{"type": "DOCUMENT_TEXT_DETECTION"}],
            "imageContext": {"languageHints": ["en", "ta"]},
        }]
    }
    url = f"{ENDPOINT}/v1/images:annotate"
    headers = {"Content-Type": "application/json"}
    if API_KEY:
        url += f"?key={API_KEY}"
    else:
        headers["Authorization"] = f"Bearer {_token()}"
    payload = json.dumps(body).encode()
    resp: dict[str, Any] = {}
    for attempt in range(3):
        req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                resp = json.loads(r.read().decode())["responses"][0]
            break
        except urllib.error.HTTPError as e:  # quota / transient errors are retried, others reported clearly
            detail = e.read().decode(errors="replace")[:300]
            if e.code in (429, 500, 503) and attempt < 2:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"Google Vision HTTP {e.code}: {detail}") from None
    if "error" in resp:
        raise RuntimeError(f"Google Vision error: {resp['error'].get('message')}")
    words, conf = parse_response(resp, scale)
    return {"words": words, "confidence": conf, "angle": 0.0, "width": w, "height": h, "engine": "google"}
