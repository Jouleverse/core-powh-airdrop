/* CorePoWHAirdrop calldata 构建/解码核心（纯逻辑，浏览器与 Node 通用）
 *
 * 用法：
 *   const core = require("./calldata-core").init(require("ethers"));  // Node
 *   CalldataCore.init(window.ethers);                                  // 浏览器
 *
 * 设计约束：本文件不做任何网络请求、不碰私钥；只做数据规范化 / hash / 编解码 / 校验，
 * 供 calldata-tool.html 与 scripts/verify_calldata_tool.js 复用。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CalldataCore = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // 由 scripts/sync_abi.js 从 build/CorePoWHAirdrop.json 同步，勿手改
  var ABI = /*ABI_START*/[{"inputs":[{"internalType":"address","name":"owner_","type":"address"},{"internalType":"address","name":"wj_","type":"address"},{"internalType":"address[]","name":"recorders_","type":"address[]"}],"stateMutability":"nonpayable","type":"constructor"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"recorder","type":"address"}],"name":"BatchOpened","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"by","type":"address"},{"indexed":false,"internalType":"uint256","name":"refundedJ","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"refundedWJ","type":"uint256"}],"name":"Cancelled","type":"event"},{"anonymous":false,"inputs":[{"indexed":false,"internalType":"uint256","name":"addrThresholdBps","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"amountThresholdBps","type":"uint256"}],"name":"ConfirmThresholdsSet","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"account","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAddrCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAmount","type":"uint256"}],"name":"ConfirmationRevoked","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"account","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAddrCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAmount","type":"uint256"}],"name":"Confirmed","type":"event"},{"anonymous":false,"inputs":[{"indexed":false,"internalType":"uint256","name":"sealDelay","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"forceSealDelay","type":"uint256"}],"name":"DelaysSet","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"startIndex","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"count","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"newTotal","type":"uint256"}],"name":"EntriesAppended","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"EntriesCleared","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"paidCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"paidAmount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"failedCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"failedAmount","type":"uint256"}],"name":"Executed","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"from","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"}],"name":"Funded","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"index","type":"uint256"},{"indexed":true,"internalType":"address","name":"to","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"}],"name":"Payment","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"index","type":"uint256"},{"indexed":true,"internalType":"address","name":"to","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"}],"name":"PaymentFailed","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"nextIndex","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"paidCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"paidAmount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"failedCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"failedAmount","type":"uint256"}],"name":"Progress","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"recorder","type":"address"},{"indexed":false,"internalType":"uint256","name":"total","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"count","type":"uint256"},{"indexed":false,"internalType":"bytes32","name":"dataHash","type":"bytes32"},{"indexed":false,"internalType":"string","name":"dataUri","type":"string"},{"indexed":false,"internalType":"uint256","name":"addrThresholdBps","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"amountThresholdBps","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"sealDelay","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"forceSealDelay","type":"uint256"}],"name":"Published","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"account","type":"address"}],"name":"RecorderAdded","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"account","type":"address"}],"name":"RecorderRemoved","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":false,"internalType":"bool","name":"forced","type":"bool"},{"indexed":true,"internalType":"address","name":"by","type":"address"},{"indexed":false,"internalType":"uint256","name":"sealedAt","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAddrCount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"confirmedAmount","type":"uint256"},{"indexed":false,"internalType":"string","name":"reason","type":"string"}],"name":"Sealed","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"to","type":"address"},{"indexed":false,"internalType":"uint256","name":"wjAmount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"jAmount","type":"uint256"}],"name":"Swept","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"by","type":"address"}],"name":"Unpublished","type":"event"},{"anonymous":false,"inputs":[{"indexed":true,"internalType":"uint256","name":"batchId","type":"uint256"},{"indexed":true,"internalType":"address","name":"by","type":"address"},{"indexed":false,"internalType":"uint256","name":"refundedJ","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"refundedWJ","type":"uint256"}],"name":"Unsealed","type":"event"},{"inputs":[],"name":"BPS_DENOMINATOR","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"DEFAULT_FORCE_SEAL_DELAY","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"DEFAULT_SEAL_DELAY","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"EXECUTION_TIMEOUT","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"MAX_ENTRIES_PER_APPEND","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"NAME","outputs":[{"internalType":"string","name":"","type":"string"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"VERSION","outputs":[{"internalType":"string","name":"","type":"string"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"activeBatchId","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"address","name":"account","type":"address"}],"name":"addRecorder","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"addrThresholdBps","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"amountThresholdBps","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"address[]","name":"tos","type":"address[]"},{"internalType":"uint256[]","name":"amounts","type":"uint256[]"}],"name":"appendEntries","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"cancel","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"clearEntries","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"confirm","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"uint256","name":"maxEntries","type":"uint256"}],"name":"execute","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"string","name":"reason","type":"string"}],"name":"forceSeal","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"forceSealDelay","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"getBatchBasic","outputs":[{"components":[{"internalType":"enum CorePoWHAirdrop.BatchState","name":"state","type":"uint8"},{"internalType":"address","name":"recorder","type":"address"},{"internalType":"uint256","name":"total","type":"uint256"},{"internalType":"uint256","name":"count","type":"uint256"},{"internalType":"uint256","name":"nextIndex","type":"uint256"},{"internalType":"uint256","name":"paidCount","type":"uint256"},{"internalType":"uint256","name":"paidAmount","type":"uint256"},{"internalType":"uint256","name":"failedCount","type":"uint256"},{"internalType":"uint256","name":"failedAmount","type":"uint256"},{"internalType":"uint256","name":"publishedAt","type":"uint256"},{"internalType":"uint256","name":"sealedAt","type":"uint256"},{"internalType":"bool","name":"funded","type":"bool"},{"internalType":"bool","name":"forcedSeal","type":"bool"},{"internalType":"bytes32","name":"dataHash","type":"bytes32"},{"internalType":"uint256","name":"addrThresholdBps","type":"uint256"},{"internalType":"uint256","name":"amountThresholdBps","type":"uint256"},{"internalType":"uint256","name":"sealDelay","type":"uint256"},{"internalType":"uint256","name":"forceSealDelay","type":"uint256"},{"internalType":"uint256","name":"confirmedAddrCount","type":"uint256"},{"internalType":"uint256","name":"confirmedAmount","type":"uint256"}],"internalType":"struct CorePoWHAirdrop.BatchView","name":"v","type":"tuple"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"getBatchUri","outputs":[{"internalType":"string","name":"","type":"string"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"uint256","name":"start","type":"uint256"},{"internalType":"uint256","name":"limit","type":"uint256"}],"name":"getEntries","outputs":[{"internalType":"address[]","name":"tos","type":"address[]"},{"internalType":"uint256[]","name":"amounts","type":"uint256[]"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"address","name":"account","type":"address"}],"name":"getEntryOf","outputs":[{"internalType":"bool","name":"exists","type":"bool"},{"internalType":"uint256","name":"amount","type":"uint256"},{"internalType":"bool","name":"confirmed","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"address","name":"account","type":"address"}],"name":"hasConfirmed","outputs":[{"internalType":"bool","name":"","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"isExecutable","outputs":[{"internalType":"bool","name":"","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"address","name":"","type":"address"}],"name":"isRecorder","outputs":[{"internalType":"bool","name":"","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"nextBatchId","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"openBatch","outputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"owner","outputs":[{"internalType":"address","name":"","type":"address"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"},{"internalType":"bytes32","name":"dataHash","type":"bytes32"},{"internalType":"string","name":"dataUri","type":"string"}],"name":"publish","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"address","name":"account","type":"address"}],"name":"removeRecorder","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"revokeConfirmation","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"sealDelay","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"internalType":"uint256","name":"addrThresholdBps_","type":"uint256"},{"internalType":"uint256","name":"amountThresholdBps_","type":"uint256"}],"name":"setConfirmThresholds","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"sealDelay_","type":"uint256"},{"internalType":"uint256","name":"forceSealDelay_","type":"uint256"}],"name":"setDelays","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"sweep","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"trySeal","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"unpublish","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"internalType":"uint256","name":"batchId","type":"uint256"}],"name":"unseal","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"wj","outputs":[{"internalType":"address","name":"","type":"address"}],"stateMutability":"view","type":"function"},{"stateMutability":"payable","type":"receive"}]/*ABI_END*/;

  var ethersRef = null;
  var iface = null;

  // ---------------------------------------------------------------------
  // 初始化
  // ---------------------------------------------------------------------

  function init(ethersLib) {
    if (!ethersLib || !ethersLib.Interface) {
      throw new Error("init 需要传入 ethers v6");
    }
    ethersRef = ethersLib;
    iface = new ethersLib.Interface(ABI);
    return api;
  }

  function need() {
    if (!ethersRef) throw new Error("请先调用 init(ethers)");
  }

  function abi() {
    return ABI;
  }

  // ---------------------------------------------------------------------
  // 批次数据规范化
  // ---------------------------------------------------------------------

  // 接受 [[to, amount], ...] 或 [{to, amount}, ...]
  function normEntries(entries) {
    if (!Array.isArray(entries)) throw new Error("entries 必须是数组");
    return entries.map(function (e, i) {
      var to, amount;
      if (Array.isArray(e)) {
        to = e[0];
        amount = e[1];
      } else if (e && typeof e === "object") {
        to = e.to;
        amount = e.amount;
      } else {
        throw new Error("第 " + (i + 1) + " 条格式错误（应为 [地址, 金额] 或 {to, amount}）");
      }
      if (to === undefined || to === null) throw new Error("第 " + (i + 1) + " 条缺地址");
      if (amount === undefined || amount === null) throw new Error("第 " + (i + 1) + " 条缺金额");
      return [String(to).trim(), String(amount).trim()];
    });
  }

  function toIntStrict(v, label) {
    if (v === undefined || v === null || v === "") throw new Error("缺少 " + label);
    var s = String(v).trim();
    if (!/^-?\d+$/.test(s)) throw new Error(label + " 必须是整数，收到: " + s);
    return Number(s);
  }

  // 规范 JSON：字段顺序固定、地址小写、金额十进制字符串、无空白。
  // 任何一处不同都会导致 hash 不同，故录入前必须走本函数。
  function canonicalBatch(batch) {
    if (!batch || typeof batch !== "object") throw new Error("批次数据必须是 JSON 对象");
    var entries = normEntries(batch.entries);
    if (entries.length === 0) throw new Error("entries 为空");
    var contract = String(batch.contract || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(contract)) throw new Error("contract 地址格式错误");
    var obj = {
      v: 1,
      chainId: toIntStrict(batch.chainId, "chainId"),
      contract: contract.toLowerCase(),
      batchId: toIntStrict(batch.batchId, "batchId"),
      entries: entries.map(function (x) {
        return [x[0].toLowerCase(), x[1]];
      }),
    };
    return JSON.stringify(obj);
  }

  function hashBatch(batch) {
    need();
    var text = canonicalBatch(batch);
    return ethersRef.keccak256(ethersRef.toUtf8Bytes(text));
  }

  // ---------------------------------------------------------------------
  // 校验
  // ---------------------------------------------------------------------

  function totalOf(entries) {
    var t = 0n;
    normEntries(entries).forEach(function (e) {
      if (/^\d+$/.test(e[1])) t += BigInt(e[1]);
    });
    return t.toString();
  }

  // 返回 { ok, errors[], warnings[], count, total }
  function validateBatch(batch) {
    need();
    var errors = [];
    var warnings = [];
    var entries = [];
    try {
      entries = normEntries(batch.entries);
    } catch (e) {
      return { ok: false, errors: [e.message], warnings: warnings, count: 0, total: "0" };
    }

    var contract = String(batch.contract || "").trim();
    var self = "";
    if (/^0x[0-9a-fA-F]{40}$/.test(contract)) self = contract.toLowerCase();
    else errors.push("contract 地址格式错误");

    var seen = Object.create(null);
    var total = 0n;
    entries.forEach(function (e, i) {
      var n = i + 1;
      var to = e[0];
      var amt = e[1];
      if (!ethersRef.isAddress(to)) {
        errors.push("第 " + n + " 条地址非法: " + to);
      } else {
        var low = to.toLowerCase();
        if (low === "0x0000000000000000000000000000000000000000") {
          errors.push("第 " + n + " 条是零地址");
        }
        if (self && low === self) {
          errors.push("第 " + n + " 条是本合约自身（会被 appendEntries 拒绝）");
        }
        if (seen[low]) {
          errors.push("第 " + n + " 条地址重复（首次出现在第 " + seen[low] + " 条）: " + to);
        } else {
          seen[low] = n;
        }
      }
      if (!/^\d+$/.test(amt)) {
        errors.push("第 " + n + " 条金额不是非负整数（应为 wei 十进制字符串）: " + amt);
      } else if (BigInt(amt) === 0n) {
        errors.push("第 " + n + " 条金额为 0");
      } else {
        total += BigInt(amt);
      }
    });

    if (entries.length === 0) errors.push("entries 为空");
    if (entries.length > 200) {
      warnings.push("共 " + entries.length + " 条，超过单次 append 上限 200，需分多次 append");
    }
    var uri = String(batch.uri || batch.dataUri || "").trim();
    if (uri && !/^https?:\/\//.test(uri)) warnings.push("dataUri 不是 http(s) 链接: " + uri);
    if (!uri) warnings.push("未填写 dataUri（publish 必填，链上会留空）");

    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      count: entries.length,
      total: total.toString(),
    };
  }

  // ---------------------------------------------------------------------
  // 构建交易
  // ---------------------------------------------------------------------

  function encode(name, args) {
    need();
    return iface.encodeFunctionData(name, args || []);
  }

  function contractAddr(batch) {
    var a = String((batch && batch.contract) || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("contract 地址缺失或非法");
    return a;
  }

  function buildOpenBatch(batch) {
    return { name: "openBatch", to: contractAddr(batch), data: encode("openBatch", []), value: "0" };
  }

  function buildAppendEntries(batch, entries, from, to) {
    var chunk = normEntries(entries).slice(from, to);
    if (chunk.length === 0) throw new Error("append 分片为空");
    if (chunk.length > 200) throw new Error("单次 append 不得超过 200 条");
    var tos = chunk.map(function (e) {
      return e[0];
    });
    var amounts = chunk.map(function (e) {
      return e[1];
    });
    return {
      name: "appendEntries",
      to: contractAddr(batch),
      data: encode("appendEntries", [toIntStrict(batch.batchId, "batchId"), tos, amounts]),
      value: "0",
      note: "第 " + (from + 1) + "–" + to + " 条，共 " + chunk.length + " 条",
    };
  }

  function buildPublish(batch, uri, hash) {
    var id = toIntStrict(batch.batchId, "batchId");
    var u = uri || batch.uri || batch.dataUri || "";
    var h = hash || hashBatch(batch);
    return {
      name: "publish",
      to: contractAddr(batch),
      data: encode("publish", [id, h, u]),
      value: "0",
      note: "dataHash=" + h, 
    };
  }

  function buildConfirm(batch) {
    return {
      name: "confirm",
      to: contractAddr(batch),
      data: encode("confirm", [toIntStrict(batch.batchId, "batchId")]),
      value: "0",
    };
  }

  function buildExecute(batch, maxEntries) {
    var n = toIntStrict(maxEntries, "maxEntries");
    if (n <= 0 || n > 200) throw new Error("maxEntries 必须在 1–200");
    return {
      name: "execute",
      to: contractAddr(batch),
      data: encode("execute", [toIntStrict(batch.batchId, "batchId"), n]),
      value: "0",
    };
  }

  // 转入 J：Sealed 阶段、合约余额为 0、金额必须精确等于当期 total
  function buildTransferIn(batch) {
    var v = validateBatch(batch);
    if (!v.ok) throw new Error("批次数据未通过校验: " + v.errors[0]);
    return {
      name: "transferIn",
      to: contractAddr(batch),
      data: "0x",
      value: v.total,
      note: "仅在 Sealed 且合约余额为 0 时可收；金额必须等于 total",
    };
  }

  // owner 异常出口
  function buildOwnerTx(batch, action, arg) {
    var id = toIntStrict(batch.batchId, "batchId");
    var c = contractAddr(batch);
    if (action === "unseal") return { name: "unseal", to: c, data: encode("unseal", [id]), value: "0" };
    if (action === "cancel") return { name: "cancel", to: c, data: encode("cancel", [id]), value: "0" };
    if (action === "sweep") return { name: "sweep", to: c, data: encode("sweep", [id]), value: "0" };
    if (action === "forceSeal") {
      return { name: "forceSeal", to: c, data: encode("forceSeal", [id, String(arg || "")]), value: "0" };
    }
    throw new Error("未知 owner 动作: " + action);
  }

  // 生成一期完整步骤：openBatch？（可选）→ append 分片 → publish → 转入
  // opts: { chunkSize=50, includeOpen=false }
  function planBatch(batch, opts) {
    opts = opts || {};
    var chunkSize = opts.chunkSize || 50;
    if (chunkSize < 1 || chunkSize > 200) throw new Error("chunkSize 必须在 1–200");
    var v = validateBatch(batch);
    if (!v.ok) throw new Error("批次数据未通过校验: " + v.errors[0]);

    var entries = normEntries(batch.entries);
    var steps = [];
    if (opts.includeOpen) {
      steps.push({
        name: "openBatch",
        to: contractAddr(batch),
        data: encode("openBatch", []),
        value: "0",
        note: "先执行拿到 batchId；若已有 batchId 不要重复建期",
      });
    }
    for (var i = 0; i < entries.length; i += chunkSize) {
      steps.push(buildAppendEntries(batch, entries, i, Math.min(i + chunkSize, entries.length)));
    }
    steps.push(buildPublish(batch, batch.uri || batch.dataUri || "", hashBatch(batch)));
    steps.push(buildTransferIn(batch));
    return steps;
  }

  // ---------------------------------------------------------------------
  // 解码
  // ---------------------------------------------------------------------

  function fmtAmount(raw) {
    var s = raw.toString();
    try {
      return ethersRef.formatUnits(raw, 18) + " J";
    } catch (e) {
      return s;
    }
  }

  function displayArg(param, value) {
    var t = param.type;
    if (t === "address" || t === "address[]") {
      return t === "address" ? value : value.join("\n");
    }
    if (t === "uint256" || t === "uint256[]") {
      if (t === "uint256") {
        if (param.name === "amount" || param.name === "value" || param.name === "total") {
          return value.toString() + " (" + fmtAmount(value) + ")";
        }
        return value.toString();
      }
      return value
        .map(function (x) {
          return x.toString() + " (" + fmtAmount(x) + ")";
        })
        .join("\n");
    }
    if (t === "bool") return value ? "true" : "false";
    return String(value);
  }

  // 解析 calldata（或含 data 字段的 tx JSON）
  function decodeCalldata(input) {
    need();
    var data = String(input == null ? "" : input).trim();
    if (data && data[0] === "{") {
      try {
        var j = JSON.parse(data);
        data = j.data || j.calldata || "";
      } catch (e) {
        throw new Error("无法解析输入（既不是 calldata 也不是合法 JSON）");
      }
    }
    if (!/^0x[0-9a-fA-F]*$/.test(data) || data.length < 10) {
      throw new Error("calldata 需为 0x 开头的十六进制，且至少含 4 字节选择器");
    }
    var parsed;
    try {
      parsed = iface.parseTransaction({ data: data });
    } catch (e) {
      throw new Error("无法按 CorePoWHAirdrop ABI 解码（选择器可能不匹配）: " + e.message);
    }
    if (!parsed) throw new Error("未知选择器（无法按 CorePoWHAirdrop ABI 解码）");
    var params = parsed.fragment.inputs.map(function (p, i) {
      return {
        name: p.name,
        type: p.type,
        value: parsed.args[i],
        display: displayArg(p, parsed.args[i]),
      };
    });
    return {
      name: parsed.name,
      signature: parsed.signature,
      selector: data.slice(0, 10),
      params: params,
      args: parsed.args,
    };
  }

  // 把 decode 结果渲染成多行文本（工具页 & 复核脚本共用）
  function renderDecoded(decoded) {
    var lines = [decoded.name + "(" + decoded.signature + ")"];
    decoded.params.forEach(function (p) {
      var val = p.display;
      if (val.indexOf("\n") >= 0) {
        lines.push("  " + p.name + " (" + p.type + "):");
        val.split("\n").forEach(function (l) {
          lines.push("    " + l);
        });
      } else {
        lines.push("  " + p.name + " (" + p.type + "): " + val);
      }
    });
    return lines.join("\n");
  }

  // ---------------------------------------------------------------------
  // 复核：解码结果 vs 批次数据 / 链上明细
  // ---------------------------------------------------------------------

  // 比较两份明细（按顺序），返回差异列表；空数组 = 完全一致
  function diffEntries(expected, actual) {
    var a = normEntries(expected);
    var b = normEntries(actual);
    var out = [];
    if (a.length !== b.length) out.push("条数不一致: 期望 " + a.length + "，实际 " + b.length);
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) {
      if (!a[i] || !b[i]) {
        out.push("第 " + (i + 1) + " 条缺失一边: 期望=" + JSON.stringify(a[i] || null) + " 实际=" + JSON.stringify(b[i] || null));
        continue;
      }
      if (a[i][0].toLowerCase() !== b[i][0].toLowerCase()) {
        out.push("第 " + (i + 1) + " 条地址不一致: 期望 " + a[i][0] + "，实际 " + b[i][0]);
      }
      if (String(a[i][1]) !== String(b[i][1])) {
        out.push("第 " + (i + 1) + " 条金额不一致: 期望 " + a[i][1] + "，实际 " + b[i][1]);
      }
    }
    return out;
  }

  // 解码结果与批次对照：appendEntries 比明细；publish 比 hash；execute/confirm 比 batchId
  function verifyDecoded(decoded, batch) {
    var issues = [];
    if (!batch) return issues;
    if (decoded.name === "appendEntries") {
      var tos = decoded.args[1];
      var amounts = decoded.args[2];
      var actual = tos.map(function (t, i) {
        return [t, amounts[i].toString()];
      });
      if (String(decoded.args[0]) !== String(batch.batchId)) {
        issues.push("batchId 不一致: calldata=" + decoded.args[0] + "，批次=" + batch.batchId);
      }
      issues = issues.concat(diffEntries(batch.entries, actual));
    } else if (decoded.name === "publish") {
      if (String(decoded.args[0]) !== String(batch.batchId)) {
        issues.push("batchId 不一致: calldata=" + decoded.args[0] + "，批次=" + batch.batchId);
      }
      var h = hashBatch(batch);
      if (decoded.args[1].toLowerCase() !== h.toLowerCase()) {
        issues.push("dataHash 不一致: calldata=" + decoded.args[1] + "，本地计算=" + h);
      }
      if (decoded.args[2] !== String(batch.uri || batch.dataUri || "")) {
        issues.push("dataUri 不一致: calldata=" + decoded.args[2]);
      }
    } else if (["execute", "confirm", "unseal", "cancel", "sweep", "forceSeal"].indexOf(decoded.name) >= 0) {
      if (String(decoded.args[0]) !== String(batch.batchId)) {
        issues.push("batchId 不一致: calldata=" + decoded.args[0] + "，批次=" + batch.batchId);
      }
    }
    return issues;
  }

  var api = {
    init: init,
    abi: abi,
    canonicalBatch: canonicalBatch,
    hashBatch: hashBatch,
    validateBatch: validateBatch,
    totalOf: totalOf,
    buildOpenBatch: buildOpenBatch,
    buildAppendEntries: buildAppendEntries,
    buildPublish: buildPublish,
    buildConfirm: buildConfirm,
    buildExecute: buildExecute,
    buildTransferIn: buildTransferIn,
    buildOwnerTx: buildOwnerTx,
    planBatch: planBatch,
    decodeCalldata: decodeCalldata,
    renderDecoded: renderDecoded,
    diffEntries: diffEntries,
    verifyDecoded: verifyDecoded,
    fmtAmount: fmtAmount,
  };

  return api;
});
