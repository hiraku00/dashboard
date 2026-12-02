"""食事記録(collector/meals)のテスト: 成分表の読み込み。栄養の計算・確認・解析の流れは test_meals_analysis.py。"""
import zipfile

import pytest

from meals import foods


def build_xlsx(path, rows):
    """行ごとの {列: 文字列} から、最小の xlsx を作る(インライン文字列)。"""
    def cell(ref, text):
        return f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>'
    body = "".join(f'<row r="{i}">' + "".join(cell(f"{col}{i}", text) for col, text in row.items()) + "</row>" for i, row in enumerate(rows, start=1))
    sheet = f'<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{body}</sheetData></worksheet>'
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("xl/worksheets/sheet1.xml", sheet)


def food_rows(drop_tag=None):
    tags = dict(zip([*"EFGHIJKLMNOPQRSTUVWXYZ", "AA"], foods.TAGNAMES.values()))
    if drop_tag:
        tags = {col: tag for col, tag in tags.items() if tag != drop_tag}
    cols = {tag: col for col, tag in tags.items()}

    def values(**patch):
        row = {col: "0" for col in tags}
        for tag, value in patch.items():
            if tag in cols:
                row[cols[tag]] = value
        return row
    return [
        {"B": "食品番号", "D": "食品名"},
        {**tags},
        {"A": "01", "B": "01088", "D": "水稲めし  精白米", **values(ENERC_KCAL="156", **{"PROT-": "2.5", "CHOCDF-": "35.6", "FIB-": "(0.3)", "NACL_EQ": "Tr", "VITD": "-"})},
        {"A": "12", "B": "12004", "D": "鶏卵 全卵 生", **values(ENERC_KCAL="142", **{"FAT-": "10.2"})},
        {"A": "", "B": "注記", "D": "出典"},
    ]


class TestFoodTable:
    @pytest.mark.parametrize("text,expected", [("12.5", 12.5), ("(0.3)", 0.3), ("Tr", 0.0), ("-", 0.0), ("", 0.0), ("1,234", 1234.0), (None, 0.0)])
    def test_parse_value(self, text, expected):
        assert foods.parse_value(text) == expected

    def test_reads_foods_by_tagname_and_derives_sugar(self, tmp_path):
        path = tmp_path / "t.xlsx"
        build_xlsx(path, food_rows())
        table = foods.parse_table(foods.read_sheet_rows(path))
        assert [f["food_code"] for f in table] == ["01088", "12004"]
        rice = table[0]
        assert rice["name"] == "水稲めし 精白米"
        assert rice["values"]["kcal"] == 156 and rice["values"]["fiber"] == 0.3 and rice["values"]["salt"] == 0
        assert rice["values"]["sugar"] == pytest.approx(35.3)

    def test_round_trips_through_csv_and_index(self, tmp_path):
        path = tmp_path / "t.xlsx"
        build_xlsx(path, food_rows())
        table = foods.parse_table(foods.read_sheet_rows(path))
        foods.write_csv(table, tmp_path / "foods.csv")
        loaded = foods.load_csv(tmp_path / "foods.csv")
        assert loaded["12004"]["values"]["fat"] == 10.2
        foods.write_index(loaded, tmp_path / "index.tsv")
        assert (tmp_path / "index.tsv").read_text(encoding="utf-8").splitlines() == ["01088\t水稲めし 精白米", "12004\t鶏卵 全卵 生"]

    def test_a_missing_tagname_is_an_error_not_a_zero(self, tmp_path):
        path = tmp_path / "t.xlsx"
        build_xlsx(path, food_rows(drop_tag="VITB12"))
        with pytest.raises(foods.FoodTableError, match="VITB12"):
            foods.parse_table(foods.read_sheet_rows(path))

    def test_a_sheet_without_the_headers_is_an_error(self, tmp_path):
        path = tmp_path / "t.xlsx"
        build_xlsx(path, [{"A": "x"}])
        with pytest.raises(foods.FoodTableError):
            foods.parse_table(foods.read_sheet_rows(path))
