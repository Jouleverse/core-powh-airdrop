// CorePoWHAirdrop v2 测试套件（接收人确认 · 自动封存 · unseal/forceSeal · 数资分离）
// 覆盖：角色/参数 / 录入 / publish / unpublish / confirm+双阈值自动seal / 资金入口 /
//       seal延时 / 分片执行 / 失败地址 / forceSeal / unseal / cancel / sweep / 跨期串行 / 参数快照
const assert = require("assert");
const ganache = require("ganache");
const { ethers } = require("ethers");
const { compile } = require("../scripts/compile");

const A = compile();
const abi = (n) => A[n].abi;
const bytecode = (n) => A[n].bytecode;

const DAY = 86400;
const HOUR = 3600;

const S_DRAFT = 0n;
const S_CONFIRMING = 1n;
const S_SEALED = 2n;
const S_CANCELLED = 3n;
const S_EXECUTED = 4n;

let provider, multisig, wj, airdrop;
let owner, recorder, recorder2, alice, bob, carol, dave, rando, erin;
let signerByAddr;

const addr = async (s) => (await s.getAddress());
const exec = async (sig, args, opts = {}) => {
  const data = airdrop.interface.encodeFunctionData(sig, args);
  return multisig.exec(await airdrop.getAddress(), data, opts);
};
const increase = async (secs) => {
  // ganache 的 eth_estimateGas 用的是父区块时间戳，多 mine 一块让边界判定稳定
  await provider.send("evm_increaseTime", [secs]);
  await provider.send("evm_mine", []);
  await provider.send("evm_mine", []);
};
const jbal = async (a) => BigInt(await provider.send("eth_getBalance", [a, "latest"]));
const bal = async () => ({
  j: await jbal(await airdrop.getAddress()),
  wj: await wj.balanceOf(await airdrop.getAddress()),
});
const stateOf = async (id) => (await airdrop.getBatchBasic(id)).state;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

async function setup() {
  const conn = ganache.provider({
    logging: { quiet: true },
    wallet: { totalAccounts: 12 },
    miner: { defaultGasPrice: 1 },
  });
  provider = new ethers.BrowserProvider(conn);
  provider.pollingInterval = 50;
  owner = await provider.getSigner(0);
  recorder = await provider.getSigner(1);
  recorder2 = await provider.getSigner(2);
  alice = await provider.getSigner(3);
  bob = await provider.getSigner(4);
  carol = await provider.getSigner(5);
  dave = await provider.getSigner(6);
  rando = await provider.getSigner(7);
  erin = await provider.getSigner(8);

  signerByAddr = new Map();
  for (const s of [alice, bob, carol, dave, rando, erin, recorder, recorder2, owner]) {
    signerByAddr.set((await addr(s)).toLowerCase(), s);
  }
}

async function deploy(recordersList = null) {
  multisig = await new ethers.ContractFactory(abi("MockMultisig"), bytecode("MockMultisig"), owner).deploy();
  await multisig.waitForDeployment();
  wj = await new ethers.ContractFactory(abi("MockWJ"), bytecode("MockWJ"), owner).deploy();
  await wj.waitForDeployment();
  airdrop = await new ethers.ContractFactory(abi("CorePoWHAirdrop"), bytecode("CorePoWHAirdrop"), owner).deploy(
    await multisig.getAddress(),
    await wj.getAddress(),
    recordersList || [await addr(recorder)]
  );
  await airdrop.waitForDeployment();
}

async function newBatch(entries, from = recorder) {
  await (await airdrop.connect(from).openBatch()).wait();
  const id = await airdrop.nextBatchId();
  await (await airdrop
    .connect(from)
    .appendEntries(id, entries.map((e) => e[0]), entries.map((e) => e[1]))).wait();
  return id;
}

async function publishBatch(id, uri = "https://github.com/Jouleverse/workspace/blob/main/data/x.mediawiki") {
  const hash = ethers.keccak256(ethers.toUtf8Bytes(uri));
  await (await airdrop.connect(recorder).publish(id, hash, uri)).wait();
  return hash;
}

async function publishedBatch(entries, uri) {
  const id = await newBatch(entries);
  const hash = await publishBatch(id, uri);
  return { id, hash };
}

// 按明细顺序让可用的接收人确认，直到自动封存
async function sealedBatch(entries, uri) {
  const { id } = await publishedBatch(entries, uri);
  for (const [to] of entries) {
    if ((await stateOf(id)) === S_SEALED) break;
    const s = signerByAddr.get(to.toLowerCase());
    if (!s) continue;
    await (await airdrop.connect(s).confirm(id)).wait();
  }
  assert.equal(await stateOf(id), S_SEALED, "sealedBatch: threshold not reached");
  return id;
}

async function fund(id) {
  const v = await airdrop.getBatchBasic(id);
  await (await owner.sendTransaction({ to: await airdrop.getAddress(), value: v.total })).wait();
}

const revertText = (e) => {
  const err = (e.info && e.info.error) || {};
  const inner = (err.data && typeof err.data === "object" && err.data.reason) || null;
  return [inner, err.message, err.data && typeof err.data === "string" ? err.data : null, e.reason, e.shortMessage, e.message]
    .filter(Boolean)
    .join(" | ");
};

const expectRevert = async (p, msg) => {
  try {
    const r = await p;
    if (r && r.wait) await r.wait();
  } catch (e) {
    const text = revertText(e);
    if (msg && !text.includes(msg)) {
      // ganache 某些路径（eth_sendTransaction 直接 revert）不回传 reason，只确认「确实 revert」
      const isReverted = !!e.receipt || text.includes("transaction execution reverted");
      assert(isReverted, `expected revert "${msg}", got: ${text.slice(0, 200)}`);
    }
    return;
  }
  assert.fail(`expected revert${msg ? " (" + msg + ")" : ""}, but succeeded`);
};

// ---------------------------------------------------------------------------

test("构造与默认参数：owner=多签，默认阈值 20%/50%，seal 72h / forceSeal 7d", async () => {
  await deploy();
  assert.equal(await airdrop.owner(), await multisig.getAddress());
  assert.ok(await airdrop.isRecorder(await addr(recorder)));
  assert.equal(await airdrop.VERSION(), "2.0.0");
  assert.equal(await airdrop.addrThresholdBps(), 2000n);
  assert.equal(await airdrop.amountThresholdBps(), 5000n);
  assert.equal(await airdrop.sealDelay(), 72n * 3600n);
  assert.equal(await airdrop.forceSealDelay(), 7n * 86400n);
});

test("角色与参数管理：仅 owner 可改，非法参数被拒", async () => {
  await deploy();
  await expectRevert(airdrop.connect(rando).addRecorder(await addr(recorder2)), "not owner");
  await expectRevert(airdrop.connect(rando).setConfirmThresholds(3000, 6000), "not owner");
  await expectRevert(airdrop.connect(rando).setDelays(3600, DAY), "not owner");

  await (await exec("addRecorder", [await addr(recorder2)])).wait();
  assert.ok(await airdrop.isRecorder(await addr(recorder2)));
  await (await exec("removeRecorder", [await addr(recorder2)])).wait();
  assert.ok(!(await airdrop.isRecorder(await addr(recorder2))));

  await expectRevert(exec("setConfirmThresholds", [0, 5000]), "bad addr bps");
  await expectRevert(exec("setConfirmThresholds", [2000, 10001]), "bad amount bps");
  await (await exec("setConfirmThresholds", [3000, 6000])).wait();
  assert.equal(await airdrop.addrThresholdBps(), 3000n);
  assert.equal(await airdrop.amountThresholdBps(), 6000n);

  await expectRevert(exec("setDelays", [0, DAY]), "bad seal delay");
  await expectRevert(exec("setDelays", [HOUR, 0]), "bad force seal delay");
  await (await exec("setDelays", [HOUR, 2 * DAY])).wait();
  assert.equal(await airdrop.sealDelay(), BigInt(HOUR));
  assert.equal(await airdrop.forceSealDelay(), BigInt(2 * DAY));
});

test("录入与发布：校验、发布后不可改、仅录入人可发布", async () => {
  await deploy();
  await expectRevert(airdrop.connect(rando).openBatch(), "not recorder");
  await (await airdrop.connect(recorder).openBatch()).wait();
  const id = await airdrop.nextBatchId();
  assert.equal(id, 1n);

  await expectRevert(
    airdrop.connect(recorder2).appendEntries(id, [await addr(alice)], [100]),
    "not batch recorder"
  );
  await (await airdrop.connect(recorder).appendEntries(
    id,
    [await addr(alice), await addr(bob)],
    [100, 250]
  )).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.total, 350n);
  assert.equal(v.count, 2n);

  // 重复地址 / 零金额 / 零地址 / 合约地址 / 超批量
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [await addr(alice)], [1]), "duplicate recipient");
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [await addr(carol)], [0]), "amount zero");
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [ethers.ZeroAddress], [1]), "recipient zero");
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [await wj.getAddress()], [1]), "recipient is contract");
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [await airdrop.getAddress()], [1]), "recipient is contract");
  const ca = await addr(carol);
  const many = Array.from({ length: 201 }, () => ca);
  await expectRevert(airdrop.connect(recorder).appendEntries(id, many, many.map(() => 1)), "bad batch size");

  // 空批次不能发布
  await (await airdrop.connect(recorder).openBatch()).wait();
  const emptyId = await airdrop.nextBatchId();
  await expectRevert(airdrop.connect(recorder).publish(emptyId, ethers.ZeroHash, "u"), "empty batch");

  // 非本期录入人不能发布
  await expectRevert(airdrop.connect(recorder2).publish(id, ethers.ZeroHash, "u"), "not batch recorder");

  const hash = await publishBatch(id);
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_CONFIRMING);
  assert.equal(v.dataHash, hash);
  assert.equal(await airdrop.getBatchUri(id), "https://github.com/Jouleverse/workspace/blob/main/data/x.mediawiki");
  assert.ok(v.publishedAt > 0n);
  assert.equal(await airdrop.activeBatchId(), id);
  assert.equal(v.addrThresholdBps, 2000n);
  assert.equal(v.amountThresholdBps, 5000n);

  // 发布后不可再录入
  await expectRevert(airdrop.connect(recorder).appendEntries(id, [await addr(carol)], [1]), "not draft");
  await expectRevert(airdrop.connect(recorder).clearEntries(id), "not draft");

  // 新开批次被活跃批次挡住
  await expectRevert(airdrop.connect(recorder2).openBatch(), "not recorder");
  await (await exec("addRecorder", [await addr(recorder2)])).wait();
  // ganache 的 estimateGas 用父块状态：刚改完权限需显式 gasLimit 绕过估算
  await expectRevert(
    airdrop.connect(recorder2).openBatch({ gasLimit: 500000 }),
    "active batch exists"
  );
});

test("确认：仅接收人可确认，不可重复，可撤销；达双阈值自动 seal", async () => {
  await deploy();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 100],
  ];
  const { id } = await publishedBatch(entries);

  // 非接收人不能确认
  await expectRevert(airdrop.connect(erin).confirm(id), "not recipient");
  // 第一条确认：20% 地址、20% 金额，不达 50% 金额阈值
  await (await airdrop.connect(alice).confirm(id)).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_CONFIRMING);
  assert.equal(v.confirmedAddrCount, 1n);
  assert.equal(v.confirmedAmount, 100n);
  assert.ok(await airdrop.hasConfirmed(id, await addr(alice)));
  let e = await airdrop.getEntryOf(id, await addr(alice));
  assert.equal(e.exists, true);
  assert.equal(e.amount, 100n);
  assert.equal(e.confirmed, true);

  // 重复确认被拒
  await expectRevert(airdrop.connect(alice).confirm(id), "already confirmed");

  // 撤销后计数回落，可再次确认
  await (await airdrop.connect(alice).revokeConfirmation(id)).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.confirmedAddrCount, 0n);
  assert.equal(v.confirmedAmount, 0n);
  assert.ok(!(await airdrop.hasConfirmed(id, await addr(alice))));
  await expectRevert(airdrop.connect(alice).revokeConfirmation(id), "not confirmed");
  await (await airdrop.connect(alice).confirm(id)).wait();

  // 确认第 2 条：40% 地址、40% 金额，仍未封存
  await (await airdrop.connect(bob).confirm(id)).wait();
  assert.equal(await stateOf(id), S_CONFIRMING);
  // 第 3 条：60% 地址、60% 金额 → 自动封存
  await (await airdrop.connect(carol).confirm(id)).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_SEALED);
  assert.equal(v.forcedSeal, false);
  assert.ok(v.sealedAt > 0n);
  assert.equal(v.confirmedAddrCount, 3n);
  assert.equal(v.confirmedAmount, 300n);

  // 封存后确认/撤销均不可
  await expectRevert(airdrop.connect(dave).confirm(id), "not confirming");
  await expectRevert(airdrop.connect(alice).revokeConfirmation(id), "not confirming");
  // trySeal 重复触发被拒
  await expectRevert(airdrop.connect(rando).trySeal(id), "not confirming");
});

test("双阈值：金额比例不足时，地址比例再高也不封存", async () => {
  await deploy();
  // total = 1000；前 4 个小户合计 400（40% 金额），地址占 80%
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 600],
  ];
  const { id } = await publishedBatch(entries);
  for (const s of [alice, bob, carol, dave]) {
    await (await airdrop.connect(s).confirm(id)).wait();
  }
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_CONFIRMING);
  assert.equal(v.confirmedAddrCount, 4n);
  assert.equal(v.confirmedAmount, 400n);

  // 大户确认：金额达 50%，同一 tx 自动封存
  await (await airdrop.connect(rando).confirm(id)).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_SEALED);
  assert.equal(v.confirmedAmount, 1000n);
});

test("双阈值：地址比例不足时，金额比例再高也不封存（阈值可调）", async () => {
  await deploy();
  // 把地址阈值调到 40%，金额阈值 20%
  await (await exec("setConfirmThresholds", [4000, 2000])).wait();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 100],
  ];
  const { id } = await publishedBatch(entries);
  await (await airdrop.connect(alice).confirm(id)).wait();
  // 20% 地址 < 40%，20% 金额已达标 → 不封存
  assert.equal(await stateOf(id), S_CONFIRMING);
  await (await airdrop.connect(bob).confirm(id)).wait();
  // 40% 地址 + 40% 金额 → 封存
  assert.equal(await stateOf(id), S_SEALED);
});

test("参数快照：owner 改阈值/延时只影响之后 publish 的批次", async () => {
  await deploy();
  await (await exec("setConfirmThresholds", [4000, 3000])).wait();
  await (await exec("setDelays", [HOUR, 2 * DAY])).wait();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 100],
  ];
  const { id: id1 } = await publishedBatch(entries);
  let v = await airdrop.getBatchBasic(id1);
  assert.equal(v.addrThresholdBps, 4000n);
  assert.equal(v.amountThresholdBps, 3000n);
  assert.equal(v.sealDelay, BigInt(HOUR));
  assert.equal(v.forceSealDelay, BigInt(2 * DAY));

  await (await exec("setConfirmThresholds", [2000, 5000])).wait();
  await (await exec("setDelays", [2 * HOUR, 3 * DAY])).wait();

  // 旧批次快照不变
  v = await airdrop.getBatchBasic(id1);
  assert.equal(v.addrThresholdBps, 4000n);
  assert.equal(v.amountThresholdBps, 3000n);
  assert.equal(v.sealDelay, BigInt(HOUR));
  assert.equal(v.forceSealDelay, BigInt(2 * DAY));

  // 撤回发布后另开新批次，使用新参数
  await (await airdrop.connect(recorder).unpublish(id1)).wait();
  const { id: id2 } = await publishedBatch(entries);
  v = await airdrop.getBatchBasic(id2);
  assert.equal(v.addrThresholdBps, 2000n);
  assert.equal(v.amountThresholdBps, 5000n);
  assert.equal(v.sealDelay, BigInt(2 * HOUR));
  assert.equal(v.forceSealDelay, BigInt(3 * DAY));
});

test("unpublish：封存前录入人可撤回发布并清空确认，重发后需重新确认", async () => {
  await deploy();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 100],
  ];
  const { id } = await publishedBatch(entries);
  await (await airdrop.connect(alice).confirm(id)).wait();
  assert.equal((await airdrop.getBatchBasic(id)).confirmedAddrCount, 1n);

  await expectRevert(airdrop.connect(rando).unpublish(id), "not batch recorder");
  await (await airdrop.connect(recorder).unpublish(id)).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_DRAFT);
  assert.equal(v.confirmedAddrCount, 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);
  assert.ok(!(await airdrop.hasConfirmed(id, await addr(alice))));

  // 可继续修订后重新发布
  await (await airdrop.connect(recorder).appendEntries(id, [await addr(erin)], [50])).wait();
  await publishBatch(id, "https://example.com/v2");
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_CONFIRMING);
  assert.equal(v.count, 6n);
  assert.equal(v.confirmedAddrCount, 0n);

  // 旧确认失效，alice 需重新确认
  await expectRevert(airdrop.connect(alice).revokeConfirmation(id), "not confirmed");
  await (await airdrop.connect(alice).confirm(id)).wait();
  assert.ok(await airdrop.hasConfirmed(id, await addr(alice)));
});

test("资金入口：仅 Sealed、金额等于 total、余额必须为 0", async () => {
  await deploy();
  const entries = [[await addr(alice), 1000], [await addr(bob), 250]];
  const { id } = await publishedBatch(entries);
  const target = await airdrop.getAddress();
  // Confirming 阶段拒收
  await expectRevert(owner.sendTransaction({ to: target, value: 1250 }), "not sealed");

  await (await airdrop.connect(alice).confirm(id)).wait(); // 1000/1250=80%，自动封存
  assert.equal(await stateOf(id), S_SEALED);

  await expectRevert(owner.sendTransaction({ to: target, value: 1249 }), "amount != total");
  await expectRevert(owner.sendTransaction({ to: target, value: 1251 }), "amount != total");
  await (await owner.sendTransaction({ to: target, value: 1250 })).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.ok(v.funded);
  assert.equal((await bal()).j, 1250n);

  // 重复转入被拒（余额先不等于 msg.value）
  await expectRevert(owner.sendTransaction({ to: target, value: 1 }), "contract not empty");
  await expectRevert(owner.sendTransaction({ to: target, value: 1250 }), "contract not empty");

  // 无活跃批次拒收
  await deploy();
  await expectRevert(owner.sendTransaction({ to: await airdrop.getAddress(), value: 1 }), "no active batch");
});

test("执行：seal 延时内不可执行，期满任何人可执行；先包 WJ 再逐条推送；清零后 Executed", async () => {
  await deploy();
  const id = await sealedBatch([
    [await addr(alice), 1000],
    [await addr(bob), 250],
    [await addr(carol), 500],
  ]);
  await fund(id);
  await expectRevert(airdrop.connect(rando).execute(id, 10), "seal delay");

  await increase(72 * HOUR - 10);
  await expectRevert(airdrop.connect(rando).execute(id, 10), "seal delay");
  await increase(11);

  await (await airdrop.connect(rando).execute(id, 10, { gasLimit: 3000000 })).wait();
  assert.equal(await wj.balanceOf(await addr(alice)), 1000n);
  assert.equal(await wj.balanceOf(await addr(bob)), 250n);
  assert.equal(await wj.balanceOf(await addr(carol)), 500n);
  const v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_EXECUTED);
  assert.equal(v.paidCount, 3n);
  assert.equal(v.paidAmount, 1750n);
  assert.equal(v.nextIndex, 3n);
  const b = await bal();
  assert.equal(b.j, 0n);
  assert.equal(b.wj, 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);
  await expectRevert(airdrop.connect(rando).execute(id, 1), "not sealed");
});

test("执行：分片执行（每片 2 条），记录进度且不重放", async () => {
  await deploy();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 200],
    [await addr(carol), 300],
    [await addr(dave), 400],
    [await addr(rando), 500],
  ];
  const id = await sealedBatch(entries);
  await fund(id);
  await increase(72 * HOUR + 1);

  await (await airdrop.connect(rando).execute(id, 2)).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.nextIndex, 2n);
  assert.equal(v.paidCount, 2n);
  assert.equal(v.state, S_SEALED);
  assert.equal(await wj.balanceOf(await addr(alice)), 100n);
  assert.equal(await wj.balanceOf(await addr(carol)), 0n);

  await expectRevert(airdrop.connect(rando).execute(id, 0), "bad maxEntries");
  await expectRevert(airdrop.connect(rando).execute(id, 201), "bad maxEntries");

  await (await airdrop.connect(rando).execute(id, 2)).wait();
  await (await airdrop.connect(rando).execute(id, 2)).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_EXECUTED);
  assert.equal(v.paidCount, 5n);
  assert.equal(await wj.balanceOf(await addr(rando)), 500n);
  await expectRevert(airdrop.connect(rando).execute(id, 1), "not sealed");
  assert.equal(await wj.balanceOf(await addr(alice)), 100n);
  assert.equal((await bal()).wj, 0n);
});

test("失败地址：跳过并 emit，余额留待 owner sweep，其他地址不受影响", async () => {
  await deploy();
  const id = await sealedBatch([
    [await addr(alice), 100],
    [await addr(bob), 200],
    [await addr(carol), 300],
  ]);
  await fund(id);
  await increase(72 * HOUR + 1);
  await (await wj.setBlocked(await addr(bob), true)).wait();

  const tx = await airdrop.connect(rando).execute(id, 10);
  const rc = await tx.wait();
  const failedEvents = rc.logs
    .map((l) => { try { return airdrop.interface.parseLog(l); } catch { return null; } })
    .filter((e) => e && e.name === "PaymentFailed");
  assert.equal(failedEvents.length, 1);
  assert.equal(failedEvents[0].args.to, await addr(bob));

  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_EXECUTED);
  assert.equal(v.paidCount, 2n);
  assert.equal(v.paidAmount, 400n);
  assert.equal(v.failedCount, 1n);
  assert.equal(v.failedAmount, 200n);
  assert.equal(await wj.balanceOf(await addr(alice)), 100n);
  assert.equal(await wj.balanceOf(await addr(carol)), 300n);
  assert.equal((await bal()).wj, 200n);
  assert.equal(await airdrop.activeBatchId(), id);

  await expectRevert(airdrop.connect(rando).sweep(id), "not owner");
  await expectRevert(airdrop.connect(recorder).openBatch(), "active batch exists");

  const before = await jbal(await multisig.getAddress());
  await (await exec("sweep", [id])).wait();
  const after = await jbal(await multisig.getAddress());
  assert.equal(after - before, 200n);
  assert.equal((await bal()).wj, 0n);
  assert.equal((await bal()).j, 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);

  await (await wj.setBlocked(await addr(bob), false)).wait();
  await expectRevert(airdrop.connect(rando).execute(id, 1), "not sealed");
});

test("失败地址补发：sweep 后下期重新录入同一地址并成功发放，原期记录保留", async () => {
  await deploy();
  const id1 = await sealedBatch([
    [await addr(alice), 100],
    [await addr(bob), 200],
    [await addr(carol), 300],
  ]);
  await fund(id1);
  await increase(72 * HOUR + 1);
  await (await wj.setBlocked(await addr(bob), true)).wait();
  await (await airdrop.connect(rando).execute(id1, 10)).wait();
  await (await exec("sweep", [id1])).wait();
  assert.equal(await wj.balanceOf(await addr(bob)), 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);

  // 解除故障后，下一期按补发名单重新录入（不自动重试，需重新 confirm）
  await (await wj.setBlocked(await addr(bob), false)).wait();
  const id2 = await sealedBatch([[await addr(bob), 200]]);
  assert.equal(id2, 2n);
  const v1 = await airdrop.getBatchBasic(id1);
  assert.equal(v1.total, 600n);
  assert.equal(v1.paidAmount, 400n);
  assert.equal(v1.failedAmount, 200n);
  const oldEntry = await airdrop.getEntryOf(id1, await addr(bob));
  assert.equal(oldEntry.exists, true);
  assert.equal(oldEntry.amount, 200n);

  await fund(id2);
  await increase(72 * HOUR + 1);
  await (await airdrop.connect(rando).execute(id2, 10)).wait();
  const v2 = await airdrop.getBatchBasic(id2);
  assert.equal(v2.state, S_EXECUTED);
  assert.equal(v2.paidCount, 1n);
  assert.equal(v2.paidAmount, 200n);
  assert.equal(v2.failedCount, 0n);
  assert.equal(await wj.balanceOf(await addr(bob)), 200n);
  assert.equal((await bal()).wj, 0n);
  assert.equal((await bal()).j, 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);
});

test("forceSeal：owner 需等 forceSealDelay；强制封存后仍走 sealDelay，不直接放行", async () => {
  await deploy();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 100],
    [await addr(carol), 100],
    [await addr(dave), 100],
    [await addr(rando), 100],
  ];
  const { id } = await publishedBatch(entries);
  await (await airdrop.connect(alice).confirm(id)).wait(); // 20% 地址 / 20% 金额，未达阈值
  assert.equal(await stateOf(id), S_CONFIRMING);

  await expectRevert(airdrop.connect(rando).forceSeal(id, "x"), "not owner");
  await expectRevert(exec("forceSeal", [id, "确认不足"]), "force seal too early");

  await increase(7 * DAY - 1);
  await expectRevert(exec("forceSeal", [id, "确认不足"]), "force seal too early");
  await increase(10);
  await (await exec("forceSeal", [id, "确认不足"], { gasLimit: 500000 })).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_SEALED);
  assert.equal(v.forcedSeal, true);
  assert.equal(v.confirmedAddrCount, 1n);
  assert.equal(v.confirmedAmount, 100n);
  assert.ok(v.sealedAt > 0n);

  await fund(id);
  await expectRevert(airdrop.connect(rando).execute(id, 10), "seal delay");
  await increase(72 * HOUR + 100);
  await (await airdrop.connect(rando).execute(id, 10, { gasLimit: 3000000 })).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_EXECUTED);
  assert.equal(v.paidCount, 5n);
  await expectRevert(exec("forceSeal", [id, "x"]), "not confirming");
});

test("unseal：owner 撤销封存退回 Draft、退款、清空确认，录入人可修订后重走流程", async () => {
  await deploy();
  const entries = [
    [await addr(alice), 100],
    [await addr(bob), 200],
    [await addr(carol), 300],
  ];
  const id = await sealedBatch(entries);
  await fund(id);
  assert.equal((await bal()).j, 600n);

  await expectRevert(airdrop.connect(rando).unseal(id), "not owner");
  const before = await jbal(await multisig.getAddress());
  await (await exec("unseal", [id])).wait();
  const after = await jbal(await multisig.getAddress());
  assert.equal(after - before, 600n);

  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_DRAFT);
  assert.equal(v.funded, false);
  assert.equal(v.sealedAt, 0n);
  assert.equal(v.confirmedAddrCount, 0n);
  assert.equal(v.confirmedAmount, 0n);
  assert.equal(await airdrop.activeBatchId(), 0n);
  assert.equal((await bal()).j, 0n);
  assert.ok(!(await airdrop.hasConfirmed(id, await addr(alice))));
  assert.equal(await airdrop.getBatchUri(id), "");

  // 录入人可修订
  await (await airdrop.connect(recorder).appendEntries(id, [await addr(dave)], [50])).wait();
  v = await airdrop.getBatchBasic(id);
  assert.equal(v.total, 650n);
  assert.equal(v.count, 4n);
  // 重发后旧确认无效，需重新确认；dave 也需确认
  await publishBatch(id, "https://example.com/revised");
  await expectRevert(airdrop.connect(alice).revokeConfirmation(id), "not confirmed");
  // 重新确认直到封存（4 条：alice100 16.7%，bob200 30.8%，carol300 46.2%，dave50 7.7%）
  // 按顺序确认 alice → bob → carol：累计 600/650=92% 金额、3/4=75% 地址 → 封存
  for (const s of [alice, bob, carol]) {
    if ((await stateOf(id)) === S_SEALED) break;
    await (await airdrop.connect(s).confirm(id)).wait();
  }
  assert.equal(await stateOf(id), S_SEALED);
  await fund(id);
  await increase(72 * HOUR + 1);
  await (await airdrop.connect(rando).execute(id, 10)).wait();
  assert.equal(await wj.balanceOf(await addr(dave)), 50n);
});

test("执行开始后禁止 unseal / cancel；unseal/cancel 非 owner 不可", async () => {
  await deploy();
  const id = await sealedBatch([
    [await addr(alice), 100],
    [await addr(bob), 200],
    [await addr(carol), 300],
  ]);
  await fund(id);
  await increase(72 * HOUR + 1);
  await (await airdrop.connect(rando).execute(id, 1)).wait();
  let v = await airdrop.getBatchBasic(id);
  assert.equal(v.nextIndex, 1n);
  assert.equal(v.state, S_SEALED);

  await expectRevert(airdrop.connect(rando).unseal(id), "not owner");
  await expectRevert(airdrop.connect(rando).cancel(id), "not owner");
  await expectRevert(exec("unseal", [id]), "execution started");
  await expectRevert(exec("cancel", [id]), "execution started");

  await (await airdrop.connect(rando).execute(id, 10)).wait();
  assert.equal(await stateOf(id), S_EXECUTED);
});

test("cancel：owner 可在 Confirming/Sealed（首次执行前）取消并退款，不受 72h 限制", async () => {
  await deploy();
  // Confirming 阶段取消
  const a = await publishedBatch([[await addr(alice), 111]]);
  await expectRevert(airdrop.connect(rando).cancel(a.id), "not owner");
  await (await exec("cancel", [a.id])).wait();
  assert.equal(await stateOf(a.id), S_CANCELLED);
  assert.equal(await airdrop.activeBatchId(), 0n);

  // Sealed + 已转入 + 已过延时，但尚未执行 → 仍可取消并退款
  const id = await sealedBatch([[await addr(alice), 777]]);
  await fund(id);
  await increase(100 * HOUR);
  const before = await jbal(await multisig.getAddress());
  await (await exec("cancel", [id])).wait();
  const after = await jbal(await multisig.getAddress());
  assert.equal(after - before, 777n);
  assert.equal(await stateOf(id), S_CANCELLED);
  assert.equal(await airdrop.activeBatchId(), 0n);
  assert.equal((await bal()).j, 0n);
  await expectRevert(airdrop.connect(rando).execute(id, 1), "not sealed");
});

test("超时：封存后超过 sealDelay + 30d 无人执行，owner 可 sweep 回收", async () => {
  await deploy();
  const id = await sealedBatch([[await addr(alice), 999]]);
  await fund(id);
  await increase(72 * HOUR + 30 * DAY - 100);
  await expectRevert(exec("sweep", [id]), "not sweepable");
  await increase(101);
  const before = await jbal(await multisig.getAddress());
  await (await exec("sweep", [id], { gasLimit: 500000 })).wait();
  const after = await jbal(await multisig.getAddress());
  assert.equal(after - before, 999n);
  const v = await airdrop.getBatchBasic(id);
  assert.equal(v.state, S_CANCELLED);
  assert.equal(await airdrop.activeBatchId(), 0n);
});

test("跨期串行与视图：活跃期未清不能开新期；清零后新期可开，旧期数据保留", async () => {
  await deploy();
  const id1 = await sealedBatch([[await addr(alice), 100], [await addr(bob), 200]]);
  await expectRevert(airdrop.connect(recorder).openBatch(), "active batch exists");
  await fund(id1);
  assert.equal(await airdrop.isExecutable(id1), false); // 延时未到
  await increase(72 * HOUR + 1);
  assert.equal(await airdrop.isExecutable(id1), true);
  await (await airdrop.connect(rando).execute(id1, 10)).wait();
  assert.equal(await airdrop.isExecutable(id1), false);
  assert.equal(await airdrop.activeBatchId(), 0n);

  // 第二期
  const id2 = await sealedBatch([[await addr(carol), 300], [await addr(dave), 400]]);
  assert.equal(id2, 2n);
  await fund(id2);
  await increase(72 * HOUR + 1);
  await (await airdrop.connect(rando).execute(id2, 10)).wait();
  assert.equal(await wj.balanceOf(await addr(carol)), 300n);

  // 旧期数据与视图
  const v1 = await airdrop.getBatchBasic(id1);
  assert.equal(v1.total, 300n);
  assert.equal(v1.state, S_EXECUTED);
  const [tos1, amts1] = await airdrop.getEntries(id1, 0, 10);
  assert.equal(tos1.length, 2);
  assert.equal(amts1[0], 100n);
  const [tosPage, amtsPage] = await airdrop.getEntries(id1, 1, 5);
  assert.deepEqual(tosPage, [await addr(bob)]);
  assert.deepEqual(amtsPage, [200n]);
  const entry = await airdrop.getEntryOf(id1, await addr(alice));
  assert.equal(entry.exists, true);
  assert.equal(entry.amount, 100n);
  assert.equal(entry.confirmed, true);
  assert.equal(await wj.balanceOf(await addr(alice)) + await wj.balanceOf(await addr(bob)), 300n);
});

// ---------------------------------------------------------------------------

(async () => {
  await setup();
  let pass = 0, fail = 0;
  for (const t of tests) {
    if (process.env.FILTER && !t.name.includes(process.env.FILTER)) continue;
    try {
      await t.fn();
      console.log(`  ✓ ${t.name}`);
      pass++;
    } catch (e) {
      console.error(`  ✗ ${t.name}\n    ${revertText(e).slice(0, 500)}`);
      if (process.env.DEBUG_ERR) console.error("   stack:", (e.stack || "").split("\n").slice(0, 16).join("\n"));
      fail++;
    }
  }
  console.log(`\n${pass} passing, ${fail} failing`);
  process.exit(fail ? 1 : 0);
})();
