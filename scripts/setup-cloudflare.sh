#!/usr/bin/env bash
# Guides someone through everything in docs/deploy.md, from the API token to
# the first passkey. Usage: bash scripts/setup-cloudflare.sh [number of a stage]
#
# It can be stopped and started again at any time: every stage first checks
# whether it is already done. Has to work with bash 3.2, which macOS comes with,
# and without jq. In bash 3.2, write "${name}" in front of Chinese characters,
# and do not expand empty arrays.
#
# Secrets are only in the memory of this script. They are never shown, written
# to a file, exported, or part of a command, where other programs could see them.
set -uo pipefail

# Otherwise variables of the same name that were exported stay exported.
unset CF_TOKEN ACCOUNT DOMAIN ADDRESS
CF_TOKEN='' ACCOUNT='' DOMAIN='' ADDRESS='' REPO=''
CF_API='https://api.cloudflare.com/client/v4'
WORKFLOW='verify.yml'
DEPLOY_STEP='Run pnpm deploy:cloudflare'
# Shows messages also while a check runs without output.
exec 3>&2

# ── What it looks like ─────────────────────────────────────
# One question at a time: bold question, gray hint, options, then `>` alone on
# a line, and afterwards what was chosen. Codes for colors only on a terminal.
TTY='' BOLD='' GRAY='' RED='' GREEN='' YELLOW='' BLUE='' RESET='' STEP=0
if [[ -t 1 ]]; then
  TTY=1
  if [[ -z "${NO_COLOR:-}" ]]; then
    BOLD=$'\033[1m' GRAY=$'\033[90m' RED=$'\033[31m' GREEN=$'\033[32m'
    YELLOW=$'\033[33m' BLUE=$'\033[94m' RESET=$'\033[0m'
  fi
fi

# Keeps what was there before in the history of the terminal.
clear_page() { [[ -z "$TTY" ]] || printf '\033[H\033[2J'; }
heading()    { printf '\n  %s%s%s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"; } # without an empty line below
say()        { printf '  %s\n' "$@"; }
hint()       { local _h; for _h in "$@"; do printf '  %s%s%s\n' "$GRAY" "$_h" "$RESET"; done; }
ok()         { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
# What happened, then what to do about it.
bad()        { printf '\n  %s✗ %s%s\n' "$RED" "$1" "$RESET"; shift; (( $# == 0 )) || printf '    %s\n' "$@"; }
# Costs money, replaces something or cannot be undone.
warn()       { printf '\n  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; shift; (( $# == 0 )) || printf '    %s\n' "$@"; }
die()        { bad "$@" >&3; exit 1; }
# Something to do, in any order.
action()     { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
# Something to do in this order. Numbers start again after a question or a page.
step()       { STEP=$((STEP + 1)); printf '\n  %s%d.%s %s\n' "$BLUE" "$STEP" "$RESET" "$1"; shift; (( $# == 0 )) || printf '     %s\n' "$@"; }
question()   { STEP=0; printf '\n  %s%s%s\n' "$BOLD" "$1" "$RESET"; shift; (( $# == 0 )) || hint "$@"; }

# Chinese characters have three bytes and two columns.
width() {
  local LC_ALL=C
  local ascii="${1//[^ -~]/}"
  echo $(( ${#ascii} + (${#1} - ${#ascii}) * 2 / 3 ))
}
pad() { printf '%s%*s' "$1" $(( $2 - $(width "$1") )) ''; } # text, columns

# Always prints the address, for when no browser opens.
open_url() {
  STEP=0
  printf '\n  %s↗%s 打開瀏覽器，沒有打開就用這個網址：\n\n  %s\n' "$GREEN" "$RESET" "$1"
  if command -v wslview >/dev/null; then wslview "$1"
  elif command -v powershell.exe >/dev/null; then
    powershell.exe -NoProfile -Command "Start-Process '${1//\'/%27}'" </dev/null
  elif command -v xdg-open >/dev/null; then xdg-open "$1"
  elif command -v open >/dev/null; then open "$1"
  fi >/dev/null 2>&1 || true
}

_read() { # variable, prompt, [-s]; removes spaces and \r around what was pasted
  local _v=""
  read -r ${3:-} -p "  $2" _v || { echo; bad "沒有輸入，結束"; exit 1; }
  [[ -z "${3:-}" ]] || echo
  _v="${_v//$'\r'/}"; _v="${_v#"${_v%%[![:space:]]*}"}"; _v="${_v%"${_v##*[![:space:]]}"}"
  printf -v "$1" '%s' "$_v"
}
ask() { # variable, default or '', question, hint...
  local _to="$1" _default="$2"; shift 2
  question "$@"; echo
  _read "$_to" "${BOLD}>${RESET} ${_default:+${GRAY}[${_default}]${RESET} }"
  [[ -n "${!_to}" ]] || printf -v "$_to" '%s' "$_default"
}
ask_secret() { # variable, question, hint...
  local _to="$1"; shift
  question "$@" "貼上時畫面不會有變化，這是正常的，直接按 Enter。"; echo
  _read "$_to" "${BOLD}>${RESET} " -s
  ok "收到 $(printf %s "${!_to}" | wc -m | tr -d ' ') 個字"
}
pause()   { local _p; echo; _read _p "${BOLD}${1:-完成後按 Enter}${RESET} "; }
confirm() { # question
  local _c; echo; _read _c "${YELLOW}?${RESET} ${BOLD}$1${RESET} ${GRAY}[y/N]${RESET} "
  if [[ "$_c" == [Yy]* ]]; then ok "是"; else hint "– 否"; return 1; fi
}

# Takes a number or a value. The first option is the default. With a label, it
# prints what was chosen, and shows the values. Long ones, like ids, are not shown.
choose() { # variable, label or '', question, hint or '', 'value|text'...
  local _to="$1" _label="$2" _n _i=0 _line _value _width=0 _w
  question "$3" ${4:+"$4"}; shift 4; echo
  for _line in "$@"; do
    _w=$(width "${_line#*|}"); (( _w <= _width )) || _width=$_w
  done
  for _line in "$@"; do
    _i=$((_i + 1)); _value="${_line%%|*}"
    [[ -n "$_label" ]] && (( ${#_value} <= 10 )) || _value=''
    printf '    %s%d%s  %s  %s%s%s%s\n' "$BOLD" "$_i" "$RESET" "$(pad "${_line#*|}" "$_width")" \
      "$GRAY" "$_value" "$( (( _i > 1 )) || printf '（預設）')" "$RESET"
  done
  echo
  while :; do
    _read _n "${BOLD}>${RESET} ${GRAY}[1]${RESET} "
    _n="${_n:-1}"; _i=0
    for _line in "$@"; do
      _i=$((_i + 1)); _value="${_line%%|*}"
      if [[ "$_n" == "$_i" || "$_n" == "$_value" ]]; then
        printf -v "$_to" '%s' "$_value"
        (( ${#_value} <= 10 )) && _value="（${_value}）" || _value=''
        [[ -z "$_label" ]] || ok "${_label}：${_line#*|}${_value}"
        return
      fi
    done
    bad "沒有這個選項" "請輸入 1 到 $#。"; echo
  done
}

# ── Shared functions ───────────────────────────────────────
TITLES=() GUIDES=() CHECKS=() INTROS=() RESULTS=()

# Names everything that is missing at once.
need() {
  local c missing=''
  for c in "$@"; do command -v "$c" >/dev/null || missing="${missing} $c"; done
  [[ -z "$missing" ]] || die "缺少工具：${missing# }" "請先安裝，再執行一次。"
}

# JSON to lines like `result.0.id<tab>value`. Stops at anything that is not JSON.
json_flat() {
  awk '
    function full(  i, p) { for (i = 1; i <= depth; i++) p = p (i > 1 ? "." : "") name[i]; return p }
    function done() { if (depth && list[depth]) name[depth]++; else if (depth) want = 1 }
    { text = text $0 " " }
    END {
      while (1) {
        sub(/^[ \t\r\n,:]+/, "", text)
        c = substr(text, 1, 1)
        if (c == "") exit
        if (c == "{" || c == "[") {
          depth++; list[depth] = (c == "["); name[depth] = 0; want = !list[depth]
          text = substr(text, 2)
        } else if (c == "}" || c == "]") {
          if (!depth) exit
          depth--; want = 0; text = substr(text, 2); done()
        } else {
          if (!match(text, /^"([^"\\]|\\.)*"/) && !match(text, /^[-+.0-9a-zA-Z]+/)) exit
          token = substr(text, 1, RLENGTH); text = substr(text, RLENGTH + 1)
          if (c == "\"") token = substr(token, 2, length(token) - 2)
          if (want) { name[depth] = token; want = 0 }
          else { print full() "\t" token; done() }
        }
      }
    }'
}

# One request. Sets CODE to the status, or 000 without an answer, and FLAT to
# the fields of the answer. The token and the body are not visible in `ps`.
request() { # method, address, [token], [JSON]
  local out
  if [[ -n "${4:-}" ]]; then
    out=$(printf %s "$4" | curl -sS --max-time 30 -w $'\n%{http_code}' -X "$1" \
      -H @<(printf 'Authorization: Bearer %s\n' "$3") -H 'Content-Type: application/json' \
      --data-binary @- "$2" 2>/dev/null)
  elif [[ -n "${3:-}" ]]; then
    out=$(curl -sS --max-time 30 -w $'\n%{http_code}' -X "$1" \
      -H @<(printf 'Authorization: Bearer %s\n' "$3") "$2" 2>/dev/null)
  else
    out=$(curl -sS --max-time 30 -w $'\n%{http_code}' -X "$1" "$2" 2>/dev/null)
  fi || true
  CODE="${out##*$'\n'}"; [[ "$CODE" =~ ^[0-9][0-9][0-9]$ ]] || CODE=000
  FLAT=$(printf '%s\n' "${out%$'\n'*}" | json_flat)
  [[ "$CODE" == 2* ]]
}
cf()    { request "$1" "$CF_API$2" "$CF_TOKEN" "${3:-}"; } # method, path, [JSON]
field() { printf '%s\n' "$FLAT" | awk -F '\t' -v key="$1" '$1 == key { print $2; exit }'; }

# Fails when it does not exist, and stops when GitHub does not say so.
gh_exists() { # path below the repository
  local error
  error=$(gh api "repos/$REPO/$1" --silent 2>&1) && return 0
  [[ "$error" == *"HTTP 404"* ]] || die "GitHub 沒有正常回應" "$error"
  return 1
}
gh_has_secret() { gh_exists "actions/secrets/$1" || { bad "GitHub 沒有 secret $1"; return 1; }; }
gh_has_var()    { gh_exists "actions/variables/$1" || { bad "GitHub 沒有 variable $1"; return 1; }; }
gh_secret()     { printf %s "$2" | gh secret set "$1" -R "$REPO" >/dev/null && ok "已存到 GitHub：$1"; }
gh_var()        { gh variable set "$1" -R "$REPO" --body "$2" >/dev/null && ok "已存到 GitHub：$1"; }

# The introduction says what the stage is for, to someone who does not know the words.
stage() { # title, function that guides, function that checks, introduction
  TITLES+=("$1"); GUIDES+=("$2"); CHECKS+=("$3"); INTROS+=("$4"); RESULTS+=('')
}

results() { # [number of stages]; one line for each stage that was done or left out
  local i
  for (( i = 0; i < ${1:-${#TITLES[@]}}; i++ )); do
    case "${RESULTS[i]}" in
      done) ok "$((i + 1))/${#TITLES[@]} ${TITLES[i]}（已完成）" ;;
      skipped) hint "– $((i + 1))/${#TITLES[@]} ${TITLES[i]}（略過）" ;;
    esac
  done
}

run_stages() { # [number of a stage to do again]
  local i n=${#TITLES[@]} a redo="${1:-}" left=''
  for (( i = 0; i < n; i++ )); do
    if [[ "$redo" != $((i + 1)) ]] && "${CHECKS[i]}" >/dev/null 2>&1; then
      RESULTS[i]='done'; ok "$((i + 1))/$n ${TITLES[i]}（已完成）"; continue
    fi
    while :; do
      clear_page
      [[ -z "$TTY" ]] || results "$i"
      heading "▸ $((i + 1))/$n · ${TITLES[i]}"
      echo; say "${INTROS[i]//$'\n'/$'\n'  }"
      if "${GUIDES[i]}" && "${CHECKS[i]}"; then RESULTS[i]='done'; break; fi
      # Also keeps the error on the page until there is an answer.
      choose a '' "這一關還沒完成，要怎麼做？" '' 'r|重做這一關' 's|先略過' 'q|離開'
      case "$a" in
        s) RESULTS[i]='skipped' left=1; break ;;
        q) echo; hint "再執行一次，就會從這裡繼續。"; exit 1 ;;
      esac
    done
    [[ "${RESULTS[i]}" != 'done' ]] || { echo; ok "這一關完成"; }
    [[ -z "$TTY" || "${RESULTS[i]}" != 'done' ]] || pause "按 Enter 繼續"
  done

  clear_page
  if [[ -n "$left" ]]; then
    heading "還沒全部完成"; echo; results; echo
    action "再執行一次，會從略過的地方繼續。"
    exit 1
  fi
  heading "設定完成"; echo; results
}

# ── Before the stages: which repository ────────────────────
find_repo() {
  local remote answer admin
  remote=$(git remote get-url origin 2>/dev/null) || remote=''
  remote="${remote%/}"; remote="${remote%.git}"
  case "$remote" in *github.com[:/]*/*) REPO="${remote##*github.com[:/]}" ;; esac

  if ! gh auth status -h github.com >/dev/null 2>&1; then
    warn "gh 還沒登入 GitHub"
    confirm "現在登入嗎？" || die "gh 還沒登入" "請先執行 gh auth login。"
    gh auth login -h github.com || die "gh 沒有登入成功"
  fi
  ask answer "$REPO" "要設定哪個 GitHub repo？" "對的話按 Enter 開始，不對就輸入 <帳號>/<名稱>。"
  REPO="$answer"
  [[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "repo 要寫成 <帳號>/<名稱>"
  admin=$(gh api "repos/$REPO" --jq .permissions.admin 2>/dev/null) || die "讀不到 ${REPO}" "請檢查名稱，以及 gh 登入的帳號。"
  [[ "$admin" == true ]] || die "你不是 ${REPO} 的管理員" "請先 fork，再用自己的 repo。"
  ok "repo：${REPO}"
  echo
}

# ── 1. Location, name and address ──────────────────────────
# Reads it back from GitHub, so that every stage also works alone.
worker_name() {
  gh_exists actions/variables/ANTHOTYPE_NAME || { echo anthotype; return; }
  gh api "repos/$REPO/actions/variables/ANTHOTYPE_NAME" --jq .value
}
has_domain() { gh_exists actions/secrets/ANTHOTYPE_DOMAIN; }

ask_domain() { # question, hint...; sets DOMAIN
  local pattern='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$'
  while :; do
    ask DOMAIN '' "$@"
    DOMAIN=$(printf %s "$DOMAIN" | tr '[:upper:]' '[:lower:]')
    if [[ "$DOMAIN" =~ $pattern ]]; then ok "網域：${DOMAIN}"; return; fi
    bad "這不是網域" "要像 photos.example.com，不加 https:// 和 /。"
  done
}

settings_guide() {
  local location name kind pattern='^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'
  if gh_exists actions/variables/ANTHOTYPE_LOCATION; then
    warn "已經設定過了，部署之後再改會這樣：" \
      "位置  沒有作用，資料不會搬" \
      "名稱  網站換成空的圖庫，原本的照片還在 Cloudflare" \
      "網址  所有 passkey 失效，要重新設定"
    confirm "還是要改嗎？" || return 0
  fi

  choose location '位置' "照片要放在哪一區？" "選離自己最近的，之後不能改。" \
    'apac|亞太' 'oc|大洋洲' 'weur|西歐' 'eeur|東歐' 'wnam|北美西部' 'enam|北美東部'

  while :; do
    ask name anthotype "取一個名稱" "Cloudflare 上的網站、資料庫和儲存空間都用它。"
    if [[ "$name" =~ $pattern ]]; then ok "名稱：${name}"; break; fi
    bad "這個名稱不能用" "3 到 50 個小寫英文、數字或 -，頭尾不能是 -。"
  done

  choose kind '' "網址要用哪一種？" "之後換網址，就要重新設定 passkey。" \
    'w|Cloudflare 送的 workers.dev 網址' 'd|自己的網域'
  DOMAIN=''
  if [[ "$kind" == d ]]; then
    ask_domain "輸入要給圖庫用的網址" "選還沒有用過的，例如 photos.example.com。" \
      "example.com 要先加進同一個 Cloudflare 帳號。"
    echo
    gh_secret ANTHOTYPE_DOMAIN "$DOMAIN" || return 1
  else
    ok "網址：workers.dev"
    if has_domain; then
      warn "原本設定的是自己的網域"
      confirm "要改用 workers.dev 嗎？" || return 1
      gh secret delete ANTHOTYPE_DOMAIN -R "$REPO" >/dev/null || return 1
      ok "已從 GitHub 刪除：ANTHOTYPE_DOMAIN"
    fi
    echo
  fi
  gh_var ANTHOTYPE_NAME "$name" || return 1
  # Last, because it tells that this stage is done.
  gh_var ANTHOTYPE_LOCATION "$location"
}
settings_check() { gh_has_var ANTHOTYPE_LOCATION; }

# ── 2. API token ───────────────────────────────────────────
# The keys are from developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/
token_page() {
  local keys='%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D'
  keys="${keys}%2C%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D"
  keys="${keys}%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D"
  if [[ "$1" == domain ]]; then
    keys="${keys}%2C%7B%22key%22%3A%22workers_routes%22%2C%22type%22%3A%22edit%22%7D"
    # To look for DNS records that the deployment would replace.
    keys="${keys}%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D"
    keys="${keys}%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22read%22%7D"
  fi
  printf '%s' "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B${keys}%5D&accountId=%2A&zoneId=all&name=anthotype%20deploy"
}

unreachable() { [[ "$CODE" == 000 || "$CODE" == 429 || "$CODE" == 5* ]]; }

# After a request that failed: whether the token or Cloudflare is the reason.
explain() { # permission
  if unreachable; then bad "Cloudflare 沒有正常回應（HTTP ${CODE}）" "等一下再試。"
  else bad "token 不能用 ${1}（HTTP ${CODE}）" "請確認有這個權限，也選對了帳號。"; fi
}

choose_account() {
  local i=0
  ACCOUNT=''
  # The reference does not say which permission this needs, so it may be empty.
  if cf GET '/accounts?per_page=50'; then
    while [[ -n "$(field "result.$i.id")" ]]; do i=$((i + 1)); done
  elif unreachable; then explain; return 1
  fi
  if (( i == 1 )); then
    ACCOUNT=$(field result.0.id)
    ok "帳號：$(field result.0.name)"
  elif (( i > 1 )); then
    local n lines=()
    for (( n = 0; n < i; n++ )); do lines+=("$(field "result.$n.id")|$(field "result.$n.name")"); done
    choose ACCOUNT '帳號' "要放在哪一個 Cloudflare 帳號？" '' "${lines[@]}"
  else
    bad "從 token 查不到帳號" "要請你從網頁複製 Account ID。"
    open_url 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'
    step "在「Account Details」找到「Account ID」。"
    step "按旁邊的複製。"
    while :; do
      ask ACCOUNT '' "貼上 Account ID"
      [[ "$ACCOUNT" =~ ^[0-9a-f]{32}$ ]] && break
      bad "這不是 Account ID" "它有 32 個字，只有 0-9 和 a-f。"
    done
  fi
}

# Only reading can be tried without changing something. Whether the token may
# also write turns out during the deployment.
check_permissions() {
  local failed=0
  # 10007: allowed to ask, but there is no address below workers.dev yet.
  if cf GET "/accounts/$ACCOUNT/workers/subdomain" || [[ "$(field errors.0.code)" == 10007 ]]; then
    ok "可以讀取網站程式（Workers）"
  else explain 'Workers Scripts'; failed=1; fi
  if cf GET "/accounts/$ACCOUNT/d1/database"; then ok "可以讀取資料庫（D1）"
  else explain D1; failed=1; fi
  while ! cf GET "/accounts/$ACCOUNT/r2/buckets"; do
    if [[ "$(field errors.0.code)" == 10042 || "$(field errors.0.message)" == *'enable R2'* ]]; then
      warn "還沒啟用 R2，它是 Cloudflare 存檔案的服務" \
        "照片會放在那裡。每個月 10 GB 以內免費，超過會自動收費。" \
        "價格：https://developers.cloudflare.com/r2/pricing/"
      open_url 'https://dash.cloudflare.com/?to=/:account/r2/overview'
      step "照畫面加上付款方式。"
      step "完成 R2 的訂閱，之後的東西 script 會建立。"
      pause "訂閱完成後按 Enter"
    else explain 'Workers R2 Storage'; failed=1; break; fi
  done
  (( failed )) || { ok "可以讀取照片的儲存空間（R2）"; return 0; }
  echo
  hint "可以在網頁上修改這個 token 的權限，再貼一次，不用重建。"
  return 1
}

read_token() { # sets CF_TOKEN and ACCOUNT when the token can be used
  local token answer kind=plain
  CF_TOKEN=''
  has_domain && kind=domain
  choose answer '' "已經有 token 了嗎？" "它也能刪掉照片，不要貼到對話或其他地方。" \
    'n|還沒有，打開網頁建立' 's|有了，直接貼上'
  if [[ "$answer" == n ]]; then
    open_url "$(token_page "$kind")"
    # The buttons are from developers.cloudflare.com/fundamentals/api/get-started/create-token/
    step "登入 Cloudflare，會看到建立 token 的表單。" "還沒有帳號就先註冊、驗證 email，再打開一次網址。"
    step "看「Policies」裡的權限，應該已經選好了。" "跟這張表一樣就不用動。「Edit」也可能寫成「Write」。" ''
    say '     Account   Workers Scripts      Edit' '     Account   D1                   Edit' \
      '     Account   Workers R2 Storage   Edit'
    [[ "$kind" == plain ]] || say '     Zone      Workers Routes       Edit' \
      '     Zone      Zone                 Read' '     Zone      DNS                  Read'
    # The link has to name accounts and zones, and only "all" is possible without their ids.
    step "把帳號的範圍從「All accounts」改成你的帳號。" "一定要改，不然這把鑰匙能打開你所有的帳號。"
    [[ "$kind" == plain ]] || step "把網域的範圍從「All zones」改成你的網域。" "例如 example.com，不是 photos.example.com。"
    step "到期日維持「No expiration」，IP 不用限制。"
    if [[ "$kind" == plain ]]; then
      step "按「Continue to summary」，看「Permission policies」。" "還有「All accounts」的話，按「Back」回去改。"
    else
      step "按「Continue to summary」，看「Permission policies」。" "還有「All accounts」或「All zones」的話，按「Back」回去改。"
    fi
    step "沒問題就按「Create token」。"
    step "複製 token，存進密碼管理員。" "它只會顯示一次，之後的關卡可能還要用。"
    step "回到這裡貼上。"
  fi
  while :; do
    ask_secret token "貼上剛才建立的 token"
    if ! [[ "$token" =~ ^[A-Za-z0-9_-]{20,}$ ]]; then bad "這不像 token" "請再複製一次。"; continue; fi
    CF_TOKEN="$token"
    cf GET /user/tokens/verify && [[ "$(field result.status)" == active ]] && break
    CF_TOKEN=''
    if unreachable; then explain; return 1; fi
    bad "Cloudflare 不接受這個 token" "請確認複製完整，也要是 user token，不是 Account token。"
  done
  ok "token 有效"
  choose_account && check_permissions && return 0
  CF_TOKEN='' ACCOUNT=''
  return 1
}

save_token() {
  gh_secret CLOUDFLARE_ACCOUNT_ID "$ACCOUNT" && gh_secret CLOUDFLARE_API_TOKEN "$CF_TOKEN"
}

# For later stages. GitHub never gives a secret back.
token_ready() {
  [[ -n "$CF_TOKEN" && -n "$ACCOUNT" ]] && return 0
  echo
  say "這一關要用到 Cloudflare 的 token，請再貼一次。"
  hint "存在 GitHub 的讀不回來。找不到就建新的，會一起換掉。"
  read_token && save_token
}

# A deployment from GitHub replaces DNS records of the same name without asking.
check_domain() {
  local zone='' part name service types i
  if [[ -z "$DOMAIN" ]]; then
    ask_domain "再輸入一次圖庫的網址，例如 photos.example.com" "要檢查它，但存在 GitHub 的讀不回來。"
    gh_secret ANTHOTYPE_DOMAIN "$DOMAIN" || return 1
  fi
  part="$DOMAIN"
  while [[ "$part" == *.* ]]; do
    cf GET "/zones?name=$part&account.id=$ACCOUNT" || { explain 'Zone（Read）'; return 1; }
    zone=$(field result.0.id)
    [[ -z "$zone" ]] || break
    part="${part#*.}"
  done
  if [[ -z "$zone" ]]; then
    bad "找不到 ${DOMAIN} 的網域" \
      "請確認它在這個帳號，token 的「Zone Resources」也有選到。" \
      "要換網域就先離開，再執行：" "bash scripts/setup-cloudflare.sh 1"
    return 1
  fi
  if [[ "$(field result.0.status)" != active ]]; then
    bad "${part} 還不是「Active」" "等它在 Cloudflare 生效再繼續。"; return 1
  fi
  ok "網域在這個帳號裡"
  cf GET "/zones/$zone/workers/routes" || { explain 'Workers Routes'; return 1; }
  ok "可以讀取網址設定（Workers Routes）"

  name=$(worker_name)
  cf GET "/accounts/$ACCOUNT/workers/domains?hostname=$DOMAIN" || { explain 'Workers Scripts'; return 1; }
  service=$(field result.0.service)
  if [[ -n "$service" && "$service" == "$name" ]]; then ok "這個網域已經是 ${name} 的"; return 0; fi
  if [[ -n "$service" ]]; then
    warn "${DOMAIN} 已經有人用了" "是另一個 Worker「${service}」，部署會把網域搶過來。"
    confirm "確定要用這個網域嗎？"
    return
  fi
  if cf GET "/zones/$zone/dns_records?name=$DOMAIN"; then
    types='' i=0
    while [[ -n "$(field "result.$i.type")" ]]; do types="${types} $(field "result.$i.type")"; i=$((i + 1)); done
    if (( i == 0 )); then ok "沒有同名的 DNS 紀錄"; return 0; fi
    warn "${DOMAIN} 已經有 DNS 紀錄（${types# }）" "部署會蓋掉它，原本的網站會打不開。"
  else
    explain 'DNS（Read）'
    warn "沒辦法檢查有沒有同名的 DNS 紀錄" "有的話會被蓋掉。請到「DNS」→「Records」自己看一下。"
  fi
  confirm "確定要用這個網域嗎？"
}

ensure_subdomain() {
  local name pattern='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
  if cf GET "/accounts/$ACCOUNT/workers/subdomain" && [[ -n "$(field result.subdomain)" ]]; then
    ok "網址：https://$(worker_name).$(field result.subdomain).workers.dev"
    return 0
  fi
  if unreachable; then explain; return 1; fi
  while :; do
    ask name '' "workers.dev 要用什麼名稱？" "網址會是 $(worker_name).<名稱>.workers.dev。" \
      "帳號裡所有的 Worker 都用同一個名稱。"
    [[ "$name" =~ $pattern ]] || { bad "這個名稱不能用" "只能用小寫英文、數字和 -，頭尾不能是 -。"; continue; }
    if cf PUT "/accounts/$ACCOUNT/workers/subdomain" "{\"subdomain\":\"$name\"}"; then
      ok "workers.dev 的名稱：${name}"; return 0
    fi
    # 10031: taken by someone else.
    [[ "$(field errors.0.code)" == 10031 ]] || break
    bad "已經有人用了" "請換一個。"
  done
  bad "沒辦法從這裡建立（HTTP ${CODE}）" "打開網頁一次，帳號就會得到名稱。"
  open_url 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'
  return 1
}

token_guide() {
  read_token || return 1
  # Before saving, or the next run would skip what is still wrong.
  if has_domain; then check_domain; else ensure_subdomain; fi || return 1
  echo
  save_token
}
token_check() { gh_has_secret CLOUDFLARE_ACCOUNT_ID && gh_has_secret CLOUDFLARE_API_TOKEN; }

# ── 3. Deploy ──────────────────────────────────────────────
# When the location, name or address changed last. Deployments before do not count.
settings_time() {
  local path time last=''
  for path in variables/ANTHOTYPE_LOCATION variables/ANTHOTYPE_NAME secrets/ANTHOTYPE_DOMAIN; do
    gh_exists "actions/$path" || continue
    time=$(gh api "repos/$REPO/actions/$path" --jq .updated_at) || return 1
    if [[ "$time" > "$last" ]]; then last="$time"; fi
  done
  printf %s "$last"
}

runs() { # query; prints `<id> <time>`, newest first
  gh api "repos/$REPO/actions/workflows/$WORKFLOW/runs?$1" --jq '.workflow_runs[] | "\(.id) \(.created_at)"'
}

# The whole run also succeeds when it skipped the deployment.
deploy_check() {
  local id time since list step
  since=$(settings_time) && list=$(runs 'branch=main&status=success&per_page=10') || { bad "讀不到 GitHub Actions 的紀錄"; return 1; }
  while read -r id time; do
    [[ -n "$id" && "$time" > "$since" ]] || continue
    step=$(gh api "repos/$REPO/actions/runs/$id/jobs?per_page=100" </dev/null --jq \
      ".jobs[] | select(.name == \"deploy\") | .steps[] | select(.name == \"$DEPLOY_STEP\") | .conclusion")
    if [[ "$step" == success ]]; then return 0; fi
  done <<<"$list"
  bad "還沒有用現在的設定部署成功過"
  return 1
}

active_run() { # prints the id of a run that uses the settings and has not ended
  local status id time since
  since=$(settings_time) || return 1
  for status in in_progress queued; do
    while read -r id time; do
      if [[ -n "$id" && "$time" > "$since" ]]; then echo "$id"; return; fi
    done <<<"$(runs "branch=main&event=workflow_dispatch&status=$status&per_page=5")"
  done
  return 1
}

watch_run() { # id
  local state tries=0 errors=0 jobs shown=''
  echo
  say "部署中，通常要十幾分鐘。也可以在網頁看進度："
  say "https://github.com/$REPO/actions/runs/$1"
  hint "可以按 Ctrl-C 離開，再執行一次會接著等。"
  echo
  while :; do
    if state=$(gh api "repos/$REPO/actions/runs/$1" --jq '"\(.status) \(.conclusion)"'); then
      errors=0
      jobs=$(gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" --jq \
        '"\([.jobs[] | select(.status == "completed")] | length)/\(.jobs | length)"') || jobs="$shown"
      if [[ "$jobs" != "$shown" ]]; then say "完成的工作：${jobs}"; shown="$jobs"; fi
      [[ "$state" != completed* ]] || break
    else
      errors=$((errors + 1))
      (( errors < 10 )) || { bad "一直連不到 GitHub"; return 1; }
    fi
    tries=$((tries + 1))
    (( tries < 360 )) || { bad "等了一小時還沒結束" "請看上面的網址。"; return 1; }
    sleep 10
  done
  [[ "$state" == 'completed success' ]] && return 0
  bad "部署沒有成功（${state#completed }）" "失敗的地方："
  gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" --jq '.jobs[]
    | select(.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out")
    | "    \(.name)：\([.steps[] | select(.conclusion == "failure") | .name] | join("、"))\n    \(.html_url)"'
  echo
  action "deploy 失敗：看 docs/deploy.md 的「出錯時」。"
  action "其他 job 失敗：跟這裡的設定無關，先重做一次。"
  return 1
}

deploy_guide() {
  local id before state i
  token_check || { bad "還沒有 token" "先完成第 2 關。"; return 1; }
  state=$(gh api "repos/$REPO/actions/workflows/$WORKFLOW" --jq .state) || state=missing
  if [[ "$state" != active ]]; then
    bad "GitHub Actions 還沒啟用（${state}）" "fork 預設是關的。"
    open_url "https://github.com/$REPO/actions"
    step "啟用 workflow。"
    step "左邊選「Verify」，有「Enable workflow」就按。"
    pause
  fi
  # A new deployment may have a new address.
  ADDRESS=''; git config --local --unset "anthotype.$REPO.address" 2>/dev/null

  if id=$(active_run); then
    echo; say "已經有一個部署在跑，接著等它。"
    watch_run "$id"; return
  fi
  echo
  hint "會部署 ${REPO} 的 main 分支，第一次也會建立資料庫。"
  confirm "現在部署嗎？" || return 1
  before=$(runs 'branch=main&event=workflow_dispatch&per_page=1') || return 1
  gh api -X POST "repos/$REPO/actions/workflows/$WORKFLOW/dispatches" -f ref=main --silent || { bad "沒辦法開始執行"; return 1; }
  for (( i = 0; i < 20; i++ )); do
    sleep 3
    id=$(runs 'branch=main&event=workflow_dispatch&per_page=1') || continue
    [[ -n "$id" && "$id" != "$before" ]] || continue
    watch_run "${id%% *}"; return
  done
  bad "已經要求執行，但找不到它" "請看 https://github.com/$REPO/actions"
  return 1
}

# ── 4. The website ─────────────────────────────────────────
# Remembered in .git/config, so that a finished setup needs no token to check.
known_address() {
  [[ -n "$ADDRESS" ]] || ADDRESS=$(git config --local --get "anthotype.$REPO.address" 2>/dev/null)
  [[ "$ADDRESS" =~ ^https://[a-z0-9.-]+$ ]]
}

find_address() {
  local host name
  known_address && return 0
  token_ready || return 1
  name=$(worker_name)
  cf GET "/accounts/$ACCOUNT/workers/domains?service=$name" || { explain 'Workers Scripts'; return 1; }
  host=$(field result.0.hostname)
  if [[ -z "$host" ]]; then
    if has_domain; then bad "${name} 還沒有自己的網域" "請重做第 3 關。"; return 1; fi
    cf GET "/accounts/$ACCOUNT/workers/subdomain" || { explain 'Workers Scripts'; return 1; }
    host="$name.$(field result.subdomain).workers.dev"
  fi
  ADDRESS="https://$host"
  git config --local "anthotype.$REPO.address" "$ADDRESS" 2>/dev/null || true
}

is_working() {
  request GET "$ADDRESS/api/status" && [[ "$(field database)" == ok && "$(field storage)" == ok ]]
}

site_guide() {
  local i
  find_address || return 1
  echo
  say "網址：${ADDRESS}"
  hint "等網站回應，新網址可能要幾分鐘。"
  for (( i = 0; i < 20; i++ )); do
    is_working && return 0
    sleep 15
  done
  return 0
}
site_check() {
  known_address || { bad "還不知道網址"; return 1; }
  is_working && { ok "資料庫和儲存空間都正常"; return 0; }
  case "$(field error.code)" in
    DATABASE_FAILED) bad "資料庫沒有回應" "免費用量可能用完了，每天 UTC 0 點重新計算。" ;;
    STORAGE_FAILED) bad "儲存空間沒有回應" "到「R2」確認 bucket 還在，訂閱也正常。" ;;
    *) bad "網站沒有正常回應（HTTP ${CODE}）" "${ADDRESS}/api/status" ;;
  esac
  return 1
}

# ── 5. Setup code and the first passkey ────────────────────
login_state() { request GET "$ADDRESS/api/login"; field state; }

copy() { # reads what to copy; the tools of Linux need a desktop
  if command -v clip.exe >/dev/null; then clip.exe
  elif command -v pbcopy >/dev/null; then pbcopy
  elif [[ -n "${WAYLAND_DISPLAY:-}" ]] && command -v wl-copy >/dev/null; then wl-copy
  elif [[ -n "${DISPLAY:-}" ]] && command -v xclip >/dev/null; then xclip -selection clipboard
  else cat; return 1
  fi >/dev/null 2>&1
}

# The Worker refuses weak codes, see worker/src/login/setup-code.ts.
is_strong() {
  local different
  [[ "$1" =~ ^[A-Za-z0-9_-]{24,200}$ ]] || return 1
  different=$(printf %s "$1" | fold -w 1 | sort -u | wc -l)
  (( different >= 10 )) || return 1
  ! printf %s "$1" | grep -Eiq 'example|changeme|replace|your-|setup-?code|password'
}

passkey_guide() {
  local code name state i answer
  find_address || return 1
  state=$(login_state)
  case "$state" in
    '') bad "網站沒有回應" "先完成第 4 關。"; return 1 ;;
    login)
      warn "這個網站已經有 passkey" "重新設定後，舊的 passkey 和登入都會失效。照片不受影響。"
      confirm "確定要重新設定嗎？" || return 0 ;;
  esac
  token_ready || return 1

  echo
  code=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  if is_strong "$code" && printf %s "$code" | copy >/dev/null; then
    ok "設定碼已經放進剪貼簿"
  else
    say "這裡不能用剪貼簿，所以設定碼由你產生。"
    step "用密碼管理員產生 32 個以上的英文和數字。"
    step "存起來，等一下在網站還要貼一次。"
    while :; do
      ask_secret code "貼上剛才產生的設定碼"
      is_strong "$code" && break
      bad "這組設定碼不能用" "太容易猜，或有英文、數字、- 和 _ 以外的字。"
    done
  fi

  name=$(worker_name)
  if ! cf PUT "/accounts/$ACCOUNT/workers/scripts/$name/secrets" \
    "{\"name\":\"SETUP_CODE\",\"text\":\"$code\",\"type\":\"secret_text\"}"; then
    explain 'Workers Scripts（Edit）'; return 1
  fi
  code=''
  ok "設定碼已經存到網站"
  hint "等網站換成新的設定碼。"
  # An older code that nobody used looks the same from outside.
  sleep 5
  for (( i = 0; i < 20; i++ )); do
    state=$(login_state)
    [[ "$state" != setup* || "$state" == setup-unusable ]] || break
    sleep 3
  done
  if [[ "$state" != setup && "$state" != setup-again ]]; then
    bad "網站還沒讀到設定碼（${state:-沒有回應}）" "等一下再重做這一關。"; return 1
  fi

  open_url "$ADDRESS"
  step "在「設定碼」貼上（Ctrl+V 或 ⌘V）。"
  step "按「建立 passkey」，照瀏覽器的指示做。"
  step "看到圖庫之後，回到這裡。"
  while :; do
    choose answer '' "passkey 建立好了嗎？" "網站說設定碼不對的話，等一下再貼一次。" \
      'y|建立好了' 'n|還是不行，產生新的設定碼'
    [[ "$answer" == y ]] || return 1
    [[ "$(login_state)" != login ]] || return 0
    bad "網站還沒有新的 passkey"
  done
}
passkey_check() {
  known_address || { bad "還不知道網址"; return 1; }
  [[ "$(login_state)" == login ]] || { bad "網站還沒有 passkey"; return 1; }
}

# ── Start ──────────────────────────────────────────────────
stage '位置、名稱和網址' settings_guide settings_check \
  '先決定照片放在哪裡、網站叫什麼。
之後很難改，但不確定的話，用預設值就好。'
stage 'Cloudflare 的 API token' token_guide token_check \
  'token 像一把鑰匙，讓 GitHub 能替你部署到 Cloudflare。
在網頁上建立它，再貼回這裡。'
stage '部署' deploy_guide deploy_check \
  '把 anthotype 裝到你的 Cloudflare 帳號。
GitHub 會先跑測試，通過後自動安裝，你只要等。'
stage '確認網站正常' site_guide site_check \
  '看看網站打不打得開、能不能存資料。
這一關不用你動手。'
stage '設定碼和第一把 passkey' passkey_guide passkey_check \
  'passkey 讓你用指紋、臉或裝置的密碼登入網站。
設定碼用來證明網站是你的，建立第一把 passkey 時要貼上。'

# A function is read completely before it runs, so that someone can replace this
# file in the meantime.
main() {
  if [[ -n "${1:-}" ]] && ! [[ "$1" =~ ^[1-5]$ ]]; then die "關卡編號是 1 到 5"; fi
  cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
  need git gh curl awk od fold
  clear_page
  heading "把 anthotype 部署到 Cloudflare"
  echo
  hint "共 ${#TITLES[@]} 關。隨時可以按 Ctrl-C 離開，再執行會接著做。"
  find_repo
  run_stages "${1:-}"
  echo
  say "你的圖庫：${ADDRESS}"
  echo
  action "加其他裝置：從圖庫的選單按「新增裝置」。"
  action "之後推到 main 會自動部署，不用再執行這支 script。"
  exit 0
}
main "$@"
