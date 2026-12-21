# calldata 工具页（纯前端）

> 对应 M1 交付项：「配套 calldata 构建/复核工具页（纯前端 JS）」。
> 文件：`tools/calldata-tool.html` + `tools/calldata-core.js` + `tools/calldata-ui.js`

## 用途

多签签名前，把「要签的到底是什么」摊开给人看：

1. 读批次数据（JSON）→ 校验（零地址、重复、金额、本合约地址）→ 算 `dataHash`
2. 生成整期步骤 calldata：`openBatch` / `appendEntries`（按片）/ `publish` / 转入 J / `confirm` / `execute` / owner 异常出口
3. 解码任意 calldata，逐字段还原，并与批次数据逐条对照（条数/地址/金额/dataHash）
4. 可选：连 RPC 读 `getBatchBasic` / `getBatchUri` / `getEntries`，与本地批次对照

**不做**：不连钱包、不签名、不广播、不上传。私钥/助记词不经过本页。

## 打开方式

```bash
# 直接双击/用浏览器打开即可（file:// 可用，脚本均为相对路径）
xdg-open tools/calldata-tool.html
```

需要 ethers v6：页面默认从 jsdelivr CDN 加载 `ethers@6.13.4`。**离线环境**：
把 `node_modules/ethers/dist/ethers.umd.min.js` 拷到本目录，把 html 末尾的 script src 改成
`./ethers.umd.min.js` 即可（其余逻辑全部本地）。

## 数据规范（dataHash 的输入）

`publish` 写入的 `dataHash` 定义为 **规范 JSON 字符串的 keccak256**：

```json
{"v":1,"chainId":1,"contract":"0x…","batchId":7,"entries":[["0x…","1000000000000000000"],…]}
```

- 字段顺序固定：`v, chainId, contract, batchId, entries`，无任何空白（`JSON.stringify` 紧凑输出）
- 地址一律小写；金额为 **wei 的十进制字符串**（1 J = 1e18）
- `entries` 顺序即链上 `appendEntries` 的录入顺序，不排序、不去重
- 绑定 `chainId` + `contract` + `batchId`，避免跨链/跨部署/跨期复用同一份明细 hash

工具页「校验并计算 dataHash」即按此规则算；`scripts/verify_calldata_tool.js` 有断言固定该行为。
改动规范 = 改 hash，属于合约外约定，需在录入前冻结口径。

> ⚠️ 该规范目前是**工具页侧约定**（合约只存 bytes32，不校验内容）。是否按此口径定稿，待教链确认。

## 典型流程（录入人 / 多签）

| 步骤 | 操作 | 页面动作 |
|---|---|---|
| 1 | `openBatch()` 建期，拿到 `batchId` | 勾「含 openBatch」→ 生成 → 复制 data 去签 |
| 2 | 准备明细 JSON（`entries`），填 chainId/contract/batchId/uri | 校验 → 通过后看 dataHash |
| 3 | 分批 `appendEntries` | 自动按 chunkSize（默认 50，≤200）切片，逐片生成 |
| 4 | `publish(batchId, dataHash, dataUri)` | 生成 publish calldata（hash 即上一步） |
| 5 | 接收人 `confirm`，达双阈值自动 Sealed | 「只生成 confirm / execute」 |
| 6 | Sealed 后转入等额 J | 生成的 transferIn（`data=0x`，`value=total` 精确相等） |
| 7 | `sealDelay` 期满后分片 `execute` | 「只生成 confirm / execute」，`maxEntries` ≤200 |
| 8 | 对账 / 异常 | 第 4 节读链上状态；owner 出口见 `buildOwnerTx` |

每一步生成后，把 data 粘到第 3 节「解码复核」，与批次 JSON 对照显示「一致 ✅」再交多签。

## 自检

```bash
node scripts/verify_calldata_tool.js     # 9 项：规范化/hash 敏感性/校验/分片/编解码/篡改检出/ABI 一致
```

合约改动后：

```bash
node scripts/compile.js && node scripts/sync_abi.js   # 同步 ABI 进 calldata-core.js
```

## 已知边界

- 金额只接受 wei 整数字符串（不接受 `1.5 J`）；换算请在表格侧完成，避免浮点误差
- 不生成 EIP-712 签名 / 批量代提交（合约暂未做）
- 读链上状态依赖 RPC 可用；ABI 漂移由 `verify_calldata_tool.js` 的最后一项断言兜底
- 多签合约自身的 `submit/confirm` 包装 calldata 不在本页范围（按各多签前端走）
