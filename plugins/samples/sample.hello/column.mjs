// Sample Kestrel column provider (API v1): prints a JSON value for the file.
import fs from "node:fs";
import path from "node:path";

const target = process.argv[2] ?? "";
if (!target) {
  console.error("No path was provided.");
  process.exit(2);
}
const stat = fs.statSync(target);
const kind = stat.isDirectory()
  ? "Folder"
  : path.extname(target).replace(/^\./, "").toUpperCase() || "File";
console.log(JSON.stringify({ value: `${kind} · ${stat.size} B` }));
