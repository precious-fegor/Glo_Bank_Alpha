const Account = require('../models/account.model');
const Transaction = require('../models/transaction.model');
const nibssService = require('../services/nibss.service');

/**
 * POST /api/transactions/transfer
 * Initiates an intra-bank or inter-bank fund transfer.
 *
 * Flow:
 *  1. Confirm sender has an account
 *  2. Refresh sender balance from NIBSS
 *  3. Sufficient funds check
 *  4. Name enquiry on recipient (mandatory pre-transfer verification per NIBSS docs §5.4)
 *  5. Determine intra-bank vs inter-bank
 *  6. Execute transfer via NIBSS
 *  7. Update local balances + persist transaction records
 */
exports.transfer = async (req, res, next) => {
  try {
    const { toAccount, amount, description } = req.body;
    const customerId = req.customer._id;

    // ── 1. Confirm sender has an account ─────────────────────────────────────
    const senderAccount = await Account.findOne({ customerId });
    if (!senderAccount) {
      return res.status(404).json({ message: 'You do not have a bank account.' });
    }

    if (!senderAccount.isActive) {
      return res.status(403).json({ message: 'Your account has been suspended.' });
    }

    if (senderAccount.accountNumber === toAccount) {
      return res.status(400).json({ message: 'Cannot transfer to the same account.' });
    }

    const transferAmount = Number(amount);

    // ── 2. Refresh balance from NIBSS ─────────────────────────────────────────
    try {
      const nibssBalance = await nibssService.getBalance(senderAccount.accountNumber);
      senderAccount.balance = nibssBalance.balance;
      await senderAccount.save();
    } catch (_) {
      // Non-fatal — proceed with locally cached balance
    }

    // ── 3. Sufficient funds check ─────────────────────────────────────────────
    if (senderAccount.balance < transferAmount) {
      return res.status(400).json({
        message: 'Insufficient funds.',
        availableBalance: senderAccount.balance,
      });
    }

    // ── 4. Name enquiry — mandatory per NIBSS docs (§5.4 & §5.7 Notes) ────────
    let recipientInfo;
    try {
      recipientInfo = await nibssService.nameEnquiry(toAccount);
    } catch (err) {
      return res.status(404).json({ message: 'Recipient account not found.' });
    }

    // ── 5. Determine transfer type ────────────────────────────────────────────
    // If the recipient account exists in our local DB it's intra-bank; otherwise inter-bank
    const recipientAccount = await Account.findOne({ accountNumber: toAccount });
    const transferType = recipientAccount ? 'intra-bank' : 'inter-bank';

    const balanceBefore = senderAccount.balance;

    // ── 6. Execute NIBSS transfer ─────────────────────────────────────────────
    let nibssResult;
    try {
      nibssResult = await nibssService.transfer(
        senderAccount.accountNumber,
        toAccount,
        transferAmount
      );
    } catch (err) {
      const msg = err.response?.data?.message || err.message;

      // Persist failed transaction record for audit trail
      await Transaction.create({
        customerId,
        transactionId: ` TX-FAIL-${Date.now()}`,
        type: 'debit',
        transferType,
        fromAccount: senderAccount.accountNumber,
        toAccount,
        amount: transferAmount,
        balanceBefore,
        balanceAfter: balanceBefore,
        status: 'FAILED',
        description: description || ` Transfer to ${toAccount}`,
      });

      return res.status(400).json({ message: ` Transfer failed: ${msg}` });
    }

    // ── 7. Update local balances & persist records ────────────────────────────
    const balanceAfter = balanceBefore - transferAmount;
    senderAccount.balance = balanceAfter;
    await senderAccount.save();

    // For intra-bank: credit the recipient's local balance and record their credit leg
    if (recipientAccount) {
      const recipientBalanceBefore = recipientAccount.balance;
      recipientAccount.balance += transferAmount;
      await recipientAccount.save();

      await Transaction.create({
        customerId: recipientAccount.customerId,  // belongs to recipient — data isolation
        transactionId: ` ${nibssResult.transactionId}-CR`,
        type: 'credit',
        transferType,
        fromAccount: senderAccount.accountNumber,
        toAccount,
        amount: transferAmount,
        balanceBefore: recipientBalanceBefore,
        balanceAfter: recipientAccount.balance,
        status: nibssResult.status || 'SUCCESS',
        nibssTransactionId: nibssResult.transactionId,
        description: description || ` Transfer from ${senderAccount.accountNumber}`,
      });
    }

    // Debit record for the sender
    const txRecord = await Transaction.create({
      customerId,
      transactionId: nibssResult.transactionId,
      type: 'debit',
      transferType,
      fromAccount: senderAccount.accountNumber,
      toAccount,
      amount: transferAmount,
      balanceBefore,
      balanceAfter,
      status: nibssResult.status || 'SUCCESS',
      nibssTransactionId: nibssResult.transactionId,
      description: description || ` Transfer to ${recipientInfo.accountName}`,
    });

    res.status(200).json({
      message: 'Transfer successful.',
      transaction: {
        transactionId: txRecord.transactionId,
        amount: transferAmount,
        from: senderAccount.accountNumber,
        to: toAccount,
        recipientName: recipientInfo.accountName,
        transferType,
        status: txRecord.status,
        balanceBefore,
        balanceAfter,
        timestamp: txRecord.timestamp,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/transactions
 * Authenticated customer's own transaction history only.
 * Supports pagination (?page=1&limit=20) and filtering (?type=debit&status=SUCCESS).
 */
exports.getMyTransactions = async (req, res, next) => {
  try {
    const { page = 1, limit = 20, type, status } = req.query;

    const filter = { customerId: req.customer._id }; // strict data isolation
    if (type) filter.type = type;
    if (status) filter.status = status;

    const skip = (Number(page) - 1) * Number(limit);

    const [transactions, total] = await Promise.all([
      Transaction.find(filter)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(Number(limit))
        .lean(),
      Transaction.countDocuments(filter),
    ]);

    res.json({
      total,
      page: Number(page),
      pages: Math.ceil(total / Number(limit)),
      transactions,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/transactions/:transactionId
 * Single transaction — returns 404 if it belongs to another customer (data isolation).
 */
exports.getTransactionById = async (req, res, next) => {
  try {
    const { transactionId } = req.params;

    const transaction = await Transaction.findOne({
      transactionId,
      customerId: req.customer._id,
    });

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    // If still pending, refresh from NIBSS
    if (transaction.status === 'PENDING' && transaction.nibssTransactionId) {
      try {
        const nibssStatus = await nibssService.getTransactionStatus(transaction.nibssTransactionId);
        if (nibssStatus.status && nibssStatus.status !== transaction.status) {
          transaction.status = nibssStatus.status;
          await transaction.save();
        }
      } catch (_) {
        // Non-fatal
      }
    }

    res.json({ transaction });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/transactions/status/:nibssTransactionId
 * TSQ — queries NIBSS directly and syncs local record.
 * Only accessible to the owner of that transaction.
 */
exports.getTransactionStatus = async (req, res, next) => {
  try {
    const { nibssTransactionId } = req.params;

    const transaction = await Transaction.findOne({
      nibssTransactionId,
      customerId: req.customer._id, // ownership check
    });

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found or access denied.' });
    }

    const nibssStatus = await nibssService.getTransactionStatus(nibssTransactionId);

    if (nibssStatus.status) {
      transaction.status = nibssStatus.status;
      await transaction.save();
    }

    res.json({ nibssStatus, localRecord: transaction });
  } catch (err) {
    next(err);
  }
};