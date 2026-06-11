const conn = require('./conn');

async function updateSchema() {
  const connection = await conn.getConnection();
  try {
    console.log('Starting finance schema update...');

    // 1. Create Invoices Table
    await connection.query(`
      CREATE TABLE IF NOT EXISTS invoices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        invoice_code VARCHAR(20) UNIQUE,
        booking_id INT NOT NULL,
        type ENUM('commission', 'rental') NOT NULL,
        sender_details TEXT, -- JSON for address, GST, etc.
        receiver_details TEXT, -- JSON for address, GST, etc.
        base_amount DECIMAL(10, 2),
        tax_amount DECIMAL(10, 2),
        total_amount DECIMAL(10, 2),
        status ENUM('generated', 'paid', 'cancelled') DEFAULT 'generated',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
      )
    `);
    console.log('Invoices table created.');

    // 2. Update partner_applications for Razorpay
    await connection.query(`
      ALTER TABLE partner_applications
      ADD COLUMN IF NOT EXISTS razorpay_contact_id VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS razorpay_fund_account_id VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS business_gstin VARCHAR(20) NULL
    `);
    console.log('partner_applications table updated.');

    // 3. Update payments for Razorpay
    await connection.query(`
      ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS razorpay_payout_id VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS payout_error TEXT NULL,
      ADD COLUMN IF NOT EXISTS payout_response TEXT NULL,
      ADD COLUMN IF NOT EXISTS commission_rate DECIMAL(5, 2) DEFAULT 15.00
    `);
    console.log('payments table updated.');

    console.log('Schema update completed successfully.');
  } catch (err) {
    console.error('Error updating schema:', err);
  } finally {
    connection.release();
    process.exit();
  }
}

updateSchema();
