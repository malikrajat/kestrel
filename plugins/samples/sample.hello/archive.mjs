// Sample Kestrel archive provider (API v1): lists entries in a .knote bundle.
import fs from "node:fs";
import path from "node:path";

const target = process.argv[2] ?? "";
if (!target) {
  console.error("No path was provided.");
  process.exit(2);
}
const stat = fs.statSync(target);
const entries = [{ name: path.basename(target), isDir: false, size: stat.size }];
try {
  const text = fs.readFileSync(target, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const match = /^==\s+(.+?)\s+==$/.exec(line.trim());
    if (match) entries.push({ name: match[1], isDir: false, size: 0 });
  }
} catch {
  // Listing the outer file is still useful when the bundle is binary.
}
console.log(JSON.stringify({ entries }));
