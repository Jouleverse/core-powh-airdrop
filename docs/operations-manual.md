# CorePoWHAirdrop 操作手册（初稿）

> 适用版本：CorePoWHAirdrop v2.0.0（`contracts/CorePoWHAirdrop.sol`，solc 0.8.20 / EVM paris）
> 定位：从建期录入到对账收尾的完整操作流程，供录入人、多签执行人、复核人、owner 使用。
> 状态：初稿（M2 待办）。文末「待确认项」未定稿前不得用于主网。

---

## 0. 角色与前置

| 角色 | 谁 | 能做什么 |
|---|---|---|
| 录入人 recorder | 授权的业务地址（可多个，owner 增删） | `openBatch` / `appendEntries` / `clearEntries` / `publish` / `unpublish` |
| 接收地址 | 名单内地址 | `confirm` / `revokeConfirmation`（只能确认自己那条） |
| 多签执行人 | 创世多签（owner） | 参数配置；`forceSeal` / `unseal` / `cancel` / `sweep`；向合约转入当期 J |
| 任何人 | 任意地址 | `execute`（条件满足时）、`trySeal`（达阈值时） |

**关键参数（owner 可调，publish 时快照到批次）**

| 参数 | 默认 | 含义 |
|---|---|---|
| `addrThresholdBps` | 2000（20%） | 确认地址数占比阈值 |
| `amountThresholdBps` | 5000（50%） | 确认金额占比阈值 |
| `sealDelay` | 72h | 封存后到可执行的最短等待 |
| `forceSealDelay` | 7d | 发布后仍不达阈值时，owner 可强制封存的最早时间 |
| `EXECUTION_TIMEOUT` | 30d（常量） | 封存后超过 `sealDelay + 30d` 未执行，owner 可 sweep 作废 |
| `MAX_ENTRIES_PER_APPEND` | 200（常量） | 单次 append / 单次 execute 的上限 |

**开始前检查**

- [ ] 合约已部署，`owner` = 创世多签合约，`wj` = WJ 合约，`recorders` 名单正确
- [ ] 当前 `activeBatchId() == 0`，合约内 J 与 WJ 余额均为 0（天然串行约束）
- [ ] 本期参数（阈值/延时）已由 owner 确认；注意参数只在 publish 时快照
- [ ] 明细 JSON 与 `dataHash` 规范已按教链确认的口径定稿（见待确认项）

---

## 1. 总流程与时间线

```
Draft ──publish(录入人)──▶ Confirming ──confirm 达双阈值──▶ Sealed ──sealDelay(72h)──▶ execute(分片)
  ▲                            │                              │
  └──unpublish / unseal────────┘                              └── 转入 J（Funding，金额=total）
```

| 阶段 | 谁 | 关键动作 | 退出条件 |
|---|---|---|---|
| ① 录入 | 录入人 | `openBatch` → `appendEntries`（≤200/批）→ `publish` | 发布后数据不可改 |
| ② 确认 | 接收地址 | `confirm`（看板/脚本引导） | 双阈值达标 → 同笔交易自动 `Sealed` |
| ③ 等待+转入 | 多签 | Sealed 后转入**精确等于 total** 的 J | `funded=true`，等待 `sealedAt+72h` |
| ④ 执行 | 任何人/多签 | `execute(batchId, maxEntries≤200)` 分片调用 | `nextIndex == count` → `Executed` |
| ⑤ 对账 | 复核人 | 对 `Payment`/`PaymentFailed` 事件与链上余额 | 全部核对完毕 |
| ⑥ 收尾 | owner | 有失败 → `sweep`；无失败应自动清零 | 合约余额 0、`activeBatchId=0` |

---

## 2. 阶段① 录入与冻结

### 2.1 开期

```solidity
openBatch() → batchId
```

- 仅录入人可调；要求无活跃批次、合约内 J/WJ 均为 0。
- 记下交易里的 `BatchOpened(batchId, recorder)`，后续 `batchId` 以此为准。
- 同一时间只能有一个活跃期；上期未执行完/未 sweep 前开不了新期。

### 2.2 准备明细并算 dataHash

明细 JSON（`entries` 为 `[地址, 金额wei字符串]`）：

```json
{"entries":[["0x1111…","1000000000000000000"],["0x2222…","2500000000000000000"]]}
```

- 金额为 **wei 十进制字符串**（1 J = `1000000000000000000`）；不接受小数。
- 地址小写；不允许零地址、重复地址、金额 0、收款地址为 WJ 合约或本合约（合约会 revert）。
- 打开 `tools/calldata-tool.html`，填 `chainId / 合约地址 / batchId / dataUri`，加载明细 → 「校验并计算 dataHash」。
- 规范：`keccak256(JSON.stringify({v:1,chainId,contract,batchId,entries}))`，字段顺序固定、无空白、地址小写、金额十进制字符串。详见 `docs/calldata-tool.md`。

### 2.3 追加明细（分片）

```solidity
appendEntries(batchId, address[] tos, uint256[] amounts)  // 每批 ≤ 200 条
```

- 仅 Draft、仅本期录入人；每批 `tos.length == amounts.length`，`1..200`。
- 用工具页「生成整期步骤」按 chunkSize 自动切片，逐片多签/发交易。
- 漏录/多录：Draft 阶段可 `clearEntries(batchId)` 全部重来（不改 batchId），或直接继续追加。
- 每片后核对 `EntriesAppended` 事件的 `startIndex/count/newTotal`。

### 2.4 冻结发布

```solidity
publish(batchId, dataHash, dataUri)
```

- 仅 Draft、仅本期录入人；`count>0 且 total>0`；需 `activeBatchId==0`、合约余额为 0。
- `publish` 写入 `dataHash/dataUri` 并快照当时阈值与延时；此后明细不可修改，状态进入 Confirming。
- 发布前最后核对：`getBatchBasic(batchId)` 的 `count/total` 与本地 JSON 一致；`getEntries` 分页抽查；`dataHash` 与本地计算一致。
- 如果发布后才发现问题：录入人可 `unpublish(batchId)` 退回 Draft（会丢弃本轮所有确认），修改后重新 publish。

**发布前检查单**

- [ ] `count`、`total` 与本地名单逐项核对一致（条数、合计金额）
- [ ] 抽样 `getEntries` 与本地一致；无零地址/重复/0 金额/合约地址
- [ ] `dataHash` 和 `dataUri` 固定，`dataUri` 指向的内容与链上 hash 可复算一致
- [ ] 通知渠道已就绪（接收人知道去确认；确认教程/入口已发出）

---

## 3. 阶段② 接收人确认与封存

- 接收地址调用 `confirm(batchId)`：只允许确认自己的一条，链上记录「地址已确认 + 金额」，可 `revokeConfirmation` 撤回。
- 双阈值 **AND**：确认地址数占比 ≥ `addrThresholdBps` 且确认金额占比 ≥ `amountThresholdBps`。
- 达标时 `confirm()` 同一笔交易内自动 `Sealed`；没自动触发时任何人可调 `trySeal(batchId)`。
- 确认进度看 `getBatchBasic` 的 `confirmedAddrCount / confirmedAmount`；单地址状态看 `getEntryOf` / `hasConfirmed`。
- `unpublish` / `unseal` 会清空全部确认（epoch 递增），重新发布后需重新确认。

**运营建议**

- 确认期按渠道分批提醒；确认入口给「只需签一笔 confirm」的最简说明。
- 到达阈值后立即核对 `Sealed` 事件的 `confirmedAddrCount/Amount` 与阈值记录。
- 若长期不达阈值：发布满 `forceSealDelay`（默认 7 天）后，owner 可 `forceSeal(batchId, reason)` 强制封存；forceSeal 后同样要等 `sealDelay`。

---

## 4. 阶段③ 转入资金（数资分离）

```text
向合约地址直接转账 J，tx.data = 0x，value = getBatchBasic(batchId).total（严格相等）
```

- 只有 `Sealed` 且 `funded=false`、合约当前余额为 0 时接收；金额必须精确等于当期 `total`，否则 revert。
- 建议由多签执行人操作；转账前再次用 `getBatchBasic` 核对 `state=Sealed`、`total`、`funded=false`。
- 成功后记下 `Funded(batchId, from, amount)` 事件，`funded` 变 true。
- 转入后到 `sealedAt + sealDelay` 到期前不能 execute；这 72h 是复核窗口，不是可选项。
- ⚠️ 不要直接调用 WJ 的 `deposit` 或转 WJ 到合约；唯一合法入口是直接转 J（`receive()`）。金额转多/转少都会失败。

**转入前检查单**

- [ ] `state == Sealed`，`funded == false`，`activeBatchId == batchId`
- [ ] 转账金额（逐位）等于 `total`，不是近似值
- [ ] 已核对 `dataHash/dataUri` 与发布记录一致；复核人已签字
- [ ] 转账后确认 `Funded` 事件与 `funded=true`

---

## 5. 阶段④ 等待 72h 与分片执行

- 前置：`state=Sealed && funded=true && block.timestamp >= sealedAt + sealDelay`；用 `isExecutable(batchId)` 做 precheck。
- 首次 `execute` 会把合约内全部 J 一次性 `WJ.deposit` 成 WJ；之后逐条 `WJ.transfer`。
- 调用：

```solidity
execute(batchId, maxEntries)   // maxEntries 1..200
```

- 每次处理 `[nextIndex, nextIndex+maxEntries)`，逐条成功记 `Payment`、失败记 `PaymentFailed` 并跳过（不中断），末尾 emit `Progress`。
- 分片建议每片 `maxEntries = 200`（上限）；片之间等前一片确认，依据 `nextIndex` 判断进度，重复调用不会重放。
- 最后一片处理完 `nextIndex == count`：状态 `Executed`，emit `Executed(paidCount, paidAmount, failedCount, failedAmount)`。
  - 若无失败：合约要求 J/WJ 余额全部为 0，并释放 `activeBatchId=0`。
  - 若有失败：失败金额留在合约，`activeBatchId` 保持，等待 owner `sweep` 后才能开下期。
- ⚠️ 执行开始后（`nextIndex > 0`）禁止 `unseal` / `cancel`；务必确认名单与金额后再开第一片。

**执行前检查单**

- [ ] `isExecutable(batchId) == true`（Sealed + funded + 延时已满）
- [ ] 已确认本期 `dataHash`、名单、总额；第一片一旦执行不可回滚
- [ ] `maxEntries` 在 1..200 内；多签包装的 calldata 已用工具页解码复核
- [ ] 预留足够 gas；记录每片 tx hash 与 `Progress` 事件

---

## 6. 阶段⑤ 对账

1. **批次总账**：`getBatchBasic(batchId)` 取 `count / total / paidCount / paidAmount / failedCount / failedAmount / nextIndex / state`。
2. **恒等式核对**：
   - `paidCount + failedCount == count`（执行完成后）
   - `paidAmount + failedAmount == total`
   - `nextIndex == count`、`state == Executed`
3. **逐条核对**：按 `Payment` 与 `PaymentFailed` 事件导出 `(index,to,amount)`，与发布名单逐条比对；`Payment` 条数/金额应等于 `paidCount/paidAmount`，失败列表单独留档。
4. **链上余额核对**：随机抽取若干 `Payment` 收款地址，查 WJ `balanceOf` 变化（或转账记录）；确认 WJ 合约内本合约余额为 0（无失败时）。
5. **失败地址处理**：`PaymentFailed` 列表 + `failedAmount` 留档；owner `sweep(batchId)` 回收余额（事件 `Swept`），下一期以补发名单重新走流程（需重新录入/确认，不自动重试；该路径已由测试「失败地址补发」覆盖）。
6. **归档**：本期 `batchId`、`dataHash`、`dataUri`、publish/seal/fund/execute/sweep 各 tx hash、对账表、失败清单。

---

## 7. 异常路径（owner 出口）

| 场景 | 动作 | 条件 | 效果 / 注意 |
|---|---|---|---|
| 发布后发现名单错，尚未封存 | `unpublish(batchId)`（录入人） | Confirming，活跃批次 | 回 Draft；清空全部确认，可改后重发 |
| 已封存但发现错，尚未执行 | `unseal(batchId)` | Sealed 且 `nextIndex=0` | 回 Draft；清空确认；已收 J/WJ 原路退回 owner；需重新发布/确认/封存 |
| 长期不达阈值 | `forceSeal(batchId, reason)` | Confirming 且发布满 `forceSealDelay` | 强制 Sealed（记录确认比例与原因）；仍需等 `sealDelay` |
| 整期作废（未执行） | `cancel(batchId)` | Confirming/Sealed 且未开始执行 | 终态 Cancelled；已收资金退回 owner |
| 执行后有失败余额 | `sweep(batchId)` | Executed 且 `activeBatchId==batchId` | 回收 J/WJ 到 owner；释放 activeBatch |
| 封存后长期没人执行 | `sweep(batchId)` | Sealed 且超过 `sealDelay + 30d` | 置 Cancelled 并回收余额 |
| 达阈值未自动封存 | `trySeal(batchId)`（任何人） | Confirming 且双阈值已满足 | 立即 Sealed |

> 一旦开始执行（`nextIndex > 0`），只能继续 `execute` 到结束再 `sweep`，不能 unseal/cancel。

---

## 8. 常见 revert 对照

| 报错 | 原因 |
|---|---|
| `not recorder` / `not batch recorder` | 调用者不在录入人名单 / 不是本期建期人 |
| `active batch exists` | 上一期未收尾（含失败未 sweep），先处理 |
| `J not zero` / `WJ not zero` | 合约有残留余额；先 sweep/清理 |
| `not draft` | 当前阶段不允许该操作（已发布/已封存） |
| `empty batch` | publish 时无明细 |
| `duplicate recipient` / `recipient zero` / `recipient is contract` | 录入校验失败 |
| `amount != total` / `not sealed` | 转入金额不等于当期总额 / 尚未封存 |
| `contract not empty` | 转入前合约已有 J 余额 |
| `already funded` | 本期已转入过 |
| `not confirming` | 当前状态不是确认中（可能已自动 Sealed） |
| `not recipient` / `already confirmed` / `not confirmed` | 确认相关的前置条件不满足 |
| `seal delay` | 封存后 72h 未满 |
| `not funded` | 尚未转入资金 |
| `insufficient balance` | WJ 余额不足（正常流程不应出现，需排查） |
| `bad maxEntries` | 超过 200 或为 0 |
| `execution started` | 已开始执行，禁止 unseal/cancel |
| `not sweepable` | 没失败余额且未超时 |

---

## 9. 本地演练（可选，无需外部网络）

```bash
cd projects/core-powh-airdrop
npm install
node scripts/compile.js
node test/airdrop.test.js           # 19 项合约测试，含全流程与异常路径
node scripts/verify_calldata_tool.js  # 9 项工具页自检
```

测试网完整试跑（M2 待办）另行记录：部署参数、100+ 地址、分片、失败路径、gas 实测。

---

## 10. 待确认项（未定稿，主网前必须关闭）

- [ ] `dataHash` 规范是否按 `docs/calldata-tool.md` 口径定稿（`v,chainId,contract,batchId,entries` 紧凑 JSON）—— 待教链确认
- [ ] 初始名单：试点期录入人/确认人、多签人快照 —— 待教链确认
- [ ] 本期阈值是否就用 20%/50%、`sealDelay` 72h、`forceSealDelay` 7d
- [ ] 确认期的通知渠道与目标参与率（决定 forceSeal 兜底触发时点）
- [ ] 失败地址补发是否沿用「下一期重新录入」流程（流程已测试覆盖）并保留失败清单模板

---

_初稿：2026-12-23（小新）· 基于 v2.0.0 合约与 18 项测试校验流程_
