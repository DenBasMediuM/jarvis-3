#!/bin/bash
# PreToolUse (Bash): перед `git commit` проверяет, что при изменении разделов витрины
# обновлена и справка (docs/shared/help-content.js). Обойти: [help-ok] в сообщении коммита.
input=$(cat)
cmd=$(printf '%s' "$input" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("tool_input",{}).get("command",""))' 2>/dev/null)
cwd=$(printf '%s' "$input" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("cwd",""))' 2>/dev/null)

printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+commit([[:space:]]|$)' || exit 0
printf '%s' "$cmd" | grep -Fq '[help-ok]' && exit 0

repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
top=$(git -C "${cwd:-$repo}" rev-parse --show-toplevel 2>/dev/null)
[ -n "$top" ] && [ "$(cd "$top" && pwd -P)" = "$repo" ] || exit 0

changed=$( { git -C "$repo" diff HEAD --name-only; git -C "$repo" ls-files --others --exclude-standard docs; } | sort -u )
modules=$(printf '%s\n' "$changed" | grep -E '^docs/' \
  | grep -Ev '(^|/)data\.json$' \
  | grep -Ev '^docs/(shared|masters-kpi)/')
[ -z "$modules" ] && exit 0
printf '%s\n' "$changed" | grep -qx 'docs/shared/help-content.js' && exit 0

{
  echo "Изменены разделы витрины, а справка (docs/shared/help-content.js) — нет:"
  printf '%s\n' "$modules" | sed 's/^/  /'
  echo "Обнови статью справки, перешли скриншоты (node scripts/help-shots/shoot.mjs <имя>)"
  echo "и PRODUCT.md — в этом же коммите. Если справка правда не нужна, добавь [help-ok] в сообщение коммита."
} >&2
exit 2
