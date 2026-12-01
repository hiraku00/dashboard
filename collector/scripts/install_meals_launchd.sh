#!/bin/sh
# 食事記録の解析(collector/meals)を、5分ごとに動かす launchd を入れる。
set -eu

project_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
template="$project_root/collector/launchd/com.watch-list.meals-analyze.plist.template"
target="$HOME/Library/LaunchAgents/com.watch-list.meals-analyze.plist"

# 成分表(import_foods.py が作る)が無いうちは、入れても解析が始まらない
if [ ! -f "$project_root/collector/data/meals/foods.csv" ]; then
  echo "成分表がまだありません。先に: cd collector && python3 -m meals.import_foods <成分表.xlsx>" >&2
  exit 1
fi

mkdir -p "$(dirname -- "$target")" "$project_root/collector/data/meals"
sed "s|__PROJECT_ROOT__|$project_root|g" "$template" > "$target"
plutil -lint "$target"

domain="gui/$(id -u)"
launchctl bootout "$domain/com.watch-list.meals-analyze" 2>/dev/null || true
launchctl bootstrap "$domain" "$target"
echo "Installed $target"
