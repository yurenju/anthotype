# 0004：畫面用 React

單張修圖會有十幾種調整、曲線、裁切和步驟記錄，手寫 DOM 很難維護。選 React 是因為程式主要由 agent 寫，而 React 的公開範例和現成元件最多。

代價是比 Svelte 和 Solid 大，最小範例壓縮後約 69 KB。RAW 解碼器就有約 1.6 MB，所以影響很小。

React 更新畫面也比較慢，所以拖拉滑桿時由 `Editor` 直接叫引擎重畫，不經過 React。

考慮過 Svelte 和 Solid。兩者都更小、更新更快，但範例較少，Solid 也才剛升到 2.0，agent 容易混用新舊寫法。
