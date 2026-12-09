"""OCR結果と画素 → ノート/コメントのブロックへの分解(画面1枚ぶん).

実機の検証(2026-09-24)で得た規則を実装している。寸法・色は layout.py。
"""
from __future__ import annotations

import os
import re
import unicodedata
from dataclasses import dataclass, field

from . import digits, layout as K
from .screen import Line, Screen
from .timeparse import is_time_text

MARK_CUT = "__CUT__"     # 「前のコメントを見る」
MARK_END = "__END__"     # 「コメントを入力」(コメント欄の終わり)
TXT_CUT = "前のコメントを見る"
TXT_END = "コメントを入力"
TXT_MORE = "もっと見る"


@dataclass
class Block:
    kind: str                       # note | comment | cut | end
    author: str = ""
    lines: list[Line] = field(default_factory=list)   # 本文の行
    time_raw: str = ""
    y_top: float = 0.0
    y_time: float = 0.0
    complete: bool = False          # 作者行から時刻行まで、この画面に収まっている
    badge: bool = False
    reactions: int | None = None
    comments: int | None = None
    counts_y: float | None = None
    comment_icon: tuple[float, float] | None = None
    more_y: float | None = None     # 「もっと見る」の行の中心y
    more_x: float | None = None
    link_title: str = ""            # リンクカードの文字(本文から外すための受け皿。台帳には持たない)
    min_conf: float = 1.0
    wrap_right: float = K.WRAP_RIGHT   # 折り返しの判定(ウィンドウ幅によって変わる)
    suspicious: bool = False        # 本文の中に時刻の行のようなものが混ざっている(隣のコメントと混ざって読めた疑い)
    truncated: bool = False         # コメント欄で、このブロックの直前に「前のコメントを見る」があった(tallparse だけが立てる)

    @property
    def text(self) -> str:
        return join_lines(self.lines, self.wrap_right)

    @property
    def is_marker(self) -> bool:
        return self.kind in ("cut", "end")


# ---------- 画素 ----------
ICHI_STROKE_MIN = 8          # 「一」の横棒とみなす、背景でない点の連なり(0.5pt刻み。実機の横棒は8pt前後)


def is_bg(p: tuple[int, int, int]) -> bool:
    return sum(abs(a - b) for a, b in zip(p, K.BG)) <= K.BG_TOLERANCE


def restore_dropped_ichi(screen: Screen, tl: Line) -> str:
    """時刻行の文字. OCRが「一昨日」の「一」(細い横棒1本)を読み落として「昨日」と返したら、「一」を戻す.
    読み落とすと、行の左端が1文字ぶん右にずれ、そのすぐ左に横棒が残る(実機で発生: 2026-10-31、cosm。
    「一昨日 午前 7:24」を「昨日午前 7:24」と読み、1日遅い別のノートとして台帳に2件目ができた)。"""
    text = tl.text.strip()
    if not re.sub(r"\s", "", text).startswith("昨日"):
        return text
    cy = tl.y + tl.h / 2
    for k in range(-8, 5):                        # 横棒は文字の中央より少し上に引かれる
        run = best = 0
        for i in range(20):                       # 行の左端から10pt左まで
            if is_bg(screen.pixel(tl.x - 10 + i * 0.5, cy + k * 0.5)):
                run = 0
            else:
                run += 1
                best = max(best, run)
        if best >= ICHI_STROKE_MIN:
            return "一" + text
    return text


AVATAR_GAP_MAX = 2          # アバターの途中で、これ以下の行数だけ途切れたらつなぐ(バッジの縁)


def is_badge_overhang(p: tuple[int, int, int]) -> bool:
    """アバターの右外側の列に掛かった、公式バッジ(青い丸)の色か(tallparse.avatar_runs_tall と同じ基準)."""
    r, g, b = p
    return b >= 200 and r <= 80 and 80 <= g <= 200


def has_avatar(screen: Screen, y: float) -> bool:
    """アバター列(x=16〜40)に何か描かれている行か.
    公式バッジは、アバターの右下から右外側の列(x=47.5)まで張り出すことがある。そこが青ならアバターの一部とみなす
    (以前は「右外側が背景でない」として行を外し、アバターがバッジの所で途切れて高さ21ptになり、22pt未満で見落とした。
    見出しが作者なしの不完全なブロックになり、見出し探索が往復して止まった。実機: 2026-12-09、ちきりん)。"""
    right = screen.pixel(K.AVATAR_RIGHT_BG_X, y)
    if not is_bg(screen.pixel(K.AVATAR_LEFT_BG_X, y)) or not (is_bg(right) or is_badge_overhang(right)):
        return False
    xs = [K.AVATAR_X0 + i for i in range(int(K.AVATAR_X1 - K.AVATAR_X0))]
    filled = sum(0 if is_bg(screen.pixel(x, y)) else 1 for x in xs)
    return filled / len(xs) >= K.AVATAR_MIN_FILL


def avatar_runs(screen: Screen) -> list[tuple[float, float]]:
    """アバター(直径約27ptの丸画像)が写っているyの範囲. 文字行(約15pt)・帯やカード(35pt超)は除く."""
    runs: list[tuple[float, float]] = []
    start: float | None = None
    gap = 0                     # 途切れてからの行数。バッジの縁(青と背景の境、1〜2行)で途切れた所はつなぐ(tallparse と同じ)
    y = K.TOP_MARGIN
    while y < screen.height:
        on = has_avatar(screen, y)
        if on:
            if start is None:
                start = y
            gap = 0
        elif start is not None:
            gap += 1
            if gap > AVATAR_GAP_MAX:
                end = y - gap + 1
                if K.AVATAR_MIN_H <= end - start <= K.AVATAR_MAX_H:
                    runs.append((start, end))
                start, gap = None, 0
        y += 1
    if start is not None and gap:
        # 画面の下端の手前で終わっていた(途切れた行の数が、つなぐ上限に届く前に下端に来た): 今までどおり採る
        end = y - gap
        if K.AVATAR_MIN_H <= end - start <= K.AVATAR_MAX_H:
            runs.append((start, end))
    return runs                 # 下端まで続いている(切れている)アバターは、今までどおり採らない


def is_badge_blue(r: int, g: int, b: int) -> bool:
    return r < 40 and 90 <= g <= 180 and b >= 235


def has_badge(screen: Screen, y0: float, y1: float) -> bool:
    """アバター右下の公式バッジ(青い丸)。アバターの下側45%〜下端+6pt、x=32〜49の範囲だけを見る."""
    hits = 0
    y = int(y0 + (y1 - y0) * 0.45)
    while y <= int(y1) + 6:
        for x in range(int(K.BADGE_X0), int(K.BADGE_X1)):
            if is_badge_blue(*screen.pixel(x, y)):
                hits += 1
        y += 1
    return hits >= K.BADGE_MIN_PIXELS


# ---------- 数の行(リアクション・コメント数) ----------
def column_clusters(screen: Screen, y0: float, y1: float) -> list[tuple[float, float]]:
    """行の中の明るい画素の塊(アイコン・数字)を、左から順に (x0, x1) で返す."""
    cols: list[bool] = []
    x = 0.0
    while x < K.COUNTS_SCAN_X_MAX:
        on = False
        y = y0
        while y < y1:
            r, g, b = screen.pixel(x, y)
            if r + g + b > K.COUNT_BRIGHT_SUM:
                on = True
                break
            y += 1
        cols.append(on)
        x += 0.5
    out: list[tuple[float, float]] = []
    start: float | None = None
    last: float | None = None
    for i, on in enumerate(cols):
        xp = i * 0.5
        if not on:
            continue
        if start is None:
            start = xp
        elif last is not None and xp - last > K.COUNT_CLUSTER_GAP:
            out.append((start, last))
            start = xp
        last = xp
    if start is not None and last is not None:
        out.append((start, last))
    return out


def _first_int(text: str) -> int | None:
    m = re.search(r"\d+", unicodedata.normalize("NFKC", text))
    return int(m.group()) if m else None


_CLOCK = re.compile(r"\d{1,2}\s*[:：]\s*\d{2}")
_AGO = re.compile(r"\d+\s*\S{0,2}\s*前$")


def clock_like(text: str) -> bool:
    """時刻の行に見える短い行か(読み違えた時刻の行も含む). 本文の中に混ざっていたら、隣のコメントと1つに読めた疑い."""
    t = unicodedata.normalize("NFKC", text).strip()
    return 0 < len(t) <= 18 and bool(_CLOCK.search(t) or _AGO.search(t))


def digit_runs(screen: Screen, a: float, e: float, cy: float) -> int:
    """数字の領域 [a, e] にある、文字の塊(縦に連続する明るい列のまとまり)の数 = 桁数."""
    runs, inside = 0, False
    x = a - 1
    while x <= e + 1:
        bright = any(sum(screen.pixel(x, y)) > K.COUNT_BRIGHT_SUM for y in (cy - 6 + i for i in range(13)))
        if bright and not inside:
            runs += 1
        inside = bright
        x += 0.5
    return runs


def _read_digits_ocr(screen: Screen, a: float, e: float, cy: float) -> int | None:
    """数字の範囲 [a, e] をOCRで読む(見本で読めなかったときの読み方)."""
    runs = digit_runs(screen, a, e, cy)
    if not 1 <= runs <= 4:
        return None
    # 数字の塊の数(1桁なら1つ)と桁数が合う読みだけを採る(実機で、表示が「6」なのに「999」と読んだ)。
    # 1桁だけだとOCRが読まないので同じ画像を並べ、それでも読めなければ、拡大率を変えて読み直し、多数決にする
    votes: list[str] = []
    repeats: set[int] = set()
    for repeat, enlarge in ((3, 5), (5, 5), (5, 8), (5, 12), (3, 8)):
        text = unicodedata.normalize("NFKC", screen.ocr_digits(a - 1, cy - 9, e - a + 3, 18, repeat=repeat, enlarge=enlarge))
        if runs == 1:
            # 同じ画像を並べているので、詰まって「111」「11171」のように読まれることがある。数字は、その中の多数派の1文字
            chars = re.findall(r"\d", text)
            # 詰まった読みが本物か(表示が「6」なのに「999」と読む誤読と区別)は、並べた数と文字数が合うかで見る
            if chars and repeat - 1 <= len(chars) <= repeat + 1:
                top = max(set(chars), key=chars.count)
                if chars.count(top) * 10 >= len(chars) * 7:
                    votes.append(top)
                    repeats.add(repeat)
        else:
            votes += [t for t in re.findall(r"\d+", text) if len(t) == runs]
        # 1桁は、異なる repeat で2回以上一致するまでは打ち切らない(1回目(repeat=3)が読めず、2・3回目がどちらも
        # repeat=5 で一致しただけで打ち切ると、下の「異なる repeat で2回」の条件を満たせず、確からしい読みを捨てていた)
        if len(votes) >= 2 and len(set(votes)) == 1 and (runs != 1 or len(repeats) >= 2):
            break
    if not votes or (runs == 1 and len(repeats) < 2):
        return None
    best = max(set(votes), key=votes.count)
    return int(best) if votes.count(best) * 2 > len(votes) else None


# 見本で読めたときも、OCRで読んで食い違いを記録する(デバッグ用。実機で確かめ済み: 2026-09-28、201件すべて見本で読め、
# 食い違いはパエリア(9/24)の1箇所だけで、見本の「6」が正しい値だった。既定は False(OCRの分だけ読み取りが遅くなるため)
VERIFY_DIGITS_WITH_OCR = os.environ.get("LINE_OPENCHAT_VERIFY_DIGITS") == "1"


def _clip_top(screen: Screen, cy: float) -> int:
    """数字を切り出す範囲(上端 cy-9pt)のうち、一覧の見える範囲(K.LIST_TOP から下)が始まる行(px). 切れていなければ 0.
    一覧の上端にかかった数の行は、数字の上の部分が描かれず、見本より低い塊になる(実機: 2026-12-06、上端の「1」が
    19px のうち上の1px を欠いて18pxになり、同期のたびに「読めなかった数字」として記録された)。"""
    hidden = K.LIST_TOP - (cy - 9)
    return int(round(hidden * (getattr(screen, "scale", None) or 1))) if hidden > 0 else 0


def _template_number(screen: Screen, a: float, e: float, cy: float) -> int | None:
    """範囲 [a, e] を見本と照合して読む. 画素を切り出せない画面(テストの模擬)や、見本の無い倍率では None."""
    pixels = getattr(screen, "pixels", None)
    if pixels is None:
        return None
    return digits.read_number(pixels(a - 1, cy - 9, e - a + 2.5, 18), getattr(screen, "scale", None), _clip_top(screen, cy))


def read_digits(screen: Screen, a: float, e: float, cy: float) -> int | None:
    """数字の範囲 [a, e](数の行の中心 cy)を読む. 見本と画素で照合し(digits.py)、読めなければOCRで読む."""
    value = _template_number(screen, a, e, cy)
    if value is None:
        value = _read_digits_ocr(screen, a, e, cy)
        digits.STATS["ocr" if value is not None else "unknown"] += 1
        if value is None:
            pixels = getattr(screen, "pixels", None)
            if pixels is not None:
                digits.record_unreadable(pixels(a - 1, cy - 9, e - a + 2.5, 18), getattr(screen, "scale", None), a, cy,
                                         _clip_top(screen, cy))
        return value
    digits.STATS["template"] += 1
    if VERIFY_DIGITS_WITH_OCR:
        ocr = _read_digits_ocr(screen, a, e, cy)
        if ocr is not None and ocr != value:
            digits.STATS["mismatch"] += 1
            digits.MISMATCHES.append(f"見本 {value} / OCR {ocr}")
    return value


# 数の行の中心 cy は、時刻の文字の位置から決めるので、数pt ずれることがある(実機で、uva の「1」が約4.5pt下にずれ、
# 数字の上端(「1」の旗)が検出の帯から外れて、4px幅の塊になり、見本とも合わず読めなかった: 2026-10-01)。
# 見本で読める範囲は、cy が本来の位置より下に+1ptまで、上に-6ptまで(fixturesで確認)なので、読めないときは上へずらして読み直す。
CY_RETRY_SHIFTS = (4.0, 8.0)


def read_counts(screen: Screen, cy: float):
    """数の行を読む. コメント数の数字が読めなかったとき(中心 cy が下にずれている)は、cy を上へずらして読み直す(_read_counts_at)。
    読み方の記録(digits.STATS / UNREADABLE)には、採用した読みのぶんだけ残す(失敗した試行は、読み直しで読めたら消す)."""
    def ok(r) -> bool:
        return r is not None and r[0] is not None and r[1] is not None

    base, n0 = digits.STATS.copy(), len(digits.UNREADABLE)
    first = _read_counts_at(screen, cy)
    if ok(first):
        return first
    first_stats, first_records = digits.STATS.copy(), digits.UNREADABLE[n0:]
    for shift in CY_RETRY_SHIFTS:
        digits.STATS.clear(); digits.STATS.update(base); del digits.UNREADABLE[n0:]
        again = _read_counts_at(screen, cy - shift)
        if ok(again):
            digits.STATS["recentered"] += 1
            return again
    digits.STATS.clear(); digits.STATS.update(first_stats); digits.UNREADABLE[n0:] = first_records     # どれでも読めなければ、元の位置の読みを採る
    return first


def _read_counts_at(screen: Screen, cy: float):
    """[😊][数字][💬][数字][共有] の並びを画素で切り分け、数字の塊だけを読む.

    戻り値: (リアクション数, コメント数(数字が読めなければ None), コメントアイコンの(x0,x1)) . アイコンが2つ見つからなければ None.
    共有アイコンは行の一番右端の塊とし、数字の領域から外す(実機で、共有アイコンが13.5ptと細く、
    数字の塊と誤認して「8」を「81」と読んだため。アイコンの幅は15〜17.5ptだが、共有だけ細いことがある)。
    リアクション・コメントのアイコンは幅15〜18.5pt、数字は1桁6.5/2桁13〜14/3桁21.5pt。コメントが0件なら数字の塊が無い。
    """
    clusters = column_clusters(screen, cy - 8, cy + 8)
    # リアクションもコメントも0件のときは、数字が1つも無く、アイコン3つ(😊 💬 共有)だけになる(実機で確認: わを 2026-09-29)。
    # 以前は4つ未満を「読めない」としていたので、コメント数もコメントアイコンの位置も特定できず、要確認になった
    if len(clusters) < 3:
        return None
    body = clusters[:-1]                                   # 右端の共有アイコンを除く
    # 接した2桁の数字(「44」「48」)は幅が約15ptで、アイコンの幅に入る。見本で数字と読める塊はアイコンから除く
    # (除かないと、コメント数「44」をコメントアイコンと取り違え、コメント0件と読む)
    icon_like = [i for i, (a, e) in enumerate(body) if K.ICON_W_MIN <= e - a <= K.ICON_W_MAX
                 and (i == 0 or _template_number(screen, a, e, cy) is None)]
    if not icon_like or icon_like[0] != 0 or len(icon_like) < 2:
        return None
    first, second = icon_like[0], icon_like[-1]            # リアクション(左端)と、コメント(数字の後ろの最後のアイコン)
    if second == first:
        return None

    def read(g: list[tuple[float, float]]) -> int | None:
        if not g:
            return None
        return read_digits(screen, g[0][0], g[-1][1], cy)

    reaction_digits = body[first + 1:second]
    reactions = read(reaction_digits) if reaction_digits else 0       # 数字の塊が無ければ0件
    comment_digits = body[second + 1:]
    # 数字の塊が無ければ0件。塊があるのに読めなかったときは「不明」(None)にする: 0件と取り違えると、コメントが増えても開かなくなる。
    # 実機では、Retinaでない(1倍の)ディスプレイに映すと、1桁の小さな数字をOCRが読めなかった。
    comments = read(comment_digits) if comment_digits else 0
    if comment_digits and comments == 0:
        comments = None            # 0件のときは数字の塊が無い。塊があるのに0と読んだのは誤読(1倍の画面で「8」を「0」と読んだ)
    return reactions, comments, body[second]


# ---------- 文章の組み立て ----------
def join_lines(lines: list[Line], wrap_right: float = K.WRAP_RIGHT) -> str:
    """視覚上の行を文章に戻す. 折り返しはつなぎ、行間が空いたところは空行にする.
    wrap_right: 行の右端がこの位置(pt)以上なら折り返し(ウィンドウ幅が違うと変わるので、呼び出し側で幅から求める)."""
    out = ""
    prev: Line | None = None
    for ln in lines:
        t = ln.text.strip()
        if not t:
            continue
        if prev is None:
            out = t
        elif ln.y - prev.y > K.PARAGRAPH_GAP:
            out += "\n\n" + t
        elif prev.x + prev.w >= wrap_right and not re.match(r"https?://", t):
            out += t                       # 前の行が右端まで届いている = 折り返し(ただしURLの行頭は、前の文の続きではなく別の行)
        else:
            out += "\n" + t
        prev = ln
    return out


_NAME_NOISE = re.compile(r"^[^\w@]+", re.UNICODE)


def clean_name(text: str) -> str:
    return _NAME_NOISE.sub("", unicodedata.normalize("NFKC", text)).strip()


GHOST_LINE_H = 48.0       # 本物の行の高さは15pt前後(保存済みの実画面1475行で最大31pt)。これを超える高さで…
GHOST_LINE_CONF = 1.0     # …信頼度もこれ未満の行は、画面に無い文字をOCRが作ったもの(is_ghost_line)。Visionの信頼度は 0.3・0.5・1.0 の
                          # 3段階しかなく、同じ偽の行が撮影ごとに0.3にも0.5にもなったので、「確信がある(1.0)」もの以外とする


def is_ghost_line(ln: Line) -> bool:
    """画面に無い文字をOCRが作った行か. 実機で、作者名から本文1行目にかけて、高さ76pt・信頼度0.3の
    「NHKのクロースアップ袋の光と脂/p/ent」という行が、特定のスクロール位置でだけ毎回読まれた(2026-12-09、ちきりん。信頼度は0.3か0.5)。
    この行が本文に混ざると本文の一致度が0.99→0.71に下がり、見出しが目の前にあるのに別のノートと判定され、
    見出し探索が上下に往復した末に「見出しが見つかりません」で止まった。"""
    return ln.h > GHOST_LINE_H and ln.conf < GHOST_LINE_CONF


def merge_fragments(lines: list[Line]) -> list[Line]:
    """OCRが1行を2つに分けて返すことがある(例: 「…AI （SIE）」と「利用もアリだと…」). 同じ高さで近いものを1行に戻す.
    画面に無い文字をOCRが作った行(is_ghost_line)は、ここで捨てる(区切り・本文・見出しの手がかりのどれにも使わない)。"""
    ordered = sorted((l for l in lines if not is_ghost_line(l)), key=lambda l: l.cy)
    groups: list[list[Line]] = []
    for ln in ordered:
        if groups and abs(ln.cy - groups[-1][0].cy) <= 5:
            groups[-1].append(ln)
        else:
            groups.append([ln])
    out: list[Line] = []
    for g in groups:
        g.sort(key=lambda l: l.x)
        cur = g[0]
        for nxt in g[1:]:
            if nxt.x - (cur.x + cur.w) < 30:
                right = max(cur.x + cur.w, nxt.x + nxt.w)
                cur = Line(cur.text + nxt.text, cur.x, min(cur.y, nxt.y), right - cur.x,
                           max(cur.y + cur.h, nxt.y + nxt.h) - min(cur.y, nxt.y), min(cur.conf, nxt.conf))
            else:
                out.append(cur)
                cur = nxt
        out.append(cur)
    return out


CARD_THUMB_RIGHT = K.LINK_CARD_X_MIN + 60      # リンクカードの画像の右端(これより右まで続く左側の行は、画像内の文字ではなく本文)


def is_card_text(l: Line, rest: list[Line]) -> bool:
    """リンクカードの題名などの文字か. x が右寄りでも、同じ高さの左に、画像の右端を越えて続く本文の行があれば、
    それは本文の1行がOCRで右側だけ別の断片に分かれたもの(実機で、本文2行目の「…AI 未来を夢みたふたり」の
    右半分がカードの文字と誤認され、そこから下の本文が丸ごと捨てられた)."""
    if l.x < K.LINK_CARD_X_MIN:
        return False
    return not any(m is not l and m.x < l.x and abs(m.cy - l.cy) <= 5 and m.x + m.w >= CARD_THUMB_RIGHT for m in rest)


def drop_card_garbage(rest: list[Line], counts_cy: float | None) -> list[Line]:
    """リンクカード(左に画像、右に題名)の画像内の文字をOCRが拾うので、カードの高さにある左側の行を捨てる."""
    link = [l for l in rest if is_card_text(l, rest)]
    if not link:
        return rest
    top = min(l.cy for l in link) - 25
    bottom = (counts_cy - 12) if counts_cy is not None else float("inf")
    return [l for l in rest if l.x >= K.LINK_CARD_X_MIN or not (top <= l.cy < bottom) or TXT_MORE in l.text.replace(" ", "")]


def beside_card_text(seg: list[Line], run: tuple[float, float]) -> bool:
    """アバターらしい高さの画像の右に、リンクカードの文字(x>=100)が並んでいれば、アバターではなくカードの写真.
    暗い写真は、画面端で切れた部分が丸いアバターと同じ高さ・背景色の見た目になる(実機: 2026-10-14、人物写真つきの
    NHKカードの写真が作者になり、カードの説明文を作者名とする幽霊ノートが3件できた). 本物のアバターの行には、
    x>=100から始まる文字は無い(作者名はx=45〜80から始まる. 右端のメニューは SIDE_X_MIN 以降)."""
    return any(K.LINK_CARD_X_MIN <= l.x < K.SIDE_X_MIN and run[0] - 4 <= l.cy <= run[1] + 4 for l in seg)


# ---------- ブロックへの分割 ----------
def split_blocks(screen: Screen) -> list[Block]:
    all_lines = merge_fragments([ln for ln in screen.lines if ln.y > K.TOP_MARGIN])
    lines: list[Line] = []
    for ln in all_lines:
        flat = ln.text.replace(" ", "").replace(" ", "")
        if TXT_CUT in flat:
            lines.append(Line(MARK_CUT, 0, ln.y, 0, ln.h))
        elif TXT_END in flat:
            lines.append(Line(MARK_END, 0, ln.y, 0, ln.h))
        else:
            lines.append(ln)

    def is_boundary(ln: Line) -> bool:
        return ln.text in (MARK_CUT, MARK_END) or is_time_text(ln.text)

    runs = avatar_runs(screen)
    blocks: list[Block] = []
    prev_idx = -1
    prev_y = K.TOP_MARGIN
    for idx, tl in enumerate(lines):
        if not is_boundary(tl):
            continue
        seg = lines[prev_idx + 1: idx]
        seg_top = prev_y
        prev_idx = idx
        prev_y = tl.y + tl.h
        if tl.text in (MARK_CUT, MARK_END):
            marker = Block(kind="cut" if tl.text == MARK_CUT else "end", y_top=tl.y, y_time=tl.y, complete=True)
            if marker.kind == "end":
                # コメント欄の終わりの直前(最後のコメントの時刻行のすぐ下)には、本来、文字が無い。あれば、最後のコメントの
                # 時刻の行を読み落とし、そのコメントが終端の手前に埋もれた疑い
                stray = [l for l in seg if l.x >= K.NAME_X_MIN and not (l.x > K.SIDE_X_MIN and l.w < K.SIDE_W_MAX) and len(l.text.strip()) >= 3]
                marker.lines = stray
                marker.suspicious = bool(stray)
            blocks.append(marker)
            continue

        kind = "note" if tl.x < K.NOTE_X_MAX else "comment"
        cands = [r for r in runs if seg_top - 2 <= r[0] and r[1] <= tl.y and not beside_card_text(seg, r)]

        def named(r: tuple[float, float]) -> bool:
            return any(K.NAME_X_MIN < l.x < K.NAME_X_MAX and r[0] - 4 <= l.cy <= r[1] + 4 for l in seg)

        # 名前が作者位置(x=45〜70)に並ぶアバターを優先(検索欄・「大事なノート」帯などは名前が無い)
        named_runs = [r for r in cands if named(r)]
        run = named_runs[0] if named_runs else (cands[0] if cands else None)
        # 1つの区切り(時刻行から時刻行まで)の中に、名前つきのアバターが2つ以上ある = 途中の投稿の時刻行を読み落とし、
        # 隣り合う投稿が1つに合体している(実機で発生: 2026-09-29、hibyeのノート自身の時刻行を読み落とし、
        # 「作者hibye・時刻とコメント数はNaozoのもの」という幽霊ノートが作られ、本番にも送られた)。完全なブロックとしては扱わない
        merged = len(named_runs) >= 2
        if run and run[0] <= K.AVATAR_TOP_EDGE:
            run = None   # 画面上端で切れたアバター: 作者名が見えていない可能性

        main = [l for l in seg if not (l.x > K.SIDE_X_MIN and l.w < K.SIDE_W_MAX)]
        if run:
            ry0, ry1 = run
            head = [l for l in main if K.NAME_X_MIN < l.x < K.SIDE_X_MIN and ry0 - 4 <= l.cy <= ry1 + 4]
            author = clean_name(head[0].text) if head else clean_name(screen.ocr_region(44, ry0 - 2, 280, ry1 - ry0 + 4))
            rest = [l for l in main if l.cy > ry1 + 2]
            y_top = ry0
        else:
            author, rest, y_top = "", main, (main[0].y if main else tl.y)
        if not rest and not author:
            continue

        b = Block(kind=kind, author=author or ("?" if run else ""), time_raw=restore_dropped_ichi(screen, tl),
                  y_top=y_top, y_time=tl.y, complete=run is not None and not merged)
        b.badge = has_badge(screen, run[0], run[1]) if run else False

        if kind == "note":
            cy = tl.y - K.COUNTS_ROW_ABOVE_TIME
            counts = read_counts(screen, cy)
            band = (cy - 12, cy + 12) if counts else None
            if counts:
                b.reactions, b.comments, b.comment_icon = counts
                b.counts_y = cy
            # 数の行の右側(共有アイコン・リアクションの顔アイコン)の誤読は、本文でもリンクカードでもない(カードは必ず数の行より上)。
            # 顔アイコンは「1きききき」などと読まれ、x≥100 なのでカードの題名と誤認される(画面をタイルに分けて読むと拾うことが
            # ある: 2026-10-10 の検証で、カードの無いノートの題名が「1きききき」になった)。件数が読めたかどうかによらず捨てる
            rest = [l for l in rest if not (l.x >= K.LINK_CARD_X_MIN and cy - 12 <= l.cy <= cy + 12)]
            rest = drop_card_garbage(rest, cy if counts else None)
            all_rest = rest
            for l in rest:
                t = l.text.strip()
                if band and band[0] <= l.cy <= band[1] and l.x < K.NOTE_X_MAX + 10:
                    continue                                   # 数の行の文字(アイコンの誤読を含む)
                if TXT_MORE in t.replace(" ", "") and l.x < K.LINK_CARD_X_MIN:
                    b.more_y, b.more_x = l.cy, screen.text_center_x(l, TXT_MORE)
                    stripped = t.replace(TXT_MORE, "").strip(" .…・")
                    if stripped:
                        b.lines.append(Line(stripped, l.x, l.y, l.w, l.h, l.conf))
                elif is_card_text(l, all_rest):
                    b.link_title = (b.link_title + " " + t).strip()
                else:
                    b.lines.append(l)
        else:
            b.lines = list(rest)
        confs = [l.conf for l in b.lines]
        b.min_conf = min(confs) if confs else 1.0
        b.suspicious = merged or any(clock_like(l.text) for l in b.lines)
        blocks.append(b)
    return blocks
