"""Build the arm64 Android Python runtime from the pinned CPython release."""
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

VERSION = "3.14.4"
SHA256 = "410fff96f47d818136f91f79c8f83202e1364aeaab2022d00fa70e53007ebde1"
ROOT = Path(__file__).resolve().parents[1]
MAIN = ROOT / "frontend/android/app/src/main"
LIB = MAIN / "jniLibs/arm64-v8a"
ASSETS = MAIN / "assets"
URL = f"https://www.python.org/ftp/python/{VERSION}/python-{VERSION}-aarch64-linux-android.tar.gz"


def native(name, data):
    if data[:6] != b"\x7fELF\x02\x01" or struct.unpack_from("<H", data, 18)[0] != 183:
        raise ValueError(f"{name}: expected ARM64 ELF")
    offset = struct.unpack_from("<Q", data, 32)[0]
    size, count = struct.unpack_from("<HH", data, 54)
    for i in range(count):
        kind, _, pos, addr, _, _, _, align = struct.unpack_from("<II6Q", data, offset + size * i)
        if kind == 1 and (align < 16384 or (addr - pos) % 16384):
            raise ValueError(f"{name}: unaligned load segment")
    (LIB / name).write_bytes(data)


def build(tmp):
    archive = tmp / "python.tar.gz"
    if len(sys.argv) > 1:
        archive = Path(sys.argv[1])
    else:
        urllib.request.urlretrieve(URL, archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        raise ValueError("CPython SHA-256 mismatch")
    LIB.mkdir(parents=True, exist_ok=True)
    ASSETS.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as src, zipfile.ZipFile(tmp / "python.zip", "w") as out:
        for member in src:
            if not member.isfile():
                continue
            name = member.name.removeprefix("./prefix/lib/")
            if name in {"libpython3.14.so", "libcrypto_python.so", "libssl_python.so", "libsqlite3_python.so"}:
                native(name, src.extractfile(member).read())
            if not name.startswith("python3.14/"):
                continue
            parts = name.split("/")
            if any(p in {"test", "tests", "__pycache__", "idlelib", "tkinter", "ensurepip"} for p in parts):
                continue
            data = src.extractfile(member).read()
            if name.endswith(".so"):
                module = parts[-1].split(".")[0]
                if not module.startswith("_test") and module != "_ctypes_test":
                    native("libpyext_" + module + ".so", data)
            else:
                out.writestr(zipfile.ZipInfo("lib/" + name), data, zipfile.ZIP_DEFLATED)
    obj = tmp / "entry.o"
    subprocess.run(["clang", "--target=aarch64-linux-android24", "-c", ROOT / "scripts/python-android.S", "-o", obj], check=True)
    linker = [os.environ.get("LLD", "ld.lld")]
    if "zig" in Path(linker[0]).stem:
        linker.append("ld.lld")
    subprocess.run(linker + ["-pie", "--dynamic-linker", "/system/bin/linker64", "-z", "max-page-size=16384",
                             "-z", "now", "-o", tmp / "python", obj, LIB / "libpython3.14.so"], check=True)
    native("libpython-bin.so", (tmp / "python").read_bytes())
    (ASSETS / "python.zip").write_bytes((tmp / "python.zip").read_bytes())


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        build(Path(tmp))
