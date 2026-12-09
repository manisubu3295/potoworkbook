"""DOCX reading: paragraphs and tables in document order, as positioned 'words' per line."""
from __future__ import annotations

import io
from typing import Any

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph

LINE_H = 14.0
CELL_W = 100.0


def _iter_blocks(doc):
    body = doc.element.body
    for child in body.iterchildren():
        tag = child.tag.split("}")[-1]
        if tag == "p":
            yield Paragraph(child, doc)
        elif tag == "tbl":
            yield Table(child, doc)


def _line_words(text: str, y: float, x_start: float = 0.0, max_w: float | None = None) -> list[dict[str, Any]]:
    """Lay words out left to right. Runs of 2+ spaces become wide gaps. With max_w, squeeze to fit a table cell."""
    import re

    parts = re.split(r"( {2,}| )", text.strip())
    items: list[tuple[str, float]] = []  # (token, gap_before)
    gap = 0.0
    for part in parts:
        if not part:
            continue
        if part.isspace():
            gap = 6.0 if len(part) == 1 else 6.0 * len(part) * 2
            continue
        items.append((part, gap if items else 0.0))
        gap = 0.0
    natural = sum(6.0 * len(t) + g for t, g in items)
    scale = min(1.0, (max_w / natural)) if (max_w and natural > 0) else 1.0
    words = []
    x = x_start
    for tok, g in items:
        x += g * scale
        w = 6.0 * len(tok) * scale
        words.append({"text": tok, "x0": round(x, 2), "y0": y, "x1": round(x + w, 2), "y1": y + LINE_H - 2, "conf": 0.99})
        x += w
    return words


def read_docx(data: bytes) -> list[dict[str, Any]]:
    """One synthetic page. Table cells are laid out at x = cellIndex * CELL_W so the column mapper works."""
    doc = Document(io.BytesIO(data))
    words: list[dict[str, Any]] = []
    y = 10.0
    max_cells = 1
    for block in _iter_blocks(doc):
        if isinstance(block, Paragraph):
            t = block.text.strip()
            if t:
                words.extend(_line_words(t, y))
                y += LINE_H
        else:
            for row in block.rows:
                seen = set()
                cells = []
                for c in row.cells:  # merged cells repeat; keep first occurrence
                    if id(c._tc) in seen:
                        continue
                    seen.add(id(c._tc))
                    cells.append(c)
                max_cells = max(max_cells, len(cells))
                # a cell may hold several lines; emit them on successive y
                cell_lines = [[ln.strip() for ln in c.text.split("\n") if ln.strip()] for c in cells]
                height = max([len(cl) for cl in cell_lines] + [1])
                for li in range(height):
                    for ci, cl in enumerate(cell_lines):
                        if li < len(cl):
                            words.extend(_line_words(cl[li], y + li * LINE_H, ci * CELL_W + 2, CELL_W - 8))
                y += height * LINE_H
            y += LINE_H / 2
    return [{"page": 1, "width": max(600.0, max_cells * CELL_W), "height": y + 10, "source": "docx", "words": words}]


def render_docx_png(data: bytes) -> bytes:
    """Plain rendering of DOCX text for preview (DOCX has no page image)."""
    from PIL import Image, ImageDraw, ImageFont

    pages = read_docx(data)
    p = pages[0]
    scale = 1.6
    img = Image.new("RGB", (int(p["width"] * scale) + 40, int(p["height"] * scale) + 40), "white")
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", 16)
    except Exception:
        font = ImageFont.load_default()
    for w in p["words"]:
        d.text((20 + w["x0"] * scale, 20 + w["y0"] * scale), w["text"], fill="black", font=font)
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()
