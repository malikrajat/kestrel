// Sample Kestrel plugin action (API v1).
// Receives the selected path as argv[2]; never invoked through a shell.
import fs from "node:fs";
import path from "node:path";

const target = process.argv[2] ?? "";
if (!target) {
  console.error("No path was provided.");
  process.exit(2);
}
const stat = fs.statSync(target);
const summary = {
  plugin: process.env.KESTREL_PLUGIN_ID ?? "unknown",
  permissions: (process.env.KESTREL_PLUGIN_PERMISSIONS ?? "").split(",").filter(Boolean),
  name: path.basename(target),
  kind: stat.isDirectory() ? "folder" : "file",
  bytes: stat.size,
};
console.log(JSON.stringify(summary));
