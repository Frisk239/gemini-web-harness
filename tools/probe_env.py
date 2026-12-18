#!/usr/bin/env python3
"""
Gemini Web Sandbox Capability Probe (Read-Only + Workspace-Local Write Check)

Safely inspects the sandbox runtime environment without accessing host services
or dumping environment variables/secrets. Writes a compact JSON report to:
  .harness/probe_result.json
"""

from __future__ import annotations

import importlib.util
import json
import os
import platform
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path

CLI_CANDIDATES = [
    # Shells & coreutils
    "sh", "bash", "zsh", "pwsh", "powershell", "cmd",
    # Runtimes & package managers
    "python", "python3", "pip", "pip3", "uv",
    "node", "npm", "npx", "pnpm", "bun", "deno",
    "go", "rustc", "cargo", "java",
    # Search, diff & VCS
    "git", "rg", "grep", "ag", "fd", "find", "jq", "yq", "sed", "awk", "diff", "patch",
    # Document / media / archive utilities
    "pandoc", "soffice", "libreoffice", "pdftoppm", "pdftotext", "gs", "tesseract",
    "ffmpeg", "magick", "convert", "zip", "unzip", "tar", "gzip", "sqlite3",
]

PYTHON_PACKAGES = [
    # Office & PDF
    "openpyxl", "xlsxwriter", "xlrd", "docx", "pptx", "pypdf", "pypdf2", "fitz",
    "pdfplumber", "reportlab", "weasyprint", "mammoth", "odf",
    # Data & parsing
    "pandas", "numpy", "scipy", "matplotlib", "PIL", "yaml", "toml", "tomllib",
    "lxml", "bs4", "markdown", "markdown_it", "jinja2", "pydantic", "jsonschema",
    # Search / AST / code
    "tree_sitter", "pygments", "chardet", "charset_normalizer", "regex", "rich",
    "tiktoken",
]


def get_cmd_version(cmd: str) -> str | None:
    path = shutil.which(cmd)
    if not path:
        return None
    flag_candidates = {
        "java": ["-version"],
        "ffmpeg": ["-version"],
        "gs": ["--version"],
        "sqlite3": ["--version"],
        "unzip": ["-v"],
        "zip": ["-v"],
    }
    flags = flag_candidates.get(cmd, ["--version"])
    try:
        proc = subprocess.run(
            [path, *flags],
            capture_output=True,
            timeout=3,
        )
        raw = proc.stdout or proc.stderr or b""
        if raw.startswith(b"\xff\xfe") or (len(raw) >= 4 and raw[1:2] == b"\x00"):
            text = raw.decode("utf-16-le", errors="replace")
        else:
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                text = raw.decode("gb18030", errors="replace")
        out = text.strip().splitlines()
        first = out[0].strip() if out else "available"
        return first[:120]
    except Exception:
        return "available"


def check_workspace_io(root: Path) -> dict:
    result: dict = {
        "cwd": str(root),
        "cwd_entries": sorted(p.name for p in root.iterdir())[:50],
        "can_create_hidden_dir": False,
        "can_write_utf8": False,
        "can_run_sqlite_fts5": False,
        "case_sensitive_fs": None,
        "can_create_symlink": False,
        "tempdir": tempfile.gettempdir(),
    }

    harness_tmp = root / ".harness" / "tmp"
    try:
        harness_tmp.mkdir(parents=True, exist_ok=True)
        result["can_create_hidden_dir"] = True

        test_file = harness_tmp / "utf8_测试.txt"
        payload = "gemini-web-harness probe OK 中文\n"
        test_file.write_text(payload, encoding="utf-8")
        result["can_write_utf8"] = test_file.read_text(encoding="utf-8") == payload

        # Case sensitivity check inside .harness/tmp
        upper_file = harness_tmp / "CaseCheck.tmp"
        lower_file = harness_tmp / "casecheck.tmp"
        upper_file.write_text("upper", encoding="utf-8")
        result["case_sensitive_fs"] = not lower_file.exists()

        # Symlink check inside .harness/tmp
        link_path = harness_tmp / "symlink_test.txt"
        if link_path.exists() or link_path.is_symlink():
            link_path.unlink()
        try:
            os.symlink(test_file.name, link_path)
            result["can_create_symlink"] = link_path.is_symlink()
        except Exception:
            result["can_create_symlink"] = False
        finally:
            if link_path.exists() or link_path.is_symlink():
                link_path.unlink()

        for p in (test_file, upper_file):
            if p.exists():
                p.unlink()
    except Exception as exc:
        result["io_error"] = str(exc)

    # SQLite + FTS5 check (critical for local knowledge/context indexing)
    try:
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE VIRTUAL TABLE t USING fts5(content)")
        conn.execute("INSERT INTO t VALUES ('gemini web harness fts5 test')")
        row = conn.execute("SELECT content FROM t WHERE t MATCH 'fts5'").fetchone()
        conn.close()
        result["can_run_sqlite_fts5"] = bool(row)
    except Exception as exc:
        result["sqlite_fts5_error"] = str(exc)

    return result


def check_node_capabilities() -> dict:
    node_path = shutil.which("node")
    if not node_path:
        return {"available": False}
    info: dict = {"available": True, "version": get_cmd_version("node")}
    try:
        proc = subprocess.run(
            [
                node_path,
                "-e",
                (
                    "console.log(JSON.stringify({"
                    "node: process.version,"
                    "platform: process.platform,"
                    "arch: process.arch,"
                    "hasFetch: typeof fetch === 'function',"
                    "hasNodeSqlite: (() => { try { require('node:sqlite'); return true; } catch { return false; } })()"
                    "}))"
                ),
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            info["details"] = json.loads(proc.stdout.strip())
    except Exception as exc:
        info["error"] = str(exc)
    return info


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    t0 = time.time()
    root = Path.cwd()

    available_clis = {}
    for cmd in CLI_CANDIDATES:
        ver = get_cmd_version(cmd)
        if ver is not None:
            available_clis[cmd] = ver

    installed_py_pkgs = []
    for pkg in PYTHON_PACKAGES:
        if importlib.util.find_spec(pkg) is not None:
            installed_py_pkgs.append(pkg)

    safe_env = {
        k: os.environ.get(k)
        for k in ("SHELL", "LANG", "LC_ALL", "TERM", "TZ", "PYTHONIOENCODING")
        if os.environ.get(k)
    }

    report = {
        "schema_version": "1.0",
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "elapsed_ms": int((time.time() - t0) * 1000),
        "system": {
            "os_name": os.name,
            "platform": platform.platform(),
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "cpu_count": os.cpu_count(),
            "python_version": sys.version.split()[0],
            "python_executable": sys.executable,
            "sqlite_version": sqlite3.sqlite_version,
            "safe_env": safe_env,
        },
        "workspace_io": check_workspace_io(root),
        "cli_tools": available_clis,
        "node": check_node_capabilities(),
        "python_packages": installed_py_pkgs,
    }

    out_dir = root / ".harness"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "probe_result.json"
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Also print a compact human-readable summary to stdout
    print("=== Gemini Sandbox Probe Summary ===")
    print(f"OS        : {report['system']['system']} ({report['system']['machine']}) | {report['system']['platform']}")
    print(f"Python    : {report['system']['python_version']} (SQLite {report['system']['sqlite_version']}, FTS5={report['workspace_io']['can_run_sqlite_fts5']})")
    print(f"Node      : {report['node'].get('version') if report['node'].get('available') else 'not found'}")
    print(f"HiddenDir : {report['workspace_io']['can_create_hidden_dir']} | UTF8={report['workspace_io']['can_write_utf8']} | Symlink={report['workspace_io']['can_create_symlink']} | CaseSensitive={report['workspace_io']['case_sensitive_fs']}")
    print(f"CLIs ({len(available_clis)}): {', '.join(sorted(available_clis.keys()))}")
    print(f"PyPkgs({len(installed_py_pkgs)}): {', '.join(installed_py_pkgs)}")
    print(f"Saved JSON: {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
