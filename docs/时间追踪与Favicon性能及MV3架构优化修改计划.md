# 时间追踪与 Favicon 性能及 MV3 架构优化修改计划（修订版 v2）

> 编制日期：2026-12-09  
> 审查范围：最近 7 个 commits（`62d1486` → `74444ad`，共 72 个文件变更）  
> 相关文档：[时间追踪与信息管理分步实施计划](时间追踪与信息管理分步实施计划.md)、[时间追踪与信息管理实施验证记录](时间追踪与信息管理实施验证记录.md)


## Review 后补修与延期状态

- 已修复：IDB 提交失败时补存 session journal；成功路径仍只写一次会话日志。该兜底不承诺在 IDB 和 session 同时失败或进程突然终止时零丢失。
- 已修复：只有当前扩展会话经过实时校验后，才复用持久白名单缓存；浏览器重启、扩展重载/升级/重新启用后的首次初始化重新读取书签。SW 空闲回收后的初始化仍可命中缓存。
- 已修复：替换标签页继承原有重定向归因及时间；引用缓存取消内外重复保存；持久化标签仅保留有 canonicalUrl 的条目。
- 二次 Review 补修：单域名清理仅递增对应键的代次，不再取消其他域名的读取、预热或请求；整库清理仍使全部旧任务失效。清理后新请求不再合并到旧任务。
- 已修复：有效 live 图标同 browser 图标一起命中 TTL 快速路径；清缓存广播清理域名图标、元数据及检查标记，并使旧异步刷新失效；后台普通拉图使用 HTTP 默认缓存策略，页面加载完成且图标 URL 未变时使用 no-cache 重新验证。
- **延后**：2.2 的 `ensure()` 3 秒缓存短路。当前每次调用仍读取服务端快照，版本未变时不传全表；后续需同时设计实时投影、跨日及导出强制刷新。
- **延后**：弹窗目录在 15 秒内重开的复用。当前每次打开重新读取目录，保证书签变化及时可见；延迟释放仅复用部分统计数据，不能视为目录缓存已实现。
- **延后**：3.3 公共临时栏目扫描助手、模块拆分及 metricMode 死分支整理。本次只修正确性与明确的重复开销。
- 下方 ✅ 仅表示对应样本的历史性能测量结果，不表示全部实施条目完成；本轮补修未重新测量浏览器性能，不将旧数值作为本轮结果。

---

## 1. 背景与实测基线

基于静态源码审计、单元测试验证（`npm test`：**575 / 575 通过**）以及独立沙盒浏览器 **Microsoft Edge Canary + 临时 Profile + 原生 CDP** 实测（10,000 条书签、61 个 3 层嵌套文件夹、500 个唯一域名、10,000 条时间追踪记录约 3.8 MB），当前版本在功能完整性与事务正确性上基础扎实，但存在以下已实测确认的性能与 Chrome MV3 架构瓶颈。

本修订版吸收了同行评审对**计账序号一致性、增量同步完备性、排行榜增量准确性、Favicon 事务前去重与跨页失效、持锁续期租约、白名单持久缓存崩溃恢复**以及**验收标准边界**的 6 项关键意见，并将实施顺序调整为风险梯度更平滑的 **三批交付**。

| 编号 | 级别 | 问题摘要 | 当前实测基线（Edge Canary CDP） | 优化目标 |
| --- | :---: | --- | --- | --- |
| M1 | **P0** | 后台存在 1 个书签页时，普通非书签页导航/关闭触发级联写盘、双写 session 与全表缓存击穿 | 10 次非书签 HTTP 跳转 + 1 次关闭 → SW 写 session **22 次**、IDB 写事务 **6 次**、`getAll` **6 次**（60,000 行）；前端 `release()` **6 次**、累计重载 **15,196 ms** | 非书签页事件：IDB 写事务 **0 次**、广播 **0 次**、前端 `release()` **0 次**、重载耗时 **0 ms**；正常有变更提交走增量协议，读取集合等于实际变更集合 |
| M2 | **P0** | Favicon 预热全量查 `page:` 重定向键 + 每次打开对已缓存域名开写事务覆写 IDB 与全 DOM 扫描 | 10,000 书签（500 域名）预热 `store.get` **10,500 次（633.5 ms）**；100 个未变缓存域名触发 **200 次 IDB 写事务 + 100 次全 DOM `querySelectorAll`（142.9 ms）** | 10,000 书签预热 `store.get` 降至 **~500 次 + 实际重定向数（< 60 ms）**；未变且元数据有效缓存域名在**开事务前**拦截，IDB 写事务 **0 次**、DOM 扫描 **0 次** |
| M3 | **P0** | “记录与追踪”弹窗 3 秒刷新重算全量排行（文件夹视图每 3 秒解析 40,000 次 URL）+ 关窗内存驻留 + 焦点丢失 | 10,000 书签文件夹视图每 3 秒调用 `parseCanonicalUrl` **40,000 次**、触发 **2 个 Long Task（104 ms + 58 ms）**；聚焦行 3 秒后失焦回 `BODY`；关窗 + GC 后 JS Heap **30.04 MB**（基线 ~9 MB，驻留 +21 MB） | 3 秒自动刷新 `parseCanonicalUrl` **0 次**、Long Task **0 个**、聚焦不丢失、榜外反超可即时进榜；关窗释放后 retained heap 增量相对基线 **< 4 MB** 且反复开关不持续增长 |
| M4 | **P1** | `REBUILD` Alarm 未清理导致打包版 30 秒后冷唤醒二次全树扫描；`settings-update` 触发双倍重建；缺少 `tabs.onReplaced` | 单次关闭追踪开关触发 `bookmarks.getTree` **2 次** + 广播 **2 次**；新增书签 1.7s 后 `REBUILD` alarm 仍残留为 `true` | 开关切换 `bookmarks.getTree` **0 次**（白名单就绪时）、广播 **1 次**；`rebuild()` 完成后立即清除 `REBUILD` alarm；补齐 `tabs.onReplaced` |
| M5 | **P1** | `holds` 无 `documentId` 时缺少安全回收机制；MV3 SW 每次 30 秒空闲回收后冷启动都要全量扫描书签树并解析全部临时栏目 | 10,000 书签冷启动 `loadReferences()` 需 **56~137 ms** CPU + 全树遍历 + 临时栏目分片读取 | `holds` 改为可续期租约 + 过期强制复核；白名单持久缓存命中时，**引用加载阶段（`loadReferences`）< 10 ms**（与 `tabs/windows/idle` 等完整 `initialize` 耗时分开度量） |
| M6 | **P2** | 信息大图热更新闪烁 `…`、排行榜切换异步竞态、KPI“废弃记录”未就绪显示 `0`、台账估算长任务切片偏大、代码结构与死分支清理 | 维护区 10,000 行体积估算 **992.9 ms**（40 ms 切片）；信息大图收到任意统计事件先置空 `windowIndex` | 切片降至 **14 ms**；SWR 无闪烁刷新；消除异步竞态；统一“待核对”展示；评估拆分 `canvas_info_manage.js` 与清理 `metricMode` 死分支 |

---

## 2. 总体原则与约束

1. **零数据结构破坏**：保持 IndexedDB `bookmark_canvas_search` v3 的 `time_tracking` 与 `meta` 存储格式向后兼容；不改变画布备份包、GitHub 同步包与书签导出协议。
2. **零新增权限**：不增加 `manifest.json` 权限，不引入网页 content script。
3. **计账与同步正确性优先于性能**：
   - `runtime.seq` 单调递增、`epoch + seq` 提交水位保护、`receipts` 幂等清理回执、`boundSleepGap` 休眠截断与 `navigator.locks` 跨上下文互斥绝不弱化；
   - 正常路径消除不必要全表读取，但必须保留版本缺口、重启或清理后的**恢复性全量回退**。
4. **按风险梯度分三批交付**：每批独立可测、可回滚，每批完成后跑全量 `npm test` 并复跑 CDP 压测核对指标。

---

## 3. 分批修改方案

---

### 第一批：边界清晰、无协议风险的纯收益优化

> 目标：在不改动核心计账水位协议的前提下，先拿下 80% 以上的性能收益与最显眼的 UX/MV3 缺陷。

#### 1.1 非书签事件门控与 SW 生命周期小修（`Bookmark-Canvas-main/time_tracker_bg.js`）
1. **门控 `tabs.onUpdated` / `tabs.onRemoved` / `windows.onRemoved` 的 `flush`**
   - 仅当被修改/关闭的标签页在变更前或变更后涉及已追踪 `canonicalUrl` 时，才以 `flush = true` 触发 `checkpoint()`；
   - 变更前后均不涉及书签 URL 时，仅更新内存 `runtime.tabs`；若事件前后 `desiredStates(runtime, allowed)` 的状态映射与归因均未发生变化（例如在两个非书签标签页间切换/导航，后台书签维持 `BACKGROUND`），**不调用 `journal()` 写 session，不触发 `checkpoint()`，不广播 `notice()`**。
   - 保持本批内 `journal()` 原有 `runtime.seq++` 行为不变（拆分 `seq++` 与双写消除放入第二批专项改造，确保第一批零计账水位风险）。
2. **清理 `REBUILD` Alarm 并修正冷唤醒判断位置**
   - 在 `rebuild()` 成功完成后立即调用 `await api.alarms.clear(REBUILD).catch(() => {})`。
   - `alarms.onAlarm` 收到 `REBUILD` 时，不再在 `enqueue()` 外部读取冷启动恒为 `false` 的模块变量 `referencesReady`，改为进入 `enqueue()` 完成 `initialize()` 后再判断 `if (runtime.referencesSuspended || !referencesReady || hasHolds())`。
   - 明确说明：Chrome 官方对打包扩展的 `alarms.create({ when })` 在未来 30 秒以内**不会报错或告警**，只是会推迟到 30 秒后触发；本修复的核心价值是**热态 1.5 秒 `rebuild()` 完成后主动 `clear(REBUILD)`**，彻底避免 30 秒后无意义的 SW 冷唤醒与双倍全树扫描。
3. **消除 `settings-update` 双倍重建**
   - 当 `settings-update` 仅变更 `enabled` 且当前参考集已完整就绪时，直接 `settings = next; compileReferences(false)`，无需再调 `bookmarks.getTree()`；
   - 在 `storage.onChanged` 的 `changes[SETTINGS]` 分支对比 `normalizeSettings(changes[SETTINGS].newValue)` 与内存 `settings`，一致则跳过重复 `rebuild()` 与重复 `notice()`。
4. **补全 `chrome.tabs.onReplaced` 与轻微细节修正**
   - 顶层同步注册 `api.tabs.onReplaced?.addListener((addedTabId, removedTabId) => ...)`：移除 `runtime.tabs[removedTabId]`，按需通过 `api.tabs.get(addedTabId)` 同步新标签页状态，避免预渲染替换遗留幽灵会话；
   - 修正 `boundSleepGap` 直接使用 `Object.entries(runtime.sessions)` 遍历；修正 `event()` 在 `await task()` 完成后使用最新时间戳 `Date.now()` 做 `transition()`（防止 `rebuild()` 耗时后时间戳倒挂）。

#### 1.2 Favicon 预热索引化、事务前去重与跨页面失效同步（`Bookmark-Canvas-main/history_html/favicon_cache.js`、`Bookmark-Canvas-main/background.js`）
1. **重定向键精准索引 + 跨页面同步**
   - 增加 `knownRedirectKeys: Set<string>` 与 `redirectKeysLoaded: boolean`；在 `warmupFaviconCache()`（及首次 `scheduleRedirectRead()`）中，通过一次只读事务执行 `store.getAllKeys(IDBKeyRange.bound('page:', 'page:￿'))` 加载实际存在的 `page:` 键集合。
   - `warmupFaviconCache(bookmarkUrls)` 仅对唯一 `domains` 和命中 `knownRedirectKeys` 的 `page:` 键发起 `store.get()`；`scheduleRedirectRead(url)` 在 `redirectKeysLoaded && !knownRedirectKeys.has(key)` 时直接 O(1) 返回。
   - **跨页面同步**：使用 `BroadcastChannel('bcs_favicon_sync_v1')`，任一扩展页面调用 `saveRedirectIcon()` 或 `clear()` 时向同源其他打开页面（主画布 ↔ 侧边栏）广播 `{ type: 'redirect-saved', key, dataUrl }` 或 `{ type: 'cache-cleared' }`，接收方同步更新 `knownRedirectKeys` / `redirectIconCache`，杜绝双开页面误判重定向图标不存在。
2. **开事务前去重（真正达到未变域名 0 `readwrite` 事务）**
   - 在内存中新增 `memoryMetaCache: BoundedLruMap(4000)`，在 `warmupFaviconCache`、`get`、`save` 时一并缓存 `{ source, observedAt }`。
   - `scheduleBrowserRefresh(url)` 在调用 `save()` 之前先比对内存态：
     - 定义 `BROWSER_REFRESH_TTL_MS = 7 * 86400000`；
     - 若内存已存在 `source === 'browser'` 或 `source === 'live'` 且距上次校验在 TTL 内，**直接跳过 `/_favicon/` 拉取**；
     - 即使发起 `/_favicon/` 校验，拿到 `dataUrl` 后先与 `memoryCache.get(domain)` 及 `memoryMetaCache.get(domain)` 比对：
       - 若像素内容完全一致 **且** 来源无需升级（`rank(old.source) >= rank('browser')`）**且** 无需刷新时间戳 → **直接返回，不调用 `save()`，不开任何 IDB `readwrite` 事务，不调 `updateFaviconImages()`**；
       - 若像素内容一致但来源需要从 `'external'` 升级为 `'browser'`（或 TTL 到期需续期 `observedAt`）→ 调用 `save()` 更新元数据，但当 `dataUrl` 未变时不调用 `updateFaviconImages()` 避免全页面 DOM 扫描。
3. **处理 `failureCache` LRU 溢出边界**
   - 为 `BoundedLruMap` 记录 `evicted` 标志（或维护 `failureCacheEvicted: boolean`）；
   - `save()` 成功后，仅当“该域名在 `failureCache` 中存在”或“`failureCacheEvicted === true`”或“本次属于首次从无缓存写入（非对已有效缓存的刷新）”时才调用 `removeFailure(domain)` 开 IDB 事务。根据 `favicon_cache.js:202`，已有有效 `favicons` 缓存的域名不会被 `saveFailure` 写入失败表，因此该条件既安全又能在热路径省去多余事务。
4. **后台标签页 favicon 拉取尊重 HTTP 缓存**
   - `Bookmark-Canvas-main/background.js:1343` 将 `handleTabFaviconUpdate` 的 `cacheMode` 默认改为 `'default'`，仅页面加载完成且图标 URL 未变的重查使用 `'no-cache'`（保留 `window_marker.js` 显式 `force: true` 时走 `'reload'`）。

#### 1.3 “记录与追踪”弹窗目录预规范化、增量排行、DOM 复用、竞态守卫与关窗释放（`Bookmark-Canvas-main/history_html/canvas_info_manage.js`）
1. **目录预规范化 + 反向索引（解决 40,000 次 `new URL()` 与榜外反超）**
   - `loadBookmarkCatalog()` 在遍历永久树与临时栏目时，对每条叶子只调用一次 `parseCanonical(url)`，为每个文件夹保存去重后的 `canonicalUrls: string[]`（注：祖先文件夹仍包含子孙引用，构造与全量汇总复杂度与树深度 $O(\sum \text{depth})$ 相关，本优化彻底消除重复 `new URL()` 解析）；
   - 同时构建反向索引：`canonicalToFolders: Map<canonicalUrl, folderIndex[]>` 与 `canonicalToDomain: Map<canonicalUrl, domain>`。
   - 当 `savedRecords` / `bounds` / 本地自然日未变时，缓存三类基线汇总（书签、文件夹、域名）；每轮 3 秒刷新只对 `overview.pending` 实际变化的少数 URL 增量叠加到对应书签、受影响的祖先文件夹与对应域名上，再重排比较 Top-N。这样：
     - 每 3 秒 `parseCanonicalUrl` 为 **0 次**；
     - **榜外条目（如第 16 名）持续活跃时可以准确反超进榜**，同时避免全量 $O(N \times \text{depth})$ 重复重算。
2. **“正在追踪”表格原地复用 `<tr>`，保持键盘焦点与 Tooltip**
   - `populateLiveTableBody()` 按 `canonicalUrl` 索引并复用现有 `<tr>`，仅更新发生变化的单元格文本与状态类，必要时用 `moveBefore`/`insertBefore` 调整顺序，仅删除已结束会话的 `<tr>`，不再 `tbody.replaceChildren()`。
3. **排行榜格式化展示值 `renderKey` + 异步竞态守卫**
   - `populateRankingList()` 的 `renderKey` 仅纳入视图状态、条目顺序、格式化后的 `primaryText` / `subParts` 与取整进度条宽度，避免原始毫秒变化导致整表重建；
   - 引入递增 `rankingRenderSeq`，在切换指标/时间范围/实体/筛选与定时刷新回调中校验序号，丢弃过期慢请求结果。
4. **关窗内存释放、KPI 口径与维护区细节修复**
   - `dialog` 关闭时清空 `dialog.replaceChildren()`，并设置 15 秒延迟定时器释放 `overview`、`recordSource`、`savedRecords`、`savedSummaries`、`cachedCatalog`、`cachedRankingRows`、`cachedLiveRows`（15 秒内重开则取消释放，兼顾连开体验与内存回收）；
   - KPI 卡片“废弃记录”与维护区统一：`overview?.referencesReady === true && Number.isFinite(overview?.missingCount) ? String(overview.missingCount) : t('待核对', 'Pending verification')`；
   - 维护区展开时仅触发 `updateLedgerSummaries()`，不再重复调用 `renderMaintenanceSection(panel)`；`summarizeRows()` 切片预算由 `40 ms` 调至 `14 ms`。

#### 1.4 信息大图 SWR 无闪烁热更新（`Bookmark-Canvas-main/history_html/canvas_info_metrics.js`）
- `updateVisitWindow({ silent = false } = {})`：当由 `canvas-history-stats-updated` 触发时传 `{ silent: true }`，不先置 `windowStatus = 'pending'` 和 `windowIndex = null`，待新指标就绪后原子替换并 `schedule()`，消除后台更新导致的列闪烁成 `…`。

---

### 第二批：账本提交去双写与客户端原子增量同步协议改造

> 目标：在严格的事务与版本协议保护下，彻底消除 `journal + checkpoint` 双写 session、收窄持久化 `tabs` 体积，并建立可自我修复的 `(revision, generation)` 增量读取协议。

#### 2.1 拆分 `seq++` 准备逻辑与 session 写入（`time_tracker_bg.js`、`time_tracking_store.js`）
1. **明确职责边界**：
   - `prepareRuntimeForPersist()`：递增 `runtime.seq++`、更新 `runtime.importing = importing`、同步周期 `syncAlarm()`；
   - `buildPersistedRuntime(runtime)`：裁剪掉非书签且不在 15 秒归因保护窗口内的普通 `tabs`（保留所有 `tab.canonicalUrl` 非空及保护窗口内的 tab），降低 `storage.session` 与 IDB `meta.runtime` 序列化体积；
   - `writeSessionJournal()`：根据会话/待提交/持锁状态写入或移除 `storage.session`；
   - `checkpoint(operation)`：在调用 `commitRuntime()` 前确认序号已递增（若不是由 `event()` 的 `prepareRuntimeForPersist()` 预先递增，如 `clear` 路径，则由调用方显式递增），IDB 提交成功后写**一次** `storage.session.set({ [SESSION]: persisted })`。
2. **`event(task, flush)` 提交顺序**：
   - `boundSleepGap(at)` → `settle(runtime, at)` → `await task(at)` → `const after = Date.now(); transition(runtime, currentStates(), after)` → `await prepareRuntimeForPersist()`；
   - 若 `flush && Object.keys(runtime.pending).length > 0`：直接调用 `await checkpoint()`（内部 IDB 提交 + 1 次 session 写入），**不再先执行 `writeSessionJournal()`**；
   - 否则：仅执行 `await writeSessionJournal()`。
3. **故障恢复保证**：
   - 若 IDB `commitRuntime` 成功但随后的 `storage.session.set` 抛错/失败，下次 SW 启动时 `initialize()` 会对比 `meta.runtime.seq >= journal.seq`（`time_tracker_bg.js:155`），自动以 IDB 已提交水位为准，绝不重复入账。

#### 2.2 原子增量同步协议：`commitLog + read(revision, generation)`（`time_tracker_bg.js`、`time_tracking_client.js`、`history_stats_service.js`）
1. **服务端提交日志与响应模式（`time_tracker_bg.js`）**
   - 维护有界内存队列 `commitLog`（最多保留 64 个连续 revision，每项 `{ revision, touchedUrls }`）；清理操作（`generation` 递增）清空 `commitLog`。
   - `BroadcastChannel` 仅作为轻量失效提示：`{ type: 'time-tracking-updated', revision: metadata.revision, generation: metadata.generation, cleared: !!operation }`。
   - `command: 'read'`（及 `overview`）接收 `{ revision: clientRev, generation: clientGen }`，在同一 `enqueue` 串行 turn 内计算当前 `projected.pending` 并决定返回模式：
     - **`mode: 'unchanged'`**：`clientGen === currentGen && clientRev === currentRev` → 返回 `{ mode: 'unchanged', records: null, pending, revision, generation, ... }`；
     - **`mode: 'delta'`**：`clientGen === currentGen && clientRev < currentRev` 且 `(clientRev, currentRev]` 全部连续命中 `commitLog` 且合并去重后的 `deltaUrls.length <= 200` → 仅调用 `readRecords(deltaUrls)`，返回 `{ mode: 'delta', deltaRecords, deltaUrls, pending, revision, generation, ... }`；
     - **`mode: 'full'`**：`clientGen !== currentGen`、首次读取、`clientRev` 缺失/过旧/有版本缺口（含 SW 重启、丢广播、页面长期冻结恢复）→ 执行 `readRecords()` 全量回退并返回 `{ mode: 'full', records, pending, revision, generation, ... }`。
2. **客户端一致合并与快照不可变性（`time_tracking_client.js`、`history_stats_service.js`）**
   - `history_stats_service.js` 收到 `time-tracking-updated`：
     - 若 `cleared === true` 或 `generation` 变化 → 调用 `TimeTrackingClient.release()`；
     - 否则 → 调用 `TimeTrackingClient.markStale(data.revision, data.generation)`（保留现有 `records` 与 `revision`，仅标记需要增量拉取，不重置 `revision = -1`）。
   - `TimeTrackingClient.load()`：
     - `mode === 'full'`：用新 Map 替换 `records`；
     - `mode === 'delta'`：**基于现有 `records` 浅拷贝构建新 Map**，对 `deltaUrls` 按 `deltaRecords` 覆盖（已不存在的 URL 删除），再以本次响应中**同一原子快照的 `pending`** 合并生成新的 `view` Map（旧 `pending` 整体替换，绝不与已提交记录重复叠加）；
     - 响应序号/代次校验：检查 `requestGeneration === generation` 且拒绝 `result.generation < currentGeneration` 或同代次 `result.revision < currentRevision` 的乱序旧响应；
     - 已交付给搜索/导出的 `project()` 返回值均为独立新 `Map`，增量更新绝不就地修改旧导出快照。
   - **延后，尚未实现**：`TimeTrackingClient.ensure()`：若 `!stale && isFresh(3000)` 且未跨本地自然日，直接命中客户端缓存，避免连续筛选/渲染触发多余 IPC。

#### 2.3 第二批专项必测清单
- 连续两次直接 `checkpoint()`（绕过 `writeSessionJournal`）：两次 `seq` 严格递增且两次时长均准确累计；
- IDB `commitRuntime` 成功但 `storage.session.set` 失败后模拟 SW 重启：以 IDB 水位恢复，不丢数据也不重复计账；
- 多会话同时结算关闭书签页：验证 `delta` 拉取集合严格等于本次实际提交的 `touchedUrls` 集合；
- 漏收广播 / 版本缺口超过 64 次 / SW 重启 / `clear` 清理期间旧读取乱序返回：验证自动全量回退且旧数据不复活；
- 增量刷新前后验证先前拿到的导出快照 `Map` 内容完全未被篡改。

---

### 第三批：高正确性要求特性（可续期租约、白名单持久缓存）与架构整理

> 目标：将需要独立故障模型审查的机制单独设计与验收，避免与低风险性能优化耦合。

#### 3.1 `holds` 可续期租约机制（`time_tracker_bg.js`、`history.js`）
- `references-begin` 记录 `{ startedAt: now, lastRenewedAt: now, documentId: sender.documentId }`；
- 持锁页面（`history.js` `beginBookmarkBulkMute`）在 `bookmarkBulkMuteDepth > 0` 期间每 60 秒向 SW 发送一次轻量 `references-renew` 心跳，在 `endBookmarkBulkMute` 时停止心跳并发送 `references-end`；
- SW `pruneClosedHolds(now)`：
  1. 若存在 `documentId` 且 `api.runtime.getContexts` 显示文档已关闭 → 立即回收；
  2. 若无 `documentId` 或无法校验上下文，仅当 `now - hold.lastRenewedAt > 3 * 60 * 1000`（连续 3 个心跳周期未续期）才判定租约过期回收，绝不误杀持续运行的大批量导入；
  3. 任意租约因过期被回收后，强制执行一次 `rebuild()` 复核完整引用，在复核完成前拒绝 `unbookmarked` 清理。

#### 3.2 SW 编译白名单持久缓存与崩溃恢复（`time_tracker_bg.js`、`time_tracking_store.js`）
- 在 `meta` store 存储 `time_tracking_ref_cache`：`{ cacheVersion: 1, dirty: boolean, permanentUrls: string[], sectionKeys: string[], requiredSectionKeys: string[], sectionUrls: Record<string, string[]>, savedAt }`。
- **并发与崩溃状态机**：
  1. **先标脏、后重建**：收到永久书签结构事件或临时栏目变更时，立即递增 `referenceEvents` 并将缓存标记为 `dirty: true`（或删除缓存键）；
  2. **代次防覆盖**：`rebuild()` 开始时快照 `const snapEvents = referenceEvents`，重建完成准备回写缓存时，仅当 `snapEvents === referenceEvents && referencesReady && !hasHolds()` 才写入 `dirty: false` 的新缓存；若重建期间又发生新变更，放弃回写（保持脏状态交给下一轮重建）；
  3. **安全回退**：SW 冷启动 `initialize()` 读取 `time_tracking_ref_cache` 时，只要缓存缺失、`cacheVersion` 不匹配、`dirty === true`、存在 `hasHolds()` / `importing`、或 `requiredSectionKeys` 不完整，一律自动回退实时 `loadReferences()`；
  4. **清理强校验不变**：`clear({ unbookmarked: true })` 始终无视缓存，强制实时执行 `loadReferences()`。

#### 3.3 代码架构与文档收尾
- 抽取公共临时栏目引用扫描助手（统一 `time_tracker_bg.js`、`canvas_info_manage.js`、`history_stats_service.js` 的临时栏目识别规则）；
- 评估将 `canvas_info_manage.js`（2,276 行）按“数据排行 / 导出 / 维护提醒 / 壳层”拆分，或保持清晰分区；
- 清理不再使用的 `metricMode` 死分支（或明确保留策略），并同步更新 `docs/时间追踪与信息管理实施验证记录.md`。

---

## 4. 验证与回归矩阵

### 4.1 自动化单元测试（每批完成后必跑）
```sh
cd tools/build-tiptap-bundle && npm test
```
- 既有 **575 项**测试必须 100% 通过；
- 按批次补充针对性回归测试（预计新增 20+ 项），重点覆盖：
  - 第一批：非书签事件门控、`REBUILD` alarm 清理与冷唤醒、`settings-update` 去重、`tabs.onReplaced`、Favicon 事务前去重/LRU 边界/跨页重定向同步、弹窗预规范化与榜外反超/焦点保持/异步竞态、信息大图 SWR 无闪烁；
  - 第二批：连续直接 `checkpoint` 的 `seq++`、IDB 成功但 session 失败恢复、多会话增量拉取集严格匹配 `touchedUrls`、版本缺口/重启/乱序回退、导出快照不可变性；
  - 第三批：可续期租约心跳与过期强制复核、白名单缓存并发标脏防覆盖、缺失分片/版本不符回退。

### 4.2 沙盒浏览器 CDP 性能前后对比（Edge Canary 临时 Profile，10,000 书签样本）

| 测量项 | 优化前实测 | 落地后实测 | 达标条件 | 结果 |
| --- | ---: | ---: | --- | :---: |
| 1 后台书签 + 10 次非书签导航：SW IDB 写事务 / `getAll` | 6 / 6 | **0 / 0**（session 写 22→2） | **0 / 0** | ✅ |
| 1 后台书签 + 10 次非书签导航：页面累计重载耗时 | 15,196.2 ms | **0 ms**（`release` 6→0） | **0 ms** | ✅ |
| 有书签变动提交后客户端增量刷新读取集合与耗时 | 全表 10,000 行 | **`getAll: 0`，增量 `17.1 ms`** | **等于实际 `touchedUrls`** | ✅ |
| 10,000 书签 `warmupFaviconCache`：`store.get` / 耗时 | 10,500 / 633.5 ms | **500 / 22.6 ms** | **~500+重定向 / < 60 ms** | ✅ |
| 100 已缓存未变域名 `getFaviconUrl`：IDB 写事务 / DOM 扫描 | 200 / 100 | **0 / 0** | **0 / 0** | ✅ |
| 10,000 书签文件夹排行切换：`parseCanonicalUrl` / 耗时 | 40,000 / 76.7 ms | **0 / 12.6 ms** | **0 次解析** | ✅ |
| 10,000 书签文件夹排行 3 秒刷新：`parseCanonicalUrl` / DOM 重建 | 40,000 / `live:1`（Long Tasks 104+58 ms） | **0 / `live:0, rank:0`**（边界 50 ms ×1） | **0 次解析 / 原地更新** | ✅ |
| “正在追踪”聚焦行经历 3 秒自动刷新后焦点保持 | 丢回 `BODY` | **保持原行（`true`）** | **保持原行** | ✅ |
| 10,000 书签弹窗 5 次开关 + 15s 释放 + GC 后 retained heap 增量（对比打开前基线） | +21 MB（9→30 MB） | **+0.59 MB（19.10→19.70 MB）** | **< +4 MB 且 5 次开关不增长** | ✅ |
| 开关时间追踪 OFF：SW `bookmarks.getTree` / 广播次数 | 2 / 2 | **0 / 1** | **0~1 / 1** | ✅ |
| 新增书签 1.75s 后 `REBUILD` alarm 残留 | `true` | **`false`** | **`false`** | ✅ |
| 10,000 书签 SW 冷启动引用加载（`readInitState` + `hydrateRefCache`） | 56~137 ms | **2.1 ms**（10,001 URLs，`dirty: false`） | **< 10 ms**（与完整 `initialize` 分开度量） | ✅ |

### 4.3 实机手工观察项
- 打包扩展（非 unpacked）检查无多余唤醒及异常日志；
- macOS 合盖休眠数小时后唤醒，核对 `boundSleepGap` 前缀截断；
- 物理 Side Panel 与主画布双开，验证 Favicon 重定向跨页同步与大批量导入期间的持锁续期/关闭回收；
- 多显示器窗口焦点切换与最小化行为核对。
