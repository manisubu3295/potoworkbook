"""Image pre-processing (deskew, denoise, contrast) and Tesseract OCR with English + Tamil."""
from __future__ import annotations

import io
import os
import re
from typing import Any

import numpy as np
from PIL import Image

try:
    import cv2  # opencv-python-headless
except Exception:  # pragma: no cover
    cv2 = None

try:
    import pytesseract
except Exception:  # pragma: no cover
    pytesseract = None

LANGS = os.environ.get("OCR_LANGS", "eng+tam")


def preprocess_available() -> bool:
    return cv2 is not None and pytesseract is not None


def _deskew(gray: "np.ndarray") -> tuple["np.ndarray", float]:
    """Estimate skew from the text mass and rotate it straight. Small angles only (phone photos)."""
    inv = cv2.bitwise_not(gray)
    thresh = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)[1]
    coords = np.column_stack(np.where(thresh > 0))
    if coords.shape[0] < 50:
        return gray, 0.0
    angle = cv2.minAreaRect(coords)[-1]
    if angle < -45:
        angle = -(90 + angle)
    elif angle > 45:
        angle = 90 - angle
    else:
        angle = -angle
    if abs(angle) < 0.3 or abs(angle) > 15:
        return gray, 0.0
    h, w = gray.shape[:2]
    m = cv2.getRotationMatrix2D((w // 2, h // 2), angle, 1.0)
    rotated = cv2.warpAffine(gray, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return rotated, float(angle)


def _deskew_by_rules(gray: "np.ndarray") -> tuple["np.ndarray", float]:
    """Bills are full of long horizontal table rules: their median angle is a reliable skew estimate,
    even for the half-degree tilt of a sheet fed crooked into a scanner."""
    h, w = gray.shape[:2]
    bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)[1]
    lines = cv2.HoughLinesP(bw, 1, np.pi / 1800, threshold=200, minLineLength=w // 3, maxLineGap=20)
    if lines is None:
        return gray, 0.0
    angles = []
    for x1, y1, x2, y2 in lines[:, 0]:
        if x2 == x1:
            continue
        a = np.degrees(np.arctan2(y2 - y1, x2 - x1))
        if abs(a) < 5:
            angles.append(a)
    if len(angles) < 3:
        return gray, 0.0
    angle = float(np.median(angles))
    if abs(angle) < 0.15:
        return gray, 0.0
    m = cv2.getRotationMatrix2D((w // 2, h // 2), angle, 1.0)
    return cv2.warpAffine(gray, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE), angle


def _normalise_background(gray: "np.ndarray") -> "np.ndarray":
    """Flatten shaded boxes, paper tint and uneven light: subtract a blurred background estimate."""
    bg = cv2.medianBlur(cv2.dilate(gray, np.ones((7, 7), np.uint8)), 21)
    return cv2.normalize(255 - cv2.absdiff(gray, bg), None, 0, 255, cv2.NORM_MINMAX)


def _remove_rules(gray: "np.ndarray") -> "np.ndarray":
    """Erase table grid lines; Tesseract otherwise reads them as | [ ] or Tamil glyphs and drops boxed text."""
    h, w = gray.shape[:2]
    bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)[1]
    k = max(40, w // 40)
    horiz = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    vert = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, k)))
    mask = cv2.dilate(cv2.bitwise_or(horiz, vert), np.ones((3, 3), np.uint8))
    out = gray.copy()
    out[mask > 0] = 255
    return out


def preprocess(png: bytes) -> tuple["np.ndarray", float]:
    """Grey -> upscale small images -> deskew -> flatten background -> remove grid lines.
    Measured on real client scans: this reads boxed/shaded fields (Bill No, GST summary) that a
    binarise+denoise pipeline loses."""
    img = Image.open(io.BytesIO(png)).convert("RGB")
    gray = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2GRAY)
    h, w = gray.shape[:2]
    if max(h, w) < 2400:
        f = 2400 / max(h, w)
        gray = cv2.resize(gray, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
    gray, angle = _deskew_by_rules(gray)
    if angle == 0.0:
        gray, angle = _deskew(gray)
    gray = _normalise_background(gray)
    gray = _remove_rules(gray)
    return gray, angle


TAMIL = re.compile(r"[\u0B80-\u0BFF]")


def _is_noise(text: str, conf: float) -> bool:
    """Tesseract's Tamil model turns specks and stamps into short Tamil 'words' with low confidence."""
    if conf < 30 and len(text) <= 2 and not text.isalnum():
        return True
    if TAMIL.search(text) and conf < 55:
        return True
    return False


def ocr_image(png: bytes) -> dict[str, Any]:
    if not preprocess_available():
        raise RuntimeError("OCR is not available (install tesseract + opencv)")
    img, angle = preprocess(png)
    h, w = img.shape[:2]
    data = pytesseract.image_to_data(img, lang=LANGS, config="--oem 1 --psm 6", output_type=pytesseract.Output.DICT)
    words = []
    confs = []
    for i, text in enumerate(data["text"]):
        t = (text or "").strip()
        if not t:
            continue
        conf = float(data["conf"][i])
        if conf < 0 or _is_noise(t, conf):
            continue
        x, y, bw, bh = data["left"][i], data["top"][i], data["width"][i], data["height"][i]
        words.append({"text": t, "x0": float(x), "y0": float(y), "x1": float(x + bw), "y1": float(y + bh), "conf": round(conf / 100, 3)})
        confs.append(conf)
    return {
        "words": words,
        "confidence": round(sum(confs) / len(confs) / 100, 3) if confs else 0.0,
        "angle": angle,
        "width": w,
        "height": h,
    }
