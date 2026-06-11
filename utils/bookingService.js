const crypto = require('crypto');
const Razorpay = require('razorpay');
const fs = require('fs');
const path = require('path');

/**
 * Get system tax rate from database settings
 */
async function getSystemTaxRate(conn) {
  try {
    const [[row]] = await conn.query('SELECT setting_value FROM app_settings WHERE setting_key = "tax_rate"');
    return parseFloat(row?.setting_value) || 10;
  } catch (e) {
    return 10; // Default fallback
  }
}

/**
 * Calculate total booking amounts including base fare, addons, and taxes
 */
async function calculateBookingTotals(conn, vehicle_id, pickup_date, return_date, addons_list) {
  const [[vehicle]] = await conn.query('SELECT price_per_day FROM vehicles WHERE id = ?', [vehicle_id]);
  if (!vehicle) throw new Error('Vehicle not found');
 
  // Fetch all active addons from DB
  const [dbAddons] = await conn.query('SELECT name, price_per_day FROM booking_addons WHERE is_available = TRUE');
  const addonPriceMap = {};
  dbAddons.forEach(a => { addonPriceMap[a.name] = a.price_per_day; });
 
  const start = new Date(pickup_date);
  const end = new Date(return_date);
  const days = Math.max(1, Math.ceil((end - start) / (1000 * 60 * 60 * 24)));
 
  const base_fare = days * vehicle.price_per_day;
 
  let addons_total = 0;
  if (Array.isArray(addons_list)) {
    addons_list.forEach(name => {
      if (addonPriceMap[name]) {
        addons_total += Number(addonPriceMap[name]) * days;
      }
    });
  }

  const taxRate = await getSystemTaxRate(conn);
  const tax_amount = Math.round((base_fare + addons_total) * (taxRate / 100));
  const refundable_deposit = 1000;
  const total_amount = base_fare + addons_total + tax_amount + refundable_deposit;

  return {
    base_amount: base_fare,
    tax_amount,
    total_amount,
    addons_amount: addons_total,
    refundable_deposit,
    days
  };
}

/**
 * Check if a vehicle is available for a given date range
 */
async function checkVehicleAvailability(conn, vehicle_id, pickup_date, return_date, excludeBookingId = null) {
  // 1. Check against existing bookings
  let bookingQuery = `
    SELECT COUNT(*) AS conflict_count 
    FROM bookings 
    WHERE vehicle_id = ? 
      AND status NOT IN ('cancelled', 'completed')
      AND (pickup_date < ? AND return_date > ?)
  `;

  const bookingParams = [vehicle_id, return_date, pickup_date];
  if (excludeBookingId) {
    bookingQuery += ' AND id != ?';
    bookingParams.push(excludeBookingId);
  }

  const [[bookingResult]] = await conn.query(bookingQuery, bookingParams);
  if (bookingResult.conflict_count > 0) return false;

  // 2. Check against partner-blocked dates (unavailability)
  const unavailabilityQuery = `
    SELECT COUNT(*) AS conflict_count 
    FROM vehicle_unavailability 
    WHERE vehicle_id = ? 
      AND (start_date < ? AND end_date > ?)
  `;
  const [[unavailabilityResult]] = await conn.query(unavailabilityQuery, [vehicle_id, return_date, pickup_date]);
  
  return unavailabilityResult.conflict_count === 0;
}

/**
 * Verify Razorpay payment signature
 */
function verifyRazorpaySignature(orderId, paymentId, signature) {
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const body = `${orderId}|${paymentId}`;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
  return expected === signature;
}

/**
 * Check if payment method is "Pay at Pickup"
 */
function isPayAtPickupMethod(method) {
  return method === 'cash_pickup' || method === 'pickup_cash' || method === 'pickup_pos';
}

/**
 * Resolve and verify payment fields based on method
 */
function resolvePaymentFields(body) {
  const PAYMENT_METHODS = new Set(['upi', 'card', 'netbanking', 'cash_pickup', 'pickup_cash', 'pickup_pos']);
  const payment_method = PAYMENT_METHODS.has(body.payment_method) ? body.payment_method : 'pickup_cash';
  const razorpayConfigured = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

  if (isPayAtPickupMethod(payment_method)) {
    return {
      payment_method,
      payment_status: 'pay_at_pickup',
      payment_reference: null,
      razorpay_order_id: null
    };
  }

  if (!razorpayConfigured) {
    const err = new Error('Online payment is currently unavailable. Please choose "Pay at Pickup".');
    err.code = 'PAYMENT_REQUIRED';
    throw err;
  }

  const pid = (body.razorpay_payment_id || '').trim();
  const oid = (body.razorpay_order_id || '').trim();
  const sig = (body.razorpay_signature || '').trim();

  if (!pid || !oid || !sig) {
    const err = new Error('Payment did not complete. Please finish Razorpay checkout.');
    err.code = 'PAYMENT_REQUIRED';
    throw err;
  }

  if (!verifyRazorpaySignature(oid, pid, sig)) {
    const err = new Error('Payment verification failed. Please try again.');
    err.code = 'PAYMENT_VERIFY';
    throw err;
  }

  return {
    payment_method,
    payment_status: 'paid',
    payment_reference: pid,
    razorpay_order_id: oid
  };
}

/**
 * Process commission and partner share for a completed booking
 * @param {Object} connection - MySQL connection or pool
 * @param {number} bookingId - The booking ID to process
 * @returns {Promise<number|null>} - The payment record ID or null
 */
async function processBookingCommission(connection, bookingId) {
  // 1. Fetch booking details with partner info
  // COMMISSION LOGIC: We calculate commission ONLY on (base_amount + addons_amount).
  // Tax and Refundable Deposit are excluded from commission.
  const [[booking]] = await connection.query(
    `SELECT b.id, b.total_amount, b.base_amount, b.addons_amount, b.tax_amount, b.refundable_deposit, 
            b.payment_method, v.partner_id, pa.commission_rate
     FROM bookings b
     JOIN vehicles v ON b.vehicle_id = v.id
     LEFT JOIN partner_applications pa ON v.partner_id = pa.id
     WHERE b.id = ?`,
    [bookingId]
  );

  if (!booking || !booking.partner_id) return null;

  // 2. Check if payment already exists to prevent duplication
  const [[existingPayment]] = await connection.query('SELECT id FROM payments WHERE booking_id = ?', [bookingId]);
  if (existingPayment) return existingPayment.id;

  // 3. Get commission rate (Partner specific -> Global Settings -> 15% fallback)
  let commissionRatePct = 15.00;
  if (booking.commission_rate !== null && booking.commission_rate !== undefined) {
    commissionRatePct = parseFloat(booking.commission_rate);
  } else {
    try {
      const [[globalRate]] = await connection.query('SELECT setting_value FROM app_settings WHERE setting_key = "commission_rate"');
      if (globalRate) commissionRatePct = parseFloat(globalRate.setting_value);
    } catch (e) {
      console.warn('[Commission] Failed to fetch global rate, using 15% fallback');
    }
  }

  const commissionMultiplier = commissionRatePct / 100;
  
  // COMMISSIONABLE AMOUNT = Base Fare + Addons
  const baseAmount = parseFloat(booking.base_amount) || 0;
  const addonsAmount = parseFloat(booking.addons_amount) || 0;
  const commissionableAmount = baseAmount + addonsAmount;
  
  const totalAmount = parseFloat(booking.total_amount) || 0;
  const systemCommission = commissionableAmount * commissionMultiplier;
  const partnerShare = totalAmount - systemCommission;

  // 4. Payout status depends on payment method
  const isCOD = (booking.payment_method === 'pickup_cash' || booking.payment_method === 'cash_pickup' || booking.payment_method === 'pickup_pos');
  const payoutStatus = isCOD ? 'collected_by_partner' : 'pending';

  const [result] = await connection.query(
    `INSERT INTO payments (booking_id, partner_id, total_amount, system_commission, commission_rate, partner_share, payout_status, payment_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [booking.id, booking.partner_id, totalAmount, systemCommission, commissionRatePct, partnerShare, payoutStatus, booking.payment_method]
  );

  // Trigger Invoice Generation
  const invoiceService = require('./invoiceService');
  await invoiceService.generateInvoicesForBooking(connection, booking.id);

  return result.insertId;
}

/**
 * Check if a vehicle's documents are currently valid
 * @param {Object} vehicle - Vehicle object with rc_front, insurance_expiry, etc.
 * @returns {Object} - { isValid: boolean, issues: string[] }
 */
function checkVehicleDocumentValidity(vehicle) {
  const issues = [];
  const now = new Date();

  if (!vehicle.rc_front) issues.push('RC Front missing');
  if (!vehicle.rc_back) issues.push('RC Back missing');
  
  if (!vehicle.insurance_copy) {
    issues.push('Insurance copy missing');
  } else if (vehicle.insurance_expiry && new Date(vehicle.insurance_expiry) < now) {
    issues.push('Insurance expired');
  }

  if (!vehicle.puc_copy) {
    issues.push('PUC copy missing');
  } else if (vehicle.puc_expiry && new Date(vehicle.puc_expiry) < now) {
    issues.push('PUC expired');
  }

  if (vehicle.document_status !== 'verified') {
    issues.push('Documents not verified by admin');
  }

  return {
    isValid: issues.length === 0,
    issues
  };
}

module.exports = {
  getSystemTaxRate,
  calculateBookingTotals,
  checkVehicleAvailability,
  verifyRazorpaySignature,
  isPayAtPickupMethod,
  resolvePaymentFields,
  processBookingCommission,
  checkVehicleDocumentValidity
};
