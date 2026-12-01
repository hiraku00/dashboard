"""食事記録(/meals)の Mac 側: 写真を `claude -p` で解析して、栄養を成分表から計算し、Portal へ戻す。

設計は docs/meal-log-design.md。標準ライブラリだけで動く(launchd が使う /usr/local/bin/python3 に追加の pip が要らない。
certifi があれば TLS の証明書に使う)。
"""

VERSION = "meals/1"
