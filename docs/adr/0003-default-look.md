# 0003：預設成色照檔案內的描述檔，沒有才用自己的曲線

DNG 帶了描述檔就照它算，順序和公式照 DNG 規格：`ProfileGainTableMap`、`BaselineExposure`、`ProfileLookTable`、`ProfileToneCurve`。沒有色調曲線的檔案，用引擎自己的一條公式。

理由是使用者要取代 Lightroom，打開照片的第一眼要接近。Lightroom 打開 Pixel 的 DNG 時用的就是檔案內的描述檔，所以照規格算就會接近，不用替每支手機另外調。

代價有兩個：

- 其他相機的 RAW 沒有描述檔，只能靠一條通用曲線，加上逐台量出來的曝光補償（`camera_exposure`）。目前只量過 E-M5 Mark II。
- 改曲線的常數，會改變所有已經調整過的照片。

考慮過直接用 Adobe 的描述檔和曲線數值，但那是 Adobe 的資料，不適合放進 MIT 專案。
