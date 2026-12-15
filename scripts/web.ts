import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parseCliAcquisitionReaders } from '../src/acquisition-readers.js';
import { createHash } from 'node:crypto';
import { fileURLToPath } from "node:url";
import { LocalRuntime } from "../src/local-runtime.js";
import { delimiter, dirname, join, resolve } from "node:path";
import { config as baseConfig } from "../team.config.js";
import { createWebServer } from "../src/web/http.js";
import { WebService } from "../src/web/service.js";

const port = Number(process.env.WEB_PORT ?? 4318);
const database = process.env.WEB_DATABASE ?? "team.sqlite";
const piSetting = process.env.SQUAD_PI_DURABLE?.trim().toLowerCase();
if (piSetting && !["0", "1", "false", "true"].includes(piSetting)) {
  throw new Error("SQUAD_PI_DURABLE must be 1, 0, true or false");
}
const piDurable = piSetting
  ? piSetting === "1" || piSetting === "true"
  : database !== ":memory:";

async function acquisitionReadersFromFile() {
  if (!process.env.SQUAD_ACQUISITION_READERS_FILE) return undefined;
  try {
    const text = await readFile(process.env.SQUAD_ACQUISITION_READERS_FILE, 'utf8');
    if (Buffer.byteLength(text) > 1_000_000) throw new Error('CONFIGURATION_TOO_LARGE');
    return parseCliAcquisitionReaders(JSON.parse(text));
  } catch { throw new Error('正文校验器配置无效，请检查 SQUAD_ACQUISITION_READERS_FILE；未读取或执行任何正文。'); }
}
const acquisitionReaders = await acquisitionReadersFromFile();
const canonicalConfiguration = (value: unknown): string => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? `[${value.map(canonicalConfiguration).join(',')}]`
    : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalConfiguration((value as Record<string, unknown>)[key])}`).join(',')}}`;
// Discovery metadata has its own observation version. Only the trusted acquisition
// reader contract changes the execution protocol, including across service restarts.
const config = acquisitionReaders !== undefined ? { ...baseConfig,
  toolVersion: `${baseConfig.toolVersion}:${createHash('sha256').update(canonicalConfiguration({
    acquisitionReadersConfigured: true, acquisitionReaders })).digest('hex')}` } : baseConfig;
const runtime = await LocalRuntime.create({
  dataRoot: process.env.SQUAD_LOCAL_DATA_DIR ?? join(dirname(resolve(database)), ".squad-local"),
  ...(config.localTools?.enabled === false ? { skillRoots: [], backend: { available: false, execute: async () => { throw new Error('LOCAL_TOOLS_DISABLED'); } } }
    : process.env.SQUAD_LOCAL_SKILLS_ROOTS ? { skillRoots: process.env.SQUAD_LOCAL_SKILLS_ROOTS.split(delimiter).filter(Boolean) } : {}),
  ...(process.env.SQUAD_WORKSPACE_ROOT ? { workspaceRoot: process.env.SQUAD_WORKSPACE_ROOT } : {}),
  ...(process.env.SQUAD_CLI_CATALOG_FILE ? { cliCatalogFile: process.env.SQUAD_CLI_CATALOG_FILE } : {}),
  ...(process.env.SQUAD_PRIVATE_CLI_USAGE_FILE ? { privateCliUsageFile: process.env.SQUAD_PRIVATE_CLI_USAGE_FILE } : {}),
  ...(acquisitionReaders !== undefined ? { acquisitionReaders } : {}),
  redact: Object.values(config.models?.services ?? {}).flatMap(model => model.apiKeyEnv && process.env[model.apiKeyEnv] ? [process.env[model.apiKeyEnv]!] : []),
});
if (runtime) console.log(`Local skills: ${runtime.catalog().skills.length} on first page; CLI sandbox: ${runtime.backend.available ? "ready" : "unavailable"}`);
const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
const git = (args: string[]) => spawnSync("git", ["--no-optional-locks", ...args],
  { cwd: sourceRoot, encoding: "utf8", timeout: 2000, maxBuffer: 1_000_000 });
const revision = git(["rev-parse", "HEAD"]);
const status = revision.status === 0 ? git(["status", "--porcelain", "--untracked-files=normal"]) : undefined;
const service = new WebService(
  config,
  database,
  undefined,
  undefined,
  process.env.SQUAD_DEBUG === "1" || process.env.SQUAD_DEBUG === "true",
  runtime,
  {
    ...(revision.status === 0 ? { commit: revision.stdout.trim() } : {}),
    ...(status?.status === 0 ? { dirty: status.stdout.length > 0 } : {}),
    ...(process.env.SQUAD_MEASUREMENT_DATASET ? { dataset: process.env.SQUAD_MEASUREMENT_DATASET } : {}),
  },
  piDurable ? { piDurable: true } : undefined,
);
try {
  await service.ready();
} catch (error) {
  // The process exits on failed recovery. Normal shutdown would STOP existing work.
  await runtime.close();
  throw error;
}
const server = createWebServer(service, resolve("dist/web"));
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") console.log(`Squad API: http://127.0.0.1:${address.port}`);
});
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  try { await service.close(); }
  finally { await runtime.close(); }
}
process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
