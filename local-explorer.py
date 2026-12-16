"""Optional, standard-library-only Windows Explorer companion for Video Frame Picker."""
from __future__ import annotations

import argparse
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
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


class CompanionServer(ThreadingHTTPServer):
    address_family = socket.AF_INET
    allow_reuse_address = False
    daemon_threads = True

    def __init__(self, library: ApprovedLibrary, html: bytes, reveal):
        self.library = library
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
        if not library.files:
            print("未在所选目录找到可用的本地视频文件。")
            return 1
        html = browser_html(Path(__file__).resolve().with_name("video-frame-picker.html"))
        with CompanionServer(library, html, select_in_explorer) as server:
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
