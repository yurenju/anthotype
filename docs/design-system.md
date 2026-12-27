# 介面樣式

修圖介面的顏色、尺寸和元件規則。版面和操作方式寫在各個 spec 裡，這裡只管樣子。目前只寫單張修圖前三批（[#17](https://github.com/yurenju/anthotype/issues/17)、[#25](https://github.com/yurenju/anthotype/issues/25)、[#38](https://github.com/yurenju/anthotype/issues/38)）用得到的部分，之後用到新的再加。

樣子可以看[樣式比較頁](https://claude.ai/artifact/NWMyzGQuow8arrNo3HmKm7)（只有擁有者的帳號打得開），選「B 深灰、A 圓點、B 一行、B 加圖示」。頁面和這份文件不同時，以文件為準。

## 原則

- **照片是主角**：介面只用中性灰，紅綠藍三個值要相同。照片旁邊的顏色會影響判斷。
- **彩色只用來表示顏色**：色溫和色調的軌道、紅綠藍曲線、色階分布圖。不選品牌色，選取、連結和錯誤也不用彩色。
- **只有深色介面**：不跟著系統切換淺色。
- **狀態不只靠亮度**：錯誤要有圖示和文字，選到的項目要有 `aria-pressed` 或 `aria-selected`。

## 變數

放在 `web/src/tokens.css`，由第一個用到的 PR 建立。元件的樣式只用這些變數，不直接寫顏色。下面沒有合適的值時，先在這裡加一個再用。

```css
:root {
  color-scheme: dark;

  --color-canvas: #1b1b1b; /* 照片周圍 */
  --color-panel: #262626; /* 上方列、面板、選單 */
  --color-well: #1b1b1b; /* 曲線和分布圖的底 */
  --color-chart-fill: rgb(255 255 255 / 14%); /* 曲線後面的分布圖 */
  --color-chart-line: rgb(255 255 255 / 12%); /* 曲線的格線 */
  --color-chart-diagonal: rgb(255 255 255 / 25%); /* 曲線的對角線，表示沒有改變 */
  --color-selected: #3d3d3d; /* 選到的項目 */
  --color-line: #3b3b3b; /* 分隔線 */
  --color-track: #565656; /* 滑桿軌道 */
  --color-fill: #d6d6d6; /* 滑桿從預設值到目前值的那一段 */
  --color-thumb: #ffffff; /* 滑桿圓點、刻度尺指針、focus 外框 */
  --color-overlay: rgb(0 0 0 / 70%); /* 提示訊息的底，蓋在照片上 */
  --color-shadow: rgb(0 0 0 / 60%); /* 選單的陰影 */
  --color-crop-shade: rgb(27 27 27 / 68%); /* 裁切框外面，半透明的 canvas */
  --color-crop-grid: rgb(255 255 255 / 38%); /* 裁切框裡的格線 */
  --color-text: #ececec;
  --color-text-muted: #aaaaaa; /* 次要文字、沒改過的數值 */
  --color-on-primary: #111111; /* 主要按鈕上的字，底色是 --color-text */

  /* 只用在代表顏色的地方 */
  --color-red: #f06060;
  --color-green: #5cc85c;
  --color-blue: #6a92ff;
  --gradient-temperature: linear-gradient(90deg, #3f7fd0, #d8d8d8 40%, #e0a640);
  --gradient-tint: linear-gradient(90deg, #4da64d, #d0d0d0, #c050b8);

  --font: system-ui, 'Noto Sans TC', sans-serif;
  --text-small: 13px; /* 圖示下的字、項目下的數值 */
  --text-body: 15px;
  --text-value: 20px; /* 手機刻度尺上的數值 */

  --radius: 8px; /* 按鈕、選到的項目、提示訊息 */
  --radius-large: 12px; /* 選單、對話框 */
}
```

- **間距**：用 4、8、12、16、20 px。面板左右留 16 px，手機的刻度尺用整個寬度。
- **字重**：一般 400，標題 600。用字重和顏色分層級，不另外加字級。電腦的滑桿例外，用 14 px。
- **數值**：一律加 `font-variant-numeric: tabular-nums`，拖拉時才不會左右晃。
- **對比**：文字和底色至少 4.5:1。上面的文字顏色放在 `canvas`、`panel`、`selected` 上都符合，停用的項目不算。

## 尺寸

- 手機上能按的地方至少 44 × 44 px。圖看起來可以比較小，但可以按的範圍要夠大。
- 電腦的按鈕至少高 34 px，滑桿一行 30 px。
- 寬度到了電腦版面，但用手指操作時（`pointer: coarse`），滑桿和按鈕加高到 44 px。
- 手機最下面和左右要避開 `env(safe-area-inset-*)`。

## 狀態

| 狀態 | 樣子 |
|---|---|
| 一般 | 沒有底色和外框 |
| 滑鼠移過 | 底色 `selected`，只在 `hover: hover` 時有 |
| 選到、開啟 | 底色 `selected`，文字用 `text` |
| 鍵盤 focus | 2 px 的 `thumb` 外框，用 `:focus-visible` |
| 停用 | 透明度 0.35，不能操作 |

選單和提示訊息可以有 150 ms 以內的淡入淡出，`prefers-reduced-motion` 時關掉。滑桿、曲線和照片不加動畫，要直接跟著手指。唯一的例外是裁切框：放手後回到畫面中間並放大，用約 180 ms 的動畫，不然會突然跳一下。`prefers-reduced-motion` 時一樣關掉。

## 元件

選單、對話框、分頁這類有現成行為的元件用 Base UI，只加上這裡的樣式。滑桿、刻度尺和曲線的操作方式比較特別，照 spec 自己寫。

- **滑桿（電腦）**：一行，由左到右是名稱、軌道、數值。軌道高 4 px，圓點直徑 14 px。從預設值到目前值填上 `fill`。改過的數值用 `text`，沒改過用 `text-muted`。色溫和色調的軌道用漸層，不填 `fill`。
- **刻度尺（手機）**：指針固定在中間，3 px 寬，刻度在下面移動。預設值的位置有一個小圓點。目前的數值放在刻度上方。
- **項目列（手機）**：名稱在上，數值在下，可以左右捲動。選到的項目自動捲到看得到的位置。
- **曲線**：底色 `well`，線寬 2.5 px，點的直徑 12 px，選到時 16 px 並填滿。「全部」用 `text`，其他用自己的顏色。背景的分布圖和格線用很淡的白色。
- **面板分組（電腦）**：標題一行，右邊是箭頭圖示，往上表示可以收合，往下表示可以展開。組和組之間用分隔線，不用卡片或陰影。
- **面板切換（電腦）**：右側面板最上面兩個並排的按鈕，圖示在左、文字在右，選到的用 `selected`。
- **裁切框**：1 px 的白色細線，裡面用很淡的三等分線，四角和四邊中間有加粗的把手。框外用半透明的 `canvas` 色（`--color-crop-shade`）蓋住。轉角度時格線改成九等分。拉平時畫的線是 2 px 的白線。游標在框外是雙向弧形箭頭，在正上方時弧形朝上，跟著位置轉向，白色加黑邊；Lucide 的圖示不能當游標，所以這個自己畫。
- **按鈕**：上方列的按鈕是圖示在上、文字在下。復原和重做只有圖示，要加 `aria-label` 和 `title`。面板裡的按鈕只用文字，裁切的工具例外，要加圖示。一個畫面最多一個主要按鈕，用 `text` 當底色。
- **分頁（手機）**：圖示在上、文字在下，平均分配寬度。
- **選單**：底色 `panel`，加 1 px 的 `line` 外框和陰影。每列至少 44 px，次要說明放右邊，用 `text-muted`。
- **提示訊息**：放在照片上方中間，半透明黑底。只用來顯示拖拉中的數值和剛完成的動作，不用來顯示錯誤。
- **錯誤和空白畫面**：放在照片的位置，由上到下是圖示、標題、一句說明、一個按鈕。說明寫發生什麼事、接下來怎麼做。空白畫面不放圖示。照片還在時發生的錯誤，不能把調整值清掉。

## 圖示

用 `lucide-react`（ISC 授權），一次匯入一個。大小 20 px，線寬 1.8，顏色跟著文字。意思不明顯的圖示一定要有文字，不要自己畫新的，除非 Lucide 沒有合適的。

| 用途 | 圖示 |
|---|---|
| 復原、重做 | `Undo2`、`Redo2` |
| 步驟 | `History` |
| 比較 | `SquareSplitHorizontal` |
| 重設 | `RotateCcw` |
| 選單 | `Menu` |
| 亮度、顏色、效果、曲線 | `Sun`、`Droplet`、`Aperture`、`Spline` |
| 裁切、調整 | `Crop`、`SlidersVertical` |
| 直橫互換 | `ArrowLeftRight` |
| 拉平 | `Ruler` |
| 左轉、右轉、翻轉 | `RotateCcwSquare`、`RotateCwSquare`、`SquareAxisDashedVertical`（舊名 `FlipHorizontal`） |
| 收合、展開 | `ChevronUp`、`ChevronDown` |
| 錯誤 | `CircleAlert` |

## 檢查

改介面時，用瀏覽器測試截 390 × 844 和 1366 × 820 兩種大小的圖，對照這份文件看過再開 PR。每種元件的一般、選到、停用和 focus 都要看。

## 考慮過的做法

- **近黑或中灰的底色**：近黑會讓照片看起來比較亮，修完容易偏暗；中灰比較不影響判斷，但介面太搶眼。所以選深灰。
- **細線握把和方角**：選圓點和圓角。
- **滑桿排兩行**：軌道比較長，但 10 條滑桿一次看不完。
- **按鈕只用文字**：比較省高度，但選擇加上圖示。
