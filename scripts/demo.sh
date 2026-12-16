#!/usr/bin/env bash
# Quick smoke test against a running instance.
#   ./scripts/demo.sh                      -> localhost:3000
#   ./scripts/demo.sh https://api.onrender.com
set -uo pipefail

BASE="${1:-http://localhost:3000}"
pass=0
fail=0

check() {
  local name="$1" url="$2" expect="${3:-200}"
  local code
  code=$(curl -s -o /tmp/demo-body.json -w "%{http_code}" -m 90 "$url" 2>/dev/null || echo 000)
  if [ "$code" = "$expect" ]; then
    printf "  \033[32m✓\033[0m %-46s %s\n" "$name" "$code"
    pass=$((pass + 1))
  else
    printf "  \033[31m✗\033[0m %-46s got %s want %s\n" "$name" "$code" "$expect"
    fail=$((fail + 1))
  fi
}

echo "MangaShelf API smoke test -> $BASE"
echo
check "health"                       "$BASE/health"
check "sources"                      "$BASE/v1/sources"
check "trending (mangafire)"         "$BASE/v1/trending?limit=5"
check "trending (all, merged)"       "$BASE/v1/trending?source=all&limit=5"
check "genres"                       "$BASE/v1/genres"
check "search (all)"                 "$BASE/v1/search?q=naruto&limit=5"
check "manga detail (mangapill)"     "$BASE/v1/manga/mangapill/2"
check "manga detail (mangabuddy)"    "$BASE/v1/manga/mangabuddy/emperor-of-solo-play"
check "manga detail (anilist)"       "$BASE/v1/manga/anilist/30013"
check "chapters (mangapill)"         "$BASE/v1/manga/mangapill/2/chapters"
check "aggregate trending"           "$BASE/v1/aggregate/trending?limit=5"
check "error: unknown source"        "$BASE/v1/manga/nope/1" 404

echo
echo "passed: $pass   failed: $fail"
[ "$fail" -eq 0 ] || exit 1
