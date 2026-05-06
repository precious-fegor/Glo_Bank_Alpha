const express = require('express');
const router = express.Router();

const {
  createAccount,
  getMyAccount,
  getBalance,
  nameEnquiry,
} = require('../controllers/account.controller');
const { protect, requireKYC } = require('../middleware/auth.middleware');

// All account routes require authentication
router.use(protect);

// POST /api/accounts/create — creates NIBSS-backed account
router.post('/create', requireKYC, createAccount);

// GET /api/accounts/me — get own account details
router.get('/me', getMyAccount);

// GET /api/accounts/balance — get own balance (live from NIBSS)
router.get('/balance', getBalance);

// GET /api/accounts/name-enquiry/:accountNumber — look up any account holder name
router.get('/name-enquiry/:accountNumber', nameEnquiry);

module.exports = router;