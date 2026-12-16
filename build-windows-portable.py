"""Deterministically package the pinned Windows x64 runtime, entirely offline."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from hashlib import sha256
import argparse
import re
import struct
import sys

RUNTIME_NAME = "python-3.14.11-embed-amd64.zip"
RUNTIME_SHA256 = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
LAUNCH_FILES = (
    "video-frame-picker.html", "README.md", "start-windows.cmd",
    "local-explorer.py", "LICENSE", "THIRD_PARTY_NOTICES.md",
)
REQUIRED_RUNTIME = {
    "python.exe", "python314.dll", "python314._pth", "python314.zip",
    "vcruntime140.dll", "vcruntime140_1.dll", "LICENSE.txt", "python.cat",
}
FIXED_TIME = (2026, 12, 16, 0, 0, 0)
ROOT = Path(__file__).resolve().parent


def pe_machine(data: bytes) -> int:
    if data[:2] != b"MZ":
        raise ValueError("not a Windows PE binary")
    offset = struct.unpack_from("<I", data, 0x3C)[0]
    if data[offset:offset+4] != b"PE\0\0":
        raise ValueError("missing Windows PE header")
    return struct.unpack_from("<H", data, offset + 4)[0]


def digest(path: Path) -> str:
    obj = sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(128 * 1024), b""):
            obj.update(block)
    return obj.hexdigest()


def verify_runtime(src: ZipFile) -> list[str]:
    names = src.namelist()
    if len({entry.casefold() for entry in names}) != len(names):
        raise ValueError("duplicate or conflicting runtime paths")
    if any(not re.fullmatch(r"[A-Za-z0-9_.-]+", n) or n in {".", ".."} for n in names):
        raise ValueError("unexpected runtime archive structure")
    if not REQUIRED_RUNTIME.issubset(names) or src.testzip() is not None:
        raise ValueError("required runtime files are missing or archive is corrupt")
    if pe_machine(src.read("python.exe")) != 0x8664 or pe_machine(src.read("python314.dll")) != 0x8664:
        raise ValueError("expected a Windows x64 runtime")
    return sorted(names)


def write_entry(out: ZipFile, name: str, data: bytes) -> None:
    entry = ZipInfo(name, FIXED_TIME)
    entry.compress_type = ZIP_DEFLATED
    entry.external_attr = 0o100644 << 16
    out.writestr(entry, data, compresslevel=9)


def build(runtime: Path, output: Path) -> None:
    if runtime.resolve() == output.resolve():
        raise ValueError("output must not replace the runtime source archive")
    if digest(runtime) != RUNTIME_SHA256:
        raise ValueError(f"SHA-256 does not match the pinned official {RUNTIME_NAME}")
    inputs = [(n, (ROOT / n).read_bytes()) for n in LAUNCH_FILES]
    # Git may normalize text line endings. Preserve a Windows-compatible launcher.
    inputs = [
        (name, data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n") if name.endswith(".cmd") else data)
        for name, data in inputs
    ]
    with ZipFile(runtime) as src:
        runtime_names = verify_runtime(src)
        with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=9) as dst:
            for name, data in inputs:
                write_entry(dst, name, data)
            for name in runtime_names:
                write_entry(dst, "runtime/" + name, src.read(name))
    with ZipFile(output) as result:
        if result.testzip() is not None:
            raise ValueError("portable archive verification failed")
    print(f"{output}: {output.stat().st_size} bytes\nSHA-256: {digest(output)}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime_zip", type=Path, help=f"official {RUNTIME_NAME} (download separately)")
    parser.add_argument("-o", "--output", type=Path, default=Path("video-frame-picker-v0.15-windows-x64.zip"))
    args = parser.parse_args()
    try:
        build(args.runtime_zip, args.output)
    except (OSError, ValueError) as e:
        print(str(e), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
