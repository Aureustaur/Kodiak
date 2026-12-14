#!/usr/bin/env python3
"""
sync_api.py - Local AJAX Control API + Project File/Media Server.
Listens on 127.0.0.1:8765 to allow the browser UI to:
  1. Trigger make_wiki.py via POST /sync
  2. Stream real project files, PDFs, manuals, images, and videos via GET /files/<project>/<path>
  3. Inspect & tune/edit project descriptions via GET /project-meta and POST /tune
  4. Check & toggle systemd user service via GET /service-status and POST /service-toggle
"""
import html
import http.server
import json
import mimetypes
import os
import re
import socketserver
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, Any

from wiki_config import (
    load_wiki_config,
    load_overrides,
    save_overrides,
    ensure_workspace_ready,
    save_projects_dirs,
    summarize_projects_dirs,
    resolve_project_path,
    normalize_projects_dirs,
)
from wiki_pdf import render_markdown_to_pdf

WIKI_DIR = os.path.dirname(os.path.abspath(__file__))
WORKSPACE_DIR = str(ensure_workspace_ready())
MAKE_WIKI_SCRIPT = os.path.join(WIKI_DIR, "make_wiki.py")
BUILD_WIKI_SCRIPT = os.path.join(WIKI_DIR, "build_wiki.py")
INSPECT_SCRIPT = os.path.join(WIKI_DIR, "inspect_projects.py")
REBUILD_SCRIPT = os.path.join(WIKI_DIR, "rebuild_accurate_docs.py")
PROJECTS_JSON = os.path.join(WORKSPACE_DIR, "docs", "projects.json")
INV_PATH = os.path.join(WORKSPACE_DIR, "projects_inventory.json")
SERVICE_FILE = os.path.expanduser("~/.config/systemd/user/benchbear.service")

_sync_lock = threading.Lock()


def _get_configured_dirs(cfg: Dict[str, Any]) -> list:
    """Returns configured root folders, preserving an explicit empty list when all are removed."""
    if isinstance(cfg.get("projects_dirs"), list):
        return list(cfg["projects_dirs"])
    return [cfg["projects_dir"]] if cfg.get("projects_dir") else []


def list_directory_for_browser(
    raw_path: str = "",
    show_hidden: bool = False,
    configured_dirs: list = None,
) -> Dict[str, Any]:
    """Lists subdirectories and cross-platform shortcuts for the Settings folder picker."""
    home = os.path.expanduser("~")
    shortcuts = []
    seen_shortcuts = set()

    def _add_shortcut(label: str, path: str):
        if not path:
            return
        norm = os.path.normpath(path)
        if norm in seen_shortcuts:
            return
        seen_shortcuts.add(norm)
        shortcuts.append({"label": label, "path": path})

    _add_shortcut("Home", home)
    if os.name == "nt":
        for code in range(ord("A"), ord("Z") + 1):
            drive = f"{chr(code)}:\\"
            if os.path.exists(drive):
                _add_shortcut(drive, drive)
    else:
        _add_shortcut("/", "/")
        for label, path in (
            ("Volumes", "/Volumes"),
            ("/mnt", "/mnt"),
            ("/media", "/media"),
            ("Nextcloud", os.path.join(home, "Nextcloud")),
            ("Projects", os.path.join(home, "Projects")),
            ("Documents", os.path.join(home, "Documents")),
        ):
            if os.path.isdir(path):
                _add_shortcut(label, path)

    cleaned = (raw_path or "").strip()
    target = home if not cleaned else os.path.abspath(os.path.expanduser(cleaned))
    fallback_from = None
    if not os.path.isdir(target):
        fallback_from = target
        probe = target
        while probe:
            parent_probe = os.path.dirname(probe)
            if os.path.isdir(parent_probe):
                probe = parent_probe
                break
            if parent_probe == probe:
                probe = ""
                break
            probe = parent_probe
        target = probe if (probe and os.path.isdir(probe)) else home

    parent_dir = os.path.dirname(target)
    parent = None if parent_dir == target else parent_dir

    dirs = []
    project_count = 0
    truncated = False
    permission_error = None
    max_entries = 400

    try:
        entries = []
        with os.scandir(target) as it:
            for entry in it:
                try:
                    if not entry.is_dir(follow_symlinks=True):
                        continue
                except OSError:
                    continue
                if not entry.name.startswith("."):
                    project_count += 1
                if not show_hidden and entry.name.startswith("."):
                    continue
                entries.append((entry.name.lower(), entry.name, entry.path))
        entries.sort(key=lambda item: item[0])
        if len(entries) > max_entries:
            truncated = True
            entries = entries[:max_entries]
        dirs = [{"name": name, "path": path} for _, name, path in entries]
    except OSError as exc:
        permission_error = str(exc)

    configured_keys = set()
    for d in configured_dirs or []:
        if not d:
            continue
        try:
            configured_keys.add(os.path.realpath(d) if os.path.exists(d) else os.path.abspath(d))
        except OSError:
            configured_keys.add(os.path.abspath(d))

    try:
        target_key = os.path.realpath(target)
    except OSError:
        target_key = os.path.abspath(target)

    return {
        "ok": True,
        "path": target,
        "parent": parent,
        "project_count": project_count,
        "already_added": target_key in configured_keys,
        "shortcuts": shortcuts,
        "dirs": dirs,
        "truncated": truncated,
        "fallback_from": fallback_from,
        "permission_error": permission_error,
    }


def load_json_file(path, default):
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return default


def extract_doc_parts(doc_path: str, proj_name: str):
    """Splits a project .md file into (title, overview_body, assets_tail)."""
    if not os.path.exists(doc_path):
        return proj_name, "", ""
    with open(doc_path, "r", encoding="utf-8", errors="ignore") as f:
        text = f.read()

    assets_tail = ""
    main_part = text
    for marker in ("\n---\n\n## Directory Summary", "\n## Directory Summary", "\n## Directory Status"):
        if marker in text:
            idx = text.index(marker)
            main_part = text[:idx].rstrip()
            assets_tail = text[idx:]
            break

    lines = main_part.splitlines()
    title = proj_name
    body_start = 0
    for i, line in enumerate(lines):
        if line.strip().startswith("# "):
            title = line.strip()[2:].strip()
            body_start = i + 1
            break

    body_lines = lines[body_start:]
    while body_lines and not body_lines[0].strip():
        body_lines.pop(0)
    if body_lines and re.match(r"^##\s+Overview\s*$", body_lines[0].strip(), re.IGNORECASE):
        body_lines.pop(0)
        while body_lines and not body_lines[0].strip():
            body_lines.pop(0)

    overview_body = "\n".join(body_lines).strip()
    return title, overview_body, assets_tail


def ai_tune_project(proj_name: str, current_title: str, current_cat: str, current_overview: str, user_prompt: str, cfg: Dict[str, Any]) -> dict:
    """Uses local Ollama to tune title, category, and overview."""
    inv = load_json_file(INV_PATH, {}).get(proj_name, {})
    file_names = [f["path"] for f in inv.get("files", [])[:30]]
    categories = list(cfg["categories"].keys())

    system_msg = (
        "You are a concise technical archivist updating a hardware/software wiki page. "
        "Given the user's correction note and the folder's actual filenames, return ONLY a valid JSON object "
        'with keys: "title" (concise project title), "category" (one of: '
        + ", ".join(f'"{c}"' for c in categories)
        + '), and "overview" (1 to 3 factual paragraphs in Markdown accurately describing the project based on '
        "the user's note without inventing fake components)."
    )
    user_msg = (
        f"Project Folder: {proj_name}\n"
        f"Current Title: {current_title}\n"
        f"Current Category: {current_cat}\n"
        f"Files in folder ({inv.get('total_files', 0)} total): {', '.join(file_names) or 'none'}\n\n"
        f"User Correction / Tuning Note:\n{user_prompt}\n\n"
        "Respond with JSON only: {\"title\": \"...\", \"category\": \"...\", \"overview\": \"...\"}"
    )

    models_to_try = [cfg["ollama_model"], "qwen2.5-coder:7b", "llama3.2:3b"]
    api_endpoint = f"{cfg['ollama_url'].rstrip('/')}/api/chat"

    for model_name in models_to_try:
        try:
            req_body = json.dumps({
                "model": model_name,
                "messages": [
                    {"role": "system", "content": system_msg},
                    {"role": "user", "content": user_msg},
                ],
                "stream": False,
                "format": "json",
            }).encode("utf-8")
            req = urllib.request.Request(
                api_endpoint,
                data=req_body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=25) as resp:
                resp_data = json.loads(resp.read().decode("utf-8"))
                content = resp_data.get("message", {}).get("content", "")
                parsed = json.loads(content)
                if parsed.get("title") and parsed.get("overview"):
                    cat = parsed.get("category")
                    if cat not in categories:
                        cat = current_cat
                    return {
                        "title": parsed["title"].strip(),
                        "category": cat,
                        "overview": parsed["overview"].strip(),
                    }
        except Exception:
            continue

    # Fallback if Ollama is unreachable
    cleaned = user_prompt.strip()
    cleaned = re.sub(r"^(?:it'?s\s+not\s+[^,.;]+[,.;]\s*)?(?:it'?s\s+)?", "", cleaned, flags=re.IGNORECASE)
    if cleaned:
        cleaned = cleaned[0].upper() + cleaned[1:]
        if not cleaned.endswith("."):
            cleaned += "."
    return {
        "title": current_title if current_title != proj_name else f"{proj_name}",
        "category": current_cat,
        "overview": cleaned or current_overview,
    }


def get_service_status() -> dict:
    enabled = False
    active = False
    try:
        res_en = subprocess.run(
            ["systemctl", "--user", "is-enabled", "benchbear.service"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        enabled = res_en.stdout.strip() == "enabled"
    except Exception:
        pass
    try:
        res_act = subprocess.run(
            ["systemctl", "--user", "is-active", "benchbear.service"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        active = res_act.stdout.strip() == "active"
    except Exception:
        pass
    return {"ok": True, "enabled": enabled, "active": active}


def set_service_boot(enable: bool) -> dict:
    os.makedirs(os.path.dirname(SERVICE_FILE), exist_ok=True)
    wiki_sh = os.path.join(WIKI_DIR, "wiki.sh")
    unit_content = f"""[Unit]
Description=BenchBear Local Server
After=network.target

[Service]
Type=simple
WorkingDirectory={WIKI_DIR}
ExecStart={wiki_sh} daemon
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
"""
    unit_changed = True
    if os.path.exists(SERVICE_FILE):
        try:
            with open(SERVICE_FILE, "r", encoding="utf-8") as f:
                if f.read() == unit_content:
                    unit_changed = False
        except Exception:
            pass

    if unit_changed:
        with open(SERVICE_FILE, "w", encoding="utf-8") as f:
            f.write(unit_content)
        subprocess.run(["systemctl", "--user", "daemon-reload"], capture_output=True, timeout=5)
    if enable:
        subprocess.run(["systemctl", "--user", "enable", "benchbear.service"], capture_output=True, timeout=5)
    else:
        subprocess.run(["systemctl", "--user", "disable", "benchbear.service"], capture_output=True, timeout=5)

    return get_service_status()


class SyncAPIHandler(http.server.BaseHTTPRequestHandler):
    def _send_cors_headers(self, status=200, content_type="application/json", extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Accept, Range")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="ignore")
        return json.loads(raw)

    def _handle_session_recap(self):
        """The five-line recap that Kodiak shares, or an empty list."""
        payload = {"updated_at": "", "model": "", "lines": []}
        try:
            cfg = load_wiki_config()
            path = os.path.join(str(cfg.get("data_dir") or ""), "session-recap.json")
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
            if isinstance(data, dict):
                payload["updated_at"] = str(data.get("updated_at") or "")
                payload["model"] = str(data.get("model") or "")
                lines = data.get("lines")
                if isinstance(lines, list):
                    payload["lines"] = [str(line) for line in lines][:5]
        except (OSError, ValueError):
            pass
        self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
        self.wfile.write(json.dumps(payload).encode("utf-8"))

    def do_OPTIONS(self):
        self._send_cors_headers(204)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/health"):
            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps({"ok": True, "service": "benchbear-sync"}).encode("utf-8"))
            return
        if parsed.path.startswith("/session-recap"):
            self._handle_session_recap()
            return
        if parsed.path.startswith("/service-status"):
            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps(get_service_status()).encode("utf-8"))
            return
        if parsed.path == "/folders/list":
            qs = urllib.parse.parse_qs(parsed.query)
            req_path = (qs.get("path") or [""])[0]
            show_hidden = (qs.get("hidden") or ["0"])[0].lower() in ("1", "true", "yes")
            self._handle_folder_list(req_path, show_hidden)
            return
        if parsed.path == "/folders/suggest":
            qs = urllib.parse.parse_qs(parsed.query)
            prefix = (qs.get("prefix") or [""])[0]
            self._handle_folder_suggest(prefix)
            return
        if parsed.path in ("/folders", "/config/folders"):
            self._handle_get_folders()
            return
        if parsed.path.startswith("/project-meta"):
            qs = urllib.parse.parse_qs(parsed.query)
            name = (qs.get("name") or [""])[0]
            self._handle_project_meta(name)
            return
        if parsed.path.startswith("/export-pdf"):
            self._handle_export_pdf(parsed)
            return
        if parsed.path.startswith("/sync"):
            self._handle_sync()
            return
        if parsed.path.startswith("/files/"):
            self._serve_project_file(parsed.path[len("/files/"):])
            return
        self._send_cors_headers(404)
        self.wfile.write(json.dumps({"ok": False, "error": "Not found"}).encode("utf-8"))

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/export-pdf"):
            self._handle_export_pdf(parsed)
            return
        if parsed.path.startswith("/sync"):
            self._handle_sync()
            return
        if parsed.path.startswith("/service-toggle"):
            body = self._read_json_body()
            current = get_service_status()
            target = body.get("enable", not current["enabled"])
            res = set_service_boot(bool(target))
            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps(res).encode("utf-8"))
            return
        if parsed.path in ("/folders", "/config/folders"):
            self._handle_set_folders()
            return
        if parsed.path.startswith("/tune"):
            self._handle_tune()
            return
        if parsed.path.startswith("/build"):
            self._handle_build()
            return
        self._send_cors_headers(404)
        self.wfile.write(json.dumps({"ok": False, "error": "Not found"}).encode("utf-8"))

    def _handle_project_meta(self, proj_name: str):
        clean_name = proj_name.replace(" ", "_")
        doc_path = os.path.join(WORKSPACE_DIR, "docs", f"{clean_name}.md")
        title, overview, _ = extract_doc_parts(doc_path, proj_name)
        catalog = load_json_file(PROJECTS_JSON, [])
        cfg = load_wiki_config()
        valid_cats = list(cfg["categories"].keys())
        cat = valid_cats[0] if valid_cats else "General & Prototypes"
        for item in catalog:
            if item.get("name") == proj_name or item.get("file") == f"{clean_name}.md":
                cat = item.get("category", cat)
                break
        overrides = load_overrides(cfg)
        ovr = overrides.get(proj_name, {})
        self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
        self.wfile.write(
            json.dumps({
                "ok": True,
                "name": proj_name,
                "title": ovr.get("title") or title,
                "category": ovr.get("category") or cat,
                "overview": ovr.get("overview") or overview,
                "categories": valid_cats,
            }).encode("utf-8")
        )

    def _handle_tune(self):
        try:
            body = self._read_json_body()
            proj_name = (body.get("name") or "").strip()
            if not proj_name:
                self._send_cors_headers(400)
                self.wfile.write(json.dumps({"ok": False, "error": "Missing project name"}).encode("utf-8"))
                return

            cfg = load_wiki_config()
            valid_cats = list(cfg["categories"].keys())
            default_cat = valid_cats[0] if valid_cats else "General & Prototypes"

            clean_name = proj_name.replace(" ", "_")
            doc_path = os.path.join(WORKSPACE_DIR, "docs", f"{clean_name}.md")
            cur_title, cur_overview, assets_tail = extract_doc_parts(doc_path, proj_name)

            mode = body.get("mode", "manual")
            new_title = (body.get("title") or cur_title or proj_name).strip()
            new_cat = (body.get("category") or default_cat).strip()
            new_overview = (body.get("overview") or cur_overview).strip()
            user_prompt = (body.get("prompt") or "").strip()

            if mode == "ai" and user_prompt:
                ai_res = ai_tune_project(proj_name, new_title, new_cat, new_overview, user_prompt, cfg)
                new_title = ai_res["title"]
                new_cat = ai_res["category"]
                new_overview = ai_res["overview"]

            overrides = load_overrides(cfg)
            overrides[proj_name] = {
                "title": new_title,
                "category": new_cat,
                "overview": new_overview,
            }
            save_overrides(overrides, cfg)

            # Write updated markdown while preserving directory summary / assets tail
            new_md = f"# {new_title}\n\n## Overview\n\n{new_overview}\n"
            if assets_tail:
                new_md += "\n" + assets_tail.lstrip("\n")
            with open(doc_path, "w", encoding="utf-8") as f:
                f.write(new_md)

            # Rebuild catalog & mkdocs.yml
            subprocess.run([sys.executable, MAKE_WIKI_SCRIPT], cwd=WIKI_DIR, capture_output=True, timeout=60)

            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(
                json.dumps({
                    "ok": True,
                    "name": proj_name,
                    "title": new_title,
                    "category": new_cat,
                    "overview": new_overview,
                }).encode("utf-8")
            )
        except Exception as exc:
            self._send_cors_headers(500)
            self.wfile.write(json.dumps({"ok": False, "error": str(exc)}).encode("utf-8"))

    def _handle_build(self):
        try:
            body = self._read_json_body()
            proj_name = (body.get("name") or body.get("project") or "").strip()
            cfg = load_wiki_config()
            model = (body.get("model") or cfg["ollama_model"]).strip()
            overwrite = bool(body.get("overwrite", True))

            cmd = [sys.executable, BUILD_WIKI_SCRIPT, "--model", model]
            for p_dir in _get_configured_dirs(cfg):
                cmd.extend(["--projects-dir", p_dir])
            if proj_name:
                cmd.extend(["--project", proj_name])
            else:
                cmd.append("--all")
            if overwrite:
                cmd.append("--overwrite")

            proc = subprocess.run(cmd, cwd=WIKI_DIR, capture_output=True, text=True, timeout=300)
            if proc.returncode != 0:
                self._send_cors_headers(500)
                self.wfile.write(json.dumps({"ok": False, "error": proc.stderr or proc.stdout}).encode("utf-8"))
                return

            subprocess.run([sys.executable, MAKE_WIKI_SCRIPT], cwd=WIKI_DIR, capture_output=True, timeout=60)

            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps({
                "ok": True,
                "project": proj_name,
                "output": proc.stdout,
            }).encode("utf-8"))
        except Exception as exc:
            self._send_cors_headers(500)
            self.wfile.write(json.dumps({"ok": False, "error": str(exc)}).encode("utf-8"))

    def _handle_get_folders(self):
        cfg = load_wiki_config()
        folders = summarize_projects_dirs(_get_configured_dirs(cfg))
        self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
        self.wfile.write(
            json.dumps({
                "ok": True,
                "config_file": cfg.get("config_file", ""),
                "folders": folders,
            }).encode("utf-8")
        )

    def _handle_folder_list(self, req_path: str, show_hidden: bool):
        cfg = load_wiki_config()
        payload = list_directory_for_browser(
            req_path,
            show_hidden=show_hidden,
            configured_dirs=_get_configured_dirs(cfg),
        )
        self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
        self.wfile.write(json.dumps(payload).encode("utf-8"))

    def _handle_folder_suggest(self, prefix: str):
        raw = (prefix or "").strip()
        suggestions = []
        home = os.path.expanduser("~")
        if not raw:
            candidates = [
                os.path.join(home, "Projects"),
                os.path.join(home, "Nextcloud", "Projects"),
                os.path.join(home, "Documents"),
                os.path.join(home, "Desktop"),
            ]
            suggestions = [c for c in candidates if os.path.isdir(c)]
            if not suggestions:
                suggestions = [home]
        else:
            expanded = os.path.expanduser(raw)
            if expanded.endswith(os.sep) or (os.altsep and expanded.endswith(os.altsep)):
                parent = expanded
                name_prefix = ""
            else:
                parent = os.path.dirname(expanded) or os.sep
                name_prefix = os.path.basename(expanded).lower()
            if os.path.isdir(parent):
                try:
                    for name in sorted(os.listdir(parent)):
                        if name.startswith(".") and not name_prefix.startswith("."):
                            continue
                        if name_prefix and not name.lower().startswith(name_prefix):
                            continue
                        full = os.path.join(parent, name)
                        if os.path.isdir(full):
                            suggestions.append(full)
                        if len(suggestions) >= 25:
                            break
                except OSError:
                    pass
        self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
        self.wfile.write(json.dumps({"ok": True, "suggestions": suggestions}).encode("utf-8"))

    def _handle_set_folders(self):
        try:
            body = self._read_json_body()
            cfg = load_wiki_config()
            current = _get_configured_dirs(cfg)
            action = (body.get("action") or "").strip().lower()

            if isinstance(body.get("folders"), list):
                next_dirs = body["folders"]
            elif action == "add":
                new_path = (body.get("path") or "").strip()
                if not new_path:
                    raise ValueError("Folder path cannot be empty.")
                next_dirs = current + [new_path]
            elif action == "remove":
                rem_path = (body.get("path") or "").strip()
                rem_norm = normalize_projects_dirs([rem_path])
                rem_key = os.path.realpath(rem_norm[0]) if rem_norm and os.path.exists(rem_norm[0]) else (rem_norm[0] if rem_norm else "")
                next_dirs = []
                for d in current:
                    d_key = os.path.realpath(d) if os.path.exists(d) else os.path.abspath(d)
                    if d != rem_path and d_key != rem_key:
                        next_dirs.append(d)
            else:
                raise ValueError("Provide folders list or action ('add' / 'remove').")

            target_file, saved_dirs = save_projects_dirs(next_dirs)
            total_projects = len(load_json_file(PROJECTS_JSON, []))
            sync_ok = True
            sync_error = None
            if body.get("rescan", True):
                with _sync_lock:
                    proc = subprocess.run(
                        [sys.executable, MAKE_WIKI_SCRIPT],
                        cwd=WIKI_DIR,
                        capture_output=True,
                        text=True,
                        timeout=300,
                    )
                    sync_ok = proc.returncode == 0
                    if not sync_ok:
                        sync_error = (proc.stderr or proc.stdout or "").strip()
                    total_projects = len(load_json_file(PROJECTS_JSON, []))

            self._send_cors_headers(200, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(
                json.dumps({
                    "ok": True,
                    "config_file": str(target_file),
                    "folders": summarize_projects_dirs(saved_dirs),
                    "projects_count": total_projects,
                    "sync_ok": sync_ok,
                    "sync_error": sync_error,
                }).encode("utf-8")
            )
        except ValueError as exc:
            self._send_cors_headers(400, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps({"ok": False, "error": str(exc)}).encode("utf-8"))
        except Exception as exc:
            self._send_cors_headers(500, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps({"ok": False, "error": str(exc)}).encode("utf-8"))

    def _resolve_safe_project_file(self, rel_path: str, projects_dirs):
        clean_rel = (rel_path or "").lstrip("/")
        if not clean_rel:
            return None, False

        had_forbidden = False
        for root in projects_dirs:
            if not root:
                continue
            base_real = os.path.realpath(root)
            target_real = os.path.realpath(os.path.join(base_real, clean_rel))
            if not (target_real == base_real or target_real.startswith(base_real + os.sep)):
                had_forbidden = True
                continue
            if os.path.isfile(target_real):
                return target_real, False

        if "/" in clean_rel:
            first_seg, rest = clean_rel.split("/", 1)
            proj_dir = resolve_project_path(first_seg, projects_dirs)
            if proj_dir:
                proj_real = os.path.realpath(proj_dir)
                target_real = os.path.realpath(os.path.join(proj_real, rest))
                if not (target_real == proj_real or target_real.startswith(proj_real + os.sep)):
                    had_forbidden = True
                elif os.path.isfile(target_real):
                    return target_real, False

        return None, had_forbidden

    def _serve_project_file(self, encoded_rel_path: str):
        cfg = load_wiki_config()
        projects_dirs = _get_configured_dirs(cfg)
        rel_path = urllib.parse.unquote(encoded_rel_path).lstrip("/")
        target_real, had_forbidden = self._resolve_safe_project_file(rel_path, projects_dirs)

        if had_forbidden and target_real is None:
            self._send_cors_headers(403)
            self.wfile.write(json.dumps({"ok": False, "error": "Forbidden"}).encode("utf-8"))
            return

        if not target_real or not os.path.isfile(target_real):
            self._send_cors_headers(404)
            self.wfile.write(json.dumps({"ok": False, "error": "File not found"}).encode("utf-8"))
            return

        ctype, _ = mimetypes.guess_type(target_real)
        if not ctype:
            ctype = "application/octet-stream"

        try:
            fsize = os.path.getsize(target_real)
            self._send_cors_headers(
                200,
                content_type=ctype,
                extra_headers={
                    "Content-Length": str(fsize),
                    "Cache-Control": "public, max-age=3600",
                },
            )
            with open(target_real, "rb") as f:
                while True:
                    chunk = f.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            pass

    def _resolve_safe_project_doc(self, raw_slug: str, docs_dir: str = None):
        docs_base = docs_dir or os.path.join(WORKSPACE_DIR, "docs")
        docs_real = os.path.realpath(docs_base)
        clean = urllib.parse.unquote(raw_slug or "").strip().strip("/")
        if clean.lower().endswith(".pdf"):
            clean = clean[:-4]
        if clean.lower().endswith(".md"):
            clean = clean[:-3]
        if not clean or ".." in clean or "/" in clean or "\\" in clean or clean.startswith("."):
            return None, 403 if (".." in clean or "/" in clean or "\\" in clean) else 404
        if clean.lower() in {"index", "inventory-hub", "settings"}:
            return None, 404

        candidates = [f"{clean}.md"]
        alt = clean.replace(" ", "_")
        if alt != clean:
            candidates.append(f"{alt}.md")

        for fname in candidates:
            target_real = os.path.realpath(os.path.join(docs_real, fname))
            if not target_real.startswith(docs_real + os.sep):
                return None, 403
            if os.path.isfile(target_real):
                return target_real, 200
        return None, 404

    def _pdf_image_resolver(self, meta: Dict[str, Any]):
        """Returns a resolver that maps document image URLs to safe local project files."""
        cfg = load_wiki_config()
        projects_dirs = _get_configured_dirs(cfg)
        project_name = (meta.get("name") or "").strip()
        project_dir = resolve_project_path(project_name, projects_dirs) if project_name else None

        def resolve(src: str):
            raw = (src or "").strip()
            if not raw or raw.lower().startswith("data:"):
                return None
            parsed = urllib.parse.urlparse(raw)
            path = urllib.parse.unquote(parsed.path or "")
            if path.startswith("/files/"):
                target, _forbidden = self._resolve_safe_project_file(path[len("/files/") :], projects_dirs)
                return target
            if parsed.scheme or parsed.netloc or not project_dir or not path:
                return None
            base = os.path.realpath(project_dir)
            target = os.path.realpath(os.path.join(base, path.lstrip("/")))
            if target.startswith(base + os.sep) and os.path.isfile(target):
                return target
            return None

        return resolve

    def _handle_export_pdf(self, parsed):
        qs = urllib.parse.parse_qs(parsed.query)
        raw_slug = (qs.get("slug") or qs.get("name") or [""])[0]
        if not raw_slug and parsed.path.startswith("/export-pdf/"):
            raw_slug = parsed.path[len("/export-pdf/"):]
        inline = (qs.get("inline") or ["0"])[0] == "1"

        doc_path, status = self._resolve_safe_project_doc(raw_slug)
        if status == 403:
            self._send_cors_headers(403)
            self.wfile.write(json.dumps({"ok": False, "error": "Forbidden"}).encode("utf-8"))
            return
        if not doc_path:
            self._send_cors_headers(404)
            self.wfile.write(json.dumps({"ok": False, "error": "Project article not found"}).encode("utf-8"))
            return

        with open(doc_path, "r", encoding="utf-8", errors="ignore") as f:
            md_text = f.read()

        doc_fname = os.path.basename(doc_path)
        stem = doc_fname[:-3]
        catalog = load_json_file(PROJECTS_JSON, [])
        meta = {}
        for item in catalog:
            if item.get("file") == doc_fname or item.get("name", "").replace(" ", "_") == stem:
                meta = item
                break

        pdf_bytes = render_markdown_to_pdf(
            md_text,
            title=meta.get("title") or stem.replace("_", " "),
            category=meta.get("category") or "",
            updated_date=meta.get("modified_date") or "",
            source_label=meta.get("source_label") or "",
            image_resolver=self._pdf_image_resolver(meta),
        )
        safe_fn = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("_") or "project"
        disp = "inline" if inline else "attachment"
        self._send_cors_headers(
            200,
            content_type="application/pdf",
            extra_headers={
                "Content-Disposition": f'{disp}; filename="{safe_fn}.pdf"',
                "Content-Length": str(len(pdf_bytes)),
                "Cache-Control": "no-store",
            },
        )
        self.wfile.write(pdf_bytes)

    def _handle_sync(self):
        if not _sync_lock.acquire(blocking=False):
            self._send_cors_headers(409, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(
                json.dumps({"ok": False, "error": "A sync is already in progress."}).encode("utf-8")
            )
            return

        try:
            before_count = len(load_json_file(PROJECTS_JSON, []))
            scripts = [INSPECT_SCRIPT, REBUILD_SCRIPT, MAKE_WIKI_SCRIPT]
            outputs = []
            warnings = []
            error = None
            for script in scripts:
                proc = subprocess.run(
                    [sys.executable, script],
                    cwd=WIKI_DIR,
                    capture_output=True,
                    text=True,
                    timeout=300,
                )
                if (proc.stdout or "").strip():
                    outputs.append((proc.stdout or "").strip())
                if proc.returncode != 0:
                    failure = f"{os.path.basename(script)}: {(proc.stderr or proc.stdout or '').strip()}"
                    if script == MAKE_WIKI_SCRIPT:
                        error = failure
                        break
                    warnings.append(failure)
            after_count = len(load_json_file(PROJECTS_JSON, []))
            payload = {
                "ok": error is None,
                "projects_count": after_count,
                "added_count": max(0, after_count - before_count),
                "output": "\n".join(outputs),
                "warnings": warnings,
                "error": error,
            }
            self._send_cors_headers(200 if error is None else 500, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps(payload).encode("utf-8"))
        except Exception as exc:
            self._send_cors_headers(500, extra_headers={"Cache-Control": "no-store"})
            self.wfile.write(json.dumps({"ok": False, "error": str(exc)}).encode("utf-8"))
        finally:
            _sync_lock.release()

    def log_message(self, format, *args):
        pass


class Port8000RedirectHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        cfg = load_wiki_config()
        self.send_response(302)
        self.send_header("Location", f"http://{cfg['site_domain']}{self.path}")
        self.end_headers()

    def log_message(self, format, *args):
        pass


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_redirect_server():
    try:
        with ReusableTCPServer(("127.0.0.1", 8000), Port8000RedirectHandler) as httpd:
            httpd.serve_forever()
    except Exception:
        pass


def main():
    cfg = load_wiki_config()
    api_port = cfg["port_api"]
    enable_redirect = os.environ.get("WIKI_REDIRECT_8000", "0") == "1"

    if enable_redirect:
        t = threading.Thread(target=start_redirect_server, daemon=True)
        t.start()

    try:
        with ReusableTCPServer(("127.0.0.1", api_port), SyncAPIHandler) as httpd:
            httpd.serve_forever()
    except OSError:
        pass


if __name__ == "__main__":
    main()
