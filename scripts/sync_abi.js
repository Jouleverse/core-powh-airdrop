#!/usr/bin/env node
// 把 build/CorePoWHAirdrop.json 的 ABI 同步进 tools/calldata-core.js
// 合约改动后先 node scripts/compile.js，再跑本脚本，避免工具页 ABI 漂移。
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const buildPath = path.join(root, "build", "CorePoWHAirdrop.json");
const targetPath = path.join(root, "tools", "calldata-core.js");

const artifact = JSON.parse(fs.readFileSync(buildPath, "utf8"));
if (!Array.isArray(artifact.abi)) throw new Error("build/CorePoWHAirdrop.json 缺少 abi");

const core = fs.readFileSync(targetPath, "utf8");
const start = core.indexOf("/*ABI_START*/");
const end = core.indexOf("/*ABI_END*/");
if (start < 0 || end < 0 || end < start) throw new Error("calldata-core.js 找不到 ABI 标记");

const abiLiteral = JSON.stringify(artifact.abi, null, 0);
const next =
  core.slice(0, start) +
  "/*ABI_START*/" + abiLiteral + "/*ABI_END*/" +
  core.slice(end + "/*ABI_END*/".length);

fs.writeFileSync(targetPath, next);
console.log("ABI synced: " + artifact.abi.length + " entries -> tools/calldata-core.js");
