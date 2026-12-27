# Issue tracker

Issue 放在 GitHub Issues：<https://github.com/yurenju/anthotype/issues>

## Label

| Label | 意思 |
|---|---|
| `needs-triage` | 剛記下來，還沒決定要不要做、怎麼做 |
| `needs-info` | 缺資訊，等提出的人補充 |
| `ready-for-agent` | 範圍已經談定，agent 可以直接實作 |
| `ready-for-human` | 需要人來做，例如真機測試或帳號設定 |
| `wontfix` | 決定不做 |

## 認領

1. 動手前先看 assignee。已經有別人就停下來告訴使用者。
2. 沒有人就 assign 給自己，再讀一次，確認沒有同時被別人認領。
3. 做 spec 時，spec 和所有還開著的 ticket 一起認領。
4. 放棄而沒有開 PR 時，退掉認領。

## Spec 和 ticket

Ticket 是 spec 的 sub-issue，先後順序用 GitHub 內建的相依關係（blocked by）表示。

預估增加超過 4,000 行（含測試）的 spec，每個 ticket 開一個 PR，用 GitHub 的 stacked PR 疊起來。做完一個就接著做下一個，不等使用者合併。

使用者可能只合併前面幾個 PR，過很久才合併後面的，也可能不再合併。所以每個 ticket 和 PR 都要做到：

- **合併到這一層就能用。** 只依賴下面的 PR，不依賴上面的。使用者打得開、做得完一件完整的事。
- **沒有半成品。** 沒有按了沒反應的按鈕、假資料或「之後才有」的畫面。還沒做的功能就不要出現入口。
- **`main` 隨時能部署。** 合併後會部署到使用者放照片的 Cloudflare，所以資料庫的變更要能套用在已經有照片的圖庫上，已知會弄丟資料的問題不能留給下一個 PR。
- **測試和文件在同一個 PR。** 文件只寫合併到這一層時已經有的功能。

## 指令

用 `gh api`（REST），本機和雲端環境都能用。`gh issue`、`gh pr` 在有些環境會被擋。

```bash
R=repos/yurenju/anthotype
gh api $R/issues/<n>                                              # 讀
gh api "$R/issues/<n>/comments?per_page=100"                      # 留言
gh api $R/issues -f title='…' -F body=@<檔案> -f 'labels[]=needs-triage'   # 開
gh api -X PATCH $R/issues/<n> -F body=@<檔案>                     # 改內文
gh api $R/issues/<n>/labels -f 'labels[]=ready-for-agent'         # 加 label
gh api -X DELETE $R/issues/<n>/labels/needs-triage                # 拿掉 label
gh api user --jq .login                                           # 自己的帳號
gh api $R/issues/<n>/assignees -f 'assignees[]=<login>'           # 認領
gh api -X DELETE $R/issues/<n>/assignees -f 'assignees[]=<login>' # 退掉
gh api "$R/issues/<spec>/sub_issues?per_page=100"                 # 列出 ticket
gh api $R/issues/<n>/dependencies/blocked_by                      # 被誰擋住
# 下面兩個要用 issue 的資料庫 id：gh api $R/issues/<n> --jq .id
gh api $R/issues/<spec>/sub_issues -F sub_issue_id=<ticket 的 id>
gh api $R/issues/<n>/dependencies/blocked_by -F issue_id=<擋住它的 issue 的 id>
```
