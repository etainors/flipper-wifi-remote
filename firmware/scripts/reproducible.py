"""PlatformIO pre-script: keep build paths out of the binaries, so the same source gives the same image.

The app image carries the SHA-256 of the ELF file, and the ELF holds source paths (debug info, __FILE__ in
asserts). Mapping the project and package folders to fixed names makes firmware.bin independent of where
the repository and PlatformIO live (a CI runner or your computer).
"""
Import("env")  # noqa: F821  (provided by PlatformIO)

maps = [
    (env.subst("$PROJECT_DIR"), "."),  # noqa: F821  (includes .pio/libdeps)
    (env.subst("$PROJECT_PACKAGES_DIR"), "/pio/packages"),  # noqa: F821
]
env.Append(CCFLAGS=["-ffile-prefix-map=%s=%s" % (src, dst) for src, dst in maps])  # noqa: F821
