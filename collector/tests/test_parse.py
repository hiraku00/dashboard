from line_openchat import parse as P
from sim import SimChat, SimComment, SimNote


def blocks_at(chat, y=0.0):
    chat.scroll_y = y
    return P.split_blocks(chat.screen())


def make_chat():
    return SimChat([
        SimNote("参加者F", "9/22放送のドキュメンタリーがとても面白かったのでシェアします。", "11 時間前", reactions=3),
        SimNote("ちきりん", "9月23日の報道特集の真ん中あたり。\n\n鉄道会社が海外に作った工場について", "昨日 午後 9:46", badge=True,
                card="工場ニュース", reactions=75,
                comments=[SimComment("参加者G", "番組の話を思い出しました。", "7時間前"),
                          SimComment("ちきりん", "補足です。", "5時間前", badge=True)], open=True),
        SimNote("参加者E", "ビル名鑑 https://example.com/a", "昨日 午後 12:59", reactions=17),
    ], jitter=False)


def test_notes_and_counts_are_read():
    chat = make_chat()
    chat.notes[1].open = False
    bs = [b for b in blocks_at(chat) if b.kind == "note"]
    assert [b.author for b in bs] == ["参加者F", "ちきりん", "参加者E"]
    assert [b.comments for b in bs] == [0, 2, 0]
    assert bs[1].badge and not bs[0].badge and not bs[2].badge
    assert all(b.complete for b in bs)


def test_paragraphs_and_wrapping():
    bs = [b for b in blocks_at(make_chat()) if b.kind == "note"]
    body = bs[1].text
    assert "\n\n" in body                       # 空行は段落の区切りとして残る
    assert "鉄道会社が海外に作った工場について" in body


def test_link_card_garbage_is_dropped_and_title_kept():
    b = [b for b in blocks_at(make_chat()) if b.kind == "note"][1]
    assert "地球" not in b.text                 # 画像内の文字をOCRが拾ったもの
    assert "工場ニュース" in b.link_title


def test_reaction_row_text_is_not_part_of_body():
    for b in blocks_at(make_chat()):
        assert "@" not in b.text and "山" not in b.text


def test_comment_blocks_have_author_badge_and_body():
    bs = [b for b in blocks_at(make_chat()) if b.kind == "comment"]
    assert [(b.author, b.badge) for b in bs] == [("参加者G", False), ("ちきりん", True)]
    assert bs[0].text == "番組の話を思い出しました。"
    assert bs[1].time_raw == "5時間前"


def test_end_marker_follows_the_last_comment():
    bs = blocks_at(make_chat())
    kinds = [b.kind for b in bs]
    assert kinds[-2:] == ["note", "note"] or "end" in kinds
    i = kinds.index("end")
    assert kinds[i - 1] == "comment"


def test_block_cut_at_top_is_incomplete():
    chat = make_chat()
    bs = blocks_at(chat, 185)                   # ちきりんのアバターが画面の上端で切れる位置
    first = bs[0]
    assert not first.complete


def test_short_author_name_falls_back_to_region_ocr():
    chat = make_chat()
    chat.notes[1].comments[0].author = "K"
    bs = [b for b in blocks_at(chat) if b.kind == "comment"]
    assert bs[0].author in ("K", "?")


import pytest


@pytest.mark.parametrize("share_w", [16.0, 13.5, 12.0])
@pytest.mark.parametrize("reactions,count", [(3, 8), (85, 8), (327, 0), (21, 24), (5, 100)])
def test_counts_are_read_correctly_even_if_the_share_icon_is_narrow(share_w, reactions, count):
    """実機で、共有アイコンが13.5ptと細く、数字の塊と誤認して「8」を「81」と読んだ(件数不一致を繰り返した)."""
    chat = SimChat([SimNote("参加者A", "本文です。", "昨日 午前 9:45", reactions=reactions,
                            comments=[SimComment("参加者B", f"コメント{i}", "1時間前") for i in range(count)])], jitter=False)
    chat.share_w = share_w
    note = next(b for b in blocks_at(chat) if b.kind == "note")
    assert (note.comments, note.comment_icon is not None) == (count, True)


def test_single_digit_count_is_not_lost_when_the_first_ocr_attempt_returns_nothing():
    """1桁の数字は、異なる repeat(横に並べる数)で2回以上一致するまで確定させない。
    ただし、打ち切りの判定にその条件が抜けていて、最初の読み取り(repeat=3)がたまたま失敗し、
    続く2回がどちらも repeat=5 で一致しただけで打ち切ってしまい、確からしい読みを「不明」として捨てていた(実機で発生)。"""
    chat = SimChat([SimNote("参加者A", "本文です。", "昨日 午前 9:45", reactions=25,
                            comments=[SimComment("参加者B", "コメント", "1時間前") for _ in range(8)])], jitter=False)
    chat.digit_flaky_first = True
    note = next(b for b in blocks_at(chat) if b.kind == "note")
    assert note.comments == 8


def test_a_note_whose_time_row_is_missing_is_not_merged_with_the_next_note_into_a_complete_block():
    """途中の投稿の時刻行をOCRが読み落とすと、隣り合う2つの投稿が1つの区切りに合体する。以前は、先頭のアバターの作者名を採り、
    「作者は前のノート・時刻とコメント数は次のノートのもの」という幽霊ノートを完全なブロックとして作った
    (2026-09-29の実機事故: 作者hibye・時刻とコメント数55はNaozo。本番にも送られた)。合体したブロックは完全とは扱わない。"""
    chat = SimChat([SimNote("hibye", "hibyeの本文です。", "昨日 午前 0:14", reactions=11),
                    SimNote("Naozo", "Naozoの本文です。", "一昨日 午後 11:27", reactions=55)], jitter=False)
    screen = chat.screen()
    assert [(b.author, b.complete) for b in P.split_blocks(screen) if b.kind == "note"] == [("hibye", True), ("Naozo", True)]
    screen.lines = [l for l in screen.lines if l.text != "昨日 午前 0:14"]        # hibye自身の時刻行を読み落とした
    notes = [b for b in P.split_blocks(screen) if b.kind == "note"]
    assert notes and not any(b.complete for b in notes), [(b.author, b.time_raw, b.complete) for b in notes]
    assert all(b.suspicious for b in notes)


def test_counts_row_without_any_number_reads_as_zero_reactions_and_zero_comments():
    """リアクションもコメントも0件のノートは、カウント行に数字が1つも無く、アイコン3つだけ(実機で確認: わを 2026-09-29)。
    以前は「読めない」とし、コメント数もコメントアイコンの位置も特定できず、新着ノートが要確認になった。"""
    chat = SimChat([SimNote("わを", "本文です。", "22分前", reactions=0)], jitter=False)
    note = next(b for b in P.split_blocks(chat.screen()) if b.kind == "note")
    assert (note.reactions, note.comments) == (0, 0)
    assert note.comment_icon is not None and note.counts_y is not None


def test_counts_row_with_only_reactions_still_reads_zero_comments():
    chat = SimChat([SimNote("はるも", "本文です。", "1時間前", reactions=5)], jitter=False)
    note = next(b for b in P.split_blocks(chat.screen()) if b.kind == "note")
    assert (note.reactions, note.comments) == (5, 0)


def test_body_line_split_into_a_right_fragment_is_not_taken_for_card_text():
    """本文2行目の右半分が別の断片になっても(x≥100)カードの文字と誤認せず、そこから下の本文を捨てない."""
    body = [P.Line("映像の世紀 AI 未来を夢みたふたりの天才", 18, 240, 258, 14),
            P.Line("10月1日 映像の世紀バタフライエフェクト", 18, 255, 243, 14),
            P.Line("未来を夢みたふたり", 309, 255, 112, 14),
            P.Line("現在のAIブームがどこから始まったのか", 18, 320, 300, 14),
            P.Line("とりあえず、今後が楽しみではある。", 18, 480, 250, 14)]
    kept = P.drop_card_garbage(body, 700.0)
    assert [l.text for l in kept] == [l.text for l in body]
    card = [P.Line("映像の世紀バタフライエフェクト", 130, 700 - 150, 200, 14), P.Line("地球", 40, 700 - 150, 30, 14)]
    kept = P.drop_card_garbage(body + card, 700.0)
    assert "地球" not in [l.text for l in kept]                  # 本物のカードの画像内の文字は、これまでどおり捨てる
    assert "とりあえず、今後が楽しみではある。" in [l.text for l in kept]


def test_url_line_after_a_line_reaching_the_right_edge_is_not_glued_to_it():
    """前の行が右端まで届いていても、URLで始まる行は前の文の続きではない(「…ふたりhttps://…」と1行に繋がっていた)."""
    lines = [P.Line("10月1日 映像の世紀バタフライエフェクト AI 未来を夢みたふたり", 18, 255, 400, 14),
             P.Line("https://www.nhk-ondemand.jp/goods/G2025146599SA000/?", 17, 270, 371, 14),
             P.Line("capid=sns002", 17, 285, 88, 14)]
    assert P.join_lines(lines, 380.0) == "10月1日 映像の世紀バタフライエフェクト AI 未来を夢みたふたり\nhttps://www.nhk-ondemand.jp/goods/G2025146599SA000/?capid=sns002"


def test_reaction_faces_on_the_counts_row_are_not_taken_for_card_text():
    """数の行の右端のリアクションの顔アイコンを、OCRが「1きききき」と読むことがある(x≥100 なので、カードの題名と誤認していた。
    画面をタイルに分けて読むと拾うことがある: 2026-10-10)。カードの無いノートの題名が汚れず、カードのあるノートの題名も変わらない."""
    chat = make_chat()
    chat.notes[1].open = False
    screen = chat.screen()
    before = [(b.author, b.link_title, b.text) for b in P.split_blocks(screen) if b.kind == "note"]
    for b in [b for b in P.split_blocks(screen) if b.kind == "note"]:
        cy = b.y_time - P.K.COUNTS_ROW_ABOVE_TIME
        screen.lines.append(P.Line("1きききき", 328.9, cy - 7, 50, 14))
    screen.lines.sort(key=lambda l: (round(l.y / 4), l.x))
    after = [(b.author, b.link_title, b.text) for b in P.split_blocks(screen) if b.kind == "note"]
    assert after == before
    assert before[0][1] == "" and "工場ニュース" in before[1][1]


def test_link_card_photo_is_not_taken_for_an_avatar_when_the_notes_header_is_scrolled_off():
    """暗い人物写真つきのリンクカードは、画面の端で切れた部分が、アバターと同じ高さ・背景色の見た目になる。以前は、その写真を
    アバターと見て、カードの説明文を作者名とする幽霊ノートを作った(2026-10-14の実機: もーしのNHKの投稿から3件)。
    アバターらしい画像の右にカードの文字(x>=100)が並ぶなら、アバターとしては扱わない."""
    chat = make_chat()
    chat.scroll_y = 255                         # ちきりんの作者名・アバターは画面の外、カードの題名は上端の少し下
    screen = chat.screen()
    card = next(l for l in screen.lines if l.x >= 100 and "工場ニュース" in l.text)
    screen._rects = [r for r in screen._rects if r[0] != 14]                         # カードの灰色の枠(暗い写真は背景と見分けにくい)
    screen._rects.append((16.0, card.y - 6, 40.0, card.y + 19, (200, 200, 200)))    # 写真の一部
    assert any(r[0] <= card.y <= r[1] for r in P.avatar_runs(screen))   # 写真の一部が、アバターの大きさの画像として検出される
    first = next(b for b in P.split_blocks(screen) if b.kind == "note")
    assert first.author == "" and not first.complete


class _StrokeScreen:
    """背景だけの画面に、(x0〜x1, y)の横棒を1本だけ描いたもの."""

    def __init__(self, stroke: tuple[float, float, float] | None):
        self.stroke = stroke

    def pixel(self, x, y):
        from line_openchat import layout as K
        if self.stroke and self.stroke[0] <= x <= self.stroke[1] and abs(y - self.stroke[2]) < 0.6:
            return (140, 140, 145)
        return tuple(K.BG)


def test_a_dropped_ichi_is_restored_from_the_stroke_left_of_the_line():
    """実機で(2026-10-31、cosm)、「一昨日 午前 7:24」を「昨日午前 7:24」と読み、行の左端が1文字ぶん(x=14.7→24.6)右にずれた."""
    from line_openchat.screen import Line
    dropped = Line("昨日午前 7:24", 24.6, 985.5, 78.7, 13.1)
    assert P.restore_dropped_ichi(_StrokeScreen((16.0, 24.0, 990.0)), dropped) == "一昨日午前 7:24"
    # 本当に「昨日」なら、左に横棒は無い
    assert P.restore_dropped_ichi(_StrokeScreen(None), Line("昨日 午前 8:23", 14.7, 246.2, 77.1, 15.1)) == "昨日 午前 8:23"
    # 正しく読めた「一昨日」や、他の表示には触らない
    assert P.restore_dropped_ichi(_StrokeScreen((16.0, 24.0, 990.0)), Line("一昨日 午前 7:24", 24.6, 985.5, 90, 13)) == "一昨日 午前 7:24"
    assert P.restore_dropped_ichi(_StrokeScreen((16.0, 24.0, 990.0)), Line("3時間前", 24.6, 985.5, 50, 13)) == "3時間前"


def test_ghost_ocr_line_is_dropped_but_real_tall_lines_are_kept():
    """画面に無い文字をOCRが作った、背の高い低信頼度の行は捨てる(実機: 高さ76pt・信頼度0.3)。
    本物の行は、保存済みの実画面で最大31pt(実機の撮影でも34pt)なので、信頼度が低くても残る。"""
    ghost = P.Line("NHKのクロースアップ袋の光と脂/p/ent", 68.5, 700.2, 262.3, 76.3, 0.3)
    real_tall = P.Line("番組全体を通してAを「作る側の問題」と「使う側の問題」がごちゃ混ぜ", 14, 300, 390, 34.1, 0.5)
    confident_tall = P.Line("大きな文字", 14, 400, 200, 60.0, 1.0)
    ghost_mid = P.Line("NHKのクロースアップ袋の光と脂/p/cone", 68.5, 700.2, 262.3, 77.0, 0.5)   # 同じ位置で、信頼度0.5で読まれることもある
    assert P.is_ghost_line(ghost) and P.is_ghost_line(ghost_mid)
    assert not P.is_ghost_line(real_tall) and not P.is_ghost_line(confident_tall)
    assert [l.text for l in P.merge_fragments([ghost, real_tall, confident_tall])] == [real_tall.text, confident_tall.text]


def test_avatar_with_badge_overhanging_the_right_edge_is_still_an_avatar():
    """公式バッジがアバターの右外側の列(x=47.5)まで張り出しても、アバターとして見つける(実機: 2026-12-09、ちきりん)。
    以前は、張り出した行で「右外側が背景でない」とアバターが途切れ、高さ21ptで22pt未満になり見落とした。
    見出しが作者なしの不完全なブロックになり、見出し探索が往復して止まった。実機の画素をそのまま再現する。"""
    from line_openchat import layout as K
    chat = SimChat([SimNote("ちきりん", "本文です。", "15時間前", badge=True, reactions=67)], jitter=False)
    screen = chat.screen()
    y0 = P.avatar_runs(screen)[0][0]
    # 実機の x=47.5 の列(アバター上端からの行: 21行目から 縁→青→縁)
    overhang = {21: (39, 61, 76), 22: (18, 117, 174), 23: (2, 160, 244), 24: (0, 165, 253), 25: (7, 144, 221), 26: (29, 84, 121)}
    base = screen.pixel

    def pixel(x, y):
        if abs(x - K.AVATAR_RIGHT_BG_X) < 0.5 and int(y - y0) in overhang:
            return overhang[int(y - y0)]
        return base(x, y)
    screen.pixel = pixel
    runs = P.avatar_runs(screen)
    assert runs and runs[0][1] - runs[0][0] >= K.AVATAR_MIN_H, runs
    note = next(b for b in P.split_blocks(screen) if b.kind == "note")
    assert note.complete and note.author == "ちきりん"
