"""解析待ちの食事を Portal から取り、`claude -p` で写真を読み、成分表で栄養を計算して、結果を Portal へ戻す。

    cd collector
    PORTAL_URL=https://… PORTAL_SYNC_CLIENT_ID=… python3 -m meals.analyze            # 解析待ちを最大3件(launchd が5分ごとに呼ぶ)
    python3 -m meals.analyze --local photo.jpg [--place 店名] [--type lunch]          # Portal を使わず、手元の写真を試す(結果を表示するだけ)

成分表(data/meals/foods.csv)は、先に `python3 -m meals.import_foods <成分表.xlsx>` で作る。無いときは、解析待ちを取らずに終わる。
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import shutil
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from .checks import apply_flags, check_dish, load_dishes
from .claude_runner import ClaudeError, run_claude
from .foods import load_csv, write_index
from .nutrition import compute_dish, unknown_codes
from .portal import Portal, PortalError
from .prompt import PROMPT_VERSION, SCHEMA, build_prompt

DATA_DIR = Path(__file__).resolve().parents[1] / "data" / "meals"
FOODS_CSV = DATA_DIR / "foods.csv"
LOCK_FILE = DATA_DIR / "analyze.lock"
REFERENCE_DIR = Path(__file__).resolve().parent / "reference"
# 作業フォルダに置く参照データ(用途 → 元のファイル名)。ファイルが無ければ、プロンプトから外す
REFERENCE_FILES = {"dishes": "dishes.tsv", "portion_guide": "portion-guide.md", "custom_foods": "custom-foods.tsv", "history": "history.tsv"}
BANGKOK = timezone(timedelta(hours=7))
MAX_GRAMS = 5000.0
MAX_ATTEMPTS = 2

Runner = Callable[..., tuple[dict, str]]


class AnalysisError(RuntimeError):
    """解析の結果が使えなかった(成分表に無い番号が直らない、など)。メッセージは画面に出る。"""


def local_time(iso: str) -> str:
    """Portal が eatenAtLocal(滞在先の時刻)を返さないときの代わり。"""
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(BANGKOK).strftime("%Y-%m-%d %H:%M(バンコク時間)")
    except ValueError:
        return iso


def build_items(structured: dict, foods: dict[str, dict]) -> list[tuple[dict, dict]]:
    """claude の結果の料理を、(答えの料理, Portal の品目)の組にする。使えない料理(量が0以下など)は外す。"""
    pairs: list[tuple[dict, dict]] = []
    for dish in structured.get("dishes", []):
        ingredients = [dict(i) for i in dish.get("ingredients", []) if isinstance(i.get("grams"), (int, float)) and i["grams"] > 0]
        if not ingredients or not str(dish.get("name") or "").strip():
            continue
        for ingredient in ingredients:
            ingredient["grams"] = min(float(ingredient["grams"]), MAX_GRAMS)
        clean = {**dish, "ingredients": ingredients}
        item = compute_dish(clean, foods)
        item["grams"] = min(item["grams"], MAX_GRAMS)
        pairs.append((clean, item))
    return pairs


def items_from(structured: dict, foods: dict[str, dict]) -> list[dict]:
    return [item for _, item in build_items(structured, foods)]


def _accepted_by_assumption(problem: str, dish: dict, assumptions: list[str]) -> bool:
    """エネルギーが標準の範囲から外れる問題は、Claude が理由を assumptions に書いていれば受け入れる(料理名か dish_ref が出てくる行)。"""
    if "から外れています" not in problem:
        return False
    keys = [k for k in (str(dish.get("name") or ""), str(dish.get("dish_ref") or "")) if k]
    return any(any(key in line for key in keys) for line in assumptions)


def _stage_reference_files(workdir: Path) -> dict[str, str]:
    """参照データ(標準レシピ・量の基準・成分表に無い食材・本人の過去の記録)を作業フォルダに置く。置いたものの {用途: ファイル名}。
    本人の記録(custom-foods.tsv・history.tsv)は data/meals/ にあれば、リポジトリの reference/ より優先する。"""
    placed: dict[str, str] = {}
    for key, name in REFERENCE_FILES.items():
        for folder in (DATA_DIR, REFERENCE_DIR):
            source = folder / name
            if source.exists():
                shutil.copyfile(source, workdir / name)
                placed[key] = name
                break
    return placed


def analyze_photos(photos: list[Path], meal: dict, foods: dict[str, dict], runner: Runner = run_claude, model: str | None = None,
                   log: Callable[[str], None] = lambda text: None) -> dict:
    """写真(ファイル)と食事の情報から、Portal へ戻す本文({status, items, notes, promptVersion, model, seconds, raw})を作る。

    claude の答えを、(1) 成分表に無い食品番号 (2) 量・油・標準レシピのエネルギーの範囲、で確かめ、問題があれば1回だけ聞き直す。
    それでも直らなければ、成分表に無い番号は失敗にし、量などの問題は品目の注意(flags)にして保存する(確からしさを下げる)。
    """
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="meal-") as tmp:
        workdir = Path(tmp)
        names = []
        for index, source in enumerate(photos, start=1):
            target = workdir / f"photo-{index}{source.suffix or '.jpg'}"
            target.write_bytes(source.read_bytes())
            names.append(target.name)
        write_index(foods, workdir / "foods-index.tsv")
        reference = _stage_reference_files(workdir)
        dishes = load_dishes(workdir / "dishes.tsv")
        retry_note = ""
        structured: dict = {}
        used_model = ""
        pairs: list[tuple[dict, dict]] = []
        problems: dict[int, list[str]] = {}
        for attempt in range(MAX_ATTEMPTS):
            prompt = build_prompt({**meal, "eatenAtLocal": meal.get("eatenAtLocal") or local_time(meal.get("eatenAt", ""))}, names, "foods-index.tsv", reference, retry_note)
            structured, used_model = runner(prompt, SCHEMA, workdir, model)
            missing = unknown_codes(structured.get("dishes", []), foods)
            pairs, problems = [], {}
            if missing:
                found = [f"food_code に、成分表(foods-index.tsv)に無い番号がありました: {', '.join(missing)}。Grep で一覧を引き直して、実在する番号に直してください。"]
            else:
                pairs = build_items(structured, foods)
                assumptions = structured.get("assumptions") or []
                for index, (dish, item) in enumerate(pairs):
                    kept = [p for p in check_dish(dish, item, foods, dishes) if not _accepted_by_assumption(p, dish, assumptions)]
                    if kept:
                        problems[index] = kept
                found = [p for kept in problems.values() for p in kept]
            if not found:
                break
            log(f"確認で見つかった問題 {len(found)}件(試行 {attempt + 1}/{MAX_ATTEMPTS}): {found[0][:80]}")
            if attempt == MAX_ATTEMPTS - 1:
                if missing:
                    raise AnalysisError(f"成分表に無い食品番号が直りませんでした: {', '.join(missing)}")
                break  # 量などの問題は、注意(flags)を付けて保存する
            retry_note = "\n".join(f"- {p}" for p in found)
    items = []
    for index, (_, item) in enumerate(pairs):
        apply_flags(item, problems.get(index, []))
        item.pop("_kcal_made", None)
        items.append(item)
    notes = {key: [str(line) for line in (structured.get(source) or [])] for key, source in (("memoApplied", "memo_applied"), ("assumptions", "assumptions"), ("questions", "questions"))}
    return {"status": "ready", "items": items, "notes": notes, "promptVersion": PROMPT_VERSION, "model": used_model,
            "seconds": round(time.monotonic() - started, 1), "raw": json.dumps(structured, ensure_ascii=False)}


def process_meal(portal: Portal, meal: dict, foods: dict[str, dict], runner: Runner = run_claude, model: str | None = None,
                 log: Callable[[str], None] = print) -> str:
    """食事を1件解析して、結果を Portal へ戻す。失敗も「失敗」として戻す(解析中のまま残さない)。結果の status を返す。"""
    started = time.monotonic()
    try:
        with tempfile.TemporaryDirectory(prefix="meal-dl-") as tmp:
            files = []
            for index, photo in enumerate(meal.get("photos", []), start=1):
                path = Path(tmp) / f"download-{index}.jpg"
                path.write_bytes(portal.get_bytes(f"/api/meals/photos/{photo['id']}"))
                files.append(path)
            if not files:
                raise AnalysisError("写真がありませんでした。")
            body = analyze_photos(files, meal, foods, runner, model, log)
    except (ClaudeError, AnalysisError, PortalError, OSError) as exc:
        log(f"{meal['id']}: 解析できませんでした: {exc}")
        body = {"status": "failed", "error": str(exc)[:500], "promptVersion": PROMPT_VERSION, "seconds": round(time.monotonic() - started, 1), "raw": ""}
    try:
        portal.post_json(f"/api/meals/{meal['id']}/analysis", body)
    except PortalError as exc:
        if exc.status == 409:  # 画面で直された・消された食事。結果は捨てる
            log(f"{meal['id']}: 結果を受け付けない状態でした(画面で直した・消した食事)。")
            return "skipped"
        raise
    log(f"{meal['id']}: {body['status']}({len(body.get('items', []))}品、{body.get('seconds')}秒)")
    return body["status"]


def run_once(portal: Portal, foods: dict[str, dict], limit: int, runner: Runner = run_claude, model: str | None = None,
             log: Callable[[str], None] = print) -> int:
    meals = portal.get_json(f"/api/meals/pending?limit={limit}")["meals"]
    for meal in meals:
        process_meal(portal, meal, foods, runner, model, log)
    return len(meals)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="解析待ちの食事を、写真から解析して Portal へ戻します。")
    parser.add_argument("--limit", type=int, default=3, help="1回に解析する食事の数(既定3、最大5)")
    parser.add_argument("--model", default=os.environ.get("MEAL_MODEL", "opus"), help="claude に渡すモデル(既定 opus。環境変数 MEAL_MODEL でも指定できる)")
    parser.add_argument("--foods", default=str(FOODS_CSV), help="成分表の CSV(import_foods.py が作る)")
    parser.add_argument("--local", nargs="+", metavar="PHOTO", help="Portal を使わず、手元の写真を解析して結果を表示する")
    parser.add_argument("--place", default="", help="--local のときの店名(外食)")
    parser.add_argument("--note", default="", help="--local のときのメモ(解析のヒント。画面のメモと同じ)")
    parser.add_argument("--type", default="lunch", choices=["breakfast", "lunch", "dinner", "snack"], help="--local のときの食事の種類")
    args = parser.parse_args(argv)

    foods_path = Path(args.foods)
    if not foods_path.exists():
        print(f"成分表が見つかりません: {foods_path}\n先に `python3 -m meals.import_foods <成分表.xlsx>` を実行してください。", file=sys.stderr)
        return 2
    foods = load_csv(foods_path)

    if args.local:
        meal = {"mealType": args.type, "placeKind": "out" if args.place else "home", "placeName": args.place, "note": args.note,
                "eatenAt": datetime.now(timezone.utc).isoformat(), "pastItems": []}
        body = analyze_photos([Path(p) for p in args.local], meal, foods, model=args.model, log=print)
        print(json.dumps(body["items"], ensure_ascii=False, indent=2))
        print(f"\nモデル: {body['model']}  {body['seconds']}秒", file=sys.stderr)
        return 0

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOCK_FILE, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("前回の解析がまだ続いています。")  # launchd が5分ごとに呼ぶので、重ならないようにする
            return 0
        run_once(Portal(), foods, max(1, min(args.limit, 5)), model=args.model)
    return 0


if __name__ == "__main__":
    sys.exit(main())
