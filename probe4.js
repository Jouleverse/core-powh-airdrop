const ganache = require("ganache");
const { ethers } = require("ethers");
const { compile } = require("./scripts/compile");
const A = compile();
(async () => {
  const conn = ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 8 } });
  const provider = new ethers.BrowserProvider(conn);
  provider.pollingInterval = 50;
  const s0 = await provider.getSigner(0), s1 = await provider.getSigner(1), s2 = await provider.getSigner(2);
  const ms = await new ethers.ContractFactory(A.MockMultisig.abi, A.MockMultisig.bytecode, s0).deploy();
  await ms.waitForDeployment();
  const wj = await new ethers.ContractFactory(A.MockWJ.abi, A.MockWJ.bytecode, s0).deploy();
  await wj.waitForDeployment();
  const a = await new ethers.ContractFactory(A.CorePoWHAirdrop.abi, A.CorePoWHAirdrop.bytecode, s0).deploy(
    await ms.getAddress(), await wj.getAddress(), [], [await s1.getAddress()], [await s2.getAddress()]);
  await a.waitForDeployment();
  // rando calls addRecorder directly -> not owner revert
  try { await a.connect(s2).addRecorder(await s1.getAddress()); }
  catch (e) { console.log("DIRECT info:", JSON.stringify(e.info)?.slice(0,500)); console.log("msg:", e.message.slice(0,150)); }
  // multisig exec with failing inner call: exec(addRecorder(0x0)) -> "recorder zero"
  const data = a.interface.encodeFunctionData("addRecorder", [ethers.ZeroAddress]);
  try { await (await ms.connect(s0).exec(await a.getAddress(), data)).wait(); }
  catch (e) { console.log("MSEXEC info:", JSON.stringify(e.info)?.slice(0,600)); console.log("msg:", e.message.slice(0,150)); }
  process.exit(0);
})();
