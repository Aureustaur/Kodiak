#!/usr/bin/env python3
"""
inspect_projects.py - Inspects local project directories to collect file trees,
extensions, sizes, and representative text snippets for indexing.
Writes output to projects_inventory.json (local/untracked).
"""
import json
import os
import re
import sys

from wiki_config import load_wiki_config, ensure_workspace_ready, iter_project_folders

WIKI_DIR = str(ensure_workspace_ready())
OUT_PATH = os.path.join(WIKI_DIR, "projects_inventory.json")

EMOJI_PATTERN = re.compile(
    r'[\U0001F000-\U0001FAFF'
    r'\U00002700-\U000027BF'
    r'\U00002600-\U000026FF'
    r'\U00002B50-\U00002B55'
    r'\U0000231A-\U000023FA]'
)


def strip_emojis(text: str) -> str:
    return EMOJI_PATTERN.sub('', text)

TEXT_EXTS = {
    ".md", ".txt", ".py", ".rs", ".c", ".cpp", ".h", ".hpp", ".ino",
    ".sh", ".js", ".ts", ".html", ".css", ".json", ".yaml", ".yml",
    ".toml", ".ini", ".cfg", ".scad", ".gcode", ".csv",
}

SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "build",
    ".pio", ".vscode", ".idea", "dist", "target", "site",
}


def scan_projects():
    cfg = load_wiki_config()
    projects_dirs = cfg.get("projects_dirs") or [cfg["projects_dir"]]
    inventory = {}

    existing_roots = [d for d in projects_dirs if os.path.isdir(d)]
    if not existing_roots:
        print(f":: [ProjectsWiki] Error: No projects directory found in: {projects_dirs}")
        return

    print(f":: [ProjectsWiki] Scanning projects directories: {', '.join(existing_roots)}")
    for proj_name, proj_path, root_dir in iter_project_folders(existing_roots):

        files_list = []
        subdirs = set()
        ext_counts = {}
        snippets = []
        total_size = 0

        for root, dirs, files in os.walk(proj_path):
            dirs[:] = [d for d in sorted(dirs) if d not in SKIP_DIRS and not d.startswith(".")]
            rel_root = os.path.relpath(root, proj_path)
            if rel_root != ".":
                subdirs.add(rel_root)

            for fname in sorted(files):
                if fname.startswith("."):
                    continue
                fpath = os.path.join(root, fname)
                rel_path = fname if rel_root == "." else os.path.join(rel_root, fname)
                try:
                    sz = os.path.getsize(fpath)
                except OSError:
                    sz = 0
                total_size += sz
                ext = os.path.splitext(fname)[1].lower() or "(no ext)"
                ext_counts[ext] = ext_counts.get(ext, 0) + 1
                if len(files_list) < 120:
                    files_list.append({"path": rel_path, "size": sz, "ext": ext})

                # Capture real README or code snippets
                if ext in TEXT_EXTS and len(snippets) < 8 and sz > 0:
                    is_priority = any(
                        k in fname.lower()
                        for k in ("readme", "note", "info", "bom", "main", "config", "setup")
                    )
                    if is_priority or len(snippets) < 4:
                        try:
                            with open(fpath, "r", encoding="utf-8", errors="ignore") as f:
                                content = f.read(1500).strip()
                            if content:
                                snippets.append({"file": rel_path, "excerpt": strip_emojis(content)})
                        except Exception:
                            pass

        inventory[proj_name] = {
            "name": proj_name,
            "source_dir": root_dir,
            "full_path": proj_path,
            "total_files": sum(ext_counts.values()),
            "total_size_bytes": total_size,
            "subdirs": sorted(subdirs)[:40],
            "ext_counts": ext_counts,
            "files": files_list,
            "snippets": snippets,
        }

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(inventory, f, indent=2)
    print(f":: [ProjectsWiki] Scanned {len(inventory)} projects into {OUT_PATH}")


if __name__ == "__main__":
    scan_projects()
