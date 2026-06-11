const Razorpay = require('razorpay');
const conn = require('../conn');

const rzp = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

/**
 * Sync partner as a Razorpay Contact and Fund Account
 * @param {Object} connection - MySQL connection
 * @param {number} partnerId - The partner ID
 */
async function syncPartnerWithRazorpay(connection, partnerId) {
  const [[partner]] = await connection.query(
    `SELECT pa.*, u.full_name, u.email 
     FROM partner_applications pa 
     JOIN users u ON pa.user_id = u.id 
     WHERE pa.id = ?`,
    [partnerId]
  );

  if (!partner) throw new Error('Partner not found');

  let contactId = partner.razorpay_contact_id;
  let fundAccountId = partner.razorpay_fund_account_id;

  // 1. Create Contact if not exists
  if (!contactId) {
    try {
      const contact = await rzp.contacts.create({
        name: partner.business_name || partner.full_name,
        email: partner.email,
        contact: partner.phone,
        type: 'vendor',
        reference_id: `partner_${partner.id}`
      });
      contactId = contact.id;
      await connection.query('UPDATE partner_applications SET razorpay_contact_id = ? WHERE id = ?', [contactId, partnerId]);
    } catch (err) {
      console.error('Error creating Razorpay contact:', err);
      throw new Error(`Razorpay Contact Error: ${err.description || err.message}`);
    }
  }

  // 2. Create Fund Account if not exists
  if (!fundAccountId && contactId) {
    try {
      const fundAccount = await rzp.fundAccount.create({
        contact_id: contactId,
        account_type: 'bank_account',
        bank_account: {
          name: partner.account_holder || partner.full_name,
          ifsc: partner.ifsc_code,
          account_number: partner.account_no
        }
      });
      fundAccountId = fundAccount.id;
      await connection.query('UPDATE partner_applications SET razorpay_fund_account_id = ? WHERE id = ?', [fundAccountId, partnerId]);
    } catch (err) {
      console.error('Error creating Razorpay fund account:', err);
      throw new Error(`Razorpay Fund Account Error: ${err.description || err.message}`);
    }
  }

  return { contactId, fundAccountId };
}

/**
 * Process a payout for a specific payment record
 * @param {Object} connection - MySQL connection
 * @param {number} paymentId - The payment record ID
 */
async function processAutomatedPayout(connection, paymentId) {
  const [[payment]] = await connection.query(
    `SELECT p.*, pa.id AS partner_app_id, b.booking_code
     FROM payments p
     JOIN partner_applications pa ON p.partner_id = pa.id
     JOIN bookings b ON p.booking_id = b.id
     WHERE p.id = ?`,
    [paymentId]
  );

  if (!payment) throw new Error('Payment record not found');
  if (payment.payout_status === 'paid') throw new Error('Payout already processed');

  try {
    // Sync partner details first
    const { fundAccountId } = await syncPartnerWithRazorpay(connection, payment.partner_app_id);

    if (!fundAccountId) throw new Error('Failed to obtain Fund Account ID');

    // Create Payout
    const payoutAmount = Math.round(parseFloat(payment.partner_share) * 100); // Razorpay expects amount in paise
    
    const payout = await rzp.payouts.create({
      account_number: process.env.RAZORPAY_ACCOUNT_NUMBER,
      fund_account_id: fundAccountId,
      amount: payoutAmount,
      currency: 'INR',
      mode: 'IMPS', // IMPS, NEFT, RTGS, UPI
      purpose: 'payout',
      queue_if_low_balance: true,
      reference_id: `pay_${payment.id}_${payment.booking_code}`,
      notes: {
        booking_code: payment.booking_code,
        payment_id: payment.id
      }
    });

    // Update database with payout details
    await connection.query(
      `UPDATE payments 
       SET payout_status = 'paid', 
           razorpay_payout_id = ?, 
           payout_response = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [payout.id, JSON.stringify(payout), paymentId]
    );

    return payout;
  } catch (err) {
    console.error('Payout Execution Error:', err);
    
    // Log error in database
    await connection.query(
      `UPDATE payments 
       SET payout_error = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [err.description || err.message, paymentId]
    );
    
    throw err;
  }
}

module.exports = {
  syncPartnerWithRazorpay,
  processAutomatedPayout
};
