# 開源供應鏈資安報告（v4.4 Lite，第 08 章）

- 驗證日期：2026-11-30
- 環境：Windows 11 Pro 26300、Node.js 26.12.1、Windows PowerShell 5.1
- 分支：`feature/v4.4-lite`
- 判定採第 08 章的分級：PASS／PASS WITH WARNINGS／NOT TESTED／FAIL。缺少的非必要工具改用等效方式檢查，並記下限制。

## 總表

| 項目 | 工具／方法 | 判定 | 證據與限制 |
|---|---|---|---|
| 來源、授權、維護 | GitHub API（repo、license、預設分支 commit）、人工讀 LICENSE 原文 | PASS WITH WARNINGS | 6 個參考專案都固定 commit SHA（見 `OPEN-SOURCE-EXTRACTION.md`）。沒有使用 OpenSSF Scorecard（本機沒有安裝）。Shikigami 為 AGPL-3.0，不複製程式碼。 |
| 隔離與惡意提示 | 只下載個別原始檔到專案外的暫存資料夾，靜態閱讀，不 clone、不執行 | PASS | 沒有執行第三方程式、安裝腳本、hooks、submodule 或 LFS。README／代理規則檔視為不可信資料。 |
| 相依漏洞 | OSV.dev `querybatch` API（官方漏洞資料庫） | PASS WITH WARNINGS | 11 個套件中只有 uuid 9.0.0 有 1 筆，判定不受影響（見下表）。沒有使用 OSV-Scanner 執行檔；改由 API 逐一以精確版本查詢。 |
| 危險程式 | `tests/security/static.test.mjs`（Node 原生測試）＋人工審查 | PASS | 自有程式只連到核准端點，沒有 eval／new Function／子程序。第三方函式庫的 eval／Function／fetch 使用次數另列。例外 2 項有逐條註明理由。沒有 Semgrep。 |
| 秘密掃描 | Gitleaks 等效規則（金鑰、私鑰、權杖、密碼指派），掃描所有已追蹤檔案與全部提交歷史 | PASS WITH WARNINGS | 只命中測試用的合成字串（`gsk_abcdef…`、`sk-ABCDEF…`、`ZQX-7781`），沒有真實秘密或個人 Email。沒有使用 Gitleaks 執行檔。 |
| 惡意檔案 | Windows Defender `MpCmdRun -Scan -ScanType 3`（病毒碼 1.463.531.0，2026-11-29） | PASS WITH WARNINGS | 掃描安裝 ZIP、解壓後的 wasm／js／onnx，以及安裝時產生的 `PlanetWallpaper.exe`，都沒有發現威脅（結果見「Defender 掃描」）。這台電腦的主要防毒是 Trend Micro Apex One，沒有命令列掃描介面，所以沒有用它掃描；Defender 的即時防護是關閉的（EDR 封鎖模式）。 |
| 隔離執行 | — | NOT TESTED | 沒有 Docker 或 Windows Sandbox，所以沒有在隔離環境執行任何第三方程式碼。第三方程式碼也全部沒有執行，沒有人執行的需求。 |
| 執行期安全邊界 | `tests/security/gateway.test.mjs`，對執行中的新版服務測試 | PASS | 9 組測試連續 3 次全部通過：Host／Origin／工作階段金鑰、CSP、路徑、輸入驗證、確認權杖、記憶加密與刪除、金鑰無明文。 |
| 送出前遮蔽 | `tests/security/redact-test.ps1` | PASS | 6/6。另外 Groq 實測有 1 處漏抓，已修正並重測（見 TEST-REPORT）。 |

## 相依套件（隨安裝包散布）

| 套件 | 版本 | 授權 | SHA-256（安裝包內檔案） | OSV 結果 |
|---|---|---|---|---|
| vosk-browser（`ai/lib/vosk.js`，已修改：避免 `new Function` 以符合 CSP） | 0.0.8 | Apache-2.0 | 見 `SHA256SUMS-ai.txt` | 無已知漏洞 |
| 　└ 內含 uuid | 9.0.0 | MIT | — | **GHSA-w5hq-g745-h8pq**（中等）：v3／v5／v6 在傳入外部緩衝區時沒有檢查邊界。**不受影響**：vosk.js 只呼叫 `v4()` 且不傳緩衝區（`this.id = v4()`，走 `crypto.randomUUID`），v3／v5／v6 從未被呼叫。 |
| opencc-js | 1.4.2 | MIT AND Apache-2.0 | 同上 | 無 |
| three.js | r160（0.160.0） | MIT | 內嵌於 index.html | 無 |
| onnxruntime-web | 1.31.1 | MIT | 同上 | 無 |
| 　└ onnxruntime-common | 1.31.1 | MIT | — | 無 |
| pinyin-pro | 3.29.5 | MIT | 同上 | 無 |
| PrimeTTS v2 Xinran（模型，int8 權重版） | 7c47a461 | Apache-2.0 | `03f7a12e…c99c47` | 不適用（模型）。只用 ONNX Runtime 載入，不使用 pickle 或 `trust_remote_code`。 |
| vosk-model-small-cn-0.22（模型） | 0.22 | Apache-2.0 | `9e3e36c3…c256fa` | 不適用 |

## 建置期工具（不隨安裝包散布）

| 工具 | 版本 | 來源 | 用途 | OSV |
|---|---|---|---|---|
| onnx | 1.23.2 | PyPI 官方 wheel（`--only-binary=:all:`，不執行任何 setup 腳本） | 量化聲音模型 | 無 |
| numpy | 2.5.5 | PyPI 官方 wheel | 同上 | 無 |
| protobuf | 7.36.2 | PyPI 官方 wheel | 同上 | 無 |
| onnxruntime（Python） | 1.32.0 | PyPI 官方 wheel | 檢查模型 | 無 |
| Python | 3.13（Blender 5.2 內附） | 本機既有 | 只執行 `tools/quantize-tts.py`；套件裝在暫存資料夾，沒有修改 Blender | — |

## 執行期安全邊界（v4.4 新增或確認）
- **公務模式（預設）**：
  - 服務端拒絕雲端聊天與錄音上傳（403，由 gateway 測試確認），線上聲線選項在對話頁鎖住。
  - 從 Groq 切回公務模式時，對話頁會取消進行中的雲端請求並清空聊天上下文（以測試頁確認：切回 Groq 後送出的歷史是 0 筆）。
- **Groq 端點**：固定為 `api.groq.com`，沒有任何設定可以改（靜態測試與 gateway 測試都有檢查）。模型只從核准清單中挑選（`MODEL-ALLOWLIST.json`）。
- **送出前遮蔽**：身分證／居留證號、手機與市話、Email、API 金鑰、長卡號，一律換成「［已隱藏］」。
- **私人記憶**：
  - 存在 `memory\`，與公務資料 `data.dat` 分開，格式是 JSON→GZip→DPAPI。
  - 不進 Git、安裝包或紀錄檔，也不送到 Groq。
- **雲端回覆不可信**：只用來顯示和朗讀。即使回覆裡夾帶指令格式（例如 `{"a":"cal-remove"}`）也不會被執行；行事曆只有經使用者確認的提案能寫入。
- **限制**：雲端回覆與網路搜尋結果可能有錯，畫面會標示「有上網查詢，內容請自行查證」。

## Defender 掃描（最終建置，2026-11-30 09:22）
病毒碼 1.463.531.0，`MpCmdRun -Scan -ScanType 3 -DisableRemediation`：

| 對象 | 結果 |
|---|---|
| `download/小公主AI-Lite-安裝包.zip`（SHA-256 `1545a5c8…d266`） | found no threats |
| `download/星球桌布-安裝包.zip`（SHA-256 `df03dd56…c790`） | found no threats |
| `dist/小公主AI-Lite-安裝包/`（解壓後全部檔案，含 wasm、onnx、js） | found no threats |
| 安裝時編譯的 `PlanetWallpaper.exe`（前一次安裝，SHA-256 `202c36bd…ff39`） | found no threats |
