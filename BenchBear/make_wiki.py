#!/usr/bin/env python3
"""
make_wiki.py - Dynamic Catalog & Navigation Generator for Projects & Parts Wiki.

Scans the configured projects directory, extracts metadata, builds projects.json,
and generates mkdocs.yml navigation including the Inventory & Parts section.
"""
import datetime
import json
import os
import re
from typing import Dict, List

from wiki_config import load_wiki_config, load_overrides, ensure_workspace_ready, iter_project_folders

APP_DIR = os.path.dirname(os.path.abspath(__file__))
WIKI_DIR = str(ensure_workspace_ready())
WIKI_DOCS_DIR = os.path.join(WIKI_DIR, "docs")
os.makedirs(WIKI_DOCS_DIR, exist_ok=True)

VALID_EXTENSIONS = (
    ".py", ".rs", ".c", ".cpp", ".h", ".sh", ".js", ".ts", ".ino", ".md", ".txt", ".json", ".yaml", ".yml", ".toml"
)

SKIP_DOCS = {
    "index.md",
    "inventory-hub.md",
    "settings.md",
}

TAG_KEYWORDS = [
    ("ESP32", r"\besp32\b|\besp-32\b"),
    ("RP2040 / Pico", r"\brp2040\b|\bpico\b"),
    ("Arduino", r"\barduino\b|\b\.ino\b"),
    ("Raspberry Pi", r"\braspberry pi\b|\brpi\b"),
    ("Python", r"\bpython\b|\bpyqt\b|\bmicropython\b"),
    ("Rust", r"\brust\b|\bcargo\b"),
    ("Audio / MIDI", r"\baudio\b|\bmidi\b|\bsynth\b|\bsampler\b|\bi2s\b|\blooper\b"),
    ("E-Ink / Display", r"\be-ink\b|\beink\b|\boled\b|\btft\b|\blcd\b|\bneopixel\b"),
    ("Wi-Fi / IoT", r"\bwifi\b|\bwi-fi\b|\bmqtt\b|\brepeater\b|\bbluetooth\b|\bble\b"),
    ("Linux", r"\blinux\b|\bbash\b|\bsystemd\b"),
    ("Mechanical / CAD", r"\bengine\b|\bmotor\b|\bcad\b|\b3d\b|\bstl\b|\bstepper\b"),
]


def _write_file_if_changed(filepath: str, content: str) -> bool:
    """Writes content to filepath only if the file does not exist or content differs."""
    if os.path.exists(filepath):
        try:
            with open(filepath, "r", encoding="utf-8") as f:
                if f.read() == content:
                    return False
        except Exception:
            pass
    with open(filepath, "w", encoding="utf-8") as f:
        f.write(content)
    return True


def classify_project(slug_lower: str, text_lower: str, categories: Dict[str, List[str]]) -> str:
    """Classifies a project into the configured taxonomy based on keywords."""
    for category, keywords in categories.items():
        for pat in keywords:
            if not pat:
                continue
            if pat in slug_lower or re.search(r"\b" + re.escape(pat) + r"\b", text_lower):
                return category

    for category, keywords in categories.items():
        if not keywords:
            return category
    return list(categories.keys())[0] if categories else "General & Prototypes"


def get_project_timestamps(project_path: str, doc_path: str) -> tuple[int, int, str, str]:
    mtimes = []
    ctimes = []

    if os.path.isdir(project_path):
        for root, dirs, files in os.walk(project_path):
            dirs[:] = [
                d
                for d in dirs
                if not d.startswith(".")
                and d not in {"node_modules", "__pycache__", "venv", ".venv", "build", "dist", "target", ".git"}
            ]
            for fname in files:
                if fname.startswith("."):
                    continue
                fpath = os.path.join(root, fname)
                try:
                    st = os.stat(fpath)
                    mtimes.append(st.st_mtime)
                    btime = getattr(st, "st_birthtime", None)
                    ctimes.append(btime if btime else st.st_mtime)
                except OSError:
                    pass
        if not mtimes:
            try:
                st = os.stat(project_path)
                mtimes.append(st.st_mtime)
                btime = getattr(st, "st_birthtime", None)
                ctimes.append(btime if btime else st.st_mtime)
            except OSError:
                pass

    if not mtimes and os.path.exists(doc_path):
        try:
            st = os.stat(doc_path)
            mtimes.append(st.st_mtime)
            btime = getattr(st, "st_birthtime", None)
            ctimes.append(btime if btime else st.st_mtime)
        except OSError:
            pass

    now_ts = datetime.datetime.now().timestamp()
    created_ts = int(min(ctimes)) if ctimes else int(now_ts)
    modified_ts = int(max(mtimes)) if mtimes else int(now_ts)
    if created_ts > modified_ts:
        created_ts = modified_ts

    created_date = datetime.date.fromtimestamp(created_ts).isoformat()
    modified_date = datetime.date.fromtimestamp(modified_ts).isoformat()
    return created_ts, modified_ts, created_date, modified_date


def extract_metadata(
    doc_path: str,
    project_name: str,
    doc_filename: str,
    project_dir_or_root: str,
    categories: Dict[str, List[str]],
    overrides: dict = None,
    source_dir: str = "",
) -> dict:
    try:
        with open(doc_path, "r", encoding="utf-8", errors="ignore") as f:
            text = f.read()
    except Exception:
        text = ""

    slug_base = doc_filename[:-3]
    ovr = {}
    if overrides:
        ovr = overrides.get(project_name) or overrides.get(slug_base) or {}

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    title = ovr.get("title") or project_name
    if not ovr.get("title"):
        for line in lines:
            if line.startswith("# ") and len(line) > 2:
                raw_title = line[2:].strip()
                raw_title = re.sub(r"\s*Project Wiki\s*$", "", raw_title, flags=re.IGNORECASE)
                raw_title = re.sub(r"^Project(?: Wiki| Repository)?:\s*", "", raw_title, flags=re.IGNORECASE)
                if raw_title:
                    title = raw_title
                break

    summary = ovr.get("overview") or ""
    if not summary:
        for line in lines:
            if (
                line.startswith("#")
                or line.startswith("```")
                or line.startswith("-")
                or line.startswith("*")
                or line.startswith(">")
                or re.match(r"^\d+\.", line)
                or "table of contents" in line.lower()
            ):
                continue
            cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", line)
            cleaned = re.sub(r"[`*_]", "", cleaned).strip()
            if len(cleaned) > 35:
                summary = cleaned
                break

    if not summary:
        summary = f"Documentation, hardware notes, and architecture reference for {project_name}."
    if len(summary) > 180:
        summary = summary[:177].rsplit(" ", 1)[0] + "..."

    text_lower = (project_name + " " + title + " " + summary + " " + text[:4000]).lower()
    category = ovr.get("category") or classify_project(slug_base.lower(), text_lower, categories)

    tags = list(ovr.get("tags") or [])
    if not tags:
        for label, pattern in TAG_KEYWORDS:
            if re.search(pattern, text_lower):
                tags.append(label)
            if len(tags) >= 4:
                break
    if not tags:
        tags.append(category.split(" ")[0])

    cand_sub = os.path.join(project_dir_or_root, project_name) if project_dir_or_root else ""
    if cand_sub and os.path.isdir(cand_sub):
        project_full_path = cand_sub
    else:
        project_full_path = project_dir_or_root or ""
    created_ts, modified_ts, created_date, modified_date = get_project_timestamps(
        project_full_path, doc_path
    )
    resolved_source_dir = source_dir or (os.path.dirname(project_full_path) if project_full_path else "")
    source_label = os.path.basename(resolved_source_dir.rstrip(os.sep)) if resolved_source_dir else ""

    return {
        "name": project_name,
        "title": title,
        "file": doc_filename,
        "url": f"{slug_base}/",
        "category": category,
        "summary": summary,
        "tags": tags,
        "source_dir": resolved_source_dir,
        "source_label": source_label,
        "created_ts": created_ts,
        "modified_ts": modified_ts,
        "created_date": created_date,
        "modified_date": modified_date,
    }


CATEGORY_DISPLAY_NAMES = {
    "passives": "Passives",
    "analog-parts": "Analog Parts",
    "digital-parts": "Digital Parts",
    "mcu": "MCU",
    "microcontrollers": "Microcontrollers",
    "prototyping-and-pcbs": "Prototyping & PCBs",
    "single-board-computers": "Single Board Computers",
    "computers": "Computers",
    "storage-and-memory": "Storage & Memory",
    "rf-and-wireless": "RF & Wireless",
    "networking": "Networking",
    "sensors": "Sensors",
    "sensors-modules": "Sensors & Modules",
    "optics-and-cameras": "Optics & Cameras",
    "displays": "Displays",
    "leds": "LEDs",
    "audio-devices": "Audio Devices",
    "input-devices": "Input Devices",
    "stand-alone-modules": "Stand Alone Modules",
    "power-modules": "Power Modules",
    "power-supplies": "Power Supplies",
    "batteries": "Batteries",
    "bms": "BMS",
    "switches": "Switches",
    "buttons": "Buttons",
    "relays-and-switching": "Relays & SSRs",
    "fans": "Fans",
    "thermal-and-cooling": "Thermal & Cooling",
    "motors": "Motors",
    "motor-drivers": "Motor Drivers",
    "mechanical-and-motion": "Mechanical & Motion",
    "3d-printer-parts": "3D Printer Parts",
    "filament-and-resin": "Filament & Resin",
    "enclosures-and-cases": "Enclosures & Cases",
    "hardware": "Hardware",
    "connectors": "Connectors",
    "wires": "Wires",
    "cables": "Cables",
    "soldering-supplies": "Soldering Supplies",
    "adhesives-and-consumables": "Adhesives & Consumables",
    "tools": "Tools",
    "test-and-measurement": "Test & Measurement",
    "completed-projects": "Completed Projects",
}


LEGACY_CATEGORY_SLUGS = {"microcontrollers", "sensors-modules"}


def _title_from_slug(stem: str) -> str:
    norm = re.sub(r"-+", "-", stem.strip().lower().replace("_", "-"))
    if norm in CATEGORY_DISPLAY_NAMES:
        return CATEGORY_DISPLAY_NAMES[norm]
    words = [w.capitalize() for w in re.split(r"[-_]+", stem) if w]
    text = " ".join(words)
    return text.replace(" And ", " & ")


def _build_inventory_nav_block() -> str:
    lines = ["  - 'Inventory & Parts':"]
    if os.path.isfile(os.path.join(WIKI_DOCS_DIR, "inventory-hub.md")):
        lines.append("      - 'Live Inventory & Barcodes': inventory-hub.md")

    inv_dir = os.path.join(WIKI_DOCS_DIR, "inventory")
    os.makedirs(inv_dir, exist_ok=True)
    for slug, title in CATEGORY_DISPLAY_NAMES.items():
        if slug in LEGACY_CATEGORY_SLUGS:
            continue
        stub_path = os.path.join(inv_dir, f"{slug}.md")
        if not os.path.exists(stub_path):
            stub_md = (
                f"---\ncategory: {slug}\nschema_version: 2\n---\n# {title}\n\n"
                f"No parts in **{title}** yet. Use **+ Add Part** above or open "
                f"[Live Inventory & Barcodes](../inventory-hub.md) to add your first item.\n"
            )
            _write_file_if_changed(stub_path, stub_md)

    priority = ["valuation.md", "locations.md", "suppliers.md"]
    for fname in priority:
        if os.path.isfile(os.path.join(inv_dir, fname)):
            label = {
                "valuation.md": "Valuation & Reorder",
                "locations.md": "Locations & Bins",
                "suppliers.md": "Suppliers & Vendors",
            }[fname]
            lines.append(f"      - '{label}': inventory/{fname}")

    cat_entries = []
    for fname in os.listdir(inv_dir):
        if not fname.endswith(".md") or fname in priority:
            continue
        label = _title_from_slug(fname[:-3])
        cat_entries.append((label, fname))

    for label, fname in sorted(cat_entries, key=lambda x: x[0].lower()):
        safe_label = label.replace("'", "''")
        lines.append(f"      - '{safe_label}': inventory/{fname}")

    proj_dir = os.path.join(WIKI_DOCS_DIR, "projects")
    if os.path.isdir(proj_dir):
        proj_files = sorted(f for f in os.listdir(proj_dir) if f.endswith(".md"))
        if proj_files:
            lines.append("      - 'Project BOMs':")
            for fname in proj_files:
                label = _title_from_slug(fname[:-3])
                lines.append(f"          - '{label}': projects/{fname}")

    return "\n".join(lines) + "\n"


def main():
    cfg = load_wiki_config()
    site_name = cfg.get("site_name", "BenchBear")
    projects_dirs = (
        cfg["projects_dirs"]
        if isinstance(cfg.get("projects_dirs"), list)
        else ([cfg["projects_dir"]] if cfg.get("projects_dir") else [])
    )
    categories = cfg["categories"]
    overrides = load_overrides(cfg)

    project_entries = []  # (proj_name, doc_filename, project_full_path, source_dir)
    seen_docs = set()
    discovered = iter_project_folders(projects_dirs)
    discovered_by_doc = {}

    for project_name, project_path, root_dir in discovered:
        clean_name = project_name.replace(" ", "_")
        doc_filename = f"{clean_name}.md"
        discovered_by_doc[doc_filename] = (project_name, project_path, root_dir)

    # 1. Collect top-level documentation pages in docs/ (excluding index, inventory-hub, dotfiles, and subdirs)
    for fname in sorted(os.listdir(WIKI_DOCS_DIR)):
        full = os.path.join(WIKI_DOCS_DIR, fname)
        if os.path.isfile(full) and fname.endswith(".md") and not fname.startswith(".") and fname not in SKIP_DOCS:
            if fname in discovered_by_doc:
                proj_name, proj_path, root_dir = discovered_by_doc[fname]
            else:
                proj_name = fname[:-3].replace("_", " ")
                proj_path = ""
                root_dir = ""
            project_entries.append((proj_name, fname, proj_path, root_dir))
            seen_docs.add(fname)

    # 2. Check all configured project directories for any new projects that don't have docs yet
    for project_name, project_path, root_dir in discovered:
        clean_name = project_name.replace(" ", "_")
        doc_filename = f"{clean_name}.md"
        doc_path = os.path.join(WIKI_DOCS_DIR, doc_filename)

        if doc_filename not in seen_docs:
            project_entries.append((project_name, doc_filename, project_path, root_dir))
            seen_docs.add(doc_filename)

        if os.path.exists(doc_path):
            continue

        print(f":: [BenchBear] Analyzing new project: {project_name} ({root_dir})...")
        code_snippet = ""
        all_files = []
        for root, dirs, files in os.walk(project_path):
            dirs[:] = [
                d for d in sorted(dirs)
                if not d.startswith(".") and d not in {"node_modules", "__pycache__", "venv", ".venv", "build", "dist", "target", ".git"}
            ]
            rel_root = os.path.relpath(root, project_path)
            for file in sorted(files):
                if file.startswith("."):
                    continue
                rel_path = file if rel_root == "." else os.path.join(rel_root, file)
                all_files.append(rel_path)
                if file.lower().endswith(VALID_EXTENSIONS) and len(code_snippet) < 6000:
                    file_path = os.path.join(root, file)
                    try:
                        with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
                            code_snippet += f"\n--- File: {rel_path} ---\n" + f.read()[:1200]
                    except Exception:
                        pass

        if not code_snippet.strip():
            file_bullets = "\n".join(f"- `{p}`" for p in all_files[:60]) or "- *(Empty folder)*"
            doc_content = (
                f"# {project_name}\n\n"
                f"## Overview\n\n"
                f"Reference documents, manuals, media, and project files stored in `{project_path}`.\n\n"
                f"## Project Files ({len(all_files)})\n\n"
                f"{file_bullets}\n"
            )
        else:
            file_list_str = "\n".join(all_files[:60])
            prompt = (
                f"Summarize the project folder '{project_name}' in Markdown based STRICTLY on the actual files "
                f"and excerpts below. Do NOT invent hardware modules, CPUs, sensors, or software that are not "
                f"explicitly present in these files.\n\n"
                f"Files in directory:\n{file_list_str}\n\n"
                f"File excerpts:\n{code_snippet[:6000]}"
            )
            try:
                import urllib.request
                req = urllib.request.Request(
                    f"{cfg['ollama_url'].rstrip('/')}/api/chat",
                    data=json.dumps({
                        "model": cfg["ollama_model"],
                        "messages": [{"role": "user", "content": prompt}],
                        "stream": False,
                    }).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(req, timeout=30) as resp:
                    res_data = json.loads(resp.read().decode("utf-8"))
                    doc_content = res_data.get("message", {}).get("content", f"# {project_name}\n\nProject documentation and workspace notes.")
            except Exception:
                doc_content = f"# {project_name}\n\nProject documentation and workspace notes."

        _write_file_if_changed(doc_path, doc_content)

    catalog = []
    by_category = {}
    for proj_name, doc_filename, proj_path, root_dir in project_entries:
        doc_path = os.path.join(WIKI_DOCS_DIR, doc_filename)
        if not os.path.exists(doc_path):
            continue
        meta = extract_metadata(
            doc_path,
            proj_name,
            doc_filename,
            proj_path,
            categories,
            overrides,
            source_dir=root_dir,
        )
        catalog.append(meta)
        by_category.setdefault(meta["category"], []).append(meta)

    catalog_json = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
    _write_file_if_changed(os.path.join(WIKI_DOCS_DIR, "projects.json"), catalog_json)

    category_order = list(categories.keys())
    for cat in by_category.keys():
        if cat not in category_order:
            category_order.append(cat)

    nav_yaml = f"""site_name: {site_name}
site_description: Interactive hardware, electronics, embedded systems, inventory, and barcode hub
theme:
  name: material
  logo: benchbear-icon.png
  favicon: benchbear-icon.png
  palette:
    scheme: slate
    primary: green
    accent: green
  features:
    - navigation.instant
    - navigation.instant.prefetch
    - navigation.instant.progress
    - navigation.tracking
    - navigation.tabs
    - navigation.sections
    - navigation.top
    - search.suggest
    - search.highlight
    - content.code.copy

extra_css:
  - extra.css

extra_javascript:
  - extra.js

plugins:
  - search

markdown_extensions:
  - admonition
  - attr_list
  - md_in_html
  - tables
  - toc:
      permalink: true
  - pymdownx.details
  - pymdownx.superfences
  - pymdownx.highlight:
      anchor_linenums: true

nav:
  - 'Project Explorer':
      - 'All Projects': index.md
"""
    for cat in category_order:
        items = by_category.get(cat, [])
        if not items:
            continue
        safe_cat = cat.replace("'", "''")
        nav_yaml += f"      - '{safe_cat}':\n"
        for item in sorted(items, key=lambda x: x["name"].lower()):
            safe_name = item["name"].replace("'", "''")
            nav_yaml += f"          - '{safe_name}': {item['file']}\n"

    nav_yaml += _build_inventory_nav_block()

    if os.path.isfile(os.path.join(WIKI_DOCS_DIR, "settings.md")):
        nav_yaml += "  - 'Settings': settings.md\n"

    _write_file_if_changed(os.path.join(WIKI_DIR, "mkdocs.yml"), nav_yaml)

    print(f":: [BenchBear] Generated projects.json ({len(catalog)} projects) and mkdocs.yml successfully.")


if __name__ == "__main__":
    main()
