"""同じノート・同じコメントかどうかの判定(OCRの揺れの吸収).

OCRは画面ごとに少しずつ違う結果を返す(さくらもと/さくらまと、本文冒頭の欠けなど)ので、
読み取った文字列のハッシュではなく、台帳の既存の記録と照合してIDを決める。
"""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone
from difflib import SequenceMatcher

from .timeparse import EXACT, minutes_between, tolerance_minutes

_STRIP = re.compile(r"[\s 　・.…。、,，．]+")
_NAME_NOISE = re.compile(r"^[^\w@]+", re.UNICODE)

BODY_SIM = 0.85            # 本文冒頭がこれ以上似ていれば同じ
BODY_SIM_STRICT = 0.92     # 作者名が違って見えるときに必要な類似度
NAME_SIM = 0.5
EDITED_URL_SIM = 0.95      # 本文が編集されたノートとみなすのに必要な、URLの一致度(OCRの1〜2文字の読み違いは許す)
EDITED_BODY_SIM = 0.5      # 同じく、本文冒頭の最低限の類似度


def norm_name(s: str) -> str:
    return _NAME_NOISE.sub("", unicodedata.normalize("NFKC", s)).replace(" ", "").lower()


def norm_text(s: str) -> str:
    return _STRIP.sub("", unicodedata.normalize("NFKC", s))[:80]


def sim(a: str, b: str) -> float:
    na, nb = norm_text(a), norm_text(b)
    if not na or not nb:
        return 0.0
    return SequenceMatcher(None, na, nb).ratio()


def contain_sim(a: str, b: str) -> float:
    """片方がもう片方の一部(冒頭や末尾が画面の端で読めなかった)でも高くなる類似度.
    実機で、長いコメントの冒頭2行が別の画面では読めず、通常の類似度が0.64になったため。
    正規化した本文の、最も長い共通部分が、短い方の何割を占めるか(短すぎるときは通常の類似度)。"""
    na = _STRIP.sub("", unicodedata.normalize("NFKC", a))[:600]
    nb = _STRIP.sub("", unicodedata.normalize("NFKC", b))[:600]
    if min(len(na), len(nb)) < 12:
        return sim(a, b)
    m = SequenceMatcher(None, na, nb, autojunk=False).find_longest_match(0, len(na), 0, len(nb))
    return m.size / min(len(na), len(nb))


def tail_in_body(tail: str, body: str) -> float:
    """画面に見えている本文の末尾(最後の60文字)が、台帳の本文の「どこか」にどれだけ含まれるか.
    contain_sim は冒頭600文字しか比べないので、画面数枚ぶんある長いノートの末尾には使えない。"""
    nt = _STRIP.sub("", unicodedata.normalize("NFKC", tail))[-60:]
    nb = _STRIP.sub("", unicodedata.normalize("NFKC", body))
    if len(nt) < 12 or not nb:
        return 0.0
    m = SequenceMatcher(None, nt, nb, autojunk=False).find_longest_match(0, len(nt), 0, len(nb))
    return m.size / len(nt)


def name_sim(a: str, b: str) -> float:
    na, nb = norm_name(a), norm_name(b)
    if not na or not nb:
        return 0.0
    return 1.0 if na == nb else SequenceMatcher(None, na, nb).ratio()


MISREAD_HOURS = 4          # 相対表示(N時間前・N分前)の読み違いを許す幅
DAY_SHIFT_MAX = 2          # 「昨日」「一昨日」の読み違いでずれる日数の上限
RELATIVE_SHIFT_MIN = 60    # 相対表示(N分前・N時間前)と、あとで読んだ正確な時刻とのずれを許す幅(分)


def day_shifted(a: dict, b: dict) -> bool:
    """2つの正確な時刻が、ちょうど1〜2日ずれている(時・分は同じ)か.
    OCRが「一昨日」の「一」を読み落とすと、本当の時刻より1日遅くなる(実機で発生: 2026-10-31、cosm。「一昨日 午前 7:24」を
    「昨日午前 7:24」と読み、2件目のノートができた。本文を開いた後は正しく読めて2件目と一致せず、見出しを探し続けた)。
    読み落としは parse.restore_dropped_ichi で戻すが、戻せなかったときにノートが2つに分かれないようにする。"""
    if a["posted_at_precision"] != EXACT or b["posted_at_precision"] != EXACT:
        return False
    diff, tol = _diff(a, b)
    return any(abs(diff - 1440 * k) <= tol for k in range(1, DAY_SHIFT_MAX + 1))


def month_one_dropped(a_utc: str, b_utc: str) -> str | None:
    """2つの時刻が、「11.11」の頭の「1」を読み落として「1.11」と読んだ組か。そうなら正しい方(月が2桁の方)の時刻を返す.
    実機で発生(2026-11-17、ホーリー吉): 「11.11 午後 2:13」を「1.11 午後 2:13」と読み、今年1月の別のノートとして台帳に2件目ができた。
    本文を開いた後は正しく読めて2件目と一致せず、見出しを探して上下に動き続けた。読み落とすと月が 11→1・12→2 になり、
    日・時・分はそのまま(年は、1月・2月に読めば前年の11月・12月が正しい)。月日の表示はMacのローカル時刻なので、ローカルで比べる。"""
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    la = datetime.strptime(a_utc, fmt).replace(tzinfo=timezone.utc).astimezone()
    lb = datetime.strptime(b_utc, fmt).replace(tzinfo=timezone.utc).astimezone()
    for wrong, right, right_utc in ((la, lb, b_utc), (lb, la, a_utc)):
        if (wrong.month in (1, 2) and right.month == wrong.month + 10 and right.year in (wrong.year, wrong.year - 1)
                and wrong.day == right.day and abs((wrong.hour * 60 + wrong.minute) - (right.hour * 60 + right.minute)) <= 2):
            return right_utc
    return None


def _diff(a: dict, b: dict) -> tuple[float, int]:
    ap, bp = a["posted_at_precision"], b["posted_at_precision"]
    return minutes_between(a["posted_at"], b["posted_at"]), tolerance_minutes(ap, bp)


def note_score(existing: dict, cand: dict) -> float:
    """0なら別のノート. 大きいほど確からしい."""
    diff, tol = _diff(existing, cand)
    body = sim(existing["body_text"], cand["body_text"])
    same_name = name_sim(existing["author_name"], cand["author_name"])
    both_exact = existing["posted_at_precision"] == EXACT and cand["posted_at_precision"] == EXACT
    if same_name == 1.0 and both_exact and diff == 0:
        return 3.0 + body                          # 1. 作者と正確な日時が一致
    if same_name >= NAME_SIM and diff <= tol and body >= BODY_SIM:
        return 2.0 + body                          # 2. 作者が似ていて、日時の誤差内、本文冒頭が似ている
    if diff <= tol and body >= BODY_SIM_STRICT:
        return 1.0 + body                          # 3. 作者名が読めなくても本文がほぼ同じ
    approx = existing["posted_at_precision"] != EXACT and cand["posted_at_precision"] != EXACT
    if approx and diff <= MISREAD_HOURS * 60 and same_name >= 0.9 and body >= 0.97 and len(norm_text(cand["body_text"])) >= 20:
        return 1.5 + body                          # 4. 「N時間前」の数字の読み違い(19→17)。作者・本文が同じ長い投稿は同じノート
    if day_shifted(existing, cand) and same_name >= 0.9 and body >= 0.97 and len(norm_text(cand["body_text"])) >= 20:
        return 1.5 + body                          # 5. 「一昨日」の「一」の読み落としで、日付だけが1日ずれた。作者・本文が同じ長い投稿は同じノート
    if (both_exact and month_one_dropped(existing["posted_at"], cand["posted_at"])
            and same_name >= 0.9 and body >= 0.97 and len(norm_text(cand["body_text"])) >= 20):
        return 1.5 + body                          # 6. 「11.11」の頭の「1」の読み落としで、月だけがずれた。作者・本文が同じ長い投稿は同じノート
    if same_name >= 0.9 and diff <= tol and body >= EDITED_BODY_SIM and same_url(existing["body_text"], cand["body_text"]):
        return 0.5 + body                          # 7. 投稿者が本文を編集した(放送日時の行を足すなど)。作者・時刻・URLが同じなら同じノート
    if (not both_exact and diff <= RELATIVE_SHIFT_MIN and same_name >= 0.9 and body >= 0.97
            and len(norm_text(cand["body_text"])) >= 20):
        return 0.4 + body                          # 8. LINEの相対表示が、翌日の正確な表示と食い違う。作者・本文が同じ長い投稿は同じノート
    return 0.0


# 規則8の実例(2026-12-09〜10、ちきりん「よみがえる首里城」の登山さんのノート): 21:26 に「18分前」(21:08ごろ)と表示され、
# その夜の同期でも一貫して21:08ごろを指していたのに、翌日は「昨日 午後8:50」と表示された。OCRはどちらも正しく読めていた
# (new-note-snapshots で確認)。18分のずれが「N分前」の許容幅(5分)を超え、台帳に2件目ができた。相対表示と絶対表示が
# 別の時刻(編集時刻など)をもとにしている可能性があるが、確かめられていない。本文冒頭がほぼ同じ(0.97以上)で長い投稿に限るので、
# 同じ人が近い時刻に出した同じシリーズの別のノート(本文 0.61)はまとめない。


def same_url(a: str, b: str) -> bool:
    """2つの本文の最初のURLが、OCRの読み違いを除いて同じか.
    投稿者があとから本文を編集する(先頭に「12月4日22:30 NHK」を足す、URLの下に放送日時と番組名を足す)と、本文冒頭の類似度が
    BODY_SIM を下回り、2件目のノートができる(実機で発生: 2026-12-06、もきたん 0.84・パエリア 0.80。古い方は一覧に二度と写らず、
    「今回は読めなかったノート」として毎回警告された)。本文の類似度だけで緩めると、同じ人が1分違いで出した同じシリーズの
    別のノート(実台帳: ちきりん、本文 0.61・URL 0.88)をまとめてしまうので、URLのほぼ完全な一致で見分ける。"""
    from .ledger import extract_url          # ledger が identity を読み込むので、循環を避けて使うときに読む
    ua, ub = extract_url(a).lower(), extract_url(b).lower()
    return bool(ua and ub) and SequenceMatcher(None, ua, ub).ratio() >= EDITED_URL_SIM


def edited(existing: dict, cand: dict) -> bool:
    """照合できたノートの本文が、台帳の本文から書き換えられているか(規則7で一致したもの)."""
    return (len(norm_text(cand["body_text"])) >= 20 and sim(existing["body_text"], cand["body_text"]) < BODY_SIM
            and same_url(existing["body_text"], cand["body_text"]))


def match_note(notes: list[dict], cand: dict) -> dict | None:
    best, best_score = None, 0.0
    for n in notes:
        s = note_score(n, cand)
        if s > best_score:
            best, best_score = n, s
    return best


def comment_score(existing: dict, cand: dict) -> float:
    diff, tol = _diff(existing, cand)
    body = sim(existing["body_text"], cand["body_text"])
    same_name = name_sim(existing["author_name"], cand["author_name"])
    if diff > tol:
        return 0.0
    if same_name >= NAME_SIM and body >= BODY_SIM:
        return 2.0 + body
    if body >= BODY_SIM_STRICT:
        return 1.0 + body
    return 0.0


def match_comment(existing: list[dict], cand: dict, claimed: set[int], ordinal: int) -> int | None:
    """そのノートの既存コメントから同じものを探す. 同じ人の同じ短文が2件あっても、
    まだ対応づけていないものの中から、表示順が最も近いものを選ぶ."""
    best: int | None = None
    best_key: tuple[float, float] = (0.0, 0.0)
    for i, c in enumerate(existing):
        if i in claimed:
            continue
        s = comment_score(c, cand)
        if s <= 0:
            continue
        key = (s, -abs(int(c.get("ordinal", 0)) - ordinal))
        if best is None or key > best_key:
            best, best_key = i, key
    return best


def same_block(a: dict, b: dict) -> bool:
    """連続する2枚の画面の重なり部分で、同じ投稿かを判定する(ノート・コメント共通).
    表示時刻の文字(posted_at_raw)が同じなら本文が似ていれば足りる. 違うときはほぼ同一の本文を要求する."""
    if a["posted_at_precision"] and b["posted_at_precision"]:
        diff, tol = _diff(a, b)
        if diff > max(tol, 90):      # 画面をまたぐ間に「N時間前」の表示が変わることがある
            return False
    names = name_sim(a["author_name"], b["author_name"])
    if not norm_text(a["body_text"]) and not norm_text(b["body_text"]):
        return names >= NAME_SIM        # 画像だけの投稿など
    body = max(sim(a["body_text"], b["body_text"]), contain_sim(a["body_text"], b["body_text"]) if names >= NAME_SIM else 0.0)
    raw_a = re.sub(r"\s", "", a.get("posted_at_raw", ""))
    raw_b = re.sub(r"\s", "", b.get("posted_at_raw", ""))
    if raw_a and raw_a == raw_b:
        return body >= BODY_SIM and names >= NAME_SIM
    return body >= 0.97 and names >= 0.9     # 表示の時刻の文字が違う(別の時刻のコメントかもしれない)ので、作者名もほぼ同じであることを求める
