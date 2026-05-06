const Customer = require('../models/customer.model');
const nibssService = require('../services/nibss.service');
const { sendTokenResponse } = require('../utils/jwt.utils');

/**
 * POST /api/auth/register
 * Step 1 of onboarding: collect customer details + verify KYC via NIBSS.
 * Creates the customer record but marks onboardingStatus = 'verified'
 * (account creation is the final step).
 */
exports.register = async (req, res, next) => {
  try {
    const { firstName, lastName, email, phone, password, dob, kycType, kycID } = req.body;

    // Reject if email already used
    const existing = await Customer.findOne({ email });
    if (existing) {
      return res.status(409).json({ message: 'Email already registered.' });
    }

    // ── KYC Verification via NIBSS ────────────────────────────────────────────
    let kycData;
    try {
      if (kycType === 'bvn') {
        kycData = await nibssService.validateBVN(kycID);
      } else {
        kycData = await nibssService.validateNIN(kycID);
      }
    } catch (nibssErr) {
      return res.status(400).json({
        message: ` KYC validation failed: ${nibssErr.response?.data?.message || nibssErr.message}`,
      });
    }

    if (!kycData.valid) {
      return res.status(400).json({ message: ` ${kycType.toUpperCase()} not found in NIBSS records.` });
    }

    // Cross-check name and DOB returned from NIBSS against what customer supplied
    const nibssFirst = (kycData.firstName || '').toLowerCase().trim();
    const nibssLast = (kycData.lastName || '').toLowerCase().trim();
    const suppliedFirst = firstName.toLowerCase().trim();
    const suppliedLast = lastName.toLowerCase().trim();

    if (nibssFirst !== suppliedFirst || nibssLast !== suppliedLast) {
      return res.status(400).json({
        message: 'Name does not match the identity on record. Please use your legal name.',
      });
    }

    if (kycData.dob !== dob) {
      return res.status(400).json({
        message: 'Date of birth does not match the identity on record.',
      });
    }

    // ── Create Customer ───────────────────────────────────────────────────────
    const customer = await Customer.create({
      firstName,
      lastName,
      email,
      phone,
      password,
      dob,
      kycType,
      kycID,
      kycVerified: true,
      onboardingStatus: 'verified',
    });

    sendTokenResponse(customer, 201, res, {
      message: 'Registration successful. Please create your bank account to complete onboarding.',
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/auth/login
 */
exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const customer = await Customer.findOne({ email }).select('+password');
    if (!customer || !(await customer.comparePassword(password))) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    if (!customer.isActive) {
      return res.status(403).json({ message: 'Account has been deactivated.' });
    }

    sendTokenResponse(customer, 200, res, { message: 'Login successful.' });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/auth/me
 * Returns the currently authenticated customer's profile.
 */
exports.getMe = async (req, res) => {
  res.json({ customer: req.customer });
};