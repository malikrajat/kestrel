#!/bin/sh
# Tauri's RPM file mapping installs the license at
# /usr/share/licenses/kestrel/LICENSE without listing the implicit parent
# directory. Remove the now-empty directory on uninstall so no Kestrel files
# or directories are left behind. `rmdir` only removes an empty directory and
# is a no-op otherwise.
rmdir /usr/share/licenses/kestrel 2>/dev/null || true
exit 0
