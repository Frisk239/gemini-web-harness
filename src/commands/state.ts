import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  EXIT_CODES,
  type CliContext,
  type CommandHandler,
  type CommandResult,
  type TodoItem,
  type TodoPriority,
  type TodoStatus,
} from "../types.js";
import { atomicWriteTextSync, readDecodedTextFile } from "../utils/encoding.js";
import {
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  loadJsonPayload,
  loadPayloadInput,
} from "../utils/output.js";
import { summarizeActiveAndUnreadJobs } from "../utils/job-store.js";
import { getHarnessDir, getStateDir, isPathInside, resolveWorkspacePath, toDisplayPath } from "../utils/paths.js";
import {
  loadDirtyFiles,
  loadRunHistory,
  loadTodos,
  loadVerifyLast,
  saveTodos,
} from "../utils/state-store.js";
import {
  discoverSkills,
  parseSkillFrontmatter,
  searchSkillsCatalog,
  stripMarkdownFrontmatter,
} from "./skills.js";

// --- Shared Helpers ---

const MEMORY_MAX_LINES = 200;
const VALID_MEMORY_TYPES = new Set(["user", "feedback", "project", "reference", "environment"]);
const VALID_TODO_STATUS = new Set<TodoStatus>(["pending", "in_progress", "completed"]);
const VALID_TODO_PRIORITY = new Set<TodoPriority>(["high", "medium", "low"]);
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

const SKIP_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "reference",
  "dist",
  "__pycache__",
  ".venv",
  "venv",
]);

function formatTimestampCompact(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function validateSafeSlug(raw: string, label: string): string {
  const cleaned = raw.trim().replace(/\.md$/i, "");
  if (
    !cleaned ||
    cleaned.includes("/") ||
    cleaned.includes("\\") ||
    cleaned.includes("..") ||
    !SAFE_SLUG_RE.test(cleaned)
  ) {
    throw new Error(`Invalid ${label} name "${raw}". Use letters, digits, hyphens, underscores, or dots (no path separators).`);
  }
  return cleaned;
}

// ============================================================
// 1. `gwh ctx` — Node 24 Built-in SQLite FTS5 Knowledge Base
// ============================================================

const CTX_CHUNK_MAX_LINES = 80;
const CTX_CHUNK_OVERLAP = 10;
const CTX_MAX_DIR_FILES = 200;

interface TextChunk {
  startLine: number;
  endLine: number;
  heading: string;
  content: string;
}

function getKbPath(cwd: string): string {
  return path.join(getStateDir(cwd), "kb.sqlite");
}

async function openKb(cwd: string): Promise<DatabaseSync> {
  const { DatabaseSync: SqliteDatabaseSync } = await import("node:sqlite");
  const stateDir = getStateDir(cwd);
  fs.mkdirSync(stateDir, { recursive: true });
  const db = new SqliteDatabaseSync(getKbPath(cwd));
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_meta (
      source TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      chunks INTEGER NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks USING fts5(
      source,
      path,
      line_range,
      heading,
      content,
      tokenize='unicode61'
    );
  `);
  return db;
}

function chunkTextLines(text: string): TextChunk[] {
  const lines = text.split("\n");
  if (lines.length === 0) return [];

  // Identify heading boundaries (Markdown headings or major top-level declarations)
  const headingIndices: Array<{ index: number; title: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const mdHeading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (mdHeading) {
      headingIndices.push({ index: i, title: mdHeading[2].trim().slice(0, 120) });
    }
  }

  const sections: Array<{ start: number; end: number; heading: string }> = [];
  if (headingIndices.length > 0) {
    if (headingIndices[0].index > 0) {
      sections.push({ start: 0, end: headingIndices[0].index, heading: "(preamble)" });
    }
    for (let h = 0; h < headingIndices.length; h += 1) {
      const start = headingIndices[h].index;
      const end = h + 1 < headingIndices.length ? headingIndices[h + 1].index : lines.length;
      sections.push({ start, end, heading: headingIndices[h].title });
    }
  } else {
    sections.push({ start: 0, end: lines.length, heading: "" });
  }

  const chunks: TextChunk[] = [];
  for (const sec of sections) {
    const total = sec.end - sec.start;
    if (total <= CTX_CHUNK_MAX_LINES) {
      const slice = lines.slice(sec.start, sec.end).join("\n");
      if (slice.trim().length > 0) {
        chunks.push({
          startLine: sec.start + 1,
          endLine: sec.end,
          heading: sec.heading,
          content: slice,
        });
      }
      continue;
    }

    const step = Math.max(1, CTX_CHUNK_MAX_LINES - CTX_CHUNK_OVERLAP);
    for (let pos = sec.start; pos < sec.end; pos += step) {
      const endPos = Math.min(sec.end, pos + CTX_CHUNK_MAX_LINES);
      const slice = lines.slice(pos, endPos).join("\n");
      if (slice.trim().length > 0) {
        chunks.push({
          startLine: pos + 1,
          endLine: endPos,
          heading: sec.heading,
          content: slice,
        });
      }
      if (endPos >= sec.end) break;
    }
  }

  return chunks;
}

function collectFilesForIndex(absDir: string, cwd: string): Array<{ absPath: string; displayPath: string }> {
  const results: Array<{ absPath: string; displayPath: string }> = [];

  function walk(dir: string): void {
    if (results.length >= CTX_MAX_DIR_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= CTX_MAX_DIR_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (!isPathInside(cwd, full)) continue;
      if (entry.isDirectory()) {
        if (path.basename(dir) === ".harness" && entry.name === "state") continue;
        walk(full);
      } else if (entry.isFile()) {
        results.push({ absPath: full, displayPath: toDisplayPath(cwd, full) });
      }
    }
  }

  walk(absDir);
  return results;
}

function buildFts5Query(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, "").trim())
    .filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" ");
}

interface CtxSearchHit {
  source: string;
  path: string;
  line_range: string;
  heading: string;
  snippet: string;
  score: number;
}

function hasSignificantSymbolPunctuation(rawQuery: string): boolean {
  // Tokens like C++, C#, .net, foo::bar, a->b, $env:VAR lose their symbols under FTS5 unicode61
  return rawQuery
    .trim()
    .split(/\s+/)
    .some((token) => /[+#.@$%^&*=<>~\\/:|!?]/.test(token));
}

function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

function runSingleCtxQuery(
  db: DatabaseSync,
  rawQuery: string,
  sourceFilter: string | undefined,
  limit: number,
): CtxSearchHit[] {
  const ftsQuery = buildFts5Query(rawQuery);
  if (!ftsQuery) return [];

  const forceExactLike = hasSignificantSymbolPunctuation(rawQuery);
  let rows: Array<Record<string, unknown>> = [];
  if (!forceExactLike) {
    try {
      if (sourceFilter) {
        const stmt = db.prepare(`
          SELECT source, path, line_range, heading,
                 snippet(kb_chunks, 4, '[', ']', '…', 20) AS snippet,
                 bm25(kb_chunks) AS score
          FROM kb_chunks
          WHERE kb_chunks MATCH ? AND (source = ? OR source LIKE ?)
          ORDER BY score ASC
          LIMIT ?
        `);
        rows = stmt.all(ftsQuery, sourceFilter, `${sourceFilter}%`, limit) as Array<Record<string, unknown>>;
      } else {
        const stmt = db.prepare(`
          SELECT source, path, line_range, heading,
                 snippet(kb_chunks, 4, '[', ']', '…', 20) AS snippet,
                 bm25(kb_chunks) AS score
          FROM kb_chunks
          WHERE kb_chunks MATCH ?
          ORDER BY score ASC
          LIMIT ?
        `);
        rows = stmt.all(ftsQuery, limit) as Array<Record<string, unknown>>;
      }
    } catch {
      rows = [];
    }
  }

  // Exact case-insensitive LIKE search for symbol-heavy queries (C++, C#, .net) or CJK fallback
  if (rows.length === 0) {
    const terms = rawQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (terms.length > 0) {
      const whereParts = terms.map(
        () => "(LOWER(content) LIKE ? ESCAPE '\\' OR LOWER(heading) LIKE ? ESCAPE '\\')",
      );
      const params: Array<string | number> = [];
      for (const term of terms) {
        const pattern = `%${escapeSqlLike(term)}%`;
        params.push(pattern, pattern);
      }
      let sql = `SELECT source, path, line_range, heading, content FROM kb_chunks WHERE ${whereParts.join(" AND ")}`;
      if (sourceFilter) {
        sql += " AND (source = ? OR source LIKE ?)";
        params.push(sourceFilter, `${sourceFilter}%`);
      }
      sql += " LIMIT ?";
      params.push(limit);

      const fallbackRows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      const firstTerm = terms[0];
      return fallbackRows.map((row) => {
        const content = String(row.content ?? "");
        const lower = content.toLowerCase();
        const idx = lower.indexOf(firstTerm);
        let snippet: string;
        if (idx >= 0) {
          const start = Math.max(0, idx - 60);
          const end = Math.min(content.length, idx + firstTerm.length + 100);
          snippet = `${start > 0 ? "…" : ""}${content.slice(start, end).replace(/\s+/g, " ")}${end < content.length ? "…" : ""}`;
        } else {
          snippet = content.slice(0, 160).replace(/\s+/g, " ");
        }
        return {
          source: String(row.source ?? ""),
          path: String(row.path ?? ""),
          line_range: String(row.line_range ?? ""),
          heading: String(row.heading ?? ""),
          snippet,
          score: 0,
        };
      });
    }
  }

  return rows.map((row) => ({
    source: String(row.source ?? ""),
    path: String(row.path ?? ""),
    line_range: String(row.line_range ?? ""),
    heading: String(row.heading ?? ""),
    snippet: String(row.snippet ?? "").replace(/\s+/g, " ").trim(),
    score: typeof row.score === "number" ? Number(row.score.toFixed(4)) : 0,
  }));
}

async function handleCtx(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "stats";
  const rest = args.slice(1);

  if (sub === "index") {
    const sourceLabel = extractFlagValue(rest, "--source", "-s");
    const positionals = getPositionalArgs(rest, new Set(["--source", "-s"]));
    const targetArg = positionals[0];
    if (!targetArg) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh ctx index <path> [--source <label>]",
      };
    }

    const resolved = resolveWorkspacePath(ctx.cwd, targetArg);
    if (!fs.existsSync(resolved.absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Path not found: ${resolved.displayPath}`,
      };
    }

    const stat = fs.statSync(resolved.absPath);
    const filesToIndex = stat.isDirectory()
      ? collectFilesForIndex(resolved.absPath, ctx.cwd)
      : [{ absPath: resolved.absPath, displayPath: resolved.displayPath }];

    const effectiveSource = sourceLabel?.trim() || resolved.displayPath;
    const db = await openKb(ctx.cwd);
    let totalChunks = 0;
    let indexedFiles = 0;
    let skippedFiles = 0;

    try {
      db.exec("BEGIN");
      if (stat.isDirectory()) {
        db.prepare("DELETE FROM kb_chunks WHERE source = ?").run(effectiveSource);
      } else {
        db.prepare("DELETE FROM kb_chunks WHERE source = ? AND path = ?").run(
          effectiveSource,
          resolved.displayPath,
        );
      }

      const insertChunk = db.prepare(
        "INSERT INTO kb_chunks (source, path, line_range, heading, content) VALUES (?, ?, ?, ?, ?)",
      );

      for (const file of filesToIndex) {
        let decodedText: string;
        try {
          decodedText = readDecodedTextFile(file.absPath, file.displayPath).text;
        } catch (err) {
          if (!stat.isDirectory()) {
            db.exec("ROLLBACK");
            throw err;
          }
          skippedFiles += 1;
          continue;
        }

        const chunks = chunkTextLines(decodedText);
        for (const chunk of chunks) {
          insertChunk.run(
            effectiveSource,
            file.displayPath,
            `${chunk.startLine}-${chunk.endLine}`,
            chunk.heading,
            chunk.content,
          );
          totalChunks += 1;
        }
        indexedFiles += 1;
      }

      const sourceCountRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM kb_chunks WHERE source = ?")
        .get(effectiveSource) as { cnt?: number };
      const sourceTotalChunks = Number(sourceCountRow?.cnt ?? totalChunks);
      db.prepare(
        "INSERT OR REPLACE INTO kb_meta (source, path, chunks, indexed_at) VALUES (?, ?, ?, ?)",
      ).run(effectiveSource, resolved.displayPath, sourceTotalChunks, new Date().toISOString());

      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      db.close();
    }

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            source: effectiveSource,
            path: resolved.displayPath,
            indexedFiles,
            skippedFiles,
            chunks: totalChunks,
          },
          null,
          2,
        ),
      };
    }

    const skipNote = skippedFiles > 0 ? `, skipped ${skippedFiles} binary/unreadable` : "";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Indexed ${totalChunks} chunk(s) from ${indexedFiles} file(s) at ${resolved.displayPath} (source: "${effectiveSource}"${skipNote}).`,
    };
  }

  if (sub === "search") {
    const sourceFilter = extractFlagValue(rest, "--source", "-s");
    const limitRaw = extractFlagValue(rest, "--limit", "-n");
    const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 8) : 8;
    const queries = getPositionalArgs(rest, new Set(["--source", "-s", "--limit", "-n"]));

    if (queries.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh ctx search <query...> [--source <filter>] [--limit 8]",
      };
    }

    const kbPath = getKbPath(ctx.cwd);
    if (!fs.existsSync(kbPath)) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: ctx.json
          ? JSON.stringify({ queries, results: [] }, null, 2)
          : "Knowledge base is empty. Index files first with `gwh ctx index <path>`.",
      };
    }

    const db = await openKb(ctx.cwd);
    const grouped: Array<{ query: string; hits: CtxSearchHit[] }> = [];
    try {
      for (const q of queries) {
        const hits = runSingleCtxQuery(db, q, sourceFilter, limit);
        grouped.push({ query: q, hits });
      }
    } finally {
      db.close();
    }

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ sourceFilter: sourceFilter ?? null, results: grouped }, null, 2),
      };
    }

    const lines: string[] = [];
    for (const group of grouped) {
      lines.push(`### Query: "${group.query}" (${group.hits.length} hit(s))`);
      if (group.hits.length === 0) {
        lines.push("  (no matches)");
        continue;
      }
      for (const hit of group.hits) {
        const headingPart = hit.heading ? ` [${hit.heading}]` : "";
        lines.push(`- ${hit.path}:${hit.line_range} (${hit.source})${headingPart} — ${hit.snippet}`);
      }
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }

  if (sub === "stats") {
    const kbPath = getKbPath(ctx.cwd);
    if (!fs.existsSync(kbPath)) {
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify({ exists: false, sources: [], totalChunks: 0, dbBytes: 0 }, null, 2),
        };
      }
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "KB stats: 0 sources, 0 chunks, 0 bytes (not initialized yet).",
      };
    }

    const db = await openKb(ctx.cwd);
    let sources: Array<{ source: string; path: string; chunks: number; indexed_at: string }> = [];
    let totalChunks = 0;
    try {
      sources = db
        .prepare("SELECT source, path, chunks, indexed_at FROM kb_meta ORDER BY indexed_at DESC")
        .all() as Array<{ source: string; path: string; chunks: number; indexed_at: string }>;
      const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM kb_chunks").get() as { cnt?: number };
      totalChunks = Number(countRow?.cnt ?? 0);
    } finally {
      db.close();
    }

    const dbBytes = fs.statSync(kbPath).size;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            exists: true,
            dbPath: toDisplayPath(ctx.cwd, kbPath),
            dbBytes,
            sourceCount: sources.length,
            totalChunks,
            sources,
          },
          null,
          2,
        ),
      };
    }

    const lines = [
      `KB stats: ${sources.length} source(s), ${totalChunks} chunk(s), ${dbBytes} bytes (${toDisplayPath(ctx.cwd, kbPath)})`,
    ];
    for (const s of sources) {
      lines.push(`- ${s.source}: ${s.chunks} chunk(s) (${s.path}, indexed ${s.indexed_at})`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }

  if (sub === "purge") {
    if (!hasFlag(rest, "--confirm")) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Refusing to purge FTS5 knowledge base without `--confirm` flag.",
      };
    }

    const kbPath = getKbPath(ctx.cwd);
    if (fs.existsSync(kbPath)) {
      const db = await openKb(ctx.cwd);
      try {
        db.exec("DELETE FROM kb_chunks; DELETE FROM kb_meta; VACUUM;");
      } finally {
        db.close();
      }
    }

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify({ purged: true }, null, 2) };
    }
    return { exitCode: EXIT_CODES.OK, stdout: "Purged FTS5 knowledge base (.harness/state/kb.sqlite)." };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown ctx subcommand: "${sub}". Available: index, search, stats, purge`,
  };
}

// ============================================================
// 2. `gwh todo` — Atomic Todo List (Max 1 `in_progress`)
// ============================================================

function formatTodoTable(todos: readonly TodoItem[]): string {
  const counts = {
    total: todos.length,
    pending: todos.filter((t) => t.status === "pending").length,
    in_progress: todos.filter((t) => t.status === "in_progress").length,
    completed: todos.filter((t) => t.status === "completed").length,
  };

  if (todos.length === 0) {
    return "No todos.\nSummary: total=0 pending=0 in_progress=0 completed=0";
  }

  const badge = (status: TodoStatus): string => {
    switch (status) {
      case "in_progress":
        return "[>]";
      case "completed":
        return "[x]";
      case "pending":
        return "[ ]";
    }
  };

  const lines = todos.map((item, idx) => {
    const prio = item.priority ? ` (${item.priority})` : "";
    return `${idx + 1}. ${badge(item.status)} ${item.content}${prio}`;
  });
  lines.push(
    `Summary: total=${counts.total} pending=${counts.pending} in_progress=${counts.in_progress} completed=${counts.completed}`,
  );
  return lines.join("\n");
}

async function handleTodo(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "read";
  const rest = args.slice(1);

  if (sub === "read" || sub === "list") {
    const todos = loadTodos(ctx.cwd);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            total: todos.length,
            pending: todos.filter((t) => t.status === "pending").length,
            in_progress: todos.filter((t) => t.status === "in_progress").length,
            completed: todos.filter((t) => t.status === "completed").length,
            todos,
          },
          null,
          2,
        ),
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: formatTodoTable(todos) };
  }

  if (sub === "write") {
    let rawPayload: unknown;
    try {
      rawPayload = loadJsonPayload<unknown>(rest, ctx, { fallbackToPipedStdin: true });
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: err instanceof Error ? err.message : String(err),
      };
    }

    const list = Array.isArray(rawPayload)
      ? rawPayload
      : typeof rawPayload === "object" &&
          rawPayload !== null &&
          Array.isArray((rawPayload as { todos?: unknown }).todos)
        ? (rawPayload as { todos: unknown[] }).todos
        : null;

    if (!list) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Expected a JSON array of todo items: [{"content": "...", "status": "pending|in_progress|completed", "priority": "high|medium|low"}]',
      };
    }

    const normalized: TodoItem[] = [];
    let inProgressCount = 0;

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (typeof item !== "object" || item === null) {
        return { exitCode: EXIT_CODES.ERROR, stderr: `Todo item #${i + 1} must be an object.` };
      }
      const rec = item as Record<string, unknown>;
      const content = typeof rec.content === "string" ? rec.content.trim() : "";
      if (!content) {
        return { exitCode: EXIT_CODES.ERROR, stderr: `Todo item #${i + 1} has empty "content".` };
      }
      const status = rec.status as TodoStatus;
      if (!VALID_TODO_STATUS.has(status)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Todo item #${i + 1} has invalid status "${String(rec.status)}". Allowed: pending, in_progress, completed.`,
        };
      }
      if (status === "in_progress") inProgressCount += 1;

      let priority: TodoPriority | undefined;
      if (rec.priority !== undefined) {
        if (!VALID_TODO_PRIORITY.has(rec.priority as TodoPriority)) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Todo item #${i + 1} has invalid priority "${String(rec.priority)}". Allowed: high, medium, low.`,
          };
        }
        priority = rec.priority as TodoPriority;
      }

      normalized.push(priority ? { content, status, priority } : { content, status });
    }

    if (inProgressCount > 1) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Todo invariant violated: at most 1 item may be "in_progress" (got ${inProgressCount}). Finish or pause the active task first.`,
      };
    }

    saveTodos(ctx.cwd, normalized);

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ updated: true, count: normalized.length, todos: normalized }, null, 2),
        reminderEvent: { command: "todo", subcommand: "write", todoUpdated: true },
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: formatTodoTable(normalized),
      reminderEvent: { command: "todo", subcommand: "write", todoUpdated: true },
    };
  }

  if (sub === "clear") {
    saveTodos(ctx.cwd, []);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: ctx.json ? JSON.stringify({ cleared: true, total: 0 }) : "Cleared todos (total=0).",
      reminderEvent: { command: "todo", subcommand: "clear", todoUpdated: true },
    };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown todo subcommand: "${sub}". Available: read, write, clear`,
  };
}

// ============================================================
// 3. `gwh memory` — Cross-Session Fact Memory (.harness/memory/)
// ============================================================

function getMemoryDir(cwd: string): string {
  return path.join(getHarnessDir(cwd), "memory");
}

function getMemoryIndexPath(cwd: string): string {
  return path.join(getMemoryDir(cwd), "MEMORY.md");
}

const MEMORY_INDEX_HEADER = [
  "# Project Memory Index",
  "",
  "> One-line pointers to durable cross-session facts (max 200 lines). Read the linked file before acting on it; always verify remembered facts against current workspace files.",
  "",
];

function ensureMemoryIndexLines(indexPath: string): string[] {
  if (!fs.existsSync(indexPath)) {
    return [...MEMORY_INDEX_HEADER];
  }
  const raw = fs.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.length > 0 ? lines : [...MEMORY_INDEX_HEADER];
}

function updateMemoryIndexPointer(
  cwd: string,
  entry: { name: string; type: string; description: string },
): { lineCount: number; trimmedOld: number } {
  const indexPath = getMemoryIndexPath(cwd);
  const lines = ensureMemoryIndexLines(indexPath);
  const today = new Date().toISOString().slice(0, 10);
  const shortDesc = entry.description.replace(/\s+/g, " ").trim().slice(0, 140);
  const pointerLine = `- [${entry.type}] [${entry.name}](${entry.name}.md) (${today}) — ${shortDesc}`;
  const linkNeedle = `(${entry.name}.md)`;

  const existingIdx = lines.findIndex((l) => l.includes(linkNeedle));
  if (existingIdx >= 0) {
    lines[existingIdx] = pointerLine;
  } else {
    lines.push(pointerLine);
  }

  // Enforce strict <= 200 lines cap by trimming oldest pointer lines first
  let trimmedOld = 0;
  while (lines.length > MEMORY_MAX_LINES) {
    const oldestPointerIdx = lines.findIndex((l) => l.trimStart().startsWith("- ["));
    if (oldestPointerIdx >= 0 && oldestPointerIdx < lines.length - 1) {
      lines.splice(oldestPointerIdx, 1);
      trimmedOld += 1;
    } else {
      lines.shift();
      trimmedOld += 1;
    }
  }

  atomicWriteTextSync(indexPath, `${lines.join("\n")}\n`, "utf-8", "\n");
  return { lineCount: lines.length, trimmedOld };
}

function removeMemoryIndexPointer(cwd: string, name: string): boolean {
  const indexPath = getMemoryIndexPath(cwd);
  if (!fs.existsSync(indexPath)) return false;
  const lines = ensureMemoryIndexLines(indexPath);
  const linkNeedle = `(${name}.md)`;
  const filtered = lines.filter((l) => !l.includes(linkNeedle));
  if (filtered.length === lines.length) return false;
  atomicWriteTextSync(indexPath, `${filtered.join("\n")}\n`, "utf-8", "\n");
  return true;
}

interface MemoryWritePayload {
  name: string;
  description: string;
  type: string;
  body: string;
  why?: string;
  howToApply?: string;
  how_to_apply?: string;
}

async function handleMemory(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  const memDir = getMemoryDir(ctx.cwd);
  const indexPath = getMemoryIndexPath(ctx.cwd);

  if (sub === "list") {
    const items: Array<{ name: string; type: string; description: string; path: string }> = [];
    if (fs.existsSync(memDir)) {
      const files = fs
        .readdirSync(memDir, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith(".md") && d.name.toUpperCase() !== "MEMORY.MD")
        .sort((a, b) => a.name.localeCompare(b.name));

      for (const file of files) {
        const full = path.join(memDir, file.name);
        try {
          const content = fs.readFileSync(full, "utf8");
          const fm = parseSkillFrontmatter(content);
          items.push({
            name: fm.name || file.name.slice(0, -3),
            type: fm.raw.type || "unknown",
            description: fm.description || "(no description)",
            path: toDisplayPath(ctx.cwd, full),
          });
        } catch {
          items.push({
            name: file.name.slice(0, -3),
            type: "error",
            description: "(unreadable)",
            path: toDisplayPath(ctx.cwd, full),
          });
        }
      }
    }

    const indexLineCount = fs.existsSync(indexPath)
      ? fs.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n").trimEnd().split("\n").length
      : 0;

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            count: items.length,
            indexLines: indexLineCount,
            indexMaxLines: MEMORY_MAX_LINES,
            memories: items,
          },
          null,
          2,
        ),
      };
    }

    if (items.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `No memory files in .harness/memory/ (MEMORY.md: ${indexLineCount}/${MEMORY_MAX_LINES} lines).`,
      };
    }

    const lines = [
      `Memories (${items.length} file(s), MEMORY.md: ${indexLineCount}/${MEMORY_MAX_LINES} lines):`,
      ...items.map((m) => `- [${m.type}] ${m.name}: ${m.description} (${m.path})`),
    ];
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }

  if (sub === "read") {
    const positionals = getPositionalArgs(rest, new Set());
    const rawName = positionals[0];
    if (!rawName) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh memory read <name>" };
    }
    let slug: string;
    try {
      slug = validateSafeSlug(rawName, "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    const target = path.join(memDir, `${slug}.md`);
    const resolved = resolveWorkspacePath(ctx.cwd, toDisplayPath(ctx.cwd, target));
    if (!fs.existsSync(resolved.absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Memory not found: ${slug} (.harness/memory/${slug}.md)`,
      };
    }
    const content = fs.readFileSync(resolved.absPath, "utf8");
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ name: slug, path: resolved.displayPath, content }, null, 2),
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: content.trimEnd() };
  }

  if (sub === "write") {
    let payload: MemoryWritePayload;
    try {
      payload = loadJsonPayload<MemoryWritePayload>(rest, ctx, { fallbackToPipedStdin: true });
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    let slug: string;
    try {
      slug = validateSafeSlug(String(payload.name ?? ""), "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    const description = typeof payload.description === "string" ? payload.description.trim() : "";
    const type = typeof payload.type === "string" ? payload.type.trim().toLowerCase() : "";
    const rawBody = typeof payload.body === "string" ? payload.body.trim() : "";

    if (!description) {
      return { exitCode: EXIT_CODES.ERROR, stderr: 'Memory payload requires non-empty "description".' };
    }
    if (!VALID_MEMORY_TYPES.has(type)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid memory type "${type}". Allowed: user, feedback, project, reference, environment.`,
      };
    }
    if (!rawBody) {
      return { exitCode: EXIT_CODES.ERROR, stderr: 'Memory payload requires non-empty "body".' };
    }

    const bodyParts = [rawBody];
    const why = payload.why?.trim();
    const howToApply = (payload.howToApply ?? payload.how_to_apply)?.trim();
    if (why && !/\*\*?Why:\*\*?/i.test(rawBody)) {
      bodyParts.push(`**Why:** ${why}`);
    }
    if (howToApply && !/\*\*?How to apply:\*\*?/i.test(rawBody)) {
      bodyParts.push(`**How to apply:** ${howToApply}`);
    }

    const safeDescYaml = description.replace(/\r?\n/g, " ");
    const fileContent = [
      "---",
      `name: ${slug}`,
      `description: ${safeDescYaml}`,
      `type: ${type}`,
      "---",
      "",
      bodyParts.join("\n\n"),
      "",
    ].join("\n");

    fs.mkdirSync(memDir, { recursive: true });
    const targetPath = path.join(memDir, `${slug}.md`);
    atomicWriteTextSync(targetPath, fileContent, "utf-8", "\n");

    const { lineCount, trimmedOld } = updateMemoryIndexPointer(ctx.cwd, {
      name: slug,
      type,
      description: safeDescYaml,
    });

    const displayPath = toDisplayPath(ctx.cwd, targetPath);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: slug, type, path: displayPath, indexLines: lineCount, trimmedOld },
          null,
          2,
        ),
      };
    }
    const trimNote = trimmedOld > 0 ? ` (trimmed ${trimmedOld} oldest index line(s) to stay <=${MEMORY_MAX_LINES})` : "";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Saved memory "${slug}" (${type}) to ${displayPath}; MEMORY.md now ${lineCount}/${MEMORY_MAX_LINES} lines${trimNote}.`,
    };
  }

  if (sub === "remove" || sub === "delete" || sub === "rm") {
    const positionals = getPositionalArgs(rest, new Set());
    const rawName = positionals[0];
    if (!rawName) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh memory remove <name>" };
    }
    let slug: string;
    try {
      slug = validateSafeSlug(rawName, "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    const targetPath = path.join(memDir, `${slug}.md`);
    const existed = fs.existsSync(targetPath);
    if (existed) {
      fs.unlinkSync(targetPath);
    }
    const removedFromIndex = removeMemoryIndexPointer(ctx.cwd, slug);

    if (!existed && !removedFromIndex) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Memory not found: "${slug}".`,
      };
    }

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ name: slug, deletedFile: existed, removedFromIndex }, null, 2),
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Removed memory "${slug}" (file deleted: ${existed}, index updated: ${removedFromIndex}).`,
    };
  }

  if (sub === "check") {
    const errors: string[] = [];
    const warnings: string[] = [];
    let lineCount = 0;
    const referencedFiles = new Set<string>();

    if (!fs.existsSync(memDir)) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: ctx.json
          ? JSON.stringify({ ok: true, lineCount: 0, errors: [], warnings: [] }, null, 2)
          : "Memory check: OK (.harness/memory/ not initialized yet).",
      };
    }

    if (!fs.existsSync(indexPath)) {
      warnings.push("MEMORY.md index file does not exist yet.");
    } else {
      const raw = fs.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
      const lines = raw.trimEnd().split("\n");
      lineCount = raw.trim().length === 0 ? 0 : lines.length;
      if (lineCount > MEMORY_MAX_LINES) {
        errors.push(`MEMORY.md has ${lineCount} lines (exceeds hard cap of ${MEMORY_MAX_LINES}).`);
      }

      const linkRe = /\]\(([^)]+\.md)\)/g;
      for (let i = 0; i < lines.length; i += 1) {
        let m: RegExpExecArray | null;
        while ((m = linkRe.exec(lines[i])) !== null) {
          const linked = m[1].trim();
          referencedFiles.add(linked);
          const resolvedLink = path.resolve(memDir, linked);
          if (!isPathInside(memDir, resolvedLink)) {
            errors.push(`MEMORY.md line ${i + 1}: link "${linked}" escapes .harness/memory/.`);
          } else if (!fs.existsSync(resolvedLink)) {
            errors.push(`MEMORY.md line ${i + 1}: broken link to missing file "${linked}".`);
          }
        }
      }
    }

    // Check individual memory files
    const mdFiles = fs
      .readdirSync(memDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md") && d.name.toUpperCase() !== "MEMORY.MD")
      .map((d) => d.name)
      .sort();

    for (const fileName of mdFiles) {
      if (!referencedFiles.has(fileName)) {
        warnings.push(`Orphan memory file not linked from MEMORY.md: ${fileName}`);
      }
      const content = fs.readFileSync(path.join(memDir, fileName), "utf8");
      const fm = parseSkillFrontmatter(content);
      if (!fm.hasFrontmatter) {
        errors.push(`${fileName}: missing YAML frontmatter.`);
      } else {
        if (!fm.name) errors.push(`${fileName}: missing frontmatter "name".`);
        if (!fm.description) errors.push(`${fileName}: missing frontmatter "description".`);
        const memType = (fm.raw.type ?? "").toLowerCase();
        if (!VALID_MEMORY_TYPES.has(memType)) {
          errors.push(`${fileName}: invalid frontmatter type "${fm.raw.type ?? ""}".`);
        }
      }
    }

    if (ctx.json) {
      return {
        exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            ok: errors.length === 0,
            lineCount,
            maxLines: MEMORY_MAX_LINES,
            fileCount: mdFiles.length,
            errors,
            warnings,
          },
          null,
          2,
        ),
      };
    }

    const out = [
      `Memory check: ${errors.length === 0 ? "PASS" : "FAIL"} (${mdFiles.length} file(s), MEMORY.md ${lineCount}/${MEMORY_MAX_LINES} lines, ${errors.length} error(s), ${warnings.length} warning(s))`,
      ...errors.map((e) => `[ERROR] ${e}`),
      ...warnings.map((w) => `[WARN]  ${w}`),
    ];
    return {
      exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: out.join("\n"),
    };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown memory subcommand: "${sub}". Available: list, read, write, remove, check`,
  };
}

// ============================================================
// 4. `gwh wm` — Working Memory V2 (spec.md + evidence.md)
// ============================================================

function getWorkingMemoryRoot(cwd: string): string {
  return path.join(getHarnessDir(cwd), "working-memory");
}

function listWorkingMemoryTasks(cwd: string): Array<{
  task: string;
  dir: string;
  mtimeMs: number;
  specBytes: number;
  evidenceBytes: number;
}> {
  const wmRoot = getWorkingMemoryRoot(cwd);
  if (!fs.existsSync(wmRoot)) return [];

  const entries = fs.readdirSync(wmRoot, { withFileTypes: true });
  const tasks: Array<{
    task: string;
    dir: string;
    mtimeMs: number;
    specBytes: number;
    evidenceBytes: number;
  }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const taskDir = path.join(wmRoot, entry.name);
    const specPath = path.join(taskDir, "spec.md");
    const evidencePath = path.join(taskDir, "evidence.md");
    let mtimeMs = 0;
    let specBytes = 0;
    let evidenceBytes = 0;
    try {
      mtimeMs = fs.statSync(taskDir).mtimeMs;
      if (fs.existsSync(specPath)) {
        const s = fs.statSync(specPath);
        specBytes = s.size;
        mtimeMs = Math.max(mtimeMs, s.mtimeMs);
      }
      if (fs.existsSync(evidencePath)) {
        const e = fs.statSync(evidencePath);
        evidenceBytes = e.size;
        mtimeMs = Math.max(mtimeMs, e.mtimeMs);
      }
    } catch {
      continue;
    }
    tasks.push({ task: entry.name, dir: taskDir, mtimeMs, specBytes, evidenceBytes });
  }

  tasks.sort((a, b) => b.mtimeMs - a.mtimeMs || a.task.localeCompare(b.task));
  return tasks;
}

function buildSpecTemplate(task: string): string {
  return [
    `# Working Memory Spec — ${task}`,
    "",
    "> **Rule:** Record ONLY current accepted truth here. Put failed attempts, contradictions, and open questions in `evidence.md`.",
    "",
    "## Goal",
    "- (define exact outcome and acceptance criteria)",
    "",
    "## Accepted Decisions",
    "- ",
    "",
    "## Active Constraints",
    "- ",
    "",
    "## Verification Criteria",
    "- ",
    "",
  ].join("\n");
}

function buildEvidenceTemplate(task: string): string {
  return [
    `# Working Memory Evidence — ${task}`,
    "",
    "> **Rule:** Record observations, failed attempts, contradictions, hypotheses, and unresolved questions here.",
    "",
    "## Verified Observations",
    "- ",
    "",
    "## Failed Attempts & Contradictions",
    "- ",
    "",
    "## Open Items",
    "- ",
    "",
  ].join("\n");
}

async function handleWm(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);

  if (sub === "list") {
    const tasks = listWorkingMemoryTasks(ctx.cwd);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            count: tasks.length,
            tasks: tasks.map((t) => ({
              task: t.task,
              path: toDisplayPath(ctx.cwd, t.dir),
              specBytes: t.specBytes,
              evidenceBytes: t.evidenceBytes,
              updatedAt: new Date(t.mtimeMs).toISOString(),
            })),
          },
          null,
          2,
        ),
      };
    }
    if (tasks.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "No working-memory tasks. Initialize one with `gwh wm init <task>`.",
      };
    }
    const lines = [
      `Working Memory Tasks (${tasks.length}):`,
      ...tasks.map(
        (t) =>
          `- ${t.task} (spec.md: ${t.specBytes}B, evidence.md: ${t.evidenceBytes}B, updated ${new Date(t.mtimeMs).toISOString()})`,
      ),
    ];
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }

  if (sub === "init") {
    const force = hasFlag(rest, "--force");
    const positionals = getPositionalArgs(rest, new Set());
    const rawTask = positionals[0];
    if (!rawTask) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh wm init <task> [--force]" };
    }
    let task: string;
    try {
      task = validateSafeSlug(rawTask, "working-memory task");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    const taskDir = path.join(getWorkingMemoryRoot(ctx.cwd), task);
    fs.mkdirSync(taskDir, { recursive: true });
    const specPath = path.join(taskDir, "spec.md");
    const evidencePath = path.join(taskDir, "evidence.md");

    const created: string[] = [];
    if (force || !fs.existsSync(specPath)) {
      atomicWriteTextSync(specPath, buildSpecTemplate(task), "utf-8", "\n");
      created.push(toDisplayPath(ctx.cwd, specPath));
    }
    if (force || !fs.existsSync(evidencePath)) {
      atomicWriteTextSync(evidencePath, buildEvidenceTemplate(task), "utf-8", "\n");
      created.push(toDisplayPath(ctx.cwd, evidencePath));
    }

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            task,
            dir: toDisplayPath(ctx.cwd, taskDir),
            created,
          },
          null,
          2,
        ),
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout:
        created.length > 0
          ? `Initialized working memory "${task}": ${created.join(", ")}`
          : `Working memory "${task}" already exists at ${toDisplayPath(ctx.cwd, taskDir)} (use --force to reset).`,
    };
  }

  if (sub === "show") {
    const fileFilter = extractFlagValue(rest, "--file")?.toLowerCase();
    const positionals = getPositionalArgs(rest, new Set(["--file"]));
    let task = positionals[0];

    if (!task) {
      const tasks = listWorkingMemoryTasks(ctx.cwd);
      if (tasks.length === 0) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: "No working-memory tasks found. Create one via `gwh wm init <task>`.",
        };
      }
      task = tasks[0].task;
    } else {
      try {
        task = validateSafeSlug(task, "working-memory task");
      } catch (err) {
        return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
      }
    }

    const taskDir = path.join(getWorkingMemoryRoot(ctx.cwd), task);
    if (!fs.existsSync(taskDir)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Working memory task not found: "${task}".`,
      };
    }

    if (fileFilter && fileFilter !== "spec" && fileFilter !== "evidence") {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid --file "${fileFilter}". Allowed: spec, evidence.`,
      };
    }

    const specPath = path.join(taskDir, "spec.md");
    const evidencePath = path.join(taskDir, "evidence.md");
    const specText = fs.existsSync(specPath) ? fs.readFileSync(specPath, "utf8").trimEnd() : "(missing)";
    const evidenceText = fs.existsSync(evidencePath)
      ? fs.readFileSync(evidencePath, "utf8").trimEnd()
      : "(missing)";

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            task,
            spec: fileFilter === "evidence" ? undefined : specText,
            evidence: fileFilter === "spec" ? undefined : evidenceText,
          },
          null,
          2,
        ),
      };
    }

    const parts: string[] = [];
    if (!fileFilter || fileFilter === "spec") {
      parts.push(`=== ${toDisplayPath(ctx.cwd, specPath)} ===\n${specText}`);
    }
    if (!fileFilter || fileFilter === "evidence") {
      parts.push(`=== ${toDisplayPath(ctx.cwd, evidencePath)} ===\n${evidenceText}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: parts.join("\n\n") };
  }

  if (sub === "update") {
    const fileKind = extractFlagValue(rest, "--file")?.toLowerCase();
    const contentFlag = extractFlagValue(rest, "--content");
    const append = hasFlag(rest, "--append");
    const positionals = getPositionalArgs(rest, new Set(["--file", "--content", "--args-file"]));
    const rawTask = positionals[0];

    if (!rawTask || (fileKind !== "spec" && fileKind !== "evidence")) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh wm update <task> --file spec|evidence [--append] [--stdin | --args-file <path> | --content <text>]",
      };
    }

    let task: string;
    try {
      task = validateSafeSlug(rawTask, "working-memory task");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }

    let text = contentFlag ?? "";
    if (!text) {
      const payload = loadPayloadInput(rest, ctx, { fallbackToPipedStdin: true });
      text = payload.raw;
    }
    if (text.trim().length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "No content provided. Pass --stdin, --args-file <path>, or --content <text>.",
      };
    }

    const taskDir = path.join(getWorkingMemoryRoot(ctx.cwd), task);
    fs.mkdirSync(taskDir, { recursive: true });
    const specPath = path.join(taskDir, "spec.md");
    const evidencePath = path.join(taskDir, "evidence.md");
    if (!fs.existsSync(specPath)) atomicWriteTextSync(specPath, buildSpecTemplate(task), "utf-8", "\n");
    if (!fs.existsSync(evidencePath)) {
      atomicWriteTextSync(evidencePath, buildEvidenceTemplate(task), "utf-8", "\n");
    }

    const targetPath = fileKind === "spec" ? specPath : evidencePath;
    const normalizedInput = text.replace(/\r\n/g, "\n").trimEnd();
    let nextContent: string;
    if (append) {
      const current = fs.readFileSync(targetPath, "utf8").replace(/\r\n/g, "\n").trimEnd();
      nextContent = `${current}\n\n${normalizedInput}\n`;
    } else {
      nextContent = `${normalizedInput}\n`;
    }

    atomicWriteTextSync(targetPath, nextContent, "utf-8", "\n");
    const displayPath = toDisplayPath(ctx.cwd, targetPath);

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ task, file: fileKind, mode: append ? "append" : "replace", path: displayPath }, null, 2),
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `${append ? "Appended to" : "Updated"} ${displayPath}.`,
    };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown wm subcommand: "${sub}". Available: init, show, update, list`,
  };
}

// ============================================================
// 5. `gwh handoff` — ZCode 9-Section Structured Handoff Package
// ============================================================

function runGitReadOnly(cwd: string, gitArgs: string[]): string | null {
  try {
    const res = spawnSync("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}

function findRecentModifiedFiles(cwd: string, topN = 5): Array<{ path: string; mtimeIso: string }> {
  const absCwd = path.resolve(cwd);
  const found: Array<{ path: string; mtimeMs: number }> = [];

  function walk(dir: string, depth: number): void {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".harness") {
          // Skip runtime state churn; keep memory/working-memory
          continue;
        }
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(full);
          found.push({ path: toDisplayPath(absCwd, full), mtimeMs: st.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  }

  walk(absCwd, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, topN).map((f) => ({
    path: f.path,
    mtimeIso: new Date(f.mtimeMs).toISOString(),
  }));
}

function detectGitBranch(cwd: string): { isRepo: boolean; branch: string | null; unborn: boolean } {
  const inside = runGitReadOnly(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") {
    return { isRepo: false, branch: null, unborn: false };
  }
  const headBranch = runGitReadOnly(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (headBranch) {
    return { isRepo: true, branch: headBranch, unborn: false };
  }
  const symBranch = runGitReadOnly(cwd, ["symbolic-ref", "--short", "HEAD"]);
  return { isRepo: true, branch: symBranch || "HEAD", unborn: true };
}

const SECRET_REDACTION_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{24,}/gi,
  /((?:api[_-]?key|secret|password|passwd|access[_-]?token)\s*[:=]\s*["']?)[^\s"'`)\],;\n]{8,}/gi,
];

function redactSecrets(text: string): { redactedText: string; redactionCount: number } {
  let result = text;
  let redactionCount = 0;

  for (const pattern of SECRET_REDACTION_PATTERNS) {
    result = result.replace(pattern, (...matchArgs) => {
      redactionCount += 1;
      // Preserve prefix group if captured (e.g., "Bearer " or "api_key=")
      const maybePrefix = matchArgs[1];
      if (typeof maybePrefix === "string" && maybePrefix.length > 0 && matchArgs.length >= 4) {
        return `${maybePrefix}[REDACTED_SECRET]`;
      }
      return "[REDACTED_SECRET]";
    });
  }

  return { redactedText: result, redactionCount };
}

async function handleHandoff(args: string[], ctx: CliContext): Promise<CommandResult> {
  const noteFlag = extractFlagValue(args, "--note");
  const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: false });
  const customNote = (noteFlag ?? payload.raw ?? "").trim();

  // 1. Git context (handles unborn repos cleanly via --is-inside-work-tree + symbolic-ref)
  const gitInfo = detectGitBranch(ctx.cwd);
  const branch = gitInfo.isRepo
    ? `${gitInfo.branch ?? "HEAD"}${gitInfo.unborn ? " (unborn)" : ""}`
    : null;
  const gitStatus = gitInfo.isRepo ? runGitReadOnly(ctx.cwd, ["status", "--short"]) : null;
  const diffStat = gitInfo.isRepo
    ? runGitReadOnly(ctx.cwd, gitInfo.unborn ? ["diff", "--cached", "--stat"] : ["diff", "--stat"])
    : null;

  // 2. Top-5 most recently modified workspace files
  const recentFiles = findRecentModifiedFiles(ctx.cwd, 5);

  // 3. Open todos
  const todos = loadTodos(ctx.cwd);
  const inProgressTodos = todos.filter((t) => t.status === "in_progress");
  const pendingTodos = todos.filter((t) => t.status === "pending");
  const completedCount = todos.filter((t) => t.status === "completed").length;

  // 4. Active working-memory pointers
  const wmTasks = listWorkingMemoryTasks(ctx.cwd);
  const memIndexExists = fs.existsSync(getMemoryIndexPath(ctx.cwd));

  // 5. Recent command evidence, dirty files, background jobs, and last verify verdict
  const runHistory = loadRunHistory(ctx.cwd).slice(-10);
  const failingRuns = runHistory.filter((r) => r.isError);
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);
  const activeOrUnreadJobs = [...jobsSummary.running, ...jobsSummary.unreadCompleted];
  const lastVerify = loadVerifyLast(ctx.cwd);

  // 6. Suggested relevant Harness Skills
  const allSkills = discoverSkills(ctx.cwd, ctx.globalHome);
  const hintTokens = [
    ...inProgressTodos.map((t) => t.content),
    ...pendingTodos.slice(0, 3).map((t) => t.content),
    ...recentFiles.map((f) => path.basename(f.path)),
  ].join(" ");
  const suggested =
    hintTokens.trim().length > 0
      ? searchSkillsCatalog(hintTokens, allSkills, 5).map((h) => h.skill.name)
      : [];
  const defaultCore = ["using-harness", "verification-before-completion"].filter((name) =>
    allSkills.some((s) => s.name === name),
  );
  const suggestedSkills = [...new Set([...defaultCore, ...suggested])].slice(0, 6);

  const generatedAt = new Date().toISOString();
  const ts = formatTimestampCompact();
  const outPath = path.join(getStateDir(ctx.cwd), `handoff-${ts}.md`);
  const displayOutPath = toDisplayPath(ctx.cwd, outPath);

  const rawDocLines: string[] = [
    `# Session Handoff Package (${generatedAt})`,
    "",
    "Resume this task in a fresh Gemini Web **Task Mode** chat by running `gwh boot` first, then following the 9-section handoff below without re-asking settled questions.",
    "",
    "## Auto-Collected Workspace Snapshot",
    `- **Workspace**: \`${path.resolve(ctx.cwd).replace(/\\/g, "/")}\``,
    `- **Git Branch**: ${branch ?? "(not a git repository)"}`,
    `- **Git Status**: ${gitStatus ? `\n\`\`\`text\n${gitStatus.split("\n").slice(0, 25).join("\n")}\n\`\`\`` : "clean / n/a"}`,
    `- **Git Diff Stat**: ${diffStat ? `\n\`\`\`text\n${diffStat}\n\`\`\`` : "none"}`,
    `- **Top-5 Recently Modified Files**:`,
    ...(recentFiles.length > 0
      ? recentFiles.map((f) => `  - \`${f.path}\` (${f.mtimeIso})`)
      : ["  - (none detected)"]),
    `- **Unverified Dirty Files**: ${dirtyFiles.length > 0 ? dirtyFiles.map((f) => `\`${f}\``).join(", ") : "none"}`,
    `- **Last Verify Verdict**: ${
      lastVerify
        ? `**${lastVerify.verdict}** (reviewTier=\`${lastVerify.reviewTier}\`, ${lastVerify.checks.filter((c) => c.passed).length}/${lastVerify.checks.length} cmds passed, ${lastVerify.doneChecks.filter((d) => d.status === "passed").length}/${lastVerify.doneChecks.length} assertions passed, ${lastVerify.timestamp})${lastVerify.nextAction ? ` — Next: ${lastVerify.nextAction}` : ""}`
        : "(no verify run recorded yet)"
    }`,
    `- **Background Jobs (Running / Unread)**: ${
      activeOrUnreadJobs.length > 0
        ? activeOrUnreadJobs
            .slice(0, 6)
            .map((j) => `\`${j.id}\` [${j.status}${j.unreadCompleted ? ":unread" : ""}] \`${j.command.slice(0, 60)}\``)
            .join(", ")
        : "none"
    }`,
    `- **Working Memory Pointers**: ${
      wmTasks.length > 0
        ? wmTasks
            .slice(0, 5)
            .map((t) => `\`.harness/working-memory/${t.task}/{spec.md,evidence.md}\``)
            .join(", ")
        : "(none)"
    }`,
    `- **Long-Term Memory Index**: ${memIndexExists ? "`.harness/memory/MEMORY.md`" : "(not created)"}`,
    `- **Recent Command Evidence (${runHistory.length} latest)**:`,
    ...(runHistory.length > 0
      ? runHistory.map(
          (r) =>
            `  - [${r.isError ? "FAIL" : "OK"} exit=${r.exitCode}] \`${r.command}\` (${r.timestamp})`,
        )
      : ["  - (no recent `gwh run` history)"]),
    `- **Suggested Harness Skills**: ${suggestedSkills.length > 0 ? suggestedSkills.map((s) => `\`${s}\``).join(", ") : "(run `gwh skills list`)"}`,
    "",
    "---",
    "",
    "## 1. Primary Request and Intent",
    customNote || "- [Fill in / preserve user's primary goal and explicit acceptance criteria]",
    "",
    "## 2. Key Technical Concepts",
    "- [List key architectural decisions, constraints, runtimes, and contracts]",
    "",
    "## 3. Files and Code Sections",
    ...(recentFiles.length > 0
      ? recentFiles.map((f) => `- \`${f.path}\` — [summarize importance / changes made]`)
      : ["- [List key files inspected or modified]"]),
    ...(dirtyFiles.length > 0
      ? [`- Pending verification: ${dirtyFiles.map((f) => `\`${f}\``).join(", ")}`]
      : []),
    "",
    "## 4. Errors and Fixes",
    ...(failingRuns.length > 0
      ? failingRuns.map((r) => `- Failed command \`${r.command}\` (exit ${r.exitCode}) — [record root cause & fix]`)
      : ["- No recent command failures recorded in `run_history.json`."]),
    "",
    "## 5. Problem Solving",
    ...(wmTasks.length > 0
      ? wmTasks.slice(0, 3).map((t) => {
          const specPath = path.join(t.dir, "spec.md");
          const firstLine = fs.existsSync(specPath)
            ? stripMarkdownFrontmatter(fs.readFileSync(specPath, "utf8"))
                .split("\n")
                .find((l) => l.trim().length > 0 && !l.startsWith("#") && !l.startsWith(">"))
                ?.trim() ?? ""
            : "";
          return `- Active working memory \`${t.task}\` (\`.harness/working-memory/${t.task}/spec.md\`, \`evidence.md\`)${firstLine ? `: ${firstLine.slice(0, 120)}` : ""}`;
        })
      : ["- [Document solved problems and ongoing hypotheses; use `gwh wm init <task>` for complex tasks]"]),
    "",
    "## 6. All User Messages & Verbatim Constraints",
    "- [Preserve all user-role messages, scope limits, and security/style rules verbatim here — never attribute assistant text as user approval]",
    "",
    "## 7. Pending Tasks",
    ...(pendingTodos.length > 0
      ? pendingTodos.map((t) => `- [ ] ${t.content}${t.priority ? ` (${t.priority})` : ""}`)
      : ["- (no pending todos)"]),
    `- (Completed todos so far: ${completedCount})`,
    "",
    "## 8. Current Work",
    ...(inProgressTodos.length > 0
      ? inProgressTodos.map((t) => `- Active in_progress task: **${t.content}**`)
      : ["- No `in_progress` todo currently marked."]),
    `- Branch: \`${branch ?? "n/a"}\`; dirty unverified files: ${dirtyFiles.length}`,
    "",
    "## 9. Optional Next Step",
    "1. In the fresh Gemini Web **Task Mode** session, run `gwh boot` first.",
    ...(wmTasks.length > 0
      ? [`2. Inspect working memory: \`gwh wm show ${wmTasks[0].task}\`.`]
      : ["2. Check todos with `gwh todo read`."]),
    ...(dirtyFiles.length > 0
      ? ["3. Run `gwh verify` to verify modified files before claiming completion."]
      : ["3. Continue directly from the verbatim next-step quote below:"]),
    "- Verbatim resume anchor: \"[paste exact next action / quote from last turn]\"",
    "",
  ];

  const { redactedText, redactionCount } = redactSecrets(rawDocLines.join("\n"));
  const redactionBanner =
    redactionCount === 0
      ? "**Secret Redaction Check**: PASS (0 potential secret patterns detected)"
      : `**Secret Redaction Check**: REDACTED (${redactionCount} potential secret pattern(s) masked as \`[REDACTED_SECRET]\`)`;

  const finalDoc = `${redactedText}\n---\n${redactionBanner}\nSaved to: \`${displayOutPath}\`\n`;
  atomicWriteTextSync(outPath, finalDoc, "utf-8", "\n");

  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          path: displayOutPath,
          branch,
          recentFiles,
          openTodos: inProgressTodos.length + pendingTodos.length,
          dirtyFiles: dirtyFiles.length,
          runningJobs: jobsSummary.running.map((j) => ({ id: j.id, status: j.status, command: j.command })),
          unreadJobs: jobsSummary.unreadCompleted.map((j) => ({ id: j.id, status: j.status, command: j.command })),
          lastVerify: lastVerify
            ? { verdict: lastVerify.verdict, reviewTier: lastVerify.reviewTier, timestamp: lastVerify.timestamp, nextAction: lastVerify.nextAction ?? null }
            : null,
          workingMemoryTasks: wmTasks.map((t) => t.task),
          suggestedSkills,
          redactionCount,
          content: finalDoc,
        },
        null,
        2,
      ),
      suppressReminders: true,
    };
  }

  return {
    exitCode: EXIT_CODES.OK,
    stdout: finalDoc,
    suppressReminders: true,
  };
}

export const stateCommands: Record<string, CommandHandler> = {
  ctx: handleCtx,
  todo: handleTodo,
  memory: handleMemory,
  wm: handleWm,
  handoff: handleHandoff,
};
