import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class PathConfinementError extends Error {
  readonly code = "PATH_CONFINEMENT";
  constructor(message: string) {
    super(message);
    this.name = "PathConfinementError";
  }
}

export interface ResolvedWorkspacePath {
  absPath: string;
  displayPath: string;
}

export function getGlobalHome(): string {
  const fromEnv = process.env.GWH_HOME?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), ".gwh");
}

export function getHarnessDir(cwd: string): string {
  return path.join(path.resolve(cwd), ".harness");
}

export function getStateDir(cwd: string): string {
  return path.join(getHarnessDir(cwd), "state");
}

export function getArtifactsDir(cwd: string): string {
  return path.join(getStateDir(cwd), "artifacts");
}

export function getBackupsDir(cwd: string): string {
  return path.join(getStateDir(cwd), "backups");
}

export function normalizePathKey(absPath: string): string {
  const normalized = path.resolve(absPath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function toDisplayPath(cwd: string, absPath: string): string {
  const rel = path.relative(path.resolve(cwd), path.resolve(absPath)).replace(/\\/g, "/");
  return rel.length === 0 ? "." : rel;
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const rel =
    process.platform === "win32"
      ? path.relative(parent.toLowerCase(), candidate.toLowerCase())
      : path.relative(parent, candidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../")) {
    return false;
  }
  return !path.isAbsolute(rel);
}

function safeRealpath(target: string): string | undefined {
  try {
    return fs.realpathSync(target);
  } catch {
    return undefined;
  }
}

function safeLstat(target: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(target);
  } catch {
    return undefined;
  }
}

/**
 * Resolves `targetPath` strictly within `cwd`.
 * Rejects `..` escapes, cross-drive/UNC escapes, and symlink traversal outside `cwd`.
 */
export function resolveWorkspacePath(cwd: string, targetPath: string): ResolvedWorkspacePath {
  if (!targetPath || targetPath.trim().length === 0) {
    throw new PathConfinementError("Path must not be empty.");
  }
  if (targetPath.includes("\0")) {
    throw new PathConfinementError("Path contains invalid null byte.");
  }

  const absCwd = path.resolve(cwd);
  const realCwd = safeRealpath(absCwd) ?? absCwd;
  const resolved = path.resolve(absCwd, targetPath);

  if (!isPathInside(absCwd, resolved)) {
    throw new PathConfinementError(
      `Path escapes connected workspace: "${targetPath}" resolves outside "${absCwd}".`,
    );
  }

  // Check symlinks at the target itself or any existing ancestor up to absCwd
  let probe = resolved;
  while (true) {
    const lst = safeLstat(probe);
    if (lst) {
      if (lst.isSymbolicLink()) {
        const realProbe = safeRealpath(probe);
        if (realProbe) {
          if (!isPathInside(realCwd, realProbe)) {
            throw new PathConfinementError(
              `Symlink traversal outside workspace rejected: "${targetPath}" -> "${realProbe}".`,
            );
          }
        } else {
          // Dangling symlink: resolve its link target against its parent directory
          let linkTarget: string;
          try {
            linkTarget = fs.readlinkSync(probe);
          } catch {
            throw new PathConfinementError(`Unreadable symlink rejected: "${targetPath}".`);
          }
          const resolvedLink = path.resolve(path.dirname(probe), linkTarget);
          if (!isPathInside(realCwd, resolvedLink) && !isPathInside(absCwd, resolvedLink)) {
            throw new PathConfinementError(
              `Dangling symlink escapes workspace: "${targetPath}" -> "${resolvedLink}".`,
            );
          }
        }
      } else {
        const realProbe = safeRealpath(probe);
        if (realProbe && !isPathInside(realCwd, realProbe)) {
          throw new PathConfinementError(
            `Resolved real path escapes workspace: "${targetPath}" -> "${realProbe}".`,
          );
        }
      }
      break;
    }

    const parent = path.dirname(probe);
    if (parent === probe || !isPathInside(absCwd, parent)) {
      break;
    }
    probe = parent;
  }

  return {
    absPath: resolved,
    displayPath: toDisplayPath(absCwd, resolved),
  };
}
