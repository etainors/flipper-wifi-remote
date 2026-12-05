"""PlatformIO post-script: build the LittleFS image with scripts/mklittlefs.py on every host.

PlatformIO's mklittlefs package differs between hosts (on macOS it is an x86_64 binary that does not run on
Apple Silicon without Rosetta) and its output is not byte-identical to other builds. littlefs-python at a
pinned version gives the same image everywhere, so release images are reproducible.
"""
import os
import stat
import sys

Import("env")  # noqa: F821  (provided by PlatformIO)

LITTLEFS_PYTHON = "0.19.1"


def littlefs_version():
    try:
        from importlib.metadata import version
        return version("littlefs-python")
    except Exception:
        return None


if littlefs_version() != LITTLEFS_PYTHON:
    env.Execute('"$PYTHONEXE" -m pip install -q "littlefs-python==%s"' % LITTLEFS_PYTHON)  # noqa: F821

build_dir = env.subst("$BUILD_DIR")  # noqa: F821
os.makedirs(build_dir, exist_ok=True)
wrapper = os.path.join(build_dir, "mklittlefs-wrapper")
script = os.path.join(env.subst("$PROJECT_DIR"), "scripts", "mklittlefs.py")  # noqa: F821
with open(wrapper, "w") as f:
    f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, script))
os.chmod(wrapper, os.stat(wrapper).st_mode | stat.S_IXUSR)
env.Replace(MKFSTOOL=wrapper)  # noqa: F821
