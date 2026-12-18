#!/usr/bin/env python
"""测试用例 Excel 交付前自动化自检门控（结构/14列/枚举/反向占比/零库表/模糊词/LibreOffice公式重算）。

用法:
    python lint_testcase_xlsx.py 测试用例.xlsx --mode pure --recalc
    python lint_testcase_xlsx.py 测试用例_V2.xlsx --mode calibrated --recalc
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import openpyxl

STANDARD_HEADERS = [
    "序号",
    "模块(*)",
    "功能(*)",
    "用例名称(*)",
    "前置条件(*)",
    "操作步骤(*)",
    "预期结果（*）",
    "输出结果",
    "测试结果（*）",
    "优先级",
    "结果描述",
    "测试人员",
    "测试环境",
    "测试时间",
]

REQUIRED_COL_INDICES = (1, 2, 3, 4, 5, 6, 7, 10)  # 序号..预期结果 + 优先级
VALID_PRIORITIES = {"高", "中", "低"}
VALID_RESULTS = {"", "OK", "NO"}
FORMULA_ERROR_TOKENS = ("#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#N/A", "#NUM!", "Err:")

# 纯需求模式禁止出现的库表/字段/类型/数字状态码模式
DB_LEAK_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("数据库表名(TB_/tb_/sys_/t_)", re.compile(r"\b(?:TB|tb|sys|biz|ods|dwd)_[A-Za-z0-9_]{2,}\b")),
    ("SQL字段类型定义", re.compile(r"\b(?:VARCHAR2?|NVARCHAR|NUMBER|DECIMAL|TINYINT|BIGINT|DATETIME|TIMESTAMP)\s*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?", re.IGNORECASE)),
    ("状态数字码表达式", re.compile(r"\b[A-Za-z_]*(?:status|state|flag|type|deleted)\s*[:=!]=\s*-?\d+|\b[A-Za-z_]*(?:Status|State|Flag)\s*=\s*-?\d+")),
    ("数据库蛇形字段名", re.compile(r"\b[a-z][a-z0-9]*_(?:id|code|status|state|flag|time|date|type|amount|price|name|no|num|deleted)\b")),
]

# 模糊预期与空泛动作词告警模式
VAGUE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("模糊预期词", re.compile(r"(?:功能正常|显示正常|正常显示|没问题|无问题|符合预期|一切正常|looks?\s+right|works?\s+correctly)", re.IGNORECASE)),
    ("无界等待词", re.compile(r"(?:等待一会儿|过一段时间|稍等片刻|wait\s+a\s+bit)", re.IGNORECASE)),
    ("含糊动作/数据词", re.compile(r"(?:随便点|测试一下|输入一些数据|填个非法值|上传一个大文件)")),
]


def find_soffice() -> str | None:
    for name in ("soffice.exe", "soffice", "libreoffice"):
        resolved = shutil.which(name)
        if resolved:
            return resolved
    for guess in (
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    ):
        if Path(guess).exists():
            return guess
    return None


def recalc_with_libreoffice(path: Path, timeout: int = 180) -> tuple[bool, str]:
    soffice = find_soffice()
    if not soffice:
        return False, "未找到 LibreOffice (soffice.exe)"

    with tempfile.TemporaryDirectory(prefix="tc-lint-recalc-") as tmp:
        tmp_dir = Path(tmp)
        out_dir = tmp_dir / "out"
        profile_dir = tmp_dir / "profile"
        out_dir.mkdir(parents=True, exist_ok=True)
        profile_dir.mkdir(parents=True, exist_ok=True)

        cmd = [
            soffice,
            "--headless",
            "--nologo",
            "--norestore",
            f"-env:UserInstallation={profile_dir.as_uri()}",
            "--convert-to",
            "xlsx:Calc MS Excel 2007 XML",
            "--outdir",
            str(out_dir),
            str(path),
        ]
        try:
            proc = subprocess.run(
                cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout
            )
        except subprocess.TimeoutExpired:
            return False, f"LibreOffice 重算超时（>{timeout}s）"

        produced = out_dir / f"{path.stem}.xlsx"
        if proc.returncode != 0 or not produced.exists():
            detail = (proc.stderr or proc.stdout or "").strip()
            return False, f"LibreOffice 转换失败（exit={proc.returncode}）: {detail}"

        shutil.copyfile(produced, path)
    return True, soffice


def is_error_value(val: object) -> bool:
    if not isinstance(val, str):
        return False
    return any(tok in val for tok in FORMULA_ERROR_TOKENS)


def lint_workbook(
    path: Path,
    mode: str,
    min_negative_ratio: float,
    do_recalc: bool,
    timeout: int,
) -> dict:
    errors: list[dict] = []
    warnings: list[dict] = []

    recalc_info: dict = {"executed": False}
    if do_recalc:
        ok, detail = recalc_with_libreoffice(path, timeout=timeout)
        recalc_info = {"executed": True, "ok": ok, "detail": detail}
        if not ok:
            errors.append({"rule": "recalc", "message": detail})

    wb_f = openpyxl.load_workbook(path, data_only=False)
    wb_v = openpyxl.load_workbook(path, data_only=True)

    sheets = wb_f.sheetnames
    if "按角色覆盖总览" in sheets:
        warnings.append({"rule": "structure", "message": "存在冗余『按角色覆盖总览』工作表，按当前约定建议去除"})
    if "字段说明" not in sheets:
        warnings.append({"rule": "structure", "message": "缺少末页『字段说明』工作表"})

    role_sheets = [s for s in sheets if s not in ("按角色覆盖总览", "字段说明")]
    if not role_sheets:
        errors.append({"rule": "structure", "message": "未找到任何角色测试用例工作表"})

    total_cases = 0
    positive_cases = 0
    negative_cases = 0
    untagged_cases = 0
    role_stats: list[dict] = []

    for sname in role_sheets:
        ws = wb_f[sname]
        headers = [ws.cell(row=1, column=c).value for c in range(1, 15)]
        if headers != STANDARD_HEADERS:
            errors.append(
                {
                    "rule": "headers",
                    "sheet": sname,
                    "message": f"14列表头不完全匹配标准模板，实际={headers}",
                }
            )
            continue

        expected_seq = 1
        s_total = s_pos = s_neg = 0

        for row_idx in range(2, ws.max_row + 1):
            row_vals = [ws.cell(row=row_idx, column=c).value for c in range(1, 15)]
            if all(v is None or str(v).strip() == "" for v in row_vals):
                continue

            total_cases += 1
            s_total += 1

            # 1. 必填列检查
            for col_idx in REQUIRED_COL_INDICES:
                val = row_vals[col_idx - 1]
                if val is None or str(val).strip() == "":
                    errors.append(
                        {
                            "rule": "required",
                            "sheet": sname,
                            "row": row_idx,
                            "column": STANDARD_HEADERS[col_idx - 1],
                            "message": "必填列为空",
                        }
                    )

            # 2. 序号连续检查
            seq_val = row_vals[0]
            try:
                seq_int = int(seq_val)
                if seq_int != expected_seq:
                    errors.append(
                        {
                            "rule": "sequence",
                            "sheet": sname,
                            "row": row_idx,
                            "message": f"序号不连续：期望 {expected_seq}，实际 {seq_val}",
                        }
                    )
                    expected_seq = seq_int + 1
                else:
                    expected_seq += 1
            except (TypeError, ValueError):
                errors.append(
                    {
                        "rule": "sequence",
                        "sheet": sname,
                        "row": row_idx,
                        "message": f"序号非整数: {seq_val!r}",
                    }
                )

            # 3. 优先级与测试结果枚举检查
            priority = str(row_vals[9] or "").strip()
            if priority not in VALID_PRIORITIES:
                errors.append(
                    {
                        "rule": "enum_priority",
                        "sheet": sname,
                        "row": row_idx,
                        "message": f"优先级非法: {priority!r}（仅允许 高/中/低）",
                    }
                )

            test_res = str(row_vals[8] or "").strip()
            if test_res not in VALID_RESULTS:
                errors.append(
                    {
                        "rule": "enum_result",
                        "sheet": sname,
                        "row": row_idx,
                        "message": f"测试结果非法: {test_res!r}（仅允许留空 / OK / NO）",
                    }
                )

            # 4. 正/反向前缀统计
            name_text = str(row_vals[3] or "").strip()
            if name_text.startswith("[正向]"):
                positive_cases += 1
                s_pos += 1
            elif name_text.startswith("[反向]"):
                negative_cases += 1
                s_neg += 1
            else:
                untagged_cases += 1
                errors.append(
                    {
                        "rule": "prefix",
                        "sheet": sname,
                        "row": row_idx,
                        "message": f"用例名称缺少 [正向] 或 [反向] 前缀: {name_text[:40]}",
                    }
                )

            # 5. 纯需求模式零库表/字段泄漏检查
            if mode == "pure":
                for col_idx in (2, 3, 4, 5, 6, 7, 11):
                    cell_text = str(row_vals[col_idx - 1] or "")
                    if not cell_text:
                        continue
                    for label, pat in DB_LEAK_PATTERNS:
                        m = pat.search(cell_text)
                        if m:
                            errors.append(
                                {
                                    "rule": "db_leak",
                                    "sheet": sname,
                                    "row": row_idx,
                                    "column": STANDARD_HEADERS[col_idx - 1],
                                    "message": f"纯需求模式疑似泄漏{label}: {m.group(0)!r}",
                                }
                            )

            # 6. 模糊步骤与预期告警
            for col_idx in (6, 7):
                cell_text = str(row_vals[col_idx - 1] or "")
                if not cell_text:
                    continue
                for label, pat in VAGUE_PATTERNS:
                    m = pat.search(cell_text)
                    if m:
                        warnings.append(
                            {
                                "rule": "vague_text",
                                "sheet": sname,
                                "row": row_idx,
                                "column": STANDARD_HEADERS[col_idx - 1],
                                "message": f"命中{label}: {m.group(0)!r}，建议改为可观测具体描述",
                            }
                        )

        role_stats.append(
            {
                "sheet": sname,
                "total": s_total,
                "positive": s_pos,
                "negative": s_neg,
                "negative_ratio": round(s_neg / s_total, 4) if s_total else 0.0,
            }
        )

    # 7. 全局反向占比门控
    neg_ratio = (negative_cases / total_cases) if total_cases else 0.0
    if total_cases == 0:
        errors.append({"rule": "empty", "message": "工作簿中没有任何测试用例行"})
    elif neg_ratio < min_negative_ratio:
        errors.append(
            {
                "rule": "negative_ratio",
                "message": f"反向用例占比 {neg_ratio:.1%} ({negative_cases}/{total_cases}) 低于门槛 {min_negative_ratio:.0%}",
            }
        )

    # 8. 公式数量、缓存值与错误码检查
    total_formulas = 0
    cached_formulas = 0
    formula_errors: list[dict] = []

    for sname in sheets:
        ws_f = wb_f[sname]
        ws_v = wb_v[sname]
        for row in ws_f.iter_rows():
            for cell in row:
                val_f = cell.value
                val_v = ws_v[cell.coordinate].value
                if isinstance(val_f, str) and val_f.startswith("="):
                    total_formulas += 1
                    if val_v is not None:
                        cached_formulas += 1
                    if is_error_value(val_v):
                        formula_errors.append(
                            {
                                "sheet": sname,
                                "cell": cell.coordinate,
                                "formula": val_f,
                                "value": val_v,
                            }
                        )
                elif is_error_value(val_v):
                    formula_errors.append(
                        {
                            "sheet": sname,
                            "cell": cell.coordinate,
                            "formula": None,
                            "value": val_v,
                        }
                    )

    if formula_errors:
        errors.append(
            {
                "rule": "formula_error",
                "message": f"发现 {len(formula_errors)} 处公式错误",
                "details": formula_errors[:20],
            }
        )
    if do_recalc and total_formulas > 0 and cached_formulas < total_formulas:
        errors.append(
            {
                "rule": "formula_cache",
                "message": f"重算后仍有未缓存公式: {cached_formulas}/{total_formulas}",
            }
        )

    return {
        "passed": len(errors) == 0,
        "workbook": str(path),
        "mode": mode,
        "summary": {
            "role_sheets": len(role_sheets),
            "total_cases": total_cases,
            "positive_cases": positive_cases,
            "negative_cases": negative_cases,
            "untagged_cases": untagged_cases,
            "negative_ratio": round(neg_ratio, 4),
            "min_negative_ratio": min_negative_ratio,
            "total_formulas": total_formulas,
            "cached_formulas": cached_formulas,
            "formula_error_count": len(formula_errors),
            "error_count": len(errors),
            "warning_count": len(warnings),
        },
        "recalc": recalc_info,
        "roles": role_stats,
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="测试用例 Excel 自动化自检门控")
    parser.add_argument("workbook", help="待检 .xlsx 路径")
    parser.add_argument("--mode", choices=("pure", "calibrated"), default="pure", help="pure=纯需求零库表门控, calibrated=V2.x实测校准")
    parser.add_argument("--min-negative-ratio", type=float, default=0.30, help="最低反向用例占比阈值（默认 0.30）")
    parser.add_argument("--recalc", action="store_true", help="调用本机 LibreOffice 原地重算公式并校验缓存值")
    parser.add_argument("--timeout", type=int, default=180, help="LibreOffice 重算超时秒数")
    args = parser.parse_args()

    path = Path(args.workbook).expanduser().resolve()
    if not path.exists():
        print(json.dumps({"passed": False, "error": f"文件不存在: {path}"}, ensure_ascii=False))
        return 2

    report = lint_workbook(
        path=path,
        mode=args.mode,
        min_negative_ratio=args.min_negative_ratio,
        do_recalc=args.recalc,
        timeout=args.timeout,
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
