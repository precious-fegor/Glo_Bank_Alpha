const Account = require('../models/account.model');
const Customer = require('../models/customer.model');
const nibssService = require('../services/nibss.service');

/**
 * POST /api/accounts/create
 * Creates a NIBSS-backed account for the authenticated, KYC-verified customer.
 * Each customer is limited to one account.
 */
exports.createAccount = async (req, res, next) => {
  try {
    const customer = req.customer;

    // Enforce one account per customer
    const existingAccount = await Account.findOne({ customerId: customer._id });
    if (existingAccount) {
      return res.status(409).json({
        message: 'You already have a bank account. Only one account is allowed per customer.',
        accountNumber: existingAccount.accountNumber,
      });
    }

    // Ensure KYC was verified during registration
    if (!customer.kycVerified) {
      return res.status(403).json({ message: 'KYC verification is required before account creation.' });
    }

    // Call NIBSS to create account
    let nibssAccount;
    try {
      nibssAccount = await nibssService.createAccount(customer.kycType, customer.kycID, customer.dob);
    } catch (err) {
      const msg = err.response?.data?.message || err.message;
      return res.status(400).json({ message: ` NIBSS account creation failed: ${msg}` });
    }

    // Persist account locally
    const account = await Account.create({
      customerId: customer._id,
      accountNumber: nibssAccount.accountNumber,
      accountName: ` ${customer.firstName} ${customer.lastName}`,
      bankCode: nibssAccount.bankCode,
      bankName: nibssAccount.bankName,
      balance: nibssAccount.balance ?? 15000,
    });

    // Mark onboarding as complete
    await Customer.findByIdAndUpdate(customer._id, { onboardingStatus: 'completed' });

    res.status(201).json({
      message: 'Account created successfully.',
      account: {
        accountNumber: account.accountNumber,
        accountName: account.accountName,
        bankCode: account.bankCode,
        bankName: account.bankName,
        balance: account.balance,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/accounts/me
 * Returns the authenticated customer's own account details.
 */
exports.getMyAccount = async (req, res, next) => {
  try {
    const account = await Account.findOne({ customerId: req.customer._id });
    if (!account) {
      return res.status(404).json({ message: 'No account found. Please create an account first.' });
    }

    // Refresh balance from NIBSS
    try {
      const nibssBalance = await nibssService.getBalance(account.accountNumber);
      account.balance = nibssBalance.balance;
      await account.save();
    } catch (_) {
      // Non-fatal — return cached balance if NIBSS call fails
    }

    res.json({ account });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/accounts/balance
 * Returns just the account balance (refreshed from NIBSS).
 */
exports.getBalance = async (req, res, next) => {
  try {
    const account = await Account.findOne({ customerId: req.customer._id });
    if (!account) {
      return res.status(404).json({ message: 'Account not found.' });
    }

    const nibssBalance = await nibssService.getBalance(account.accountNumber);
    account.balance = nibssBalance.balance;
    await account.save();

    res.json({
      accountNumber: account.accountNumber,
      balance: account.balance,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/accounts/name-enquiry/:accountNumber
 * Public-ish: authenticated customers can look up any account number.
 * Used to verify a recipient before transfer.
 */
exports.nameEnquiry = async (req, res, next) => {
  try {
    const { accountNumber } = req.params;

    if (!/^\d{10}$/.test(accountNumber)) {
      return res.status(422).json({ message: 'Account number must be exactly 10 digits.' });
    }

    const result = await nibssService.nameEnquiry(accountNumber);
    res.json(result);
  } catch (err) {
    next(err);
  }
};