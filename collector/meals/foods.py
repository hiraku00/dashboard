"""日本食品標準成分表(八訂)増補2023 の Excel(.xlsx)を読み、foods.csv にする。標準ライブラリだけ(zip と XML)。

列は Excel の見出しの「成分識別子」(ENERC_KCAL など)で探す。列の位置は決め打ちにしない。
必要な識別子が1つでも見つからなければ、黙って 0 にせず、見つかった識別子を添えて例外にする。
"""
from __future__ import annotations

import csv
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from .nutrition import NUTRIENT_KEYS, empty

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

# 栄養のキー → 成分識別子。糖質(sugar)は「炭水化物 − 食物繊維」で出すので、ここには無い
TAGNAMES = {
    "kcal": "ENERC_KCAL", "protein": "PROT-", "fat": "FAT-", "carbs": "CHOCDF-", "fiber": "FIB-", "salt": "NACL_EQ",
    "vit_a": "VITA_RAE", "vit_b1": "THIA", "vit_b2": "RIBF", "vit_b6": "VITB6A", "vit_b12": "VITB12", "vit_c": "VITC",
    "vit_d": "VITD", "vit_e": "TOCPHA", "potassium": "K", "calcium": "CA", "magnesium": "MG", "iron": "FE",
    "phosphorus": "P", "zinc": "ZN", "folate": "FOL", "cholesterol": "CHOLE",
}

CSV_COLUMNS = ["food_code", "name", *NUTRIENT_KEYS]


class FoodTableError(Exception):
    pass


def _column(reference: str) -> str:
    return re.sub(r"\d", "", reference)


def read_sheet_rows(path: str | Path, sheet_index: int = 0) -> list[dict[str, str]]:
    """xlsx の指定シートを、行ごとの {列の記号: 文字列} にする。"""
    with zipfile.ZipFile(path) as archive:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            root = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))
            for item in root.findall("m:si", NS):
                shared.append("".join(node.text or "" for node in item.iter(f"{{{NS['m']}}}t")))
        sheets = sorted(name for name in archive.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name))
        if sheet_index >= len(sheets):
            raise FoodTableError(f"シートが足りません(シート数 {len(sheets)})")
        sheet = ElementTree.fromstring(archive.read(sheets[sheet_index]))
    rows: list[dict[str, str]] = []
    for row in sheet.iter(f"{{{NS['m']}}}row"):
        cells: dict[str, str] = {}
        for cell in row.findall("m:c", NS):
            kind = cell.get("t")
            if kind == "inlineStr":
                text = "".join(node.text or "" for node in cell.iter(f"{{{NS['m']}}}t"))
            else:
                value = cell.find("m:v", NS)
                if value is None or value.text is None:
                    continue
                text = shared[int(value.text)] if kind == "s" else value.text
            cells[_column(cell.get("r", ""))] = text.strip()
        rows.append(cells)
    return rows


def parse_value(text: str | None) -> float:
    """成分表の値を数にする。Tr(微量)・- (測定していない)・空は 0。(0.1) のように括弧で囲んだ推定値は、括弧を外す。"""
    if text is None:
        return 0.0
    cleaned = text.strip().strip("()（）").strip()
    try:
        value = float(cleaned.replace(",", ""))
    except ValueError:
        return 0.0
    return value if value >= 0 else 0.0


def _find_header(rows: list[dict[str, str]], title: str) -> str:
    """見出しの文字(空白を除いて前方一致)がある列の記号。表の先頭の数行だけを見る。"""
    for row in rows[:12]:
        for column, text in row.items():
            if re.sub(r"\s+", "", text).startswith(title):
                return column
    raise FoodTableError(f"「{title}」の見出しが見つかりません。")


def parse_table(rows: list[dict[str, str]]) -> list[dict]:
    """シートの行から、食品の一覧 [{food_code, name, values}] を作る。"""
    tag_row = next((row for row in rows if "ENERC_KCAL" in row.values()), None)
    if tag_row is None:
        raise FoodTableError("成分識別子(ENERC_KCAL など)の見出しの行が見つかりません。八訂増補2023の「表全体」のシートを指定してください。")
    column_of = {tag: column for column, tag in tag_row.items()}
    missing = [tag for tag in TAGNAMES.values() if tag not in column_of]
    if missing:
        raise FoodTableError(f"成分識別子が見つかりません: {', '.join(missing)}(見つかったもの: {', '.join(sorted(column_of)[:60])})")
    # 食品番号・食品名の列は、見出しの文字で探す。実物の見出しは「食　品　番　号ショクヒンバンゴウ」のように
    # 全角の空白とふりがなが付き、食品番号と食品名は別の行にあるので、空白を除いて前方一致で、行をまたいで探す
    code_column = _find_header(rows, "食品番号")
    name_column = _find_header(rows, "食品名")
    foods: list[dict] = []
    for row in rows:
        code = re.sub(r"\.0$", "", row.get(code_column, "")).strip()
        if not re.fullmatch(r"\d{5}", code):
            continue
        values = empty()
        for key, tag in TAGNAMES.items():
            values[key] = parse_value(row.get(column_of[tag]))
        values["sugar"] = max(0.0, values["carbs"] - values["fiber"])
        name = re.sub(r"\s+", " ", row.get(name_column, "")).strip()
        if name:
            foods.append({"food_code": code, "name": name, "values": values})
    if not foods:
        raise FoodTableError("食品の行が1件も見つかりませんでした。")
    return foods


def write_csv(foods: list[dict], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(CSV_COLUMNS)
        for food in foods:
            writer.writerow([food["food_code"], food["name"], *(round(food["values"][key], 4) for key in NUTRIENT_KEYS)])


def load_csv(path: str | Path) -> dict[str, dict]:
    """foods.csv を {食品番号: {"name", "values"}} にする。"""
    foods: dict[str, dict] = {}
    with open(path, encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            foods[row["food_code"]] = {"name": row["name"], "values": {key: float(row.get(key) or 0) for key in NUTRIENT_KEYS}}
    return foods


def write_index(foods: dict[str, dict], path: str | Path) -> None:
    """Claude が Grep で探すための、軽い一覧(食品番号 + 名前だけ)。"""
    with open(path, "w", encoding="utf-8") as handle:
        for code, food in foods.items():
            handle.write(f"{code}\t{food['name']}\n")
