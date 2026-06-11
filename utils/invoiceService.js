const conn = require('../conn');

/**
 * Generate invoices for a completed booking
 * @param {Object} connection - MySQL connection
 * @param {number} bookingId - The booking ID
 */
async function generateInvoicesForBooking(connection, bookingId) {
  try {
    // 1. Fetch full booking details with partner and user info
    const [[booking]] = await connection.query(
      `SELECT b.*, 
              u.full_name AS user_name, u.email AS user_email, u.phone AS user_phone,
              v.name AS vehicle_name, v.partner_id,
              pa.business_name AS partner_name, pa.address AS partner_address, 
              pa.phone AS partner_phone, pa.business_gstin AS partner_gstin,
              pay.system_commission, pay.partner_share, pay.commission_rate
       FROM bookings b
       JOIN users u ON b.user_id = u.id
       JOIN vehicles v ON b.vehicle_id = v.id
       LEFT JOIN partner_applications pa ON v.partner_id = pa.id
       LEFT JOIN payments pay ON b.id = pay.booking_id
       WHERE b.id = ?`,
      [bookingId]
    );

    if (!booking) return;

    // Fetch app settings for Admin details
    const [[appName]] = await connection.query('SELECT setting_value FROM app_settings WHERE setting_key = "app_name"');
    const [[supportEmail]] = await connection.query('SELECT setting_value FROM app_settings WHERE setting_key = "support_email"');
    
    const adminDetails = {
      name: appName?.setting_value || 'Rental Bike',
      email: supportEmail?.setting_value || 'support@rentalbike.com',
      address: 'Pune, Maharashtra, India',
      gstin: '27ADMIN1234A1Z1' // Placeholder Admin GSTIN
    };

    const userDetails = {
      name: booking.user_name,
      email: booking.user_email,
      phone: booking.user_phone,
      address: 'Customer Address' // We might not have full user address in DB yet
    };

    const partnerDetails = {
      name: booking.partner_name,
      email: 'Partner Email', // Should fetch from user table linked to partner
      phone: booking.partner_phone,
      address: booking.partner_address,
      gstin: booking.partner_gstin
    };

    // 2. Create Commission Invoice (Admin to Partner)
    if (booking.partner_id && booking.system_commission > 0) {
      const commissionBase = parseFloat(booking.system_commission);
      const commissionTax = commissionBase * 0.18; // 18% GST on commission
      const commissionTotal = commissionBase + commissionTax;

      const commissionInvoiceCode = `COM-${booking.booking_code}`;
      
      await connection.query(
        `INSERT INTO invoices (invoice_code, booking_id, type, sender_details, receiver_details, base_amount, tax_amount, total_amount)
         VALUES (?, ?, 'commission', ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE total_amount = VALUES(total_amount)`,
        [
          commissionInvoiceCode,
          bookingId,
          JSON.stringify(adminDetails),
          JSON.stringify(partnerDetails),
          commissionBase,
          commissionTax,
          commissionTotal
        ]
      );
    }

    // 3. Create Rental Invoice (Partner to User)
    const rentalInvoiceCode = `REN-${booking.booking_code}`;
    const rentalBase = parseFloat(booking.base_amount) + parseFloat(booking.addons_amount || 0);
    const rentalTax = parseFloat(booking.tax_amount);
    const rentalTotal = rentalBase + rentalTax;

    await connection.query(
      `INSERT INTO invoices (invoice_code, booking_id, type, sender_details, receiver_details, base_amount, tax_amount, total_amount)
       VALUES (?, ?, 'rental', ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE total_amount = VALUES(total_amount)`,
      [
        rentalInvoiceCode,
        bookingId,
        JSON.stringify(booking.partner_id ? partnerDetails : adminDetails),
        JSON.stringify(userDetails),
        rentalBase,
        rentalTax,
        rentalTotal
      ]
    );

    console.log(`Invoices generated for booking ${booking.booking_code}`);
  } catch (err) {
    console.error('Error generating invoices:', err);
  }
}

module.exports = {
  generateInvoicesForBooking
};
