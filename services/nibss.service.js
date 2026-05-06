const axios = require('axios');

const NIBSS_BASE = process.env.NIBSS_BASE_URL || 'https://nibssbyphoenix.onrender.com';

/**
 * Creates an axios instance with the current NIBSS JWT.
 * The token is fetched fresh when needed so it stays valid.
 */
let nibssToken = null;
let nibssTokenExpiry = null;

const nibssClient = axios.create({ baseURL: NIBSS_BASE });

/**
 * Authenticate with NIBSS and cache the token (valid ~1 hour).
 */
const getNibssToken = async () => {
  const now = Date.now();
  if (nibssToken && nibssTokenExpiry && now < nibssTokenExpiry - 60_000) {
    return nibssToken; // still valid with 1-minute buffer
  }

  const { data } = await nibssClient.post('/api/auth/token', {
    apiKey: process.env.NIBSS_API_KEY,
    apiSecret: process.env.NIBSS_API_SECRET,
  });

  nibssToken = data.token;
  // Decode expiry from JWT payload (base64 middle segment)
  const payload = JSON.parse(Buffer.from(nibssToken.split('.')[1], 'base64').toString());
  nibssTokenExpiry = payload.exp * 1000;

  return nibssToken;
};

/**
 * Returns axios config with Bearer token header.
 */
const authHeader = async () => {
  const token = await getNibssToken();
  return { headers: { Authorization: ` Bearer ${token}` } };
};

// ─── Identity ────────────────────────────────────────────────────────────────

const nibssService = {
  /**
   * Validate BVN against NIBSS identity store.
   * @returns {{ valid: boolean, firstName, lastName, dob }}
   */
  async validateBVN(bvn) {
    const cfg = await authHeader();
    const { data } = await nibssClient.post('/api/validateBvn', { bvn }, cfg);
    return data;
  },

  /**
   * Validate NIN against NIBSS identity store.
   * @returns {{ valid: boolean, firstName, lastName, dob }}
   */
  async validateNIN(nin) {
    const cfg = await authHeader();
    const { data } = await nibssClient.post('/api/validateNin', { nin }, cfg);
    return data;
  },

  // ─── Account ───────────────────────────────────────────────────────────────

  /**
   * Create a customer account on NIBSS.
   * @returns {{ accountNumber, bankCode, bankName, balance }}
   */
  async createAccount(kycType, kycID, dob) {
    const cfg = await authHeader();
    const { data } = await nibssClient.post('/api/account/create', { kycType, kycID, dob }, cfg);
    return data;
  },

  /**
   * Name enquiry — resolve account number to holder name.
   */
  async nameEnquiry(accountNumber) {
    const cfg = await authHeader();
    const { data } = await nibssClient.get(` /api/account/name-enquiry/${accountNumber}`, cfg);
    return data;
  },

  /**
   * Get account balance from NIBSS.
   */
  async getBalance(accountNumber) {
    const cfg = await authHeader();
    const { data } = await nibssClient.get(` /api/account/balance/${accountNumber}`, cfg);
    return data;
  },

  // ─── Transfer ──────────────────────────────────────────────────────────────

  /**
   * Initiate a fund transfer.
   * @returns {{ transactionId, amount, from, to, status }}
   */
  async transfer(from, to, amount) {
    const cfg = await authHeader();
    const { data } = await nibssClient.post('/api/transfer', { from, to, amount: String(amount) }, cfg);
    return data;
  },

  /**
   * Query transaction status (TSQ).
   */
  async getTransactionStatus(transactionId) {
    const cfg = await authHeader();
    const { data } = await nibssClient.get(` /api/transaction/${transactionId}`, cfg);
    return data;
  },
};

module.exports = nibssService;


