#!/usr/bin/env bash
# Generates the tiny filesystem fixtures used by kestrel-volume / kestrel-volume-helper tests.
# Run inside WSL2 Ubuntu 24.04 from the repo root:
#   bash crates/kestrel-volume/tests/fixtures/generate-fixtures.sh
#
# Required tools (Ubuntu packages):
#   dosfstools (mkfs.vfat), exfatprogs (mkfs.exfat/fsck.exfat), e2fsprogs (mkfs.ext4/debugfs/e2fsck),
#   ntfs-3g (mkntfs/ntfscp), genisoimage, hfsprogs (mkfs.hfsplus), hfsplus (hp* tools + libhfsp),
#   apfsprogs (mkapfs, optional), libfsapfs-utils (fsapfsinfo, optional oracle)
# In this environment they were extracted without root into ~/fs-tools (see repo verification notes).
set -euo pipefail

OUT="$(cd "$(dirname "$0")" && pwd)"
TOOLS="${HOME}/fs-tools"
export PATH="${TOOLS}/usr/bin:${TOOLS}/usr/sbin:${TOOLS}/sbin:${PATH}"
export LD_LIBRARY_PATH="${TOOLS}/usr/lib/x86_64-linux-gnu:${TOOLS}/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT

mkdir -p "${WORK}/tree/docs/sub"
printf 'Hello from Kestrel fixtures!\n' > "${WORK}/tree/hello.txt"
printf 'Read me in a folder.\n' > "${WORK}/tree/docs/readme.md"
printf 'line1\nline2\n' > "${WORK}/tree/docs/sub/deep.txt"
printf 'A long file name for FAT LFN checks.\n' > "${WORK}/tree/a long file name.txt"
printf 'space content\n' > "${WORK}/tree/with space.txt"

# ---- FAT16 (16 MiB) --------------------------------------------------------
truncate -s 16M "${WORK}/fat16.img"
mkfs.vfat -F 16 -s 1 -n KESTREL16 "${WORK}/fat16.img" >/dev/null
export MTOOLS_SKIP_CHECK=1
mmd -i "${WORK}/fat16.img" ::docs
mmd -i "${WORK}/fat16.img" ::docs/sub
mcopy -i "${WORK}/fat16.img" "${WORK}/tree/hello.txt" ::HELLO.TXT
mcopy -i "${WORK}/fat16.img" "${WORK}/tree/a long file name.txt" "::a long file name.txt"
mcopy -i "${WORK}/fat16.img" "${WORK}/tree/with space.txt" "::with space.txt"
mcopy -i "${WORK}/fat16.img" "${WORK}/tree/docs/readme.md" ::docs/readme.md
mcopy -i "${WORK}/fat16.img" "${WORK}/tree/docs/sub/deep.txt" ::docs/sub/deep.txt
gzip -9 -c "${WORK}/fat16.img" > "${OUT}/fat16.img.gz"

# ---- exFAT (8 MiB, empty; populated round-trip fixture is created by Rust tests) ----
truncate -s 8M "${WORK}/exfat.img"
mkfs.exfat -n KESTREL_EX "${WORK}/exfat.img" >/dev/null
gzip -9 -c "${WORK}/exfat.img" > "${OUT}/exfat.img.gz"

# ---- NTFS (4 MiB) ----------------------------------------------------------
truncate -s 4M "${WORK}/ntfs.img"
mkntfs -F -Q -L KESTRELNTFS -s 512 "${WORK}/ntfs.img" >/dev/null
ntfscp -f "${WORK}/ntfs.img" "${WORK}/tree/hello.txt" /hello.txt >/dev/null 2>&1 || true
gzip -9 -c "${WORK}/ntfs.img" > "${OUT}/ntfs.img.gz"

# ---- ext4 (4 MiB) ----------------------------------------------------------
truncate -s 4M "${WORK}/ext4.img"
mkfs.ext4 -F -q -L KESTREL_EXT4 -b 1024 "${WORK}/ext4.img"
debugfs -w -R "mkdir docs" "${WORK}/ext4.img" >/dev/null 2>&1
debugfs -w -R "write ${WORK}/tree/hello.txt hello.txt" "${WORK}/ext4.img" >/dev/null 2>&1
debugfs -w -R "write ${WORK}/tree/docs/readme.md docs/readme.md" "${WORK}/ext4.img" >/dev/null 2>&1
debugfs -w -R "write ${WORK}/tree/hello.txt long-file-name.txt" "${WORK}/ext4.img" >/dev/null 2>&1
e2fsck -fn "${WORK}/ext4.img" >/dev/null
gzip -9 -c "${WORK}/ext4.img" > "${OUT}/ext4.img.gz"

# ---- ISO 9660 + Rock Ridge + Joliet ---------------------------------------
genisoimage -quiet -R -J -V KESTREL_ISO -o "${WORK}/iso.iso" "${WORK}/tree"
gzip -9 -c "${WORK}/iso.iso" > "${OUT}/iso.iso.gz"

# ---- HFS+ (8 MiB, empty volume made by Apple hfsprogs mkfs.hfsplus) -------
# Populated HFS+ / HFSX test images are built in-memory by the helper tests
# with the `hfsplus` crate's MIT testutil builder (the old hp* tools are
# interactive and libhfsp rejects some newer mkfs images).
if [ -x "${TOOLS}/sbin/mkfs.hfsplus" ]; then
  truncate -s 8M "${WORK}/hfsplus.img"
  "${TOOLS}/sbin/mkfs.hfsplus" -v KestrelHFS "${WORK}/hfsplus.img" >/dev/null
  gzip -9 -c "${WORK}/hfsplus.img" > "${OUT}/hfsplus.img.gz"
fi

ls -la "${OUT}"
