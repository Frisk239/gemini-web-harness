// @ts-nocheck
/**
 * Multi-language brace- and indent-aware symbol extractor (25+ languages).
 *
 * Direct verbatim port from agy-fast (MIT License): dist/mcp-server.mjs
 * (c-like, brace-scanner, devops-schema, gdscript, go-rust, ts-js, markup-sfc,
 * python, sql, yaml, index).
 */

import path from "node:path";
import { sliceSafeChars } from "./budget.js";

export interface CodeSymbol {
  kind: string;
  name: string;
  startLine: number;
  endLine: number;
  depth: number;
  detail?: string;
}

export interface BraceScanState {
  inBlockComment: boolean;
  templateExprStack: number[];
  inBacktick: boolean;
  parenDepth?: number;
  rustRawHashes?: number;
}

export interface BraceScanResult {
  open: number;
  close: number;
  openParen: number;
  closeParen: number;
  openBracket: number;
  closeBracket: number;
  endsWithSemi: boolean;
  lastCodeChar: string;
  lastTopOpenIdx: number;
}

export type BraceLang = "js" | "c" | "go" | "rust" | "css" | "shell" | "json";

// src/tools/outliners/c-like.ts
function isSpaceCode(code) {
  return code === 32 || code === 9 || code === 13 || code === 10 || code === 12 || code === 11;
}
function isIdentPartCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95;
}
function isIdentLeadCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95;
}
var CPP_OP_CHARS = "+-*/%^&|~!=<>[]";
function isCppOpCharCode(code) {
  return CPP_OP_CHARS.includes(String.fromCharCode(code));
}
function createCLikeScanState() {
  return {
    inBlockComment: false,
    rawStringDelim: null,
    inVerbatimString: false,
    inPreprocessorCont: false
  };
}
function scanCLikeLine(line, state) {
  let code = "";
  const codeCols = [];
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  if (state.inPreprocessorCont) {
    const trimmedEnd = line.trimEnd();
    state.inPreprocessorCont = trimmedEnd.endsWith("\\");
    return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: true };
  }
  if (!state.inBlockComment && state.rawStringDelim === null && !state.inVerbatimString) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) {
      state.inPreprocessorCont = line.trimEnd().endsWith("\\");
      return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: true };
    }
  }
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        code += " ";
        codeCols.push(i);
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (state.rawStringDelim !== null) {
      const closeSeq = `)${state.rawStringDelim}"`;
      if (ch === ")" && line.startsWith(closeSeq, i)) {
        state.rawStringDelim = null;
        code += '""';
        codeCols.push(i, i);
        i += closeSeq.length;
      } else {
        i++;
      }
      continue;
    }
    if (state.inVerbatimString) {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        state.inVerbatimString = false;
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") break;
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      code += " ";
      codeCols.push(i);
      i += 2;
      continue;
    }
    if (ch === "R" && next === '"' && (i === 0 || !/\w/.test(line[i - 1]))) {
      const parenPos = line.indexOf("(", i + 2);
      if (parenPos >= 0 && parenPos - (i + 2) <= 16 && /^[A-Za-z0-9_]{0,16}$/.test(line.slice(i + 2, parenPos))) {
        state.rawStringDelim = line.slice(i + 2, parenPos);
        code += '""';
        codeCols.push(i, i);
        i = parenPos + 1;
        continue;
      }
    }
    if (ch === "@" && next === '"' || ch === "$" && next === "@" && line[i + 2] === '"' || ch === "@" && next === "$" && line[i + 2] === '"') {
      state.inVerbatimString = true;
      code += '""';
      codeCols.push(i, i);
      i += ch === "@" && next === '"' ? 2 : 3;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      code += "''";
      codeCols.push(i, i);
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      code += '""';
      codeCols.push(i, i);
      i++;
      continue;
    }
    code += ch;
    codeCols.push(i);
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    i++;
  }
  return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: false };
}
function findCLikeBlockEnd(lines, startIdx, startFromLineIdx = startIdx, startFromCol = 0) {
  const state = createCLikeScanState();
  let braceDepth = 0;
  let parenDepth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startFromLineIdx; i < maxScan; i++) {
    const rawLine = i === startFromLineIdx ? lines[i].slice(startFromCol) : lines[i];
    const scan = scanCLikeLine(rawLine, state);
    if (scan.isPreprocessor) continue;
    if (scan.openBrace > 0) seenOpen = true;
    braceDepth += scan.openBrace - scan.closeBrace;
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (seenOpen && braceDepth <= 0) {
      return { endLine: i + 1, hasBrace: true, closeLineCode: scan.code };
    }
    if (!seenOpen && braceDepth < 0) {
      return { endLine: Math.max(startIdx + 1, i), hasBrace: false, closeLineCode: "" };
    }
    if (!seenOpen && parenDepth === 0 && scan.code.trimEnd().endsWith(";")) {
      return { endLine: i + 1, hasBrace: false, closeLineCode: scan.code };
    }
    if (!seenOpen && i > startIdx + 40) {
      return { endLine: startIdx + 1, hasBrace: false, closeLineCode: "" };
    }
  }
  return {
    endLine: seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1,
    hasBrace: seenOpen,
    closeLineCode: ""
  };
}
function findCLikeCallableBodyEnd(lines, startIdx, openParenColOnScanCode, firstLineScan, allowCxxInitList) {
  const state = createCLikeScanState();
  let parenDepth = 0;
  let closedParams = false;
  let inInitList = false;
  let initBraceDepth = 0;
  let sawFatArrow = false;
  const maxHeaderLine = Math.min(lines.length, startIdx + 16);
  for (let i = startIdx; i < maxHeaderLine; i++) {
    const scan = i === startIdx ? firstLineScan : scanCLikeLine(lines[i], state);
    if (i > startIdx && scan.isPreprocessor) continue;
    const code = scan.code;
    const codeCols = scan.codeCols;
    const startCol = i === startIdx ? openParenColOnScanCode : 0;
    for (let c = startCol; c < code.length; c++) {
      const ch = code[c];
      const next = code[c + 1];
      if (!closedParams) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") {
          parenDepth--;
          if (parenDepth <= 0) {
            closedParams = true;
            parenDepth = 0;
          }
        }
        continue;
      }
      if (sawFatArrow) {
        if (ch === "{") {
          return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
        }
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === ";" && parenDepth === 0) return i + 1;
        else if (ch === "}" && parenDepth === 0) return null;
        continue;
      }
      if (ch === "=" && next === ">") {
        sawFatArrow = true;
        c++;
        continue;
      }
      if (allowCxxInitList && ch === ":" && next !== ":" && !inInitList) {
        inInitList = true;
        continue;
      }
      if (inInitList) {
        if (ch === "(") {
          parenDepth++;
          continue;
        }
        if (ch === ")") {
          parenDepth = Math.max(0, parenDepth - 1);
          continue;
        }
        if (ch === "{") {
          let prevIdx = c - 1;
          while (prevIdx >= startCol && isSpaceCode(code.charCodeAt(prevIdx))) prevIdx--;
          const prevCh = prevIdx >= startCol ? code[prevIdx] : "";
          if (initBraceDepth > 0 || /[\w>]/.test(prevCh)) {
            initBraceDepth++;
            continue;
          }
          return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
        }
        if (ch === "}" && initBraceDepth > 0) {
          initBraceDepth--;
          continue;
        }
        if ((ch === ";" || ch === "}") && parenDepth === 0 && initBraceDepth === 0) {
          return null;
        }
        continue;
      }
      if (ch === ";" || ch === "}") {
        return null;
      }
      if (ch === "{") {
        return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
      }
    }
  }
  return null;
}
var CLIKE_EXCLUDED_NAMES = new Set(
  "if for while switch catch else do try lock using fixed checked unchecked unsafe foreach when return sizeof alignof decltype typeof nameof static_assert assert new delete throw typedef case requires noexcept".split(
    " "
  )
);
var CLIKE_MODIFIERS = new Set(
  "public private protected internal file static final abstract sealed override virtual inline __inline __forceinline constexpr consteval constinit explicit extern async synchronized native unsafe readonly new partial friend open suspend mutating".split(
    " "
  )
);
function stripLeadingCLikeAttributes(code) {
  let pos = 0;
  const len = code.length;
  while (pos < len) {
    while (pos < len && isSpaceCode(code.charCodeAt(pos))) pos++;
    if (pos >= len) break;
    const ch = code[pos];
    if (ch === "[") {
      let depth = 0;
      let closed = false;
      let k = pos;
      for (; k < len; k++) {
        const c = code[k];
        if (c === "[") depth++;
        else if (c === "]") {
          depth--;
          if (depth === 0) {
            pos = k + 1;
            closed = true;
            break;
          }
        }
      }
      if (!closed) {
        return { rest: "", offset: len };
      }
      continue;
    }
    if (ch === "@") {
      let k = pos + 1;
      if (k >= len || !isIdentLeadCode(code.charCodeAt(k))) break;
      while (k < len && (isIdentPartCode(code.charCodeAt(k)) || code[k] === "." || code[k] === ":")) {
        k++;
      }
      let nextPos = k;
      while (nextPos < len && isSpaceCode(code.charCodeAt(nextPos))) nextPos++;
      if (nextPos < len && code[nextPos] === "(") {
        let pDepth = 0;
        let closed = false;
        for (let m = nextPos; m < len; m++) {
          if (code[m] === "(") pDepth++;
          else if (code[m] === ")") {
            pDepth--;
            if (pDepth === 0) {
              k = m + 1;
              closed = true;
              break;
            }
          }
        }
        if (!closed) {
          return { rest: "", offset: len };
        }
      }
      pos = k;
      continue;
    }
    break;
  }
  return { rest: code.slice(pos), offset: pos };
}
function stripInlineTemplatePrefix(code) {
  const m = /^\s*template\s*</.exec(code);
  if (!m) return { rest: code, offset: 0, stripped: false };
  let angle = 0;
  let paren = 0;
  for (let i = m[0].length - 1; i < code.length; i++) {
    const ch = code[i];
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "<" && paren === 0) angle++;
    else if (ch === ">" && paren === 0) {
      angle--;
      if (angle === 0) {
        return { rest: code.slice(i + 1), offset: i + 1, stripped: true };
      }
    }
  }
  return { rest: "", offset: code.length, stripped: true };
}
function skipTrailingBalancedAngleBackward(code, endIdx, maxSpan = 512) {
  let p = endIdx - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0 || code.charCodeAt(p) !== 62) return p + 1;
  const minP = Math.max(0, p - maxSpan);
  let d = 0;
  for (let k = p; k >= minP; k--) {
    const cc = code.charCodeAt(k);
    if (cc === 62) d++;
    else if (cc === 60) {
      d--;
      if (d === 0) {
        let q = k - 1;
        while (q >= 0 && isSpaceCode(code.charCodeAt(q))) q--;
        return q + 1;
      }
    }
  }
  return p + 1;
}
function matchCppOperatorBackward(code, endIdx) {
  let p = endIdx - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0) return null;
  let opEnd = p + 1;
  let opStart = -1;
  if (code[p] === ")" && p > 0 && code[p - 1] === "(" || code[p] === "]" && p > 0 && code[p - 1] === "[") {
    opStart = p - 1;
  } else if (isCppOpCharCode(code.charCodeAt(p))) {
    const minOp = Math.max(0, p - 4);
    let q = p;
    while (q >= minOp && isCppOpCharCode(code.charCodeAt(q))) q--;
    opStart = q + 1;
  } else {
    return null;
  }
  let kwEnd = opStart - 1;
  while (kwEnd >= 0 && isSpaceCode(code.charCodeAt(kwEnd))) kwEnd--;
  const kwStart = kwEnd - 7;
  if (kwStart < 0) return null;
  if (code.slice(kwStart, kwEnd + 1) !== "operator") return null;
  if (kwStart > 0 && isIdentPartCode(code.charCodeAt(kwStart - 1))) return null;
  if (kwStart > 0 && !isSpaceCode(code.charCodeAt(kwStart - 1))) return null;
  return {
    name: `operator${code.slice(opStart, opEnd)}`,
    nameStart: kwStart
  };
}
function isCallableNameBeforeParen(code, parenIdx) {
  const afterAngleEnd = skipTrailingBalancedAngleBackward(code, parenIdx, 512);
  let p = afterAngleEnd - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0) return false;
  if (matchCppOperatorBackward(code, p + 1) !== null) {
    return true;
  }
  if (!isIdentPartCode(code.charCodeAt(p))) return false;
  const identEnd = p + 1;
  while (p >= 0 && isIdentPartCode(code.charCodeAt(p))) p--;
  if (p >= 0 && code.charCodeAt(p) === 126) p--;
  const identStart = p + 1;
  const lead = code.charCodeAt(identStart);
  if (!isIdentLeadCode(lead) && lead !== 126) return false;
  const word = code.slice(identStart, identEnd);
  if (word === "operator") {
    if (code[parenIdx + 1] === ")") return false;
    return false;
  }
  return !CLIKE_MODIFIERS.has(word);
}
function matchCLikeCallableHeader(code, inTypeScope, currentTypeName) {
  const trimmed = code.trimStart();
  if (!trimmed || trimmed.startsWith("}") || trimmed.startsWith(";") || trimmed.startsWith(":")) {
    return null;
  }
  let angle = 0;
  let paren = 0;
  let candParenCol = -1;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "<" && paren === 0) angle++;
    else if (ch === ">" && paren === 0 && angle > 0) angle--;
    else if (ch === "(") {
      if (paren === 0 && angle === 0 && isCallableNameBeforeParen(code, i)) {
        candParenCol = i;
        break;
      }
      paren++;
    } else if (ch === ")") {
      paren = Math.max(0, paren - 1);
    }
  }
  if (candParenCol < 0) return null;
  let headEnd = skipTrailingBalancedAngleBackward(code, candParenCol, 512);
  while (headEnd > 0 && isSpaceCode(code.charCodeAt(headEnd - 1))) headEnd--;
  if (headEnd <= 0) return null;
  let rawName = "";
  let nameStart = -1;
  const opBack = matchCppOperatorBackward(code, headEnd);
  if (opBack) {
    rawName = opBack.name;
    nameStart = opBack.nameStart;
  } else {
    let p = headEnd - 1;
    if (!isIdentPartCode(code.charCodeAt(p))) return null;
    while (p >= 0 && isIdentPartCode(code.charCodeAt(p))) p--;
    if (p >= 0 && code.charCodeAt(p) === 126) p--;
    let segStart = p + 1;
    const firstLead = code.charCodeAt(segStart);
    if (!isIdentLeadCode(firstLead) && firstLead !== 126) return null;
    if (firstLead === 126 && (segStart + 1 >= headEnd || !isIdentLeadCode(code.charCodeAt(segStart + 1)))) {
      return null;
    }
    const qualSegments = [code.slice(segStart, headEnd)];
    while (segStart >= 2 && code[segStart - 1] === ":" && code[segStart - 2] === ":") {
      let qEnd = segStart - 2;
      qEnd = skipTrailingBalancedAngleBackward(code, qEnd, 512);
      let q = qEnd - 1;
      if (q < 0 || !isIdentPartCode(code.charCodeAt(q))) break;
      while (q >= 0 && isIdentPartCode(code.charCodeAt(q))) q--;
      const qStart = q + 1;
      if (!isIdentLeadCode(code.charCodeAt(qStart))) break;
      qualSegments.push(code.slice(qStart, qEnd));
      segStart = qStart;
    }
    qualSegments.reverse();
    rawName = qualSegments.join("::");
    nameStart = segStart;
  }
  const parts = rawName.split("::");
  const shortName = parts[parts.length - 1].replace(/^~/, "");
  if (CLIKE_EXCLUDED_NAMES.has(rawName) || CLIKE_EXCLUDED_NAMES.has(shortName)) {
    return null;
  }
  let rem = code.slice(0, nameStart).trim();
  while (rem) {
    const strippedAttr = stripLeadingCLikeAttributes(rem);
    if (strippedAttr.offset > 0) {
      rem = strippedAttr.rest.trimStart();
      continue;
    }
    const modMatch = /^([A-Za-z_]\w*)\b\s*(?:"C"\s*)?/.exec(rem);
    if (modMatch && modMatch[1] && CLIKE_MODIFIERS.has(modMatch[1])) {
      rem = rem.slice(modMatch[0].length).trimStart();
      continue;
    }
    break;
  }
  const isDestructor = rawName.startsWith("~") || rawName.includes("::~");
  const isQualifiedCtor = !isDestructor && parts.length >= 2 && parts[parts.length - 1] === parts[parts.length - 2];
  const isInClassCtor = !isDestructor && inTypeScope && currentTypeName !== null && rawName === currentTypeName;
  if (rem.length === 0) {
    if (!isDestructor && !isQualifiedCtor && !isInClassCtor) {
      return null;
    }
  } else {
    if (/[=;{}]|&&|\|\|/.test(rem)) return null;
    if (!/[A-Za-z_)]/.test(rem)) return null;
    if (CLIKE_EXCLUDED_NAMES.has(rem)) return null;
  }
  return {
    name: rawName,
    openParenCol: candParenCol,
    isConstructor: rem.length === 0 && (isQualifiedCtor || isInClassCtor)
  };
}
var KW_FUNC_PREFIX_RE = /^\s*(?:(?:public|private|protected|internal|fileprivate|open|static|final|override|virtual|inline|noinline|crossinline|tailrec|operator|infix|external|actual|expect|abstract|async|suspend|mutating|nonmutating|nonisolated)\s+)*(?:fun|func)\s+/;
function matchCLikeKwFuncHeader(code) {
  const m = KW_FUNC_PREFIX_RE.exec(code);
  if (!m) return null;
  let pos = m[0].length;
  const len = code.length;
  if (pos < len && code[pos] === "<") {
    let angle = 0;
    const maxEnd = Math.min(len, pos + 512);
    let closed = false;
    for (let k = pos; k < maxEnd; k++) {
      if (code[k] === "<") angle++;
      else if (code[k] === ">") {
        angle--;
        if (angle === 0) {
          pos = k + 1;
          closed = true;
          break;
        }
      }
    }
    if (!closed) return null;
    while (pos < len && isSpaceCode(code.charCodeAt(pos))) pos++;
  }
  if (pos >= len || !isIdentLeadCode(code.charCodeAt(pos))) return null;
  const firstStart = pos;
  while (pos < len && isIdentPartCode(code.charCodeAt(pos))) pos++;
  let name = code.slice(firstStart, pos);
  let probe = pos;
  if (probe < len && code[probe] === "<") {
    let angle = 0;
    const maxEnd = Math.min(len, probe + 256);
    for (let k = probe; k < maxEnd; k++) {
      if (code[k] === "<") angle++;
      else if (code[k] === ">") {
        angle--;
        if (angle === 0) {
          probe = k + 1;
          break;
        }
      }
    }
  }
  if (probe < len && code[probe] === "?" && code[probe + 1] === ".") probe++;
  if (probe < len && code[probe] === ".") {
    const extStart = probe + 1;
    if (extStart < len && isIdentLeadCode(code.charCodeAt(extStart))) {
      let extEnd = extStart;
      while (extEnd < len && isIdentPartCode(code.charCodeAt(extEnd))) extEnd++;
      name = `${name}.${code.slice(extStart, extEnd)}`;
      pos = extEnd;
    }
  }
  return { name, afterNameCol: pos };
}
function findCLikeKwFuncEnd(lines, startIdx, afterNameColInScanCode, firstLineScan, enclosingEndLine) {
  const state = createCLikeScanState();
  let seenParen = false;
  let parenDepth = 0;
  let angleDepth = 0;
  let lastSigLine = startIdx + 1;
  let prevLineContinuesSig = false;
  const limit = Math.min(
    lines.length,
    enclosingEndLine ?? lines.length,
    startIdx + 20
  );
  for (let i = startIdx; i < limit; i++) {
    const scan = i === startIdx ? firstLineScan : scanCLikeLine(lines[i], state);
    if (i > startIdx && scan.isPreprocessor) continue;
    const code = scan.code;
    const codeCols = scan.codeCols;
    const startCol = i === startIdx ? afterNameColInScanCode : 0;
    if (i > startIdx) {
      const trimmed = code.trim();
      if (!trimmed) continue;
      if (seenParen && parenDepth === 0) {
        if (trimmed.startsWith("}")) {
          return { endLine: lastSigLine, hasBrace: false };
        }
        const isSigContinuation = prevLineContinuesSig || trimmed.startsWith("{") || trimmed.startsWith("->") || trimmed.startsWith(":") || trimmed.startsWith("=") || /^(?:where|throws|rethrows|async)\b/.test(trimmed);
        if (!isSigContinuation) {
          return { endLine: lastSigLine, hasBrace: false };
        }
      }
    }
    let lastNonWs = "";
    for (let c = startCol; c < code.length; c++) {
      const ch = code[c];
      const next = code[c + 1];
      if (!seenParen) {
        if (ch === "<") {
          angleDepth++;
          continue;
        }
        if (ch === ">" && angleDepth > 0) {
          angleDepth--;
          continue;
        }
        if (angleDepth === 0 && ch === "(") {
          seenParen = true;
          parenDepth = 1;
          lastSigLine = i + 1;
          lastNonWs = "(";
          continue;
        }
        if (angleDepth === 0 && ch === "{") {
          const blk = findCLikeBlockEnd(lines, startIdx, i, codeCols[c]);
          return { endLine: blk.endLine, hasBrace: blk.hasBrace };
        }
        if (angleDepth === 0 && ch === "}") {
          return { endLine: lastSigLine, hasBrace: false };
        }
        if (angleDepth === 0 && ch === ";") {
          return { endLine: i + 1, hasBrace: false };
        }
        continue;
      }
      if (parenDepth > 0) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth--;
        lastSigLine = i + 1;
        if (!isSpaceCode(code.charCodeAt(c))) lastNonWs = ch;
        continue;
      }
      if (ch === "{") {
        const blk = findCLikeBlockEnd(lines, startIdx, i, codeCols[c]);
        return { endLine: blk.endLine, hasBrace: blk.hasBrace };
      }
      if (ch === "}") {
        return { endLine: lastSigLine, hasBrace: false };
      }
      if (ch === ";") {
        return { endLine: i + 1, hasBrace: false };
      }
      if (ch === "=" && next !== "=" && next !== ">" && (c === startCol || !/[!=<>]/.test(code[c - 1]))) {
        return { endLine: i + 1, hasBrace: false };
      }
      if (!isSpaceCode(code.charCodeAt(c))) {
        lastSigLine = i + 1;
        lastNonWs = ch;
      }
    }
    const trimmedLine = code.slice(startCol).trimEnd();
    prevLineContinuesSig = lastNonWs === ":" || lastNonWs === "," || trimmedLine.endsWith("->") || /\bwhere$/.test(trimmedLine);
  }
  return { endLine: lastSigLine, hasBrace: false };
}
function extractCLikeSymbols(lines, dialect = "c-cpp") {
  const symbols = [];
  const state = createCLikeScanState();
  const namespaceRe = /^\s*(?:inline\s+)?namespace\s+([A-Za-z_][\w:.]*)\s*(\{|;|$)/;
  const typedefBlockRe = /^\s*typedef\s+(struct|enum|union)(?:\s+([A-Za-z_]\w*))?\s*\{/;
  const typeRe = /^\s*(?:(?:public|private|protected|internal|file|fileprivate|static|final|abstract|sealed|data|open|export|partial|readonly|unsafe|ref|actor)\s+)*(?:(record)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)|(enum)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)|(class|interface|struct|protocol)\s+([A-Za-z_]\w*))/;
  const bareForwardDeclRe = /^\s*(?:class|struct)\s+[A-Za-z_]\w*\s*;/;
  const activeContainers = [];
  let bodyEndLine = -1;
  let pendingTemplateStartLine = null;
  let templateAngleDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1;
    while (activeContainers.length > 0 && ln > activeContainers[activeContainers.length - 1].endLine) {
      activeContainers.pop();
    }
    const wasInSpecial = state.inBlockComment || state.rawStringDelim !== null || state.inVerbatimString || state.inPreprocessorCont;
    const scan = scanCLikeLine(lines[i], state);
    if (wasInSpecial || scan.isPreprocessor) continue;
    const rawCode = scan.code;
    const trimmed = rawCode.trim();
    if (!trimmed) continue;
    if (templateAngleDepth > 0) {
      for (let c = 0; c < rawCode.length; c++) {
        if (rawCode[c] === "<") templateAngleDepth++;
        else if (rawCode[c] === ">") {
          templateAngleDepth--;
          if (templateAngleDepth === 0) {
            const after = rawCode.slice(c + 1).trim();
            if (!after) break;
          }
        }
      }
      if (templateAngleDepth > 0 || trimmed.endsWith(">")) continue;
    }
    if (ln <= bodyEndLine) continue;
    if (activeContainers.length > 0 && ln === activeContainers[activeContainers.length - 1].endLine && trimmed.startsWith("}")) {
      continue;
    }
    let code = rawCode;
    let codeOffset = 0;
    let consumedPrefixOnly = false;
    for (let pass = 0; pass < 4; pass++) {
      const attr = stripLeadingCLikeAttributes(code);
      if (attr.offset > 0) {
        code = attr.rest;
        codeOffset += attr.offset;
        if (!code.trim()) {
          consumedPrefixOnly = true;
          break;
        }
      }
      if (/^\s*template\s*</.test(code)) {
        const tpl = stripInlineTemplatePrefix(code);
        if (pendingTemplateStartLine === null) {
          pendingTemplateStartLine = ln;
        }
        if (!tpl.rest.trim()) {
          if (tpl.rest === "" && !code.includes(">")) {
            let d = 0;
            for (const ch of code) {
              if (ch === "<") d++;
              else if (ch === ">") d = Math.max(0, d - 1);
            }
            templateAngleDepth = d;
          }
          consumedPrefixOnly = true;
          break;
        }
        code = tpl.rest;
        codeOffset += tpl.offset;
        continue;
      }
      break;
    }
    if (consumedPrefixOnly || !code.trim()) continue;
    const symStartLine = pendingTemplateStartLine ?? ln;
    const curDepth = Math.min(2, activeContainers.length);
    const inTypeScope = activeContainers.some((c) => c.kind === "type");
    const currentTypeName = [...activeContainers].reverse().find((c) => c.kind === "type")?.name ?? null;
    const enclosingEndLine = activeContainers.length > 0 ? activeContainers[activeContainers.length - 1].endLine : null;
    const nm = namespaceRe.exec(code);
    if (nm && nm[1]) {
      pendingTemplateStartLine = null;
      const normalizedNs = nm[1];
      if (nm[2] === ";") {
        symbols.push({
          kind: "namespace",
          name: normalizedNs,
          startLine: symStartLine,
          endLine: ln,
          depth: curDepth
        });
      } else {
        const blk = findCLikeBlockEnd(lines, i);
        symbols.push({
          kind: "namespace",
          name: normalizedNs,
          startLine: symStartLine,
          endLine: blk.endLine,
          depth: curDepth
        });
        if (blk.hasBrace && blk.endLine > ln) {
          activeContainers.push({
            kind: "namespace",
            name: normalizedNs,
            endLine: blk.endLine
          });
        }
      }
      continue;
    }
    const tdm = typedefBlockRe.exec(code);
    if (tdm && tdm[1]) {
      pendingTemplateStartLine = null;
      const blk = findCLikeBlockEnd(lines, i);
      const aliasMatch = /\}\s*([A-Za-z_]\w*)\s*;/.exec(blk.closeLineCode);
      const tdName = aliasMatch?.[1] || tdm[2];
      if (tdName) {
        symbols.push({
          kind: tdm[1],
          name: tdName,
          startLine: symStartLine,
          endLine: blk.endLine,
          depth: curDepth
        });
      }
      continue;
    }
    if (bareForwardDeclRe.test(code)) {
      pendingTemplateStartLine = null;
      continue;
    }
    const tm = typeRe.exec(code);
    const typeKind = tm?.[1] || tm?.[3] || tm?.[5];
    const typeName = tm?.[2] || tm?.[4] || tm?.[6];
    if (typeKind && typeName) {
      pendingTemplateStartLine = null;
      const blk = findCLikeBlockEnd(lines, i);
      symbols.push({
        kind: typeKind,
        name: typeName,
        startLine: symStartLine,
        endLine: blk.endLine,
        depth: curDepth
      });
      if (blk.hasBrace && blk.endLine > ln && typeKind !== "enum") {
        activeContainers.push({
          kind: "type",
          name: typeName,
          endLine: blk.endLine
        });
      }
      continue;
    }
    const kwFunc = matchCLikeKwFuncHeader(code);
    if (kwFunc) {
      pendingTemplateStartLine = null;
      const blk = findCLikeKwFuncEnd(
        lines,
        i,
        codeOffset + kwFunc.afterNameCol,
        scan,
        enclosingEndLine
      );
      symbols.push({
        kind: inTypeScope ? "method" : "function",
        name: kwFunc.name,
        startLine: symStartLine,
        endLine: blk.endLine,
        depth: curDepth
      });
      if (blk.hasBrace && blk.endLine > ln) {
        bodyEndLine = blk.endLine;
      }
      continue;
    }
    const cm = matchCLikeCallableHeader(code, inTypeScope, currentTypeName);
    if (cm) {
      const allowCxxInitList = dialect === "c-cpp" && cm.isConstructor;
      const endLine = findCLikeCallableBodyEnd(
        lines,
        i,
        codeOffset + cm.openParenCol,
        scan,
        allowCxxInitList
      );
      if (endLine !== null) {
        pendingTemplateStartLine = null;
        const isMethod = inTypeScope || cm.name.includes("::");
        symbols.push({
          kind: isMethod ? "method" : "function",
          name: cm.name,
          startLine: symStartLine,
          endLine,
          depth: curDepth
        });
        bodyEndLine = Math.max(bodyEndLine, endLine);
        continue;
      }
    }
    pendingTemplateStartLine = null;
  }
  return symbols;
}

// src/tools/outliners/brace-scanner.ts
function createLineRegexCache(lineEnd) {
  return {
    failedClasses: [],
    cursor: 0,
    noCloseOutFrom: lineEnd
  };
}
function isWsCode(c) {
  return c === 32 || c === 9 || c === 13 || c === 10 || c === 12 || c === 11 || c === 160;
}
function isIdentCode(c) {
  return c >= 65 && c <= 90 || // A-Z
  c >= 97 && c <= 122 || // a-z
  c >= 48 && c <= 57 || // 0-9
  c === 95 || // _
  c === 36;
}
function isRegexStartContext(line, slashIdx, lineStart = 0) {
  let j = slashIdx - 1;
  while (j >= lineStart && isWsCode(line.charCodeAt(j))) j--;
  if (j < lineStart) return true;
  const prev = line[j];
  if (prev === "!") {
    let b = j - 1;
    while (b >= lineStart && isWsCode(line.charCodeAt(b))) b--;
    if (b >= lineStart) {
      const bc = line.charCodeAt(b);
      if (isIdentCode(bc) || bc === 41 || bc === 93 || bc === 39 || bc === 96 || bc === 34) {
        return false;
      }
    }
    return true;
  }
  if ((prev === "+" || prev === "-") && j > lineStart && line[j - 1] === prev) {
    let b = j - 2;
    while (b >= lineStart && isWsCode(line.charCodeAt(b))) b--;
    if (b >= lineStart) {
      const bc = line.charCodeAt(b);
      if (isIdentCode(bc) || bc === 41 || bc === 93) return false;
    }
  }
  if ("=(,:![&|?{};~+-*%^<>".includes(prev)) return true;
  let k = j;
  while (k >= lineStart && isIdentCode(line.charCodeAt(k))) k--;
  const wordLen = j - k;
  if (wordLen < 2 || wordLen > 6) return false;
  const word = line.slice(k + 1, j + 1);
  return word === "return" || word === "case" || word === "throw" || word === "in" || word === "of" || word === "typeof" || word === "void" || word === "delete" || word === "new";
}
function findClosingRegexSlashOnLine(text, openSlashIdx, lineEnd, cache) {
  if (cache && openSlashIdx + 1 >= cache.noCloseOutFrom) {
    return -1;
  }
  let enclosingFailEnd = -1;
  if (cache && cache.failedClasses.length > 0) {
    while (cache.cursor < cache.failedClasses.length && cache.failedClasses[cache.cursor + 1] <= openSlashIdx) {
      cache.cursor += 2;
    }
    if (cache.cursor < cache.failedClasses.length && openSlashIdx >= cache.failedClasses[cache.cursor] && openSlashIdx < cache.failedClasses[cache.cursor + 1]) {
      enclosingFailEnd = cache.failedClasses[cache.cursor + 1];
    }
  }
  let escaped = false;
  let inClass = false;
  let classStart = -1;
  let localClasses = null;
  for (let i = openSlashIdx + 1; i < lineEnd; i++) {
    if (enclosingFailEnd >= 0 && !inClass && i >= enclosingFailEnd) {
      return -1;
    }
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (ch === "]") {
        inClass = false;
        if (cache && enclosingFailEnd < 0) {
          if (!localClasses) localClasses = [];
          localClasses.push(classStart, i);
        }
      }
      continue;
    }
    if (ch === "[") {
      if (enclosingFailEnd >= 0) {
        return -1;
      }
      inClass = true;
      classStart = i;
      continue;
    }
    if (ch === "/") {
      return i;
    }
  }
  if (cache && enclosingFailEnd < 0) {
    if (inClass) {
      if (!localClasses) localClasses = [];
      localClasses.push(classStart, lineEnd);
    }
    if (localClasses && localClasses.length > 0) {
      for (let k = 0; k < localClasses.length; k++) {
        cache.failedClasses.push(localClasses[k]);
      }
    } else if (openSlashIdx + 1 < cache.noCloseOutFrom) {
      cache.noCloseOutFrom = openSlashIdx + 1;
    }
  }
  return -1;
}
function isJsxSelfClosingSlash(line, slashIdx, lineStart = 0) {
  if (line[slashIdx + 1] !== ">") return false;
  let j = slashIdx - 1;
  while (j >= lineStart && /\s/.test(line[j])) j--;
  if (j >= lineStart && line[j] !== "}") return false;
  return line[slashIdx + 2] !== "/";
}
export function scanBracesOnLine(line: string, state: BraceScanState, lang: BraceLang, ignoreBracesInParensBeforeOpen = false, alreadySeenOpen = false): BraceScanResult {
  let open = 0;
  let close = 0;
  let openParen = 0;
  let closeParen = 0;
  let openBracket = 0;
  let closeBracket = 0;
  let parenDepth = state.parenDepth ?? 0;
  let seenOpen = alreadySeenOpen;
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  let lastCodeChar = "";
  let lastTopOpenIdx = -1;
  let regexCache;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i++;
      }
      continue;
    }
    if (lang === "rust" && (state.rustRawHashes ?? -1) >= 0) {
      if (ch === '"') {
        const needed = state.rustRawHashes;
        let matchedHashes = true;
        for (let h = 0; h < needed; h++) {
          if (line[i + 1 + h] !== "#") {
            matchedHashes = false;
            break;
          }
        }
        if (matchedHashes) {
          state.rustRawHashes = -1;
          i += needed;
          lastCodeChar = '"';
        }
      }
      continue;
    }
    if (escape) {
      escape = false;
      continue;
    }
    if (state.inBacktick) {
      if (ch === "\\" && lang !== "go") {
        escape = true;
      } else if (ch === "`") {
        state.inBacktick = false;
        lastCodeChar = "`";
      } else if (lang === "js" && ch === "$" && next === "{") {
        state.inBacktick = false;
        state.templateExprStack.push(0);
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") escape = true;
      else if (ch === "'") {
        inSingle = false;
        lastCodeChar = "'";
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escape = true;
      else if (ch === '"') {
        inDouble = false;
        lastCodeChar = '"';
      }
      continue;
    }
    if (lang === "shell" && ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break;
    }
    if ((lang === "js" || lang === "c" || lang === "go" || lang === "rust") && ch === "/" && next === "/") break;
    if (lang === "css" && ch === "/" && next === "/" && (i === 0 || /[\s;{}]/.test(line[i - 1]))) break;
    if ((lang === "js" || lang === "c" || lang === "go" || lang === "rust" || lang === "css") && ch === "/" && next === "*") {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (lang === "js" && ch === "/" && next !== "/" && next !== "*" && line[i - 1] !== "<" && !isJsxSelfClosingSlash(line, i) && isRegexStartContext(line, i)) {
      if (!regexCache) regexCache = createLineRegexCache(line.length);
      const closeSlash = findClosingRegexSlashOnLine(line, i, line.length, regexCache);
      if (closeSlash >= 0) {
        i = closeSlash;
        lastCodeChar = "/";
        continue;
      }
    }
    if (lang === "rust" && (ch === "r" || (ch === "b" || ch === "c") && next === "r") && (i === 0 || !/[\w']/.test(line[i - 1]))) {
      const rIdx = ch === "r" ? i : i + 1;
      let hashEnd = rIdx + 1;
      while (hashEnd < line.length && line[hashEnd] === "#") hashEnd++;
      if (line[hashEnd] === '"') {
        state.rustRawHashes = hashEnd - (rIdx + 1);
        i = hashEnd;
        continue;
      }
    }
    if (ch === "'" && lang !== "json") {
      if (lang === "rust") {
        if (next === "\\" || line[i + 2] === "'") {
          inSingle = true;
        }
        continue;
      }
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`" && (lang === "js" || lang === "c" || lang === "go")) {
      state.inBacktick = true;
      continue;
    }
    if (ch === "{") {
      if (state.templateExprStack.length > 0) {
        state.templateExprStack[state.templateExprStack.length - 1] += 1;
      } else if (!(ignoreBracesInParensBeforeOpen && !seenOpen && parenDepth > 0)) {
        if (open === close && parenDepth === 0) lastTopOpenIdx = i;
        open++;
        seenOpen = true;
      }
      lastCodeChar = "{";
    } else if (ch === "}") {
      if (state.templateExprStack.length > 0) {
        const top = state.templateExprStack[state.templateExprStack.length - 1];
        if (top === 0) {
          state.templateExprStack.pop();
          state.inBacktick = true;
        } else {
          state.templateExprStack[state.templateExprStack.length - 1] = top - 1;
        }
      } else if (!(ignoreBracesInParensBeforeOpen && !seenOpen && parenDepth > 0)) {
        close++;
      }
      lastCodeChar = "}";
    } else if (ch === "(") {
      openParen++;
      parenDepth++;
      lastCodeChar = "(";
    } else if (ch === ")") {
      closeParen++;
      parenDepth = Math.max(0, parenDepth - 1);
      lastCodeChar = ")";
    } else if (ch === "[") {
      openBracket++;
      lastCodeChar = "[";
    } else if (ch === "]") {
      closeBracket++;
      lastCodeChar = "]";
    } else if (!/\s/.test(ch)) {
      lastCodeChar = ch;
    }
  }
  state.parenDepth = parenDepth;
  return {
    open,
    close,
    openParen,
    closeParen,
    openBracket,
    closeBracket,
    endsWithSemi: lastCodeChar === ";",
    lastCodeChar,
    lastTopOpenIdx
  };
}
export function findBraceBlockEnd(lines: readonly string[], startIdx: number, lang: BraceLang = "c"): number {
  let depth = 0;
  let seenOpen = false;
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const { open, close, endsWithSemi, lastCodeChar } = scanBracesOnLine(
      lines[i],
      state,
      lang,
      lang === "js" || lang === "go",
      seenOpen
    );
    if (open > 0) seenOpen = true;
    depth += open - close;
    if (seenOpen && depth <= 0) {
      if (lang === "js" && lastCodeChar === ">" && i <= startIdx + 12) {
        seenOpen = false;
        depth = 0;
        continue;
      }
      return i + 1;
    }
    if (!seenOpen && (state.parenDepth ?? 0) <= 0 && endsWithSemi) {
      return i + 1;
    }
    if (!seenOpen && i > startIdx + 40) {
      return startIdx + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1;
}

// src/tools/outliners/devops-schema.ts
function scanShellLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  if (state.heredocs.length > 0) {
    const cur = state.heredocs[0];
    const candidate = cur.indented ? line.trim() : line.trimEnd();
    if (candidate === cur.delim) {
      state.heredocs.shift();
    }
    return {
      code,
      openBrace,
      closeBrace,
      openParen,
      closeParen,
      wasInHeredocOrQuote: true
    };
  }
  const wasInQuote = state.inSingleQuote || state.inDoubleQuote;
  let arithDepth = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inSingleQuote) {
      if (ch === "'") state.inSingleQuote = false;
      i++;
      continue;
    }
    if (state.inDoubleQuote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') state.inDoubleQuote = false;
      i++;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break;
    }
    if (ch === "'") {
      state.inSingleQuote = true;
      code += "''";
      i++;
      continue;
    }
    if (ch === '"') {
      state.inDoubleQuote = true;
      code += '""';
      i++;
      continue;
    }
    if (ch === "(" && next === "(") {
      arithDepth++;
      openParen += 2;
      code += "((";
      i += 2;
      continue;
    }
    if (ch === ")" && next === ")" && arithDepth > 0) {
      arithDepth--;
      closeParen += 2;
      code += "))";
      i += 2;
      continue;
    }
    if (arithDepth === 0 && ch === "<" && next === "<") {
      if (line[i + 2] === "<") {
        while (i < line.length && line[i] === "<") {
          code += "<";
          i++;
        }
        continue;
      }
      const hm = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w-]*))/.exec(
        line.slice(i, i + 128)
      );
      const delim = hm?.[2] || hm?.[3] || hm?.[4];
      if (hm && delim) {
        state.heredocs.push({ delim, indented: hm[1] === "-" });
        code += "<<";
        i += hm[0].length;
        continue;
      }
    }
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    i++;
  }
  return {
    code,
    openBrace,
    closeBrace,
    openParen,
    closeParen,
    wasInHeredocOrQuote: wasInQuote
  };
}
function findShellFunctionEnd(lines, startIdx, bodyKind, openLineIdx) {
  const state = {
    inSingleQuote: false,
    inDoubleQuote: false,
    heredocs: []
  };
  let depth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanShellLine(lines[i], state);
    if (i < openLineIdx) continue;
    if (bodyKind === "{") {
      if (scan.openBrace > 0) seenOpen = true;
      depth += scan.openBrace - scan.closeBrace;
    } else {
      let openP = scan.openParen;
      let closeP = scan.closeParen;
      if (i === startIdx && openLineIdx === startIdx) {
        const sigParens = /\(\s*\)/.test(scan.code) ? 1 : 0;
        openP = Math.max(0, openP - sigParens);
        closeP = Math.max(0, closeP - sigParens);
      }
      if (openP > 0) seenOpen = true;
      depth += openP - closeP;
    }
    if (seenOpen && depth <= 0 && state.heredocs.length === 0) {
      return i + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1;
}
function extractShellSymbols(lines) {
  const symbols = [];
  const state = {
    inSingleQuote: false,
    inDoubleQuote: false,
    heredocs: []
  };
  const sameLineFnRe = /^[ \t]*(?:function\s+([A-Za-z_][\w.:-]*)(?:\s*\(\s*\))?|([A-Za-z_][\w.:-]*)\s*\(\s*\))\s*([{(])/;
  const headerOnlyFnRe = /^[ \t]*(?:function\s+([A-Za-z_][\w.:-]*)(?:\s*\(\s*\))?|([A-Za-z_][\w.:-]*)\s*\(\s*\))\s*$/;
  const shellReserved = /* @__PURE__ */ new Set([
    "if",
    "for",
    "while",
    "until",
    "case",
    "select",
    "function",
    "time",
    "coproc"
  ]);
  for (let i = 0; i < lines.length; i++) {
    const scan = scanShellLine(lines[i], state);
    if (scan.wasInHeredocOrQuote) continue;
    const code = scan.code;
    if (!code.trim()) continue;
    const mSame = sameLineFnRe.exec(code);
    if (mSame) {
      const fnName = mSame[1] || mSame[2];
      const opener = mSame[3];
      if (fnName && !shellReserved.has(fnName)) {
        symbols.push({
          kind: "function",
          name: fnName,
          startLine: i + 1,
          endLine: findShellFunctionEnd(lines, i, opener, i),
          depth: 0
        });
        continue;
      }
    }
    const mHead = headerOnlyFnRe.exec(code);
    if (mHead) {
      const fnName = mHead[1] || mHead[2];
      if (fnName && !shellReserved.has(fnName)) {
        for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) {
          const nextTrim = lines[k].trim();
          if (!nextTrim || nextTrim.startsWith("#")) continue;
          if (nextTrim.startsWith("{") || nextTrim.startsWith("(")) {
            const opener = nextTrim[0];
            symbols.push({
              kind: "function",
              name: fnName,
              startLine: i + 1,
              endLine: findShellFunctionEnd(lines, i, opener, k),
              depth: 0
            });
          }
          break;
        }
      }
    }
  }
  return symbols;
}
function hasProtoOpenBraceSoon(lines, lineIdx, restAfterName) {
  const stripInlineComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/, "").trim();
  const tail = stripInlineComments(restAfterName);
  if (tail.startsWith("{")) return true;
  if (tail.length > 0) return false;
  for (let k = lineIdx + 1; k < Math.min(lines.length, lineIdx + 4); k++) {
    const nextTrim = stripInlineComments(lines[k] ?? "");
    if (!nextTrim) continue;
    return nextTrim.startsWith("{");
  }
  return false;
}
function extractProtoSymbols(lines) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  const pkgRe = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/;
  const blockDeclRe = /^\s*(message|service|enum|oneof|extend)\s+(\.?[A-Za-z_][\w.]*)(.*)$/;
  const rpcRe = /^\s*rpc\s+([A-Za-z_]\w*)\s*\(/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = state.inBlockComment;
    const depthBeforeLine = braceDepth;
    const { open, close } = scanBracesOnLine(line, state, "c");
    braceDepth = Math.max(0, braceDepth + open - close);
    if (wasInComment) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      continue;
    }
    if (depthBeforeLine === 0) {
      const pm = pkgRe.exec(line);
      if (pm && pm[1]) {
        symbols.push({
          kind: "package",
          name: pm[1],
          startLine: i + 1,
          endLine: i + 1,
          depth: 0
        });
        continue;
      }
    }
    const bm = blockDeclRe.exec(line);
    if (bm && bm[1] && bm[2] && hasProtoOpenBraceSoon(lines, i, bm[3] ?? "")) {
      symbols.push({
        kind: bm[1],
        name: bm[2],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "c"),
        depth: Math.min(2, depthBeforeLine)
      });
      continue;
    }
    const rm = rpcRe.exec(line);
    if (rm && rm[1] && depthBeforeLine >= 1) {
      symbols.push({
        kind: "rpc",
        name: rm[1],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "c"),
        depth: Math.min(2, depthBeforeLine)
      });
    }
  }
  return symbols;
}
function scanGraphqlLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  let lastTokenChar = "";
  let inSingleLineStr = false;
  let i = 0;
  while (i < line.length) {
    if (state.inBlockString) {
      if (line[i] === "\\" && line.startsWith('"""', i + 1)) {
        i += 4;
        continue;
      }
      if (line.startsWith('"""', i)) {
        state.inBlockString = false;
        i += 3;
        continue;
      }
      i++;
      continue;
    }
    if (inSingleLineStr) {
      if (line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line[i] === '"') {
        inSingleLineStr = false;
        lastTokenChar = '"';
      }
      i++;
      continue;
    }
    if (line[i] === "#") break;
    if (line.startsWith('"""', i)) {
      state.inBlockString = true;
      code += " ";
      i += 3;
      continue;
    }
    if (line[i] === '"') {
      inSingleLineStr = true;
      code += '""';
      i++;
      continue;
    }
    const ch = line[i];
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    if (!/\s/.test(ch)) lastTokenChar = ch;
    i++;
  }
  return { code, openBrace, closeBrace, openParen, closeParen, lastTokenChar };
}
function findGraphqlDefinitionEnd(lines, startIdx, expectsBraceBlock) {
  const state = { inBlockString: false };
  let braceDepth = 0;
  let parenDepth = 0;
  let seenBrace = false;
  let endLineIdx = startIdx;
  let prevLastChar = "";
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  const topDefStartRe = /^(?:extend\s+)?(?:type|input|interface|enum|union|scalar|directive|schema|fragment|query|mutation|subscription)\b/;
  for (let i = startIdx; i < maxScan; i++) {
    const wasInBlockStr = state.inBlockString;
    const scan = scanGraphqlLine(lines[i], state);
    const trimmedCode = scan.code.trim();
    if (i > startIdx && !seenBrace && parenDepth === 0 && !wasInBlockStr && !state.inBlockString) {
      if (!trimmedCode) {
        if (!expectsBraceBlock && prevLastChar !== "=" && prevLastChar !== "|") {
          return endLineIdx + 1;
        }
        continue;
      }
      if (topDefStartRe.test(trimmedCode)) {
        return endLineIdx + 1;
      }
      if (!expectsBraceBlock && prevLastChar !== "=" && prevLastChar !== "|" && !trimmedCode.startsWith("|") && !trimmedCode.startsWith("@") && !trimmedCode.startsWith("=") && !/^(?:on|repeatable)\b/.test(trimmedCode)) {
        return endLineIdx + 1;
      }
    }
    if (scan.openBrace > 0) seenBrace = true;
    braceDepth += scan.openBrace - scan.closeBrace;
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (trimmedCode || wasInBlockStr || state.inBlockString) {
      endLineIdx = i;
    }
    if (scan.lastTokenChar) {
      prevLastChar = scan.lastTokenChar;
    }
    if (seenBrace && braceDepth <= 0 && parenDepth <= 0) {
      return i + 1;
    }
  }
  return endLineIdx + 1;
}
function extractGraphqlSymbols(lines) {
  const symbols = [];
  const state = { inBlockString: false };
  let braceDepth = 0;
  let parenDepth = 0;
  const namedTypeRe = /^(?:extend\s+)?(type|input|interface|enum|union|scalar)\s+([A-Za-z_]\w*)\b/;
  const directiveRe = /^directive\s+(@[A-Za-z_]\w*)\b/;
  const schemaRe = /^(?:extend\s+)?schema\b(?:\s*@|\s*\{|\s*$)/;
  const fragmentRe = /^fragment\s+([A-Za-z_]\w*)\s+on\s+[A-Za-z_]\w*/;
  const opRe = /^(query|mutation|subscription)\b(?:\s+([A-Za-z_]\w*))?\s*(?:[\({@]|$)/;
  for (let i = 0; i < lines.length; i++) {
    const wasInBlockString = state.inBlockString;
    const braceBefore = braceDepth;
    const parenBefore = parenDepth;
    const scan = scanGraphqlLine(lines[i], state);
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (wasInBlockString || braceBefore > 0 || parenBefore > 0) continue;
    const code = scan.code.trim();
    if (!code) continue;
    const tm = namedTypeRe.exec(code);
    if (tm && tm[1] && tm[2]) {
      const kind = tm[1];
      const expectsBrace = kind !== "union" && kind !== "scalar";
      symbols.push({
        kind,
        name: tm[2],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, expectsBrace),
        depth: 0
      });
      continue;
    }
    const dm = directiveRe.exec(code);
    if (dm && dm[1]) {
      symbols.push({
        kind: "directive",
        name: dm[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, false),
        depth: 0
      });
      continue;
    }
    if (schemaRe.test(code)) {
      symbols.push({
        kind: "schema",
        name: "schema",
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
      continue;
    }
    const fm = fragmentRe.exec(code);
    if (fm && fm[1]) {
      symbols.push({
        kind: "fragment",
        name: fm[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
      continue;
    }
    const om = opRe.exec(code);
    if (om && om[1]) {
      symbols.push({
        kind: om[1],
        name: om[2] || om[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
    }
  }
  return symbols;
}
function scanHclLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openBracket = 0;
  let closeBracket = 0;
  let openParen = 0;
  let closeParen = 0;
  let lastCodeChar = "";
  if (state.heredoc) {
    const check = state.heredoc.indented ? line.trim() : line.trimEnd();
    if (check === state.heredoc.delim) {
      state.heredoc = null;
      lastCodeChar = check[check.length - 1] ?? "";
    }
    return {
      code,
      openBrace,
      closeBrace,
      openBracket,
      closeBracket,
      openParen,
      closeParen,
      lastCodeChar
    };
  }
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (state.inString) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "$" && next === "{") {
        state.inString = false;
        state.interpBraceStack.push(0);
        i += 2;
        continue;
      }
      if (ch === '"') {
        state.inString = false;
        lastCodeChar = '"';
      }
      i++;
      continue;
    }
    if (ch === "#" || ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      code += " ";
      i += 2;
      continue;
    }
    if (ch === '"') {
      state.inString = true;
      if (state.interpBraceStack.length === 0) {
        let endQ = i + 1;
        while (endQ < line.length) {
          if (line[endQ] === "\\") {
            endQ += 2;
            continue;
          }
          if (line[endQ] === "$" && line[endQ + 1] === "{") break;
          if (line[endQ] === '"') break;
          endQ++;
        }
        if (endQ < line.length && line[endQ] === '"') {
          code += line.slice(i, endQ + 1);
          state.inString = false;
          lastCodeChar = '"';
          i = endQ + 1;
          continue;
        }
      }
      code += '""';
      i++;
      continue;
    }
    if (state.interpBraceStack.length > 0) {
      if (ch === "{") {
        state.interpBraceStack[state.interpBraceStack.length - 1] += 1;
      } else if (ch === "}") {
        const top = state.interpBraceStack[state.interpBraceStack.length - 1];
        if (top === 0) {
          state.interpBraceStack.pop();
          state.inString = true;
        } else {
          state.interpBraceStack[state.interpBraceStack.length - 1] = top - 1;
        }
      }
      i++;
      continue;
    }
    if (ch === "<" && next === "<") {
      if (line[i + 2] === "<") {
        while (i < line.length && line[i] === "<") {
          code += "<";
          i++;
        }
        lastCodeChar = "<";
        continue;
      }
      const hm = /^<<(-?)([A-Za-z0-9_][A-Za-z0-9_-]*)(?=\s*(?:#|\/\/|$))/.exec(
        line.slice(i, i + 128)
      );
      if (hm && hm[2]) {
        state.heredoc = { delim: hm[2], indented: hm[1] === "-" };
        code += "<<";
        lastCodeChar = "<";
        i += hm[0].length;
        continue;
      }
    }
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "[") openBracket++;
    else if (ch === "]") closeBracket++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    if (!/\s/.test(ch)) lastCodeChar = ch;
    i++;
  }
  return {
    code,
    openBrace,
    closeBrace,
    openBracket,
    closeBracket,
    openParen,
    closeParen,
    lastCodeChar
  };
}
function findHclEndLine(lines, startIdx, isAssignment) {
  const state = {
    inBlockComment: false,
    inString: false,
    interpBraceStack: [],
    heredoc: null
  };
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let seenOpenBrace = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanHclLine(lines[i], state);
    if (scan.openBrace > 0) seenOpenBrace = true;
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    bracketDepth = Math.max(0, bracketDepth + scan.openBracket - scan.closeBracket);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (isAssignment) {
      if (i === startIdx && scan.lastCodeChar === "=") {
        continue;
      }
      if (braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && !state.heredoc && !state.inBlockComment && !state.inString && state.interpBraceStack.length === 0) {
        return i + 1;
      }
    } else if (seenOpenBrace && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && !state.heredoc) {
      return i + 1;
    }
  }
  return Math.min(lines.length, maxScan);
}
function extractTerraformSymbols(lines) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    inString: false,
    interpBraceStack: [],
    heredoc: null
  };
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  const twoLabelRe = /^(resource|data)\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s*\{/;
  const oneLabelRe = /^(variable|output|module|provider|check)\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s*\{/;
  const zeroLabelRe = /^(locals|terraform|moved|import)\s*\{/;
  const assignRe = /^([A-Za-z_][\w-]*)\s*=(?!=)/;
  for (let i = 0; i < lines.length; i++) {
    const wasInComment = state.inBlockComment;
    const wasInHeredoc = state.heredoc !== null;
    const wasInString = state.inString || state.interpBraceStack.length > 0;
    const atTop = braceDepth === 0 && bracketDepth === 0 && parenDepth === 0;
    const scan = scanHclLine(lines[i], state);
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    bracketDepth = Math.max(0, bracketDepth + scan.openBracket - scan.closeBracket);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (!atTop || wasInComment || wasInHeredoc || wasInString) continue;
    const code = scan.code.trim();
    if (!code) continue;
    const m2 = twoLabelRe.exec(code);
    if (m2 && m2[1]) {
      const typeName = m2[2] || m2[3];
      const localName = m2[4] || m2[5];
      if (typeName && localName) {
        symbols.push({
          kind: m2[1],
          name: `${typeName}.${localName}`,
          startLine: i + 1,
          endLine: findHclEndLine(lines, i, false),
          depth: 0
        });
        continue;
      }
    }
    const m1 = oneLabelRe.exec(code);
    if (m1 && m1[1]) {
      const label = m1[2] || m1[3];
      if (label) {
        symbols.push({
          kind: m1[1],
          name: label,
          startLine: i + 1,
          endLine: findHclEndLine(lines, i, false),
          depth: 0
        });
        continue;
      }
    }
    const m0 = zeroLabelRe.exec(code);
    if (m0 && m0[1]) {
      symbols.push({
        kind: m0[1],
        name: m0[1],
        startLine: i + 1,
        endLine: findHclEndLine(lines, i, false),
        depth: 0
      });
      continue;
    }
    const ma = assignRe.exec(code);
    if (ma && ma[1]) {
      symbols.push({
        kind: "key",
        name: ma[1],
        startLine: i + 1,
        endLine: findHclEndLine(lines, i, true),
        depth: 0
      });
    }
  }
  return symbols;
}
function findDockerfileHeredocDelims(instruction) {
  const delims = [];
  let inSingle = false;
  let inDouble = false;
  for (let c = 0; c < instruction.length; c++) {
    const ch = instruction[c];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        c++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "\\") {
      c++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "#" && (c === 0 || /\s/.test(instruction[c - 1]))) {
      break;
    }
    if (ch === "<" && instruction[c + 1] === "<") {
      if (instruction[c + 2] === "<") {
        while (c < instruction.length && instruction[c] === "<") c++;
        c--;
        continue;
      }
      const hm = /^(-?)[ \t]*(?:'([A-Za-z0-9_][A-Za-z0-9_-]*)'|"([A-Za-z0-9_][A-Za-z0-9_-]*)"|([A-Za-z0-9_][A-Za-z0-9_-]*))(?=\s|$|;|&|\||>|<|\))/.exec(
        instruction.slice(c + 2, c + 130)
      );
      if (hm) {
        const delim = hm[2] || hm[3] || hm[4];
        if (delim) {
          delims.push({ delim, indented: hm[1] === "-" });
          c += 1 + hm[0].length;
          continue;
        }
      }
    }
  }
  return delims;
}
function extractDockerfileSymbols(lines) {
  const symbols = [];
  const stageEntries = [];
  let escapeChar = "\\";
  for (let i2 = 0; i2 < Math.min(lines.length, 5); i2++) {
    const trimmed = lines[i2].trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("#")) break;
    const escMatch = /^#\s*escape\s*=\s*([\\`])\s*$/i.exec(trimmed);
    if (escMatch && escMatch[1]) {
      escapeChar = escMatch[1];
      break;
    }
  }
  let i = 0;
  let activeStage = null;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) {
      i++;
      continue;
    }
    const startIdx = i;
    const parts = [];
    let endIdx = i;
    while (endIdx < lines.length) {
      const cur = lines[endIdx];
      const curTrim = cur.trim();
      if (endIdx > startIdx && curTrim.startsWith("#")) {
        endIdx++;
        continue;
      }
      const rtrimmed = cur.trimEnd();
      const hasCont = rtrimmed.length > 0 && rtrimmed[rtrimmed.length - 1] === escapeChar && (rtrimmed.length < 2 || rtrimmed[rtrimmed.length - 2] !== escapeChar);
      const cleanPart = hasCont ? rtrimmed.slice(0, -1).trim() : curTrim;
      if (cleanPart) parts.push(cleanPart);
      if (hasCont) {
        endIdx++;
        continue;
      }
      break;
    }
    const joined = parts.join(" ").replace(/\s+/g, " ").trim();
    const heredocDelims = findDockerfileHeredocDelims(joined);
    for (const hd of heredocDelims) {
      endIdx++;
      while (endIdx < lines.length) {
        const hdLine = hd.indented ? lines[endIdx].trim() : lines[endIdx].trimEnd();
        if (hdLine === hd.delim) break;
        endIdx++;
      }
    }
    const instrMatch = /^([A-Za-z]+)\s+(.*)$/.exec(joined);
    if (instrMatch && instrMatch[1]) {
      const kw = instrMatch[1].toUpperCase();
      let rest = instrMatch[2].trim();
      if (kw === "FROM") {
        while (rest.startsWith("--")) {
          const sp = rest.search(/\s/);
          if (sp < 0) break;
          rest = rest.slice(sp).trimStart();
        }
        const fromMatch = /^(\S+)(?:\s+AS\s+([A-Za-z0-9_.-]+))?/i.exec(rest);
        const image = fromMatch?.[1] ?? rest;
        const alias = fromMatch?.[2];
        const stageName = alias ? `${image} AS ${alias}` : image;
        const stageSym = {
          kind: "stage",
          name: sliceSafeChars(stageName, 64),
          startLine: startIdx + 1,
          endLine: Math.min(lines.length, endIdx + 1),
          depth: 0
        };
        symbols.push(stageSym);
        stageEntries.push(stageSym);
        activeStage = stageSym;
      } else if (kw === "ARG") {
        const argNames = rest.split(/\s+/).map((tok) => tok.split("=")[0]?.trim() ?? "").filter((n) => /^[A-Za-z_]\w*$/.test(n));
        const label = argNames.length > 0 ? argNames.join(", ") : sliceSafeChars(rest, 48);
        if (label) {
          symbols.push({
            kind: "arg",
            name: label,
            startLine: startIdx + 1,
            endLine: Math.min(lines.length, endIdx + 1),
            depth: activeStage ? 1 : 0
          });
        }
      } else if (kw === "ENTRYPOINT" || kw === "CMD") {
        symbols.push({
          kind: kw.toLowerCase(),
          name: sliceSafeChars(rest, 60),
          startLine: startIdx + 1,
          endLine: Math.min(lines.length, endIdx + 1),
          depth: activeStage ? 1 : 0
        });
      }
    }
    i = Math.max(startIdx + 1, endIdx + 1);
  }
  for (let idx = 0; idx < stageEntries.length; idx++) {
    const stage = stageEntries[idx];
    let bound = idx + 1 < stageEntries.length ? stageEntries[idx + 1].startLine - 1 : lines.length;
    while (bound > stage.startLine && (!(lines[bound - 1] ?? "").trim() || (lines[bound - 1] ?? "").trim().startsWith("#"))) {
      bound--;
    }
    stage.endLine = Math.max(stage.startLine, bound);
  }
  return symbols;
}

// src/tools/outliners/gdscript.ts
function stripLeadingGdAnnotations(text) {
  let rest = text;
  while (rest.startsWith("@")) {
    const m = /^@[A-Za-z_]\w*/.exec(rest);
    if (!m) break;
    let idx = m[0].length;
    while (idx < rest.length && (rest[idx] === " " || rest[idx] === "	")) idx++;
    if (rest[idx] === "(") {
      let depth = 0;
      let quote = null;
      while (idx < rest.length) {
        const ch = rest[idx];
        if (quote) {
          if (ch === "\\") {
            idx += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else {
          if (ch === '"' || ch === "'") quote = ch;
          else if (ch === "(") depth++;
          else if (ch === ")") {
            depth--;
            if (depth === 0) {
              idx++;
              break;
            }
          }
        }
        idx++;
      }
    }
    while (idx < rest.length && (rest[idx] === " " || rest[idx] === "	")) idx++;
    rest = rest.slice(idx);
  }
  return rest;
}
function extractGdScriptSymbols(rawLines) {
  const lines = rawLines.map((l, idx) => {
    const clean = l.endsWith("\r") ? l.slice(0, -1) : l;
    return idx === 0 ? clean.replace(/^\uFEFF/, "") : clean;
  });
  const info = new Array(lines.length);
  let activeTriple = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const startsInTriple = activeTriple !== null;
    let openBrace = 0;
    let closeBrace = 0;
    let openParen = 0;
    let closeParen = 0;
    let hasCode = startsInTriple;
    let j = 0;
    while (j < line.length) {
      if (activeTriple) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line.startsWith(activeTriple, j)) {
          activeTriple = null;
          j += 3;
          continue;
        }
        j++;
      } else {
        const ch = line[j];
        if (ch === "#") break;
        if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
          activeTriple = line.startsWith('"""', j) ? '"""' : "'''";
          hasCode = true;
          j += 3;
          continue;
        }
        if (ch === '"' || ch === "'") {
          hasCode = true;
          j++;
          while (j < line.length && line[j] !== ch) {
            if (line[j] === "\\") j += 2;
            else j++;
          }
          if (j < line.length) j++;
          continue;
        }
        if (ch !== " " && ch !== "	") {
          hasCode = true;
          if (ch === "{") openBrace++;
          else if (ch === "}") closeBrace++;
          else if (ch === "(") openParen++;
          else if (ch === ")") closeParen++;
        }
        j++;
      }
    }
    info[i] = {
      startsInTriple,
      openBrace,
      closeBrace,
      openParen,
      closeParen,
      hasCode
    };
  }
  const raw = [];
  const classNameRe = /^class_name\s+([A-Za-z_]\w*)\b/;
  const classRe = /^class\s+([A-Za-z_]\w*)\b/;
  const funcRe = /^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
  const signalRe = /^signal\s+([A-Za-z_]\w*)\b/;
  const enumRe = /^enum(?:\s+([A-Za-z_]\w*))?\s*(?:\{|$|#)/;
  for (let i = 0; i < lines.length; i++) {
    if (info[i].startsInTriple) continue;
    const line = lines[i];
    const indentStr = /^[ \t]*/.exec(line)?.[0] ?? "";
    const afterIndent = line.slice(indentStr.length);
    if (!afterIndent || afterIndent.startsWith("#")) continue;
    const rest = stripLeadingGdAnnotations(afterIndent);
    if (!rest || rest.startsWith("#")) continue;
    const indent = indentStr.replace(/\t/g, "    ").length;
    let m = classNameRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "class_name", name: m[1], startIdx: i });
      continue;
    }
    m = classRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "class", name: m[1], startIdx: i });
      continue;
    }
    m = funcRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "func", name: m[1], startIdx: i });
      continue;
    }
    m = signalRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "signal", name: m[1], startIdx: i });
      continue;
    }
    m = enumRe.exec(rest);
    if (m) {
      if (!m[1] && info[i].openBrace === 0) {
        let nextCodeIdx = i + 1;
        while (nextCodeIdx < lines.length && !info[nextCodeIdx].hasCode) {
          nextCodeIdx++;
        }
        if (nextCodeIdx >= lines.length || info[nextCodeIdx].openBrace === 0) {
          continue;
        }
      }
      raw.push({
        indent,
        rawKind: "enum",
        name: m[1] ?? "<anonymous>",
        startIdx: i
      });
    }
  }
  const symbols = [];
  const classStack = [];
  for (const item of raw) {
    let endIdx = item.startIdx;
    if (item.rawKind === "class_name") {
      endIdx = item.startIdx;
    } else if (item.rawKind === "signal") {
      let parenDepth = info[item.startIdx].openParen - info[item.startIdx].closeParen;
      const maxSigScan = Math.min(lines.length - 1, item.startIdx + 40);
      while (parenDepth > 0 && endIdx < maxSigScan) {
        endIdx++;
        parenDepth += info[endIdx].openParen - info[endIdx].closeParen;
      }
      if (parenDepth > 0) endIdx = item.startIdx;
    } else if (item.rawKind === "enum") {
      let braceDepth = 0;
      let seenOpen = false;
      const maxEnumScan = Math.min(lines.length - 1, item.startIdx + 500);
      for (let k = item.startIdx; k <= maxEnumScan; k++) {
        const li = info[k];
        if (li.openBrace > 0) seenOpen = true;
        braceDepth += li.openBrace - li.closeBrace;
        if (seenOpen && braceDepth <= 0) {
          endIdx = k;
          break;
        }
        if (!seenOpen && k > item.startIdx && li.hasCode && li.openBrace === 0) {
          break;
        }
      }
      if (seenOpen && braceDepth > 0) {
        endIdx = maxEnumScan;
      }
    } else {
      let headerEndIdx = item.startIdx;
      let parenDepth = info[item.startIdx].openParen - info[item.startIdx].closeParen;
      const maxHeaderScan = Math.min(lines.length - 1, item.startIdx + 40);
      while (parenDepth > 0 && headerEndIdx < maxHeaderScan) {
        headerEndIdx++;
        parenDepth += info[headerEndIdx].openParen - info[headerEndIdx].closeParen;
      }
      if (parenDepth > 0) headerEndIdx = item.startIdx;
      endIdx = lines.length - 1;
      for (let j = headerEndIdx + 1; j < lines.length; j++) {
        if (info[j].startsInTriple) continue;
        const l = lines[j];
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const curIndent = (/^[ \t]*/.exec(l)?.[0] ?? "").replace(/\t/g, "    ").length;
        if (curIndent <= item.indent) {
          endIdx = j - 1;
          break;
        }
      }
      while (endIdx > headerEndIdx) {
        if (info[endIdx].startsInTriple) break;
        const endLineStr = lines[endIdx];
        const endTrimmed = endLineStr.trim();
        if (!endTrimmed) {
          endIdx--;
          continue;
        }
        if (endTrimmed.startsWith("#")) {
          const commentIndent = (/^[ \t]*/.exec(endLineStr)?.[0] ?? "").replace(
            /\t/g,
            "    "
          ).length;
          if (commentIndent <= item.indent) {
            endIdx--;
            continue;
          }
        }
        break;
      }
    }
    const startLine = item.startIdx + 1;
    const endLine = Math.max(startLine, endIdx + 1);
    while (classStack.length > 0 && (classStack[classStack.length - 1].endLine < startLine || classStack[classStack.length - 1].indent >= item.indent)) {
      classStack.pop();
    }
    const depth = classStack.length > 0 ? classStack.length : item.indent > 0 ? Math.max(1, Math.floor(item.indent / 4)) : 0;
    const kind = item.rawKind === "func" ? item.indent > 0 ? "method" : "function" : item.rawKind;
    symbols.push({
      kind,
      name: item.name,
      startLine,
      endLine,
      depth
    });
    if (item.rawKind === "class") {
      classStack.push({ indent: item.indent, endLine });
    }
  }
  return symbols;
}

// src/tools/outliners/go-rust.ts
function formatGoReceiverType(rawRecv) {
  const withoutGenerics = rawRecv.replace(/\[[\s\S]*\]\s*$/, "").trim();
  const parts = withoutGenerics.split(/\s+/);
  const last = parts[parts.length - 1] ?? withoutGenerics;
  return last.replace(/^\*+/, "");
}
function findGoSpecEnd(lines, startIdx) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  let parenDepth = 0;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanBracesOnLine(lines[i], state, "go");
    braceDepth += scan.open - scan.close;
    parenDepth += scan.openParen - scan.closeParen;
    if (braceDepth <= 0 && parenDepth <= 0 && !state.inBlockComment && !state.inBacktick) {
      return i + 1;
    }
  }
  return startIdx + 1;
}
function extractGoSymbols(lines) {
  const symbols = [];
  const funcRe = /^func\s+(?:\(([^)]+)\)\s*)?([A-Za-z_]\w*)/;
  const typeGroupOpenRe = /^type\s*\(\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/;
  const singleTypeBlockRe = /^type\s+([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?(struct|interface)\b/;
  const singleTypeOtherRe = /^type\s+([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?\S/;
  const groupedTypeSpecRe = /^[ \t]*([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?(?:(struct|interface)\b|(\S))/;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  let inTypeGroup = false;
  let groupParenDepth = 0;
  let groupBraceDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInBacktick = commentState.inBacktick;
    const parenBefore = groupParenDepth;
    const braceBefore = groupBraceDepth;
    const scan = scanBracesOnLine(line, commentState, "go");
    if (inTypeGroup) {
      groupBraceDepth = Math.max(0, groupBraceDepth + scan.open - scan.close);
      groupParenDepth = Math.max(0, groupParenDepth + scan.openParen - scan.closeParen);
    }
    if (wasInComment || wasInBacktick) {
      if (inTypeGroup && groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      if (inTypeGroup && groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    if (inTypeGroup) {
      if (parenBefore === 1 && braceBefore === 0 && !trimmed.startsWith(")")) {
        const gm = groupedTypeSpecRe.exec(line);
        if (gm && gm[1]) {
          const kind = gm[2] ?? "type";
          const endLine = gm[2] ? findBraceBlockEnd(lines, i, "go") : findGoSpecEnd(lines, i);
          symbols.push({
            kind,
            name: gm[1],
            startLine: i + 1,
            endLine,
            depth: 0
          });
        }
      }
      if (groupParenDepth === 0) {
        inTypeGroup = false;
      }
      continue;
    }
    if (typeGroupOpenRe.test(trimmed)) {
      inTypeGroup = true;
      groupParenDepth = Math.max(1, scan.openParen - scan.closeParen);
      groupBraceDepth = Math.max(0, scan.open - scan.close);
      if (groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    const fm = funcRe.exec(line);
    if (fm && fm[2]) {
      const recv = fm[1]?.trim();
      const recvType = recv ? formatGoReceiverType(recv) : "";
      const name = recvType ? `${recvType}.${fm[2]}` : fm[2];
      symbols.push({
        kind: recv ? "method" : "function",
        name,
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "go"),
        depth: 0
      });
      continue;
    }
    const tm = singleTypeBlockRe.exec(line);
    if (tm && tm[1] && tm[2]) {
      symbols.push({
        kind: tm[2],
        name: tm[1],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "go"),
        depth: 0
      });
      continue;
    }
    const to = singleTypeOtherRe.exec(line);
    if (to && to[1]) {
      symbols.push({
        kind: "type",
        name: to[1],
        startLine: i + 1,
        endLine: findGoSpecEnd(lines, i),
        depth: 0
      });
    }
  }
  return symbols;
}
function extractRustSymbols(lines) {
  const symbols = [];
  const re = /^([ \t]*)(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*(fn|struct|enum|trait|impl|mod)(?:\s+|\s*(?=<))([A-Za-z_<][\w:<>,+'&\s]*?)(?:\s*[\({;]|$)/;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInRaw = (commentState.rustRawHashes ?? -1) >= 0;
    scanBracesOnLine(line, commentState, "rust");
    if (wasInComment || wasInRaw) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      continue;
    }
    const m = re.exec(line);
    if (!m || !m[2] || !m[3]) continue;
    const indent = m[1].length;
    if (indent > 4) continue;
    symbols.push({
      kind: m[2],
      name: m[3].trim(),
      startLine: i + 1,
      endLine: findBraceBlockEnd(lines, i, "rust"),
      depth: indent > 0 ? 1 : 0
    });
  }
  return symbols;
}

// src/tools/outliners/ts-js.ts
function skipBalancedTypeParams(lines, startLineIdx, startCol, maxLines = 6) {
  const firstLine = lines[startLineIdx] ?? "";
  let i = startCol;
  while (i < firstLine.length && /\s/.test(firstLine[i])) i++;
  if (firstLine[i] !== "<") {
    return { lineIdx: startLineIdx, col: i };
  }
  let angleDepth = 0;
  let parenDepth = 0;
  let quote = null;
  const limitLine = Math.min(lines.length - 1, startLineIdx + maxLines);
  for (let ln = startLineIdx; ln <= limitLine; ln++) {
    const text = lines[ln] ?? "";
    const fromCol = ln === startLineIdx ? i : 0;
    for (let c = fromCol; c < text.length; c++) {
      const ch = text[c];
      const prev = c > 0 ? text[c - 1] : "";
      if (quote) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "/" && text[c + 1] === "/") break;
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === "<") {
        angleDepth++;
      } else if (ch === ">" && prev !== "=") {
        angleDepth--;
        if (angleDepth === 0 && parenDepth === 0) {
          return { lineIdx: ln, col: c + 1 };
        }
      }
    }
  }
  return null;
}
function findTypeAliasEqualsPos(lines, startIdx) {
  const firstLine = lines[startIdx] ?? "";
  const headMatch = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/.exec(
    firstLine
  );
  if (!headMatch) return null;
  const afterGenerics = skipBalancedTypeParams(
    lines,
    startIdx,
    headMatch[0].length
  );
  if (!afterGenerics) return null;
  const limitLine = Math.min(lines.length - 1, afterGenerics.lineIdx + 2);
  for (let ln = afterGenerics.lineIdx; ln <= limitLine; ln++) {
    const text = lines[ln] ?? "";
    let col = ln === afterGenerics.lineIdx ? afterGenerics.col : 0;
    while (col < text.length && /\s/.test(text[col])) col++;
    if (col < text.length) {
      if (text[col] === "=" && text[col + 1] !== ">") {
        return { lineIdx: ln, col };
      }
      return null;
    }
  }
  return null;
}
function findTypeAliasEnd(lines, startIdx) {
  const eqPos = findTypeAliasEqualsPos(lines, startIdx);
  const eqLineIdx = eqPos ? eqPos.lineIdx : startIdx;
  const eqLine = lines[eqLineIdx] ?? "";
  const rhs = eqPos ? eqLine.slice(eqPos.col + 1) : eqLine;
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  const firstScan = scanBracesOnLine(rhs, state, "js");
  if (firstScan.open > firstScan.close) {
    return findBraceBlockEnd(lines, eqLineIdx, "js");
  }
  if (firstScan.endsWithSemi && firstScan.openParen <= firstScan.closeParen) {
    return eqLineIdx + 1;
  }
  let endIdx = eqLineIdx;
  let parenBal = firstScan.openParen - firstScan.closeParen;
  let prevLast = firstScan.lastCodeChar;
  const maxScan = Math.min(lines.length - 1, startIdx + 40);
  while (endIdx < maxScan) {
    const nextLine = lines[endIdx + 1] ?? "";
    const nextTrim = nextLine.trim();
    if (!nextTrim) break;
    const isContinuation = parenBal > 0 || prevLast === "=" || prevLast === "|" || prevLast === "&" || prevLast === "?" || prevLast === ":" || /^[ \t]+(?:[|&?:]|\w+\s*\?*:)/.test(nextLine);
    if (!isContinuation) break;
    endIdx++;
    const scan = scanBracesOnLine(nextLine, state, "js");
    if (scan.open > scan.close) {
      return findBraceBlockEnd(lines, endIdx, "js");
    }
    parenBal += scan.openParen - scan.closeParen;
    prevLast = scan.lastCodeChar;
    if (scan.endsWithSemi && parenBal <= 0) break;
  }
  return endIdx + 1;
}
function findParenCallEnd(lines, startIdx) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let seenParen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const { openParen } = scanBracesOnLine(lines[i], state, "js");
    if (openParen > 0) seenParen = true;
    if (seenParen && (state.parenDepth ?? 0) <= 0) {
      return i + 1;
    }
  }
  return startIdx + 1;
}
function findJsBalancedExprEnd(lines, fromLineIdx, fromCol = 0) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, fromLineIdx + 2e3);
  for (let i = fromLineIdx; i < maxScan; i++) {
    const slice = i === fromLineIdx ? lines[i].slice(fromCol) : lines[i];
    const scan = scanBracesOnLine(slice, state, "js");
    if (scan.open > 0 || scan.openParen > 0 || scan.openBracket > 0) {
      seenOpen = true;
    }
    braceDepth += scan.open - scan.close;
    parenDepth += scan.openParen - scan.closeParen;
    bracketDepth += scan.openBracket - scan.closeBracket;
    if (seenOpen && braceDepth <= 0 && parenDepth <= 0 && bracketDepth <= 0) {
      return i + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : fromLineIdx + 1;
}
function findConstAssignEq(line) {
  const m = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/.exec(line);
  if (!m || !m[1]) return null;
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = null;
  for (let k = m[0].length; k < line.length; k++) {
    const ch = line[k];
    const prev = k > 0 ? line[k - 1] : "";
    if (quote) {
      if (ch === "\\") {
        k++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && line[k + 1] === "/") break;
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "<") angle++;
    else if (ch === ">" && prev !== "=" && angle > 0) angle--;
    else if (ch === "=" && prev !== "=" && prev !== "!" && line[k + 1] !== "=" && line[k + 1] !== ">" && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
      return { name: m[1], eqCol: k };
    }
  }
  return null;
}
var TS_COMPONENT_WRAPPER_RE = /^(?:(?:React\s*\.\s*)?(?:memo|forwardRef|lazy)|defineComponent|defineAsyncComponent|observer)\b/;
var TS_STATE_CONFIG_WRAPPER_RE = /^(?:(?:React\s*\.\s*)?createContext|defineStore|createStore|defineConfig|createSlice|createAsyncThunk)\b/;
function matchWrapperCallEnd(lines, lineIdx, colAfterWrapper) {
  const afterGen = skipBalancedTypeParams(lines, lineIdx, colAfterWrapper, 8);
  if (!afterGen) return null;
  for (let ln = afterGen.lineIdx; ln <= Math.min(lines.length - 1, afterGen.lineIdx + 2); ln++) {
    const text = lines[ln] ?? "";
    let c = ln === afterGen.lineIdx ? afterGen.col : 0;
    while (c < text.length && /\s/.test(text[c])) c++;
    if (c < text.length) {
      return text[c] === "(" ? findJsBalancedExprEnd(lines, ln, c) : null;
    }
  }
  return null;
}
function hasArrowOrBraceWithin(lines, startIdx, maxLookahead = 12) {
  const state = { inBlockComment: false, templateExprStack: [], inBacktick: false };
  let parenDepth = 0;
  let seenParen = false;
  let hasArrow = false;
  const end = Math.min(lines.length, startIdx + maxLookahead);
  for (let i = startIdx; i < end; i++) {
    const line = lines[i];
    const { open, openParen, closeParen, endsWithSemi } = scanBracesOnLine(line, state, "js");
    if (openParen > 0) seenParen = true;
    parenDepth += openParen - closeParen;
    if (line.includes("=>")) hasArrow = true;
    if (open > 0 && (!seenParen || parenDepth <= 0)) {
      return { hasArrow, hasBrace: true };
    }
    if (seenParen && parenDepth <= 0 && endsWithSemi) {
      return { hasArrow, hasBrace: false };
    }
  }
  return { hasArrow, hasBrace: false };
}
function extractTsJsSymbols(lines) {
  const symbols = [];
  const patterns = [
    {
      re: /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
      kind: "class",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/,
      kind: "interface",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
      kind: "enum",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/,
      kind: "function",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
      kind: "function",
      nameGroup: 1
    }
  ];
  const multilineArrowStartRe = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?\(/;
  const typeHeaderRe = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/;
  const classMemberStartRe = /^([ \t]{1,6})(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set)\s+)*(\*\s*)?(#?[A-Za-z_$][\w$]*)/;
  const controlKeywords = /* @__PURE__ */ new Set([
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "else",
    "try",
    "return",
    "new",
    "throw",
    "await",
    "super",
    "typeof",
    "delete"
  ]);
  const routeRegisterRe = /^[ \t]{1,6}(?:app|router|server|fastify)\.(get|post|put|patch|delete|all|route)\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]/;
  const testSuiteRe = /^(?:describe|suite)(?:\.(?:only|skip))?\s*\(\s*['"`]([^'"`]+)['"`]/;
  const testCaseRe = /^[ \t]{0,4}(?:it|test)(?:\.(?:only|skip))?\s*\(\s*['"`]([^'"`]+)['"`]/;
  let currentClassEnd = -1;
  let currentClassIndent = -1;
  let currentFnEnd = -1;
  let currentSuiteEnd = -1;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInBacktick = commentState.inBacktick;
    scanBracesOnLine(line, commentState, "js");
    if (wasInComment || wasInBacktick) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed === "*" || trimmed.startsWith("*/") || /^\*\s+(?![#A-Za-z_$][\w$]*\s*(?:<|\())/.test(trimmed)) {
      continue;
    }
    let matchedTop = false;
    if (!line.startsWith(" ") && !line.startsWith("	")) {
      for (const p of patterns) {
        const m = p.re.exec(line);
        if (m && m[p.nameGroup]) {
          const endLine = p.kind === "type" ? findTypeAliasEnd(lines, i) : findBraceBlockEnd(lines, i, "js");
          symbols.push({
            kind: p.kind,
            name: m[p.nameGroup],
            startLine: i + 1,
            endLine,
            depth: 0
          });
          if (p.kind === "class") {
            currentClassEnd = endLine;
            currentClassIndent = -1;
          } else if (p.kind === "function" && endLine - (i + 1) >= 40) {
            currentFnEnd = endLine;
          }
          matchedTop = true;
          break;
        }
      }
      if (!matchedTop) {
        const mtp = typeHeaderRe.exec(line);
        if (mtp && mtp[1] && findTypeAliasEqualsPos(lines, i) !== null) {
          const endLine = findTypeAliasEnd(lines, i);
          symbols.push({
            kind: "type",
            name: mtp[1],
            startLine: i + 1,
            endLine,
            depth: 0
          });
          matchedTop = true;
        }
      }
      if (!matchedTop) {
        const ma = multilineArrowStartRe.exec(line);
        if (ma && ma[1]) {
          const { hasArrow } = hasArrowOrBraceWithin(lines, i, 12);
          if (hasArrow) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: ma[1],
              startLine: i + 1,
              endLine,
              depth: 0
            });
            if (endLine - (i + 1) >= 40) {
              currentFnEnd = endLine;
            }
            matchedTop = true;
          }
        }
      }
      if (!matchedTop) {
        const assign = findConstAssignEq(line);
        if (assign) {
          let rhsLineIdx = i;
          let rhsCol = assign.eqCol + 1;
          while (rhsCol < line.length && /\s/.test(line[rhsCol])) rhsCol++;
          if (rhsCol >= line.length && i + 1 < lines.length) {
            rhsLineIdx = i + 1;
            const nextL = lines[rhsLineIdx];
            rhsCol = 0;
            while (rhsCol < nextL.length && /\s/.test(nextL[rhsCol])) rhsCol++;
          }
          const rhsSlice = (lines[rhsLineIdx] ?? "").slice(rhsCol);
          const compMatch = TS_COMPONENT_WRAPPER_RE.exec(rhsSlice);
          const stateMatch = !compMatch ? TS_STATE_CONFIG_WRAPPER_RE.exec(rhsSlice) : null;
          const wrapperMatch = compMatch ?? stateMatch;
          if (wrapperMatch) {
            const endLine = matchWrapperCallEnd(
              lines,
              rhsLineIdx,
              rhsCol + wrapperMatch[0].length
            );
            if (endLine !== null) {
              symbols.push({
                kind: compMatch ? "component" : "const",
                name: assign.name,
                startLine: i + 1,
                endLine,
                depth: 0
              });
              if (endLine - (i + 1) >= 40) {
                currentFnEnd = endLine;
              }
              matchedTop = true;
            }
          }
        }
      }
      if (!matchedTop && /^export\s+default\b/.test(line)) {
        const prefixMatch = /^export\s+default\s+/.exec(line);
        if (prefixMatch) {
          const restCol = prefixMatch[0].length;
          const rest = line.slice(restCol);
          if (/^(?:async\s+)?function\*?\s*\(/.test(rest)) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else if (/^(?:abstract\s+)?class\b/.test(rest)) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "class",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            currentClassEnd = endLine;
            currentClassIndent = -1;
            matchedTop = true;
          } else if (/^(?:async\s+)?(?:\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/.test(rest) || /^(?:async\s+)?\(/.test(rest) && hasArrowOrBraceWithin(lines, i, 12).hasArrow) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else if (rest.startsWith("{") || rest.startsWith("[")) {
            const endLine = findJsBalancedExprEnd(lines, i, restCol);
            symbols.push({
              kind: "export",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else {
            const compWrap = TS_COMPONENT_WRAPPER_RE.exec(rest);
            const anyCallWrap = /^([A-Za-z_$][\w$.]*)/.exec(rest);
            if (compWrap) {
              const endLine = matchWrapperCallEnd(lines, i, restCol + compWrap[0].length);
              if (endLine !== null) {
                symbols.push({
                  kind: "component",
                  name: "default",
                  startLine: i + 1,
                  endLine,
                  depth: 0
                });
                matchedTop = true;
              }
            } else if (anyCallWrap && anyCallWrap[1]) {
              const endLine = matchWrapperCallEnd(lines, i, restCol + anyCallWrap[0].length);
              if (endLine !== null) {
                symbols.push({
                  kind: "export",
                  name: "default",
                  startLine: i + 1,
                  endLine,
                  depth: 0
                });
                matchedTop = true;
              }
            }
          }
        }
      }
      if (!matchedTop) {
        const ms = testSuiteRe.exec(line);
        if (ms && ms[1]) {
          const endLine = findParenCallEnd(lines, i);
          symbols.push({
            kind: "suite",
            name: ms[1].slice(0, 64),
            startLine: i + 1,
            endLine,
            depth: 0
          });
          currentSuiteEnd = endLine;
          matchedTop = true;
        }
      }
    }
    if (!matchedTop && i + 1 <= currentClassEnd) {
      const mm = classMemberStartRe.exec(line);
      const indentRaw = mm?.[1];
      const memberName = mm?.[3];
      if (indentRaw && memberName && !controlKeywords.has(memberName)) {
        const indentWidth = indentRaw.replace(/\t/g, "  ").length;
        const afterGen = skipBalancedTypeParams(lines, i, mm[0].length, 4);
        const tailOnLine = afterGen && afterGen.lineIdx === i ? line.slice(afterGen.col).trimStart() : afterGen ? (lines[afterGen.lineIdx] ?? "").slice(afterGen.col).trimStart() : "";
        const isMethodCallSig = tailOnLine.startsWith("(");
        const restAfterName = line.slice(mm[0].length);
        const isArrowProp = !mm[2] && /^\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|[A-Za-z_$][\w$]*\s*=>)/.test(
          restAfterName
        );
        if (isMethodCallSig || isArrowProp) {
          if (currentClassIndent === -1) {
            currentClassIndent = indentWidth;
          }
          if (indentWidth === currentClassIndent) {
            const probe = hasArrowOrBraceWithin(
              lines,
              afterGen ? afterGen.lineIdx : i,
              10
            );
            if (isMethodCallSig ? probe.hasBrace : probe.hasArrow) {
              const endLine = findBraceBlockEnd(lines, i, "js");
              symbols.push({
                kind: "method",
                name: memberName,
                startLine: i + 1,
                endLine,
                depth: 1
              });
            }
          }
        }
      }
    } else if (!matchedTop && i + 1 <= currentFnEnd) {
      const mr = routeRegisterRe.exec(line);
      if (mr && mr[1] && mr[2]) {
        const endLine = findParenCallEnd(lines, i);
        symbols.push({
          kind: "route",
          name: `${mr[1].toUpperCase()} ${mr[2]}`,
          startLine: i + 1,
          endLine,
          depth: 1
        });
      }
    } else if (!matchedTop) {
      const mt = testCaseRe.exec(line);
      if (mt && mt[1]) {
        const endLine = findParenCallEnd(lines, i);
        symbols.push({
          kind: "test",
          name: mt[1].slice(0, 64),
          startLine: i + 1,
          endLine,
          depth: i + 1 <= currentSuiteEnd ? 1 : 0
        });
      }
    }
  }
  return symbols;
}

// src/tools/outliners/markup-sfc.ts
function extractCssSymbols(lines, compactOnly = false) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  let braceDepth = 0;
  const atRuleRe = /^@(layer|media|keyframes|supports|container|font-face|theme)\b([^{;]*)/i;
  const tokenBlockRe = /^(:root\b|html(?:\[[^\]]+\]|\.[A-Za-z_-][\w-]*)?(?=\s|[,{])|\[data-theme[^\]]*\]|body\b)[^{;]*\{/;
  const sectionCommentRe = /^\/\*\s*[=\-*#]*\s*([^*/=][^*/]{1,70}?)\s*[=\-*#]*\s*\*\/$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const wasInComment = state.inBlockComment;
    if (!wasInComment && braceDepth === 0 && trimmed) {
      const cm = sectionCommentRe.exec(trimmed);
      if (cm && cm[1] && /[A-Za-z0-9\u4e00-\u9fff]/.test(cm[1])) {
        symbols.push({
          kind: "section",
          name: cm[1].trim().slice(0, 64),
          startLine: i + 1,
          endLine: i + 1,
          depth: 0
        });
      } else {
        const am = atRuleRe.exec(trimmed);
        if (am && am[1]) {
          const endLine = trimmed.includes("{") ? findBraceBlockEnd(lines, i, "css") : i + 1;
          const rest = (am[2] ?? "").trim().replace(/\s+/g, " ").slice(0, 56);
          symbols.push({
            kind: `@${am[1].toLowerCase()}`,
            name: rest || `@${am[1].toLowerCase()}`,
            startLine: i + 1,
            endLine,
            depth: 0
          });
        } else {
          const tm = tokenBlockRe.exec(trimmed);
          if (tm && tm[1]) {
            const endLine = findBraceBlockEnd(lines, i, "css");
            const header = trimmed.slice(0, trimmed.indexOf("{")).trim().replace(/\s+/g, " ").slice(0, 60);
            symbols.push({
              kind: "tokens",
              name: header || tm[1],
              startLine: i + 1,
              endLine,
              depth: 0
            });
          }
        }
      }
    }
    const { open, close } = scanBracesOnLine(line, state, "css");
    braceDepth = Math.max(0, braceDepth + open - close);
  }
  if (!compactOnly && symbols.length < 10) {
    const fallbackState = {
      inBlockComment: false,
      templateExprStack: [],
      inBacktick: false
    };
    let d = 0;
    let lastAddedLine = -999;
    const seen = new Set(symbols.map((s) => s.startLine));
    for (let i = 0; i < lines.length && symbols.length < 40; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const wasInComment = fallbackState.inBlockComment;
      if (!wasInComment && d === 0 && !seen.has(i + 1) && i - lastAddedLine >= 10 && /^[.#\[a-zA-Z*:]/.test(trimmed) && trimmed.includes("{") && !trimmed.startsWith("@")) {
        const sel = trimmed.slice(0, trimmed.indexOf("{")).trim().replace(/\s+/g, " ").slice(0, 60);
        if (sel) {
          const endLine = findBraceBlockEnd(lines, i, "css");
          symbols.push({
            kind: "rule",
            name: sel,
            startLine: i + 1,
            endLine,
            depth: 0
          });
          lastAddedLine = i;
        }
      }
      const { open, close } = scanBracesOnLine(line, fallbackState, "css");
      d = Math.max(0, d + open - close);
    }
    symbols.sort((a, b) => a.startLine - b.startLine);
  }
  return symbols;
}
var HTML_VOID_ELEMENTS = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" ")
);
var HTML_RAW_SKIP_TAGS = new Set("textarea title xmp noembed noframes".split(" "));
var HTML_SEMANTIC_TAGS = new Set(
  "head body header nav main aside section article footer form dialog template".split(" ")
);
var HTML_CONTAINER_TAGS = new Set("div ul ol table fieldset details".split(" "));
var COMPONENT_LANDMARK_RE = /^(?:[A-Z][A-Za-z0-9]*\.)?(?:[A-Z][A-Za-z0-9]*)?(?:Modal|Drawer|Dialog|Panel|Tabs?|View|Page|Form)$/;
var MAX_HTML_DEPTH = 2;
var MAX_TAG_HEADER_SCAN = 8192;
function leadingWhitespaceCols(line, tabWidth = 4) {
  let cols = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") cols += 1;
    else if (ch === "	") cols += tabWidth;
    else break;
  }
  return cols;
}
function stripLeadingCols(line, colsToStrip, tabWidth = 4) {
  if (colsToStrip <= 0) return line;
  let cols = 0;
  let idx = 0;
  while (idx < line.length && cols < colsToStrip) {
    const ch = line[idx];
    if (ch === " ") {
      cols += 1;
      idx++;
    } else if (ch === "	") {
      cols += tabWidth;
      idx++;
    } else {
      break;
    }
  }
  if (cols > colsToStrip) {
    return " ".repeat(cols - colsToStrip) + line.slice(idx);
  }
  return line.slice(idx);
}
function dedentBlockLines(lines, skipFirstLineForIndent = false) {
  const startIdx = skipFirstLineForIndent ? 1 : 0;
  let firstNonEmptyIndent = -1;
  let minPosCols = Infinity;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cols = leadingWhitespaceCols(line);
    if (firstNonEmptyIndent === -1) firstNonEmptyIndent = cols;
    if (cols > 0 && cols < minPosCols) minPosCols = cols;
  }
  if (firstNonEmptyIndent <= 0 || !Number.isFinite(minPosCols) || minPosCols <= 0) {
    return lines;
  }
  return lines.map((line, idx) => {
    if (idx < startIdx || !line.trim()) return line;
    return stripLeadingCols(line, minPosCols);
  });
}
function findMatchingBrace2(text, start, maxLookahead = 2e3) {
  const limit = Math.min(text.length, start + maxLookahead);
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let i = start; i < limit; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
function findClosingMustache(text, start, maxLookahead = 2e3) {
  const limit = Math.min(text.length, start + maxLookahead);
  let quote = null;
  let escape = false;
  for (let i = start + 2; i + 1 < limit; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "}" && text[i + 1] === "}") {
      return i;
    }
  }
  return -1;
}
function parseHtmlAttrs(attrText) {
  const attrs = /* @__PURE__ */ new Map();
  let vueSlot;
  let i = 0;
  const len = attrText.length;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrText[i])) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>"'`]/.test(attrText[i])) i++;
    const rawName = attrText.slice(nameStart, i);
    if (!rawName) {
      i++;
      continue;
    }
    const lowerName = rawName.toLowerCase();
    if (!vueSlot && rawName.startsWith("#") && rawName.length > 1) {
      vueSlot = rawName.slice(1);
    } else if (!vueSlot && lowerName.startsWith("v-slot:") && rawName.length > 7) {
      vueSlot = rawName.slice(7);
    }
    while (i < len && /\s/.test(attrText[i])) i++;
    let value = "";
    if (i < len && attrText[i] === "=") {
      i++;
      while (i < len && /\s/.test(attrText[i])) i++;
      if (i < len) {
        const ch = attrText[i];
        if (ch === '"' || ch === "'") {
          const quote = ch;
          i++;
          const valStart = i;
          while (i < len && attrText[i] !== quote) i++;
          value = attrText.slice(valStart, i);
          if (i < len) i++;
        } else if (ch === "{") {
          const endBrace = findMatchingBrace2(attrText, i);
          if (endBrace >= 0) {
            value = attrText.slice(i, endBrace + 1);
            i = endBrace + 1;
          } else {
            const valStart = i;
            while (i < len && !/[\s/>]/.test(attrText[i])) i++;
            value = attrText.slice(valStart, i);
          }
        } else {
          const valStart = i;
          while (i < len && !/[\s/>]/.test(attrText[i])) i++;
          value = attrText.slice(valStart, i);
        }
      }
    }
    if (!attrs.has(lowerName)) {
      attrs.set(lowerName, value);
    }
  }
  return { attrs, vueSlot };
}
function normalizeInlineAttr(value, maxChars) {
  if (!value) return "";
  const compact = value.replace(/\s+/g, " ").trim();
  return compact ? sliceSafeChars(compact, maxChars) : "";
}
function formatHtmlTagLabel(displayTag, lowerTag, rawAttrs, parsed) {
  if (lowerTag === "script" || lowerTag === "style") {
    const compact = normalizeInlineAttr(rawAttrs, 40);
    return compact ? `<${lowerTag} ${compact}>` : `<${lowerTag}>`;
  }
  const idVal = normalizeInlineAttr(parsed.attrs.get("id"), 36);
  if (idVal) {
    return `<${displayTag} #${idVal}>`;
  }
  const testIdVal = normalizeInlineAttr(parsed.attrs.get("data-testid"), 36);
  if (testIdVal) {
    return `<${displayTag} data-testid="${testIdVal}">`;
  }
  const roleVal = normalizeInlineAttr(parsed.attrs.get("role"), 36);
  if (roleVal) {
    return `<${displayTag} role="${roleVal}">`;
  }
  const slotVal = normalizeInlineAttr(parsed.vueSlot, 36);
  if (lowerTag === "template" && slotVal) {
    return `<template #${slotVal}>`;
  }
  return `<${displayTag}>`;
}
function isJsScriptType(typeAttr) {
  if (typeAttr === void 0) return true;
  const mime = typeAttr.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return !mime || mime === "module" || mime === "text/javascript" || mime === "application/javascript" || mime === "text/ecmascript" || mime === "application/ecmascript" || mime === "text/typescript" || mime === "ts" || mime === "tsx" || mime === "jsx";
}
function isCommentDecorChar(ch) {
  return ch === "=" || ch === "-" || ch === "*" || ch === "#" || ch === "~" || ch === ":" || ch === " " || ch === "	" || ch === "\r" || ch === "\n";
}
function extractCommentLandmark(inner) {
  let start = 0;
  let end = inner.length;
  while (start < end && isCommentDecorChar(inner[start])) start++;
  while (end > start && isCommentDecorChar(inner[end - 1])) end--;
  const cleaned = inner.slice(start, end);
  if (cleaned.length < 2 || cleaned.length > 60) return null;
  if (/[<>]/.test(cleaned)) return null;
  if (/^(?:eslint|prettier|istanbul|c8|v8|@ts-)/i.test(cleaned)) return null;
  if (!/[A-Za-z0-9\u4e00-\u9fff]/.test(cleaned)) return null;
  return cleaned;
}
function findRawBlockCloseTag(text, contentStart, lowerTag, allowLineComments) {
  const quickRe = new RegExp(`</${lowerTag}\\s*>`, "gi");
  quickRe.lastIndex = contentStart;
  if (!quickRe.exec(text)) {
    return null;
  }
  const len = text.length;
  let pos = contentStart;
  let lineStart = contentStart;
  while (lineStart > 0 && text[lineStart - 1] !== "\n") lineStart--;
  let lineEnd = -1;
  let regexCache;
  let inBlockComment = false;
  let quote = null;
  let inTemplate = false;
  const templateBraceStack = [];
  while (pos < len) {
    const ch = text[pos];
    const next = text[pos + 1];
    if (ch === "\n") {
      lineStart = pos + 1;
      lineEnd = -1;
      regexCache = void 0;
      if (quote !== null) quote = null;
      pos++;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        pos += 2;
      } else {
        pos++;
      }
      continue;
    }
    if (quote !== null) {
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === quote) quote = null;
      pos++;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === "`") {
        inTemplate = false;
        pos++;
        continue;
      }
      if (ch === "$" && next === "{") {
        inTemplate = false;
        templateBraceStack.push(0);
        pos += 2;
        continue;
      }
      pos++;
      continue;
    }
    if (ch === "<" && next === "/" && templateBraceStack.length === 0) {
      const tagEnd = pos + 2 + lowerTag.length;
      if (tagEnd < len && text.slice(pos + 2, tagEnd).toLowerCase() === lowerTag) {
        let k = tagEnd;
        while (k < len && /\s/.test(text[k])) k++;
        if (text[k] === ">") {
          return { index: pos, closeEndPos: k + 1 };
        }
      }
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      pos += 2;
      continue;
    }
    if (allowLineComments && ch === "/" && next === "/" && (lowerTag === "script" || pos === contentStart || pos === lineStart || /[\s;{}]/.test(text[pos - 1]))) {
      const nl = text.indexOf("\n", pos + 2);
      if (nl < 0) return null;
      lineStart = nl + 1;
      lineEnd = -1;
      regexCache = void 0;
      pos = nl + 1;
      continue;
    }
    if (lowerTag === "script" && ch === "/" && next !== "/" && next !== "*" && text[pos - 1] !== "<" && !isJsxSelfClosingSlash(text, pos, lineStart) && isRegexStartContext(text, pos, lineStart)) {
      if (lineEnd < 0) {
        const nl = text.indexOf("\n", pos);
        lineEnd = nl < 0 ? len : nl;
      }
      if (!regexCache) {
        regexCache = createLineRegexCache(lineEnd);
      }
      const closeSlash = findClosingRegexSlashOnLine(text, pos, lineEnd, regexCache);
      if (closeSlash >= 0) {
        pos = closeSlash + 1;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      pos++;
      continue;
    }
    if (lowerTag === "script" && ch === "`") {
      inTemplate = true;
      pos++;
      continue;
    }
    if (templateBraceStack.length > 0) {
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      } else if (ch === "}") {
        const top = templateBraceStack[templateBraceStack.length - 1];
        if (top === 0) {
          templateBraceStack.pop();
          inTemplate = true;
        } else {
          templateBraceStack[templateBraceStack.length - 1] = top - 1;
        }
      }
    }
    pos++;
  }
  return null;
}
function extractTemplateSymbols(rawLines, mode = "html") {
  if (rawLines.length === 0) return [];
  const lines = rawLines[0].startsWith("\uFEFF") ? [rawLines[0].slice(1), ...rawLines.slice(1)] : rawLines;
  const text = lines.join("\n");
  const lineStarts = new Array(lines.length);
  let acc = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    lineStarts[idx] = acc;
    acc += lines[idx].length + 1;
  }
  const offsetToLineIdx = (pos) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const symbols = [];
  const stack = [];
  const stackTagCounts = /* @__PURE__ */ new Map();
  const pushFrame = (frame) => {
    stack.push(frame);
    stackTagCounts.set(frame.lowerTag, (stackTagCounts.get(frame.lowerTag) ?? 0) + 1);
  };
  const popFrame = () => {
    const frame = stack.pop();
    const prev = stackTagCounts.get(frame.lowerTag) ?? 0;
    if (prev <= 1) stackTagCounts.delete(frame.lowerTag);
    else stackTagCounts.set(frame.lowerTag, prev - 1);
    return frame;
  };
  let emittedCount = 0;
  let noCloseSingle = false;
  let noCloseDouble = false;
  let noCloseScript = false;
  let noCloseStyle = false;
  let noCloseBodyBrace = false;
  let noCloseMustache = false;
  const noCloseRawSkip = /* @__PURE__ */ new Set();
  let nextRightBrace = text.indexOf("}");
  let nextCloseMustache = mode === "vue" ? text.indexOf("}}") : -1;
  let i = 0;
  const len = text.length;
  while (i < len) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (mode === "svelte" && !noCloseBodyBrace) {
      const bracePos = text.indexOf("{", i);
      if (bracePos >= 0 && bracePos < lt) {
        if (nextRightBrace !== -1 && nextRightBrace < bracePos) {
          nextRightBrace = text.indexOf("}", bracePos);
        }
        if (nextRightBrace === -1) {
          noCloseBodyBrace = true;
        } else if (nextRightBrace < bracePos + 2e3) {
          const endBrace = findMatchingBrace2(text, bracePos);
          if (endBrace >= 0) {
            i = endBrace + 1;
            continue;
          }
          i = bracePos + 1;
          continue;
        } else if (nextRightBrace < lt) {
          i = nextRightBrace + 1;
          continue;
        }
      }
    } else if (mode === "vue" && !noCloseMustache) {
      const mustachePos = text.indexOf("{{", i);
      if (mustachePos >= 0 && mustachePos < lt) {
        if (nextCloseMustache !== -1 && nextCloseMustache < mustachePos + 2) {
          nextCloseMustache = text.indexOf("}}", mustachePos + 2);
        }
        if (nextCloseMustache === -1) {
          noCloseMustache = true;
        } else if (nextCloseMustache < mustachePos + 2e3) {
          const endMustache = findClosingMustache(text, mustachePos);
          if (endMustache >= 0) {
            i = endMustache + 2;
            continue;
          }
          i = mustachePos + 2;
          continue;
        } else if (nextCloseMustache < lt) {
          i = nextCloseMustache + 2;
          continue;
        }
      }
    }
    i = lt;
    if (text.startsWith("<!--", i)) {
      if (text.startsWith("<!-->", i)) {
        i += 5;
        continue;
      }
      if (text.startsWith("<!--->", i)) {
        i += 6;
        continue;
      }
      const startLineIdx2 = offsetToLineIdx(i);
      const stdClose = text.indexOf("-->", i + 4);
      const bangClose = text.indexOf("--!>", i + 4);
      let closePos = -1;
      let closeLen = 3;
      if (stdClose >= 0 && (bangClose < 0 || stdClose <= bangClose)) {
        closePos = stdClose;
        closeLen = 3;
      } else if (bangClose >= 0) {
        closePos = bangClose;
        closeLen = 4;
      }
      if (closePos < 0) {
        break;
      }
      const endLineIdx = offsetToLineIdx(closePos + closeLen - 1);
      if (startLineIdx2 === endLineIdx && closeLen === 3) {
        const lineTrim = lines[startLineIdx2].trim();
        if (lineTrim.startsWith("<!--") && lineTrim.endsWith("-->") && lineTrim.indexOf("-->", 4) === lineTrim.length - 3) {
          const landmark = extractCommentLandmark(text.slice(i + 4, closePos));
          if (landmark) {
            const ln = startLineIdx2 + 1;
            symbols.push({
              kind: "section",
              name: landmark,
              startLine: ln,
              endLine: ln,
              depth: Math.min(MAX_HTML_DEPTH, emittedCount)
            });
          }
        }
      }
      i = closePos + closeLen;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const closePos = text.indexOf("]]>", i + 9);
      i = closePos < 0 ? len : closePos + 3;
      continue;
    }
    const nextCh = text[i + 1];
    if (nextCh === "?") {
      const closePi = text.indexOf("?>", i + 2);
      if (closePi >= 0) {
        i = closePi + 2;
      } else {
        const closeGt = text.indexOf(">", i + 2);
        i = closeGt >= 0 ? closeGt + 1 : len;
      }
      continue;
    }
    if (nextCh === "!") {
      let quote2 = null;
      let j2 = i + 2;
      while (j2 < len) {
        const c = text[j2];
        if (quote2) {
          if (c === quote2 || c === "\n") quote2 = null;
        } else if (c === '"' || c === "'") {
          quote2 = c;
        } else if (c === ">") {
          j2++;
          break;
        }
        j2++;
      }
      i = j2;
      continue;
    }
    if (nextCh === "/") {
      const nameStart = i + 2;
      if (nameStart >= len || !/[A-Za-z]/.test(text[nameStart])) {
        i += 2;
        continue;
      }
      let j2 = nameStart + 1;
      while (j2 < len && /[A-Za-z0-9:._-]/.test(text[j2])) j2++;
      const closeLowerTag = text.slice(nameStart, j2).toLowerCase();
      while (j2 < len && text[j2] !== ">") j2++;
      if (j2 < len && text[j2] === ">") j2++;
      const closeLine = offsetToLineIdx(Math.max(i, j2 - 1)) + 1;
      if ((stackTagCounts.get(closeLowerTag) ?? 0) > 0) {
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].lowerTag === closeLowerTag) {
            matchIdx = s;
            break;
          }
        }
        if (matchIdx >= 0) {
          for (let s = stack.length - 1; s > matchIdx; s--) {
            const unclosed = popFrame();
            if (unclosed.emitted) {
              emittedCount = Math.max(0, emittedCount - 1);
              if (unclosed.symbol) {
                unclosed.symbol.endLine = Math.max(
                  unclosed.symbol.endLine,
                  closeLine > unclosed.startLine ? closeLine - 1 : unclosed.startLine
                );
              }
            }
          }
          const matched = popFrame();
          if (matched.emitted) {
            emittedCount = Math.max(0, emittedCount - 1);
            if (matched.symbol) {
              matched.symbol.endLine = Math.max(matched.symbol.endLine, closeLine);
            }
          }
        }
      }
      i = j2;
      continue;
    }
    if (!nextCh || !/[A-Za-z]/.test(nextCh)) {
      i++;
      continue;
    }
    const tagStart = i;
    let nameEnd = i + 1;
    while (nameEnd < len && /[A-Za-z0-9:._-]/.test(text[nameEnd])) nameEnd++;
    const afterNameCh = text[nameEnd];
    if (afterNameCh !== void 0 && !/[\s/>]/.test(afterNameCh)) {
      i = nameEnd;
      continue;
    }
    const rawTag = text.slice(i + 1, nameEnd);
    const lowerTag = rawTag.toLowerCase();
    const headerLimit = Math.min(len, nameEnd + MAX_TAG_HEADER_SCAN);
    let j = nameEnd;
    let quote = null;
    let braceDepth = 0;
    let braceQuote = null;
    let braceEscape = false;
    let lastUnquotedNonWs = "";
    let foundGt = false;
    while (j < headerLimit) {
      const c = text[j];
      if (braceDepth > 0) {
        if (braceEscape) {
          braceEscape = false;
        } else if (braceQuote) {
          if (c === "\\") braceEscape = true;
          else if (c === braceQuote) braceQuote = null;
        } else if (c === '"' || c === "'" || c === "`") {
          braceQuote = c;
        } else if (c === "{") {
          braceDepth++;
        } else if (c === "}") {
          braceDepth--;
          if (braceDepth === 0) lastUnquotedNonWs = "}";
        }
        j++;
        continue;
      }
      if (quote) {
        if (c === quote) quote = null;
        j++;
        continue;
      }
      if ((c === '"' || c === "'") && lastUnquotedNonWs === "=") {
        if (c === '"' && !noCloseDouble || c === "'" && !noCloseSingle) {
          quote = c;
        }
        lastUnquotedNonWs = c;
        j++;
        continue;
      }
      if (c === "{") {
        if (nextRightBrace !== -1 && nextRightBrace < j) {
          nextRightBrace = text.indexOf("}", j);
        }
        if (nextRightBrace === -1 || nextRightBrace >= headerLimit) {
          foundGt = false;
          break;
        }
        braceDepth = 1;
        braceQuote = null;
        braceEscape = false;
        j++;
        continue;
      }
      if (c === "<") {
        foundGt = false;
        break;
      }
      if (c === "&" && text[j + 1] === "&" || c === "|" && text[j + 1] === "|" || c === "=" && text[j + 1] === ">") {
        foundGt = false;
        break;
      }
      if (c === ">") {
        foundGt = true;
        break;
      }
      if (!/\s/.test(c)) {
        lastUnquotedNonWs = c;
      }
      j++;
    }
    if (!foundGt) {
      if (j === len) {
        if (quote === '"') noCloseDouble = true;
        else if (quote === "'") noCloseSingle = true;
      }
      i = tagStart + 1;
      continue;
    }
    const gtPos = j;
    const selfClosing = lastUnquotedNonWs === "/";
    const rawAttrSlice = text.slice(
      nameEnd,
      selfClosing ? text.lastIndexOf("/", gtPos) : gtPos
    );
    const startLineIdx = offsetToLineIdx(tagStart);
    const openEndLineIdx = offsetToLineIdx(gtPos);
    const startLine = startLineIdx + 1;
    const openEndLine = openEndLineIdx + 1;
    if (HTML_RAW_SKIP_TAGS.has(lowerTag)) {
      if (selfClosing || noCloseRawSkip.has(lowerTag)) {
        i = gtPos + 1;
        continue;
      }
      const closeRe = new RegExp(`</${lowerTag}\\s*>`, "gi");
      closeRe.lastIndex = gtPos + 1;
      const closeMatch = closeRe.exec(text);
      if (closeMatch) {
        i = closeMatch.index + closeMatch[0].length;
      } else {
        noCloseRawSkip.add(lowerTag);
        i = gtPos + 1;
      }
      continue;
    }
    if (lowerTag === "script" || lowerTag === "style") {
      const parsed = parseHtmlAttrs(rawAttrSlice);
      const tagDepth = Math.min(MAX_HTML_DEPTH, emittedCount);
      const label = formatHtmlTagLabel(lowerTag, lowerTag, rawAttrSlice, parsed);
      if (selfClosing) {
        symbols.push({
          kind: lowerTag,
          name: label,
          startLine,
          endLine: openEndLine,
          depth: tagDepth
        });
        i = gtPos + 1;
        continue;
      }
      const noCloseLatch = lowerTag === "script" ? noCloseScript : noCloseStyle;
      let closeInfo = null;
      if (!noCloseLatch) {
        const styleLang = lowerTag === "style" ? parsed.attrs.get("lang")?.toLowerCase().trim() : void 0;
        const allowLineComments = lowerTag === "script" || styleLang === "scss" || styleLang === "sass" || styleLang === "less" || styleLang === "stylus" || styleLang === "styl";
        closeInfo = findRawBlockCloseTag(text, gtPos + 1, lowerTag, allowLineComments);
        if (!closeInfo) {
          if (lowerTag === "script") noCloseScript = true;
          else noCloseStyle = true;
        }
      }
      let closeStart;
      let endLine;
      let nextPos;
      if (closeInfo) {
        closeStart = closeInfo.index;
        const closeEndPos = closeInfo.closeEndPos;
        endLine = Math.max(startLine, offsetToLineIdx(closeEndPos - 1) + 1);
        nextPos = closeEndPos;
      } else if (lowerTag === "script" && parsed.attrs.has("src")) {
        closeStart = gtPos + 1;
        endLine = openEndLine;
        nextPos = gtPos + 1;
      } else {
        closeStart = len;
        endLine = Math.max(startLine, lines.length);
        nextPos = len;
      }
      symbols.push({
        kind: lowerTag,
        name: label,
        startLine,
        endLine,
        depth: tagDepth
      });
      const shouldRecurse = closeStart > gtPos + 1 && (lowerTag === "style" || !parsed.attrs.has("src") && isJsScriptType(parsed.attrs.get("type")));
      if (shouldRecurse) {
        const closeLineIdx = offsetToLineIdx(
          closeStart < len ? closeStart : Math.max(0, len - 1)
        );
        const innerLines = [];
        let innerBaseLineIdx;
        let hasFirstRest = false;
        if (openEndLineIdx === closeLineIdx) {
          innerBaseLineIdx = openEndLineIdx;
          const singleInner = text.slice(gtPos + 1, closeStart);
          if (singleInner.trim()) {
            innerLines.push(singleInner);
          }
        } else {
          const openLineEnd = openEndLineIdx + 1 < lineStarts.length ? lineStarts[openEndLineIdx + 1] - 1 : len;
          const firstRest = text.slice(gtPos + 1, openLineEnd);
          if (firstRest.trim()) {
            innerBaseLineIdx = openEndLineIdx;
            innerLines.push(firstRest.trimStart());
            hasFirstRest = true;
          } else {
            innerBaseLineIdx = openEndLineIdx + 1;
          }
          for (let li = openEndLineIdx + 1; li < closeLineIdx; li++) {
            innerLines.push(lines[li]);
          }
          if (closeStart < len) {
            const lastPrefix = text.slice(lineStarts[closeLineIdx], closeStart);
            if (lastPrefix.trim()) {
              innerLines.push(lastPrefix);
            }
          } else if (closeLineIdx >= openEndLineIdx + 1) {
            innerLines.push(lines[closeLineIdx]);
          }
        }
        if (innerLines.some((l) => l.trim().length > 0)) {
          const dedented = dedentBlockLines(innerLines, hasFirstRest);
          const innerSyms = lowerTag === "script" ? extractTsJsSymbols(dedented) : extractCssSymbols(dedented, true);
          for (const s of innerSyms) {
            const childStart = s.startLine + innerBaseLineIdx;
            const childEnd = Math.max(childStart, s.endLine + innerBaseLineIdx);
            symbols.push({
              kind: s.kind,
              name: s.name,
              startLine: childStart,
              endLine: childEnd,
              depth: Math.min(MAX_HTML_DEPTH, tagDepth + 1 + s.depth)
            });
          }
        }
      }
      i = nextPos;
      continue;
    }
    const isVoid = HTML_VOID_ELEMENTS.has(lowerTag);
    const isComponent = COMPONENT_LANDMARK_RE.test(rawTag);
    const isSemantic = HTML_SEMANTIC_TAGS.has(lowerTag);
    const isContainer = HTML_CONTAINER_TAGS.has(lowerTag);
    let shouldEmit = false;
    let emittedSymbol;
    if (isComponent || isSemantic || isContainer) {
      const parsed = parseHtmlAttrs(rawAttrSlice);
      const hasIdentityAttr = Boolean(parsed.attrs.get("id")?.trim()) || Boolean(parsed.attrs.get("data-testid")?.trim()) || Boolean(parsed.attrs.get("role")?.trim());
      const keepTemplate = lowerTag !== "template" || emittedCount === 0 || Boolean(parsed.vueSlot) || hasIdentityAttr;
      if (keepTemplate && (isComponent || isSemantic || isContainer && hasIdentityAttr)) {
        shouldEmit = true;
        const displayTag = isComponent ? rawTag : lowerTag;
        const kind = lowerTag === "template" ? "template" : isComponent ? "component" : "block";
        emittedSymbol = {
          kind,
          name: formatHtmlTagLabel(displayTag, lowerTag, rawAttrSlice, parsed),
          startLine,
          endLine: openEndLine,
          depth: Math.min(MAX_HTML_DEPTH, emittedCount)
        };
        symbols.push(emittedSymbol);
      }
    }
    if (!selfClosing && !isVoid) {
      pushFrame({
        lowerTag,
        startLine,
        emitted: shouldEmit,
        symbol: emittedSymbol
      });
      if (shouldEmit) emittedCount++;
    }
    i = gtPos + 1;
  }
  const eofLine = lines.length;
  while (stack.length > 0) {
    const frame = popFrame();
    if (frame.emitted && frame.symbol) {
      frame.symbol.endLine = Math.max(frame.symbol.endLine, eofLine);
    }
  }
  return symbols;
}
function extractHtmlSymbols(lines) {
  return extractTemplateSymbols(lines, "html");
}
function extractSfcSymbols(lines, mode) {
  const symbols = extractTemplateSymbols(lines, mode);
  return symbols.length > 0 ? symbols : extractTsJsSymbols(lines);
}
function extractAstroSymbols(rawLines) {
  if (rawLines.length === 0) return [];
  const lines = rawLines[0].startsWith("\uFEFF") ? [rawLines[0].slice(1), ...rawLines.slice(1)] : rawLines;
  let firstNonEmpty = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().length > 0) {
      firstNonEmpty = i;
      break;
    }
  }
  if (firstNonEmpty >= 0 && /^---\s*$/.test(lines[firstNonEmpty])) {
    const fmState = {
      inBlockComment: false,
      templateExprStack: [],
      inBacktick: false
    };
    let closeFence = -1;
    for (let k = firstNonEmpty + 1; k < lines.length; k++) {
      const wasInComment = fmState.inBlockComment;
      const wasInBacktick = fmState.inBacktick || fmState.templateExprStack.length > 0;
      scanBracesOnLine(lines[k], fmState, "js");
      if (!wasInComment && !wasInBacktick && /^---\s*$/.test(lines[k])) {
        closeFence = k;
        break;
      }
    }
    if (closeFence > firstNonEmpty) {
      const symbols = [
        {
          kind: "frontmatter",
          name: "---",
          startLine: firstNonEmpty + 1,
          endLine: closeFence + 1,
          depth: 0
        }
      ];
      const fmInner = lines.slice(firstNonEmpty + 1, closeFence);
      if (fmInner.some((l) => l.trim().length > 0)) {
        const dedented = dedentBlockLines(fmInner);
        const baseOffset = firstNonEmpty + 1;
        for (const s of extractTsJsSymbols(dedented)) {
          const childStart = s.startLine + baseOffset;
          const childEnd = Math.max(childStart, s.endLine + baseOffset);
          symbols.push({
            kind: s.kind,
            name: s.name,
            startLine: childStart,
            endLine: childEnd,
            depth: Math.min(MAX_HTML_DEPTH, 1 + s.depth)
          });
        }
      }
      const bodyLines = lines.map((l, idx) => idx <= closeFence ? "" : l);
      symbols.push(...extractTemplateSymbols(bodyLines, "astro"));
      return symbols;
    }
  }
  return extractTemplateSymbols(lines, "astro");
}

// src/tools/outliners/python.ts
function isPythonFStringPrefix(line, quoteIdx) {
  let k = quoteIdx - 1;
  while (k >= 0 && /[A-Za-z]/.test(line[k])) k--;
  if (k >= 0 && /[0-9_]/.test(line[k])) return false;
  const prefix = line.slice(k + 1, quoteIdx).toLowerCase();
  return prefix === "f" || prefix === "fr" || prefix === "rf";
}
function isPythonPep695TypeAlias(lines, startIdx) {
  const firstLine = lines[startIdx] ?? "";
  const m = /^([ \t]*)type\s+([A-Za-z_]\w*)\s*(\[|=)/.exec(firstLine);
  if (!m || !m[2] || !m[3]) return null;
  if (m[3] === "=") {
    return firstLine[m[0].length] === "=" ? null : m[2];
  }
  let bracket = 0;
  let quote = null;
  const maxLine = Math.min(lines.length - 1, startIdx + 8);
  for (let ln = startIdx; ln <= maxLine; ln++) {
    const text = lines[ln] ?? "";
    const fromCol = ln === startIdx ? m[0].length - 1 : 0;
    for (let c = fromCol; c < text.length; c++) {
      const ch = text[c];
      if (quote) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "[") bracket++;
      else if (ch === "]") {
        bracket--;
        if (bracket === 0) {
          for (let a = ln; a <= Math.min(lines.length - 1, ln + 2); a++) {
            const tail = a === ln ? text.slice(c + 1) : lines[a] ?? "";
            const trimmedTail = tail.replace(/#.*$/, "").trimStart();
            if (!trimmedTail) continue;
            return trimmedTail.startsWith("=") && !trimmedTail.startsWith("==") ? m[2] : null;
          }
          return null;
        }
      }
    }
  }
  return null;
}
function parsePythonMatchSubject(lines, startIdx, isContinuation) {
  const firstLine = lines[startIdx] ?? "";
  const m = /^[ \t]*match(?:\s+|\s*(?=[(\[]))(.*)$/.exec(firstLine);
  if (!m) return null;
  const chunks = [m[1] ?? ""];
  let k = startIdx + 1;
  while (k < lines.length && isContinuation[k]) {
    chunks.push(lines[k] ?? "");
    k++;
  }
  let cleaned = "";
  let bracket = 0;
  let quote = null;
  for (const rawChunk of chunks) {
    for (let c = 0; c < rawChunk.length; c++) {
      const ch = rawChunk[c];
      if (quote) {
        cleaned += ch;
        if (ch === "\\") {
          if (c + 1 < rawChunk.length) cleaned += rawChunk[c + 1];
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        quote = ch;
        cleaned += ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") bracket++;
      else if (ch === ")" || ch === "]" || ch === "}") bracket = Math.max(0, bracket - 1);
      else if (bracket === 0 && ch === "=" && rawChunk[c - 1] !== "=" && rawChunk[c - 1] !== "!" && rawChunk[c - 1] !== "<" && rawChunk[c - 1] !== ">" && rawChunk[c - 1] !== ":" && rawChunk[c + 1] !== "=") {
        return null;
      }
      cleaned += ch;
    }
    cleaned += " ";
  }
  const trimmed = cleaned.trim();
  if (!trimmed.endsWith(":") || bracket !== 0) return null;
  const subject = trimmed.slice(0, -1).replace(/\s+/g, " ").trim();
  if (!subject || /^[=:,]/.test(subject)) return null;
  return sliceSafeChars(subject, 48);
}
function extractPythonSymbols(lines) {
  const symbols = [];
  const re = /^([ \t]*)(async\s+def|def|class)\s+([A-Za-z_]\w*)/;
  const indentOf = (l) => (/^[ \t]*/.exec(l)?.[0] ?? "").replace(/\t/g, "    ").length;
  const isContinuation = new Array(lines.length).fill(false);
  const inStringContinuation = new Array(lines.length).fill(false);
  let activeQuote = null;
  let activeTripleIsFString = false;
  let activeSingleQuote = null;
  let activeSingleIsFString = false;
  let bracketDepth = 0;
  let backslashContinued = false;
  const fExprStack = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    inStringContinuation[i] = activeQuote !== null || activeSingleQuote !== null || backslashContinued;
    if (!inStringContinuation[i] && (bracketDepth > 0 || fExprStack.length > 0) && re.test(line)) {
      bracketDepth = 0;
      fExprStack.length = 0;
      const defIndent = indentOf(line);
      for (let k = i - 1; k >= 0; k--) {
        if (inStringContinuation[k]) break;
        const t = lines[k].trim();
        if (!t || t.startsWith("#")) {
          isContinuation[k] = false;
          continue;
        }
        if (t.startsWith("@") && indentOf(lines[k]) === defIndent) {
          isContinuation[k] = false;
          continue;
        }
        break;
      }
    }
    isContinuation[i] = inStringContinuation[i] || bracketDepth > 0 || fExprStack.length > 0;
    backslashContinued = false;
    let j = 0;
    while (j < line.length) {
      if (activeQuote) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (activeTripleIsFString) {
          if (line[j] === "{") {
            if (line[j + 1] === "{") {
              j += 2;
              continue;
            }
            fExprStack.push({
              quote: activeQuote,
              braceDepth: 1,
              baseBracketDepth: bracketDepth
            });
            activeQuote = null;
            activeTripleIsFString = false;
            j++;
            continue;
          }
          if (line[j] === "}" && line[j + 1] === "}") {
            j += 2;
            continue;
          }
        }
        if (line.startsWith(activeQuote, j)) {
          activeQuote = null;
          activeTripleIsFString = false;
          j += 3;
          continue;
        }
        j++;
      } else if (activeSingleQuote) {
        if (line[j] === "\\") {
          if (j === line.length - 1) {
            backslashContinued = true;
            break;
          }
          j += 2;
          continue;
        }
        if (activeSingleIsFString) {
          if (line[j] === "{") {
            if (line[j + 1] === "{") {
              j += 2;
              continue;
            }
            fExprStack.push({
              quote: activeSingleQuote,
              braceDepth: 1,
              baseBracketDepth: bracketDepth
            });
            activeSingleQuote = null;
            activeSingleIsFString = false;
            j++;
            continue;
          }
          if (line[j] === "}" && line[j + 1] === "}") {
            j += 2;
            continue;
          }
        }
        if (line[j] === activeSingleQuote) {
          activeSingleQuote = null;
          activeSingleIsFString = false;
          j++;
          continue;
        }
        j++;
      } else {
        if (line[j] === "#") break;
        if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
          activeQuote = line.startsWith('"""', j) ? '"""' : "'''";
          activeTripleIsFString = isPythonFStringPrefix(line, j);
          j += 3;
          continue;
        }
        if (line[j] === '"' || line[j] === "'") {
          activeSingleQuote = line[j] === '"' ? '"' : "'";
          activeSingleIsFString = isPythonFStringPrefix(line, j);
          j++;
          continue;
        }
        if (fExprStack.length > 0) {
          const top = fExprStack[fExprStack.length - 1];
          if (top.braceDepth === 1 && bracketDepth === top.baseBracketDepth && line[j] === ":" && line[j + 1] !== "=") {
            let specDepth = 1;
            j++;
            while (j < line.length && specDepth > 0) {
              if (line[j] === "\\") {
                j += 2;
                continue;
              }
              if (line[j] === "{") specDepth++;
              else if (line[j] === "}") specDepth--;
              j++;
            }
            if (specDepth === 0) {
              fExprStack.pop();
              if (top.quote === '"""' || top.quote === "'''") {
                activeQuote = top.quote;
                activeTripleIsFString = true;
              } else {
                activeSingleQuote = top.quote;
                activeSingleIsFString = true;
              }
            }
            continue;
          }
          if (line[j] === "{") {
            top.braceDepth++;
            bracketDepth++;
            j++;
            continue;
          }
          if (line[j] === "}") {
            if (top.braceDepth === 1) {
              fExprStack.pop();
              if (top.quote === '"""' || top.quote === "'''") {
                activeQuote = top.quote;
                activeTripleIsFString = true;
              } else {
                activeSingleQuote = top.quote;
                activeSingleIsFString = true;
              }
              j++;
              continue;
            }
            top.braceDepth--;
            bracketDepth = Math.max(0, bracketDepth - 1);
            j++;
            continue;
          }
        }
        if (line[j] === "(" || line[j] === "[" || line[j] === "{") bracketDepth++;
        else if (line[j] === ")" || line[j] === "]" || line[j] === "}") {
          bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (line[j] === "\\" && j === line.length - 1) backslashContinued = true;
        j++;
      }
    }
    if (activeSingleQuote && !backslashContinued) {
      activeSingleQuote = null;
      activeSingleIsFString = false;
    }
  }
  const raw = [];
  for (let i = 0; i < lines.length; i++) {
    if (isContinuation[i]) continue;
    const line = lines[i];
    const indent = indentOf(line);
    const m = re.exec(line);
    if (m && m[3]) {
      raw.push({
        indent,
        rawKind: m[2] === "class" ? "class" : "callable",
        name: m[3],
        defIdx: i,
        isSuiteBlock: true
      });
      continue;
    }
    const typeAliasName = isPythonPep695TypeAlias(lines, i);
    if (typeAliasName) {
      raw.push({
        indent,
        rawKind: "type",
        name: typeAliasName,
        defIdx: i,
        isSuiteBlock: false
      });
      continue;
    }
    const matchSubj = parsePythonMatchSubject(lines, i, isContinuation);
    if (matchSubj) {
      raw.push({
        indent,
        rawKind: "match",
        name: matchSubj,
        defIdx: i,
        isSuiteBlock: true
      });
    }
  }
  const extractPythonStringLiteral = (expr) => {
    const s = expr.trim();
    let idx = 0;
    if (s.length >= 2 && (s[0] === "r" || s[0] === "R" || s[0] === "u" || s[0] === "U") && (s[1] === "'" || s[1] === '"')) {
      idx = 1;
    }
    const q = s[idx];
    if (q !== "'" && q !== '"') return null;
    if (s.startsWith(q.repeat(3), idx)) return null;
    idx++;
    let out = "";
    while (idx < s.length) {
      const ch = s[idx];
      if (ch === "\\" && idx + 1 < s.length) {
        const next = s[idx + 1];
        if (next === "\n" || next === "\r") return null;
        out += ch + next;
        idx += 2;
        continue;
      }
      if (ch === q) {
        return idx === s.length - 1 && !/[\r\n\t\x00-\x1f]/.test(out) ? out : null;
      }
      if (ch === "\n" || ch === "\r" || ch === "	") return null;
      out += ch;
      idx++;
    }
    return null;
  };
  const matchPythonStringStart = (text, pos) => {
    let quoteStart = -1;
    let isFString = false;
    const ch = text[pos];
    if (ch === "'" || ch === '"') {
      quoteStart = pos;
    } else if (pos === 0 || !/[A-Za-z0-9_]/.test(text[pos - 1])) {
      const p2 = text.slice(pos, pos + 2).toLowerCase();
      if ((p2 === "rf" || p2 === "fr" || p2 === "rb" || p2 === "br") && (text[pos + 2] === "'" || text[pos + 2] === '"')) {
        quoteStart = pos + 2;
        isFString = p2.includes("f");
      } else {
        const p1 = (ch ?? "").toLowerCase();
        if ((p1 === "r" || p1 === "u" || p1 === "b" || p1 === "f") && (text[pos + 1] === "'" || text[pos + 1] === '"')) {
          quoteStart = pos + 1;
          isFString = p1 === "f";
        }
      }
    }
    if (quoteStart < 0) return null;
    const qChar = text[quoteStart];
    const triple = qChar === "'" ? "'''" : '"""';
    if (text.startsWith(triple, quoteStart)) {
      return { nextIdx: quoteStart + 3, quote: triple, isFString };
    }
    return { nextIdx: quoteStart + 1, quote: qChar, isFString };
  };
  const stepPythonLexFrame = (text, pos, stack) => {
    const top = stack[stack.length - 1];
    const ch = text[pos];
    if (top.kind === "string") {
      if (ch === "\\" && pos + 1 < text.length) {
        return pos + 2;
      }
      if (top.isFString && ch === "{") {
        if (text[pos + 1] === "{") return pos + 2;
        stack.push({ kind: "expr", braceDepth: 1, parenDepth: 0 });
        return pos + 1;
      }
      if (top.isFString && ch === "}" && text[pos + 1] === "}") {
        return pos + 2;
      }
      if (top.quote.length === 3) {
        if (text.startsWith(top.quote, pos)) {
          stack.pop();
          return pos + 3;
        }
        return pos + 1;
      }
      if (ch === top.quote) {
        stack.pop();
        return pos + 1;
      }
      if (ch === "\n" || ch === "\r") {
        stack.pop();
        return pos + 1;
      }
      return pos + 1;
    }
    if (ch === "#") {
      let next = pos + 1;
      while (next < text.length && text[next] !== "\n") next++;
      return next;
    }
    const strStart = matchPythonStringStart(text, pos);
    if (strStart) {
      stack.push({
        kind: "string",
        quote: strStart.quote,
        isFString: strStart.isFString
      });
      return strStart.nextIdx;
    }
    if (top.braceDepth === 1 && top.parenDepth === 0 && ch === ":" && text[pos + 1] !== "=") {
      let specDepth = 1;
      let next = pos + 1;
      while (next < text.length && specDepth > 0) {
        if (text[next] === "\\" && next + 1 < text.length) {
          next += 2;
          continue;
        }
        if (text[next] === "{") specDepth++;
        else if (text[next] === "}") specDepth--;
        next++;
      }
      if (specDepth === 0) {
        stack.pop();
      }
      return next;
    }
    if (ch === "(" || ch === "[") {
      top.parenDepth++;
      return pos + 1;
    }
    if (ch === ")" || ch === "]") {
      top.parenDepth = Math.max(0, top.parenDepth - 1);
      return pos + 1;
    }
    if (ch === "{") {
      top.braceDepth++;
      return pos + 1;
    }
    if (ch === "}") {
      top.braceDepth--;
      if (top.braceDepth === 0) {
        stack.pop();
      }
      return pos + 1;
    }
    return pos + 1;
  };
  const splitTopLevelPythonArgs = (argsText) => {
    const parts = [];
    const lexStack = [];
    let depth = 0;
    let start = 0;
    let k = 0;
    while (k < argsText.length) {
      if (lexStack.length > 0) {
        k = stepPythonLexFrame(argsText, k, lexStack);
        continue;
      }
      const strStart = matchPythonStringStart(argsText, k);
      if (strStart) {
        lexStack.push({
          kind: "string",
          quote: strStart.quote,
          isFString: strStart.isFString
        });
        k = strStart.nextIdx;
        continue;
      }
      const ch = argsText[k];
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (ch === "," && depth === 0) {
        const seg = argsText.slice(start, k).trim();
        if (seg) parts.push(seg);
        start = k + 1;
      }
      k++;
    }
    const tail = argsText.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  };
  const parsePythonDecorators = (rawBlock) => {
    const parsed = [];
    let i = 0;
    let atLineStart = true;
    const skipToLineEnd = () => {
      while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
      if (rawBlock[i] === "\n") i++;
      atLineStart = true;
    };
    const skipDecoratorExpression = () => {
      const lexStack = [];
      let exprDepth = 0;
      while (i < rawBlock.length) {
        if (lexStack.length > 0) {
          i = stepPythonLexFrame(rawBlock, i, lexStack);
          continue;
        }
        const cur = rawBlock[i];
        if (cur === "\n") {
          i++;
          if (exprDepth === 0) {
            atLineStart = true;
            return;
          }
          continue;
        }
        if (cur === "\r") {
          i++;
          if (rawBlock[i] === "\n") i++;
          if (exprDepth === 0) {
            atLineStart = true;
            return;
          }
          continue;
        }
        if (cur === "#") {
          while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
          continue;
        }
        if (cur === "\\") {
          if (rawBlock[i + 1] === "\n") {
            i += 2;
            continue;
          }
          if (rawBlock[i + 1] === "\r" && rawBlock[i + 2] === "\n") {
            i += 3;
            continue;
          }
          i++;
          continue;
        }
        const strStart = matchPythonStringStart(rawBlock, i);
        if (strStart) {
          lexStack.push({
            kind: "string",
            quote: strStart.quote,
            isFString: strStart.isFString
          });
          i = strStart.nextIdx;
          continue;
        }
        if (cur === "(" || cur === "[" || cur === "{") {
          exprDepth++;
        } else if (cur === ")" || cur === "]" || cur === "}") {
          exprDepth = Math.max(0, exprDepth - 1);
        }
        i++;
      }
      atLineStart = true;
    };
    while (i < rawBlock.length) {
      const ch = rawBlock[i];
      if (ch === "\n" || ch === "\r") {
        i++;
        atLineStart = true;
        continue;
      }
      if (ch === " " || ch === "	") {
        i++;
        continue;
      }
      if (ch === "#") {
        skipToLineEnd();
        continue;
      }
      if (!atLineStart || ch !== "@") {
        atLineStart = false;
        skipDecoratorExpression();
        continue;
      }
      i++;
      while (i < rawBlock.length && (rawBlock[i] === " " || rawBlock[i] === "	")) i++;
      const nameStart = i;
      while (i < rawBlock.length && /[A-Za-z0-9_.\s]/.test(rawBlock[i]) && rawBlock[i] !== "\n" && rawBlock[i] !== "\r") {
        if (rawBlock[i] === "(" || rawBlock[i] === "#") break;
        i++;
      }
      const compactName = rawBlock.slice(nameStart, i).replace(/\s+/g, "");
      if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(compactName)) {
        skipDecoratorExpression();
        continue;
      }
      while (i < rawBlock.length && (rawBlock[i] === " " || rawBlock[i] === "	")) i++;
      const nextCh = rawBlock[i];
      if (nextCh !== "(") {
        if (nextCh === void 0 || nextCh === "\n" || nextCh === "\r" || nextCh === "#") {
          parsed.push({ name: compactName });
        }
        skipDecoratorExpression();
        continue;
      }
      i++;
      let parenDepth = 1;
      const lexStack = [];
      const argChunks = [];
      let segStart = i;
      let closed = false;
      while (i < rawBlock.length && parenDepth > 0) {
        if (lexStack.length > 0) {
          i = stepPythonLexFrame(rawBlock, i, lexStack);
          continue;
        }
        const cur = rawBlock[i];
        if (cur === "#") {
          argChunks.push(rawBlock.slice(segStart, i));
          while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
          if (rawBlock[i] === "\n") {
            argChunks.push("\n");
            i++;
          }
          segStart = i;
          continue;
        }
        const strStart = matchPythonStringStart(rawBlock, i);
        if (strStart) {
          lexStack.push({
            kind: "string",
            quote: strStart.quote,
            isFString: strStart.isFString
          });
          i = strStart.nextIdx;
          continue;
        }
        if (cur === "(") {
          parenDepth++;
        } else if (cur === ")") {
          parenDepth--;
          if (parenDepth === 0) {
            argChunks.push(rawBlock.slice(segStart, i));
            i++;
            closed = true;
            break;
          }
        }
        i++;
      }
      if (closed) {
        parsed.push({ name: compactName, args: argChunks.join("") });
      }
      skipDecoratorExpression();
    }
    return parsed;
  };
  const NON_ROUTE_RECEIVER_SEGMENTS = /* @__PURE__ */ new Set([
    "mock",
    "mocker",
    "responses",
    "respx",
    "httpretty"
  ]);
  const MAX_ROUTE_PATH_LEN = 100;
  const extractPythonDecoratorDetail = (fromIdx, toIdx) => {
    if (fromIdx >= toIdx) return void 0;
    const decorators = parsePythonDecorators(lines.slice(fromIdx, toIdx).join("\n"));
    if (decorators.length === 0) return void 0;
    const tags = [];
    for (const dec of decorators) {
      const routeMatch = /^(.+)\.(route|api_route|get|post|put|delete|patch|options|head)$/.exec(
        dec.name
      );
      if (!routeMatch || dec.args === void 0) continue;
      const receiver = routeMatch[1];
      const receiverSegments = receiver.split(".");
      if (receiver === "cache" || receiverSegments.some((seg) => NON_ROUTE_RECEIVER_SEGMENTS.has(seg))) {
        continue;
      }
      const topArgs = splitTopLevelPythonArgs(dec.args);
      let routePath = null;
      let kwMethodsExpr = null;
      for (const arg of topArgs) {
        const pathKw = /^(?:path|rule)\s*=\s*([\s\S]+)$/.exec(arg);
        if (pathKw && routePath === null) {
          routePath = extractPythonStringLiteral(pathKw[1]);
        }
        const methodsKw = /^methods\s*=\s*([\[\(\{][\s\S]*[\]\)\}])$/.exec(arg);
        if (methodsKw && kwMethodsExpr === null) {
          kwMethodsExpr = methodsKw[1];
        }
      }
      if (routePath === null && topArgs[0] && !/^[A-Za-z_]\w*\s*=/.test(topArgs[0])) {
        routePath = extractPythonStringLiteral(topArgs[0]);
      }
      if (!routePath || !routePath.startsWith("/")) continue;
      const displayPath = routePath.length > MAX_ROUTE_PATH_LEN ? `${routePath.slice(0, MAX_ROUTE_PATH_LEN - 3)}...` : routePath;
      const verb = routeMatch[2];
      let methodLabel = verb === "route" || verb === "api_route" ? "" : verb.toUpperCase();
      if (!methodLabel && kwMethodsExpr) {
        const inner = kwMethodsExpr.slice(1, -1);
        const methods = splitTopLevelPythonArgs(inner).map((item) => extractPythonStringLiteral(item)).filter((val) => val !== null && /^[A-Za-z]+$/.test(val)).map((val) => val.toUpperCase());
        if (methods.length > 0) {
          methodLabel = methods.join("|");
        }
      }
      tags.push(methodLabel ? `route ${methodLabel} ${displayPath}` : `route ${displayPath}`);
      if (tags.length >= 2) break;
    }
    if (tags.length === 0) {
      for (const dec of decorators) {
        if (dec.name === "dataclass" || dec.name === "dataclasses.dataclass") {
          tags.push("@dataclass");
          break;
        }
        if (dec.name === "pytest.fixture") {
          tags.push("@pytest.fixture");
          break;
        }
      }
    }
    return tags.length > 0 ? `(${tags.join("; ")})` : void 0;
  };
  const suiteStack = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
    while (suiteStack.length > 0 && (item.defIdx + 1 > suiteStack[suiteStack.length - 1].endLine || item.indent <= suiteStack[suiteStack.length - 1].indent)) {
      suiteStack.pop();
    }
    let startIdx = item.defIdx;
    if (item.rawKind === "class" || item.rawKind === "callable") {
      const prevFloor = idx > 0 ? raw[idx - 1].defIdx : -1;
      for (let j = item.defIdx - 1; j > prevFloor; j--) {
        if (isContinuation[j] || !lines[j].trim()) continue;
        const trimmed = lines[j].trimStart();
        if (trimmed.startsWith("#")) continue;
        if (!trimmed.startsWith("@") || indentOf(lines[j]) !== item.indent) break;
        startIdx = j;
      }
    }
    let endIdx = item.defIdx;
    if (!item.isSuiteBlock) {
      while (endIdx + 1 < lines.length && isContinuation[endIdx + 1]) {
        endIdx++;
      }
    } else {
      endIdx = lines.length - 1;
      for (let j = item.defIdx + 1; j < lines.length; j++) {
        if (isContinuation[j]) continue;
        const l = lines[j];
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        if (indentOf(l) <= item.indent) {
          endIdx = j - 1;
          break;
        }
      }
      while (endIdx > item.defIdx) {
        const trimmed = lines[endIdx].trim();
        if (trimmed && !(!isContinuation[endIdx] && trimmed.startsWith("#") && indentOf(lines[endIdx]) <= item.indent)) {
          break;
        }
        endIdx--;
      }
    }
    const inClass = suiteStack.some((s) => s.kind === "class");
    const finalKind = item.rawKind === "callable" ? inClass ? "method" : "function" : item.rawKind;
    const depth = suiteStack.length > 0 ? Math.min(2, suiteStack.length) : item.indent > 0 ? 1 : 0;
    const detail = item.rawKind === "class" || item.rawKind === "callable" ? extractPythonDecoratorDetail(startIdx, item.defIdx) : void 0;
    symbols.push({
      kind: finalKind,
      name: item.name,
      startLine: startIdx + 1,
      endLine: endIdx + 1,
      depth,
      ...detail ? { detail } : {}
    });
    if (item.isSuiteBlock) {
      suiteStack.push({
        kind: finalKind,
        indent: item.indent,
        endLine: endIdx + 1
      });
    }
  }
  return symbols;
}


// src/tools/outliners/sql.ts
var MAX_SQL_HEADER_LINE_CHARS = 512;
function isSqlIdentCharCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95 || code === 36;
}
function isSqlIdentStartCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95;
}
function matchesSqlKeywordAt(line, col, kwUpper) {
  const len = kwUpper.length;
  if (col + len > line.length) return false;
  for (let k = 0; k < len; k++) {
    const c = line.charCodeAt(col + k);
    const u = c >= 97 && c <= 122 ? c - 32 : c;
    if (u !== kwUpper.charCodeAt(k)) return false;
  }
  if (col + len < line.length && isSqlIdentCharCode(line.charCodeAt(col + len))) {
    return false;
  }
  return true;
}
function stripSqlCommentsForHeader(raw) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (quote !== null) {
      out += ch;
      if (ch === quote && next === quote) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "-" && next === "-") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    out += ch;
    i++;
  }
  return out;
}
function extractSqlQualifiedName(rest) {
  const parts = [];
  let i = 0;
  const len = rest.length;
  while (i < len && parts.length < 3) {
    while (i < len && /\s/.test(rest[i])) i++;
    if (i >= len) break;
    const ch = rest[i];
    if (ch === '"' || ch === "`") {
      const q = ch;
      i++;
      let buf = "";
      while (i < len) {
        if (rest[i] === q && rest[i + 1] === q) {
          buf += q;
          i += 2;
          continue;
        }
        if (rest[i] === q) {
          i++;
          break;
        }
        buf += rest[i];
        i++;
      }
      if (!buf) break;
      parts.push(buf);
    } else if (ch === "[") {
      i++;
      const start = i;
      while (i < len && rest[i] !== "]") i++;
      const buf = rest.slice(start, i).trim();
      if (i < len && rest[i] === "]") i++;
      if (!buf) break;
      parts.push(buf);
    } else if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[\w$]/.test(rest[i])) i++;
      parts.push(rest.slice(start, i));
    } else {
      break;
    }
    let k = i;
    while (k < len && /\s/.test(rest[k])) k++;
    if (rest[k] === ".") {
      i = k + 1;
    } else {
      break;
    }
  }
  return parts.length > 0 ? parts.join(".") : null;
}
function parseSqlDdlHeader(rawHeader) {
  const cleaned = stripSqlCommentsForHeader(rawHeader).replace(/\s+/g, " ").trimStart();
  const createMatch = /^CREATE\s+(?:(?:OR\s+REPLACE|GLOBAL|LOCAL|TEMP(?:ORARY)?|UNLOGGED|EXTERNAL|VIRTUAL|MATERIALIZED|UNIQUE|FULLTEXT|SPATIAL|CLUSTERED|NONCLUSTERED|TRANSIENT|SECURE)\s+)*(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER|TYPE|SCHEMA|SEQUENCE)\b\s*(.*)$/i.exec(
    cleaned
  );
  if (createMatch && createMatch[1]) {
    const kind = createMatch[1].toLowerCase();
    let rest = (createMatch[2] ?? "").trimStart();
    for (let pass = 0; pass < 3; pass++) {
      const nextRest = rest.replace(/^CONCURRENTLY\b\s*/i, "").replace(/^IF\s+NOT\s+EXISTS\b\s*/i, "").replace(kind === "schema" ? /^AUTHORIZATION\b\s*/i : /^$/, "");
      if (nextRest === rest) break;
      rest = nextRest;
    }
    if (kind === "index" && /^ON\b\s+/i.test(rest)) {
      const tbl = extractSqlQualifiedName(rest.replace(/^ON\b\s+/i, ""));
      return tbl ? { kind, name: `on ${tbl}` } : null;
    }
    const name = extractSqlQualifiedName(rest);
    return name ? { kind, name } : null;
  }
  const alterMatch = /^ALTER\s+(?:FOREIGN\s+)?TABLE\b\s*(.*)$/i.exec(cleaned);
  if (alterMatch) {
    let rest = (alterMatch[1] ?? "").trimStart();
    for (let pass = 0; pass < 2; pass++) {
      const nextRest = rest.replace(/^IF\s+EXISTS\b\s*/i, "").replace(/^ONLY\b\s*/i, "");
      if (nextRest === rest) break;
      rest = nextRest;
    }
    const name = extractSqlQualifiedName(rest);
    return name ? { kind: "alter", name } : null;
  }
  return null;
}
function extractSqlSymbols(lines) {
  const symbols = [];
  let inBlockComment = false;
  let dollarTag = null;
  let inSingleQuote = false;
  let singleQuoteBackslash = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let parenDepth = 0;
  let beginDepth = 0;
  let caseDepth = 0;
  let atStatementStart = true;
  let activeSym = null;
  let lastCodeLine = 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let col = 0;
    let seenCodeOnLine = false;
    while (col < line.length) {
      const ch = line[col];
      const next = line[col + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          col += 2;
        } else {
          col++;
        }
        continue;
      }
      if (dollarTag !== null) {
        if (ch === "$" && line.startsWith(dollarTag, col)) {
          col += dollarTag.length;
          dollarTag = null;
          lastCodeLine = i + 1;
          seenCodeOnLine = true;
        } else {
          col++;
        }
        continue;
      }
      if (inSingleQuote) {
        if (singleQuoteBackslash && ch === "\\") {
          col += 2;
          continue;
        }
        if (ch === "'" && next === "'") {
          col += 2;
          continue;
        }
        if (ch === "'") {
          inSingleQuote = false;
          singleQuoteBackslash = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (inDoubleQuote) {
        if (ch === '"' && next === '"') {
          col += 2;
          continue;
        }
        if (ch === '"') {
          inDoubleQuote = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (inBacktick) {
        if (ch === "`" && next === "`") {
          col += 2;
          continue;
        }
        if (ch === "`") {
          inBacktick = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (/\s/.test(ch)) {
        col++;
        continue;
      }
      if (ch === "-" && next === "-") {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        col += 2;
        continue;
      }
      if (!seenCodeOnLine && atStatementStart && ch === "\\") {
        break;
      }
      if (!seenCodeOnLine && parenDepth === 0 && beginDepth === 0 && matchesSqlKeywordAt(line, col, "GO") && /^\s*(?:--.*)?$/.test(line.slice(col + 2, col + 256))) {
        if (activeSym) {
          activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
          activeSym = null;
        }
        atStatementStart = true;
        break;
      }
      if (atStatementStart || !seenCodeOnLine && parenDepth === 0 && beginDepth === 0) {
        const isDdlStart = matchesSqlKeywordAt(line, col, "CREATE") || matchesSqlKeywordAt(line, col, "ALTER");
        if (isDdlStart) {
          const headerWindow = [
            line.slice(col, col + MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 1] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 2] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 3] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS)
          ].join("\n");
          const ddl = parseSqlDdlHeader(headerWindow);
          if (ddl) {
            if (activeSym) {
              activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
            }
            activeSym = {
              kind: ddl.kind,
              name: ddl.name,
              startLine: i + 1,
              endLine: i + 1,
              depth: 0
            };
            symbols.push(activeSym);
            parenDepth = 0;
            beginDepth = 0;
            caseDepth = 0;
            atStatementStart = false;
          } else if (atStatementStart) {
            atStatementStart = false;
          }
        } else if (atStatementStart) {
          atStatementStart = false;
        }
      }
      seenCodeOnLine = true;
      lastCodeLine = i + 1;
      if (ch === "$" && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        const dm = /^\$(?:[A-Za-z_]\w*)?\$/.exec(line.slice(col, col + 64));
        if (dm) {
          dollarTag = dm[0];
          col += dm[0].length;
          continue;
        }
      }
      if ((ch === "E" || ch === "e") && next === "'" && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        inSingleQuote = true;
        singleQuoteBackslash = true;
        col += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = true;
        singleQuoteBackslash = false;
        col++;
        continue;
      }
      if (ch === '"') {
        inDoubleQuote = true;
        col++;
        continue;
      }
      if (ch === "`") {
        inBacktick = true;
        col++;
        continue;
      }
      if (ch === "(") {
        parenDepth++;
        col++;
        continue;
      }
      if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
        col++;
        continue;
      }
      if (activeSym && parenDepth === 0 && (activeSym.kind === "function" || activeSym.kind === "procedure" || activeSym.kind === "trigger") && isSqlIdentStartCode(line.charCodeAt(col)) && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        let wordEnd = col + 1;
        while (wordEnd < line.length && isSqlIdentCharCode(line.charCodeAt(wordEnd))) {
          wordEnd++;
        }
        const wordLen = wordEnd - col;
        if (wordLen === 5 || wordLen === 4 || wordLen === 3) {
          const upper = line.slice(col, wordEnd).toUpperCase();
          if (upper === "BEGIN") {
            const afterWord = line.slice(wordEnd, wordEnd + 32);
            if (!/^\s*(?:TRANSACTION\b|WORK\b)?\s*;/.test(afterWord)) {
              beginDepth++;
            }
            col = wordEnd;
            continue;
          }
          if (upper === "CASE") {
            caseDepth++;
            col = wordEnd;
            continue;
          }
          if (upper === "END") {
            const afterWord = line.slice(wordEnd, wordEnd + 32);
            const endCaseMatch = /^\s+CASE\b/i.exec(afterWord);
            if (endCaseMatch) {
              caseDepth = Math.max(0, caseDepth - 1);
              col = wordEnd + endCaseMatch[0].length;
              continue;
            }
            if (!/^\s+(?:IF|LOOP|WHILE|REPEAT)\b/i.test(afterWord)) {
              if (caseDepth > 0) {
                caseDepth--;
              } else {
                beginDepth = Math.max(0, beginDepth - 1);
              }
            }
            col = wordEnd;
            continue;
          }
        }
        col = wordEnd;
        continue;
      }
      if (ch === ";" && parenDepth === 0 && beginDepth === 0) {
        if (activeSym) {
          activeSym.endLine = i + 1;
          activeSym = null;
        }
        caseDepth = 0;
        atStatementStart = true;
        col++;
        continue;
      }
      col++;
    }
  }
  if (activeSym) {
    activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
  }
  return symbols;
}

// src/tools/outliners/yaml.ts
function extractMarkdownSymbols(lines) {
  const headings = [];
  let activeFenceChar = null;
  let activeFenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (activeFenceChar !== null) {
      const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
      if (closeMatch && closeMatch[1][0] === activeFenceChar && closeMatch[1].length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }
    const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (openMatch) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? "";
      if (marker[0] !== "`" || !info.includes("`")) {
        activeFenceChar = marker[0];
        activeFenceLen = marker.length;
        continue;
      }
    }
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
    }
  }
  return headings.map((h, idx) => {
    let endLine = lines.length;
    for (let j = idx + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        endLine = headings[j].line - 1;
        break;
      }
    }
    return {
      kind: `h${h.level}`,
      name: h.text,
      startLine: h.line,
      endLine: Math.max(h.line, endLine),
      depth: Math.min(2, h.level - 1)
    };
  });
}
var YAML_SECTION_PARENTS = new Set(
  "jobs services packages paths components environments workflows stages pipelines containers volumes networks resources definitions schemas scripts tasks targets profiles spec".split(
    " "
  )
);
var YAML_KEY_RE = /^(?:"((?:[^"\\]|\\.)+)"|'((?:[^']|'')+)'|([A-Za-z0-9_./{}-]+))\s*:(?:\s*(?:#.*)?$|\s+([\s\S]*))$/;
var YAML_BLOCK_SCALAR_TAIL_RE = /^(?:(?:![^\s]+|&[^\s]+)\s+)*[|>](?:[+-]|\d+[+-]?|[+-]\d+)?(?:\s+#.*|\s*)$/;
function extractJsonYamlSymbols(lines, isJson) {
  const symbols = [];
  if (isJson) {
    const stack = [];
    const activeSymStack = [];
    let inString = false;
    let escape = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (escape) {
          escape = false;
          continue;
        }
        if (inString) {
          if (ch === "\\") escape = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === "/" && line[c + 1] === "/") break;
        if (ch === '"') {
          if (stack.length === 1 && stack[0] === "{") {
            let endQuote = c + 1;
            let strEsc = false;
            while (endQuote < line.length) {
              const sc = line[endQuote];
              if (strEsc) strEsc = false;
              else if (sc === "\\") strEsc = true;
              else if (sc === '"') break;
              endQuote++;
            }
            if (endQuote < line.length) {
              const keyName = line.slice(c + 1, endQuote);
              let colonIdx = endQuote + 1;
              while (colonIdx < line.length && /\s/.test(line[colonIdx])) {
                colonIdx++;
              }
              if (line[colonIdx] === ":") {
                if (activeSymStack[0]) {
                  activeSymStack[0].endLine = Math.max(
                    activeSymStack[0].startLine,
                    i
                  );
                }
                const entry = {
                  kind: "key",
                  name: keyName,
                  startLine: i + 1,
                  endLine: i + 1,
                  depth: 0
                };
                symbols.push(entry);
                activeSymStack[0] = entry;
                c = colonIdx;
                continue;
              }
            }
          }
          inString = true;
          continue;
        }
        if (ch === "{" || ch === "[") {
          stack.push(ch);
          if (stack.length === 1) activeSymStack[0] = null;
        } else if (ch === "}" || ch === "]") {
          if (stack.length === 1 && activeSymStack[0]) {
            activeSymStack[0].endLine = Math.max(
              activeSymStack[0].startLine,
              i > activeSymStack[0].startLine - 1 ? i : i + 1
            );
            activeSymStack[0] = null;
          }
          stack.pop();
        } else if (ch === "," && stack.length === 1 && activeSymStack[0]) {
          activeSymStack[0].endLine = i + 1;
          activeSymStack[0] = null;
        }
      }
    }
    if (activeSymStack[0]) {
      activeSymStack[0].endLine = Math.max(
        activeSymStack[0].startLine,
        lines.length
      );
    }
    return symbols;
  }
  const rawEntries = [];
  let blockScalarBaseIndent = null;
  let flowDepth = 0;
  let multiQuote = null;
  let seqItemIndent = null;
  const scanYamlFlowFrom = (text, startCol, initialCanOpen) => {
    let lineQuote = null;
    let canOpen = initialCanOpen;
    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      if (lineQuote !== null) {
        if (lineQuote === '"' && ch === "\\") {
          c++;
          continue;
        }
        if (lineQuote === "'" && ch === "'" && text[c + 1] === "'") {
          c++;
          continue;
        }
        if (ch === lineQuote) {
          lineQuote = null;
          canOpen = false;
        }
        continue;
      }
      if (ch === " " || ch === "	") continue;
      if (ch === "#" && (c === 0 || /\s/.test(text[c - 1]))) break;
      if (canOpen && (ch === '"' || ch === "'")) {
        lineQuote = ch;
        canOpen = false;
        continue;
      }
      if (canOpen && (ch === "{" || ch === "[")) {
        flowDepth++;
        canOpen = true;
        continue;
      }
      if (ch === "}" || ch === "]") {
        flowDepth = Math.max(0, flowDepth - 1);
        canOpen = false;
        if (flowDepth === 0) break;
        continue;
      }
      if (ch === ",") {
        canOpen = true;
        continue;
      }
      if (ch === ":") {
        const next = text[c + 1];
        if (next === void 0 || /\s|[,}\]]/.test(next)) {
          canOpen = true;
          continue;
        }
      }
      canOpen = false;
    }
    if (lineQuote !== null) {
      multiQuote = lineQuote;
    }
  };
  const scanYamlValueBoundary = (valueText) => {
    let c = 0;
    const len = valueText.length;
    while (c < len) {
      while (c < len && (valueText[c] === " " || valueText[c] === "	")) c++;
      if (c >= len) return;
      const ch = valueText[c];
      if (ch === "!" || ch === "&") {
        while (c < len && valueText[c] !== " " && valueText[c] !== "	") c++;
        continue;
      }
      if (ch === "#") return;
      if (ch === '"' || ch === "'") {
        const q = ch;
        c++;
        while (c < len) {
          if (q === '"' && valueText[c] === "\\") {
            c += 2;
            continue;
          }
          if (q === "'" && valueText[c] === "'" && valueText[c + 1] === "'") {
            c += 2;
            continue;
          }
          if (valueText[c] === q) {
            return;
          }
          c++;
        }
        multiQuote = q;
        return;
      }
      if (ch === "{" || ch === "[") {
        flowDepth++;
        scanYamlFlowFrom(valueText, c + 1, true);
        return;
      }
      return;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    let indent = 0;
    let wsChars = 0;
    for (let c = 0; c < line.length; c++) {
      if (line[c] === " ") {
        indent += 1;
        wsChars++;
      } else if (line[c] === "	") {
        indent += 2;
        wsChars++;
      } else {
        break;
      }
    }
    if (blockScalarBaseIndent !== null) {
      if (!trimmed) continue;
      if (indent > blockScalarBaseIndent) continue;
      blockScalarBaseIndent = null;
    }
    if (multiQuote !== null) {
      let resumeCol = -1;
      for (let c = 0; c < line.length; c++) {
        if (multiQuote === '"' && line[c] === "\\") {
          c++;
          continue;
        }
        if (multiQuote === "'" && line[c] === "'" && line[c + 1] === "'") {
          c++;
          continue;
        }
        if (line[c] === multiQuote) {
          multiQuote = null;
          resumeCol = c + 1;
          break;
        }
      }
      if (multiQuote === null && resumeCol >= 0 && flowDepth > 0) {
        scanYamlFlowFrom(line, resumeCol, false);
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (indent === 0 && /^(?:---|\.\.\.)(?:\s+#.*|\s*)$/.test(trimmed)) {
      rawEntries.push({
        lineNum: i + 1,
        indent: 0,
        keyName: "",
        hasInlineScalarValue: false,
        isDocBoundary: true
      });
      flowDepth = 0;
      seqItemIndent = null;
      continue;
    }
    const wasInFlow = flowDepth > 0;
    const afterIndent = line.slice(wsChars);
    if (wasInFlow) {
      scanYamlFlowFrom(line, wsChars, true);
      continue;
    }
    const isSeqItem = /^-(?:\s|$)/.test(afterIndent);
    if (isSeqItem) {
      if (seqItemIndent === null || indent < seqItemIndent) {
        seqItemIndent = indent;
      }
      const seqRest = afterIndent.slice(1).trimStart();
      if (YAML_BLOCK_SCALAR_TAIL_RE.test(seqRest)) {
        blockScalarBaseIndent = indent;
        continue;
      }
      const seqKeyMatch = YAML_KEY_RE.exec(seqRest);
      if (seqKeyMatch) {
        const seqTail = (seqKeyMatch[4] ?? "").trim();
        if (YAML_BLOCK_SCALAR_TAIL_RE.test(seqTail)) {
          blockScalarBaseIndent = indent;
          continue;
        }
        scanYamlValueBoundary(seqTail);
      } else {
        scanYamlValueBoundary(seqRest);
      }
      continue;
    }
    if (seqItemIndent !== null && indent <= seqItemIndent) {
      seqItemIndent = null;
    }
    const insideSeqItem = seqItemIndent !== null && indent > seqItemIndent;
    const km = YAML_KEY_RE.exec(afterIndent);
    const matchedKey = km?.[1] || km?.[2] || km?.[3];
    const inlineTail = (km?.[4] ?? "").trim();
    if (matchedKey && YAML_BLOCK_SCALAR_TAIL_RE.test(inlineTail)) {
      if (!insideSeqItem) {
        rawEntries.push({
          lineNum: i + 1,
          indent,
          keyName: matchedKey,
          hasInlineScalarValue: true
        });
      }
      blockScalarBaseIndent = indent;
      continue;
    }
    if (matchedKey) {
      scanYamlValueBoundary(inlineTail);
      if (!insideSeqItem) {
        rawEntries.push({
          lineNum: i + 1,
          indent,
          keyName: matchedKey,
          hasInlineScalarValue: inlineTail.length > 0 && !inlineTail.startsWith("#")
        });
      }
    } else {
      scanYamlValueBoundary(afterIndent);
    }
  }
  const trimTrailingBlankYamlLine = (startLine, rawEndLine) => {
    let end = rawEndLine;
    while (end > startLine && !(lines[end - 1] ?? "").trim()) {
      end--;
    }
    return Math.max(startLine, end);
  };
  const topIndices = [];
  for (let r = 0; r < rawEntries.length; r++) {
    if (rawEntries[r].indent === 0) topIndices.push(r);
  }
  for (let t = 0; t < topIndices.length; t++) {
    const rawIdx = topIndices[t];
    const entry = rawEntries[rawIdx];
    if (entry.isDocBoundary) continue;
    const nextTopRawIdx = t + 1 < topIndices.length ? topIndices[t + 1] : -1;
    const rawBound = nextTopRawIdx >= 0 ? rawEntries[nextTopRawIdx].lineNum - 1 : lines.length;
    const parentEndLine = trimTrailingBlankYamlLine(entry.lineNum, rawBound);
    symbols.push({
      kind: "key",
      name: entry.keyName,
      startLine: entry.lineNum,
      endLine: parentEndLine,
      depth: 0
    });
    if (!entry.hasInlineScalarValue) {
      const sliceEnd = nextTopRawIdx >= 0 ? nextTopRawIdx : rawEntries.length;
      let childIndent = Infinity;
      for (let k = rawIdx + 1; k < sliceEnd; k++) {
        const cand = rawEntries[k];
        if (cand.indent > 0 && cand.indent < childIndent) {
          childIndent = cand.indent;
        }
      }
      if (Number.isFinite(childIndent)) {
        const children = rawEntries.slice(rawIdx + 1, sliceEnd).filter((c) => c.indent === childIndent);
        const parentSpan = parentEndLine - entry.lineNum;
        const shouldExpandChildren = children.length >= 2 || children.length === 1 && parentSpan >= 3 && (YAML_SECTION_PARENTS.has(entry.keyName) || parentSpan >= 6);
        if (shouldExpandChildren) {
          for (let cIdx = 0; cIdx < children.length; cIdx++) {
            const child = children[cIdx];
            const rawChildEnd = cIdx + 1 < children.length ? children[cIdx + 1].lineNum - 1 : parentEndLine;
            symbols.push({
              kind: "section",
              name: `${entry.keyName}.${child.keyName}`,
              startLine: child.lineNum,
              endLine: trimTrailingBlankYamlLine(child.lineNum, rawChildEnd),
              depth: 1
            });
          }
        }
      }
    }
  }
  return symbols;
}

// src/tools/outliners/index.ts
function cLikeDialectForExt(ext) {
  switch (ext) {
    case ".cs":
      return "csharp";
    case ".java":
      return "java";
    case ".kt":
    case ".kts":
      return "kotlin";
    case ".swift":
      return "swift";
    default:
      return "c-cpp";
  }
}
export function extractSymbolsFromLines(filePath: string, lines: readonly string[]): CodeSymbol[] {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "containerfile" || base.startsWith("containerfile.") || ext === ".dockerfile" || ext === ".containerfile") {
    return extractDockerfileSymbols(lines);
  }
  switch (ext) {
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return extractTsJsSymbols(lines);
    case ".html":
    case ".htm":
      return extractHtmlSymbols(lines);
    case ".vue":
      return extractSfcSymbols(lines, "vue");
    case ".svelte":
      return extractSfcSymbols(lines, "svelte");
    case ".astro":
      return extractAstroSymbols(lines);
    case ".css":
    case ".scss":
    case ".less":
    case ".pcss":
      return extractCssSymbols(lines);
    case ".py":
    case ".pyi":
      return extractPythonSymbols(lines);
    case ".gd":
      return extractGdScriptSymbols(lines);
    case ".go":
      return extractGoSymbols(lines);
    case ".rs":
      return extractRustSymbols(lines);
    case ".java":
    case ".kt":
    case ".kts":
    case ".cs":
    case ".swift":
    case ".c":
    case ".cc":
    case ".cpp":
    case ".cxx":
    case ".h":
    case ".hh":
    case ".hpp":
    case ".hxx":
      return extractCLikeSymbols(lines, cLikeDialectForExt(ext));
    case ".sh":
    case ".bash":
    case ".zsh":
      return extractShellSymbols(lines);
    case ".md":
    case ".mdx":
      return extractMarkdownSymbols(lines);
    case ".json":
      return extractJsonYamlSymbols(lines, true);
    case ".yaml":
    case ".yml":
      return extractJsonYamlSymbols(lines, false);
    case ".sql":
      return extractSqlSymbols(lines);
    case ".proto":
      return extractProtoSymbols(lines);
    case ".graphql":
    case ".gql":
    case ".graphqls":
      return extractGraphqlSymbols(lines);
    case ".tf":
    case ".tfvars":
    case ".hcl":
      return extractTerraformSymbols(lines);
    default:
      return extractTsJsSymbols(lines);
  }
}
export function extractSymbols(filePath: string, content: string): CodeSymbol[] {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const lines = normalized.replace(/\r\n/g, "\n").split("\n");
  return extractSymbolsFromLines(filePath, lines);
}
