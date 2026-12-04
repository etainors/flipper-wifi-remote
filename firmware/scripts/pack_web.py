"""PlatformIO pre-script: pack ../web into data/ for the LittleFS "assets" partition.

Text files are stored gzip-compressed (name + ".gz"); the web server sends them with
Content-Encoding: gzip. Tests are left out. Runs before every build, so data/ always matches web/.
"""
import gzip
import os
import shutil

Import("env")  # noqa: F821  (provided by PlatformIO)

PROJECT = env.subst("$PROJECT_DIR")  # noqa: F821
SRC = os.path.normpath(os.path.join(PROJECT, "..", "web"))
DST = os.path.join(PROJECT, "data")
SKIP_DIRS = {"test"}
GZIP_EXT = {".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt"}


def pack():
    if os.path.isdir(DST):
        shutil.rmtree(DST)
    raw = packed = 0
    for root, dirs, files in os.walk(SRC):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        rel = os.path.relpath(root, SRC)
        out_dir = os.path.normpath(os.path.join(DST, rel))
        os.makedirs(out_dir, exist_ok=True)
        for name in sorted(files):
            if name.startswith("."):
                continue
            with open(os.path.join(root, name), "rb") as f:
                body = f.read()
            raw += len(body)
            if os.path.splitext(name)[1] in GZIP_EXT:
                body = gzip.compress(body, compresslevel=9, mtime=0)
                name += ".gz"
            with open(os.path.join(out_dir, name), "wb") as f:
                f.write(body)
            packed += len(body)
    print("pack_web: %s -> data/ (%d bytes, %d packed)" % (SRC, raw, packed))


pack()
