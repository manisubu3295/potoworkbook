"""
Extractor service: turns an uploaded file into pages of positioned words.

- Typed PDF: words straight from the PDF text layer (PyMuPDF).
- Scanned PDF / photo: page image -> deskew, denoise, contrast -> Tesseract (eng+tam) words.
- DOCX: paragraphs and table rows (cells get synthetic x positions so column mapping works the same way).
- /render: page image (PNG) for the review screen and for the AI vision step.

The service never stores files. Parsing into bill fields happens in the API (TypeScript rules),
so the same rules run on text, OCR and DOCX input.
"""
from __future__ import annotations

import io
import os
import time
from typing import Any

import fitz  # PyMuPDF
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response

import google_vision
from ocr import ocr_image as tesseract_ocr, preprocess_available
from docx_reader import read_docx

DEFAULT_ENGINE = os.environ.get("OCR_ENGINE", "tesseract").lower()


def run_ocr(png: bytes, engine: str) -> dict[str, Any]:
    """OCR with the chosen engine. Google Vision falls back to Tesseract if it is not configured or fails."""
    engine = (engine or DEFAULT_ENGINE).lower()
    if engine in ("google", "google_vision") and google_vision.available():
        try:
            return google_vision.ocr_google(png)
        except Exception as e:  # network / quota: keep going with local OCR
            res = tesseract_ocr(png)
            res["engine"] = "tesseract"
            res["fallbackReason"] = str(e)[:200]
            return res
    res = tesseract_ocr(png)
    res["engine"] = "tesseract"
    if engine in ("google", "google_vision"):
        res["fallbackReason"] = "Google Vision not configured"
    return res


TAMIL = (0x0B80, 0x0BFF)


def text_layer_is_garbled(text: str) -> bool:
    """Broken Tamil text layers are common (legacy fonts, shaped glyphs without ToUnicode).
    Signs: Tamil vowel signs with no consonant before them, Latin-1 junk or Latin capitals inside Tamil words."""
    tamil_chars = sum(1 for ch in text if TAMIL[0] <= ord(ch) <= TAMIL[1])
    junk = sum(1 for ch in text if 0x00A0 <= ord(ch) <= 0x00FF or 0xF000 <= ord(ch) <= 0xF8FF or ch == "\ufffd")
    if junk >= 3:
        return True
    if tamil_chars < 4:
        return False
    bad = 0
    for word in text.split():
        if not any(TAMIL[0] <= ord(c) <= TAMIL[1] for c in word):
            continue
        if 0x0BBE <= ord(word[0]) <= 0x0BCD:
            bad += 1
        elif any(c.isascii() and c.isupper() for c in word):
            bad += 1
    return bad >= 2

TOKEN = os.environ.get("EXTRACTOR_TOKEN", "")
MAX_PAGES = int(os.environ.get("EXTRACTOR_MAX_PAGES", "60"))

app = FastAPI(title="PO Workbook extractor", version="0.1.0")


def check_token(x_extractor_token: str | None = Header(default=None)) -> None:
    if TOKEN and x_extractor_token != TOKEN:
        raise HTTPException(status_code=401, detail="bad token")


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "ocr": preprocess_available(), "googleVision": google_vision.available(), "googleVisionEndpoint": google_vision.ENDPOINT if google_vision.available() else None, "defaultEngine": DEFAULT_ENGINE}


def _load_image_bytes(data: bytes, mime: str) -> bytes:
    """Normalise images (incl. HEIC) to PNG bytes."""
    from PIL import Image, ImageOps

    if "heic" in mime or "heif" in mime:
        import pillow_heif  # noqa: F401

        pillow_heif.register_heif_opener()
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img).convert("RGB")
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _words_from_pdf_page(page: "fitz.Page") -> list[dict[str, Any]]:
    words = []
    for x0, y0, x1, y1, text, *_ in page.get_text("words"):
        t = text.strip()
        if t:
            words.append({"text": t, "x0": round(x0, 1), "y0": round(y0, 1), "x1": round(x1, 1), "y1": round(y1, 1), "conf": 0.99})
    return words


def _page_has_text(page: "fitz.Page") -> bool:
    text = page.get_text("text").strip()
    # A scanned page sometimes carries a few stray characters; require some substance.
    # A garbled text layer (common with Tamil fonts) is treated as no text: the page is OCR'd instead.
    return len(text) > 40 and not text_layer_is_garbled(text)


@app.post("/analyze", dependencies=[Depends(check_token)])
async def analyze(file: UploadFile = File(...), mime: str = Form(""), force_ocr: bool = Form(False), ocr_engine: str = Form(""), pages: str = Form("")) -> dict[str, Any]:
    """`pages` ("2,3") limits the work to those pages (used to re-read failed bills with another engine)."""
    only = {int(x) for x in pages.split(",") if x.strip().isdigit()}
    started = time.time()
    data = await file.read()
    mime = (mime or file.content_type or "").lower()
    name = (file.filename or "").lower()
    pages: list[dict[str, Any]] = []
    kind = "unknown"

    if "pdf" in mime or name.endswith(".pdf"):
        doc = fitz.open(stream=data, filetype="pdf")
        if doc.page_count > MAX_PAGES:
            raise HTTPException(status_code=413, detail=f"PDF has {doc.page_count} pages; limit is {MAX_PAGES}")
        text_pages = 0
        for i, page in enumerate(doc):
            if only and (i + 1) not in only:
                continue
            w, h = page.rect.width, page.rect.height
            if not force_ocr and _page_has_text(page):
                text_pages += 1
                pages.append({"page": i + 1, "width": w, "height": h, "source": "text", "words": _words_from_pdf_page(page)})
            else:
                zoom = 300 / 72
                pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom))
                res = run_ocr(pix.tobytes("png"), ocr_engine)
                # scale OCR coordinates back to PDF points so all pages share one coordinate system
                s = 1 / zoom
                for wd in res["words"]:
                    for k in ("x0", "y0", "x1", "y1"):
                        wd[k] = round(wd[k] * s, 1)
                pages.append({"page": i + 1, "width": w, "height": h, "source": "ocr", "words": res["words"], "ocrConfidence": res["confidence"], "deskewAngle": res["angle"], "engine": res.get("engine"), "fallbackReason": res.get("fallbackReason")})
        kind = "pdf_text" if text_pages == doc.page_count else ("pdf_scan" if text_pages == 0 else "pdf_mixed")
    elif "wordprocessingml" in mime or name.endswith(".docx"):
        kind = "docx"
        pages = read_docx(data)
    elif mime.startswith("image/") or name.endswith((".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp")):
        kind = "image"
        png = _load_image_bytes(data, mime or name)
        res = run_ocr(png, ocr_engine)
        pages.append({"page": 1, "width": res["width"], "height": res["height"], "source": "ocr", "words": res["words"], "ocrConfidence": res["confidence"], "deskewAngle": res["angle"], "engine": res.get("engine"), "fallbackReason": res.get("fallbackReason")})
    else:
        raise HTTPException(status_code=415, detail=f"Unsupported file type {mime or name}")

    return {"kind": kind, "pageCount": len(pages), "pages": pages, "ms": int((time.time() - started) * 1000)}


@app.post("/render", dependencies=[Depends(check_token)])
async def render(file: UploadFile = File(...), mime: str = Form(""), page: int = Form(1), dpi: int = Form(150)) -> Response:
    """PNG image of one page (PDF) or the normalised image itself."""
    data = await file.read()
    mime = (mime or file.content_type or "").lower()
    name = (file.filename or "").lower()
    if "pdf" in mime or name.endswith(".pdf"):
        doc = fitz.open(stream=data, filetype="pdf")
        if page < 1 or page > doc.page_count:
            raise HTTPException(status_code=404, detail="no such page")
        zoom = max(72, min(dpi, 300)) / 72
        pix = doc[page - 1].get_pixmap(matrix=fitz.Matrix(zoom, zoom))
        return Response(content=pix.tobytes("png"), media_type="image/png")
    if mime.startswith("image/") or name.endswith((".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp")):
        return Response(content=_load_image_bytes(data, mime or name), media_type="image/png")
    if "wordprocessingml" in mime or name.endswith(".docx"):
        # DOCX has no page image; render the extracted text onto a page for the AI / review view.
        from docx_reader import render_docx_png

        return Response(content=render_docx_png(data), media_type="image/png")
    raise HTTPException(status_code=415, detail="unsupported")


@app.post("/pdf-info", dependencies=[Depends(check_token)])
async def pdf_info(file: UploadFile = File(...)) -> dict[str, Any]:
    doc = fitz.open(stream=await file.read(), filetype="pdf")
    return {"pageCount": doc.page_count}
