#!/usr/bin/env python3
"""
wiki_pdf.py - Zero-dependency pure-Python PDF 1.4 renderer for BenchBear Wiki articles.

Converts project Markdown summaries (headings, paragraphs, lists, fenced code blocks,
tables, blockquotes, and rules) into clean, multi-page US Letter PDFs.
"""
import os
import re
import struct
import zlib
from typing import Callable, Dict, List, Optional, Tuple

PAGE_W = 612.0
PAGE_H = 792.0
MARGIN_X = 54.0
CONTENT_W = PAGE_W - (MARGIN_X * 2.0)  # 504 pt
TOP_Y = PAGE_H - 54.0  # 738 pt
BOTTOM_Y = 58.0

_CHAR_MAP = {
    "\u2014": "-",
    "\u2013": "-",
    "\u2012": "-",
    "\u2212": "-",
    "\u2192": "->",
    "\u2190": "<-",
    "\u2194": "<->",
    "\u2018": "'",
    "\u2019": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2026": "...",
    "\u2022": "-",
    "\u00b7": "-",
    "\u00d7": "x",
    "\u00a0": " ",
}

_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_ALT_ATTR_RE = re.compile(r"""\balt\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE)
_SRC_ATTR_RE = re.compile(r"""\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE)
_MD_IMG_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+[^)]*)?\)")
_HTML_TAG_RE = re.compile(r"</?[a-zA-Z][^>]*>")
_IMAGE_CAPTION_RE = re.compile(r"\.(?:png|jpe?g|gif|webp|svg)$", re.IGNORECASE)


def _clean_pdf_text(s: str) -> str:
    """Normalizes Unicode punctuation and strips unsupported/emoji glyphs to safe ASCII."""
    out: List[str] = []
    for ch in str(s or ""):
        if ch in _CHAR_MAP:
            out.append(_CHAR_MAP[ch])
        elif ch == "\t":
            out.append("  ")
        elif 32 <= ord(ch) <= 126:
            out.append(ch)
        else:
            # Replace unmapped non-ASCII glyphs conservatively without injecting control bytes
            if ord(ch) > 127:
                continue
    return "".join(out)


def _pdf_escape(s: str) -> str:
    cleaned = _clean_pdf_text(s)
    return (
        cleaned.replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
    )


def _strip_inline_md(s: str) -> str:
    text = str(s or "")

    def _img_repl(m: re.Match) -> str:
        alt_m = _ALT_ATTR_RE.search(m.group(0))
        alt = (alt_m.group(1) or alt_m.group(2) or "").strip() if alt_m else ""
        return f"[Image: {alt}]" if alt else "[Image]"

    text = _IMG_TAG_RE.sub(_img_repl, text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]+\)", lambda m: f"[Image: {m.group(1).strip()}]" if m.group(1).strip() else "[Image]", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
    text = re.sub(r"__([^_]+)__", r"\1", text)
    text = re.sub(r"(?<!\w)\*([^*\n]+)\*(?!\w)", r"\1", text)
    text = re.sub(r"(?<!\w)_([^_\n]+)_(?!\w)", r"\1", text)
    text = _HTML_TAG_RE.sub("", text)
    return _clean_pdf_text(text).strip()


def _wrap_text(text: str, max_chars: int) -> List[str]:
    clean = _clean_pdf_text(text).strip()
    if not clean:
        return []
    width = max(12, max_chars)
    words = clean.split()
    lines: List[str] = []
    cur = ""
    for word in words:
        if len(word) > width:
            if cur:
                lines.append(cur)
                cur = ""
            rest = word
            while len(rest) > width:
                lines.append(rest[:width])
                rest = rest[width:]
            cur = rest
            continue
        candidate = word if not cur else f"{cur} {word}"
        if len(candidate) <= width:
            cur = candidate
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def _truncate_chars(text: str, max_chars: int) -> str:
    clean = _clean_pdf_text(text).strip()
    if len(clean) <= max_chars:
        return clean
    if max_chars <= 3:
        return clean[:max_chars]
    return clean[: max_chars - 3] + "..."


def _strip_frontmatter(md_text: str) -> List[str]:
    lines = md_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if lines and lines[0].strip() == "---":
        for i in range(1, min(len(lines), 40)):
            if lines[i].strip() == "---":
                return lines[i + 1 :]
    return lines


def _is_table_row(line: str) -> bool:
    s = line.strip()
    return s.startswith("|") and s.count("|") >= 2


def _is_table_sep(line: str) -> bool:
    s = line.strip()
    if "|" not in s:
        return False
    cells = [c.strip() for c in s.strip("|").split("|")]
    return bool(cells) and all(re.match(r"^:?-{2,}:?$", c) for c in cells if c or len(cells) > 1)


def _split_table_cells(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [_strip_inline_md(c.strip()) for c in re.split(r"(?<!\\)\|", s)]


def _extract_image_refs(line: str) -> Tuple[List[Tuple[str, str]], str]:
    """Removes image tags from a line and returns [(src, alt), ...] plus the remaining text."""
    refs: List[Tuple[str, str]] = []

    def _html_repl(m: re.Match) -> str:
        tag = m.group(0)
        src_m = _SRC_ATTR_RE.search(tag)
        alt_m = _ALT_ATTR_RE.search(tag)
        src = (src_m.group(1) or src_m.group(2) or "").strip() if src_m else ""
        alt = (alt_m.group(1) or alt_m.group(2) or "").strip() if alt_m else ""
        if src:
            refs.append((src, alt))
        return " "

    def _md_repl(m: re.Match) -> str:
        src = (m.group(2) or "").strip()
        alt = (m.group(1) or "").strip()
        if src:
            refs.append((src, alt))
        return " "

    text = _IMG_TAG_RE.sub(_html_repl, line)
    text = _MD_IMG_RE.sub(_md_repl, text)
    return refs, text


def _is_image_caption(text: str, alts: List[str]) -> bool:
    """True when leftover gallery text is just the image name or caption."""
    clean = text.strip().lower()
    if not clean:
        return True
    if clean in {a.strip().lower() for a in alts if a.strip()}:
        return True
    return bool(_IMAGE_CAPTION_RE.search(clean))


class _PdfImage:
    def __init__(
        self,
        width: int,
        height: int,
        data: bytes,
        filter_name: str = "FlateDecode",
        color_space: str = "DeviceRGB",
        decode: Optional[str] = None,
    ):
        self.name = ""
        self.width = int(width)
        self.height = int(height)
        self.data = data
        self.filter_name = filter_name
        self.color_space = color_space
        self.decode = decode

    def object_bytes(self, obj_num: int) -> bytes:
        decode = f" /Decode [{self.decode}]" if self.decode else ""
        head = (
            f"{obj_num} 0 obj\n"
            f"<< /Type /XObject /Subtype /Image /Width {self.width} /Height {self.height} "
            f"/ColorSpace /{self.color_space} /BitsPerComponent 8 "
            f"/Filter /{self.filter_name}{decode} /Length {len(self.data)} >>\nstream\n"
        ).encode("ascii")
        return head + self.data + b"\nendstream\nendobj\n"


def _jpeg_image(data: bytes) -> Optional[_PdfImage]:
    """Reads JPEG dimensions and embeds the original JPEG stream."""
    try:
        pos = 2
        width = height = components = 0
        while pos + 4 <= len(data):
            if data[pos] != 0xFF:
                pos += 1
                continue
            marker = data[pos + 1]
            pos += 2
            if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7 or marker == 0x01:
                continue
            if pos + 2 > len(data):
                break
            seg_len = struct.unpack(">H", data[pos : pos + 2])[0]
            if seg_len < 2 or pos + seg_len > len(data):
                break
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                if seg_len >= 8:
                    height = struct.unpack(">H", data[pos + 3 : pos + 5])[0]
                    width = struct.unpack(">H", data[pos + 5 : pos + 7])[0]
                    components = data[pos + 7]
                break
            pos += seg_len
        if width <= 0 or height <= 0 or components not in (1, 3, 4):
            return None
        color_space = {1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK"}[components]
        decode = "1 0 1 0 1 0 1 0" if components == 4 else None
        return _PdfImage(width, height, data, "DCTDecode", color_space, decode)
    except Exception:
        return None


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def _png_image(data: bytes) -> Optional[_PdfImage]:
    """Decodes a non-interlaced 8-bit PNG into RGB and flate-compresses it."""
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    try:
        pos = 8
        width = height = bit_depth = color_type = interlace = 0
        idat: List[bytes] = []
        palette: Optional[bytes] = None
        transparency: Optional[bytes] = None
        while pos + 8 <= len(data):
            length = struct.unpack(">I", data[pos : pos + 4])[0]
            ctype = data[pos + 4 : pos + 8]
            body = data[pos + 8 : pos + 8 + length]
            pos += 12 + length
            if ctype == b"IHDR":
                width, height, bit_depth, color_type, _comp, _filt, interlace = struct.unpack(">IIBBBBB", body[:13])
            elif ctype == b"PLTE":
                palette = body
            elif ctype == b"tRNS":
                transparency = body
            elif ctype == b"IDAT":
                idat.append(body)
            elif ctype == b"IEND":
                break
        channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color_type)
        if width <= 0 or height <= 0 or bit_depth != 8 or interlace != 0 or not channels or not idat:
            return None
        if color_type == 3 and not palette:
            return None
        raw = zlib.decompress(b"".join(idat))
        stride = width * channels
        if len(raw) < height * (stride + 1):
            return None
        prev = bytearray(stride)
        rgb = bytearray(width * height * 3)
        out = 0
        off = 0
        for _y in range(height):
            filt = raw[off]
            off += 1
            row = bytearray(raw[off : off + stride])
            off += stride
            if filt == 1:
                for i in range(stride):
                    row[i] = (row[i] + (row[i - channels] if i >= channels else 0)) & 0xFF
            elif filt == 2:
                for i in range(stride):
                    row[i] = (row[i] + prev[i]) & 0xFF
            elif filt == 3:
                for i in range(stride):
                    left = row[i - channels] if i >= channels else 0
                    row[i] = (row[i] + ((left + prev[i]) // 2)) & 0xFF
            elif filt == 4:
                for i in range(stride):
                    left = row[i - channels] if i >= channels else 0
                    up_left = prev[i - channels] if i >= channels else 0
                    row[i] = (row[i] + _paeth(left, prev[i], up_left)) & 0xFF
            elif filt != 0:
                return None

            for x in range(width):
                if color_type == 0:
                    r = g = b = row[x]
                    a = 255
                elif color_type == 2:
                    base = x * 3
                    r, g, b, a = row[base], row[base + 1], row[base + 2], 255
                elif color_type == 3:
                    idx = row[x]
                    base = idx * 3
                    if palette is None or base + 2 >= len(palette):
                        r = g = b = 0
                    else:
                        r, g, b = palette[base], palette[base + 1], palette[base + 2]
                    a = transparency[idx] if transparency and idx < len(transparency) else 255
                elif color_type == 4:
                    base = x * 2
                    r = g = b = row[base]
                    a = row[base + 1]
                else:
                    base = x * 4
                    r, g, b, a = row[base], row[base + 1], row[base + 2], row[base + 3]
                if a != 255:
                    r = (r * a + 255 * (255 - a)) // 255
                    g = (g * a + 255 * (255 - a)) // 255
                    b = (b * a + 255 * (255 - a)) // 255
                rgb[out : out + 3] = bytes((r, g, b))
                out += 3
            prev = row
        return _PdfImage(width, height, zlib.compress(bytes(rgb)), "FlateDecode", "DeviceRGB")
    except Exception:
        return None


def _pillow_image(path: str) -> Optional[_PdfImage]:
    """Optional fallback for formats Pillow can read; resizes large photos."""
    try:
        from io import BytesIO
        from PIL import Image, ImageOps

        with Image.open(path) as im:
            im.load()
            im = ImageOps.exif_transpose(im)
            if im.mode in ("RGBA", "LA", "P", "PA"):
                im = im.convert("RGBA")
                bg = Image.new("RGB", im.size, (255, 255, 255))
                bg.paste(im, mask=im.getchannel("A"))
                im = bg
            else:
                im = im.convert("RGB")
            if max(im.size) > 1800:
                im.thumbnail((1800, 1800), Image.LANCZOS)
            buf = BytesIO()
            im.save(buf, format="JPEG", quality=88, optimize=True)
            return _PdfImage(im.width, im.height, buf.getvalue(), "DCTDecode", "DeviceRGB")
    except Exception:
        return None


def _svg_image(path: str) -> Optional[_PdfImage]:
    """Optional SVG support through rsvg-convert when it is installed."""
    try:
        import shutil
        import subprocess

        exe = shutil.which("rsvg-convert")
        if not exe:
            return None
        proc = subprocess.run([exe, "-f", "png", path], capture_output=True, timeout=15, check=True)
        return _png_image(proc.stdout)
    except Exception:
        return None


def _load_pdf_image(path: str) -> Optional[_PdfImage]:
    ext = os.path.splitext(path)[1].lower()
    if ext == ".svg":
        return _svg_image(path)
    img = _pillow_image(path)
    if img:
        return img
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return None
    if data.startswith(b"\xff\xd8"):
        return _jpeg_image(data)
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return _png_image(data)
    return None


class _PdfDocBuilder:
    def __init__(
        self,
        doc_title: str,
        category: str,
        updated_date: str,
        source_label: str,
        image_resolver: Optional[Callable[[str], Optional[str]]] = None,
    ):
        self.doc_title = _clean_pdf_text(doc_title) or "BenchBear Project Summary"
        self.category = _clean_pdf_text(category)
        self.updated_date = _clean_pdf_text(updated_date)
        self.source_label = _clean_pdf_text(source_label)
        self.image_resolver = image_resolver
        self.images_by_path: Dict[str, _PdfImage] = {}
        self.image_order: List[_PdfImage] = []
        self.pages: List[List[str]] = []
        self.y = TOP_Y
        self._start_page(first=True)

    def _cur(self) -> List[str]:
        return self.pages[-1]

    def _start_page(self, first: bool = False) -> None:
        self.pages.append([])
        if first:
            banner_h = 34.0
            banner_y = PAGE_H - 36.0 - banner_h
            # Dark Slate header bar + PCB Emerald accent rule
            self._cur().append(
                f"0.106 0.141 0.176 rg {MARGIN_X:.2f} {banner_y:.2f} {CONTENT_W:.2f} {banner_h:.2f} re f"
            )
            self._cur().append(
                f"0.145 0.757 0.420 rg {MARGIN_X:.2f} {banner_y - 2.5:.2f} {CONTENT_W:.2f} 2.5 re f"
            )
            self._text(
                MARGIN_X + 10.0,
                banner_y + 12.0,
                11.0,
                "/F2",
                "0.941 0.933 0.922",
                "BenchBear Project Summary",
            )
            meta_parts = [p for p in (self.category, self.source_label, f"Updated {self.updated_date}" if self.updated_date else "") if p]
            meta_str = _truncate_chars("  |  ".join(meta_parts), 52)
            if meta_str:
                est_w = len(meta_str) * 4.4
                self._text(
                    max(MARGIN_X + 190.0, PAGE_W - MARGIN_X - 10.0 - est_w),
                    banner_y + 13.0,
                    8.5,
                    "/F1",
                    "0.780 0.820 0.860",
                    meta_str,
                )
            self.y = banner_y - 22.0
        else:
            self.y = TOP_Y

    def ensure_space(self, needed: float) -> None:
        if self.y - needed < BOTTOM_Y:
            self._start_page(first=False)

    def _text(self, x: float, y: float, size: float, font: str, rgb: str, text: str) -> None:
        esc = _pdf_escape(text)
        if not esc:
            return
        self._cur().append(f"BT {font} {size:.2f} Tf {rgb} rg {x:.2f} {y:.2f} Td ({esc}) Tj ET")

    def _line(self, x1: float, y1: float, x2: float, y2: float, width: float, rgb: str) -> None:
        self._cur().append(f"{rgb} RG {width:.2f} w {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S")

    def _rect(self, x: float, y: float, w: float, h: float, fill_rgb: Optional[str] = None, stroke_rgb: Optional[str] = None) -> None:
        if fill_rgb and stroke_rgb:
            self._cur().append(f"{fill_rgb} rg {stroke_rgb} RG 0.50 w {x:.2f} {y:.2f} {w:.2f} {h:.2f} re B")
        elif fill_rgb:
            self._cur().append(f"{fill_rgb} rg {x:.2f} {y:.2f} {w:.2f} {h:.2f} re f")
        elif stroke_rgb:
            self._cur().append(f"{stroke_rgb} RG 0.50 w {x:.2f} {y:.2f} {w:.2f} {h:.2f} re S")

    def add_image(self, src: str, alt: str = "") -> None:
        if not self.image_resolver:
            return
        try:
            path = self.image_resolver(src)
        except Exception:
            path = None
        if not path or not os.path.isfile(path):
            return
        key = os.path.realpath(path)
        image = self.images_by_path.get(key)
        if image is None:
            image = _load_pdf_image(path)
            if image is None:
                return
            image.name = f"Im{len(self.image_order) + 1}"
            self.images_by_path[key] = image
            self.image_order.append(image)

        max_w = CONTENT_W
        max_h = 330.0
        scale = min(max_w / float(image.width), max_h / float(image.height), 1.0)
        draw_w = max(1.0, image.width * scale)
        draw_h = max(1.0, image.height * scale)
        self.ensure_space(draw_h + 18.0)
        x = MARGIN_X + (CONTENT_W - draw_w) / 2.0
        y = self.y - draw_h
        self._cur().append(f"q {draw_w:.2f} 0 0 {draw_h:.2f} {x:.2f} {y:.2f} cm /{image.name} Do Q")
        self.y = y - 8.0

        caption = _strip_inline_md(alt)
        if caption:
            self.ensure_space(11.0)
            self._text(MARGIN_X, self.y, 8.0, "/F1", "0.400 0.450 0.520", _truncate_chars(caption, 92))
            self.y -= 10.0
        self.y -= 3.0

    def add_heading(self, level: int, raw_text: str) -> None:
        clean = _strip_inline_md(raw_text)
        if not clean:
            return
        if level == 1:
            size, lead, max_chars = 16.5, 20.5, 56
            rgb = "0.106 0.141 0.176"
            lines = _wrap_text(clean, max_chars)
            self.ensure_space(len(lines) * lead + 14.0)
            for ln in lines:
                self._text(MARGIN_X, self.y, size, "/F2", rgb, ln)
                self.y -= lead
            self._line(MARGIN_X, self.y + 4.0, PAGE_W - MARGIN_X, self.y + 4.0, 1.0, "0.796 0.835 0.882")
            self.y -= 10.0
        elif level == 2:
            size, lead, max_chars = 12.5, 16.5, 72
            rgb = "0.086 0.396 0.204"
            lines = _wrap_text(clean, max_chars)
            self.y -= 4.0
            self.ensure_space(len(lines) * lead + 18.0)
            for ln in lines:
                self._text(MARGIN_X, self.y, size, "/F2", rgb, ln)
                self.y -= lead
            self._line(MARGIN_X, self.y + 4.0, PAGE_W - MARGIN_X, self.y + 4.0, 0.6, "0.820 0.855 0.898")
            self.y -= 8.0
        else:
            size, lead, max_chars = 10.8, 14.5, 82
            rgb = "0.118 0.161 0.231"
            lines = _wrap_text(clean, max_chars)
            self.y -= 2.0
            self.ensure_space(len(lines) * lead + 10.0)
            for ln in lines:
                self._text(MARGIN_X, self.y, size, "/F2", rgb, ln)
                self.y -= lead
            self.y -= 4.0

    def add_paragraph(self, raw_text: str, is_quote: bool = False) -> None:
        clean = _strip_inline_md(raw_text)
        if not clean:
            return
        max_chars = 84 if is_quote else 90
        indent = MARGIN_X + (12.0 if is_quote else 0.0)
        lines = _wrap_text(clean, max_chars)
        lead = 13.8
        for ln in lines:
            self.ensure_space(lead)
            if is_quote:
                self._line(MARGIN_X + 3.0, self.y - 2.0, MARGIN_X + 3.0, self.y + 10.0, 2.0, "0.145 0.757 0.420")
            self._text(indent, self.y, 10.0, "/F1", "0.180 0.220 0.275" if is_quote else "0.118 0.145 0.188", ln)
            self.y -= lead
        self.y -= 5.0

    def add_list_item(self, marker: str, raw_text: str) -> None:
        clean = _strip_inline_md(raw_text)
        if not clean:
            return
        lines = _wrap_text(clean, 84)
        lead = 13.5
        for idx, ln in enumerate(lines):
            self.ensure_space(lead)
            if idx == 0:
                self._text(MARGIN_X + 8.0, self.y, 9.8, "/F2", "0.086 0.396 0.204", marker)
            self._text(MARGIN_X + 24.0, self.y, 9.8, "/F1", "0.118 0.145 0.188", ln)
            self.y -= lead
        self.y -= 2.5

    def add_rule(self) -> None:
        self.y -= 4.0
        self.ensure_space(10.0)
        self._line(MARGIN_X, self.y, PAGE_W - MARGIN_X, self.y, 0.7, "0.800 0.835 0.878")
        self.y -= 10.0

    def add_code_block(self, code_lines: List[str]) -> None:
        if not code_lines:
            return
        wrapped_rows: List[str] = []
        for raw_ln in code_lines:
            clean = _clean_pdf_text(raw_ln).rstrip()
            if not clean:
                wrapped_rows.append("")
            else:
                while len(clean) > 88:
                    wrapped_rows.append(clean[:88])
                    clean = clean[88:]
                wrapped_rows.append(clean)

        lead = 11.2
        idx = 0
        while idx < len(wrapped_rows):
            avail = max(1, int((self.y - BOTTOM_Y - 12.0) // lead))
            if avail < 2 and len(wrapped_rows) - idx > 1:
                self._start_page(first=False)
                avail = max(1, int((self.y - BOTTOM_Y - 12.0) // lead))
            chunk = wrapped_rows[idx : idx + avail]
            box_h = len(chunk) * lead + 10.0
            box_bottom = self.y - box_h + 6.0
            self._rect(MARGIN_X, box_bottom, CONTENT_W, box_h, fill_rgb="0.945 0.961 0.976", stroke_rgb="0.820 0.855 0.898")
            ty = self.y - 4.0
            for ln in chunk:
                if ln:
                    self._text(MARGIN_X + 8.0, ty, 8.4, "/F3", "0.118 0.161 0.231", ln)
                ty -= lead
            self.y = box_bottom - 8.0
            idx += len(chunk)
            if idx < len(wrapped_rows):
                self._start_page(first=False)

    def add_table(self, header: List[str], rows: List[List[str]]) -> None:
        ncols = max([len(header)] + [len(r) for r in rows] + [1])
        col_w = CONTENT_W / float(ncols)
        max_cell_chars = max(8, int((col_w - 8.0) / 4.7))
        row_h = 16.5

        def draw_row(cells: List[str], is_head: bool, alt: bool) -> None:
            fill = "0.886 0.910 0.941" if is_head else ("0.973 0.980 0.988" if alt else "1.000 1.000 1.000")
            box_bottom = self.y - row_h + 4.0
            self._rect(MARGIN_X, box_bottom, CONTENT_W, row_h, fill_rgb=fill, stroke_rgb="0.796 0.835 0.882")
            for c_i in range(1, ncols):
                cx = MARGIN_X + c_i * col_w
                self._line(cx, box_bottom, cx, box_bottom + row_h, 0.4, "0.820 0.855 0.898")
            font = "/F2" if is_head else "/F1"
            rgb = "0.059 0.090 0.165" if is_head else "0.150 0.190 0.240"
            for c_i in range(ncols):
                val = cells[c_i] if c_i < len(cells) else ""
                clipped = _truncate_chars(val, max_cell_chars)
                self._text(MARGIN_X + c_i * col_w + 5.0, box_bottom + 5.0, 8.4, font, rgb, clipped)
            self.y = box_bottom - 1.0

        self.ensure_space(row_h * 2.0 + 6.0)
        draw_row(header, is_head=True, alt=False)
        for r_idx, row in enumerate(rows):
            if self.y - row_h < BOTTOM_Y:
                self._start_page(first=False)
                draw_row(header, is_head=True, alt=False)
            draw_row(row, is_head=False, alt=(r_idx % 2 == 1))
        self.y -= 8.0

    def finalize_bytes(self) -> bytes:
        total = len(self.pages)
        title_foot = _truncate_chars(f"BenchBear  |  {self.doc_title}", 72)
        streams: List[bytes] = []
        for idx, cmds in enumerate(self.pages, 1):
            foot_cmds = list(cmds)
            foot_cmds.append(
                f"0.820 0.855 0.898 RG 0.50 w {MARGIN_X:.2f} 40.00 m {PAGE_W - MARGIN_X:.2f} 40.00 l S"
            )
            esc_left = _pdf_escape(title_foot)
            if esc_left:
                foot_cmds.append(
                    f"BT /F1 8.00 Tf 0.400 0.450 0.520 rg {MARGIN_X:.2f} 27.00 Td ({esc_left}) Tj ET"
                )
            page_str = f"Page {idx} of {total}"
            est_w = len(page_str) * 4.2
            foot_cmds.append(
                f"BT /F1 8.00 Tf 0.400 0.450 0.520 rg {PAGE_W - MARGIN_X - est_w:.2f} 27.00 Td ({_pdf_escape(page_str)}) Tj ET"
            )
            raw_stream = ("\n".join(foot_cmds) + "\n").encode("latin-1", "replace")
            streams.append(zlib.compress(raw_stream))

        # Object numbers:
        # 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold, 5: F3 Courier
        # Then image XObjects, then two objects per page.
        image_base = 6
        page_base = image_base + len(self.image_order)
        objects: List[bytes] = []
        page_refs = " ".join(f"{page_base + i * 2} 0 R" for i in range(total))
        objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
        objects.append(f"2 0 obj\n<< /Type /Pages /Kids [{page_refs}] /Count {total} >>\nendobj\n".encode("ascii"))
        objects.append(b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
        objects.append(b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n")
        objects.append(b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n")

        image_entries: List[str] = []
        for i, image in enumerate(self.image_order):
            obj_num = image_base + i
            objects.append(image.object_bytes(obj_num))
            image_entries.append(f"/{image.name} {obj_num} 0 R")
        xobject_res = f" /XObject << {' '.join(image_entries)} >>" if image_entries else ""

        for i, comp in enumerate(streams):
            p_num = page_base + i * 2
            c_num = p_num + 1
            page_obj = (
                f"{p_num} 0 obj\n"
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W:.0f} {PAGE_H:.0f}] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >>{xobject_res} >> "
                f"/Contents {c_num} 0 R >>\n"
                f"endobj\n"
            ).encode("ascii")
            content_head = (
                f"{c_num} 0 obj\n<< /Length {len(comp)} /Filter /FlateDecode >>\nstream\n"
            ).encode("ascii")
            content_obj = content_head + comp + b"\nendstream\nendobj\n"
            objects.append(page_obj)
            objects.append(content_obj)

        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = [0]
        for obj in objects:
            offsets.append(len(out))
            out.extend(obj)

        xref_pos = len(out)
        out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("ascii"))

        out.extend(
            (
                f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\n"
                f"startxref\n{xref_pos}\n%%EOF\n"
            ).encode("ascii")
        )
        return bytes(out)


def render_markdown_to_pdf(
    markdown_text: str,
    title: str = "",
    category: str = "",
    updated_date: str = "",
    source_label: str = "",
    image_resolver: Optional[Callable[[str], Optional[str]]] = None,
) -> bytes:
    """Renders a project Markdown summary article into US Letter PDF 1.4 bytes."""
    lines = _strip_frontmatter(markdown_text)

    resolved_title = title.strip()
    if not resolved_title:
        for ln in lines:
            st = ln.strip()
            if st.startswith("# "):
                resolved_title = _strip_inline_md(st[2:])
                break

    builder = _PdfDocBuilder(
        resolved_title or "BenchBear Project", category, updated_date, source_label, image_resolver
    )

    idx = 0
    n = len(lines)
    para_buf: List[str] = []

    def flush_para(is_quote: bool = False) -> None:
        if para_buf:
            builder.add_paragraph(" ".join(para_buf), is_quote=is_quote)
            para_buf.clear()

    while idx < n:
        raw = lines[idx]
        stripped = raw.strip()

        if not stripped:
            flush_para()
            idx += 1
            continue

        # Fenced code block
        if stripped.startswith("```"):
            flush_para()
            idx += 1
            code_lines: List[str] = []
            while idx < n and not lines[idx].strip().startswith("```"):
                code_lines.append(lines[idx])
                idx += 1
            if idx < n and lines[idx].strip().startswith("```"):
                idx += 1
            builder.add_code_block(code_lines)
            continue

        # Images (HTML gallery cards and Markdown image syntax)
        image_refs, line_without_images = _extract_image_refs(stripped)
        if image_refs:
            flush_para()
            leftover = _strip_inline_md(line_without_images)
            alts = [alt for _src, alt in image_refs]
            if leftover and not _is_image_caption(leftover, alts):
                builder.add_paragraph(leftover)
            for src, alt in image_refs:
                if not src.lower().startswith("data:"):
                    builder.add_image(src, alt)
            idx += 1
            continue

        # Horizontal rule
        if re.match(r"^(?:-{3,}|\*{3,}|_{3,})$", stripped):
            flush_para()
            builder.add_rule()
            idx += 1
            continue

        # Headings
        hm = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if hm:
            flush_para()
            builder.add_heading(len(hm.group(1)), hm.group(2))
            idx += 1
            continue

        # Markdown table
        if _is_table_row(stripped) and idx + 1 < n and _is_table_sep(lines[idx + 1]):
            flush_para()
            header = _split_table_cells(stripped)
            idx += 2
            rows: List[List[str]] = []
            while idx < n and _is_table_row(lines[idx]):
                rows.append(_split_table_cells(lines[idx]))
                idx += 1
            builder.add_table(header, rows)
            continue

        # Blockquote
        if stripped.startswith(">"):
            flush_para()
            q_lines = [stripped.lstrip(">").strip()]
            idx += 1
            while idx < n and lines[idx].strip().startswith(">"):
                q_lines.append(lines[idx].strip().lstrip(">").strip())
                idx += 1
            builder.add_paragraph(" ".join(q_lines), is_quote=True)
            continue

        # Unordered list
        bm = re.match(r"^[-*+]\s+(.+)$", stripped)
        if bm:
            flush_para()
            builder.add_list_item("-", bm.group(1))
            idx += 1
            continue

        # Ordered list
        om = re.match(r"^(\d+\.)\s+(.+)$", stripped)
        if om:
            flush_para()
            builder.add_list_item(om.group(1), om.group(2))
            idx += 1
            continue

        para_buf.append(stripped)
        idx += 1

    flush_para()
    return builder.finalize_bytes()
