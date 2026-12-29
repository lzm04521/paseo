import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { execCommand } from "../utils/spawn.js";
import { isPlatform } from "../test-utils/platform.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { NEGATIVE_EXECUTABLE_CACHE_TTL_MS, POSITIVE_EXECUTABLE_CACHE_TTL_MS } from "./cache.js";
import { findExecutable, invalidateExecutableCache } from "./executable-resolution.js";

vi.mock("../utils/spawn.js", () => ({ execCommand: vi.fn() }));
const execCommandMock = vi.mocked(execCommand);

const itWindows = isPlatform("win32") ? test : test.skip;
const originalPath = process.env.PATH;

// 用例结束由 createTempDirSync 自动清理（Windows 安全的删除重试）
function makeTempDir(): string {
  return createTempDirSync("paseo-exec-res-");
}

function prependPath(...dirs: string[]): void {
  process.env.PATH = [...dirs, originalPath].filter(Boolean).join(path.delimiter);
}

function writeExecutable(filePath: string, content = "@echo off\r\n"): string {
  writeFileSync(filePath, content);
  return filePath;
}

function whereExeCallCount(): number {
  return execCommandMock.mock.calls.filter(([command]) => command === "where.exe").length;
}

beforeEach(() => {
  // 缓存是模块级的（上游 cache.ts），每个用例从空缓存开始
  invalidateExecutableCache();
  execCommandMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  process.env.PATH = originalPath;
});

describe("windows where.exe enumeration", () => {
  itWindows(
    "prefers where.exe candidates, drops cwd hits outside PATH, probes only in-PATH candidate",
    async () => {
      const dir = makeTempDir();
      const inPath = writeExecutable(path.join(dir, "paseo-where-tool.cmd"));
      prependPath(dir);
      const cwdCandidate = path.join(process.cwd(), "paseo-where-tool.cmd");
      execCommandMock.mockImplementation(async (command: string, args: string[]) => {
        if (command === "where.exe" && args[0] === "paseo-where-tool") {
          return { stdout: `${inPath}\r\n${cwdCandidate}\r\n` };
        }
        if (command === inPath) {
          return { stdout: "v1.0.0" };
        }
        throw new Error(`unexpected execCommand: ${command}`);
      });

      const resolved = await findExecutable("paseo-where-tool");

      expect(resolved?.toLowerCase()).toBe(inPath.toLowerCase());
      expect(whereExeCallCount()).toBe(1);
      // cwd 不在 PATH：命中被丢弃，绝不能对它做 --version 探测
      expect(execCommandMock.mock.calls.some(([command]) => command === cwdCandidate)).toBe(false);
    },
  );

  itWindows("orders where.exe hits by PATH position when the cwd is listed later", async () => {
    const first = makeTempDir();
    const cwd = process.cwd();
    const preferred = writeExecutable(path.join(first, "paseo-where-ordered.cmd"));
    const inCwd = path.join(cwd, "paseo-where-ordered.cmd");
    // where.exe 先搜当前目录，所以 cwd 命中排在输出最前；PATH 里 first 在 cwd 之前
    process.env.PATH = [first, cwd, originalPath].filter(Boolean).join(path.delimiter);
    execCommandMock.mockImplementation(async (command: string, args: string[]) => {
      if (command === "where.exe" && args[0] === "paseo-where-ordered") {
        return { stdout: `${inCwd}\r\n${preferred}\r\n` };
      }
      if (command === preferred) {
        return { stdout: "v1.0.0" };
      }
      throw new Error(`unexpected execCommand: ${command}`);
    });

    const resolved = await findExecutable("paseo-where-ordered");

    expect(resolved?.toLowerCase()).toBe(preferred.toLowerCase());
    expect(execCommandMock.mock.calls.some(([command]) => command === inCwd)).toBe(false);
  });

  itWindows("falls back to the which library when where.exe fails", async () => {
    const dir = makeTempDir();
    const exe = writeExecutable(path.join(dir, "paseo-where-fallback.cmd"));
    prependPath(dir);
    // where.exe 抛错走 which 库（真实 fs）；探测阶段的 execCommand(exe) 放行
    execCommandMock.mockImplementation(async (command: string) => {
      if (command === exe) {
        return { stdout: "v1.0.0" };
      }
      throw new Error(`unexpected execCommand: ${command}`);
    });

    const resolved = await findExecutable("paseo-where-fallback");
    expect(resolved?.toLowerCase()).toBe(exe.toLowerCase());
  });
});

describe("findExecutable result cache (upstream cache.ts behind where.exe)", () => {
  function mockWhereResolves(exePath: string): void {
    execCommandMock.mockImplementation(async (command: string, args: string[]) => {
      if (command === "where.exe" && args[0] === "paseo-cache-tool") {
        return { stdout: exePath };
      }
      if (command === exePath) {
        return { stdout: "v1.0.0" };
      }
      throw new Error(`unexpected execCommand: ${command}`);
    });
  }

  itWindows("concurrent lookups dedupe to one enumeration; fresh entry skips re-scan", async () => {
    const dir = makeTempDir();
    const exe = writeExecutable(path.join(dir, "paseo-cache-tool.cmd"), "@echo off\r\n");
    // 上游 v0.18.1 起 where.exe 命中必须落在 PATH 的绝对目录里才会被采纳
    prependPath(dir);
    mockWhereResolves(exe);

    const [first, second] = await Promise.all([
      findExecutable("paseo-cache-tool"),
      findExecutable("paseo-cache-tool"),
    ]);
    expect(first).toBe(exe);
    expect(second).toBe(exe);
    expect(whereExeCallCount()).toBe(1);

    await findExecutable("paseo-cache-tool");
    expect(whereExeCallCount()).toBe(1); // TTL 内复用缓存
  });

  itWindows("found entries expire after POSITIVE_EXECUTABLE_CACHE_TTL_MS", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const dir = makeTempDir();
    const exe = writeExecutable(path.join(dir, "paseo-cache-tool.cmd"), "@echo off\r\n");
    mockWhereResolves(exe);

    await findExecutable("paseo-cache-tool");
    expect(whereExeCallCount()).toBe(1);

    vi.setSystemTime(Date.now() + POSITIVE_EXECUTABLE_CACHE_TTL_MS + 1);
    await findExecutable("paseo-cache-tool");
    expect(whereExeCallCount()).toBe(2);
  });

  itWindows("negative results are cached briefly then retried", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    execCommandMock.mockRejectedValue(new Error("nothing anywhere"));
    expect(await findExecutable("paseo-no-such-binary-xyz")).toBeNull();
    expect(await findExecutable("paseo-no-such-binary-xyz")).toBeNull();
    expect(whereExeCallCount()).toBe(1);

    vi.setSystemTime(Date.now() + NEGATIVE_EXECUTABLE_CACHE_TTL_MS + 1);
    await findExecutable("paseo-no-such-binary-xyz");
    expect(whereExeCallCount()).toBe(2);
  });

  itWindows("invalidateExecutableCache forces a fresh where.exe scan", async () => {
    const dir = makeTempDir();
    const exe = writeExecutable(path.join(dir, "paseo-cache-tool.cmd"), "@echo off\r\n");
    prependPath(dir);
    mockWhereResolves(exe);

    await findExecutable("paseo-cache-tool");
    expect(whereExeCallCount()).toBe(1);

    invalidateExecutableCache("paseo-cache-tool");
    await findExecutable("paseo-cache-tool");
    expect(whereExeCallCount()).toBe(2);
  });
});
