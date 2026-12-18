#!/usr/bin/env python
"""将结构化测试用例 JSON 生成公司标准 14 列按角色分 Sheet 的 Excel 工作簿。

用法:
    python build_testcase_xlsx.py input.json --out output.xlsx
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import unicodedata
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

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

COL_WIDTHS = [7, 22, 20, 38, 32, 52, 50, 16, 13, 10, 22, 12, 28, 14]

FIELD_DOCS = [
    ("序号", "测试集的顺序号，唯一性标识（每个角色工作表内从 1 开始连续递增）"),
    ("模块(*)", "根据产品的模块划分"),
    ("功能(*)", "对应系统的具体功能名称"),
    ("用例名称(*)", "用简洁的动宾短语描述，统一前置 [正向] / [反向] 标识便于评审与公式统计"),
    ("前置条件(*)", "指该用例执行前需先满足的角色、数据、开关与业务状态前提"),
    ("操作步骤(*)", "详细描述测试该用例的具体可执行操作步骤与代表性测试数据"),
    ("预期结果（*）", "该测试用例的可观测后置条件，严禁使用“正常/没问题”等模糊表述"),
    ("输出结果", "记录执行后输出的关键业务单号或数据标识（纯需求版留空）"),
    ("测试结果（*）", "执行后通过填写 OK，不通过填写 NO（未执行留空）"),
    ("优先级", "基于业务影响与失效概率定级，仅限：高 / 中 / 低"),
    ("结果描述", "测试不通过时记录缺陷现象或缺陷单号（纯需求版留空）"),
    ("测试人员", "实际执行该用例的测试人员姓名（纯需求版留空）"),
    ("测试环境", "执行所用的浏览器/终端及测试环境说明"),
    ("测试时间", "实际执行日期，建议格式 YYYY-MM-DD（纯需求版留空）"),
]

INVALID_SHEET_CHARS = re.compile(r"[\\/*?:\[\]]")

# 样式定义
FONT_FAMILY = "微软雅黑"
THIN_SIDE = Side(border_style="thin", color="D0D7DE")
BORDER_ALL = Border(left=THIN_SIDE, right=THIN_SIDE, top=THIN_SIDE, bottom=THIN_SIDE)

FILL_TITLE = PatternFill("solid", fgColor="1F4E78")
FILL_SUBTITLE = PatternFill("solid", fgColor="D9E1F2")
FILL_SECTION = PatternFill("solid", fgColor="EDF2F8")
FILL_HEADER = PatternFill("solid", fgColor="2F5597")
FILL_TOTAL = PatternFill("solid", fgColor="E9EDF4")
FILL_NEGATIVE = PatternFill("solid", fgColor="FFF2F2")
FILL_ZEBRA = PatternFill("solid", fgColor="F8FAFC")

FONT_TITLE = Font(name=FONT_FAMILY, size=14, bold=True, color="FFFFFF")
FONT_SUBTITLE = Font(name=FONT_FAMILY, size=10, italic=True, color="1F4E78")
FONT_SECTION = Font(name=FONT_FAMILY, size=11, bold=True, color="1F4E78")
FONT_HEADER = Font(name=FONT_FAMILY, size=10, bold=True, color="FFFFFF")
FONT_TOTAL = Font(name=FONT_FAMILY, size=10, bold=True, color="1F4E78")
FONT_BODY = Font(name=FONT_FAMILY, size=10, color="1F2328")
FONT_NEG_NAME = Font(name=FONT_FAMILY, size=10, bold=True, color="B42318")
FONT_HIGH = Font(name=FONT_FAMILY, size=10, bold=True, color="B42318")
FONT_MID = Font(name=FONT_FAMILY, size=10, bold=True, color="B54708")
FONT_LOW = Font(name=FONT_FAMILY, size=10, color="475467")


def sanitize_sheet_name(name: str) -> str:
    cleaned = INVALID_SHEET_CHARS.sub("_", name.strip())
    if not cleaned:
        raise ValueError("角色 sheet_name 不能为空")
    if len(cleaned) > 31:
        raise ValueError(f"sheet_name 超过 Excel 31 字符限制: {cleaned!r} ({len(cleaned)})")
    return cleaned


def visual_width(text: str) -> float:
    w = 0.0
    for ch in text:
        ea = unicodedata.east_asian_width(ch)
        if ea in ("W", "F"):
            w += 2.15
        elif ch == "\t":
            w += 4.0
        else:
            w += 1.08
    return w


def estimate_row_height(texts: list[str], widths: list[int | float], min_height: float = 26.0) -> float:
    max_lines = 1
    for text, width in zip(texts, widths):
        if not text:
            continue
        usable = max(8.0, float(width) - 2.5)
        lines = 0
        for seg in str(text).splitlines():
            lines += 1 if not seg else max(1, math.ceil(visual_width(seg) / usable))
        max_lines = max(max_lines, lines)
    return max(min_height, min(409.0, max_lines * 16.5 + 12.0))


def build_workbook(data: dict) -> tuple[Workbook, dict]:
    roles = data.get("roles")
    if not isinstance(roles, list) or not roles:
        raise ValueError("JSON 必须包含非空的 roles 列表")

    default_env = data.get("default_env", "")

    wb = Workbook()
    default_ws = wb.active

    seen_sheets: set[str] = {"字段说明"}
    role_meta: list[tuple[str, str, int]] = []
    total_cases = 0

    # 按角色创建独立工作表（不生成首页总览 Sheet）
    for role_idx, role in enumerate(roles):
        sheet_name = sanitize_sheet_name(role["sheet_name"])
        if sheet_name in seen_sheets:
            raise ValueError(f"重复或保留的 sheet_name: {sheet_name}")
        seen_sheets.add(sheet_name)

        role_desc = role.get("role_desc") or sheet_name
        cases = role.get("cases") or []
        if not isinstance(cases, list):
            raise ValueError(f"角色 {sheet_name} 的 cases 必须为列表")

        if role_idx == 0:
            ws = default_ws
            ws.title = sheet_name
        else:
            ws = wb.create_sheet(title=sheet_name)
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = f"A1:N{max(2, len(cases) + 1)}"

        # 写表头
        for col_idx, header in enumerate(STANDARD_HEADERS, start=1):
            cell = ws.cell(row=1, column=col_idx, value=header)
            cell.font = FONT_HEADER
            cell.fill = FILL_HEADER
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = BORDER_ALL
            ws.column_dimensions[get_column_letter(col_idx)].width = COL_WIDTHS[col_idx - 1]
        ws.row_dimensions[1].height = 28

        # 写用例行
        for idx, case in enumerate(cases, start=1):
            row_num = idx + 1
            name_val = str(case.get("name", "")).strip()
            is_negative = name_val.startswith("[反向]")
            priority_val = str(case.get("priority", "")).strip()

            row_values = [
                idx,
                str(case.get("module", "")).strip(),
                str(case.get("feature", "")).strip(),
                name_val,
                str(case.get("precondition", "")).strip(),
                str(case.get("steps", "")).strip(),
                str(case.get("expected", "")).strip(),
                str(case.get("output_result", "")).strip() or None,
                str(case.get("test_result", "")).strip() or None,
                priority_val,
                str(case.get("result_desc", "")).strip() or None,
                str(case.get("tester", "")).strip() or None,
                (str(case.get("env", "")).strip() if "env" in case else default_env) or None,
                str(case.get("test_time", "")).strip() or None,
            ]

            row_fill = FILL_NEGATIVE if is_negative else (FILL_ZEBRA if idx % 2 == 0 else None)

            for col_idx, val in enumerate(row_values, start=1):
                cell = ws.cell(row=row_num, column=col_idx, value=val)
                cell.border = BORDER_ALL
                if row_fill is not None:
                    cell.fill = row_fill

                if col_idx in (1, 9, 10, 12, 14):
                    cell.alignment = Alignment(horizontal="center", vertical="top", wrap_text=True)
                else:
                    cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)

                if col_idx == 4 and is_negative:
                    cell.font = FONT_NEG_NAME
                elif col_idx == 10:
                    if priority_val == "高":
                        cell.font = FONT_HIGH
                    elif priority_val == "中":
                        cell.font = FONT_MID
                    elif priority_val == "低":
                        cell.font = FONT_LOW
                    else:
                        cell.font = FONT_BODY
                else:
                    cell.font = FONT_BODY

            ws.row_dimensions[row_num].height = estimate_row_height(
                [str(v or "") for v in row_values], COL_WIDTHS
            )

        max_range_row = max(200, len(cases) + 50)
        role_meta.append((sheet_name, role_desc, max_range_row))
        total_cases += len(cases)

    # 末页：字段说明
    ws_doc = wb.create_sheet(title="字段说明")
    ws_doc.column_dimensions["A"].width = 4
    ws_doc.column_dimensions["B"].width = 18
    ws_doc.column_dimensions["C"].width = 76

    for col_idx, h in ((2, "字段名称"), (3, "字段说明与填写口径")):
        c = ws_doc.cell(row=2, column=col_idx, value=h)
        c.font = FONT_HEADER
        c.fill = FILL_HEADER
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = BORDER_ALL
    ws_doc.row_dimensions[2].height = 26

    for idx, (fname, fdesc) in enumerate(FIELD_DOCS, start=3):
        c1 = ws_doc.cell(row=idx, column=2, value=fname)
        c2 = ws_doc.cell(row=idx, column=3, value=fdesc)
        c1.font = FONT_TOTAL
        c2.font = FONT_BODY
        c1.alignment = Alignment(horizontal="left", vertical="center")
        c2.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        c1.border = BORDER_ALL
        c2.border = BORDER_ALL
        if idx % 2 == 0:
            c1.fill = FILL_ZEBRA
            c2.fill = FILL_ZEBRA
        ws_doc.row_dimensions[idx].height = 22

    summary = {
        "ok": True,
        "role_sheets": len(role_meta),
        "total_cases": total_cases,
        "sheets": wb.sheetnames,
    }
    return wb, summary


def main() -> int:
    parser = argparse.ArgumentParser(description="将结构化用例 JSON 生成公司标准 14 列按角色分 Sheet Excel")
    parser.add_argument("input_json", help="输入 JSON 文件路径")
    parser.add_argument("--out", required=True, help="输出 .xlsx 文件路径")
    args = parser.parse_args()

    src = Path(args.input_json).expanduser().resolve()
    if not src.exists():
        print(json.dumps({"ok": False, "error": f"输入文件不存在: {src}"}, ensure_ascii=False))
        return 2

    data = json.loads(src.read_text(encoding="utf-8"))
    wb, summary = build_workbook(data)

    out_path = Path(args.out).expanduser().resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)
    summary["output"] = str(out_path)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
