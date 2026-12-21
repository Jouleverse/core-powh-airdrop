// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @dev 极简 WJ 接口（与 Jouleverse/WJOULE 的 WJ.sol 对齐：deposit / withdraw / withdrawTo / transfer / balanceOf）
interface IWJToken {
    function deposit() external payable;

    function withdraw(uint256 value) external;

    function withdrawTo(address payable to, uint256 value) external;

    function transfer(address to, uint256 value) external returns (bool);

    function balanceOf(address who) external view returns (uint256);
}

/// @title Core PoWHAirdrop — Core PoWh 激励发放合约（接收人确认 · 自动封存 · 数资分离）
/// @notice 对应 Jouleverse/JIPS#16（v2 设计，2026-12-21）：
///         - 取消专门确认人：名单接收地址自行链上确认自己的条目，地址比例 + 金额比例双阈值达标自动 seal。
///         - 常规流程 owner 不介入：录入人 publish → 接收人 confirm → 自动 seal → 延时后任何人 execute。
///         - owner 仅保留异常权限：unseal / forceSeal / cancel / sweep / 角色与参数配置。
///         - 每期数据发布后不可变；修订需 unpublish（封存前，录入人）或 unseal（封存后，owner）。
contract CorePoWHAirdrop {
    // ---------------------------------------------------------------------
    // 常量
    // ---------------------------------------------------------------------

    string public constant NAME = "CorePoWHAirdrop";
    string public constant VERSION = "2.0.0";

    uint256 public constant BPS_DENOMINATOR = 10000;
    /// @notice seal 后到可执行之间的延时（owner 可调，按批次在 publish 时快照）
    uint256 public constant DEFAULT_SEAL_DELAY = 72 hours;
    /// @notice publish 后多久未达阈值，owner 才可 forceSeal（按批次快照）
    uint256 public constant DEFAULT_FORCE_SEAL_DELAY = 7 days;
    /// @notice 封存后超过 sealDelay + 该期限仍未执行，owner 可 sweep 回收。
    uint256 public constant EXECUTION_TIMEOUT = 30 days;
    /// @notice 单次 appendEntries 的最大条数（纯前端工具页按此分批）。
    uint256 public constant MAX_ENTRIES_PER_APPEND = 200;

    // ---------------------------------------------------------------------
    // 状态
    // ---------------------------------------------------------------------

    enum BatchState {
        Draft,
        Confirming,
        Sealed,
        Cancelled,
        Executed
    }

    struct Entry {
        address to;
        uint256 amount;
    }

    struct BatchView {
        BatchState state;
        address recorder;
        uint256 total;
        uint256 count;
        uint256 nextIndex;
        uint256 paidCount;
        uint256 paidAmount;
        uint256 failedCount;
        uint256 failedAmount;
        uint256 publishedAt;
        uint256 sealedAt;
        bool funded;
        bool forcedSeal;
        bytes32 dataHash;
        uint256 addrThresholdBps;
        uint256 amountThresholdBps;
        uint256 sealDelay;
        uint256 forceSealDelay;
        uint256 confirmedAddrCount;
        uint256 confirmedAmount;
    }

    struct Batch {
        BatchState state;
        address recorder; // 本期录入人（建期地址，不可变）
        uint256 total; // 本期总额（append 时累加，publish 后固定）
        uint256 count; // 明细条数
        uint256 nextIndex; // 下一条待发放索引
        uint256 paidCount; // 成功发放条数
        uint256 paidAmount; // 成功发放金额
        uint256 failedCount; // 失败条数
        uint256 failedAmount; // 失败金额（留下余额由 owner sweep）
        uint256 publishedAt; // 发布时间
        uint256 sealedAt; // 封存时间（自动或 forceSeal）
        bool funded; // 是否已足额转入 J
        bool forcedSeal; // 是否 owner 强制封存
        bytes32 dataHash; // 整期数据 hash（publish 时写入）
        string dataUri; // 数据明细链接（GitHub）
        uint256 addrThresholdBps; // 地址比例阈值快照
        uint256 amountThresholdBps; // 金额比例阈值快照
        uint256 sealDelay; // seal→execute 延时快照
        uint256 forceSealDelay; // 发布后多久可 forceSeal 快照
        uint256 confirmEpoch; // 确认轮次（重置确认记录时递增）
        uint256 confirmedAddrCount; // 本轮已确认地址数
        uint256 confirmedAmount; // 本轮已确认金额
        Entry[] entries;
    }

    address public immutable owner;
    address public immutable wj;

    uint256 public nextBatchId;
    /// @notice 当前活跃批次（已 publish、尚未终态）。0 表示无。
    uint256 public activeBatchId;

    /// @notice owner 可调参数（变更只影响之后 publish 的批次）
    uint256 public addrThresholdBps = 2000; // 20%（试行，2/8 法则）
    uint256 public amountThresholdBps = 5000; // 50%
    uint256 public sealDelay = DEFAULT_SEAL_DELAY;
    uint256 public forceSealDelay = DEFAULT_FORCE_SEAL_DELAY;

    mapping(uint256 => Batch) private _batches;
    /// @notice 批次内收款地址唯一性防护（防重复录入导致重复付款）
    mapping(uint256 => mapping(address => bool)) private _seen;
    /// @notice 批次内地址 → entries 下标 + 1（0 表示非接收人）
    mapping(uint256 => mapping(address => uint256)) private _entryIndexPlusOne;
    /// @notice 批次内地址 → 已确认的 epoch
    mapping(uint256 => mapping(address => uint256)) private _confirmedEpoch;

    mapping(address => bool) public isRecorder;

    uint256 private _lock = 1;

    // ---------------------------------------------------------------------
    // 事件
    // ---------------------------------------------------------------------

    event RecorderAdded(address indexed account);
    event RecorderRemoved(address indexed account);

    event ConfirmThresholdsSet(uint256 addrThresholdBps, uint256 amountThresholdBps);
    event DelaysSet(uint256 sealDelay, uint256 forceSealDelay);

    event BatchOpened(uint256 indexed batchId, address indexed recorder);
    event EntriesAppended(uint256 indexed batchId, uint256 startIndex, uint256 count, uint256 newTotal);
    event EntriesCleared(uint256 indexed batchId);

    event Published(
        uint256 indexed batchId,
        address indexed recorder,
        uint256 total,
        uint256 count,
        bytes32 dataHash,
        string dataUri,
        uint256 addrThresholdBps,
        uint256 amountThresholdBps,
        uint256 sealDelay,
        uint256 forceSealDelay
    );
    event Unpublished(uint256 indexed batchId, address indexed by);

    event Confirmed(
        uint256 indexed batchId,
        address indexed account,
        uint256 amount,
        uint256 confirmedAddrCount,
        uint256 confirmedAmount
    );
    event ConfirmationRevoked(
        uint256 indexed batchId,
        address indexed account,
        uint256 amount,
        uint256 confirmedAddrCount,
        uint256 confirmedAmount
    );
    event Sealed(
        uint256 indexed batchId,
        bool forced,
        address indexed by,
        uint256 sealedAt,
        uint256 confirmedAddrCount,
        uint256 confirmedAmount,
        string reason
    );

    event Funded(uint256 indexed batchId, address indexed from, uint256 amount);

    event Payment(uint256 indexed batchId, uint256 index, address indexed to, uint256 amount);
    event PaymentFailed(uint256 indexed batchId, uint256 index, address indexed to, uint256 amount);
    event Progress(
        uint256 indexed batchId,
        uint256 nextIndex,
        uint256 paidCount,
        uint256 paidAmount,
        uint256 failedCount,
        uint256 failedAmount
    );
    event Executed(
        uint256 indexed batchId,
        uint256 paidCount,
        uint256 paidAmount,
        uint256 failedCount,
        uint256 failedAmount
    );
    event Unsealed(uint256 indexed batchId, address indexed by, uint256 refundedJ, uint256 refundedWJ);
    event Cancelled(uint256 indexed batchId, address indexed by, uint256 refundedJ, uint256 refundedWJ);
    event Swept(uint256 indexed batchId, address indexed to, uint256 wjAmount, uint256 jAmount);

    // ---------------------------------------------------------------------
    // 修饰符
    // ---------------------------------------------------------------------

    modifier onlyOwner() {
        require(msg.sender == owner, "CorePoWHAirdrop: not owner");
        _;
    }

    modifier nonReentrant() {
        require(_lock == 1, "CorePoWHAirdrop: reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    // ---------------------------------------------------------------------
    // 构造
    // ---------------------------------------------------------------------

    /// @param owner_ 创世多签合约地址
    /// @param wj_ WJ 合约地址
    /// @param recorders_ 初始录入人名单
    constructor(address owner_, address wj_, address[] memory recorders_) {
        require(owner_ != address(0), "owner zero");
        require(wj_ != address(0), "wj zero");
        owner = owner_;
        wj = wj_;

        for (uint256 i = 0; i < recorders_.length; i++) {
            require(recorders_[i] != address(0), "recorder zero");
            isRecorder[recorders_[i]] = true;
            emit RecorderAdded(recorders_[i]);
        }
    }

    // ---------------------------------------------------------------------
    // 角色与参数管理（owner）
    // ---------------------------------------------------------------------

    function addRecorder(address account) external onlyOwner {
        require(account != address(0), "recorder zero");
        isRecorder[account] = true;
        emit RecorderAdded(account);
    }

    function removeRecorder(address account) external onlyOwner {
        isRecorder[account] = false;
        emit RecorderRemoved(account);
    }

    /// @notice 调整确认阈值（bps）。只影响之后 publish 的批次。
    function setConfirmThresholds(uint256 addrThresholdBps_, uint256 amountThresholdBps_)
        external
        onlyOwner
    {
        require(addrThresholdBps_ > 0 && addrThresholdBps_ <= BPS_DENOMINATOR, "bad addr bps");
        require(amountThresholdBps_ > 0 && amountThresholdBps_ <= BPS_DENOMINATOR, "bad amount bps");
        addrThresholdBps = addrThresholdBps_;
        amountThresholdBps = amountThresholdBps_;
        emit ConfirmThresholdsSet(addrThresholdBps_, amountThresholdBps_);
    }

    /// @notice 调整 seal 延时与 forceSeal 等待期。只影响之后 publish 的批次。
    function setDelays(uint256 sealDelay_, uint256 forceSealDelay_) external onlyOwner {
        require(sealDelay_ > 0 && sealDelay_ <= 365 days, "bad seal delay");
        require(forceSealDelay_ > 0 && forceSealDelay_ <= 365 days, "bad force seal delay");
        sealDelay = sealDelay_;
        forceSealDelay = forceSealDelay_;
        emit DelaysSet(sealDelay_, forceSealDelay_);
    }

    // ---------------------------------------------------------------------
    // 录入（录入人）
    // ---------------------------------------------------------------------

    /// @notice 开新期（Draft）。要求当前无活跃批次、合约内 J/WJ 余额均为 0（天然串行）
    function openBatch() external returns (uint256 batchId) {
        require(isRecorder[msg.sender], "not recorder");
        require(activeBatchId == 0, "active batch exists");
        require(address(this).balance == 0, "J not zero");
        require(IWJToken(wj).balanceOf(address(this)) == 0, "WJ not zero");

        batchId = ++nextBatchId;
        Batch storage b = _batches[batchId];
        b.state = BatchState.Draft;
        b.recorder = msg.sender;
        emit BatchOpened(batchId, msg.sender);
    }

    /// @notice 分批追加明细。仅本期录入人、仅 Draft 阶段。
    function appendEntries(uint256 batchId, address[] calldata tos, uint256[] calldata amounts)
        external
    {
        require(tos.length == amounts.length, "length mismatch");
        require(tos.length > 0 && tos.length <= MAX_ENTRIES_PER_APPEND, "bad batch size");

        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Draft, "not draft");
        require(msg.sender == b.recorder, "not batch recorder");
        require(isRecorder[msg.sender], "not recorder");

        uint256 start = b.count;
        for (uint256 i = 0; i < tos.length; i++) {
            address to = tos[i];
            uint256 amount = amounts[i];
            require(to != address(0), "recipient zero");
            // WJ.transfer 对 address(0) / WJ 合约本身会触发「解包退回调用方」，对本体合约则只是内部记账；
            // 两者都会让 Payment 成功但资金未到账、最终余额校验 revert，故录入阶段直接拒绝。
            require(to != address(this) && to != wj, "recipient is contract");
            require(amount > 0, "amount zero");
            require(!_seen[batchId][to], "duplicate recipient");
            _seen[batchId][to] = true;
            _entryIndexPlusOne[batchId][to] = b.entries.length + 1;
            b.entries.push(Entry({to: to, amount: amount}));
            b.total += amount;
        }
        b.count = start + tos.length;
        emit EntriesAppended(batchId, start, tos.length, b.total);
    }

    /// @notice 清空 Draft 阶段明细（录错时重来；不改变 batchId）
    function clearEntries(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Draft, "not draft");
        require(msg.sender == b.recorder, "not batch recorder");
        require(isRecorder[msg.sender], "not recorder");

        address[] memory old = new address[](b.entries.length);
        for (uint256 i = 0; i < b.entries.length; i++) {
            old[i] = b.entries[i].to;
        }
        delete b.entries;
        for (uint256 i = 0; i < old.length; i++) {
            _seen[batchId][old[i]] = false;
            _entryIndexPlusOne[batchId][old[i]] = 0;
        }
        b.total = 0;
        b.count = 0;
        emit EntriesCleared(batchId);
    }

    // ---------------------------------------------------------------------
    // 发布 / 撤回发布（录入人）
    // ---------------------------------------------------------------------

    /// @notice 录入人发布本期：数据冻结为不可变，开始确认期。无需 owner 介入。
    function publish(uint256 batchId, bytes32 dataHash, string calldata dataUri) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Draft, "not draft");
        require(msg.sender == b.recorder, "not batch recorder");
        require(isRecorder[msg.sender], "not recorder");
        require(activeBatchId == 0, "active batch exists");
        require(address(this).balance == 0, "J not zero");
        require(IWJToken(wj).balanceOf(address(this)) == 0, "WJ not zero");
        require(b.count > 0 && b.total > 0, "empty batch");
        require(b.count == b.entries.length, "count mismatch");

        b.dataHash = dataHash;
        b.dataUri = dataUri;
        b.publishedAt = block.timestamp;
        b.addrThresholdBps = addrThresholdBps;
        b.amountThresholdBps = amountThresholdBps;
        b.sealDelay = sealDelay;
        b.forceSealDelay = forceSealDelay;
        b.confirmEpoch += 1;
        b.confirmedAddrCount = 0;
        b.confirmedAmount = 0;
        b.state = BatchState.Confirming;
        activeBatchId = batchId;

        emit Published(
            batchId,
            msg.sender,
            b.total,
            b.count,
            dataHash,
            dataUri,
            b.addrThresholdBps,
            b.amountThresholdBps,
            b.sealDelay,
            b.forceSealDelay
        );
    }

    /// @notice 封存前由录入人撤回发布，退回 Draft 重新修订（清空确认记录）。
    function unpublish(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Confirming, "not confirming");
        require(msg.sender == b.recorder, "not batch recorder");
        require(isRecorder[msg.sender], "not recorder");
        require(activeBatchId == batchId, "not active batch");

        b.state = BatchState.Draft;
        b.confirmEpoch += 1;
        b.confirmedAddrCount = 0;
        b.confirmedAmount = 0;
        b.publishedAt = 0;
        b.dataHash = bytes32(0);
        b.dataUri = "";
        activeBatchId = 0;

        emit Unpublished(batchId, msg.sender);
    }

    // ---------------------------------------------------------------------
    // 接收人确认 / 自动封存
    // ---------------------------------------------------------------------

    /// @notice 名单内接收地址确认自己的条目（地址 + 金额）。达到双阈值即在同一 tx 内自动 seal。
    function confirm(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Confirming, "not confirming");
        require(_entryIndexPlusOne[batchId][msg.sender] != 0, "not recipient");
        require(_confirmedEpoch[batchId][msg.sender] != b.confirmEpoch, "already confirmed");

        uint256 idx = _entryIndexPlusOne[batchId][msg.sender] - 1;
        uint256 amount = b.entries[idx].amount;
        _confirmedEpoch[batchId][msg.sender] = b.confirmEpoch;
        b.confirmedAddrCount += 1;
        b.confirmedAmount += amount;

        emit Confirmed(batchId, msg.sender, amount, b.confirmedAddrCount, b.confirmedAmount);

        if (_thresholdMet(b)) {
            _seal(batchId, b, msg.sender, false, "");
        }
    }

    /// @notice 封存前撤销自己的确认。
    function revokeConfirmation(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Confirming, "not confirming");
        require(_confirmedEpoch[batchId][msg.sender] == b.confirmEpoch, "not confirmed");

        uint256 idx = _entryIndexPlusOne[batchId][msg.sender] - 1;
        uint256 amount = b.entries[idx].amount;
        _confirmedEpoch[batchId][msg.sender] = 0;
        b.confirmedAddrCount -= 1;
        b.confirmedAmount -= amount;

        emit ConfirmationRevoked(
            batchId, msg.sender, amount, b.confirmedAddrCount, b.confirmedAmount
        );
    }

    /// @notice 达到阈值时任何人可触发封存（通常 confirm() 已自动触发）。
    function trySeal(uint256 batchId) external {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Confirming, "not confirming");
        require(_thresholdMet(b), "threshold not met");
        _seal(batchId, b, msg.sender, false, "");
    }

    /// @notice owner 兜底强制封存：publish 满 forceSealDelay 后仍达不到阈值时使用。
    ///         forceSeal 之后同样要走 sealDelay，不直接放行。
    function forceSeal(uint256 batchId, string calldata reason) external onlyOwner {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Confirming, "not confirming");
        require(block.timestamp >= b.publishedAt + b.forceSealDelay, "force seal too early");
        _seal(batchId, b, msg.sender, true, reason);
    }

    function _thresholdMet(Batch storage b) private view returns (bool) {
        return b.confirmedAddrCount * BPS_DENOMINATOR >= b.count * b.addrThresholdBps
            && b.confirmedAmount * BPS_DENOMINATOR >= b.total * b.amountThresholdBps;
    }

    function _seal(
        uint256 batchId,
        Batch storage b,
        address by,
        bool forced,
        string memory reason
    ) private {
        b.state = BatchState.Sealed;
        b.sealedAt = block.timestamp;
        b.forcedSeal = forced;
        emit Sealed(
            batchId,
            forced,
            by,
            block.timestamp,
            b.confirmedAddrCount,
            b.confirmedAmount,
            reason
        );
    }

    // ---------------------------------------------------------------------
    // 资金入口
    // ---------------------------------------------------------------------

    /// @notice 预算 J 的唯一合法入口：仅 Sealed 阶段、转入前余额为 0、金额严格等于当期 total。
    receive() external payable {
        require(address(this).balance == msg.value, "contract not empty");
        uint256 batchId = activeBatchId;
        require(batchId != 0, "no active batch");
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Sealed, "not sealed");
        require(!b.funded, "already funded");
        require(msg.value == b.total, "amount != total");

        b.funded = true;
        emit Funded(batchId, msg.sender, msg.value);
    }

    // ---------------------------------------------------------------------
    // 执行（任何人，sealDelay 期满后）
    // ---------------------------------------------------------------------

    /// @notice 分片执行。首次执行时把合约内 J 整体包成 WJ；之后逐条推送，失败则跳过并 emit。
    /// @param maxEntries 本次最多处理条数（<= MAX_ENTRIES_PER_APPEND）
    function execute(uint256 batchId, uint256 maxEntries) external nonReentrant {
        require(maxEntries > 0 && maxEntries <= MAX_ENTRIES_PER_APPEND, "bad maxEntries");

        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Sealed, "not sealed");
        require(block.timestamp >= b.sealedAt + b.sealDelay, "seal delay");
        require(b.funded, "not funded");

        uint256 jBal = address(this).balance;
        if (jBal > 0) {
            IWJToken(wj).deposit{value: jBal}();
        }

        uint256 remaining = b.total - b.paidAmount;
        require(IWJToken(wj).balanceOf(address(this)) >= remaining, "insufficient balance");

        uint256 idx = b.nextIndex;
        uint256 limit = idx + maxEntries;
        if (limit > b.count) limit = b.count;

        while (idx < limit) {
            Entry memory e = b.entries[idx];
            bool ok;
            try IWJToken(wj).transfer(e.to, e.amount) returns (bool sent) {
                ok = sent;
            } catch {
                ok = false;
            }
            if (ok) {
                b.paidCount += 1;
                b.paidAmount += e.amount;
                emit Payment(batchId, idx, e.to, e.amount);
            } else {
                b.failedCount += 1;
                b.failedAmount += e.amount;
                emit PaymentFailed(batchId, idx, e.to, e.amount);
            }
            idx += 1;
        }

        b.nextIndex = idx;

        if (idx == b.count) {
            // 全部处理完：无失败则要求彻底清零；有失败则留余额待 owner sweep
            if (b.failedAmount == 0) {
                require(IWJToken(wj).balanceOf(address(this)) == 0, "WJ dust");
                require(address(this).balance == 0, "J dust");
                activeBatchId = 0;
            }
            b.state = BatchState.Executed;
            emit Executed(batchId, b.paidCount, b.paidAmount, b.failedCount, b.failedAmount);
        } else {
            emit Progress(
                batchId, idx, b.paidCount, b.paidAmount, b.failedCount, b.failedAmount
            );
        }
    }

    // ---------------------------------------------------------------------
    // owner 异常出口
    // ---------------------------------------------------------------------

    /// @notice 撤销封存：退回 Draft 让录入人修订。仅封存后、首次 execute 前可用。
    ///         清空确认记录；若已收到转入的 J/WJ，原路退回 owner。
    function unseal(uint256 batchId) external onlyOwner nonReentrant {
        Batch storage b = _batches[batchId];
        require(b.state == BatchState.Sealed, "not sealed");
        require(b.nextIndex == 0 && b.paidCount == 0 && b.failedCount == 0, "execution started");

        uint256 refundedJ = address(this).balance;
        uint256 refundedWJ = IWJToken(wj).balanceOf(address(this));
        if (refundedWJ > 0) {
            IWJToken(wj).withdrawTo(payable(owner), refundedWJ);
        }
        if (refundedJ > 0) {
            (bool ok, ) = payable(owner).call{value: refundedJ}("");
            require(ok, "refund failed");
        }

        b.state = BatchState.Draft;
        b.confirmEpoch += 1;
        b.confirmedAddrCount = 0;
        b.confirmedAmount = 0;
        b.publishedAt = 0;
        b.sealedAt = 0;
        b.forcedSeal = false;
        b.funded = false;
        b.dataHash = bytes32(0);
        b.dataUri = "";
        activeBatchId = 0;

        emit Unsealed(batchId, msg.sender, refundedJ, refundedWJ);
    }

    /// @notice 取消本期：Confirmation/Sealed 阶段且尚未开始执行时可调用；已转入资金自动退回 owner。
    function cancel(uint256 batchId) external onlyOwner nonReentrant {
        Batch storage b = _batches[batchId];
        require(
            b.state == BatchState.Confirming || b.state == BatchState.Sealed,
            "not cancellable"
        );
        require(b.nextIndex == 0 && b.paidCount == 0 && b.failedCount == 0, "execution started");

        uint256 refundedJ = address(this).balance;
        uint256 refundedWJ = IWJToken(wj).balanceOf(address(this));
        if (refundedWJ > 0) {
            IWJToken(wj).withdrawTo(payable(owner), refundedWJ);
        }
        if (refundedJ > 0) {
            (bool ok, ) = payable(owner).call{value: refundedJ}("");
            require(ok, "refund failed");
        }

        b.state = BatchState.Cancelled;
        activeBatchId = 0;
        emit Cancelled(batchId, msg.sender, refundedJ, refundedWJ);
    }

    /// @notice 回收余额：
    ///         1) 已 Executed 且有失败地址留下的余额（下一期补发）；
    ///         2) 封存后超过 sealDelay + EXECUTION_TIMEOUT 仍未被执行的批次（作废并回收）。
    function sweep(uint256 batchId) external onlyOwner nonReentrant {
        Batch storage b = _batches[batchId];
        bool leftovers = (b.state == BatchState.Executed && activeBatchId == batchId);
        bool timedOut = (b.state == BatchState.Sealed
            && block.timestamp >= b.sealedAt + b.sealDelay + EXECUTION_TIMEOUT);
        require(leftovers || timedOut, "not sweepable");

        if (timedOut) {
            b.state = BatchState.Cancelled;
            emit Cancelled(batchId, msg.sender, 0, 0);
        }

        uint256 wjBal = IWJToken(wj).balanceOf(address(this));
        uint256 jBal = address(this).balance;
        if (wjBal > 0) {
            IWJToken(wj).withdrawTo(payable(owner), wjBal);
        }
        if (jBal > 0) {
            (bool ok, ) = payable(owner).call{value: jBal}("");
            require(ok, "J sweep failed");
        }
        activeBatchId = 0;
        emit Swept(batchId, owner, wjBal, jBal);
    }

    // ---------------------------------------------------------------------
    // 只读查询
    // ---------------------------------------------------------------------

    function getBatchBasic(uint256 batchId) external view returns (BatchView memory v) {
        Batch storage b = _batches[batchId];
        v = BatchView({
            state: b.state,
            recorder: b.recorder,
            total: b.total,
            count: b.count,
            nextIndex: b.nextIndex,
            paidCount: b.paidCount,
            paidAmount: b.paidAmount,
            failedCount: b.failedCount,
            failedAmount: b.failedAmount,
            publishedAt: b.publishedAt,
            sealedAt: b.sealedAt,
            funded: b.funded,
            forcedSeal: b.forcedSeal,
            dataHash: b.dataHash,
            addrThresholdBps: b.addrThresholdBps,
            amountThresholdBps: b.amountThresholdBps,
            sealDelay: b.sealDelay,
            forceSealDelay: b.forceSealDelay,
            confirmedAddrCount: b.confirmedAddrCount,
            confirmedAmount: b.confirmedAmount
        });
    }

    function getBatchUri(uint256 batchId) external view returns (string memory) {
        return _batches[batchId].dataUri;
    }

    /// @notice 分页读取明细（工具页 / 对账脚本用）
    function getEntries(uint256 batchId, uint256 start, uint256 limit)
        external
        view
        returns (address[] memory tos, uint256[] memory amounts)
    {
        Batch storage b = _batches[batchId];
        uint256 n = b.count;
        if (start >= n) {
            return (new address[](0), new uint256[](0));
        }
        uint256 end = start + limit;
        if (end > n) end = n;
        uint256 len = end - start;
        tos = new address[](len);
        amounts = new uint256[](len);
        for (uint256 i = 0; i < len; i++) {
            Entry storage e = b.entries[start + i];
            tos[i] = e.to;
            amounts[i] = e.amount;
        }
    }

    /// @notice 查询某地址在本期的条目与确认状态（前端工具用）
    function getEntryOf(uint256 batchId, address account)
        external
        view
        returns (bool exists, uint256 amount, bool confirmed)
    {
        uint256 idxPlus = _entryIndexPlusOne[batchId][account];
        if (idxPlus == 0) {
            return (false, 0, false);
        }
        Batch storage b = _batches[batchId];
        exists = true;
        amount = b.entries[idxPlus - 1].amount;
        confirmed = b.confirmEpoch != 0 && _confirmedEpoch[batchId][account] == b.confirmEpoch;
    }

    function hasConfirmed(uint256 batchId, address account) external view returns (bool) {
        Batch storage b = _batches[batchId];
        return b.confirmEpoch != 0 && _confirmedEpoch[batchId][account] == b.confirmEpoch;
    }

    /// @notice 期次是否可执行（工具页 precheck）
    function isExecutable(uint256 batchId) external view returns (bool) {
        Batch storage b = _batches[batchId];
        return b.state == BatchState.Sealed
            && b.funded
            && block.timestamp >= b.sealedAt + b.sealDelay
            && b.nextIndex < b.count;
    }
}
