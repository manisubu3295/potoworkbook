"""
Generates SYNTHETIC fixture bills + expected JSON for the extraction eval.

These are not client documents. They imitate the layouts named in the spec (hardware GST invoices with
5% and 18% lines, multi-invoice PDFs with multi-page bills, timber bills with CFT x rate, sawing,
transport and labour, DOCX work orders with machine hire, Tamil/English mixed bills, phone photos).
Replace or extend them with real, labelled client bills: see fixtures/README.md.

Run inside the extractor image (has PyMuPDF, python-docx, Pillow, OpenCV):
  docker compose run --rm -v "$PWD/fixtures:/fixtures" extractor python /fixtures/generator/make_fixtures.py
"""
from __future__ import annotations

import io
import json
import math
import os
import random
from decimal import ROUND_HALF_UP, Decimal

import fitz
import numpy as np
from PIL import Image, ImageFilter

OUT = os.environ.get("FIXTURES_DIR", "/fixtures")
FILES = os.path.join(OUT, "files")
EXPECTED = os.path.join(OUT, "expected")
os.makedirs(FILES, exist_ok=True)
os.makedirs(EXPECTED, exist_ok=True)
random.seed(7)

NOTO = "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
NOTO_B = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
NOTO_TA = "/usr/share/fonts/truetype/noto/NotoSansTamil-Regular.ttf"

# ---------------------------------------------------------------- money helpers (mirror packages/core)
def r2(x: float) -> float:
    return float(Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def money(x: float) -> str:
    neg = x < 0
    s = f"{abs(x):,.2f}"
    ip, dp = s.split(".")
    ip = ip.replace(",", "")
    if len(ip) > 3:
        last3, rest = ip[-3:], ip[:-3]
        groups = []
        while len(rest) > 2:
            groups.insert(0, rest[-2:])
            rest = rest[:-2]
        if rest:
            groups.insert(0, rest)
        ip = ",".join(groups + [last3])
    return ("-" if neg else "") + ip + "." + dp


ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"]
TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def two(n):
    return ONES[n] if n < 20 else (TENS[n // 10] + (" " + ONES[n % 10] if n % 10 else ""))


def three(n):
    p = []
    if n // 100:
        p.append(ONES[n // 100] + " Hundred")
    if n % 100:
        p.append(two(n % 100))
    return " ".join(p)


def words(n: int) -> str:
    if n == 0:
        return "Zero"
    p = []
    for div, name in ((10000000, "Crore"), (100000, "Lakh"), (1000, "Thousand")):
        if n // div:
            p.append((words(n // div) if div == 10000000 else two(n // div)) + " " + name)
            n %= div
    if n:
        p.append(three(n))
    return " ".join(p)


def amount_words(x: float) -> str:
    rupees = int(x)
    paise = int(round((x - rupees) * 100))
    s = "Rupees " + words(rupees)
    if paise:
        s += " and " + two(paise) + " Paise"
    return s + " Only"


# ---------------------------------------------------------------- GSTIN with valid checksum
CS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def gstin(state: str, pan: str, entity="1") -> str:
    base = f"{state}{pan}{entity}Z"
    total = 0
    for i, ch in enumerate(base):
        prod = CS.index(ch) * (1 if i % 2 == 0 else 2)
        total += prod // 36 + prod % 36
    return base + CS[(36 - total % 36) % 36]


PARTY_GSTIN = gstin("33", "AAATM1234C")

# ---------------------------------------------------------------- bill model
def compute(bill):
    """Returns lines with amounts, tax rows, totals (intra-state CGST+SGST unless bill['inter'])."""
    lines = []
    groups: dict[float, float] = {}
    for ln in bill["lines"]:
        if ln.get("qty") is not None and ln.get("rate") is not None:
            amt = r2(ln["qty"] * ln["rate"] * (1 - (ln.get("disc") or 0) / 100))
        else:
            amt = ln["amount"]
        lines.append({**ln, "amount": amt})
        g = ln.get("gst") or 0
        groups[g] = r2(groups.get(g, 0) + amt)
    main_rate = max(groups.items(), key=lambda kv: kv[1])[0] if groups else 0
    non_taxable = 0.0
    for c in bill.get("charges", []):
        if c["taxable"]:
            g = c.get("gst", main_rate)
            groups[g] = r2(groups.get(g, 0) + c["amount"])
        else:
            non_taxable = r2(non_taxable + c["amount"])
    rows = []
    for rate in sorted(groups):
        tx = groups[rate]
        if bill.get("inter"):
            rows.append({"rate": rate, "taxable": tx, "cgst": 0.0, "sgst": 0.0, "igst": r2(tx * rate / 100)})
        else:
            half = r2(tx * rate / 200)
            rows.append({"rate": rate, "taxable": tx, "cgst": half, "sgst": half, "igst": 0.0})
    subtotal = r2(sum(l["amount"] for l in lines))
    cgst = r2(sum(r["cgst"] for r in rows))
    sgst = r2(sum(r["sgst"] for r in rows))
    igst = r2(sum(r["igst"] for r in rows))
    before = r2(sum(r["taxable"] for r in rows) + non_taxable + cgst + sgst + igst)
    grand = float(Decimal(str(before)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return {"lines": lines, "rows": rows, "subtotal": subtotal, "cgst": cgst, "sgst": sgst, "igst": igst, "roundOff": r2(grand - before), "grand": grand}


def expected_json(bill, calc, pages):
    h = bill["header"]
    return {
        "header": {k: v for k, v in {
            "vendorName": h["vendorName"],
            "vendorGstin": h.get("vendorGstin"),
            "billNo": h["billNo"],
            "billDate": h["billDateIso"],
            "vehicleNo": h.get("vehicleNo"),
            "partyGstin": h.get("partyGstin"),
        }.items() if v},
        "lines": [
            {k: v for k, v in {
                "description": (l["desc_ta"] + " " + l["desc"]) if l.get("desc_ta") else l["desc"],
                "hsn": l.get("hsn"),
                "unit": l.get("unit"),
                "qty": l.get("qty"),
                "rate": l.get("rate"),
                "amount": l["amount"],
                "gstRate": l.get("gst"),
            }.items() if v is not None}
            for l in calc["lines"]
        ],
        "charges": [{"label": c["label"], "amount": c["amount"], "taxable": c["taxable"]} for c in bill.get("charges", [])],
        "printed": {"grandTotal": calc["grand"], "cgst": calc["cgst"], "sgst": calc["sgst"], "igst": calc["igst"], "roundOff": calc["roundOff"]},
        "confidence": {},
        "pages": pages,
    }


# ---------------------------------------------------------------- PDF drawing
class Pdf:
    def __init__(self):
        self.doc = fitz.open()
        self.page = None

    def new_page(self):
        self.page = self.doc.new_page(width=595, height=842)
        return self.page

    def text(self, x, y, s, size=9, bold=False, right=False, font=None):
        fontfile = font or (NOTO_B if bold else NOTO)
        fname = "nb" if bold else "nr"
        if font:
            fname = "nt"
        if right:
            w = fitz.Font(fontfile=fontfile).text_length(s, fontsize=size)
            x = x - w
        self.page.insert_text((x, y), s, fontsize=size, fontname=fname, fontfile=fontfile)

    def html(self, rect, html, css="* {font-family: sans-serif; font-size: 9pt;}"):
        self.page.insert_htmlbox(fitz.Rect(*rect), html, css=css)

    def line(self, x0, y0, x1, y1, w=0.6):
        self.page.draw_line((x0, y0), (x1, y1), width=w)

    def rect(self, x0, y0, x1, y1, w=0.6):
        self.page.draw_rect(fitz.Rect(x0, y0, x1, y1), width=w)

    def save(self, path):
        self.doc.save(path, garbage=3, deflate=True)


COLS = [("S.No", 40, "l"), ("Description of Goods", 70, "l"), ("HSN", 280, "l"), ("Qty", 360, "r"), ("Unit", 368, "l"), ("Rate", 450, "r"), ("Amount", 550, "r")]


def draw_invoice_header(p: Pdf, bill, title="TAX INVOICE", tamil_vendor=None):
    h = bill["header"]
    p.rect(30, 30, 565, 812)
    if tamil_vendor:
        p.html((40, 34, 400, 56), f'<b style="font-size:15pt">{tamil_vendor}</b>', css="* {font-family: sans-serif;}")
        p.text(40, 70, h["vendorName"], 13, bold=True)
        y = 84
    else:
        p.text(40, 52, h["vendorName"], 15, bold=True)
        y = 66
    for ln in h["address"].split("\n"):
        p.text(40, y, ln, 8.5)
        y += 11
    p.text(40, y, f"Phone: {h['phone']}", 8.5)
    y += 11
    if h.get("vendorGstin"):
        p.text(40, y, f"GSTIN: {h['vendorGstin']}", 9, bold=True)
        y += 12
    p.text(297, y + 14, title, 12, bold=True)
    y += 22
    p.line(30, y, 565, y)
    y += 14
    p.text(40, y, f"Invoice No: {h['billNo']}", 9, bold=True)
    p.text(380, y, f"Date: {h['billDate']}", 9, bold=True)
    y += 13
    if h.get("vehicleNo"):
        p.text(380, y, f"Vehicle No: {h['vehicleNo']}", 9)
    p.text(40, y, "Billed To:", 9, bold=True)
    y += 12
    for ln in ["Amrita Vidyalayam", "Site office, Nagercoil, Kanyakumari Dist."]:
        p.text(40, y, ln, 9)
        y += 11
    if h.get("partyGstin"):
        p.text(40, y, f"Party GSTIN: {h['partyGstin']}", 9)
        y += 11
    y += 4
    p.line(30, y, 565, y)
    return y


def draw_table_header(p: Pdf, y, cols=COLS):
    y += 13
    for name, x, al in cols:
        p.text(x, y, name, 8.5, bold=True, right=(al == "r"))
    y += 5
    p.line(30, y, 565, y)
    return y + 12


def draw_line_row(p: Pdf, y, i, l, cols=COLS, tamil=False):
    vals = {
        "S.No": str(i),
        "Description of Goods": l["desc"],
        "Particulars": l["desc"],
        "HSN": l.get("hsn", ""),
        "Qty": f"{l['qty']:.2f}" if l.get("qty") is not None else "",
        "Unit": l.get("unit", "") or "",
        "Rate": money(l["rate"]) if l.get("rate") is not None else "",
        "GST%": f"{l.get('gst', 0):g}%",
        "Disc%": f"{l.get('disc', 0):g}" if l.get("disc") else "",
        "Amount": money(l["amount"]),
    }
    for name, x, al in cols:
        v = vals.get(name, "")
        if not v:
            continue
        if tamil and name in ("Description of Goods", "Particulars") and l.get("desc_ta"):
            p.html((x, y - 9, x + 200, y + 4), f'{l["desc_ta"]} {l["desc"]}')
            continue
        p.text(x, y, v, 8.5, right=(al == "r"))
    return y + 15


def draw_totals(p: Pdf, y, bill, calc, show_rows=True):
    p.line(30, y - 6, 565, y - 6)
    y += 6
    p.text(450, y, "Sub Total", 9, right=True)
    p.text(550, y, money(calc["subtotal"]), 9, right=True)
    y += 14
    for c in bill.get("charges", []):
        if c["taxable"]:
            p.text(450, y, c["label"], 9, right=True)
            p.text(550, y, money(c["amount"]), 9, right=True)
            y += 13
    if show_rows and len(calc["rows"]) > 1:
        y += 4
        p.text(60, y, "GST Rate", 8, bold=True)
        p.text(170, y, "Taxable Value", 8, bold=True, right=True)
        p.text(250, y, "CGST", 8, bold=True, right=True)
        p.text(320, y, "SGST", 8, bold=True, right=True)
        y += 11
        for r in calc["rows"]:
            p.text(60, y, f"{r['rate']:g}%", 8)
            p.text(170, y, money(r["taxable"]), 8, right=True)
            p.text(250, y, money(r["cgst"]), 8, right=True)
            p.text(320, y, money(r["sgst"]), 8, right=True)
            y += 11
        y -= 11 * len(calc["rows"]) + 11
    ty = y
    if bill.get("inter"):
        for r in calc["rows"]:
            p.text(450, ty, f"IGST @ {r['rate']:g}%", 9, right=True)
            p.text(550, ty, money(r["igst"]), 9, right=True)
            ty += 13
    else:
        for r in calc["rows"]:
            if r["rate"] == 0:
                continue
            p.text(450, ty, f"CGST @ {r['rate']/2:g}%", 9, right=True)
            p.text(550, ty, money(r["cgst"]), 9, right=True)
            ty += 13
            p.text(450, ty, f"SGST @ {r['rate']/2:g}%", 9, right=True)
            p.text(550, ty, money(r["sgst"]), 9, right=True)
            ty += 13
    for c in bill.get("charges", []):
        if not c["taxable"]:
            p.text(450, ty, c["label"], 9, right=True)
            p.text(550, ty, money(c["amount"]), 9, right=True)
            ty += 13
    p.text(450, ty, "Round Off", 9, right=True)
    p.text(550, ty, money(calc["roundOff"]), 9, right=True)
    ty += 15
    p.line(330, ty - 10, 565, ty - 10)
    p.text(450, ty + 2, "Grand Total", 10.5, bold=True, right=True)
    p.text(550, ty + 2, money(calc["grand"]), 10.5, bold=True, right=True)
    ty += 22
    p.text(40, ty, amount_words(calc["grand"]), 8.5, bold=True)
    ty += 30
    p.text(420, ty, f"For {bill['header']['vendorName']}", 8.5)
    p.text(440, ty + 30, "Authorised Signatory", 8.5)
    return ty


def draw_bill(p: Pdf, bill, title="TAX INVOICE", split_after=None, tamil=False, cols=COLS, tamil_vendor=None):
    """Draws one bill. split_after=k puts lines k.. on a second page with the tax summary only there."""
    calc = compute(bill)
    pages = []
    p.new_page()
    pages.append(p.doc.page_count)
    y = draw_invoice_header(p, bill, title, tamil_vendor=tamil_vendor)
    y = draw_table_header(p, y, cols)
    for i, l in enumerate(calc["lines"], 1):
        if split_after and i == split_after + 1:
            p.text(297, 790, "Continued on next page...", 8)
            p.new_page()
            pages.append(p.doc.page_count)
            y = draw_invoice_header(p, bill, title, tamil_vendor=tamil_vendor)
            y = draw_table_header(p, y, cols)
        y = draw_line_row(p, y, i, l, cols, tamil=tamil)
    draw_totals(p, y + 4, bill, calc)
    return calc, pages


# ---------------------------------------------------------------- fixture definitions
HW_VENDOR = {
    "vendorName": "Sri Murugan Hardwares",
    "address": "12, Main Road, Vadasery\nNagercoil - 629001, Kanyakumari Dist.",
    "phone": "94430 12345",
    "vendorGstin": gstin("33", "ABCPM4521K"),
    "partyGstin": PARTY_GSTIN,
}

HW_ITEMS = [
    ("PVC Pipe 4 inch 6kg", "3917", "NOS", 450.0, 18),
    ("PVC Elbow 4 inch", "3917", "NOS", 85.0, 18),
    ("Binding Wire", "7217", "KG", 92.0, 18),
    ("Jute Bag", "6305", "NOS", 38.0, 5),
    ("Cement OPC 53 Grade", "2523", "BAG", 395.0, 28),
    ("MS Nails 3 inch", "7317", "KG", 110.0, 18),
    ("Teak Door Handle", "8302", "NOS", 240.0, 18),
    ("Coir Rope", "5607", "KG", 75.0, 5),
    ("Waterproof Compound 1L", "3824", "LTR", 310.0, 18),
    ("Paint Brush 4 inch", "9603", "NOS", 120.0, 18),
    ("River Sand (per bag)", "2505", "BAG", 65.0, 5),
    ("Hacksaw Blade", "8202", "NOS", 45.0, 18),
]


def hw_bill(no, date_disp, date_iso, n_lines, vehicle=None, seed=0):
    rnd = random.Random(seed)
    items = rnd.sample(HW_ITEMS, n_lines)
    lines = []
    for desc, hsn, unit, rate, gst in items:
        qty = float(rnd.choice([2, 4, 5, 10, 12, 15, 20, 25, 40]))
        lines.append({"desc": desc, "hsn": hsn, "unit": unit, "qty": qty, "rate": rate, "gst": gst})
    return {"header": {**HW_VENDOR, "billNo": no, "billDate": date_disp, "billDateIso": date_iso, "vehicleNo": vehicle}, "lines": lines}


def make_hardware_multi():
    """8 pages, 6 invoices; invoice 4 spans pages 4-5, invoice 6 spans pages 7-8 (tax summary on last page)."""
    bills = [
        hw_bill("SMH/2526/1041", "02/04/2026", "2026-04-02", 4, seed=1),
        hw_bill("SMH/2526/1047", "05/04/2026", "2026-04-05", 3, "TN74 AK 2231", seed=2),
        hw_bill("SMH/2526/1052", "07/04/2026", "2026-04-07", 5, seed=3),
        hw_bill("SMH/2526/1060", "10/04/2026", "2026-04-10", 12, "TN74 Z 5512", seed=4),
        hw_bill("SMH/2526/1066", "14/04/2026", "2026-04-14", 2, seed=5),
        hw_bill("SMH/2526/1071", "18/04/2026", "2026-04-18", 11, seed=6),
    ]
    p = Pdf()
    expected = []
    for i, b in enumerate(bills):
        split = 7 if i in (3, 5) else None
        calc, pages = draw_bill(p, b, split_after=split)
        expected.append(expected_json(b, calc, pages))
    path = os.path.join(FILES, "hardware_multi.pdf")
    p.save(path)
    write_expected("hardware_multi.pdf", expected, layout="Hardware GST invoices, 6 bills in 8 pages, 2 multi-page", kind="typed")
    return path, expected


def to_scan(src_pdf, dst_pdf, angle_range=1.2, noise=10, dpi=200):
    """Rasterise each page, rotate slightly, add noise and blur, re-wrap as an image-only PDF."""
    src = fitz.open(src_pdf)
    out = fitz.open()
    for page in src:
        pix = page.get_pixmap(matrix=fitz.Matrix(dpi / 72, dpi / 72), colorspace=fitz.csGRAY)
        img = Image.frombytes("L", (pix.width, pix.height), pix.samples)
        img = img.rotate(random.uniform(-angle_range, angle_range), resample=Image.BICUBIC, expand=False, fillcolor=255)
        arr = np.array(img).astype(np.int16)
        arr = arr + np.random.normal(0, noise, arr.shape).astype(np.int16)
        arr = np.clip(arr * 0.92 + 14, 0, 255).astype(np.uint8)
        img = Image.fromarray(arr).filter(ImageFilter.GaussianBlur(0.5))
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=70)
        pg = out.new_page(width=page.rect.width, height=page.rect.height)
        pg.insert_image(pg.rect, stream=buf.getvalue())
    out.save(dst_pdf, garbage=3, deflate=True)


TIMBER_COLS = [("S.No", 40, "l"), ("Particulars", 70, "l"), ("HSN", 280, "l"), ("Qty", 360, "r"), ("Unit", 368, "l"), ("Rate", 450, "r"), ("Amount", 550, "r")]


def make_timber():
    vendor = {
        "vendorName": "Kanyakumari Timber Depot",
        "address": "45, Court Road, Thuckalay\nKanyakumari Dist. - 629175",
        "phone": "04651 252525",
        "vendorGstin": gstin("33", "AFKPT7788L"),
        "partyGstin": PARTY_GSTIN,
    }
    bill = {
        "header": {**vendor, "billNo": "KTD-318", "billDate": "21-04-2026", "billDateIso": "2026-04-21", "vehicleNo": "TN75 B 4410"},
        "lines": [
            {"desc": "Country Teak Wood 5x4 sizes", "hsn": "4407", "unit": "CFT", "qty": 12.5, "rate": 2400.0, "gst": 18},
            {"desc": "Venteak Planks 1 inch", "hsn": "4407", "unit": "CFT", "qty": 8.75, "rate": 1650.0, "gst": 18},
            {"desc": "Sawing Charges 90/CFT", "hsn": "998898", "unit": "CFT", "qty": 21.25, "rate": 90.0, "gst": 18},
        ],
        "charges": [
            {"label": "Transportation", "amount": 1500.0, "taxable": True},
            {"label": "Labour Charges", "amount": 800.0, "taxable": True},
        ],
    }
    p = Pdf()
    calc, pages = draw_bill(p, bill, title="TAX INVOICE", cols=TIMBER_COLS)
    p.save(os.path.join(FILES, "timber_bill.pdf"))
    write_expected("timber_bill.pdf", [expected_json(bill, calc, pages)], layout="Timber bill: CFT x rate, sawing, transport, labour, SGST 9 + CGST 9", kind="typed")

    quote = {
        "header": {**vendor, "billNo": "Q-77", "billDate": "15.04.2026", "billDateIso": "2026-04-15"},
        "lines": [
            {"desc": "Country Teak Wood 5x4 sizes", "hsn": "4407", "unit": "CFT", "qty": 12.5, "rate": 2450.0, "gst": 18},
            {"desc": "Sawing and planing (lump sum)", "amount": 2000.0, "gst": 18},
            {"desc": "Transportation to site (lump sum)", "amount": 1500.0, "gst": 18},
        ],
    }
    p = Pdf()
    calc, pages = draw_bill(p, quote, title="QUOTATION", cols=TIMBER_COLS)
    p.save(os.path.join(FILES, "timber_quotation.pdf"))
    write_expected("timber_quotation.pdf", [expected_json(quote, calc, pages)], layout="Timber quotation with lump-sum lines", kind="typed", doc_kind="QUOTATION")


def make_tamil_mixed():
    vendor = {
        "vendorName": "Sri Lakshmi Electricals",
        "address": "8, Car Street, Kottar\nNagercoil - 629002",
        "phone": "98431 77889",
        "vendorGstin": gstin("33", "BQLPS3390D"),
        "partyGstin": PARTY_GSTIN,
    }
    bill = {
        "header": {**vendor, "billNo": "SLE/889", "billDate": "28/04/2026", "billDateIso": "2026-04-28"},
        "lines": [
            {"desc": "LED Tube Light 20W", "desc_ta": "எல்இடி விளக்கு", "hsn": "9405", "unit": "NOS", "qty": 24.0, "rate": 210.0, "gst": 18},
            {"desc": "Copper Wire 2.5 sqmm", "desc_ta": "செப்பு கம்பி", "hsn": "8544", "unit": "MTR", "qty": 180.0, "rate": 32.5, "gst": 18},
            {"desc": "Ceiling Fan 1200mm", "desc_ta": "மின்விசிறி", "hsn": "8414", "unit": "NOS", "qty": 6.0, "rate": 1850.0, "gst": 18, "disc": 5},
        ],
    }
    cols = [("S.No", 40, "l"), ("Description of Goods", 70, "l"), ("HSN", 262, "l"), ("Qty", 330, "r"), ("Unit", 336, "l"), ("Rate", 418, "r"), ("Disc%", 462, "r"), ("Amount", 550, "r")]
    p = Pdf()
    calc, pages = draw_bill(p, bill, tamil=True, tamil_vendor="ஸ்ரீ லட்சுமி எலக்ட்ரிக்கல்ஸ்", cols=cols)
    p.save(os.path.join(FILES, "tamil_mixed.pdf"))
    write_expected("tamil_mixed.pdf", [expected_json(bill, calc, pages)], layout="Tamil + English mixed bill with discount", kind="typed")


def make_photo():
    """Phone photo of a one-page bill: perspective-ish rotation, uneven light, JPEG."""
    vendor = {
        "vendorName": "Nagercoil Steel Centre",
        "address": "102, KP Road\nNagercoil - 629001",
        "phone": "94422 30303",
        "vendorGstin": gstin("33", "CDEPN5566Q"),
        "partyGstin": PARTY_GSTIN,
    }
    bill = {
        "header": {**vendor, "billNo": "NSC 2207", "billDate": "30/04/2026", "billDateIso": "2026-04-30"},
        "lines": [
            {"desc": "TMT Bar 12mm", "hsn": "7214", "unit": "KG", "qty": 450.0, "rate": 68.0, "gst": 18},
            {"desc": "TMT Bar 8mm", "hsn": "7214", "unit": "KG", "qty": 220.0, "rate": 70.0, "gst": 18},
            {"desc": "Binding Wire", "hsn": "7217", "unit": "KG", "qty": 25.0, "rate": 92.0, "gst": 18},
        ],
    }
    p = Pdf()
    calc, pages = draw_bill(p, bill)
    pix = p.doc[0].get_pixmap(matrix=fitz.Matrix(2.2, 2.2))
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    img = img.rotate(2.2, resample=Image.BICUBIC, expand=True, fillcolor=(205, 200, 190))
    arr = np.array(img).astype(np.float32)
    h, w = arr.shape[:2]
    grad = np.linspace(1.0, 0.82, w)[None, :, None]
    arr = np.clip(arr * grad + np.random.normal(0, 6, arr.shape), 0, 255).astype(np.uint8)
    Image.fromarray(arr).save(os.path.join(FILES, "photo_bill.jpg"), quality=78)
    write_expected("photo_bill.jpg", [expected_json(bill, calc, [1])], layout="Phone photo, slight rotation, uneven light", kind="photo")


def make_docx_wo():
    from docx import Document
    from docx.shared import Pt

    bill = {
        "header": {
            "vendorName": "Sakthi Earth Movers",
            "vendorGstin": gstin("33", "AJXPS9012R"),
            "billNo": "AVKK/WO/25-26/0042",
            "billDate": "12-03-2026",
            "billDateIso": "2026-03-12",
        },
        "lines": [
            {"desc": "JCB 3DX machine hire", "unit": "DAY", "qty": 71.5, "rate": 3500.0, "gst": 18},
            {"desc": "Operator batta", "unit": "DAY", "qty": 71.5, "rate": 300.0, "gst": 18},
            {"desc": "Transport of machine to site (lump sum)", "amount": 5000.0, "gst": 18},
        ],
    }
    calc = compute(bill)
    d = Document()
    st = d.styles["Normal"]
    st.font.name = "Arial"
    st.font.size = Pt(10)
    d.add_paragraph("AMRITA VIDYALAYAM")
    d.add_paragraph("Managed by Mata Amritanandamayi Math")
    d.add_paragraph("Nagercoil, Kanyakumari District, Tamil Nadu")
    d.add_paragraph("WORK ORDER")
    d.add_paragraph(f"WO No: {bill['header']['billNo']}    Date: {bill['header']['billDate']}")
    d.add_paragraph("To: Sakthi Earth Movers, 5 Bypass Road, Nagercoil")
    d.add_paragraph(f"Vendor GSTIN: {bill['header']['vendorGstin']}")
    d.add_paragraph("Period: 01-01-2026 to 12-03-2026 (71.50 days)")
    t = d.add_table(rows=1, cols=6)
    for i, h in enumerate(["S.No", "Description", "Unit", "Qty", "Rate", "Amount"]):
        t.rows[0].cells[i].text = h
    for i, l in enumerate(calc["lines"], 1):
        r = t.add_row().cells
        r[0].text = str(i)
        r[1].text = l["desc"]
        r[2].text = l.get("unit", "") or "LS"
        r[3].text = f"{l['qty']:.2f}" if l.get("qty") is not None else ""
        r[4].text = money(l["rate"]) if l.get("rate") is not None else ""
        r[5].text = money(l["amount"])
    rows = [("Sub Total", calc["subtotal"]), ("CGST @ 9%", calc["cgst"]), ("SGST @ 9%", calc["sgst"]), ("Round Off", calc["roundOff"]), ("Grand Total", calc["grand"])]
    for label, v in rows:
        r = t.add_row().cells
        r[4].text = label
        r[5].text = money(v)
    d.add_paragraph(amount_words(calc["grand"]))
    d.add_paragraph("For Amrita Vidyalayam")
    d.add_paragraph("Authorised Signatory")
    d.save(os.path.join(FILES, "machine_wo.docx"))
    exp = expected_json(bill, calc, [1])
    write_expected("machine_wo.docx", [exp], layout="DOCX work order: machine hire 71.50 days, operator batta, lump-sum transport", kind="docx", doc_kind="WORK_ORDER")


def write_expected(fname, bills, layout, kind, doc_kind="BILL"):
    with open(os.path.join(EXPECTED, fname + ".json"), "w", encoding="utf8") as f:
        json.dump({"file": fname, "synthetic": True, "layout": layout, "kind": kind, "docKind": doc_kind, "bills": bills}, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    path, expected = make_hardware_multi()
    to_scan(path, os.path.join(FILES, "hardware_multi_scan.pdf"))
    write_expected("hardware_multi_scan.pdf", expected, layout="Scanned copy of hardware_multi.pdf (rotation, noise, blur)", kind="scan")
    make_timber()
    make_tamil_mixed()
    make_photo()
    make_docx_wo()
    print("fixtures written to", OUT)
