"""Unit test for the Google Vision response parser (no network)."""
from google_vision import parse_response
from app import text_layer_is_garbled


def test_parse_response_words_and_scale():
    resp = {"fullTextAnnotation": {"pages": [{"blocks": [{"paragraphs": [{"words": [
        {"symbols": [{"text": "G"}, {"text": "S"}, {"text": "T"}], "confidence": 0.98,
         "boundingBox": {"vertices": [{"x": 10, "y": 20}, {"x": 40, "y": 20}, {"x": 40, "y": 32}, {"x": 10, "y": 32}]}},
        {"symbols": [{"text": "த"}, {"text": "மி"}], "confidence": 0.9,
         "boundingBox": {"vertices": [{"x": 50, "y": 20}, {"x": 70, "y": 20}, {"x": 70, "y": 32}, {"x": 50, "y": 32}]}},
    ]}]}]}]}}
    words, conf = parse_response(resp, scale=0.5)
    assert [w["text"] for w in words] == ["GST", "தமி"]
    assert words[0]["x0"] == 20 and words[0]["x1"] == 80
    assert 0.93 < conf < 0.95


def test_garbled_tamil_detection():
    assert text_layer_is_garbled("¥ லட் மB எலக்ட்ரிக்கல்ஸ் ¥ ¥ ெப் ச கம்பி மBன்விசிறB")
    assert not text_layer_is_garbled("ஸ்ரீ லட்சுமி எலக்ட்ரிக்கல்ஸ் Sri Lakshmi Electricals Invoice No 12")
    assert not text_layer_is_garbled("Plain English invoice text with numbers 123.45")


def _mock_vision(handler_fn):
    """Local HTTP server standing in for vision.googleapis.com."""
    import http.server
    import json
    import threading

    calls = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append({"path": self.path, "body": body})
            status, payload = handler_fn(len(calls), body)
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, calls


def _png(w=2000, h=1000):
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (w, h), "white").save(buf, format="PNG")
    return buf.getvalue()


WORD = {"symbols": [{"text": "1011"}], "confidence": 0.97,
        "boundingBox": {"vertices": [{"x": 100, "y": 50}, {"x": 200, "y": 50}, {"x": 200, "y": 80}, {"x": 100, "y": 80}]}}


def test_ocr_google_request_and_response(monkeypatch):
    import google_vision as gv

    srv, calls = _mock_vision(lambda n, b: (200, {"responses": [{"fullTextAnnotation": {"pages": [{"blocks": [{"paragraphs": [{"words": [WORD]}]}]}]}}]}))
    monkeypatch.setattr(gv, "ENDPOINT", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.setattr(gv, "API_KEY", "test-key")
    res = gv.ocr_google(_png(5000, 2500))  # larger than MAX_SIDE: sent downscaled, boxes scaled back
    req = calls[0]
    assert req["path"] == "/v1/images:annotate?key=test-key"
    r0 = req["body"]["requests"][0]
    assert r0["features"] == [{"type": "DOCUMENT_TEXT_DETECTION"}]
    assert r0["imageContext"]["languageHints"] == ["en", "ta"]
    assert res["engine"] == "google" and res["width"] == 5000
    w = res["words"][0]
    assert w["text"] == "1011" and w["x0"] == 125 and w["x1"] == 250  # 4000/5000 scale undone
    srv.shutdown()


def test_ocr_google_retries_quota_then_succeeds(monkeypatch):
    import google_vision as gv

    def h(n, b):
        if n == 1:
            return 429, {"error": {"message": "quota"}}
        return 200, {"responses": [{"fullTextAnnotation": {"pages": [{"blocks": [{"paragraphs": [{"words": [WORD]}]}]}]}}]}

    srv, calls = _mock_vision(h)
    monkeypatch.setattr(gv, "ENDPOINT", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.setattr(gv, "API_KEY", "k")
    monkeypatch.setattr(gv.time, "sleep", lambda s: None)
    assert gv.ocr_google(_png())["words"][0]["text"] == "1011"
    assert len(calls) == 2
    srv.shutdown()


def test_run_ocr_falls_back_to_tesseract_when_vision_fails(monkeypatch):
    import app
    import google_vision as gv

    srv, _ = _mock_vision(lambda n, b: (403, {"error": {"message": "API key not valid"}}))
    monkeypatch.setattr(gv, "ENDPOINT", f"http://127.0.0.1:{srv.server_port}")
    monkeypatch.setattr(gv, "API_KEY", "bad")
    res = app.run_ocr(_png(), "google")
    assert res["engine"] == "tesseract"
    assert "403" in res["fallbackReason"]
    srv.shutdown()


def test_run_ocr_reports_missing_vision_config(monkeypatch):
    import app
    import google_vision as gv

    monkeypatch.setattr(gv, "API_KEY", "")
    monkeypatch.setattr(gv, "CREDS", "")
    res = app.run_ocr(_png(), "google")
    assert res["engine"] == "tesseract" and res["fallbackReason"] == "Google Vision not configured"
