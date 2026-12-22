# Upstream fd968c98 同步與 Sakura 無節點等待 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sakura 共享服務沒有 GPU 節點時，工作區改為等待並自動續翻，不再把整章標成失敗；同時把 fork 同步到 upstream `fd968c98`。

**Architecture:** 等待機制放在 `packages/translator` 的 Sakura 翻譯器內，每個翻譯器共用一個「閘門」，只有工作區會啟用。兩個 upstream commit 各用一次 `git cherry-pick -x`，衝突依 fork 規則解決。文庫章節系統只併入程式碼，不啟用。

**Tech Stack:** TypeScript、Vue 3、ky 2.2、Vite+ (`vp`)、pnpm 11.28.5、Node 24、Go 1.27 容器、PostgreSQL 17、Podman。

**Spec:** 沒有獨立規格文件。依據為 2026-12-22 的調查結果（下節）、`AGENTS.md`、`docs/adr/0001-selective-feature-sync.md`、`docs/sync/2026-12-17-upstream-c4223f65.md`。

## 背景事實

- 閘道沒有節點時，`/health` 與 `/v1/models` 仍回 200，因此翻譯器能正常啟動並顯示「允许上传」。
- 此時每個翻譯請求約 1.5 秒內回 HTTP 500。內容是 `{"status": "no servers to try"}`，但 `Content-Type` 是 `text/plain; charset=utf-8`，所以 ky 的 `error.data` 是**字串**（已對線上服務實測）。
- 現行重試是連續 3 次、中間不等待，約 5–7 秒就讓整章失敗，之後只能手動重試。
- Upstream 範圍 `c4223f65..fd968c98` 共 2 個 commit，都沒有處理這個問題。PR auto-novel/auto-novel#536 只處理 GPT 的 429，尚未合併。

## Global Constraints

- 不合併 `upstream/main`；只用 `git cherry-pick -x` 或帶 `Sync-Manifest:` trailer 的 commit。
- ThemeGlossary、NAILAIN、Kotoban 網域、社群停用邊界不變。
- 保留 `workspace-gpt-pipeline` 的匯入器、Web Lock、衝突基準與「確認已儲存」行為；不得執行 upstream 的 `migrateGptWorkspace`。
- 不刪除任何瀏覽器原始資料，包括 `workspace-gpt`、`workspace-sakura` 及其中的 `uncompletedJobs`。
- `TrialTranslationDialog.vue` 與 `TrialGlossaryPanel.vue` 不得存在。
- Sakura Share 端點維持 `https://sakura-share.one`；不新增 provider 或備援服務。
- Go API 埠號維持 `8080`；`/health` 的橫幅欄位檢查與 HS256 限制維持不變。
- Auth 與 Web Kit SDK 版本不變。
- 新增的相容程式要在 manifest 記錄用途與退場條件。
- 介面文案沿用現有的簡體中文。
- 推送、開 PR、合併、部署都不在本計畫授權範圍，須另外取得同意。

## Review Focus

1. **共享節點停機，同時開著自架 Sakura。** 共享翻譯器會占住已領取的章節；停止它之後，那些章節應回到待處理並由另一個翻譯器接手。→ Task 1 Step 5
2. **「清空任務」時有章節正在翻譯。** 執行中的任務要保留並提示，其餘刪除。Upstream 沒有附測試。→ Task 2 Step 4
3. **舊的歷史資料。** Upstream 移除 `uncompletedJobs` 型別後，既有位元組在新增或刪除任務時不得消失。→ Task 2 Step 4
4. **正式環境資料庫尚未建立新資料表。** 未設定 `VOLUME_STORAGE_PATH` 時，新 API 要能正常啟動，`/health` 為 200，`/v1/wenku/volume/1` 為 404。→ Task 3 Step 5
5. **節點恢復的瞬間。** 等待中的請求要全部續翻，且停機期間不得對志工閘道同時送出多個試探請求。→ Task 1 Step 1

已知且不處理：翻譯器在啟動時記下模型，閘道恢復後若換成其他模型，紀錄不會更新。這是現有行為，只是等待會讓它更容易發生；寫入 manifest。

---

### Task 1: Sakura 無節點時等待並自動續翻

獨立於同步，可單獨出貨，所以排第一。

**Files:**

- Create: `packages/translator/src/translator/sakura-capacity.ts`
- Modify: `packages/translator/src/translator/sakura-client.ts`、`packages/translator/src/translator/sakura.ts`
- Modify: `web/src/pages/workspace/useWorkspaceRuntime.ts`（`startWorker` 內設定 `config.cache` 的位置）
- Test: `packages/translator/tests/translator/sakura-capacity.test.ts`（新增）、`web/tests/workspaceRuntime.test.ts`、`web/tests/workerConnection.test.ts`

**Interfaces:**

- Produces:
  - `isNoCapacityError(error: unknown): boolean`，位於 `sakura-client.ts`
  - `CAPACITY_RETRY_MS = 30_000`、`class SakuraCapacityGate { constructor(log: Logger); run<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> }`，位於 `sakura-capacity.ts`
  - `SakuraTranslatorConfig.waitForCapacity?: boolean`，缺省 `false`

**行為決定：**

- 等待沒有時間上限，直到節點恢復或使用者停止翻譯器。停機可能長達數日，設上限只會回到整章失敗。
- 只有工作區啟用。「測試」按鈕與工具頁維持立即回報錯誤，避免畫面卡住。
- 等待不計入 3 次重試；其他錯誤（例如顯存不足）維持原本的 3 次。
- 停機期間每個翻譯器每 30 秒只送一個試探請求，用的就是原本的翻譯請求。

- [ ] **Step 1: 寫失敗測試** `sakura-capacity.test.ts`

共用 fixture 必須重現線上格式，用 `Response.json` 會讓測試通過但線上無效：

```ts
const noServers = () =>
  new Response('{"status": "no servers to try"}', {
    status: 500,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
```

使用 `vi.useFakeTimers()`，`/models` 回 `{ data: [] }`，`waitForCapacity: true`（第 1 項除外）。以 `chatCalls` 計算 completion 請求數：

| 測試名稱                                    | 斷言                                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `缺省不等待，三次后失败`                    | 不推進時間即 reject `/重试次数过多.*no servers to try/`；`chatCalls` 為 3                                    |
| `无节点时等待，恢复后返回译文`              | 前 4 次回 `noServers()`；推進 `4 * 30_000` 後得到譯文；`chatCalls` 為 5，證明不受 3 次上限影響               |
| `JSON 类型的同一错误也会等待`               | 改用 `application/json` 的 `Response.json({status:'no servers to try'},{status:500})`，結果相同              |
| `停机期间只有一个试探请求`                  | `requestConcurrency: 3`，同時翻譯 3 個文本；首輪後每推進 30 秒，`chatCalls` 只增加 1；恢復後 3 個都完成      |
| `停机与恢复各记录一次日志`                  | `log` 收到 `服务暂无可用节点，每 30 秒重试一次，可随时停止翻译器` 1 次、`服务已恢复，继续翻译` 1 次          |
| `等待时取消立即结束`                        | abort 後 reject `{ name: 'AbortError' }`；再推進 60 秒，`chatCalls` 不變                                     |
| `试探者取消后只由一个请求接手`              | 並發 3，取消試探者；`chatCalls` 不立即增加，再推進 30 秒只增加 1；恢復後其餘 2 個都完成，停機日誌仍只有 1 次 |
| `并发为 1 时取消试探者，下一章仍受间隔限制` | 並發 1，翻譯兩個文本；第 5 秒取消第一個，`chatCalls` 維持 1，到第 30 秒才變成 2；恢復後第二個完成            |
| `停机状态闲置超过间隔后，新请求立即试探`    | 並發 1，取消唯一的請求；60 秒後送出新文本，不推進時間 `chatCalls` 即變成 2                                   |
| `停机前发出的请求成功不视为恢复`            | 並發 2，第一個回 `noServers()`，第二個稍後才成功；此時沒有恢復日誌，直到試探成功才記錄 1 次                  |
| `其他 500 仍只重试三次`                     | 回 `CUDA out of memory`；立即失敗，`chatCalls` 為 3                                                          |
| `逐行降级时也会等待`                        | 前 3 次回傳行數不符，第 4 次 `noServers()`，之後成功；推進 30 秒後得到逐行譯文                               |

- [ ] **Step 2: 確認失敗**

Run: `pnpm --filter @auto-novel/translator exec vp test run tests/translator/sakura-capacity.test.ts`
Expected: FAIL，找不到 `waitForCapacity` 行為；第 1 項與「其他 500」會先通過。

- [ ] **Step 3: 實作**

`isNoCapacityError`：`isHTTPError(error)`、`response.status >= 500`，且 `describeErrorData(error.data)` 包含 `no servers to try`。沿用 `describeErrorData` 可同時涵蓋字串與物件。

`SakuraCapacityGate.run` 的交接順序無法只由簽名推得，照此實作：

```ts
async run<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let probing = false;
  try {
    for (;;) {
      // 停机期间排队：true 表示接手试探，false 表示服务已恢复。
      while (!probing && this.outage) probing = await this.waitTurn(signal);
      if (probing) await this.waitProbeWindow(signal); // 等到 nextProbeAt，並預約下一個時段
      try {
        const result = await send();
        if (probing) {
          probing = false;
          this.endOutage(); // 放行全部等待者
        }
        // 停机前发出的请求此时才成功，不能证明已有节点。
        if (!this.outage) this.announceRecovery();
        return result;
      } catch (error) {
        if (!isNoCapacityError(error)) throw error;
        if (probing || this.outage) continue;
        // 等待者队列、是否已有试探者、nextProbeAt = 现在 + CAPACITY_RETRY_MS
        this.outage = createOutage();
        probing = true;
        this.announceOutage();
      }
    }
  } finally {
    // 试探者取消或因其他错误退出时，只交给一个等待者；没有等待者则保留停机状态，由下一个请求接手。
    if (probing) this.handOver();
  }
}
```

- 停機狀態記錄 `nextProbeAt`：停機開始時與每次送出試探前，都設為當下加 `CAPACITY_RETRY_MS`。試探者等到 `nextProbeAt` 才送出，等待時間限制在 0 到 `CAPACITY_RETRY_MS` 之間，因此任何 30 秒內最多一個試探請求，換人接手也不例外。
- 試探者退出且佇列為空時，**不清除**停機狀態，只標記為沒有試探者；下一個進入 `run` 的請求立即成為試探者，同樣受 `nextProbeAt` 限制。預設並發數為 1，等待者都在執行器的槽位外排隊，所以這是最常見的情況。
- 只有試探成功才結束停機。
- `delay` 與 `waitTurn` 收到 abort 時以 `signal.reason` reject，並移除監聽器、計時器與佇列項目。
- 被選為接手者後才收到 abort 時，仍須再交給下一個等待者。
- `announceOutage` 在恢復前只記錄一次，交接時不重複；`announceRecovery` 只在曾經公告停機時記錄。
- 佇列用檔案內的手寫 deferred；套件的 `lib` 是 ES2021，沒有 `Promise.withResolvers`，不為此調整 lib。

在 `SakuraTranslator.createChatCompletions` 包住 `this.api.createChatCompletions(...)`，整段與逐行兩條路徑因此都受保護；`waitForCapacity` 未啟用時直接送出。

- [ ] **Step 4: 確認通過，且既有測試不變**

Run: `pnpm --filter @auto-novel/translator test`
Expected: 全部 PASS，且未修改任何既有測試。

- [ ] **Step 5: 工作區接線（先寫測試）**

`workspaceRuntime.test.ts`：把 `createTranslator` 收到的 config 記錄到 `mocks`。該檔的 `toTranslatorConfig` 直接回傳 worker，所以 worker 加上 `kind: 'sakura'`。

- `Sakura 工作区翻译器会等待节点`：config 含 `waitForCapacity: true`。
- `停止等待中的翻译器后由另一个接手`：兩個可信翻譯器，第一個的 `translate` 只在 signal abort 時 reject；停止它並啟動第二個後，`chapterSave` 被呼叫一次。

`workerConnection.test.ts`：讓 `createTranslator` 記錄 config，新增 Sakura worker 案例，斷言 `waitForCapacity` 不為 `true`。

實作：在 `startWorker` 設定 cache 之後加入 `if (config.kind === 'sakura') config.waitForCapacity = true;`

Run: `pnpm --filter @auto-novel/translator build && pnpm --filter @auto-novel/web exec vp test run tests/workspaceRuntime.test.ts tests/workerConnection.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add packages/translator web/src/pages/workspace/useWorkspaceRuntime.ts web/tests
git commit -m "fix(translator): Sakura 无可用节点时等待并自动续翻"
```

---

### Task 2: 同步 16a82dcf（工作區與任務排程重構）

**Files:**

- Cherry-pick: `16a82dcf7a3bced65d667197cc45795656e57bfd`（29 個檔案）
- 衝突：`useWorkspaceStore.ts`、`useWorkspaceRuntime.ts`、`GptWorkerDialog.vue`、`WorkerCard.vue`、`WorkerSection.vue`、`TrialTranslationDialog.vue`
- Test: 上述對應測試，加上 `web/tests/workspacePersistence.test.ts`、`web/tests/pipelineWorkspace.test.ts`

**Interfaces:**

- Consumes: Task 1 在 `startWorker` 加入的 `waitForCapacity`
- Produces:
  - store：`updateWorker(oldId, worker): boolean`、`addJob(job, shouldTop?): boolean`、`deleteJobs(matches)`、`moveJob(task, 'top' | 'bottom')`
  - runtime：`taskViews`（取代 `taskStates`、`taskErrors`）、`deleteJobs('completed' | 'all')`、`moveJob`
  - store 的 `storageReady`、`persistenceError`、`initialized`、`persisted` 維持原樣

- [ ] **Step 1: 套用**

Run: `git cherry-pick -x 16a82dcf7a3bced65d667197cc45795656e57bfd`
Expected: 停在上列 6 個檔案的衝突。若多出其他檔案，先停下比對原因。

- [ ] **Step 2: 依下表解決衝突**

| 檔案                         | 採用 upstream                                                                                                                                                | 保留 fork                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useWorkspaceStore.ts`       | `updateWorker`、`addJob(…, shouldTop)`、`deleteJobs`、`moveJob`；移除無人呼叫的 `*JobRecord*`、`topJob`、`bottomJob`；移除 2024-5-14 的 `testSegLength` 遷移 | `persistence` 參數及其 4 個回傳值、`useGptPipelineWorkspaceStore`、`useWorkspaceStore` 的 `'gpt-pipeline'` 分支。**拒絕** `migrateGptWorkspace`                                          |
| `useWorkspaceRuntime.ts`     | `taskViews`、`schedulableUnits` 每類只試一個、`deleteJobs`、`moveJob`、偵測翻譯器被移除或改名的 `watch`                                                      | `workerStore` 與 `jobStore` 分開；`workers = computed(() => workerStore.ref.value.workers)`；`await workerStore.initialized` 與 `disposed` 檢查；回傳 `storageReady`、`persistenceError` |
| `GptWorkerDialog.vue`        | 改由 `./workerForm` 匯入                                                                                                                                     | 整個 `save()`、基準比對與 `persisted()` 流程。僅把直接寫入陣列改為 `workspace.updateWorker(baseline.id, worker)`；回傳 `false` 時提示 `翻译器已不存在或名字重复，请重新确认` 並保留草稿  |
| `WorkerCard.vue`             | 其餘自動合併內容                                                                                                                                             | 不含 `TrialTranslationDialog` 的匯入、狀態與模板                                                                                                                                         |
| `WorkerSection.vue`          | `editingWorker` 命名、以 `'key' in editingWorker` 收窄型別                                                                                                   | `GptPipelineWorker` 型別與 `'gpt-pipeline'` store                                                                                                                                        |
| `TrialTranslationDialog.vue` | —                                                                                                                                                            | `git rm`，維持刪除                                                                                                                                                                       |

`Translator.ts` 會自動合併成只有 `GptWorker`。改為保留 `export type GptPipelineWorker = GptWorker;`，並註明用途是讓匯入器與衝突基準沿用舊名、退場條件是 fork 的 GPT Pipeline 儲存層退役。

- [ ] **Step 3: 調整 fork 專用測試的舊名稱**

`pipelineWorkspace.test.ts:246` 的 `taskStates.value.get(id)?.chapters` 改為 `taskViews.value.get(id)?.state?.chapters`；`gptPipelineWorkerModal.test.ts` 的假 store 補上 `updateWorker`。其餘依型別檢查結果處理。只改名稱與假物件，不放寬斷言。

- [ ] **Step 4: 補 upstream 沒有的回歸測試**

`workspaceRuntime.test.ts`：

- `清空任务时保留执行中的任务`：一個任務翻譯中、一個待處理、一個已完成；`deleteJobs('all')` 後只剩翻譯中的任務，且 `Toast.info` 收到 `已保留 1 个正在翻译或保存的任务`。
- `只清除已完成的任务`：`deleteJobs('completed')` 後翻譯中與待處理的任務都還在。

`workspacePersistence.test.ts`，對 `workspace-gpt` 與 `workspace-sakura` 各做一次：

- `旧历史记录在任务增删后仍保留`：預先寫入 `uncompletedJobs: [{ task: 'local/history', createAt: 2 }]`，經 `addJob`、`deleteJob` 與 `nextTick` 後，儲存內容的 `uncompletedJobs` 完全相同。
- `不会执行 upstream 的 GPT 合并迁移`：建立 GPT store 後，`workspace-gpt-pipeline` 仍存在，`workspace-gpt` 沒有 `version` 欄位。

- [ ] **Step 5: 驗證**

先建置，其餘三項互不相依，可同時執行：

```bash
pnpm --filter '@auto-novel/web...' run build
pnpm --filter @auto-novel/web test
pnpm lint
pwsh ./scripts/check-fork-invariants.ps1
```

Expected: 全部通過。特別確認 `gptWorkerConflict`、`gptWorkerMigration`、`gptPipelinePersistence`、`workspacePersistenceIntegration`、`workerEditorLifetime` 沒有被跳過。

- [ ] **Step 6: Commit**

Run: `git add -A web && git cherry-pick --continue --no-edit`
確認 commit 訊息保留 `(cherry picked from commit 16a82dcf…)`。

---

### Task 3: 同步 fd968c98（文庫章節 API，不啟用）

**Files:**

- Cherry-pick: `fd968c986f8be5258b3543b7cc38c6693e8e8bd1`（37 個檔案）
- 衝突：`apps/api/main.go`
- Modify: `.github/workflows/ci-api.yml`、`README.md`

**Interfaces:**

- Produces: 設定 `VOLUME_STORAGE_PATH` 時才掛載的 `/v1/wenku` 與 `/v1/admin/wenku`，兩者都要求管理員

**決定：** 併入程式碼以免日後差距擴大，但不在 Compose 設定 `VOLUME_STORAGE_PATH`，也不把現有文庫頁面接上去。`sql/init.sql` 的新增內容都是 `create … if not exists` 與 `comment on`，可重複執行，不更動橫幅資料。

- [ ] **Step 1: 套用**

Run: `git cherry-pick -x fd968c986f8be5258b3543b7cc38c6693e8e8bd1`
Expected: 只有 `apps/api/main.go` 衝突，共三處。

- [ ] **Step 2: 解決 `main.go`**

採用 upstream 的 15 秒優雅關閉、`ReadHeaderTimeout` 與 `VOLUME_STORAGE_PATH` 條件掛載。`Addr` 與啟動日誌改為 `8080`。保留 fork 的 `/health` 橫幅欄位查詢；匯入清單合併後不得重複。`httpx/authn.go` 不應出現在 diff 中。

- [ ] **Step 3: 讓 CI 執行 upstream 的整合測試**

在 `ci-api.yml` 的 `Test` 之後加入步驟 `Integration test`，執行 `bash script/test_integration.sh`。腳本會自建拋棄式 PostgreSQL 容器，不會碰到應用資料庫。

- [ ] **Step 4: 執行 Go 檢查**

本機沒有 Go，Podman 虛擬機目前也未啟動。先執行 `podman machine start`，再以 `golang:1.27.3-alpine3.24` 掛載 `apps/api` 執行：

`go build ./... && go vet ./... && go test ./... -count=1`

Expected: 全部 PASS。整合測試腳本固定呼叫 `docker`，本機不改腳本，以 CI 結果為準並如實記錄。

- [ ] **Step 5: 驗證正式環境的升級情境**

用拋棄式 PostgreSQL 建立**同步前**的 schema（`git show origin/main:sql/init.sql`），以新 API 映像連線，不設 `VOLUME_STORAGE_PATH`：

| 檢查                     | 預期                  |
| ------------------------ | --------------------- |
| `GET /health`            | 200                   |
| `GET /v1/banner`         | 與同步前相同          |
| `GET /v1/wenku/volume/1` | 404（未掛載）         |
| 送出 SIGTERM             | 15 秒內結束，結束碼 0 |

再把新的 `sql/init.sql` 套用兩次，確認都成功且橫幅資料列不變。

- [ ] **Step 6: 補 README 並 commit**

在 README 的 PostgreSQL 段落補上：

> 文库章节 API 默认停用，现有 Compose 与 Caddy 均未为它提供配置。启用前须传入 `VOLUME_STORAGE_PATH`、挂载持久化目录、将 `/api/v1/wenku` 转发至 Go API，并先执行 `./scripts/apply_db_schema.sh`。

Run: `git add -A apps/api sql .github/workflows/ci-api.yml README.md && git cherry-pick --continue --no-edit`

---

### Task 4: 同步紀錄與整體驗證

**Files:**

- Create: `docs/sync/2026-12-22-upstream-fd968c98.md`（依 `docs/sync/TEMPLATE.md`）
- Modify: `AGENTS.md`（新增第 18 節）、`scripts/check-fork-invariants.ps1`

- [ ] **Step 1: 新增 fork 檢查**

用既有的 `Assert-FileContains` 加入兩項：`useWorkspaceRuntime.ts` 含 `waitForCapacity`；`apps/api/main.go` 含 `":8080"`。暫時改壞各一次，確認檢查會失敗，再還原。

- [ ] **Step 2: 寫 manifest**

- `- Candidate upstream range evaluated:` `c4223f65c892e7708811b67203cd0f3f61ae7570..fd968c986f8be5258b3543b7cc38c6693e8e8bd1`
- `For the next upstream sync, start by reviewing new upstream commits after:` `fd968c986f8be5258b3543b7cc38c6693e8e8bd1`
- 採用：兩個 commit 的完整 SHA。
- 拒絕：`migrateGptWorkspace`、Trial UI、埠號 8101；文庫章節 API 併入但停用。
- Fork 調整：Task 2 的衝突表、`GptPipelineWorker` 別名及其退場條件。
- Sakura 等待：用途是共享服務沒有節點時不讓整章失敗。退場條件是 upstream 提供等效處理，或閘道不再回傳 `no servers to try`。同時記錄「啟動後模型紀錄不更新」的既有限制。
- 回退：只需換回舊 Web／API 映像。沒有改變瀏覽器儲存格式；新資料表可保留。
- Validation：只寫實際執行過的結果。

- [ ] **Step 3: 新增 `AGENTS.md` 第 18 節**

標題 `### 18. December workspace sync and Sakura outage wait (2026-12-22)`，三點：同步到 `fd968c98` 並連結 manifest；GPT 儲存保護維持 fork 版本、文庫章節 API 預設停用；Sakura 等待只在工作區啟用，且要保留 `text/plain` 的回歸測試。

- [ ] **Step 4: 完整驗證**

```bash
VP_GIT_HOOKS=0 pnpm install --frozen-lockfile
pnpm build
```

建置後，以下各項互不相依，可同時執行：

```bash
pnpm typecheck
pnpm lint
pnpm test:unit
node web/tests/builtBootstrap.acceptance.mjs
pwsh ./scripts/check-fork-invariants.ps1
```

最後以 Podman Compose 執行 `-f docker-compose.dev.yml build web api`。
Expected: 全部通過。`VP_GIT_HOOKS=0` 與 CI 相同，避免安裝時改到共用 repo 的 git hooks。

- [ ] **Step 5: 瀏覽器實測**

以本機假端點重現線上錯誤格式，在 1440 與 390 像素各走一次：啟動 Sakura 翻譯器 → 日誌出現等待訊息且章節不失敗 → 假端點恢復 → 30 秒內自動完成。另外確認「測試」按鈕立即回報錯誤、停止翻譯器後章節回到待處理、GPT 翻譯器編輯儲存後重新整理仍在。

若共享服務當時有節點，再對線上服務實翻一章短文；沒有節點就如實記錄未驗證。

- [ ] **Step 6: Commit 並執行同步檢查**

```bash
git add docs/sync AGENTS.md scripts/check-fork-invariants.ps1
git commit -m "docs: 记录 upstream fd968c98 同步" -m "Sync-Manifest: docs/sync/2026-12-22-upstream-fd968c98.md"
pwsh ./scripts/check-selective-feature-sync.ps1 -BaseRef origin/main -HeadRef HEAD
```

Expected: PASS

---

## 交付（須另外同意）

1. 推送分支並對 fork 開 PR，等 exact-head CI 全部通過，包含新增的 API 整合測試。
2. 以一般 merge commit 合併。`packages/translator/**`、`web/**`、`apps/api/**`、`sql/**` 都有變更，因此會發布新的 Web 與 API 映像。
3. NAS 建議只更新 Web，修正即可生效。API 的使用者功能沒有變化，可留待下次一併更新；Auth 與資料服務不動。
