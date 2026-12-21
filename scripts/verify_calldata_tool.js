#!/usr/bin/env node
// 工具页核心逻辑自检（无需浏览器）：编码 → 解码 → 与批次数据对照。
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const core = require("../tools/calldata-core").init(ethers);

const CONTRACT = "0x" + "ab".repeat(20);
const addr = (n) => "0x" + n.toString(16).padStart(40, "0");
const A = addr(0x1001);
const B = addr(0x1002);
const C = addr(0x1003);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("  ✓ " + name);
}

function batch(over) {
  return Object.assign(
    { chainId: 1, contract: CONTRACT, batchId: 7, uri: "https://example.com/b7.json",
      entries: [[A, "1000000000000000000"], [B, "2500000000000000000"], [C, "3"]] },
    over || {}
  );
}

console.log("工具页核心自检");

test("规范 JSON：字段顺序固定、地址小写、无空白", () => {
  const s = core.canonicalBatch(batch());
  assert.equal(s, JSON.stringify({
    v: 1, chainId: 1, contract: CONTRACT, batchId: 7,
    entries: [[A, "1000000000000000000"], [B, "2500000000000000000"], [C, "3"]],
  }));
  // 大写地址应归一到小写，hash 不变
  const s2 = core.canonicalBatch(batch({ entries: [["0x" + A.slice(2).toUpperCase(), "1000000000000000000"], [B, "2500000000000000000"], [C, "3"]] }));
  assert.equal(s2, s);
});

test("hash 对 chainId / contract / batchId / 金额 敏感", () => {
  const h = core.hashBatch(batch());
  assert.match(h, /^0x[0-9a-f]{64}$/);
  assert.notEqual(core.hashBatch(batch({ chainId: 2 })), h);
  assert.notEqual(core.hashBatch(batch({ contract: "0x" + "cd".repeat(20) })), h);
  assert.notEqual(core.hashBatch(batch({ batchId: 8 })), h);
  assert.notEqual(core.hashBatch(batch({ entries: [[A, "1000000000000000001"], [B, "2500000000000000000"], [C, "3"]] })), h);
  assert.equal(core.hashBatch(batch()), h); // 可复现
});

test("校验：零地址/重复/非法金额/本合约/空表 全部拦下", () => {
  assert.equal(core.validateBatch(batch()).ok, true);
  assert.equal(core.validateBatch(batch({ entries: [] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[ethers.ZeroAddress, "1"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[A, "1"], [A, "2"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[A, "0"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[A, "-5"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[A, "1.5"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [["0x1234", "1"]] })).ok, false);
  assert.equal(core.validateBatch(batch({ entries: [[CONTRACT, "1"]] })).ok, false);
  const v = core.validateBatch(batch());
  assert.equal(v.total, "3500000000000000003");
  assert.equal(v.count, 3);
});

test("planBatch：分片 append 可逐片解码且不重不漏", () => {
  const entries = [];
  for (let i = 1; i <= 120; i++) entries.push([addr(0x2000 + i), String(i * 1000)]);
  const b = batch({ entries });
  const steps = core.planBatch(b, { chunkSize: 50 });
  const appends = steps.filter((s) => s.name === "appendEntries");
  assert.equal(appends.length, 3);
  let seen = [];
  appends.forEach((s, idx) => {
    const d = core.decodeCalldata(s.data);
    assert.equal(d.name, "appendEntries");
    assert.equal(String(d.args[0]), "7");
    const tos = d.args[1];
    const amts = d.args[2];
    assert.equal(tos.length, amts.length);
    tos.forEach((t, i) => seen.push([t, amts[i].toString()]));
    assert.equal(tos.length, idx < 2 ? 50 : 20);
  });
  assert.deepEqual(core.diffEntries(entries, seen), []);

  const pub = steps.find((s) => s.name === "publish");
  const pd = core.decodeCalldata(pub.data);
  assert.equal(pd.name, "publish");
  assert.equal(pd.args[1], core.hashBatch(b));
  assert.equal(pd.args[2], b.uri);

  const tin = steps.find((s) => s.name === "transferIn");
  assert.equal(tin.value, core.totalOf(entries));
  assert.equal(tin.data, "0x");
  assert.equal(tin.to.toLowerCase(), CONTRACT);
});

test("planBatch：includeOpen 时首步为 openBatch", () => {
  const steps = core.planBatch(batch(), { chunkSize: 2, includeOpen: true });
  assert.equal(steps[0].name, "openBatch");
  assert.equal(core.decodeCalldata(steps[0].data).name, "openBatch");
  assert.equal(steps.filter((s) => s.name === "appendEntries").length, 2);
});

test("decode：confirm / execute / owner 出口", () => {
  const e = core.decodeCalldata(core.buildExecute(batch(), 100).data);
  assert.equal(e.name, "execute");
  assert.equal(String(e.args[0]), "7");
  assert.equal(String(e.args[1]), "100");
  const c = core.decodeCalldata(core.buildConfirm(batch()).data);
  assert.equal(String(c.args[0]), "7");
  const f = core.decodeCalldata(core.buildOwnerTx(batch(), "forceSeal", "超时未达阈值").data);
  assert.equal(f.name, "forceSeal");
  assert.equal(f.args[1], "超时未达阈值");
  ["unseal", "cancel", "sweep"].forEach((a) => {
    assert.equal(core.decodeCalldata(core.buildOwnerTx(batch(), a).data).name, a);
  });
  assert.throws(() => core.buildExecute(batch(), 201), /maxEntries/);
});

test("verifyDecoded：篡改金额/地址/条数能被抓出", () => {
  const b = batch();
  const ok = core.decodeCalldata(core.buildAppendEntries(b, b.entries, 0, 3).data);
  assert.deepEqual(core.verifyDecoded(ok, b), []);

  const badAmt = core.decodeCalldata(core.buildAppendEntries(b, [[A, "1"], [B, "2"], [C, "3"]], 0, 3).data);
  assert.ok(core.verifyDecoded(badAmt, b).some((x) => /金额不一致/.test(x)));

  const badTo = core.decodeCalldata(core.buildAppendEntries(b, [[C, "1000000000000000000"], [B, "2500000000000000000"], [C, "3"]], 0, 3).data);
  assert.ok(core.verifyDecoded(badTo, b).length > 0);

  const short = core.decodeCalldata(core.buildAppendEntries(b, b.entries.slice(0, 2), 0, 2).data);
  assert.ok(core.verifyDecoded(short, b).some((x) => /条数不一致/.test(x)));

  const wrongHash = core.buildPublish(b, b.uri, "0x" + "00".repeat(32));
  assert.ok(core.verifyDecoded(core.decodeCalldata(wrongHash.data), b).some((x) => /dataHash 不一致/.test(x)));
});

test("decode：非 ABI 数据 / 截断数据明确报错", () => {
  assert.throws(() => core.decodeCalldata("0xdeadbeef"), /无法按/);
  assert.throws(() => core.decodeCalldata("hello"), /0x/);
  assert.throws(() => core.decodeCalldata("0x1234"), /0x/);
});

test("工具页 ABI 与 build 产物一致（防漂移）", () => {
  const artifact = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "build", "CorePoWHAirdrop.json"), "utf8"));
  assert.deepEqual(core.abi(), artifact.abi);
});

console.log(passed + " passing, 0 failing");
