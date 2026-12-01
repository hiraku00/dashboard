"""栄養の計算(純粋な関数だけ)。Claude は「何が何グラム」までを答え、数値は成分表から、ここで掛け算して出す。

キーと単位は app/lib/meal-nutrients.ts の NUTRIENTS と同じ(両方を変えること)。値は100gあたり(per100)か、その量あたり。
"""
from __future__ import annotations

NUTRIENT_KEYS = [
    "kcal", "protein", "fat", "carbs", "sugar", "fiber", "salt",
    "vit_a", "vit_b1", "vit_b2", "vit_b6", "vit_b12", "vit_c", "vit_d", "vit_e",
    "potassium", "calcium", "magnesium", "iron",
]

# 調理で足す油の量(材料の重さに対する割合)。選んだ食品が「生」「ゆで」「めし」のような素の食品のときだけ使う。
# 成分表の「素揚げ」「フライ」「いため」のように、油がもう入っている食品を選んだときは none にする(油の二重計上を防ぐ)。
COOKING_OIL_RATIO = {"none": 0.0, "pan_fried": 0.04, "stir_fried": 0.05, "deep_fried": 0.12}

# 足す油は調合油(サラダ油)。100gあたりのエネルギーと脂質だけを使う
OIL_PER100 = {"kcal": 921.0, "fat": 100.0}
OIL_LABEL = "調理油(推定)"

# 食塩相当量(g) = ナトリウム(mg) × 2.54 ÷ 1000
SALT_PER_SODIUM_MG = 2.54 / 1000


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


def compute_dish(dish: dict, foods: dict[str, dict]) -> dict:
    """1つの料理(材料の並び)から、Portal の品目(items[])の形を作る。

    foods は {食品番号: {"name": 名前, "values": {キー: 100gあたり}}}。成分表に無い番号があれば UnknownFood。
    """
    missing = unknown_codes([dish], foods)
    if missing:
        raise UnknownFood(missing)
    total = empty()
    ingredients: list[dict] = []
    grams = 0.0
    oil_grams = 0.0
    for ingredient in dish["ingredients"]:
        amount = float(ingredient["grams"])
        food = foods[str(ingredient["food_code"]).strip()]
        add(total, scale(food["values"], amount))
        grams += amount
        oil_grams += amount * COOKING_OIL_RATIO.get(ingredient.get("cooking") or "none", 0.0)
        ingredients.append({"label": str(ingredient.get("label") or food["name"])[:100], "grams": round(amount, 1), "foodCode": str(ingredient["food_code"]).strip()})
    if oil_grams > 0:
        add(total, scale(OIL_PER100, oil_grams))
        grams += oil_grams
        ingredients.append({"label": OIL_LABEL, "grams": round(oil_grams, 1), "foodCode": None})
    # 包装の栄養表示は、材料からの推定より確か。表示にある項目だけ置き換える
    from_label = label_override(total, dish.get("label"))
    confidence = dish.get("confidence")
    return {
        "name": str(dish["name"])[:100],
        "nameTh": str(dish.get("name_th") or "")[:100],
        "grams": round(grams, 1),
        "source": "label" if from_label else "estimate",
        "confidence": float(confidence) if isinstance(confidence, (int, float)) else None,
        "portionNote": str(dish.get("portion_note") or "")[:200],
        "per100": per100_from_total(total, grams),
        "ingredients": ingredients,
    }
