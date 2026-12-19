// Sample Kestrel preview provider (API v1).
import fs from "node:fs";
import path from "node:path";

const target = process.argv[2] ?? "";
if (!target) {
  console.error("No path was provided.");
  process.exit(2);
}
const text = fs.readFileSync(target, "utf8");
const lines = text.split(/\r?\n/);
console.log(
  JSON.stringify({
    type: "kestrelnote",
    fileName: path.basename(target),
    lineCount: lines.length,
    preview: lines.slice(0, 12).join("\n"),
  }),
);
