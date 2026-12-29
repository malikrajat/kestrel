#!/usr/bin/env node
// Static verification of Linux/Flatpak/Snap packaging metadata (Phase 13.09 /
// 14.09 references). Run on any host: `pnpm verify:packaging`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));
const checks = [];
function check(ok, label) {
  if (!ok) {
    console.error(`FAIL ${label}`);
    process.exitCode = 1;
  } else {
    checks.push(label);
    console.log(`PASS ${label}`);
  }
}

const canonicalMeta = "apps/desktop/src-tauri/linux/app.kestrel.desktop.metainfo.xml";
const flatpakMeta = "packaging/flatpak/app.kestrel.desktop.metainfo.xml";
check(exists(canonicalMeta), "Linux AppStream metainfo exists");
const meta = read(canonicalMeta);
check(meta.includes("<id>app.kestrel.desktop</id>"), "metainfo id app.kestrel.desktop");
check(
  meta.includes('<launchable type="desktop-id">Kestrel.desktop</launchable>'),
  "Linux metainfo launchable matches Tauri Kestrel.desktop bundle entry",
);
check(
  meta.includes("https://github.com/malikrajat/kestrel/issues"),
  "metainfo bugtracker URL points at the repository",
);
check(meta.includes("macOS"), "metainfo summary/description covers macOS");
check(exists(flatpakMeta), "Flatpak metainfo exists");
const flatpakMetaText = read(flatpakMeta);
check(
  flatpakMetaText.includes(
    '<launchable type="desktop-id">app.kestrel.desktop.desktop</launchable>',
  ),
  "Flatpak metainfo launchable matches app.kestrel.desktop.desktop",
);
check(
  flatpakMetaText.replace(
    '<launchable type="desktop-id">app.kestrel.desktop.desktop</launchable>',
    '<launchable type="desktop-id">Kestrel.desktop</launchable>',
  ) === meta,
  "Flatpak metainfo is otherwise identical to the canonical Linux metainfo",
);

const flatpakManifest = "packaging/flatpak/app.kestrel.desktop.yml";
check(exists(flatpakManifest), "Flatpak manifest exists");
const flatpak = read(flatpakManifest);
for (const needle of [
  "app-id: app.kestrel.desktop",
  "--filesystem=host",
  "install -Dm644 packaging/flatpak/app.kestrel.desktop.metainfo.xml /app/share/metainfo/app.kestrel.desktop.metainfo.xml",
  "install -Dm644 packaging/flatpak/app.kestrel.desktop.desktop /app/share/applications/app.kestrel.desktop.desktop",
]) {
  check(flatpak.includes(needle), `Flatpak manifest: ${needle}`);
}

const flatpakDesktop = read("packaging/flatpak/app.kestrel.desktop.desktop");
check(flatpakDesktop.includes("Type=Application"), "Flatpak desktop entry type");
check(flatpakDesktop.includes("Exec=kestrel"), "Flatpak desktop entry Exec=kestrel");
check(
  flatpakDesktop.includes("Icon=app.kestrel.desktop"),
  "Flatpak desktop entry icon matches installed hicolor name",
);

const snapManifest = "packaging/snap/snapcraft.yaml";
check(exists(snapManifest), "Snap manifest exists");
const snap = read(snapManifest);
for (const needle of [
  "name: kestrel",
  "base: core24",
  "confinement: strict",
  "command: bin/kestrel",
  "plugin: nil",
  'summary: "',
]) {
  check(snap.includes(needle), `Snap manifest: ${needle}`);
}
const snapDesktop = read("packaging/snap/gui/kestrel.desktop");
check(snapDesktop.includes("Type=Application"), "Snap desktop entry type");
check(snapDesktop.includes("Exec=kestrel %U"), "Snap desktop entry Exec");
check(snapDesktop.includes("Icon=kestrel"), "Snap desktop entry Icon=kestrel");
check(exists("packaging/snap/gui/kestrel.png"), "Snap GUI icon exists");
if (exists("packaging/snap/gui/kestrel.png")) {
  const png = fs.readFileSync(path.join(root, "packaging/snap/gui/kestrel.png"));
  check(
    png.length > 24 && png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
    "Snap GUI icon is a PNG",
  );
}

const linuxConfig = JSON.parse(read("apps/desktop/src-tauri/tauri.linux.conf.json"));
const rpm = linuxConfig?.bundle?.linux?.rpm ?? {};
check(
  typeof rpm.postRemoveScript === "string" && rpm.postRemoveScript.length > 0,
  "RPM postRemoveScript configured",
);
if (rpm.postRemoveScript) {
  const scriptPath = path.join(root, "apps/desktop/src-tauri", rpm.postRemoveScript);
  check(fs.existsSync(scriptPath), "RPM postRemoveScript file exists");
  if (fs.existsSync(scriptPath)) {
    const script = fs.readFileSync(scriptPath, "utf8");
    check(
      script.includes("rmdir /usr/share/licenses/kestrel"),
      "RPM postRemoveScript removes empty license directory",
    );
  }
}
for (const [format, pathValue] of Object.entries({
  appimage: "linux/app.kestrel.desktop.metainfo.xml",
  deb: "linux/app.kestrel.desktop.metainfo.xml",
  rpm: "linux/app.kestrel.desktop.metainfo.xml",
})) {
  const files = linuxConfig?.bundle?.linux?.[format]?.files ?? {};
  const hasMeta = Object.entries(files).some(
    ([target, source]) =>
      target.endsWith("app.kestrel.desktop.metainfo.xml") && source === pathValue,
  );
  check(hasMeta, `${format} bundle installs AppStream metainfo`);
}

if (process.exitCode) {
  console.error(`PACKAGING_VERIFY_FAILED (${checks.length} passed)`);
} else {
  console.log(`PACKAGING_VERIFY_OK (${checks.length} checks)`);
}
