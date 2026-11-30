# 功能盤點與差異清單（v4.4 Lite，T01）

- 盤點日期：2026-11-30
- 基準：`a035e62`（指令書指定的 main）。本機 `feature/ai-lite-v3` 上另有我前一階段未提交的 v4.3 修改，已先提交成 `35bc6fe` 再開始盤點。
- 開發分支：`feature/v4.4-lite`。沒有推送 main，也沒有發布。
- 判定是依原始碼與實際測試，不是看 README。標記：
  - **COMPLETE**：不修改
  - **PARTIAL**：做最小修正
  - **MISSING**：必要才新增
  - **BLOCKED**：隔離不用

## 盤點表

| 功能 | 來源檔案 | 開工時現況 | 測試證據 | 判定 | 本版改動 |
|---|---|---|---|---|---|
| 3D 星球、八種表情、居民、自主動畫、換裝、多螢幕桌布 | `index.html`、`princess-rig.js`、`models/princess.glb`、`lpw.ps1` | 運作中（使用者 16:31 版） | 安裝後兩台螢幕都重新貼回桌面（log：attached main／mirror） | COMPLETE | 只在 rig 加 `setMouth()`（嘴型跟著音量），其他沒動 |
| 行事曆、管理頁、Excel 匯出 | `index.html`、`control.html`、`calendar-export.js` | 運作中 | T03 單元測試 67/67 | COMPLETE | 沒有修改 |
| 行事曆提案→確認→單一寫入者 | `PlanetAi.cs`、`princess-ai.js` | 完整 | gateway 測試「確認權杖」通過 | COMPLETE | 沒有修改 |
| 本機服務安全閘道 | `PlanetAi.cs`、`lpw.ps1` | 完整 | gateway 測試 | COMPLETE | 只增加記憶路由與 `/ai/speech` 欄位，閘道規則沒動 |
| 快捷鍵 Ctrl+Alt+P | `PlanetAi.cs`（Hotkey） | 完整 | 服務紀錄 `hotkey.registered` | COMPLETE | 沒有修改 |
| 語音辨識（Vosk）與同音校正 | `princess-chat.html`、`local-intent.js` | 合成語音意圖正確率 83.3% | T02 第三組 | PARTIAL | 規則修正 2 條；第四組（修正前寫好）正確率 90.83% |
| Groq 語音辨識（選用） | `PlanetAi.cs` `/ai/transcribe` | 完整 | 第三組 88.3% | COMPLETE | 模型改從清單選；加上本機上限 |
| 語音合成：小公主可愛聲 | `ai/lib/tts-*.js`、PrimeTTS | 使用者選定第 4 版；但安裝包 107.9 MB，超過硬上限 | — | PARTIAL | 改用 int8 權重版：安裝包 80.5 MB，頻譜差 0.6 dB |
| 線上自然女聲 | `princess-chat.html` | 本機模式也能選 | — | PARTIAL（違反第 06 章） | 只在 Groq 模式能選；公務模式強制使用本機聲線 |
| 多螢幕單一音源 | 架構（只有對話視窗發聲） | 完整 | — | COMPLETE | 沒有修改 |
| 對話狀態 listening／thinking／speaking／idle | `princess-chat.html`、`index.html` | 只有 speaking | — | PARTIAL | 新增四種狀態同步與嘴型音量 |
| 語音打斷 | `princess-chat.html` | Esc、新錄音會停止播放 | v4.3 測試頁 | COMPLETE | 沒有修改 |
| 主動問候、冷卻、勿擾 | `princess-ai.js` | 有冷卻與勿擾，沒有睡眠時段 | 單元測試 | PARTIAL | 新增 23–7 時不主動問候（可關閉） |
| 熟悉度／共同回憶 | — | 沒有 | — | MISSING | 新增：只算主動聊天的天數，解鎖故事，永不扣分 |
| 長期記憶（第 04 章） | — | 沒有 | — | MISSING | 新增 `PlanetMemory.cs`、對話指令、管理介面 |
| 統一引擎 L1／L2／L3 | `princess-ai.js` | 有統一的回覆格式；L2 沒有可用模型 | 單元測試 | COMPLETE（L2 BLOCKED：Edge 158 沒有提供 Prompt API） | 沒有修改 |
| Groq 模型與免費政策 | `PlanetAi.cs` | 寫死模型；沒有本機上限 | v4.3 實測 | PARTIAL | 官方清單與核准清單取交集、本機上限、429 暫停 |
| 雲端送出內容控管 | `PlanetAi.cs`、`princess-ai.js` | 行事曆不送出、只送最近 8 則聊天 | 單元測試 | PARTIAL | 新增送出前遮蔽敏感資料 |
| 模式切換清空上下文 | `princess-chat.html` | 不會清空 | — | PARTIAL | 切回公務模式時取消雲端請求並清空上下文 |
| 戀愛／伴侶模式 | — | 沒有 | — | 不新增 | 指令書只規範「若有」時的限制，原專案沒有這個功能，所以不擴充 |
| 打包、SHA、SBOM、回滾、解除安裝 | `build.cjs`、`installer/*` | 完整（上限設 120 MB） | — | PARTIAL | 上限改回 100,000,000 bytes；新增 PlanetMemory.cs；解除安裝保留資料時一併保留記憶 |

## 變更檔案與理由

| 檔案 | 理由 |
|---|---|
| `installer/PlanetMemory.cs`（新增） | 第 04 章：長期記憶 |
| `installer/PlanetAi.cs` | 記憶路由、對話狀態欄位、Groq 模型清單、本機上限、送出前遮蔽 |
| `installer/lpw.ps1`、`install.ps1`、`rollback.ps1`、`uninstall.ps1`、`build.cjs` | 一起編譯與安裝 PlanetMemory.cs；容量上限改回 100 MB；解除安裝時保留記憶 |
| `ai/local-intent.js` | 記憶指令；修正 2 條規則（週末有安排嗎、哈囉變體） |
| `ai/princess-ai.js` | 記憶流程、熟悉度、睡眠時段 |
| `princess-chat.html` | 公務模式禁用線上聲線；切換模式清空上下文；狀態與嘴型；記憶 API；改用 int8 聲音模型 |
| `index.html`、`princess-rig.js` | 桌布依狀態切換表情，嘴型跟著音量 |
| `control.html` | 長期記憶管理、睡眠時段開關 |
| `tools/quantize-tts.py`（新增）、`tools/fetch-ai-model.cjs` | 聲音模型 int8 權重版（結果可重現） |
| `tests/*`、`docs/*`、`MODEL-ALLOWLIST.json` | 測試與交付文件 |
