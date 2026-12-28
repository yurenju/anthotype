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

# ── Shared functions ───────────────────────────────────────
TITLES=() GUIDES=() CHECKS=() SKIPPED=()
say()  { printf '  %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$*"; }
die()  { bad "$*" >&3; exit 1; }

# Names everything that is missing at once.
need() {
  local c missing=''
  for c in "$@"; do command -v "$c" >/dev/null || missing="${missing} $c"; done
  [[ -z "$missing" ]] || die "請先安裝：${missing# }"
}

# Always prints the address, for when no browser opens.
open_url() {
  say "↗ $1"
  if command -v wslview >/dev/null; then wslview "$1"
  elif command -v powershell.exe >/dev/null; then
    powershell.exe -NoProfile -Command "Start-Process '${1//\'/%27}'" </dev/null
  elif command -v xdg-open >/dev/null; then xdg-open "$1"
  elif command -v open >/dev/null; then open "$1"
  fi >/dev/null 2>&1 || true
}

_read() { # variable, prompt, [-s]; removes spaces and \r around what was pasted
  local _v=""
  read -r ${3:-} -p "  $2 " _v || { echo; bad "沒有輸入，結束"; exit 1; }
  [[ -z "${3:-}" ]] || echo
  _v="${_v//$'\r'/}"; _v="${_v#"${_v%%[![:space:]]*}"}"; _v="${_v%"${_v##*[![:space:]]}"}"
  printf -v "$1" '%s' "$_v"
}
ask()        { _read "$1" "$2"; }
ask_secret() { _read "$1" "${2}（不會顯示）" -s; say "收到 $(printf %s "${!1}" | wc -m | tr -d ' ') 個字"; }
pause()      { local _p; _read _p "${1:-完成後按 Enter}"; }
confirm()    { local _c; _read _c "$1 [y/N]"; [[ "$_c" == [Yy]* ]]; }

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
  [[ "$error" == *"HTTP 404"* ]] || die "GitHub 沒有正常回應：${error}"
  return 1
}
gh_has_secret() { gh_exists "actions/secrets/$1" || { bad "GitHub 沒有 secret $1"; return 1; }; }
gh_has_var()    { gh_exists "actions/variables/$1" || { bad "GitHub 沒有 variable $1"; return 1; }; }
gh_secret()     { printf %s "$2" | gh secret set "$1" -R "$REPO" >/dev/null && ok "已寫入 GitHub secret $1"; }
gh_var()        { gh variable set "$1" -R "$REPO" --body "$2" >/dev/null && ok "已寫入 GitHub variable $1"; }

stage() { TITLES+=("$1"); GUIDES+=("$2"); CHECKS+=("$3"); } # title, function that guides, function that checks

run_stages() { # [number of a stage to do again]
  local i n=${#TITLES[@]} a redo="${1:-}"
  for (( i = 0; i < n; i++ )); do
    printf '\n\033[1m[%d/%d] %s\033[0m\n' $((i + 1)) "$n" "${TITLES[i]}"
    if [[ "$redo" != $((i + 1)) ]] && "${CHECKS[i]}" >/dev/null 2>&1; then ok "已經完成，略過"; continue; fi
   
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

# ── Before the stages: which repository ────────────────────
find_repo() {
  local remote answer admin
  remote=$(git remote get-url origin 2>/dev/null) || remote=''
  remote="${remote%/}"; remote="${remote%.git}"
  case "$remote" in *github.com[:/]*/*) REPO="${remote##*github.com[:/]}" ;; esac

  if ! gh auth status -h github.com >/dev/null 2>&1; then
    confirm "gh 還沒登入 GitHub，現在登入嗎？" || die "請先執行 gh auth login"
    gh auth login -h github.com || die "gh 沒有登入成功"
  fi
  ask answer "要設定的 GitHub repo${REPO:+ 是 ${REPO}，對的話按 Enter，不對就}輸入 <帳號>/<名稱>："
  REPO="${answer:-$REPO}"
  [[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "repo 要寫成 <帳號>/<名稱>"
  admin=$(gh api "repos/$REPO" --jq .permissions.admin 2>/dev/null) || die "讀不到 ${REPO}，請檢查名稱和 gh 登入的帳號"
  [[ "$admin" == true ]] || die "你不是 ${REPO} 的管理員，不能設定 secrets。請先 fork，再用自己的 repo"
  ok "repo：${REPO}"
}

# ── 1. Location, name and address ──────────────────────────
# Reads it back from GitHub, so that every stage also works alone.
worker_name() {
  gh_exists actions/variables/ANTHOTYPE_NAME || { echo anthotype; return; }
  gh api "repos/$REPO/actions/variables/ANTHOTYPE_NAME" --jq .value
}
has_domain() { gh_exists actions/secrets/ANTHOTYPE_DOMAIN; }

ask_domain() { # prompt; sets DOMAIN, which may be empty
  local pattern='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$'
  while :; do
    ask DOMAIN "$1"
    DOMAIN=$(printf %s "$DOMAIN" | tr '[:upper:]' '[:lower:]')
    [[ -z "$DOMAIN" || "$DOMAIN" =~ $pattern ]] && return
    bad "要像 photos.example.com，前面不加 https://，後面不加 /"
  done
}

settings_guide() {
  local location name pattern='^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'
  if gh_exists actions/variables/ANTHOTYPE_LOCATION; then
    bad "已經設定過了。如果也部署過，現在改會這樣："
    say "位置：沒有作用，資料不會搬。"
    say "名稱：會建立新的、空的圖庫，原本的照片還在，但網站看不到。"
    say "網址：所有 passkey 都不能用，要重新設定。"
    confirm "還是要改嗎？" || return 0
  fi

  say "照片放在哪一區，選離自己最近的。之後不能改。"
  say "apac 亞太、oc 大洋洲、weur 西歐、eeur 東歐、wnam 北美西部、enam 北美東部"
  while :; do
    ask location "位置，直接按 Enter 用 apac："
    location="${location:-apac}"
    case "$location" in apac | oc | weur | eeur | wnam | enam) break ;; esac
    bad "沒有這個位置"
  done

  while :; do
    ask name "Worker、資料庫和儲存空間的名稱，直接按 Enter 用 anthotype："
    name="${name:-anthotype}"
    [[ "$name" =~ $pattern ]] && break
    bad "3 到 50 個字，只能用小寫英文、數字和 -，開頭和結尾不能是 -"
  done

  say "網址決定之後，換掉就要重新設定 passkey。"
  say "要用自己的網域，它得先加進同一個 Cloudflare 帳號。選一個沒有用過的子網域。"
  ask_domain "自己的網域，例如 photos.example.com，不用的話直接按 Enter："
  if [[ -n "$DOMAIN" ]]; then
    gh_secret ANTHOTYPE_DOMAIN "$DOMAIN" || return 1
  elif has_domain; then
    confirm "原本設定了自己的網域，要改用 workers.dev 的網址嗎？" || return 1
    gh secret delete ANTHOTYPE_DOMAIN -R "$REPO" >/dev/null || return 1
    ok "已刪除 GitHub secret ANTHOTYPE_DOMAIN"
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
  if unreachable; then bad "Cloudflare 沒有正常回應（HTTP ${CODE}），等一下再試"
  else bad "token 不能用 ${1}（HTTP ${CODE}）。請確認有這個權限，也選對了帳號"; fi
}

choose_account() {
  local i=0 answer
  ACCOUNT=''
  # The reference does not say which permission this needs, so it may be empty.
  if cf GET '/accounts?per_page=50'; then
    while [[ -n "$(field "result.$i.id")" ]]; do i=$((i + 1)); done
  elif unreachable; then explain; return 1
  fi
  if (( i == 1 )); then
    ACCOUNT=$(field result.0.id)
    ok "Cloudflare 帳號：$(field result.0.name)"
  elif (( i > 1 )); then
    local n
    say "這個 token 可以用在幾個帳號："
    for (( n = 0; n < i; n++ )); do say "$((n + 1)). $(field "result.$n.name")"; done
    while :; do
      ask answer "要放在哪一個，輸入編號："
      [[ "$answer" =~ ^[1-9][0-9]?$ ]] && (( answer <= i )) && break
      bad "編號是 1 到 ${i}"
    done
    ACCOUNT=$(field "result.$((answer - 1)).id")
  else
    say "從 token 查不到帳號。打開的網頁裡，「Account Details」有「Account ID」可以複製。"
    open_url 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'
    while :; do
      ask ACCOUNT "貼上 Account ID："
      [[ "$ACCOUNT" =~ ^[0-9a-f]{32}$ ]] && break
      bad "Account ID 是 32 個 0-9 和 a-f"
    done
  fi
}

# Only reading can be tried without changing something. Whether the token may
# also write turns out during the deployment.
check_permissions() {
  local failed=0
  # 10007: allowed to ask, but there is no address below workers.dev yet.
  if cf GET "/accounts/$ACCOUNT/workers/subdomain" || [[ "$(field errors.0.code)" == 10007 ]]; then
    ok "Workers 可以讀取"
  else explain 'Workers Scripts'; failed=1; fi
  if cf GET "/accounts/$ACCOUNT/d1/database"; then ok "D1 可以讀取"
  else explain D1; failed=1; fi
  while ! cf GET "/accounts/$ACCOUNT/r2/buckets"; do
    if [[ "$(field errors.0.code)" == 10042 || "$(field errors.0.message)" == *'enable R2'* ]]; then
      bad "這個帳號還沒啟用 R2，照片會放在那裡"
      say "在打開的網頁加上付款方式，完成 R2 的訂閱。不用建立 bucket。"
      say "每個月 10 GB 以內免費，超過會自動收費，價格見 https://developers.cloudflare.com/r2/pricing/"
      open_url 'https://dash.cloudflare.com/?to=/:account/r2/overview'
      pause "訂閱完成後按 Enter，會再檢查一次"
    else explain 'Workers R2 Storage'; failed=1; break; fi
  done
  (( failed )) || { ok "R2 可以讀取"; return 0; }
  say "可以在同一頁編輯這個 token 的權限，再貼一次，不用重建。"
  return 1
}

read_token() { # sets CF_TOKEN and ACCOUNT when the token can be used
  local token answer kind=plain
  CF_TOKEN=''
  has_domain && kind=domain
  say "GitHub 用這個 token 部署。它也能刪掉照片，所以不要貼到對話或其他地方。"
  ask answer "按 Enter 打開建立 token 的網頁，已經有 token 就輸入 s："
  if [[ "$answer" != [Ss]* ]]; then
    open_url "$(token_page "$kind")"
    say "1. 沒有帳號的話，先註冊並驗證 email，再打開一次上面的網址。"
    say "2. 權限應該已經填好，請對一下，少的就補上，類型都選 Edit："
    say "   Account：Workers Scripts、D1、Workers R2 Storage"
    [[ "$kind" == plain ]] || say "   Zone：Workers Routes 選 Edit，Zone 和 DNS 選 Read"
    say "3. 「Account Resources」只選要用的帳號。"
    [[ "$kind" == plain ]] || say "   「Zone Resources」選「Specific zone」和你的網域。"
    say "4. 建立並複製 token。它只會顯示一次，之後的關卡可能還要用，先放進密碼管理員。"
  fi
  while :; do
    ask_secret token "貼上 token"
    if ! [[ "$token" =~ ^[A-Za-z0-9_-]{20,}$ ]]; then bad "這不像 token，請再複製一次"; continue; fi
    CF_TOKEN="$token"
    cf GET /user/tokens/verify && [[ "$(field result.status)" == active ]] && break
    CF_TOKEN=''
    if unreachable; then explain; return 1; fi
    bad "Cloudflare 不接受這個 token。請確認複製完整，而且是在「My Profile」建立的"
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
  say "這一關要用到 Cloudflare 的 token。存在 GitHub 的讀不回來，所以要再貼一次。"
  say "找不到的話就建一個新的，GitHub 上的會一起換掉。"
  read_token && save_token
}

# A deployment from GitHub replaces DNS records of the same name without asking.
check_domain() {
  local zone='' part name service types i
  if [[ -z "$DOMAIN" ]]; then
    say "GitHub 裡的網域讀不回來，要檢查它，請再輸入一次。"
    while [[ -z "$DOMAIN" ]]; do ask_domain "自己的網域："; done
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
    bad "在這個帳號找不到 ${DOMAIN} 的網域"
    say "請確認網域已經加進同一個帳號，而且 token 的「Zone Resources」有選到它。"
    say "要換網域或不用網域，先離開，再執行：bash scripts/setup-cloudflare.sh 1"
    return 1
  fi
  if [[ "$(field result.0.status)" != active ]]; then
    bad "${part} 在 Cloudflare 還不是「Active」，等它生效再繼續"; return 1
  fi
  ok "網域在這個帳號裡"
  cf GET "/zones/$zone/workers/routes" || { explain 'Workers Routes'; return 1; }
  ok "Workers Routes 可以讀取"

  name=$(worker_name)
  cf GET "/accounts/$ACCOUNT/workers/domains?hostname=$DOMAIN" || { explain 'Workers Scripts'; return 1; }
  service=$(field result.0.service)
  if [[ -n "$service" && "$service" == "$name" ]]; then ok "這個網域已經是 ${name} 的"; return 0; fi
  if [[ -n "$service" ]]; then
    bad "${DOMAIN} 正在給另一個 Worker「${service}」用，部署會把它搶過來"
    confirm "確定要用這個網域嗎？"
    return
  fi
  if cf GET "/zones/$zone/dns_records?name=$DOMAIN"; then
    types='' i=0
    while [[ -n "$(field "result.$i.type")" ]]; do types="${types} $(field "result.$i.type")"; i=$((i + 1)); done
    if (( i == 0 )); then ok "沒有同名的 DNS 紀錄"; return 0; fi
    bad "${DOMAIN} 已經有 DNS 紀錄（${types# }），部署會蓋掉，原本的網站會打不開"
  else
    explain 'DNS（Read）'
    say "所以沒辦法檢查。請到網域的「DNS」→「Records」，看有沒有 ${DOMAIN} 的紀錄，有的話會被蓋掉。"
  fi
  confirm "確定要用這個網域嗎？"
}

ensure_subdomain() {
  local name pattern='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
  if cf GET "/accounts/$ACCOUNT/workers/subdomain" && [[ -n "$(field result.subdomain)" ]]; then
    ok "網址會是 https://$(worker_name).$(field result.subdomain).workers.dev"
    return 0
  fi
  if unreachable; then explain; return 1; fi
  say "這個帳號還沒有 workers.dev 的名稱。網址會是 https://$(worker_name).<名稱>.workers.dev，"
  say "帳號裡所有的 Worker 都用同一個名稱。"
  while :; do
    ask name "選一個名稱："
    [[ "$name" =~ $pattern ]] || { bad "只能用小寫英文、數字和 -，開頭和結尾不能是 -"; continue; }
    if cf PUT "/accounts/$ACCOUNT/workers/subdomain" "{\"subdomain\":\"$name\"}"; then
      ok "名稱是 ${name}"; return 0
    fi
    # 10031: taken by someone else.
    [[ "$(field errors.0.code)" == 10031 ]] || break
    bad "已經有人用了，換一個"
  done
  bad "沒辦法從這裡建立（HTTP ${CODE}）。打開網頁一次，帳號就會得到名稱"
  open_url 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'
  return 1
}

token_guide() {
  read_token || return 1
  # Before saving, or the next run would skip what is still wrong.
  if has_domain; then check_domain; else ensure_subdomain; fi || return 1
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
  say "可以在這裡看進度：https://github.com/$REPO/actions/runs/$1"
  say "通常要十幾分鐘。中途離開沒關係，再執行一次會接著等。"
  while :; do
    if state=$(gh api "repos/$REPO/actions/runs/$1" --jq '"\(.status) \(.conclusion)"'); then
      errors=0
      jobs=$(gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" --jq \
        '"\([.jobs[] | select(.status == "completed")] | length)/\(.jobs | length)"') || jobs="$shown"
      if [[ "$jobs" != "$shown" ]]; then say "完成的 job：${jobs}"; shown="$jobs"; fi
      [[ "$state" != completed* ]] || break
    else
      errors=$((errors + 1))
      (( errors < 10 )) || { bad "一直連不到 GitHub"; return 1; }
    fi
    tries=$((tries + 1))
    (( tries < 360 )) || { bad "等了一小時還沒結束，請看上面的網址"; return 1; }
    sleep 10
  done
  [[ "$state" == 'completed success' ]] && return 0
  bad "沒有成功（${state#completed }）。失敗的地方："
  gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" --jq '.jobs[]
    | select(.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out")
    | "    \(.name)：\([.steps[] | select(.conclusion == "failure") | .name] | join("、"))\n    \(.html_url)"'
  say "是 deploy 失敗的話，訊息的意思在 docs/deploy.md 的「出錯時」。"
  say "其他 job 是部署前的測試，跟 Cloudflare 的設定無關，可以先重跑一次。"
  return 1
}

deploy_guide() {
  local id before state i
  token_check || { say "先完成第 2 關。"; return 1; }
  state=$(gh api "repos/$REPO/actions/workflows/$WORKFLOW" --jq .state) || state=missing
  if [[ "$state" != active ]]; then
    bad "GitHub Actions 還沒啟用（${state}），fork 預設是關的"
    say "在打開的網頁啟用 workflow，左邊選「Verify」，如果有「Enable workflow」也按下去。"
    open_url "https://github.com/$REPO/actions"
    pause
  fi
  # A new deployment may have a new address.
  ADDRESS=''; git config --local --unset "anthotype.$REPO.address" 2>/dev/null

  if id=$(active_run); then
    say "已經有一個部署在跑，接著等它。"
    watch_run "$id"; return
  fi
  say "接著會在 ${REPO} 執行「Verify」，測試通過之後把 main 分支部署到你的 Cloudflare。"
  say "第一次會建立資料庫和 bucket。之後每次推到 main 也會自動部署。"
  confirm "現在部署嗎？" || return 1
  before=$(runs 'branch=main&event=workflow_dispatch&per_page=1') || return 1
  gh api -X POST "repos/$REPO/actions/workflows/$WORKFLOW/dispatches" -f ref=main --silent || { bad "沒辦法開始執行"; return 1; }
  for (( i = 0; i < 20; i++ )); do
    sleep 3
    id=$(runs 'branch=main&event=workflow_dispatch&per_page=1') || continue
    [[ -n "$id" && "$id" != "$before" ]] || continue
    watch_run "${id%% *}"; return
  done
  bad "已經要求執行，但找不到它，請看 https://github.com/$REPO/actions"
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
    if has_domain; then bad "Cloudflare 上的 ${name} 還沒有自己的網域，請重做第 3 關"; return 1; fi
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
  say "網址：${ADDRESS}"
  say "等網站回應，新網址的憑證可能要幾分鐘。"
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
    DATABASE_FAILED) bad "資料庫沒有回應。免費用量可能用完了，每天 UTC 0 點重新計算" ;;
    STORAGE_FAILED) bad "儲存空間沒有回應。到「R2」確認 bucket 還在，訂閱也正常" ;;
    *) bad "${ADDRESS}/api/status 沒有正常回應（HTTP ${CODE}）" ;;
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
    '') bad "網站沒有回應，先完成第 4 關"; return 1 ;;
    login)
      bad "這個網站已經有 passkey。重新設定之後，舊的 passkey 和登入都會失效，照片不受影響"
      confirm "確定要重新設定嗎？" || return 0 ;;
  esac
  token_ready || return 1

  code=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  if is_strong "$code" && printf %s "$code" | copy >/dev/null; then
    ok "產生了設定碼，已經放進剪貼簿，不會顯示在這裡"
  else
    say "沒辦法用剪貼簿，所以設定碼由你產生。"
    say "用密碼管理員產生 32 個以上的英文和數字並存起來，等一下在網站還要貼一次。"
    while :; do
      ask_secret code "貼上設定碼"
      is_strong "$code" && break
      bad "太容易猜，或有英文、數字、- 和 _ 以外的字。請產生一組新的"
    done
  fi

  name=$(worker_name)
  if ! cf PUT "/accounts/$ACCOUNT/workers/scripts/$name/secrets" \
    "{\"name\":\"SETUP_CODE\",\"text\":\"$code\",\"type\":\"secret_text\"}"; then
    explain 'Workers Scripts（Edit）'; return 1
  fi
  code=''
  ok "已寫入 Worker 的 SETUP_CODE"
  say "等網站換成新的設定碼。"
  # An older code that nobody used looks the same from outside.
  sleep 5
  for (( i = 0; i < 20; i++ )); do
    state=$(login_state)
    [[ "$state" != setup* || "$state" == setup-unusable ]] || break
    sleep 3
  done
  if [[ "$state" != setup && "$state" != setup-again ]]; then
    bad "網站還沒讀到設定碼（${state:-沒有回應}），等一下再重做這一關"; return 1
  fi

  say "在打開的網頁貼上設定碼，再按「建立 passkey」。"
  open_url "$ADDRESS"
  while :; do
    ask answer "建立好之後按 Enter。說設定碼不對就等一下再貼，還是不行就輸入 n 產生新的："
    [[ "$answer" != [Nn]* ]] || return 1
    [[ "$(login_state)" != login ]] || return 0
    bad "網站還沒有新的 passkey"
  done
}
passkey_check() {
  known_address || { bad "還不知道網址"; return 1; }
  [[ "$(login_state)" == login ]] || { bad "網站還沒有 passkey"; return 1; }
}

# ── Start ──────────────────────────────────────────────────
stage '位置、名稱和網址' settings_guide settings_check
stage 'Cloudflare 的 API token' token_guide token_check
stage '部署' deploy_guide deploy_check
stage '確認網站正常' site_guide site_check
stage '設定碼和第一把 passkey' passkey_guide passkey_check

if [[ -n "${1:-}" ]] && ! [[ "$1" =~ ^[1-5]$ ]]; then die "關卡編號是 1 到 5"; fi
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
need git gh curl awk od fold
find_repo
run_stages "${1:-}"
say "圖庫在 ${ADDRESS}，要加其他裝置，從圖庫的選單按「新增裝置」。"
