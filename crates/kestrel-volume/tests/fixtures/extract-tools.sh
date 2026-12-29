#!/usr/bin/env bash
# Extracts the downloaded Ubuntu .deb tools into ~/fs-tools without root
# (used to generate fixtures in the verification environment).
set -euo pipefail
DEBS="${HOME}/fs-tools-debs"
TOOLS="${HOME}/fs-tools"
mkdir -p "${TOOLS}"
for deb in "${DEBS}"/*.deb; do
  base="$(basename "${deb}")"
  case "${base}" in
    libfuse2_*|genisoimage_*) ;; # old failed downloads; skip if incompatible
  esac
  dpkg-deb -x "${deb}" "${TOOLS}" || true
done
ls -la "${TOOLS}/usr/bin" | head -40
