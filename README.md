# Core PoWh 激励发放合约（CorePoWHAirdrop v2）

对应 JIPS#16（2026-12-21 设计变更：接收人确认 · 自动封存 · owner 仅异常介入）。

- 合约：`contracts/CorePoWHAirdrop.sol`（Solidity ^0.8.20，目标 EVM = paris，非升级/一过性合约）
- 测试：`test/airdrop.test.js`（ganache + ethers v6，18 个用例全绿）
- 编译器：`scripts/compile.js`（solc 0.8.20，`evmVersion: paris`，因 J 链节点基于 geth 1.10.25，不支持 PUSH0）

```bash
npm install
node scripts/compile.js
node test/airdrop.test.js
node scripts/verify_calldata_tool.js   # calldata 工具页自检（9 项）
```

## 配套工具

- `tools/calldata-tool.html` — 纯前端 calldata 构建/解码复核工具（读批次数据 → 生成 append/publish/转入/execute → 解码对照）。用法与数据规范见 `docs/calldata-tool.md`
- `scripts/sync_abi.js` — 合约改动后把 ABI 同步进工具页（防漂移）
- `docs/wj-interface-check.md` — WJ 接口源码核对记录
- `docs/operations-manual.md` — 操作手册初稿（录入→确认→冻结→72h→转入→分片执行→对账，含异常路径与 revert 对照）

## 角色与分工

| 角色 | 权限 |
|---|---|
| 录入人 | `openBatch` / `appendEntries` / `clearEntries` / `publish` / `unpublish`；只能动 Draft 数据 |
| 接收地址 | `confirm` / `revokeConfirmation`：确认自己的地址与金额 |
| 任何人 | `execute`（Sealed 且延时满、已足额转入后）；`trySeal`（达阈值时） |
| owner（创世多签合约） | 角色与参数配置；异常出口：`unseal` / `forceSeal` / `cancel` / `sweep` |

常规流程 owner 不介入：录入人 publish → 接收人 confirm 达阈值自动 seal → 等 sealDelay → 任何人 execute。
（唯一保留的 owner 侧常规动作为向合约转入当期 J，数资分离所需。）

## 状态机（按 batchId 独立存储，单实例多期串行）

```
Draft --publish(录入人)--> Confirming --confirm 达双阈值 / trySeal()--> Sealed
  ^                           |                                    |
  |--unpublish(录入人)--------|                                    |
  |--unseal(owner，首次 execute 前)-------------------------------|
Confirming --forceSeal(owner，发布满 forceSealDelay 后)--> Sealed
Sealed --(sealedAt + sealDelay 期满且 funded) execute(任何人)--> Executed
Confirming / Sealed --cancel(owner，首次 execute 前)--> Cancelled
```

### 确认与阈值

- 接收人只能确认自己的条目；`confirm` 记录确认地址数与确认金额。
- 双阈值 **AND**：`确认地址数 / 总地址数 >= addrThresholdBps` 且 `确认金额 / 总额 >= amountThresholdBps`。
- 默认：`addrThresholdBps = 2000`（20%，试行 2/8 法则）、`amountThresholdBps = 5000`（50%）。
- 阈值与延时参数由 owner 调整，**publish 时快照到批次**，改动只影响之后发布的批次。
- 确认在 Sealed 前可 `revokeConfirmation`；unpublish / unseal 会清空全部确认（epoch 机制）。
- 达到阈值在 `confirm()` 同一笔交易内自动 seal；另提供 permissionless `trySeal()`。

### 延时与资金

- `sealDelay` 默认 72h（owner 可调，按批次快照）：Sealed → 可 execute 的延时。
- `forceSealDelay` 默认 7 天：publish 满该期限仍未达阈值，owner 可 `forceSeal`；forceSeal 后同样走 `sealDelay`。
- 资金入口 `receive()`：仅 Sealed 阶段、转入前余额为 0、金额严格等于当期 total 才接收（转入前余额必须为 0 天然串行）。
- 首次 `execute` 将合约内 J 整体包成 WJ；随后逐条 `WJ.transfer`，失败 try/catch 跳过并 emit `PaymentFailed`，余额留 owner sweep。
- 分片 `execute(batchId, maxEntries)`，`maxEntries <= 200`，按 `nextIndex` 推进、天然防重放。
- 全部处理完且无失败：要求 J/WJ 余额清零；有失败：余额留待 `sweep`。

### owner 异常出口

- `unseal(batchId)`：Sealed 后、首次 execute 前，撤销封存退回 `Draft`；清空全部确认；若已收到转入的 J/WJ，原路退回 owner；录入人可修订后重新 publish。
- `forceSeal(batchId, reason)`：publish 满 `forceSealDelay` 仍达不到阈值时强制封存；记录当时确认比例并 emit 原因。
- `cancel(batchId)`：Confirming/Sealed 且尚未开始执行时可取消；已转入资金退回 owner。
- `sweep(batchId)`：回收失败地址遗留余额，或封存后超过 `sealDelay + 30d` 未执行的资金。
- execute 一旦开始（nextIndex > 0），禁止 unseal / cancel。

### 修订路径

- Sealed 前录错：录入人自行 `unpublish` → 退回 Draft 修改 → 重新 publish。
- Sealed 后要改：owner `unseal` → 退回 Draft → 录入人修改 → 重新 publish/确认/封存。
- 发布后数据不可变；不清空的话旧确认记录通过 epoch 失效，需重新确认。

## 已知边界

- 合约地址 / 丢私钥地址无法确认，靠 owner `forceSeal` 兜底。
- 暂未做 EIP-712 批量签名代提交；先直接 tx confirm，试跑看参与率再定。
