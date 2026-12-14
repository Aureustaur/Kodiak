#!/usr/bin/env python3
"""
wiki_config.py - Centralized configuration loader for BenchBear.

Supports ~/.config/benchbear/wiki.toml or ./wiki.toml with fallback to legacy
and Kodiak configs (~/.config/projects-parts-wiki/wiki.toml, ~/.config/kodiak/wiki.toml),
environment variables, and clean defaults.
"""
import json
import os
import re
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

WIKI_DIR = Path(__file__).resolve().parent


def get_workspace_dir() -> Path:
    """Returns WIKI_DIR when writable, else a per-user writable workspace directory."""
    env_ws = os.environ.get("BENCHBEAR_WORKSPACE") or os.environ.get("BENCHBEAR_HOME")
    if env_ws:
        return Path(env_ws).expanduser()
    if os.access(WIKI_DIR, os.W_OK):
        return WIKI_DIR
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
        return base / "kodiak" / "benchbear-workspace"
    return Path("~/.local/share/kodiak/benchbear-workspace").expanduser()


def _copy_if_changed(src: Path, dst: Path) -> None:
    if not src.is_file():
        return
    try:
        src_bytes = src.read_bytes()
        if dst.is_file() and dst.read_bytes() == src_bytes:
            return
    except Exception:
        pass
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def ensure_workspace_ready() -> Path:
    """Ensures the writable MkDocs/inventory workspace exists and has static template assets."""
    ws = get_workspace_dir()
    docs_dir = ws / "docs"
    docs_dir.mkdir(parents=True, exist_ok=True)
    if ws == WIKI_DIR:
        return ws

    for sub in ("docs/projects", "docs/inventory", "inventory", "projects"):
        (ws / sub).mkdir(parents=True, exist_ok=True)

    src_docs = WIKI_DIR / "docs"
    for name in ("index.md", "demo-project.md", "inventory-hub.md", "settings.md", "extra.css", "extra.js", "benchbear-icon.png"):
        _copy_if_changed(src_docs / name, docs_dir / name)

    src_mkdocs = WIKI_DIR / "mkdocs.yml"
    dst_mkdocs = ws / "mkdocs.yml"
    if not src_mkdocs.is_file():
        src_mkdocs = WIKI_DIR / "mkdocs.example.yml"
    if src_mkdocs.is_file() and not dst_mkdocs.is_file():
        shutil.copy2(src_mkdocs, dst_mkdocs)

    return ws

DEFAULT_CATEGORIES = {
    "Hardware & Electronics": [
        "hardware", "pcb", "circuit", "kicad", "schematic", "sensor",
        "display", "eink", "oled", "tft", "lcd", "led", "neopixel",
    ],
    "Embedded & Firmware": [
        "esp32", "rp2040", "pico", "arduino", "stm32", "firmware",
        "iot", "wifi", "ble", "bluetooth", "lora", "repeater",
    ],
    "Software & Tools": [
        "software", "cli", "app", "python", "rust", "desktop", "web",
        "tool", "server", "backend", "frontend", "linux",
    ],
    "Robotics & Mechanical": [
        "robot", "mechanical", "motor", "cad", "3d", "stl", "step",
        "engine", "stepper", "servo", "cnc",
    ],
    "Audio & Media": [
        "audio", "midi", "synth", "sampler", "sound", "dsp", "i2s", "music",
    ],
    "General & Prototypes": [],
}


def _parse_toml_fallback(content: str) -> Dict[str, Any]:
    """Basic fallback TOML parser for simple string/int/list values (including multi-line arrays)."""
    res: Dict[str, Any] = {}
    current_section = None
    lines = content.splitlines()
    idx = 0
    while idx < len(lines):
        raw_line = lines[idx]
        idx += 1
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            current_section = line[1:-1].strip()
            if current_section not in res:
                res[current_section] = {}
            continue
        if "=" in line:
            key, val = line.split("=", 1)
            key = key.strip().strip('"').strip("'")
            val = val.strip()
            if val.startswith("[") and not val.endswith("]"):
                buf = [val]
                while idx < len(lines):
                    nxt = lines[idx].strip()
                    idx += 1
                    if nxt and not nxt.startswith("#"):
                        buf.append(nxt)
                    if "]" in nxt:
                        break
                val = " ".join(buf)

            if val.startswith('"') and val.endswith('"'):
                parsed_val: Any = val[1:-1]
            elif val.startswith("'") and val.endswith("'"):
                parsed_val = val[1:-1]
            elif val.isdigit():
                parsed_val = int(val)
            elif val.startswith("[") and val.endswith("]"):
                inner = val[1:-1].strip()
                if not inner:
                    parsed_val = []
                else:
                    parsed_val = [
                        item.strip().strip('"').strip("'")
                        for item in inner.split(",")
                        if item.strip()
                    ]
            else:
                parsed_val = val

            if current_section:
                res[current_section][key] = parsed_val
            else:
                res[key] = parsed_val
    return res


def _resolve_config_file(config_path: str = None) -> Path | None:
    if config_path:
        p = Path(config_path).expanduser()
        return p if p.is_file() else None

    env_cfg = os.environ.get("WIKI_CONFIG")
    if env_cfg:
        p = Path(env_cfg).expanduser()
        if p.is_file():
            return p

    candidates = [
        Path("~/.config/benchbear/wiki.toml").expanduser(),
        WIKI_DIR / "wiki.toml",
        Path("~/.config/projects-parts-wiki/wiki.toml").expanduser(),
        Path("~/.config/kodiak/wiki.toml").expanduser(),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _default_overrides_path() -> str:
    benchbear_ovr = Path("~/.config/benchbear/project_overrides.json").expanduser()
    standalone_ovr = Path("~/.config/projects-parts-wiki/project_overrides.json").expanduser()
    kodiak_ovr = Path("~/.config/kodiak/project_overrides.json").expanduser()
    if benchbear_ovr.is_file():
        return str(benchbear_ovr)
    if standalone_ovr.is_file():
        return str(standalone_ovr)
    if kodiak_ovr.is_file():
        return str(kodiak_ovr)
    return str(benchbear_ovr)


def _default_data_dir() -> str:
    """Use portable data beside BenchBear when writable, else a per-user BenchBear data path."""
    local_data = WIKI_DIR / "data"
    if os.access(WIKI_DIR, os.W_OK):
        return str(local_data)
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
        return str(base / "kodiak" / "benchbear-data")
    return str(Path("~/.local/share/kodiak/benchbear-data").expanduser())


def resolve_writable_config_file(config_path: str = None) -> Path:
    """Returns the resolved wiki.toml path, or ~/.config/benchbear/wiki.toml if none exists yet."""
    if config_path:
        return Path(config_path).expanduser()
    existing = _resolve_config_file(None)
    if existing is not None:
        return existing
    return Path("~/.config/benchbear/wiki.toml").expanduser()


def normalize_projects_dirs(raw_dirs: Any) -> List[str]:
    """Normalizes a folder string or iterable of folder paths, removing empties and duplicates."""
    if raw_dirs is None:
        items: List[Any] = []
    elif isinstance(raw_dirs, (str, Path)):
        items = [raw_dirs]
    elif isinstance(raw_dirs, (list, tuple, set)):
        items = list(raw_dirs)
    else:
        items = []

    out: List[str] = []
    seen_real = set()
    for item in items:
        s = str(item or "").strip()
        if not s:
            continue
        expanded = str(Path(s).expanduser())
        if not expanded:
            continue
        norm = os.path.normpath(expanded)
        try:
            key = os.path.realpath(norm) if os.path.exists(norm) else os.path.abspath(norm)
        except Exception:
            key = norm
        if key in seen_real:
            continue
        seen_real.add(key)
        out.append(norm)
    return out


def iter_project_folders(projects_dirs: List[str]) -> List[Tuple[str, str, str]]:
    """
    Collects all project subdirectories across configured root folders.
    Returns [(display_name, project_full_path, root_dir), ...], deduplicated by realpath
    and disambiguated when different roots contain identically named folders.
    """
    discovered: List[Tuple[str, str, str]] = []
    seen_real_projects = set()
    used_names = set()

    for root in normalize_projects_dirs(projects_dirs):
        if not os.path.isdir(root):
            continue
        root_label = os.path.basename(root.rstrip(os.sep)) or "root"
        try:
            entries = sorted(os.listdir(root))
        except OSError:
            continue
        for proj_name in entries:
            if proj_name.startswith("."):
                continue
            proj_path = os.path.join(root, proj_name)
            if not os.path.isdir(proj_path):
                continue
            try:
                real_p = os.path.realpath(proj_path)
            except Exception:
                real_p = os.path.abspath(proj_path)
            if real_p in seen_real_projects:
                continue
            seen_real_projects.add(real_p)

            display_name = proj_name
            if display_name.lower() in used_names:
                candidate = f"{proj_name} ({root_label})"
                suffix = 2
                while candidate.lower() in used_names:
                    candidate = f"{proj_name} ({root_label} {suffix})"
                    suffix += 1
                display_name = candidate
            used_names.add(display_name.lower())
            discovered.append((display_name, proj_path, root))

    return discovered


def resolve_project_path(project_name: str, projects_dirs: List[str]) -> Optional[str]:
    """Resolves a display project name (or underscore variant) to its actual folder path."""
    target_norm = (project_name or "").strip().replace(" ", "_").lower()
    if not target_norm:
        return None
    for display_name, full_path, _root in iter_project_folders(projects_dirs):
        if display_name == project_name or display_name.replace(" ", "_").lower() == target_norm:
            return full_path
    return None


def summarize_projects_dirs(projects_dirs: List[str]) -> List[Dict[str, Any]]:
    """Returns existence and immediate project-folder count for each configured root."""
    rows: List[Dict[str, Any]] = []
    for d in normalize_projects_dirs(projects_dirs):
        exists = os.path.isdir(d)
        count = 0
        if exists:
            try:
                count = sum(
                    1
                    for name in os.listdir(d)
                    if not name.startswith(".") and os.path.isdir(os.path.join(d, name))
                )
            except OSError:
                count = 0
        rows.append({"path": d, "exists": exists, "project_count": count})
    return rows


def save_projects_dirs(dirs: List[str], config_path: str = None) -> Tuple[Path, List[str]]:
    """Persists `projects_dirs` (and compatibility `projects_dir`) in wiki.toml while preserving other keys."""
    clean = normalize_projects_dirs(dirs)

    target = resolve_writable_config_file(config_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    existing_text = ""
    if target.is_file():
        existing_text = target.read_text(encoding="utf-8")

    if clean:
        block_lines = ["projects_dirs = ["]
        for p in clean:
            block_lines.append(f"  {json.dumps(p)},")
        block_lines.append("]")
        block_lines.append(f"projects_dir = {json.dumps(clean[0])}")
        new_block = "\n".join(block_lines)
    else:
        new_block = 'projects_dirs = []\nprojects_dir = ""'

    if not existing_text.strip():
        target.write_text(
            "# BenchBear Configuration\n" + new_block + "\n",
            encoding="utf-8",
        )
        return target, clean

    lines = existing_text.splitlines()
    kept_top: List[str] = []
    tail_lines: List[str] = []
    in_section = False
    skip_array = False

    for i, raw in enumerate(lines):
        stripped = raw.strip()
        if not in_section and stripped.startswith("[") and not stripped.startswith("[["):
            in_section = True
            tail_lines = lines[i:]
            break
        if skip_array:
            if "]" in stripped:
                skip_array = False
            continue
        if re.match(r"^(?:projects_dirs|projects_dir)\s*=", stripped):
            val_part = stripped.split("=", 1)[1].strip()
            if val_part.startswith("[") and "]" not in val_part:
                skip_array = True
            continue
        kept_top.append(raw)

    while kept_top and not kept_top[-1].strip():
        kept_top.pop()

    out_parts: List[str] = []
    if kept_top:
        out_parts.extend(kept_top)
        out_parts.append("")
    out_parts.append(new_block)
    if tail_lines:
        out_parts.append("")
        out_parts.extend(tail_lines)

    target.write_text("\n".join(out_parts).rstrip() + "\n", encoding="utf-8")
    return target, clean


def load_wiki_config(config_path: str = None) -> Dict[str, Any]:
    """Loads standalone BenchBear or Kodiak wiki.toml with environment variable overrides."""
    std_default = str(Path("~/Projects").expanduser())
    cfg: Dict[str, Any] = {
        "site_name": "BenchBear",
        "projects_dir": std_default,
        "projects_dirs": [std_default],
        "config_file": str(resolve_writable_config_file(config_path)),
        "site_domain": "benchbear.localhost",
        "ollama_url": "http://127.0.0.1:11434",
        "ollama_model": "qwen2.5-coder:7b",
        "port_web": 8000,
        "port_api": 8765,
        "port_inventory": 8090,
        "data_dir": _default_data_dir(),
        "default_currency": "USD",
        "default_label_preset": "2x1",
        "overrides_file": _default_overrides_path(),
        "categories": DEFAULT_CATEGORIES.copy(),
    }

    target = _resolve_config_file(config_path)
    has_explicit_multi = False
    has_explicit_single = False
    parsed_dirs: List[str] = []

    if target is not None:
        cfg["config_file"] = str(target)
        try:
            try:
                import tomllib
                with open(target, "rb") as f:
                    file_cfg = tomllib.load(f)
            except ImportError:
                try:
                    import tomli as tomllib
                    with open(target, "rb") as f:
                        file_cfg = tomllib.load(f)
                except ImportError:
                    with open(target, "r", encoding="utf-8") as f:
                        file_cfg = _parse_toml_fallback(f.read())

            for k in (
                "site_name",
                "site_domain",
                "ollama_url",
                "ollama_model",
                "port_web",
                "port_api",
                "port_inventory",
                "default_currency",
                "default_label_preset",
            ):
                if k in file_cfg and file_cfg[k] not in (None, ""):
                    cfg[k] = file_cfg[k]

            if "projects_dirs" in file_cfg and isinstance(file_cfg["projects_dirs"], list):
                parsed_dirs = normalize_projects_dirs(file_cfg["projects_dirs"])
                has_explicit_multi = True
            if not has_explicit_multi and "projects_dir" in file_cfg and file_cfg["projects_dir"]:
                parsed_dirs = normalize_projects_dirs([file_cfg["projects_dir"]])
                has_explicit_single = bool(parsed_dirs)

            if "data_dir" in file_cfg and file_cfg["data_dir"]:
                data_p = Path(file_cfg["data_dir"]).expanduser()
                if not data_p.is_absolute():
                    data_p = (WIKI_DIR / data_p).resolve()
                cfg["data_dir"] = str(data_p)
            if "overrides_file" in file_cfg and file_cfg["overrides_file"]:
                cfg["overrides_file"] = str(Path(file_cfg["overrides_file"]).expanduser())
            if "categories" in file_cfg and isinstance(file_cfg["categories"], dict):
                cfg["categories"] = file_cfg["categories"]
        except Exception as e:
            print(f":: [BenchBear] Warning: Failed parsing {target}: {e}")

    # Environment variable overrides
    if os.environ.get("PROJECTS_DIRS"):
        raw_env_dirs = [p for p in os.environ["PROJECTS_DIRS"].split(os.pathsep) if p.strip()]
        env_dirs = normalize_projects_dirs(raw_env_dirs)
        if env_dirs:
            parsed_dirs = env_dirs
    elif os.environ.get("PROJECTS_DIR") and not has_explicit_multi:
        env_dirs = normalize_projects_dirs([os.environ["PROJECTS_DIR"]])
        if env_dirs:
            parsed_dirs = env_dirs

    if not parsed_dirs and not has_explicit_multi and not has_explicit_single:
        parsed_dirs = [std_default]

    cfg["projects_dirs"] = parsed_dirs
    cfg["projects_dir"] = parsed_dirs[0] if parsed_dirs else ""

    if os.environ.get("WIKI_DOMAIN"):
        cfg["site_domain"] = os.environ["WIKI_DOMAIN"]
    if os.environ.get("WIKI_SITE_NAME"):
        cfg["site_name"] = os.environ["WIKI_SITE_NAME"]
    if os.environ.get("WIKI_PORT_WEB"):
        try:
            cfg["port_web"] = int(os.environ["WIKI_PORT_WEB"])
        except ValueError:
            pass
    if os.environ.get("WIKI_PORT_API"):
        try:
            cfg["port_api"] = int(os.environ["WIKI_PORT_API"])
        except ValueError:
            pass
    if os.environ.get("WIKI_PORT_INVENTORY"):
        try:
            cfg["port_inventory"] = int(os.environ["WIKI_PORT_INVENTORY"])
        except ValueError:
            pass
    if os.environ.get("WIKI_DATA_DIR"):
        data_p = Path(os.environ["WIKI_DATA_DIR"]).expanduser()
        if not data_p.is_absolute():
            data_p = (WIKI_DIR / data_p).resolve()
        cfg["data_dir"] = str(data_p)
    if os.environ.get("WIKI_CURRENCY"):
        cfg["default_currency"] = os.environ["WIKI_CURRENCY"]
    if os.environ.get("WIKI_LABEL_PRESET"):
        cfg["default_label_preset"] = os.environ["WIKI_LABEL_PRESET"]
    if os.environ.get("OLLAMA_MODEL"):
        cfg["ollama_model"] = os.environ["OLLAMA_MODEL"]
    if os.environ.get("OLLAMA_URL"):
        cfg["ollama_url"] = os.environ["OLLAMA_URL"]

    return cfg


def load_overrides(cfg: Dict[str, Any] = None) -> Dict[str, Any]:
    """Loads external project overrides from configured path."""
    if cfg is None:
        cfg = load_wiki_config()

    path = Path(cfg["overrides_file"]).expanduser()
    if path.is_file():
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass

    local_ovr = WIKI_DIR / "project_overrides.json"
    if local_ovr.is_file():
        try:
            with open(local_ovr, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass

    return {}


def save_overrides(overrides: Dict[str, Any], cfg: Dict[str, Any] = None) -> bool:
    """Saves external project overrides to configured path, creating directories if needed."""
    if cfg is None:
        cfg = load_wiki_config()

    path = Path(cfg["overrides_file"]).expanduser()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(overrides, f, indent=2)
        return True
    except Exception as e:
        print(f":: [BenchBear] Error saving overrides to {path}: {e}")
        return False
