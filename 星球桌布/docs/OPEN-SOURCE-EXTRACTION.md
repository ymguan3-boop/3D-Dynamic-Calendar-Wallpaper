# 開源功能萃取報告（v4.4 Lite）

查閱日期：2026-11-30。

## 查閱方式
依第 08 章的安全流程：
- 只用 GitHub API 取得固定 commit 的檔案清單，再以 `raw.githubusercontent.com/<repo>/<SHA>/<path>` 下載個別原始檔。
- 原始檔放在主專案以外的暫存資料夾，**只做靜態閱讀，沒有執行任何第三方程式、安裝腳本或 Git hooks**，也沒有 clone。
- 所有 README、模型卡、代理規則檔都當作不可信資料。其中要求執行指令或讀取秘密的文字，一律不採用。

結論：沒有任何專案的程式碼被複製進本專案。所有採用的功能都是依公開設計、在既有架構內獨立實作，所以新增容量只有自寫的程式碼。

## 六個專案的來源與授權

| 專案 | 固定 commit | 授權 | 維護狀態（2026-11-30） | 判定 |
|---|---|---|---|---|
| [liupig/xiaokeai](https://github.com/liupig/xiaokeai/tree/ba8276954bee230ee8c7b1e139d16124e4e87f0f) | `ba8276954bee230ee8c7b1e139d16124e4e87f0f` | Apache-2.0 | 2026-11-29 仍有更新 | 只參考設計，獨立實作嘴型 |
| [inni918/warashi](https://github.com/inni918/warashi/tree/8c71103978dbd34b8595af34eefd14c3028655f6) | `8c71103978dbd34b8595af34eefd14c3028655f6` | MIT（Live2D 模型另有授權） | 2026-08-18 | 只參考記憶設計 |
| [moeru-ai/airi](https://github.com/moeru-ai/airi/tree/3c360cbd6226907e05f183e3c5e962557fd41dbe) | `3c360cbd6226907e05f183e3c5e962557fd41dbe` | MIT | 2026-11-29 | 不需變更：既有星球事件已涵蓋 |
| [Shikigami-Lab/Shikigami-Protocol](https://github.com/Shikigami-Lab/Shikigami-Protocol/tree/6ab3827472d653509b13b5be048aa90165fcc2e4) | `6ab3827472d653509b13b5be048aa90165fcc2e4` | **AGPL-3.0**（與本專案不相容） | 2026-11-13 | 只看公開設計，不複製程式碼 |
| [Open-LLM-VTuber/Open-LLM-VTuber](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/tree/992309c0aa19845960228f880013d4685fde93b5) | `992309c0aa19845960228f880013d4685fde93b5` | MIT（Live2D 模型另有授權） | 2026-05-15 | 只參考設計 |
| [open-jarvis/OpenJarvis](https://github.com/open-jarvis/OpenJarvis/tree/2690630ad33ed4295d42e058faea3f18f68a25b4) | `2690630ad33ed4295d42e058faea3f18f68a25b4` | Apache-2.0 | 2026-11-29 | 只參考設計，沒有安裝 |

授權來源：
- 4 個專案取自 GitHub API 的授權欄位。
- Warashi、Open-LLM-VTuber 的 API 顯示 NOASSERTION，所以讀了 LICENSE 原文，確認是 MIT。

## 逐項萃取

| 功能 | 既有實作 | 缺口 | 參考來源（永久連結） | 採用方式 | 目標檔案 | 容量增量 | 測試 |
|---|---|---|---|---|---|---|---|
| 依實際音量的嘴型 | `princess-rig.js` 用固定節奏的 sin 開合 | 嘴型和聲音不同步 | XiaokeAI [`companion/frontend/src/engine/lipsync.ts`](https://github.com/liupig/xiaokeai/blob/ba8276954bee230ee8c7b1e139d16124e4e87f0f/companion/frontend/src/engine/lipsync.ts)（`Lipsync.value`：RMS×7、`dt*18` 平滑；沒有音訊時退回 sine） | 獨立實作：對話頁算每 50 ms 的音量包絡，經本機服務傳給桌布；rig 平滑後超過門檻才張嘴，沒有資料時沿用原本節奏 | `princess-chat.html` `envelope()`、`princess-rig.js` `setMouth()`、`index.html`、`PlanetAi.cs` `/ai/speech` | 約 2 KB | 測試頁確認 speaking 事件帶出包絡；桌布實際嘴型未目視確認 |
| 表情優先權 | 互動表情 > 隨機表情 > 平常（rig 既有） | 無 | XiaokeAI [`expression.ts`](https://github.com/liupig/xiaokeai/blob/ba8276954bee230ee8c7b1e139d16124e4e87f0f/companion/frontend/src/engine/expression.ts) | 不需變更 | — | 0 | 既有 |
| 對話狀態（聆聽／思考／說話／閒置）與打斷 | Esc、新錄音會中斷播放（v4.3） | 狀態沒有同步到桌布 | Open-LLM-VTuber [`conversation_handler.py`](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/blob/992309c0aa19845960228f880013d4685fde93b5/src/open_llm_vtuber/conversations/conversation_handler.py)（`handle_individual_interrupt`）、[`tts_manager.py`](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/blob/992309c0aa19845960228f880013d4685fde93b5/src/open_llm_vtuber/conversations/tts_manager.py)（依序號排隊送出） | 獨立實作：`setState()` 送出四種狀態，桌布切換表情（聆聽 wow、思考 star）；句子已依序合成播放（v4.3 的 `speakCute`），不需改 | `princess-chat.html`、`index.html`、`PlanetAi.cs` | 約 1 KB | 頁面測試 |
| 長期記憶（只記值得記的） | 沒有 | 缺 | Warashi [`MEMORY_SYSTEM_DESIGN.md`](https://github.com/inni918/warashi/blob/8c71103978dbd34b8595af34eefd14c3028655f6/MEMORY_SYSTEM_DESIGN.md)（寫入條件、核心記憶有上限）；XiaokeAI [`memory/rank.py`](https://github.com/liupig/xiaokeai/blob/ba8276954bee230ee8c7b1e139d16124e4e87f0f/companion/backend/app/modules/memory/rank.py)（穩定事實與事件分開、近期加權） | 獨立實作，不用 LLM 整理：只在使用者說「記住…」時寫入（或另外開啟自動記住喜好）；S/A/B/C/D 分類；字元二元組倒排索引＋新近程度加權召回 | `installer/PlanetMemory.cs`、`ai/local-intent.js`、`ai/princess-ai.js`、`control.html` | 約 25 KB 原始碼 | `tests/memory/memory-test.ps1`、`gateway.test.mjs` |
| 記憶檢索（不用向量） | — | 缺 | OpenJarvis [`tools/storage/bm25.py`](https://github.com/open-jarvis/OpenJarvis/blob/2690630ad33ed4295d42e058faea3f18f68a25b4/src/openjarvis/tools/storage/bm25.py)（BM25 關鍵字檢索） | 獨立實作：中文沒有空白，改用字元二元組與 IDF 加權 | `PlanetMemory.Recall` | 含上列 | 記憶測試 `recall_relevant` |
| 睡眠時段 | 只有勿擾 | 夜間仍會主動問候 | Shikigami [`src/context/sleep_window.py`](https://github.com/Shikigami-Lab/Shikigami-Protocol/blob/6ab3827472d653509b13b5be048aa90165fcc2e4/src/context/sleep_window.py)（AGPL，只看設計：睡眠窗一定要包含 00–06 時） | 獨立實作（不學習、不複製）：固定 23:00–07:00 不主動問候，可在管理視窗關閉 | `ai/princess-ai.js` `inQuiet()`、`control.html` | <1 KB | 單元測試涵蓋問候冷卻；夜間行為未在實機等到夜間驗證 |
| 熟悉度 | 沒有 | 缺 | Shikigami [`src/engines/affinity_engine.py`](https://github.com/Shikigami-Lab/Shikigami-Protocol/blob/6ab3827472d653509b13b5be048aa90165fcc2e4/src/engines/affinity_engine.py)（AGPL，只看設計；它會依 LLM 判斷上下調整，**本版刻意不採用扣分**） | 獨立實作：只計算使用者主動來聊天的天數，解鎖更多星球故事（0 級 2 則，最多 6 則）；永不扣分、不要求陪伴、不收費 | `PlanetMemory.Touch`、`ai/princess-ai.js` | <1 KB | 記憶測試間接涵蓋；解鎖流程未實機驗證 |
| 自主生活事件 | 桌布已有澆水、看星星、坐下、流星雨、居民互動 | 無 | AIRI [`packages/core-agent/src/agents/spark-notify/`](https://github.com/moeru-ai/airi/tree/3c360cbd6226907e05f183e3c5e962557fd41dbe/packages/core-agent/src/agents/spark-notify) | 不需變更（指令書要求重用現有星球事件） | — | 0 | 既有 |
| 能力偵測／模型清單 | 寫死兩個 Groq 模型 | 模型下架就會失敗 | OpenJarvis [`openjarvis-engine/src/discovery.rs`](https://github.com/open-jarvis/OpenJarvis/blob/2690630ad33ed4295d42e058faea3f18f68a25b4/rust/crates/openjarvis-engine/src/discovery.rs)（啟動時探測可用引擎與模型） | 獨立實作：每 6 小時取 Groq 官方模型清單，與 `MODEL-ALLOWLIST.json` 取交集 | `PlanetAi.Models()` | 約 2 KB | 2026-11-30 實測取得 11 個模型，並選用 `openai/gpt-oss-120b` |
| 送出前遮蔽秘密 | 沒有 | 使用者說出的身分證號、手機或金鑰會原樣送到雲端 | OpenJarvis [`openjarvis-security/src/scanner.rs`](https://github.com/open-jarvis/OpenJarvis/blob/2690630ad33ed4295d42e058faea3f18f68a25b4/rust/crates/openjarvis-security/src/scanner.rs)（金鑰、卡號等正則） | 獨立實作，改成臺灣格式：身分證／居留證號、手機與市話、Email、API 金鑰、長卡號，一律換成「［已隱藏］」 | `PlanetAi.Redact()` | <1 KB | `tests/security/redact-test.ps1` 6/6；Groq 實測遮蔽 2 處（其中 1 處漏抓，已修正並重測） |
| 重複呼叫保護 | 本機 L1 不會反覆呼叫 | 雲端沒有上限 | OpenJarvis [`agents/loop_guard.py`](https://github.com/open-jarvis/OpenJarvis/blob/2690630ad33ed4295d42e058faea3f18f68a25b4/src/openjarvis/agents/loop_guard.py) | 獨立實作：雲端請求的每分鐘與每日上限，遇到 429 暫停一分鐘 | `PlanetAi.Allow()` | <1 KB | 程式審查；限流路徑未以真實 429 實測 |
| 統一引擎 | `princess-ai.js` 已有 L1/L2/L3 與統一的回覆格式 | 無 | OpenJarvis engine traits | 不需變更：沿用既有介面 | — | 0 | 既有單元測試 |

## 沒有採用的部分與原因
- **任何專案的整套程式**：XiaokeAI 是 Electron 加 Python 後端，Open-LLM-VTuber 和 Warashi 是 Python 加 Live2D，AIRI 是大型 monorepo，OpenJarvis 需要 Rust/Python 與本機 LLM 引擎。這些都超過容量與安全要求，而且指令書禁止完整安裝。
- **向量模型、SQLite、FTS5**：一般使用下記憶在 KB 等級，字元二元組索引就夠用，也不必另外保護資料庫與索引檔。
- **LLM 整理記憶**（Warashi、XiaokeAI 的做法）：會讓模型每輪都被呼叫，而且公務模式不能外送。本版改用規則與抽取式摘要。
- **Shikigami 的任何程式碼**：AGPL-3.0 與本專案的再散布方式不相容。
