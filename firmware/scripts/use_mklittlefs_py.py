"""PlatformIO post-script: use scripts/mklittlefs.py when the bundled mklittlefs cannot run here."""
import os
import platform
import stat
import subprocess
import sys

Import("env")  # noqa: F821  (provided by PlatformIO)


def bundled_works():
    tool = os.path.join(env.PioPlatform().get_package_dir("tool-mklittlefs") or "", "mklittlefs")  # noqa: F821
    try:
        subprocess.run([tool, "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        return True
    except OSError:  # e.g. "Bad CPU type in executable"
        return False


if sys.platform == "darwin" and platform.machine() == "arm64" and not bundled_works():
    try:
        import littlefs  # noqa: F401
    except ImportError:
        env.Execute('"$PYTHONEXE" -m pip install -q littlefs-python')  # noqa: F821
    build_dir = env.subst("$BUILD_DIR")  # noqa: F821
    os.makedirs(build_dir, exist_ok=True)
    wrapper = os.path.join(build_dir, "mklittlefs-wrapper")
    script = os.path.join(env.subst("$PROJECT_DIR"), "scripts", "mklittlefs.py")  # noqa: F821
    with open(wrapper, "w") as f:
        f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, script))
    os.chmod(wrapper, os.stat(wrapper).st_mode | stat.S_IXUSR)
    env.Replace(MKFSTOOL=wrapper)  # noqa: F821
