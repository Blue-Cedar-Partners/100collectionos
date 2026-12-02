#!/usr/bin/env node
/**
 * Detach the vision alt backfill so it survives IDE/shell aborts.
 */
import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = resolve(root, ".tmp");
mkdirSync(tmp, { recursive: true });

const envPath = resolve(root, ".env.local");
const env = { ...process.env };
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in env)) env[key] = value;
  }
}

const outPath = resolve(tmp, "vision-alt-backfill.stdout.log");
const pidPath = resolve(tmp, "vision-alt-backfill.pid");
const outFd = openSync(outPath, "a");

const child = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "server/scripts/backfill-vision-alts.ts",
    "--active-only=true",
    "--limit=5000",
    "--max-passes=50",
  ],
  {
    cwd: root,
    env,
    detached: true,
    stdio: ["ignore", outFd, outFd],
  }
);

child.unref();
writeFileSync(pidPath, String(child.pid));
console.log(`started pid=${child.pid}`);
console.log(`log=${outPath}`);
console.log(`pidfile=${pidPath}`);
