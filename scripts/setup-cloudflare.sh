#!/usr/bin/env bash
# 用法：bash <這個檔案> [要重做的關卡編號]
set -uo pipefail

# ── 共用函式，照抄不改 ─────────────────────────────────────
TITLES=() GUIDES=() CHECKS=() SKIPPED=() PROBE=0
say()  { printf '  %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$*"; }

# 缺工具時一次列完再停
need() {
  local c missing=()
  for c in "$@"; do command -v "$c" >/dev/null || missing+=("$c"); done
  (( ${#missing[@]} == 0 )) || { bad "請先安裝：${missing[*]}"; exit 1; }
}

# 一定會印出網址，打不開瀏覽器時可以自己點
open_url() {
  say "↗ $1"
  if command -v wslview >/dev/null; then wslview "$1"
  elif command -v powershell.exe >/dev/null; then
    powershell.exe -NoProfile -Command "Start-Process '${1//\'/%27}'" </dev/null
  elif command -v xdg-open >/dev/null; then xdg-open "$1"
  elif command -v open >/dev/null; then open "$1"
  fi >/dev/null 2>&1 || true
}

_read() { # 變數 提示 [-s]；去掉貼上時多出來的空白和 \r
  local _v=""
  read -r ${3:-} -p "  $2 " _v || { echo; bad "沒有輸入，結束"; exit 1; }
  [[ -z "${3:-}" ]] || echo
  _v="${_v//$'\r'/}"; _v="${_v#"${_v%%[![:space:]]*}"}"; _v="${_v%"${_v##*[![:space:]]}"}"
  printf -v "$1" '%s' "$_v"
}
ask()        { _read "$1" "$2"; }
ask_secret() { _read "$1" "$2（不會顯示）" -s; say "收到 $(printf %s "${!1}" | wc -m | tr -d ' ') 個字"; }
pause()      { local _p; _read _p "${1:-完成後按 Enter}"; }
confirm()    { local _c; (( PROBE )) && return 1; _read _c "$1 [y/N]"; [[ "$_c" == [Yy]* ]]; }

# 帶 token 的 GET，印出回應；不是 2xx 就失敗。token 不會出現在 ps 裡
api_get() { # token 網址
  local out code
  out=$(curl -sS --max-time 20 -w $'\n%{http_code}' -H @<(printf 'Authorization: Bearer %s\n' "$1") "$2") || return 1
  code="${out##*$'\n'}"; printf '%s\n' "${out%$'\n'*}"
  [[ "$code" == 2* ]] || { bad "HTTP $code：$2" >&2; return 1; }
}

gh_secret()     { printf %s "$2" | gh secret set "$1" -R "$REPO" >/dev/null && ok "已寫入 GitHub secret $1"; }
gh_var()        { gh variable set "$1" -R "$REPO" --body "$2" >/dev/null && ok "已寫入 GitHub variable $1"; }
gh_has_secret() { gh api "repos/$REPO/actions/secrets/$1" --silent 2>/dev/null || { bad "GitHub 沒有 secret $1"; return 1; }; }
gh_has_var()    { gh api "repos/$REPO/actions/variables/$1" --silent 2>/dev/null || { bad "GitHub 沒有 variable $1"; return 1; }; }

write_env() { # 檔案 名稱 值；檔案沒被 git 忽略就不寫
  local tmp q="'\\''"
  git check-ignore -q "$1" || { bad "$1 沒有被 .gitignore 忽略，不寫入"; return 1; }
  [[ -e "$1" ]] || ( umask 077; : >"$1" )
  tmp=$(mktemp) || return 1
  grep -v "^$2=" "$1" >"$tmp"
  printf "%s='%s'\n" "$2" "${3//\'/$q}" >>"$tmp"
  cat "$tmp" >"$1" && rm -f "$tmp" && ok "已寫入 $1 的 $2"
}

stage() { TITLES+=("$1"); GUIDES+=("$2"); CHECKS+=("$3"); } # 標題 帶人做的函式 檢查函式

run_stages() { # [要重做的關卡編號]
  local i n=${#TITLES[@]} a redo="${1:-}"
  [[ -z "$redo" ]] || { [[ "$redo" =~ ^[1-9][0-9]*$ ]] && (( redo <= n )); } || { bad "關卡編號是 1 到 $n"; exit 1; }
  for (( i = 0; i < n; i++ )); do
    printf '\n\033[1m[%d/%d] %s\033[0m\n' $((i + 1)) "$n" "${TITLES[i]}"
    PROBE=1
    if [[ "$redo" != $((i + 1)) ]] && "${CHECKS[i]}" >/dev/null 2>&1; then PROBE=0; ok "已經完成，略過"; continue; fi
    PROBE=0
    until "${GUIDES[i]}" && "${CHECKS[i]}"; do
      ask a "還沒完成。Enter 重做這一關，s 先略過，q 離開："
      case "$a" in
        [Ss]*) SKIPPED+=("$((i + 1)). ${TITLES[i]}"); continue 2 ;;
        [Qq]*) say "再執行一次就會從沒完成的地方繼續。"; exit 1 ;;
      esac
    done
    ok "檢查通過"
  done
  echo
  if (( ${#SKIPPED[@]} )); then bad "還沒完成："; printf '    %s\n' "${SKIPPED[@]}"; exit 1; fi
  ok "全部完成"
}
# ── 共用函式結束 ───────────────────────────────────────
