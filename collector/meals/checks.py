"""計算したあとの確認(純粋な関数だけ)。Claude の答えが、料理としてありえない量になっていないかを確かめる。

見つかった問題は、1回だけ Claude に聞き直す(analyze.py)。それでも直らなければ、そのまま保存して、品目に注意(flags)を付け、
確からしさを下げる。画面に「要確認」として出す。
"""
from __future__ import annotations

import csv
from pathlib import Path

# 材料1つあたりの上限(g。作った量)。これを超えるのは、桁の間違いか、器の大きさの見誤り
ROLE_LIMIT_G = {"main": 700.0, "side": 400.0, "oil": 40.0, "sauce": 80.0, "sugar": 40.0, "seasoning": 40.0, "drink": 1000.0}

FRY_METHODS = {"stir_fry", "pan_fry", "deep_fry"}
# 選んだ食品の名前に、これらが入っていれば、油がもう入っている食品(油を別に足さなくてよい)
OILY_FOOD_WORDS = ("揚げ", "フライ", "いため", "炒め", "ソテー", "天ぷら", "油", "バター", "マーガリン")

# 標準のエネルギーの範囲(dishes.tsv)の、この倍の外は「範囲外」とみなす
RANGE_LOW = 0.6
RANGE_HIGH = 1.6
FLAG_CONFIDENCE_FACTOR = 0.6


def load_dishes(path: str | Path) -> dict[str, dict]:
    """dishes.tsv を {dish_id: {kcal_min, kcal_max, name_ja}} にする。無ければ空。"""
    path = Path(path)
    if not path.exists():
        return {}
    dishes: dict[str, dict] = {}
    with open(path, encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            try:
                dishes[row["dish_id"]] = {"name_ja": row["name_ja"], "kcal_min": float(row["kcal_min"]), "kcal_max": float(row["kcal_max"])}
            except (KeyError, ValueError):
                continue
    return dishes


def check_dish(dish: dict, item: dict, foods: dict[str, dict], dishes: dict[str, dict]) -> list[str]:
    """料理1つの問題の一覧(無ければ空)。dish は Claude の答え、item は compute_dish の結果。"""
    name = item["name"]
    problems: list[str] = []
    for ingredient in dish.get("ingredients", []):
        role = ingredient.get("role") or "main"
        limit = ROLE_LIMIT_G.get(role)
        if limit is not None and float(ingredient["grams"]) > limit:
            problems.append(f"「{name}」の「{ingredient.get('label')}」が {float(ingredient['grams']):.0f}g(役割 {role} の上限は {limit:.0f}g)です。量の単位か器の大きさを見直してください。")
    if dish.get("cooking") in FRY_METHODS:
        has_oil = any(ing.get("role") == "oil" for ing in dish.get("ingredients", []))
        oily_food = any(any(word in foods[str(ing["food_code"]).strip()]["name"] for word in OILY_FOOD_WORDS) for ing in dish.get("ingredients", []) if str(ing.get("food_code", "")).strip() in foods)
        if not has_oil and not oily_food:
            problems.append(f"「{name}」は炒め物・揚げ物(cooking: {dish['cooking']})ですが、調理油が材料にありません。調合油などを role: oil で、量を入れてください。")
    ref = dishes.get(str(dish.get("dish_ref") or ""))
    if ref:
        kcal = item.get("_kcal_made", 0.0)
        low, high = ref["kcal_min"] * RANGE_LOW, ref["kcal_max"] * RANGE_HIGH
        if kcal < low or kcal > high:
            problems.append(
                f"「{name}」(標準レシピ {dish['dish_ref']})のエネルギーが約 {kcal:.0f}kcal で、標準の {ref['kcal_min']:.0f}〜{ref['kcal_max']:.0f}kcal から外れています。"
                "量・材料を見直すか、外れる理由(メモや写真から分かること)を assumptions に書いてください。")
    return problems


def apply_flags(item: dict, problems: list[str]) -> None:
    """直らなかった問題を、品目の注意(flags)にして、確からしさを下げる。"""
    if not problems:
        return
    item["detail"]["flags"] = [p[:200] for p in problems[:6]]
    if item.get("confidence") is not None:
        item["confidence"] = round(item["confidence"] * FLAG_CONFIDENCE_FACTOR, 3)
