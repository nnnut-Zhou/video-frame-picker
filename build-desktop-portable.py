"""Build the standalone Windows x64 ZIP from the pinned official Electron ZIP."""
import argparse
import hashlib
from pathlib import Path, PurePosixPath
import os
import re
import shutil
import stat
import struct
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ELECTRON_VERSION = "45.7.0"
ELECTRON_ARCHIVE = f"electron-v{ELECTRON_VERSION}-win32-x64.zip"
ELECTRON_SHA256 = "911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82"
APP_ROOT = "VideoFramePicker/"
EXECUTABLE = "VideoFramePicker.exe"
FIXED_TIME = (2026, 12, 16, 0, 0, 0)
SOURCE_ROOT = Path(__file__).resolve().parent
RUNTIME_REQUIRED = {
    "electron.exe", "LICENSE", "LICENSES.chromium.html", "version",
    "resources/default_app.asar", "icudtl.dat", "chrome_100_percent.pak",
    "ffmpeg.dll",
}
APP_FILES = {
    "README.md": "README.md",
    "README.en.md": "README.en.md",
    "docs/images/fullscreen-annotation.webp": "docs/images/fullscreen-annotation.webp",
    "docs/images/fullscreen-playback.webp": "docs/images/fullscreen-playback.webp",
    "LICENSE": "VIDEO_FRAME_PICKER_LICENSE.txt",
    "DESKTOP_RUNTIME_NOTICE.md": "DESKTOP_RUNTIME_NOTICE.md",
    "package.json": "resources/app/package.json",
    "video-frame-picker.html": "resources/app/video-frame-picker.html",
    "desktop/main.cjs": "resources/app/desktop/main.cjs",
    "desktop/preload.cjs": "resources/app/desktop/preload.cjs",
    "desktop/backend.cjs": "resources/app/desktop/backend.cjs",
    "desktop/zip-export.cjs": "resources/app/desktop/zip-export.cjs",
    "desktop/icon.png": "resources/app/desktop/icon.png",
}


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            h.update(block)
    return h.hexdigest()


def safe_entry(info: ZipInfo) -> str:
    name = info.filename
    parts = name.rstrip("/").split("/")
    if (not name or name.startswith("/") or str(PurePosixPath(*parts)) != "/".join(parts)
            or any(not re.fullmatch(r"[a-zA-Z0-9_.-]+", p) or p in {".", ".."}
                   or p.endswith(".") for p in parts)
            or stat.S_ISLNK(info.external_attr >> 16)):
        raise ValueError(f"Invalid Electron archive member: {name!r}")
    return "/".join(parts)


def validate_pe(exe):
    if exe.read(2) != b"MZ":
        raise ValueError("Pinned Electron executable has no PE header")
    exe.seek(0x3C)
    offset = struct.unpack("<I", exe.read(4))[0]
    exe.seek(offset)
    if exe.read(6) != b"PE\0\0\x64\x86":
        raise ValueError("Pinned Electron executable is not Windows x64")


def zip_info(relative_path):
    z = ZipInfo(APP_ROOT + relative_path, FIXED_TIME)
    z.compress_type = ZIP_DEFLATED
    z.external_attr = 0o100644 << 16
    return z


def build(runtime: Path, output: Path) -> None:
    if runtime.resolve() == output.resolve():
        raise ValueError("Output must not overwrite the upstream runtime")
    if digest(runtime) != ELECTRON_SHA256:
        raise ValueError(f"Runtime SHA-256 does not match the pinned official {ELECTRON_ARCHIVE}")
    for f in APP_FILES:
        source = SOURCE_ROOT / f
        if not source.is_file() or source.is_symlink() or SOURCE_ROOT not in source.resolve().parents:
            raise ValueError(f"Missing or unsafe app source: {f}")
    output = output.resolve()
    temporary = None
    try:
        with ZipFile(runtime) as src:
            members = {}
            for info in src.infolist():
                name = safe_entry(info)
                if info.is_dir():
                    continue
                if name.casefold() in members:
                    raise ValueError("Case-insensitive runtime archive member collision")
                members[name.casefold()] = info
            if not RUNTIME_REQUIRED <= {i.filename for i in members.values()}:
                raise ValueError("Electron archive misses required files")
            if src.read("version").strip().decode("ascii").lstrip("v") != ELECTRON_VERSION:
                raise ValueError("Unexpected Electron version in archive")
            with src.open("electron.exe") as exe:
                validate_pe(exe)
            targets = {d: SOURCE_ROOT / n for n, d in APP_FILES.items()}
            for m in members.values():
                if m.filename == "resources/default_app.asar":
                    continue   # Ship our app, not Electron's welcome page.
                dest = EXECUTABLE if m.filename == "electron.exe" else m.filename
                if dest.casefold() in {p.casefold() for p in targets}:
                    raise ValueError("App clashes with an upstream runtime path")
                targets[dest] = m
            with tempfile.NamedTemporaryFile(dir=output.parent, suffix=".zip.tmp", delete=False) as tmp:
                temporary = Path(tmp.name)
            with ZipFile(temporary, "w", compression=ZIP_DEFLATED, allowZip64=True) as dst:
                for dest, provider in sorted(targets.items()):
                    with (src.open(provider) if isinstance(provider, ZipInfo) else provider.open("rb")) as data:
                        with dst.open(zip_info(dest), "w", force_zip64=True) as stream:
                            shutil.copyfileobj(data, stream, length=1024 * 1024)
        with ZipFile(temporary) as final:
            if final.testzip() is not None:
                raise ValueError("Output ZIP did not pass CRC validation")
        os.replace(temporary, output)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()
    print(f"{output}: {output.stat().st_size} bytes\nSHA-256: {digest(output)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help=f"official {ELECTRON_ARCHIVE}")
    parser.add_argument("-o", "--output", type=Path, default=Path("video-frame-picker-v0.19-windows-x64.zip"))
    args = parser.parse_args()
    try:
        build(args.runtime, args.output)
    except (OSError, ValueError, RuntimeError, struct.error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
