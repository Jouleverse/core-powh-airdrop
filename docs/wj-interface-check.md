# WJ 接口核对（2026-12-21）

- 合约地址：`0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD`
- 源码：<https://github.com/Jouleverse/WJOULE/blob/main/contracts/WJ.sol>（solc 0.8.0）
- 链上字节码：约 8,633 bytes，RPC 可正常读取（`rpc.jnsdao.com:8503`）

## 结论（源码级）

| 项目 | 结论 |
|---|---|
| `deposit()` | payable，`balanceOf[msg.sender] += msg.value`，**1:1 铸造，无手续费** |
| `withdraw(value)` / `withdrawTo(to, value)` | 销毁调用方等额 WJ，用 `call` 转出等额 J，**无手续费**；失败则 revert |
| 合约调用是否受限 | **无限制**：`deposit`/`withdrawTo`/`transfer` 均为外部可调，无白名单/黑名单 |
| `transfer(to, value)` | 标准 ERC-20 记账并返回 `true`；**特例：`to == address(0)` 或 `to == WJ 合约自身` 会转为 withdraw 并把 J 退给调用方** |
| `receive()` | 直接向 WJ 转 J 等价于 `deposit()`（同样记账给发送方） |

## 对本合约的影响

1. 我们使用 `WJ.deposit{value: balance}()`、`WJ.transfer(to, amount)`、`WJ.withdrawTo(payable(owner), wjBal)`，与真实 WJ 接口完全一致，**无需修改接口**。
2. 真实 WJ **不存在因收款方拒收而导致 transfer 失败的路径**（transfer 只改余额，不调收款方）。因此 `PaymentFailed` 在真实 WJ 下主要是防御性路径；MockWJ 的 blocklist 仅用于覆盖该分支。
3. 已发现并修复一个边界：如果录入明细的收款地址是 **WJ 合约**（`transfer` 会触发解包退回本合约）或**本发放合约自身**（WJ 只是记在本合约账上），`Payment` 会标记成功但资金未到账，最终余额校验会 revert。现已在 `appendEntries` 中拒绝这两个地址（`"recipient is contract"`），并补充测试。
4. 仍需真正发交易验证的项：真实 WJ 的 `deposit`/`withdrawTo` 在本合约 `try/catch` 下的 gas 与行为；留待测试网试跑（M2）完成。当前为**源码核对 + 本地 Mock 测试**。

## 附：与 `IWJToken` 的差异

真实 WJ 还有 `depositTo`、`withdrawFrom`、`depositToAndCall`、`approveAndCall`、`permit`、`flashLoan` 等，本合约用不到，保持最小接口即可。
