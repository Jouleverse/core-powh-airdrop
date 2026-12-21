/* calldata-tool.html 的交互层：读表单 → 调 CalldataCore → 渲染结果。不做任何签名/广播。 */
(function () {
  "use strict";

  var core = window.CalldataCore;
  var $ = function (id) {
    return document.getElementById(id);
  };
  var ready = false;

  var STATE_NAMES = ["Draft", "Confirming", "Sealed", "Cancelled", "Executed"];

  function boot() {
    if (!window.ethers) {
      $("banner").className = "banner bad";
      $("banner").textContent =
        "未加载 ethers（CDN 被墙/离线）。请把 ethers.umd.min.js 放到同目录，并把 html 里的 script src 改为本地文件后重开。";
      return;
    }
    core.init(window.ethers);
    ready = true;
    $("banner").className = "banner ok";
    $("banner").textContent = "已加载 ethers " + (window.ethers.version || "") + "；本页只做本地计算，不联网、不签名、不上传。";
    $("chainId").value = String((window.ethereum && window.ethereum.chainId) ? parseInt(window.ethereum.chainId, 16) : 1);
  }

  function collectBatch() {
    var txt = $("batchJson").value.trim();
    var base = { entries: [] };
    if (txt) {
      var parsed = JSON.parse(txt);
      base = Array.isArray(parsed) ? { entries: parsed } : parsed;
    }
    var b = Object.assign({}, base);
    ["chainId", "contract", "batchId", "uri"].forEach(function (k) {
      var v = $(k).value.trim();
      if (v) b[k] = v;
    });
    b.entries = b.entries || [];
    return b;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function renderValidation(batch) {
    var out = $("validationOut");
    var hashOut = $("hashOut");
    clear(out);
    var v = core.validateBatch(batch);
    var lines = [];
    lines.push(
      "条数 " + v.count + " · 总额 " + v.total + " wei" +
        (ready ? "（" + window.ethers.formatUnits(v.total || "0", 18) + " J）" : "")
    );
    if (v.ok) {
      lines.push("校验通过 ✅");
    } else {
      lines.push("校验失败：");
      v.errors.slice(0, 30).forEach(function (e) {
        lines.push("  ✗ " + e);
      });
      if (v.errors.length > 30) lines.push("  …… 还有 " + (v.errors.length - 30) + " 条");
    }
    v.warnings.forEach(function (w) {
      lines.push("  ! " + w);
    });
    out.className = "mono " + (v.ok ? "ok" : "bad");
    out.textContent = lines.join("\n");

    if (ready && v.ok) {
      try {
        hashOut.textContent = core.hashBatch(batch);
        hashOut.className = "mono";
      } catch (e) {
        hashOut.textContent = "hash 计算失败: " + e.message;
        hashOut.className = "mono bad";
      }
    } else {
      hashOut.textContent = "—";
    }
    return v;
  }

  function stepCard(step, idx) {
    var card = document.createElement("div");
    card.className = "step";

    var head = document.createElement("div");
    head.className = "step-head";
    head.innerHTML =
      "<span class='idx'>#" + (idx + 1) + "</span> <b>" + escapeHtml(step.name) + "</b>" +
      (step.note ? " <span class='note'>" + escapeHtml(step.note) + "</span>" : "");
    card.appendChild(head);

    function row(label, value, copyable) {
      var r = document.createElement("div");
      r.className = "row";
      var lab = document.createElement("span");
      lab.className = "lab";
      lab.textContent = label;
      r.appendChild(lab);
      var val = document.createElement("span");
      val.className = "val mono";
      val.textContent = value;
      r.appendChild(val);
      if (copyable) {
        var btn = document.createElement("button");
        btn.textContent = "复制";
        btn.className = "mini";
        btn.onclick = function () {
          navigator.clipboard.writeText(value).then(
            function () {
              btn.textContent = "已复制";
              setTimeout(function () { btn.textContent = "复制"; }, 1200);
            },
            function () { btn.textContent = "复制失败"; }
          );
        };
        r.appendChild(btn);
      }
      card.appendChild(r);
    }

    row("to", step.to);
    if (step.value && step.value !== "0") row("value (wei)", step.value, true);
    if (step.data && step.data !== "0x") row("data", step.data, true);
    if (!step.data || step.data === "0x") {
      var d = document.createElement("div");
      d.className = "row";
      d.innerHTML = "<span class='lab'>data</span><span class='val mono'>0x（纯转账，无 calldata）</span>";
      card.appendChild(d);
    }
    return card;
  }

  function renderSteps(steps) {
    var out = $("stepsOut");
    clear(out);
    steps.forEach(function (s, i) {
      out.appendChild(stepCard(s, i));
    });
  }

  function showError(targetId, e) {
    var el = $(targetId);
    clear(el);
    el.className = "mono bad";
    el.textContent = "✗ " + e.message;
  }

  function onPlan() {
    if (!ready) return;
    try {
      var b = collectBatch();
      var v = renderValidation(b);
      if (!v.ok) {
        $("stepsOut").textContent = "批次数据校验未通过，先修数据。";
        return;
      }
      var opts = {
        chunkSize: parseInt($("chunkSize").value || "50", 10),
        includeOpen: $("includeOpen").checked,
      };
      var steps = core.planBatch(b, opts);
      renderSteps(steps);
      $("planHint").textContent =
        "已生成 " + steps.length + " 步（openBatch / append 分片 / publish / 转入）。按顺序在链上执行；每一步都可在下方解码复核。";
    } catch (e) {
      showError("stepsOut", e);
    }
  }

  function onHashOnly() {
    if (!ready) return;
    try {
      renderValidation(collectBatch());
    } catch (e) {
      showError("validationOut", e);
    }
  }

  function onDecode() {
    if (!ready) return;
    var out = $("decodeOut");
    try {
      var d = core.decodeCalldata($("decodeIn").value);
      var text = core.renderDecoded(d);
      var batch = null;
      try {
        batch = collectBatch();
      } catch (e) {
        batch = null;
      }
      if (batch && batch.entries && batch.entries.length) {
        var issues = core.verifyDecoded(d, batch);
        text += "\n\n与当前批次数据对照：" + (issues.length ? "\n  ✗ " + issues.slice(0, 20).join("\n  ✗ ") : "一致 ✅");
      }
      out.className = "mono " + (text.indexOf("✗") >= 0 ? "bad" : "ok");
      out.textContent = text;
    } catch (e) {
      showError("decodeOut", e);
    }
  }

  function onExecOnly() {
    if (!ready) return;
    try {
      var b = collectBatch();
      var steps = [core.buildExecute(b, parseInt($("maxEntries").value || "200", 10))];
      if ($("withConfirm").checked) steps.unshift(core.buildConfirm(b));
      renderSteps(steps);
      $("planHint").textContent = "已生成 " + steps.length + " 步（confirm / execute，按需删减）。";
    } catch (e) {
      showError("stepsOut", e);
    }
  }

  async function onReadChain() {
    if (!ready) return;
    var out = $("chainOut");
    try {
      var url = $("rpcUrl").value.trim();
      var addr = $("contract").value.trim();
      var id = $("batchId").value.trim();
      if (!url || !addr || !id) throw new Error("需要 RPC URL、合约地址、batchId");
      var provider = new window.ethers.JsonRpcProvider(url);
      var c = new window.ethers.Contract(addr, core.abi(), provider);
      var v = await c.getBatchBasic(id);
      var uri = "";
      try { uri = await c.getBatchUri(id); } catch (e) {}

      var lines = [];
      var stateIdx = Number(v.state);
      lines.push("state: " + (STATE_NAMES[stateIdx] || stateIdx));
      lines.push("recorder: " + v.recorder);
      lines.push("total: " + v.total.toString() + "（" + window.ethers.formatUnits(v.total, 18) + " J）");
      lines.push("count: " + v.count.toString());
      lines.push("nextIndex: " + v.nextIndex.toString());
      lines.push("paidCount: " + v.paidCount.toString() + " / failedCount: " + v.failedCount.toString());
      lines.push("publishedAt: " + new Date(Number(v.publishedAt) * 1000).toLocaleString());
      lines.push("sealedAt: " + (Number(v.sealedAt) ? new Date(Number(v.sealedAt) * 1000).toLocaleString() : "—"));
      lines.push("funded: " + v.funded + " / forcedSeal: " + v.forcedSeal);
      lines.push("dataHash: " + v.dataHash);
      lines.push("dataUri: " + uri);
      lines.push("addrThresholdBps: " + v.addrThresholdBps + " / amountThresholdBps: " + v.amountThresholdBps);
      lines.push("sealDelay: " + v.sealDelay + "s / forceSealDelay: " + v.forceSealDelay + "s");
      lines.push("confirmed: " + v.confirmedAddrCount + " 地址 / " + window.ethers.formatUnits(v.confirmedAmount, 18) + " J");
      lines.push("isExecutable: " + (await c.isExecutable(id)));

      // 分页读链上明细，与本地批次数据对照
      var total = Number(v.count);
      var onchain = [];
      var p = 0;
      while (p < total) {
        var res = await c.getEntries(id, p, Math.min(200, total - p));
        for (var i = 0; i < res[0].length; i++) onchain.push([res[0][i], res[1][i].toString()]);
        p += 200;
      }
      lines.push("已读链上明细: " + onchain.length + " 条");

      var batch = null;
      try { batch = collectBatch(); } catch (e) { batch = null; }
      if (batch && batch.entries && batch.entries.length) {
        var issues = core.diffEntries(batch.entries, onchain);
        lines.push("");
        lines.push("与本地批次明细对照: " + (issues.length ? "\n  ✗ " + issues.slice(0, 20).join("\n  ✗ ") : "一致 ✅"));
        if (batch.batchId && String(batch.batchId) !== String(id)) lines.push("✗ batchId 不一致");
        try {
          if (core.hashBatch(batch).toLowerCase() !== String(v.dataHash).toLowerCase()) {
            lines.push("✗ 本地 dataHash 与链上不一致（链上=" + v.dataHash + "）");
          }
        } catch (e) {}
      }
      out.className = "mono";
      out.textContent = lines.join("\n");
    } catch (e) {
      showError("chainOut", e);
    }
  }

  function loadFile(ev) {
    var f = ev.target.files && ev.target.files[0];
    if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      $("batchJson").value = r.result;
      onHashOnly();
    };
    r.readAsText(f);
  }

  window.addEventListener("DOMContentLoaded", function () {
    boot();
    $("batchJson").addEventListener("input", function () {
      try { onHashOnly(); } catch (e) {}
    });
    $("uri").addEventListener("input", onHashOnly);
    $("contract").addEventListener("input", onHashOnly);
    $("batchId").addEventListener("input", onHashOnly);
    $("chainId").addEventListener("input", onHashOnly);
    $("fileInput").addEventListener("change", loadFile);
    $("btnPlan").addEventListener("click", onPlan);
    $("btnHash").addEventListener("click", onHashOnly);
    $("btnDecode").addEventListener("click", onDecode);
    $("btnExec").addEventListener("click", onExecOnly);
    $("btnRead").addEventListener("click", onReadChain);
  });
})();
