"""栄養の計算(純粋な関数だけ)。Claude は「何が何グラム」までを答え、数値は成分表から、ここで掛け算して出す。

キーと単位は app/lib/meal-nutrients.ts の NUTRIENTS と同じ(両方を変えること)。値は100gあたり(per100)か、その量あたり。
油・砂糖・調味料は、Claude が材料として(食品番号と量を明示して)答える。以前の「材料の重さ × 割合で油を足す」やり方はやめた
(料理による油の差を表せず、成分表の調合油の値とも食い違っていたため)。
"""
from __future__ import annotations

NUTRIENT_KEYS = [
    "kcal", "protein", "fat", "carbs", "sugar", "fiber", "salt",
    "vit_a", "vit_b1", "vit_b2", "vit_b6", "vit_b12", "vit_c", "vit_d", "vit_e",
    "potassium", "calcium", "magnesium", "iron",
    "phosphorus", "zinc", "folate", "cholesterol",
]

# 食塩相当量(g) = ナトリウム(mg) × 2.54 ÷ 1000
SALT_PER_SODIUM_MG = 2.54 / 1000

COOKING = ["none", "stir_fry", "pan_fry", "deep_fry", "boil", "grill", "raw"]
ROLES = ["main", "side", "oil", "sauce", "sugar", "seasoning", "drink"]
BASES = ["recipe", "photo", "memo", "history", "label"]


def empty() -> dict[str, float]:
    return {key: 0.0 for key in NUTRIENT_KEYS}


def scale(per100: dict[str, float], grams: float) -> dict[str, float]:
    return {key: per100.get(key, 0.0) * grams / 100.0 for key in NUTRIENT_KEYS}


def add(total: dict[str, float], other: dict[str, float]) -> None:
    for key in NUTRIENT_KEYS:
        total[key] += other.get(key, 0.0)


def per100_from_total(total: dict[str, float], grams: float) -> dict[str, float]:
    if grams <= 0:
        return empty()
    return {key: round(total[key] * 100.0 / grams, 3) for key in NUTRIENT_KEYS}


class UnknownFood(Exception):
    """成分表に無い食品番号が、解析結果に入っていた。"""

    def __init__(self, codes: list[str]):
        super().__init__(f"成分表に無い食品番号: {', '.join(codes)}")
        self.codes = codes


def unknown_codes(dishes: list[dict], foods: dict[str, dict]) -> list[str]:
    """解析結果の中の、成分表に無い食品番号(重複なし、出てきた順)。"""
    missing: list[str] = []
    for dish in dishes:
        for ingredient in dish.get("ingredients", []):
            code = str(ingredient.get("food_code", "")).strip()
            if code not in foods and code not in missing:
                missing.append(code)
    return missing


def label_override(total: dict[str, float], label: dict | None) -> bool:
    """包装の栄養表示(食べた分の数値)があれば、その項目だけ合計を置き換える。置き換えたら True。

    表示は項目が少ない(エネルギー・たんぱく質・脂質・炭水化物・糖・食物繊維・ナトリウム)ので、残りの項目は材料からの推定のまま。
    """
    if not label:
        return False
    used = False
    for key in ("kcal", "protein", "fat", "carbs", "sugar", "fiber"):
        value = label.get(key)
        if isinstance(value, (int, float)) and value >= 0:
            total[key] = float(value)
            used = True
    sodium = label.get("sodium_mg")
    if isinstance(sodium, (int, float)) and sodium >= 0:
        total["salt"] = float(sodium) * SALT_PER_SODIUM_MG
        used = True
    # 糖質は「炭水化物 − 食物繊維」で出す(成分表の取り込みと同じ式)。表示に糖質(糖)が無く、炭水化物だけあるとき
    if label.get("sugar") is None and isinstance(label.get("carbs"), (int, float)):
        total["sugar"] = max(0.0, total["carbs"] - total["fiber"])
    return used


def eaten_ratio(dish: dict) -> float:
    """食べた割合(0〜1)。無い・範囲外は 1。"""
    value = dish.get("eaten_ratio")
    if isinstance(value, (int, float)) and 0 <= value <= 1:
        return float(value)
    return 1.0


def _text(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def compute_dish(dish: dict, foods: dict[str, dict]) -> dict:
    """1つの料理(材料の並び)から、Portal の品目(items[])の形を作る。

    材料の grams は「作った量」で、食べた量は eaten_ratio を掛けて出す(品目の grams・材料の grams は食べた量)。
    foods は {食品番号: {"name": 名前, "values": {キー: 100gあたり}}}。成分表に無い番号があれば UnknownFood。
    """
    missing = unknown_codes([dish], foods)
    if missing:
        raise UnknownFood(missing)
    ratio = eaten_ratio(dish)
    total = empty()
    ingredients: list[dict] = []
    grams = 0.0
    for ingredient in dish["ingredients"]:
        amount = float(ingredient["grams"]) * ratio
        food = foods[str(ingredient["food_code"]).strip()]
        add(total, scale(food["values"], amount))
        grams += amount
        ingredients.append({"label": _text(ingredient.get("label") or food["name"], 100), "grams": round(amount, 1), "foodCode": str(ingredient["food_code"]).strip()})
    # 包装の栄養表示(食べた分)は、材料からの推定より確か。表示にある項目だけ置き換える
    from_label = label_override(total, dish.get("label"))
    confidence = dish.get("confidence")
    return {
        "name": _text(dish["name"], 100),
        "nameTh": _text(dish.get("name_th"), 100),
        "grams": round(grams, 1),
        "source": "label" if from_label else "estimate",
        "confidence": float(confidence) if isinstance(confidence, (int, float)) else None,
        "portionNote": _text(dish.get("portion_basis"), 200),
        "per100": per100_from_total(total, grams),
        "ingredients": ingredients,
        "detail": {
            "observations": _text(dish.get("observations"), 600),
            "portionBasis": _text(dish.get("portion_basis"), 600),
            "alternatives": [_text(a, 100) for a in (dish.get("alternatives") or [])[:5] if _text(a, 100)],
            "dishRef": _text(dish.get("dish_ref"), 60),
            "eatenRatio": ratio,
            "cooking": dish.get("cooking") if dish.get("cooking") in COOKING else "",
            "flags": [],
        },
        # 確認用(Portal には送らない): 作った量あたりのエネルギー
        "_kcal_made": (total["kcal"] / ratio) if ratio > 0 else 0.0,
    }


def kcal_of(item: dict) -> float:
    """品目(compute_dish の結果)の、食べた分のエネルギー(kcal)。"""
    return item["per100"]["kcal"] * item["grams"] / 100.0
