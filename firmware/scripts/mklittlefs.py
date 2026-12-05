"""Drop-in replacement for mklittlefs, built on littlefs-python.

PlatformIO's mklittlefs package differs between hosts (the macOS one is an x86_64 binary that does not run
on Apple Silicon without Rosetta). scripts/use_mklittlefs_py.py points PlatformIO here on every host, so the
image is the same everywhere.

  mklittlefs.py -c <dir> -s <size> -p <page> -b <block> <image>
"""
import argparse
import os

from littlefs import LittleFS


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("-c", dest="src", required=True)
    ap.add_argument("-s", dest="size", type=int, required=True)
    ap.add_argument("-p", dest="page", type=int, default=256)
    ap.add_argument("-b", dest="block", type=int, default=4096)
    ap.add_argument("image")
    a = ap.parse_args()

    # Same geometry as the ESP32 Arduino LittleFS driver; name_max 32 like mklittlefs.
    fs = LittleFS(block_size=a.block, block_count=a.size // a.block, read_size=a.page,
                  prog_size=a.page, name_max=32)
    for root, dirs, files in os.walk(a.src):
        dirs.sort()
        rel = os.path.relpath(root, a.src)
        target = "/" if rel == "." else "/" + rel.replace(os.sep, "/")
        if target != "/":
            fs.makedirs(target, exist_ok=True)
        for name in sorted(files):
            with open(os.path.join(root, name), "rb") as src, \
                    fs.open(target.rstrip("/") + "/" + name, "wb") as dst:
                dst.write(src.read())
    with open(a.image, "wb") as f:
        f.write(fs.context.buffer)
    print("mklittlefs.py: %s -> %s (%d bytes)" % (a.src, a.image, a.size))


if __name__ == "__main__":
    main()
