import { constants as fsConstants, existsSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";
import type { ProcessEnvRecord } from "../server/paseo-env.js";
import { execCommand } from "../utils/spawn.js";
import which from "which";
import { windowsExecutableResolution } from "./windows.js";

const PROBE_TIMEOUT_MS = 2000;

function hasPathSeparator(value: string): boolean {
  return value.includes("/") || value.includes("\\");
}

function stripWindowsPathQuotes(entry: string): string {
  return process.platform === "win32" &&
    entry.length >= 2 &&
    entry.startsWith('"') &&
    entry.endsWith('"')
    ? entry.slice(1, -1)
    : entry;
}

function normalizeDirectory(dir: string): string {
  const resolved = resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function extractAbsolutePathDirs(rawPath: string | undefined): string[] {
  if (!rawPath) {
    return [];
  }
  return rawPath
    .split(delimiter)
    .map(stripWindowsPathQuotes)
    .filter((entry) => entry.length > 0 && isAbsolute(entry));
}

async function enumerateCandidates(
  name: string,
  env?: ProcessEnvRecord,
  probe = true,
): Promise<string[]> {
  const rawPath = env?.PATH !== undefined ? env.PATH : process.env.PATH;
  const absolutePathDirs = extractAbsolutePathDirs(rawPath);
  if (absolutePathDirs.length === 0) {
    return [];
  }
  const filteredEnv: ProcessEnvRecord = {
    ...(env ?? process.env),
    PATH: absolutePathDirs.join(delimiter),
  };
  const allowedDirs = new Set(absolutePathDirs.map(normalizeDirectory));
  let candidates: string[];
  if (probe && process.platform === "win32") {
    const viaWhere = await enumerateCandidatesViaWindowsWhere(name, filteredEnv);
    candidates =
      viaWhere.length > 0 ? viaWhere : await enumerateCandidatesViaLibrary(name, filteredEnv);
  } else if (probe && process.platform !== "win32" && existsSync("/usr/bin/which")) {
    candidates = await enumerateCandidatesViaSystemWhich(name, filteredEnv);
  } else {
    candidates = await enumerateCandidatesViaLibrary(name, filteredEnv);
  }
  return candidates.filter((candidate) => allowedDirs.has(normalizeDirectory(dirname(candidate))));
}

// 单次子进程完成 PATH 枚举（实测空载 ~0.45s），替代 which 库上百次串行 fs 探测——
// 后者在事件循环饥饿下会被放大到分钟级（见 F5 诊断 R-B）。
// where.exe 会先搜当前目录，命中需过滤掉。
async function enumerateCandidatesViaWindowsWhere(
  name: string,
  env?: ProcessEnvRecord,
): Promise<string[]> {
  try {
    const { stdout } = await execCommand("where.exe", [name], {
      baseEnv: env,
      timeout: 3000,
      killSignal: "SIGKILL",
    });
    const cwd = resolve(process.cwd()).toLowerCase();
    return Array.from(new Set(stdout.trim().split(/\r?\n/).filter(Boolean))).filter((candidate) => {
      try {
        return dirname(resolve(candidate)).toLowerCase() !== cwd;
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

async function enumerateCandidatesViaSystemWhich(
  name: string,
  env?: ProcessEnvRecord,
): Promise<string[]> {
  try {
    const { stdout } = await execCommand("/usr/bin/which", ["-a", name], {
      baseEnv: env,
      timeout: 3000,
      killSignal: "SIGKILL",
    });
    return Array.from(new Set(stdout.trim().split("\n").filter(Boolean)));
  } catch (error) {
    // which exits 1 for a missing command. A failed lookup is not evidence of absence.
    if (error instanceof Error && "code" in error && error.code === 1) return [];
    throw error;
  }
}

async function enumerateCandidatesViaLibrary(
  name: string,
  env?: ProcessEnvRecord,
): Promise<string[]> {
  let candidates: string[];
  try {
    candidates = await which(name, { all: true, path: env?.PATH, pathExt: env?.PATHEXT });
  } catch (error) {
    // `which` throws ENOENT when the command is absent from PATH.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (seen.has(candidate)) {
      return false;
    }
    seen.add(candidate);
    return true;
  });
}

export async function probeExecutable(
  executablePath: string,
  options: number | ExecutableResolutionOptions = PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const { probeTimeoutMs: timeoutMs = PROBE_TIMEOUT_MS, env } =
    typeof options === "number" ? { probeTimeoutMs: options } : options;
  try {
    await execCommand(executablePath, ["--version"], {
      baseEnv: env,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    });
    return true;
  } catch (error) {
    return classifyProbeError(error);
  }
}

function classifyProbeError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException & {
    killed?: boolean;
  };
  if (err.killed) {
    return true;
  }
  if (typeof err.code === "number") {
    return true;
  }
  if (
    err.code === "ENOENT" ||
    err.code === "EACCES" ||
    err.code === "ENOEXEC" ||
    err.code === "UNKNOWN"
  ) {
    return false;
  }
  return false;
}

/**
 * Check a literal executable path. PATH search is handled by findExecutable().
 */
export function executableExists(
  executablePath: string,
  exists: typeof existsSync = existsSync,
): string | null {
  if (process.platform === "win32") {
    return windowsExecutableResolution.exists(executablePath, { exists });
  }
  return exists(executablePath) ? executablePath : null;
}

// PATH lookup that never runs the candidate, unlike findExecutable which probes
// each one with `--version`. A terminal spawn path cannot afford that probe: it
// would execute the profile command once before the terminal even opens.
// `path` overrides the PATH to search, so a caller can resolve against the
// environment its child process will actually get rather than the daemon's own.
export async function findExecutableWithoutProbing(
  name: string,
  options: { path?: string; cwd: string },
): Promise<string | null> {
  if (!name) {
    return null;
  }
  const path =
    options.path === undefined
      ? undefined
      : options.path
          .split(delimiter)
          .map((entry) => resolve(options.cwd, entry))
          .join(delimiter);
  const candidates = await enumerateCandidatesViaLibrary(name, { PATH: path });
  return candidates[0] ?? null;
}

async function isLocalExecutable(candidate: string): Promise<boolean> {
  try {
    const info = await stat(candidate);
    if (!info.isFile()) return false;
    if (process.platform !== "win32") {
      await access(candidate, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export const EXECUTABLE_RESOLUTION_FOUND_TTL_MS = 30 * 60_000;
export const EXECUTABLE_RESOLUTION_NOT_FOUND_TTL_MS = 30_000;

interface ExecutableResolutionCacheEntry {
  promise: Promise<string | null>;
  settledAtMs: number | null;
  value: string | null;
}

const executableResolutionCache = new Map<string, ExecutableResolutionCacheEntry>();

export function clearExecutableResolutionCacheForTests(): void {
  executableResolutionCache.clear();
}

function isFreshCacheEntry(entry: ExecutableResolutionCacheEntry, nowMs: number): boolean {
  if (entry.settledAtMs === null) {
    return true; // in-flight：并发调用共享同一次解析
  }
  const ttlMs =
    entry.value === null
      ? EXECUTABLE_RESOLUTION_NOT_FOUND_TTL_MS
      : EXECUTABLE_RESOLUTION_FOUND_TTL_MS;
  return nowMs - entry.settledAtMs < ttlMs;
}

export interface ExecutableResolutionOptions {
  probeTimeoutMs?: number;
  env?: ProcessEnvRecord;
  /** When false, resolves using the same candidate rules (including Windows WinGet fallback) without spawning `--version`. */
  probe?: boolean;
}

export async function findExecutable(
  name: string,
  options: number | ExecutableResolutionOptions = PROBE_TIMEOUT_MS,
): Promise<string | null> {
  const {
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    env,
    probe = true,
  } = typeof options === "number" ? { probeTimeoutMs: options } : options;
  const trimmed = name.trim();
  if (!trimmed) {
    return null;
  }

  // 缓存键不含 env——自定义 env 的解析结果不同，直接绕过缓存防污染。
  // 也不含 probeTimeoutMs——全局 probe 超时一致，避免键组合爆炸。免探测与探测的结果不同，分开缓存。
  if (env) {
    return findExecutableUncached(trimmed, probeTimeoutMs, env, probe);
  }
  const cacheKey = probe ? trimmed : `noprobe:${trimmed}`;

  const cached = executableResolutionCache.get(cacheKey);
  if (cached && isFreshCacheEntry(cached, Date.now())) {
    return cached.promise;
  }

  const entry: ExecutableResolutionCacheEntry = {
    promise: Promise.resolve(null),
    settledAtMs: null,
    value: null,
  };
  executableResolutionCache.set(cacheKey, entry);
  entry.promise = (async () => {
    try {
      const resolved = await findExecutableUncached(trimmed, probeTimeoutMs, env, probe);
      entry.value = resolved;
      return resolved;
    } catch (error) {
      executableResolutionCache.delete(cacheKey);
      throw error;
    } finally {
      entry.settledAtMs = Date.now();
    }
  })();
  return entry.promise;
}

async function findExecutableUncached(
  trimmed: string,
  probeTimeoutMs: number,
  env: ProcessEnvRecord | undefined,
  probe: boolean,
): Promise<string | null> {
  const checkCandidate = probe
    ? (command: string, timeout: number) =>
        probeExecutable(command, { probeTimeoutMs: timeout, env })
    : (command: string) => isLocalExecutable(command);

  if (process.platform === "win32") {
    return windowsExecutableResolution.find(trimmed, {
      enumeratePathCandidates: (command) => enumerateCandidates(command, env, probe),
      probeExecutable: checkCandidate,
      exists: existsSync,
      localAppData: env?.LOCALAPPDATA,
      probeTimeoutMs,
    });
  }

  if (hasPathSeparator(trimmed)) {
    return (await checkCandidate(trimmed, probeTimeoutMs)) ? trimmed : null;
  }

  const candidates = await enumerateCandidates(trimmed, env, probe);
  for (const candidate of candidates) {
    if (await checkCandidate(candidate, probeTimeoutMs)) {
      return candidate;
    }
  }
  return null;
}

/** Find a launcher on disk even if it cannot be executed. */
export async function findInstalledExecutable(name: string): Promise<string | null> {
  const command = name.trim();
  if (!command) {
    return null;
  }

  if (process.platform === "win32") {
    return findExecutable(command, { probe: false });
  }

  const candidates = hasPathSeparator(command)
    ? [command]
    : extractAbsolutePathDirs(process.env.PATH).map((directory) => resolve(directory, command));

  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) {
        return candidate;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
  }
  return null;
}

export async function isCommandAvailable(command: string): Promise<boolean> {
  return (await findExecutable(command)) !== null;
}
