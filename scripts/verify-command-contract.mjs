#!/usr/bin/env node
// Verifies the Rust Tauri command handler inventory, the TypeScript CommandMap,
// and the typed IPC client stay in sync. Run: pnpm verify:commands
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function commandMapKeys() {
  const source = read("apps/desktop/src/lib/ipc/types.ts");
  const start = source.indexOf("export interface CommandMap {");
  if (start < 0) throw new Error("CommandMap interface not found");
  const lines = source.slice(start).split(/\r?\n/);
  const keys = [];
  let depth = 0;
  for (const line of lines) {
    const stripped = line.replace(/\/\/.*$/, "");
    if (depth === 1) {
      const match = stripped.match(/^ {2}([A-Za-z0-9_]+)\s*:/);
      if (match) keys.push(match[1]);
    }
    for (const ch of stripped) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    if (depth === 0 && keys.length > 0) break;
  }
  return keys;
}

function rustHandlerCommands() {
  const source = read("apps/desktop/src-tauri/src/lib.rs");
  const start = source.indexOf("generate_handler![");
  const end = source.indexOf("])", start);
  if (start < 0 || end < 0) throw new Error("generate_handler! block not found");
  return source
    .slice(start + "generate_handler![".length, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter(Boolean)
    .map((line) => line.replace(/,$/, "").split("::").pop());
}

function clientCommands() {
  const source = read("apps/desktop/src/lib/ipc/client.ts");
  const typed = [...source.matchAll(/invokeCommand\(\s*"([^"]+)"/g)].map((match) => match[1]);
  const direct = [...source.matchAll(/\binvoke\(\s*"([^"]+)"/g)].map((match) => match[1]);
  const mock = [...source.matchAll(/mockInvoke\(\s*"([^"]+)"/g)].map((match) => match[1]);
  return { typed, direct, mock };
}

const commandMap = commandMapKeys();
const handlers = rustHandlerCommands();
const { typed, direct, mock } = clientCommands();
const failures = [];

const mapSet = new Set(commandMap);
const handlerSet = new Set(handlers);
const typedSet = new Set(typed);
const directSet = new Set(direct);
const invokedSet = new Set([...typed, ...direct, ...mock]);

if (handlerSet.size !== handlers.length) {
  const seen = new Set();
  const duplicates = handlers.filter((name) => (seen.has(name) ? true : (seen.add(name), false)));
  failures.push(`duplicate Rust handlers: ${[...new Set(duplicates)].join(", ")}`);
}
if (mapSet.size !== commandMap.length) failures.push("duplicate CommandMap keys");
if (typedSet.size !== typed.length) failures.push("duplicate invokeCommand names");

for (const name of invokedSet) {
  if (!handlerSet.has(name))
    failures.push(`client invokes "${name}" but no Rust handler is registered`);
}
for (const name of handlerSet) {
  if (!mapSet.has(name) && !directSet.has(name)) {
    failures.push(`Rust handler "${name}" is missing from CommandMap and direct invoke calls`);
  }
}
for (const name of mapSet) {
  if (!handlerSet.has(name)) failures.push(`CommandMap key "${name}" has no Rust handler`);
  if (!typedSet.has(name) && !directSet.has(name)) {
    failures.push(`CommandMap key "${name}" is never called by the typed client`);
  }
}
// Streaming/event helpers intentionally bypass CommandMap because they return
// Channels or raw invocations; keep the explicit allowlist reviewed.
const STREAMING_DIRECT_INVOKES = new Set([
  "list_directory_stream",
  "list_volume_directory_stream",
  "spike_stream_directory",
  "spike_cancel_stream",
]);
for (const name of directSet) {
  if (!mapSet.has(name) && !STREAMING_DIRECT_INVOKES.has(name)) {
    failures.push(
      `direct invoke "${name}" is missing from both CommandMap and the stream allowlist`,
    );
  }
}

if (failures.length > 0) {
  console.error(`Command contract check failed (${failures.length} issue(s)):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `COMMAND_CONTRACT_OK (${handlerSet.size} Rust handlers, ${mapSet.size} CommandMap keys, ${invokedSet.size} invoked commands)`,
);
