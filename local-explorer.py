"""Optional, standard-library-only Windows Explorer companion for Video Frame Picker."""
from __future__ import annotations

import argparse
import ctypes
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import sqlite3
import struct
from dataclasses import dataclass
import sys
import threading
import webbrowser

HOST = "127.0.0.1"
MAX_FILES = 5000
MAX_ENTRIES = 100_000
MAX_DEPTH = 40
BLOCKED_ATTRIBUTES = 0x400 | 0x1000 | 0x40000 | 0x400000  # reparse/offline/on-demand
MEDIA = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".ogv": "video/ogg", ".ogg": "video/ogg",
    ".3gp": "video/3gpp", ".wmv": "video/x-ms-wmv", ".flv": "video/x-flv",
    ".mts": "video/mp2t", ".m2ts": "video/mp2t", ".ts": "video/mp2t", ".vob": "video/mpeg",
}
ID = re.compile(r"(?:video|reveal)/([a-f0-9]{32})\Z")
RANGE = re.compile(r"bytes=(\d{0,20})-(\d{0,20})\Z", re.ASCII)
CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "media-src blob: 'self'; img-src blob: data:; connect-src 'self'; object-src 'none'; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


class Refused(OSError):
    """The selected file or folder can no longer be used safely."""


def blocked(st: os.stat_result) -> bool:
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & BLOCKED_ATTRIBUTES)


def identity(st: os.stat_result) -> tuple[int, int]:
    return st.st_dev, st.st_ino


def fingerprint(st: os.stat_result) -> tuple[int, int, int, int]:
    return *identity(st), st.st_size, st.st_mtime_ns


def approved_folder(value: Path) -> Path:
    if not value.is_absolute() or value.parent == value or ".." in value.parts:
        raise Refused("请选择本机磁盘中的绝对子目录。")
    if os.name == "nt":
        # Refuse UNC, mapped drives and other nonlocal Windows namespaces.
        if not re.fullmatch(r"[A-Za-z]:", value.drive):
            raise Refused("只支持本机磁盘，不支持网络或 UNC 路径。")
        drive_type = ctypes.WinDLL("kernel32", use_last_error=True).GetDriveTypeW
        drive_type.argtypes = [ctypes.c_wchar_p]
        drive_type.restype = ctypes.c_uint
        if drive_type(value.anchor) not in (2, 3, 5, 6):
            raise Refused("请选择本机磁盘，不支持网络映射盘。")
    for parent in (*reversed(value.parents), value):
        status = parent.lstat()
        if blocked(status) or not stat.S_ISDIR(status.st_mode):
            raise Refused("目录不能是符号链接、目录联接或仅联机的云文件夹。")
    final = value.resolve(strict=True)
    if final != value:
        raise Refused("请选择真实目录，不支持重定向的路径。")
    return final


@dataclass(frozen=True)
class File:
    path: Path
    relative: tuple[str, ...]
    kind: str
    tag: tuple[int, int, int, int]

    def mark(self, key: str) -> dict:
        return {
            "id": key, "relative": "/".join(self.relative), "type": self.kind,
            "size": self.tag[2], "modified": self.tag[3] // 1_000_000,
        }


class ApprovedLibrary:
    def __init__(self, folder: Path):
        self.folder = approved_folder(folder)
        self.directory_tag = identity(self.folder.lstat())
        self.files: dict[str, File] = {}
        self.truncated = False
        stack = [(self.folder, ())]
        inspected = 0
        while stack and not self.truncated:
            directory, prefix = stack.pop()
            # Recheck directory entries before scanning, not only when queuing.
            try:
                self.check_directory(directory)
                with os.scandir(directory) as entries:
                    for e in entries:
                        inspected += 1
                        if inspected > MAX_ENTRIES or len(self.files) >= MAX_FILES:
                            self.truncated = True
                            break
                        if e.name.casefold() == PROJECT_DIR:
                            continue
                        parts = (*prefix, e.name)
                        try:
                            st = e.stat(follow_symlinks=False)
                        except OSError:
                            continue
                        if blocked(st):
                            continue
                        if stat.S_ISDIR(st.st_mode):
                            if len(parts) < MAX_DEPTH:
                                stack.append((Path(e.path), parts))
                            else:
                                self.truncated = True
                                break
                        elif stat.S_ISREG(st.st_mode):
                            kind = MEDIA.get(Path(e.name).suffix.casefold())
                            if kind and st.st_size > 0:
                                path = Path(e.path)
                                try:
                                    actual = path.lstat()
                                except OSError:
                                    continue
                                # Windows DirEntry.stat() zeroes device/file IDs. Use
                                # a fresh path stat, comparable to the opened handle.
                                if blocked(actual) or not stat.S_ISREG(actual.st_mode) or actual.st_size <= 0:
                                    continue
                                self.files[secrets.token_hex(16)] = File(
                                    path, parts, kind, fingerprint(actual))
            except OSError:
                if directory == self.folder:
                    raise
                # An inaccessible/removed subdirectory is not assigned any new entries.
                continue

    def check_directory(self, directory: Path) -> None:
        parts = directory.relative_to(self.folder).parts
        if any(c in ("", ".", "..") for c in parts):
            raise Refused()
        here = self.folder
        root_stat = here.lstat()
        if (blocked(root_stat) or not stat.S_ISDIR(root_stat.st_mode)
                or identity(root_stat) != self.directory_tag or here.resolve(strict=True) != here):
            raise Refused()
        for part in parts:
            here /= part
            info = here.lstat()
            if blocked(info) or not stat.S_ISDIR(info.st_mode):
                raise Refused()
        if here.resolve(strict=True) != here:
            raise Refused()

    def check_file(self, entry: File) -> None:
        self.check_directory(entry.path.parent)
        st = entry.path.lstat()
        if (blocked(st) or not stat.S_ISREG(st.st_mode) or fingerprint(st) != entry.tag
                or entry.path.resolve(strict=True) != entry.path):
            raise Refused()

    def open_file(self, entry: File):
        self.check_file(entry)
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
        flags |= getattr(os, "O_NONBLOCK", 0)
        f = os.fdopen(os.open(entry.path, flags), "rb")
        try:
            s = os.fstat(f.fileno())
            if blocked(s) or not stat.S_ISREG(s.st_mode) or fingerprint(s) != entry.tag:
                raise Refused()
            self.check_file(entry)
            return f
        except BaseException:
            f.close()
            raise

    def manifest(self) -> bytes:
        return json.dumps({
            "folder": self.folder.name, "files": [val.mark(key) for key, val in self.files.items()],
            "truncated": self.truncated,
        }, ensure_ascii=True, separators=(",", ":")).encode("ascii")


def select_in_explorer(path: Path, shell=None, ole=None) -> None:
    """Open the parent and highlight exactly one file via the Windows Shell API."""
    if shell is None or ole is None:
        if os.name != "nt":
            raise Refused("资源管理器仅在 Windows 上可用。")
        shell = ctypes.WinDLL("shell32", use_last_error=True)
        ole = ctypes.WinDLL("ole32", use_last_error=True)
    hresult = ctypes.c_int32
    init = ole.CoInitializeEx
    init.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    init.restype = hresult
    uninit = ole.CoUninitialize
    uninit.argtypes = []
    uninit.restype = None
    free = ole.CoTaskMemFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = None
    parse = shell.SHParseDisplayName
    parse.argtypes = [
        ctypes.c_wchar_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_uint32, ctypes.c_void_p,
    ]
    parse.restype = hresult
    select = shell.SHOpenFolderAndSelectItems
    select.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32]
    select.restype = hresult
    if init(None, 2) < 0:  # COINIT_APARTMENTTHREADED
        raise OSError("无法初始化 Windows Shell。")
    pidl = ctypes.c_void_p()
    try:
        if parse(str(path), None, ctypes.byref(pidl), 0, None) < 0 or not pidl.value:
            raise OSError("无法定位文件。")
        if select(pidl, 0, None, 0) < 0:
            raise OSError("无法在资源管理器中选中文件。")
    finally:
        if pidl.value:
            free(pidl)
        uninit()


def byte_range(header: str, size: int) -> tuple[int, int]:
    m = RANGE.fullmatch(header)
    if not m or size == 0:
        raise ValueError()
    a, b = m.groups()
    if not a:
        if not b or int(b) == 0:
            raise ValueError()
        return max(0, size - int(b)), size - 1
    start = int(a)
    end = min(size - 1, int(b)) if b else size - 1
    if start >= size or end < start:
        raise ValueError()
    return start, end


def browser_html(file: Path) -> bytes:
    html = file.read_text(encoding="utf-8")
    for src, dst in (
        ('<html lang="zh-CN">', '<html lang="zh-CN" data-local-explorer="1">'),
        ("media-src blob:;", "media-src blob: 'self';"),
        ("connect-src 'none';", "connect-src 'self';"),
    ):
        if html.count(src) != 1:
            raise Refused("找不到可用的离线页面，请重新解压完整 ZIP。")
        html = html.replace(src, dst, 1)
    return html.encode("utf-8")


PROJECT_DIR = "video-frame-picker-project"
PROJECT_FILE = "project.sqlite3"
PROJECT_APP_ID = 0x56465031
PROJECT_VERSION = 1
PROJECT_MAX_COUNT = 240
PROJECT_MAX_BYTES = 256 * 1024 * 1024
PROJECT_MAX_IMAGE = 100 * 1024 * 1024
PROJECT_MAX_STATE = 10 * 1024 * 1024
PROJECT_ID = re.compile(r"[a-f0-9]{32}\Z")
PROJECT_FRAME_ROUTE = re.compile(r"project/frame/([a-f0-9]{32})\Z")
PROJECT_SCHEMA = {
    "project_state": "CREATE TABLE project_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, commit_id TEXT NOT NULL, document TEXT NOT NULL) STRICT",
    "project_png": "CREATE TABLE project_png (id TEXT PRIMARY KEY, width INTEGER NOT NULL, height INTEGER NOT NULL, body BLOB NOT NULL) STRICT",
}


class ProjectError(Refused):
    pass


class ProjectConflict(ProjectError):
    pass


def blank_project():
    return {"version": PROJECT_VERSION, "prefix": "", "newLabel": "object", "active": None, "frames": []}


def project_text(value, limit):
    return isinstance(value, str) and len(value) <= limit


def project_int(value, low, high):
    return type(value) is int and low <= value <= high


def project_number(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


def project_dict(value, *keys):
    return type(value) is dict and value.keys() == set(keys)


def project_id(value):
    return isinstance(value, str) and PROJECT_ID.fullmatch(value) is not None


def project_src(value):
    if not project_dict(value, "p", "z", "m", "h"):
        return False
    p = value["p"]
    return (project_text(p, 2400) and bool(p) and not re.search(r"[\\:\x00-\x1f]", p)
            and all(q not in ("", ".", "..") for q in p.split("/"))
            and project_int(value["z"], 1, (1 << 53) - 1)
            and project_int(value["m"], -(1 << 53) + 1, (1 << 53) - 1)
            and isinstance(value["h"], str) and re.fullmatch(r"[a-f0-9]{64}|[0-9]{1,10}", value["h"]) is not None)


def validate_project(doc):
    def bad():
        raise ProjectError("项目格式不受支持或内容不完整，未修改原项目。")
    if (not project_dict(doc, "version", "prefix", "newLabel", "active", "frames")
            or not project_int(doc["version"], PROJECT_VERSION, PROJECT_VERSION)
            or not project_text(doc["prefix"], 80) or not project_text(doc["newLabel"], 80)):
        bad()
    if doc["active"] is not None:
        a = doc["active"]
        if not project_dict(a, "src", "time") or not project_src(a["src"]) or not project_number(a["time"], 0, 1e10):
            bad()
    if not isinstance(doc["frames"], list) or len(doc["frames"]) > PROJECT_MAX_COUNT:
        bad()
    seen = set()
    for f in doc["frames"]:
        if (not project_dict(f, "id", "src", "t", "exact", "w", "h", "label", "kind", "boxes")
                or not project_id(f["id"]) or f["id"] in seen or not project_src(f["src"])
                or not project_number(f["t"], 0, 1e10) or type(f["exact"]) is not bool
                or not project_int(f["w"], 1, 16384) or not project_int(f["h"], 1, 16384)
                or f["w"] * f["h"] > 24_000_000 or not project_text(f["label"], 80)
                or f["kind"] not in ("manual", "batch") or not isinstance(f["boxes"], list) or len(f["boxes"]) > 100):
            bad()
        seen.add(f["id"])
        for box in f["boxes"]:
            if (not project_dict(box, "x1", "y1", "x2", "y2", "label")
                    or not project_number(box["x1"], 0, f["w"]) or not project_number(box["x2"], box["x1"], f["w"])
                    or not project_number(box["y1"], 0, f["h"]) or not project_number(box["y2"], box["y1"], f["h"])
                    or not project_text(box["label"], 80) or not box["label"]):
                bad()
    return doc


def project_json(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))


def project_png(data):
    if (len(data) < 45 or len(data) > PROJECT_MAX_IMAGE
            or data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
            or data[-12:] != b"\x00\x00\x00\x00IEND\xaeB\x60\x82"):
        raise ProjectError("截图不是可保存的 PNG。")
    w, h = struct.unpack_from(">II", data, 16)
    if not (1 <= w <= 16384 and 1 <= h <= 16384 and w * h <= 24_000_000):
        raise ProjectError("截图超过允许的像素范围。")
    return w, h


class ProjectStore:
    """Only the dedicated directory under the explicit library root is writable."""
    def __init__(self, library):
        self.library = library
        self.folder = library.folder / PROJECT_DIR
        self.file = self.folder / PROJECT_FILE
        self.disabled = ""
        self.readonly = False
        try:
            if library.folder.name.casefold() == PROJECT_DIR:
                raise ProjectError("请打开素材目录，不要直接选项目子文件夹。")
            library.check_directory(library.folder)
            try:
                self.folder.mkdir()
                created = True
            except FileExistsError:
                created = False
            library.check_directory(self.folder)
            self.tag = identity(self.folder.lstat())
            if created:
                fd = os.open(self.file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                os.close(fd)
            else:
                self._check_paths()
                self.readonly = not (os.access(self.file, os.W_OK) and os.access(self.folder, os.W_OK))
            self.file_tag = identity(self.file.lstat())
            with self.open() as con:
                if created:
                    con.execute("BEGIN IMMEDIATE")
                    con.execute(f"PRAGMA application_id={PROJECT_APP_ID}")
                    con.execute(f"PRAGMA user_version={PROJECT_VERSION}")
                    for sql in PROJECT_SCHEMA.values():
                        con.execute(sql)
                    con.execute("INSERT INTO project_state VALUES (1,0,?,?)", ("", project_json(blank_project())))
                    con.commit()
                self._state(con)
        except ProjectError as exc:
            self.disabled = str(exc) or "无法读取原项目；未覆盖任何项目文件。"
        except (OSError, sqlite3.Error, ValueError):
            self.disabled = "项目无法打开或写入；已保留原文件。可手动导出本次工作。"

    def _check_paths(self):
        self.library.check_directory(self.folder)
        if identity(self.folder.lstat()) != self.tag:
            raise ProjectError("项目目录已变更；为保护原文件已停写。")
        for name in (PROJECT_FILE, PROJECT_FILE + "-journal", PROJECT_FILE + "-wal", PROJECT_FILE + "-shm"):
            path = self.folder / name
            try:
                st = path.lstat()
            except FileNotFoundError:
                if name == PROJECT_FILE:
                    raise ProjectError("发现同名项目文件夹，但找不到可识别的项目；不会覆盖。")
                continue
            if blocked(st) or not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or path.resolve(strict=True) != path:
                raise ProjectError("项目含链接或非普通文件，未修改原文件。")
            if name.endswith(("-wal", "-shm")):
                raise ProjectError("项目日志格式不受支持，未修改原文件。")
            if st.st_size > 650 * 1024 * 1024:
                raise ProjectError("项目文件超过读取上限，未修改原文件。")
            if name == PROJECT_FILE and hasattr(self, "file_tag") and identity(st) != self.file_tag:
                raise ProjectError("项目文件已被替换；为保护原文件已停写。")

    @contextmanager
    def open(self, *, writes=False):
        if self.disabled:
            raise ProjectError(self.disabled)
        if writes and self.readonly:
            raise ProjectError("项目目录为只读。本次修改请先导出，原项目未被覆盖。")
        self._check_paths()
        uri = self.file.as_uri() + ("?mode=ro" if self.readonly else "?mode=rw")
        con = sqlite3.connect(uri, uri=True, isolation_level=None, timeout=3)
        try:
            con.execute("PRAGMA trusted_schema=OFF")
            con.execute("PRAGMA synchronous=FULL")
            if con.execute("PRAGMA journal_mode").fetchone() != ("delete",):
                raise ProjectError("项目日志格式不受支持，未修改原文件。")
            yield con
        finally:
            con.close()

    def _state(self, con, *, check_images=False):
        if (con.execute("PRAGMA application_id").fetchone() != (PROJECT_APP_ID,)
                or con.execute("PRAGMA user_version").fetchone() != (PROJECT_VERSION,)):
            raise ProjectError("发现同名文件夹，但不是支持的项目版本；不会覆盖。")
        actual = dict(con.execute("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'"))
        if actual != PROJECT_SCHEMA:
            raise ProjectError("项目结构异常；不会覆盖。")
        row = con.execute("SELECT revision,commit_id,document FROM project_state WHERE singleton=1 AND length(document)<=?",
                          (PROJECT_MAX_STATE,)).fetchone()
        if not row:
            raise ProjectError("项目进度缺失；不会覆盖。")
        rev, key, raw = row
        if not project_int(rev, 0, (1 << 53) - 2) or (key != "" if rev == 0 else not project_id(key)):
            raise ProjectError("项目版本记录损坏；不会覆盖。")
        try:
            state = validate_project(json.loads(raw))
        except (TypeError, ValueError, RecursionError, OverflowError) as exc:
            raise ProjectError("项目进度无法解析；不会覆盖。") from exc
        if check_images:
            self._check_images(con, state)
        return rev, key, state

    @staticmethod
    def _check_images(con, state):
        records = {i: (w, h, length) for i, w, h, length in con.execute("SELECT id,width,height,length(body) FROM project_png LIMIT 481")}
        total = 0
        for frame in state["frames"]:
            r = records.get(frame["id"])
            if not r or r[:2] != (frame["w"], frame["h"]) or not (45 <= r[2] <= PROJECT_MAX_IMAGE):
                raise ProjectError("项目截图不完整；未替换原进度。")
            total += r[2]
        if total > PROJECT_MAX_BYTES:
            raise ProjectError("已超过项目截图总大小上限。")

    def load(self):
        with self.open() as con:
            con.execute("BEGIN")
            rev, _, state = self._state(con, check_images=True)
            return {"available": True, "readonly": self.readonly, "revision": rev, "state": state}

    def frame(self, key):
        with self.open() as con:
            con.execute("BEGIN")
            _, _, doc = self._state(con)
            f = next((f for f in doc["frames"] if f["id"] == key), None)
            if not f:
                return None
            r = con.execute("SELECT body FROM project_png WHERE id=? AND length(body) BETWEEN 45 AND ?", (key, PROJECT_MAX_IMAGE)).fetchone()
            if not r or project_png(r[0]) != (f["w"], f["h"]):
                raise ProjectError("项目截图损坏；未覆盖原项目。")
            return r[0]

    def put(self, key, revision, data):
        w, h = project_png(data)
        with self.open(writes=True) as con:
            con.execute("BEGIN IMMEDIATE")
            current, _, doc = self._state(con, check_images=True)
            if current != revision:
                raise ProjectConflict("另一个页面已保存更新。本页未覆盖项目。")
            found = con.execute("SELECT length(body) FROM project_png WHERE id=?", (key,)).fetchone()
            if found:
                if found[0] != len(data) or con.execute("SELECT body=? FROM project_png WHERE id=?", (data, key)).fetchone() != (1,):
                    raise ProjectError("截图标识已存在但内容不同；不会覆盖。")
            else:
                count, total = con.execute("SELECT count(*),coalesce(sum(length(body)),0) FROM project_png").fetchone()
                if count >= 480 or total + len(data) > PROJECT_MAX_BYTES * 2:
                    raise ProjectError("项目临时截图达到上限。请导出未保存的工作，再重新打开。")
                con.execute("INSERT INTO project_png VALUES (?,?,?,?)", (key, w, h, data))
            con.commit()

    def commit(self, envelope):
        if (not project_dict(envelope, "revision", "commitId", "state")
                or not project_int(envelope["revision"], 0, (1 << 53) - 2) or not project_id(envelope["commitId"])):
            raise ProjectError("保存请求格式不正确。")
        rev, key, state = envelope["revision"], envelope["commitId"], validate_project(envelope["state"])
        raw = project_json(state)
        if len(raw) > PROJECT_MAX_STATE:
            raise ProjectError("项目标注数据超过上限。")
        with self.open(writes=True) as con:
            con.execute("BEGIN IMMEDIATE")
            current, prior_key, prior = self._state(con, check_images=True)
            if current == rev + 1 and prior_key == key:
                if prior != state:
                    raise ProjectError("保存请求与已确认的版本不同。")
                return current
            if current != rev:
                raise ProjectConflict("另一个页面已保存更新。本页未覆盖项目。")
            self._check_images(con, state)
            con.execute("UPDATE project_state SET revision=?,commit_id=?,document=? WHERE singleton=1",
                        (current + 1, key, raw))
            ids = [f["id"] for f in state["frames"]]
            if ids:
                con.execute("DELETE FROM project_png WHERE id NOT IN (" + ",".join("?" for _ in ids) + ")", ids)
            else:
                con.execute("DELETE FROM project_png")
            con.commit()
        return current + 1


class CompanionServer(ThreadingHTTPServer):
    address_family = socket.AF_INET
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self, library: ApprovedLibrary, html: bytes, reveal, project=None):
        self.library = library
        self.project = project
        self.manifest_bytes = library.manifest()
        self.html = html
        self.reveal = reveal
        self.prefix = "/" + secrets.token_urlsafe(32) + "/"
        self.reveal_lock = threading.Lock()
        super().__init__((HOST, 0), Request)
        self.authority = f"{HOST}:{self.server_port}"
        self.origin = "http://" + self.authority
        self.url = self.origin + self.prefix


class Request(BaseHTTPRequestHandler):
    server: CompanionServer
    timeout = 12

    def log_message(self, *_args):
        pass  # Do not log filenames or the local session capability.

    def reply(self, status, data=b"", kind=None, **extra):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        if kind:
            self.send_header("Content-Type", kind)
        headers = ({"Content-Length": len(data)} if status != 204 else {}) | extra
        for name, value in headers.items():
            self.send_header(name, str(value))
        self.end_headers()
        if self.command != "HEAD" and data:
            self.wfile.write(data)

    def route(self) -> str | None:
        origin = self.headers.get_all("Origin", [])
        site = self.headers.get("Sec-Fetch-Site")
        if (
            self.client_address[0] != HOST
            or self.headers.get_all("Host", []) != [self.server.authority]
            or (origin and origin != [self.server.origin])
            or site not in (None, "same-origin", "none")
        ):
            self.reply(403)
            return None
        if "?" in self.path or "#" in self.path or not self.path.startswith(self.server.prefix):
            self.reply(404)
            return None
        return self.path[len(self.server.prefix):]

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        route = self.route()
        if route is None:
            return
        if not route:
            self.reply(200, self.server.html, "text/html; charset=utf-8",
                       **{"Content-Security-Policy": CSP})
            return
        if route == "library":
            self.reply(200, self.server.manifest_bytes, "application/json; charset=utf-8")
            return
        if route == "project" or PROJECT_FRAME_ROUTE.fullmatch(route):
            return self.project_read(route)
        m = ID.fullmatch(route)
        if not m or not route.startswith("video/"):
            self.reply(404)
            return
        entry = self.server.library.files.get(m[1])
        if entry is None:
            self.reply(404)
            return
        size = entry.tag[2]
        headers = self.headers.get_all("Range", [])
        try:
            if len(headers) > 1:
                raise ValueError()
            start, end = byte_range(headers[0], size) if headers else (0, size - 1)
        except ValueError:
            self.reply(416, **{"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"})
            return
        try:
            f = self.server.library.open_file(entry)
        except OSError:
            self.reply(404)
            return
        with f:
            remaining = end - start + 1
            metadata = {"Content-Length": remaining, "Accept-Ranges": "bytes"}
            if headers:
                metadata["Content-Range"] = f"bytes {start}-{end}/{size}"
            self.reply(206 if headers else 200, kind=entry.kind, **metadata)
            if self.command == "HEAD":
                return
            f.seek(start)
            try:
                while remaining:
                    part = f.read(min(64 * 1024, remaining))
                    if not part:
                        break
                    self.wfile.write(part)
                    remaining -= len(part)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass  # Browser left a clip or requested a different range.

    def do_POST(self):
        route = self.route()
        if route is None:
            return
        if route == "project/commit":
            return self.project_write(commit=True)
        if (
            self.headers.get_all("Origin", []) != [self.server.origin]
            or self.headers.get_all("X-VFP-Intent", []) != ["reveal"]
            or self.headers.get_all("Content-Length", []) != ["0"]
            or self.headers.get("Transfer-Encoding") is not None
        ):
            self.reply(403)
            return
        m = ID.fullmatch(route)
        entry = self.server.library.files.get(m[1]) if m and route.startswith("reveal/") else None
        if entry is None:
            self.reply(404)
            return
        try:
            with self.server.reveal_lock:
                self.server.library.check_file(entry)
                self.server.reveal(entry.path)
        except Refused:
            self.reply(404)
            return
        except OSError:
            self.reply(500)
            return
        self.reply(204)

    def json_reply(self, status, value):
        self.reply(status, project_json(value).encode("ascii"), "application/json; charset=utf-8")

    def project_read(self, route):
        project = self.server.project
        if project is None:
            return self.json_reply(200 if route == "project" else 404,
                                   {"available": False, "message": "此会话没有启用项目自动保存。"})
        try:
            if route == "project":
                return self.json_reply(200, project.load())
            data = project.frame(PROJECT_FRAME_ROUTE.fullmatch(route)[1])
            return self.reply(200, data, "image/png") if data is not None else self.reply(404)
        except (ProjectError, OSError, sqlite3.Error, ValueError) as exc:
            reason = str(exc) if isinstance(exc, ProjectError) else "项目文件暂时不可读；原文件没有被覆盖。"
            return self.json_reply(200 if route == "project" else 503, {"available": False, "message": reason})

    def do_PUT(self):
        route = self.route()
        if route is None:
            return
        match = PROJECT_FRAME_ROUTE.fullmatch(route)
        if not match:
            return self.reply(404)
        self.project_write(key=match[1])

    def project_write(self, *, commit=False, key=None):
        content = "application/json" if commit else "image/png"
        limit = PROJECT_MAX_STATE if commit else PROJECT_MAX_IMAGE
        lengths = self.headers.get_all("Content-Length", [])
        if (self.headers.get_all("Origin", []) != [self.server.origin]
                or self.headers.get_all("X-VFP-Intent", []) != ["project"]
                or self.headers.get_all("Content-Type", []) != [content]
                or self.headers.get("Transfer-Encoding") is not None
                or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,9}", lengths[0])):
            return self.reply(403)
        length = int(lengths[0])
        if not 0 < length <= limit:
            return self.json_reply(413, {"message": "保存内容超过大小上限。"})
        if not self.server.project:
            return self.json_reply(404, {"message": "项目未启用。"})
        if not commit:
            rev = self.headers.get_all("X-VFP-Revision", [])
            if len(rev) != 1 or not re.fullmatch(r"[0-9]{1,16}", rev[0]) or not project_int(int(rev[0]), 0, (1 << 53) - 2):
                return self.reply(403)
        try:
            body = self.rfile.read(length)
            if len(body) != length:
                raise ProjectError("保存内容没有完整送达。")
            if commit:
                revision = self.server.project.commit(json.loads(body))
                return self.json_reply(200, {"revision": revision})
            self.server.project.put(key, int(rev[0]), body)
            return self.reply(204)
        except ProjectConflict as exc:
            return self.json_reply(409, {"message": str(exc)})
        except ProjectError as exc:
            return self.json_reply(422, {"message": str(exc)})
        except (OSError, sqlite3.Error, ValueError, RecursionError, OverflowError):
            return self.json_reply(503, {"message": "本次写盘未确认。可重试，或先导出当前工作。"})

    def do_OPTIONS(self):
        self.reply(405)


class BrowseInfoW(ctypes.Structure):
    _fields_ = [
        ("hwndOwner", ctypes.c_void_p), ("pidlRoot", ctypes.c_void_p),
        ("pszDisplayName", ctypes.c_wchar_p), ("lpszTitle", ctypes.c_wchar_p),
        ("ulFlags", ctypes.c_uint32), ("lpfn", ctypes.c_void_p),
        ("lParam", ctypes.c_ssize_t), ("iImage", ctypes.c_int),
    ]


def choose_directory(shell=None, ole=None, owner=None) -> str:
    """Pick an existing folder with Windows Shell, without installing Tcl/Tk."""
    if shell is None or ole is None:
        if os.name != "nt":
            raise Refused("目录选择窗口仅在 Windows 上可用。")
        shell = ctypes.WinDLL("shell32", use_last_error=True)
        ole = ctypes.WinDLL("ole32", use_last_error=True)
        console = ctypes.WinDLL("kernel32", use_last_error=True).GetConsoleWindow
        console.argtypes = []
        console.restype = ctypes.c_void_p
        owner = console()
    init = ole.CoInitializeEx
    init.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    init.restype = ctypes.c_int32
    uninit = ole.CoUninitialize
    uninit.argtypes = []
    uninit.restype = None
    free = ole.CoTaskMemFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = None
    browse = shell.SHBrowseForFolderW
    browse.argtypes = [ctypes.POINTER(BrowseInfoW)]
    browse.restype = ctypes.c_void_p
    get_path = shell.SHGetPathFromIDListEx
    get_path.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32]
    get_path.restype = ctypes.c_int
    if init(None, 2) < 0:  # COINIT_APARTMENTTHREADED, required by BIF_NEWDIALOGSTYLE.
        raise Refused("无法初始化 Windows 目录选择窗口。")
    pidl = None
    try:
        name = ctypes.create_unicode_buffer(260)
        # Return filesystem folders; use the newer dialog, no network-domain
        # browsing and no "New Folder" button. The server still validates the path.
        info = BrowseInfoW(owner, None, ctypes.cast(name, ctypes.c_wchar_p),
                          "选择要访问的本机视频目录", 0x243, None, 0, 0)
        pidl = browse(ctypes.byref(info))
        if not pidl:
            return ""
        dest = ctypes.create_unicode_buffer(32768)
        if not get_path(pidl, dest, len(dest), 0) or not dest.value:
            raise Refused("请选择本机文件系统目录。")
        return dest.value
    finally:
        if pidl:
            free(pidl)
        uninit()


def main() -> int:
    if sys.version_info < (3, 10):
        print("请使用 Python 3.10 或更新版本。")
        return 1
    if os.name != "nt":
        print("资源管理器启动器仅支持 Windows；其他系统仍可直接打开 HTML。")
        return 1
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", type=Path, help="explicitly authorize this local video directory")
    args = parser.parse_args()
    try:
        selected = args.folder or choose_directory()
        if not selected:
            return 0
        library = ApprovedLibrary(Path(selected))
        project = ProjectStore(library)
        html = browser_html(Path(__file__).resolve().with_name("video-frame-picker.html"))
        with CompanionServer(library, html, select_in_explorer, project) as server:
            print(f"只在本机生效，不上传视频。已索引 {len(library.files)} 段。")
            print("若浏览器没打开，将以下地址粘贴进 Edge/Chrome：")
            print(server.url)
            print("使用完毕可关闭此窗口。换目录请关闭后重新启动。")
            webbrowser.open(server.url)
            try:
                server.serve_forever(poll_interval=.25)
            except KeyboardInterrupt:
                pass
    except Refused as exc:
        print(str(exc) or "无法安全读取所选目录。")
        return 1
    except (OSError, EOFError, KeyboardInterrupt):
        print("未能读取目录或启动本机播放器。")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
