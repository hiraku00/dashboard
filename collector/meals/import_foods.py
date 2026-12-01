"""日本食品標準成分表(八訂)増補2023 の Excel を読み、成分表 CSV(解析用)を作り、Portal の D1(画面の食品検索用)へ送る。

    cd collector
    python3 -m meals.import_foods 成分表.xlsx --dry-run     # CSV を作って件数と数件を表示するだけ(Portal へは送らない)
    PORTAL_URL=https://… PORTAL_SYNC_CLIENT_ID=… python3 -m meals.import_foods 成分表.xlsx

Excel は文部科学省の「日本食品標準成分表(八訂)増補2023年」の「表全体」のシート(シート番号は --sheet、既定は先頭)。出典を表記すれば利用できる。
何度実行してもよい(同じ食品番号は上書き)。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .analyze import DATA_DIR, FOODS_CSV
from .foods import FoodTableError, parse_table, read_sheet_rows, write_csv
from .portal import Portal

BATCH = 40  # POST /api/meals/foods の1リクエストの上限


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="成分表(xlsx)から CSV を作り、Portal へ送ります。")
    parser.add_argument("xlsx", help="日本食品標準成分表(八訂)増補2023 の Excel ファイル")
    parser.add_argument("--sheet", type=int, default=0, help="「表全体」のシートの番号(0 から。既定 0)")
    parser.add_argument("--dry-run", action="store_true", help="CSV だけ作り、Portal へは送らない")
    args = parser.parse_args(argv)

    try:
        foods = parse_table(read_sheet_rows(args.xlsx, args.sheet))
    except (FoodTableError, OSError) as exc:
        print(f"読み込めませんでした: {exc}", file=sys.stderr)
        return 1
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    write_csv(foods, FOODS_CSV)
    print(f"{len(foods)}件を {FOODS_CSV} に書きました。")
    for food in foods[:3]:
        print(f"  {food['food_code']} {food['name']}: {food['values']['kcal']}kcal, たんぱく質 {food['values']['protein']}g")
    if args.dry_run:
        return 0

    portal = Portal()
    sent = 0
    for start in range(0, len(foods), BATCH):
        chunk = foods[start:start + BATCH]
        result = portal.post_json("/api/meals/foods", {"foods": [{"foodCode": f["food_code"], "name": f["name"], "values": f["values"]} for f in chunk]})
        sent += int(result.get("imported", 0))
    print(f"Portal へ {sent}件を送りました。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
