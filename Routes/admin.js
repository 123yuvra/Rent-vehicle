const express = require('express');
const router = express.Router();
const conn = require('../conn');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { createNotification, getDashboardLink } = require('../notificationService');
const bcrypt = require('bcryptjs');
const { ensureAppSettingsTable } = require('../ensure_schema');
const { sendNewsletter, sendKycStatusUpdate, sendPartnerStatusUpdate, sendBookingConfirmation } = require('../utils/mailer');
const bookingService = require('../utils/bookingService');

// Ensure upload directory exists
const uploadDir = path.join(__dirname, '..', 'assets', 'images', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

// Configure multer for vehicle image uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, '..', 'assets', 'images', 'uploads'));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const baseName = path.basename(file.originalname, ext).replace(/\s+/g, '_');
    cb(null, `${Date.now()}_${baseName}${ext}`);
  }
});

const upload = multer({ storage });

const DEFAULT_APP_SETTINGS = {
  app_name: 'Rental Bike',
  support_email: 'support@rentalbike.com',
  tax_rate: '10',
  currency: 'INR (₹)'
};

async function getAppSettings() {
  const keys = Object.keys(DEFAULT_APP_SETTINGS);
  const placeholders = keys.map(() => '?').join(', ');
  const [rows] = await conn.query(
    `SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN (${placeholders})`,
    keys
  );

  const settings = { ...DEFAULT_APP_SETTINGS };
  rows.forEach((row) => {
    settings[row.setting_key] = row.setting_value;
  });

  return settings;
}

function buildBookingStatusNotification(booking, status) {
  const bookingLabel = booking.booking_code || `#${booking.id}`;
  const vehicleName = booking.vehicle_name || 'your vehicle';

  if (status === 'confirmed') {
    return {
      userId: booking.user_id,
      title: 'Booking confirmed',
      message: `Your booking ${bookingLabel} for ${vehicleName} has been confirmed. Please check your bookings tab for the latest details.`,
      type: 'success',
      linkUrl: getDashboardLink('bookings'),
      sourceType: 'booking',
      sourceId: booking.id
    };
  }

  if (status === 'completed') {
    return {
      userId: booking.user_id,
      title: 'Ride completed',
      message: `Your booking ${bookingLabel} for ${vehicleName} has been marked as completed. Thank you for riding with us.`,
      type: 'info',
      linkUrl: getDashboardLink('bookings'),
      sourceType: 'booking',
      sourceId: booking.id
    };
  }

  if (status === 'cancelled') {
    return {
      userId: booking.user_id,
      title: 'Booking cancelled',
      message: `Your booking ${bookingLabel} for ${vehicleName} has been cancelled. Please contact support if you need help with a replacement booking.`,
      type: 'warning',
      linkUrl: getDashboardLink('bookings'),
      sourceType: 'booking',
      sourceId: booking.id
    };
  }

  return {
    userId: booking.user_id,
    title: 'Booking updated',
    message: `Your booking ${bookingLabel} for ${vehicleName} was updated to ${status}.`,
    type: 'info',
    linkUrl: getDashboardLink('bookings'),
    sourceType: 'booking',
    sourceId: booking.id
  };
}

// Admin auth middleware
router.use(async (req, res, next) => {
  const openPaths = ['/login', '/logout'];
  if (openPaths.includes(req.path)) return next();
  if (!req.session.adminId) return res.redirect('/admin/login');

  try {
    const [[admin]] = await conn.query('SELECT id, username, email FROM admins WHERE id = ?', [req.session.adminId]);
    res.locals.admin = admin || null;

    // Auto-determine active page logic
    const pathParts = req.path.split('/').filter(p => p);
    res.locals.page = pathParts[0] || 'dashboard';
    
    // Path Aliasing for Sidebar Active States
    if (res.locals.page === 'manage-admins') res.locals.page = 'admins';
    if (res.locals.page === 'add-admin') res.locals.page = 'admins';
    if (res.locals.page === 'partner-vehicles') res.locals.page = 'partners';
    if (res.locals.page === 'config') res.locals.page = 'settings';
    if (res.locals.page === 'payouts') res.locals.page = 'earnings';

    // Global Sidebar Stats (Badges)
    const [[pendingBookings]] = await conn.query('SELECT COUNT(*) AS count FROM bookings WHERE status = "pending"');
    const [[unreadMessages]] = await conn.query('SELECT COUNT(*) AS count FROM contact_messages WHERE is_read = FALSE');
    const [[pendingPartners]] = await conn.query('SELECT COUNT(*) AS count FROM partner_applications WHERE status = "pending"');
    const [[pendingKyc]] = await conn.query('SELECT COUNT(*) AS count FROM users WHERE kyc_status = "pending"');

    res.locals.sidebarStats = {
      bookings: pendingBookings.count || 0,
      messages: unreadMessages.count || 0,
      partners: pendingPartners.count || 0,
      kyc: pendingKyc.count || 0
    };
  } catch (err) {
    console.error('Admin session/stats error:', err);
    res.locals.page = 'dashboard';
    res.locals.sidebarStats = { bookings: 0, messages: 0, partners: 0, kyc: 0 };
  }
  next();
});

// admin pages
router.get('/dashboard', async (req, res) => {
  try {
    const [[userCount]] = await conn.query('SELECT COUNT(*) AS total FROM users');
    const [[bookingCount]] = await conn.query(`
      SELECT COUNT(b.id) AS total 
      FROM bookings b 
      LEFT JOIN vehicles v ON b.vehicle_id = v.id 
      WHERE b.status = "pending" AND v.partner_id IS NULL
    `);
    const [[vehicleCount]] = await conn.query('SELECT COUNT(*) AS total FROM vehicles');
    const [[adminRevenue]] = await conn.query(`
      SELECT SUM(b.total_amount) AS total FROM bookings b
      LEFT JOIN vehicles v ON b.vehicle_id = v.id
      WHERE b.status IN ('confirmed', 'completed') AND v.partner_id IS NULL
    `);
    const [[partnerCommission]] = await conn.query(`
      SELECT SUM(system_commission) AS total 
      FROM payments
    `);
    const revenueTotal = parseFloat(adminRevenue.total || 0) + parseFloat(partnerCommission.total || 0);

    const [[unreadMessages]] = await conn.query('SELECT COUNT(*) AS total FROM contact_messages WHERE is_read = FALSE');

    const [recentBookings] = await conn.query(
      `SELECT b.*, u.full_name AS user_name, u.email AS user_email, v.name AS vehicle_name
       FROM bookings b
       LEFT JOIN users u ON b.user_id = u.id
       LEFT JOIN vehicles v ON b.vehicle_id = v.id
       ORDER BY b.created_at DESC LIMIT 5`
    );

    res.render('admin/dashboard', {
      stats: {
        users: userCount.total,
        pendingBookings: bookingCount.total,
        vehicles: vehicleCount.total,
        revenue: revenueTotal,
        unreadMessages: unreadMessages.total
      },
      recentBookings
    });
  } catch (err) {
    console.error(err);
    res.render('admin/dashboard', {
      stats: { users: 0, pendingBookings: 0, vehicles: 0, revenue: 0, unreadMessages: 0 },
      recentBookings: []
    });
  }
});

// ==================== ADMIN MANAGEMENT ====================
router.get('/manage-admins', async (req, res) => {
  try {
    const [admins] = await conn.query('SELECT id, username, email, created_at FROM admins ORDER BY created_at DESC');
    res.render('admin/manage-admins', { admins, status: req.query.status || null });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading admins');
  }
});

router.get('/add-admin', (req, res) => {
  res.render('admin/add-admin', { status: req.query.status || null });
});

router.post('/add-admin', async (req, res) => {
  const { username, email, password, confirm_password } = req.body;

  if (!username || !email || !password || !confirm_password) {
    return res.redirect('/admin/add-admin?status=missing-fields');
  }

  if (password !== confirm_password) {
    return res.redirect('/admin/add-admin?status=password-mismatch');
  }

  try {
    const [[existingAdmin]] = await conn.query('SELECT id FROM admins WHERE username = ? OR email = ?', [username, email]);
    if (existingAdmin) {
      return res.redirect('/admin/add-admin?status=already-exists');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await conn.query('INSERT INTO admins (username, email, password) VALUES (?, ?, ?)', [username, email, hashedPassword]);
    res.redirect('/admin/manage-admins?status=created');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/add-admin?status=error');
  }
});

router.post('/delete-admin/:id', async (req, res) => {
  const { id } = req.params;

  // Prevent admin from deleting themselves
  if (parseInt(id) === req.session.adminId) {
    return res.redirect('/admin/manage-admins?status=delete-self-error');
  }

  try {
    // Ensure there's at least one admin left
    const [[count]] = await conn.query('SELECT COUNT(*) AS total FROM admins');
    if (count.total <= 1) {
      return res.redirect('/admin/manage-admins?status=last-admin-error');
    }

    await conn.query('DELETE FROM admins WHERE id = ?', [id]);
    res.redirect('/admin/manage-admins?status=deleted');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/manage-admins?status=error');
  }
});

// ==================== RENT VEHICLES MANAGEMENT ====================
router.get('/vehicles', async (req, res) => {
  const { category, status, search } = req.query;
  let query = 'SELECT * FROM vehicles WHERE 1=1';
  const params = [];

  if (category && category !== 'all') {
    query += ' AND category = ?';
    params.push(category);
  }
  if (status && status !== 'all') {
    query += ' AND status = ?';
    params.push(status);
  }
  if (search) {
    query += ' AND (name LIKE ? OR vehicle_code LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }

  query += ' ORDER BY created_at DESC';

  try {
    const [vehicles] = await conn.query(query, params);
    const [categories] = await conn.query('SELECT * FROM vehicle_categories');
    res.render('admin/vehicles', { vehicles, filters: req.query, categories });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading rent vehicles');
  }
});

router.post('/vehicles', upload.single('image'), async (req, res) => {
  const { name, brand, city, category, type, transmission, price_per_day, hourly_rate, description, status, image_url, features, specs } = req.body;

  if (!name || !brand || !category || !price_per_day) {
    return res.status(400).send('Missing required fields');
  }

  if (parseFloat(price_per_day) <= 0 || (hourly_rate && parseFloat(hourly_rate) < 0)) {
    return res.status(400).send('Invalid pricing values. Price/day must be positive.');
  }

  // Determine image URL: prioritize uploaded file, then URL input
  let finalImageUrl = null;
  if (req.file) {
    finalImageUrl = `/img/uploads/${req.file.filename}`;
  } else if (image_url && image_url.trim()) {
    finalImageUrl = image_url.trim();
  }

  try {
    const [result] = await conn.query(
      'INSERT INTO vehicles (name, brand, city, category, type, transmission, price_per_day, hourly_rate, description, status, image_url, features, specs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [name, brand, city || 'Pune', category, type, transmission, price_per_day, hourly_rate, description, status || 'available', finalImageUrl, features, specs]
    );
    const id = result.insertId;
    const code = 'INV-' + String(id).padStart(3, '0');
    await conn.query('UPDATE vehicles SET vehicle_code = ? WHERE id = ?', [code, id]);
    res.redirect('/admin/vehicles');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error adding vehicle');
  }
});

router.post('/vehicles/:id/update', upload.single('image'), async (req, res) => {
  const { id } = req.params;
  const { name, brand, city, category, type, transmission, price_per_day, hourly_rate, description, status, existing_image, image_url, features, specs } = req.body;

  if (!name || !brand || !category || !price_per_day) {
    return res.status(400).send('Missing required fields');
  }

  if (parseFloat(price_per_day) <= 0 || (hourly_rate && parseFloat(hourly_rate) < 0)) {
    return res.status(400).send('Invalid pricing values. Price/day must be positive.');
  }

  // Determine image URL: prioritize uploaded file, then URL input, then existing image
  let finalImageUrl = existing_image;
  if (req.file) {
    finalImageUrl = `/img/uploads/${req.file.filename}`;
  } else if (image_url && image_url.trim()) {
    finalImageUrl = image_url.trim();
  }

  try {
    await conn.query(
      'UPDATE vehicles SET name=?, brand=?, city=?, category=?, type=?, transmission=?, price_per_day=?, hourly_rate=?, description=?, status=?, image_url=?, features=?, specs=? WHERE id=?',
      [name, brand, city || 'Pune', category, type, transmission, price_per_day, hourly_rate, description, status, finalImageUrl, features, specs, id]
    );
    res.redirect('/admin/vehicles');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error updating vehicle');
  }
});

router.post('/vehicles/:id/delete', async (req, res) => {
  const { id } = req.params;
  try {
    await conn.query('DELETE FROM vehicles WHERE id = ?', [id]);
    res.redirect('/admin/vehicles');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error deleting vehicle');
  }
});

// ==================== BOOKING MANAGEMENT ====================
router.get('/bookings', async (req, res) => {
  const { search, status, start_date, end_date } = req.query;
  let query = `
    SELECT b.*, u.full_name AS user_name, u.phone AS user_phone, u.email AS user_email, 
           v.name AS vehicle_name, v.brand AS vehicle_brand, v.category AS vehicle_category, v.partner_id
    FROM bookings b
    JOIN users u ON b.user_id = u.id
    JOIN vehicles v ON b.vehicle_id = v.id
    WHERE 1=1
  `;
  const params = [];

  if (search) {
    query += ' AND (b.booking_code LIKE ? OR u.full_name LIKE ? OR v.name LIKE ?)';
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  if (status && status !== 'all') {
    query += ' AND b.status = ?';
    params.push(status);
  }

  if (start_date) {
    query += ' AND DATE(b.pickup_date) >= ?';
    params.push(start_date);
  }

  if (end_date) {
    query += ' AND DATE(b.pickup_date) <= ?';
    params.push(end_date);
  }

  query += ' ORDER BY b.created_at DESC';

  try {
    const [bookings] = await conn.query(query, params);
    res.render('admin/bookings', { bookings, filters: req.query });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading bookings');
  }
});

router.get('/bookings/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const [[booking]] = await conn.query(
      `SELECT b.*, 
              u.full_name AS user_name, u.phone AS user_phone, u.email AS user_email, 
              u.dl_front AS user_dl_front, u.dl_back AS user_dl_back, u.aadhar_card AS user_id_proof,
              v.name AS vehicle_name, v.brand AS vehicle_brand, v.category AS vehicle_category, 
              v.vehicle_code, v.image_url AS vehicle_image,
              p.business_name AS partner_name, p.phone AS partner_phone, pu.email AS partner_email,
              p.city AS partner_city, p.id AS partner_id
       FROM bookings b
       JOIN users u ON b.user_id = u.id
       JOIN vehicles v ON b.vehicle_id = v.id
       LEFT JOIN partner_applications p ON v.partner_id = p.id
       LEFT JOIN users pu ON p.user_id = pu.id
       WHERE b.id = ?`,
      [id]
    );

    if (!booking) return res.status(404).send('Booking not found');

    res.render('admin/booking-details', { booking });
  } catch (err) {
    console.error('Admin Booking Detail Error:', err);
    res.status(500).send('Server Error');
  }
});


router.post('/bookings/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const validStatuses = new Set(['pending', 'confirmed', 'completed', 'cancelled']);

  if (!validStatuses.has(status)) {
    return res.status(400).send('Invalid booking status');
  }

  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    const [[booking]] = await connection.query(
      `SELECT b.id, b.user_id, b.vehicle_id, b.booking_code, b.status, b.total_amount, b.pickup_date, b.payment_method,
              v.name AS vehicle_name, v.partner_id,
              u.full_name AS user_name, u.email AS user_email
       FROM bookings b
       LEFT JOIN vehicles v ON b.vehicle_id = v.id
       LEFT JOIN users u ON b.user_id = u.id
       WHERE b.id = ?`,
      [id]
    );

    if (!booking) {
      await connection.rollback();
      return res.status(404).send('Booking not found');
    }

    await connection.query('UPDATE bookings SET status = ? WHERE id = ?', [status, id]);

    if ((status === 'completed' || status === 'cancelled') && booking.vehicle_id) {
      await connection.query('UPDATE vehicles SET status = "available" WHERE id = ?', [booking.vehicle_id]);
    }

    if (status === 'completed' && booking.partner_id) {
      await bookingService.processBookingCommission(connection, booking.id);
    }

    if (booking.user_id && booking.status !== status) {
      await createNotification(connection, buildBookingStatusNotification(booking, status));
      
      // Send Email for Confirmation
      if (status === 'confirmed') {
        sendBookingConfirmation(
          { full_name: booking.user_name, email: booking.user_email },
          { booking_code: booking.booking_code, vehicle_name: booking.vehicle_name, pickup_date: booking.pickup_date, total_amount: booking.total_amount }
        ).catch(e => console.error('Booking Confirmation Email Error:', e));
      }
    }

    await connection.commit();
    res.redirect('/admin/bookings');
  } catch (err) {
    await connection.rollback();
    console.error(err);
    res.status(500).send('Error updating booking status');
  } finally {
    connection.release();
  }
});

// ==================== USER MANAGEMENT ====================
router.get('/users', async (req, res) => {
  const { search, kyc, status, sort } = req.query;
  let query = `
    SELECT u.*,
           (SELECT COUNT(*) FROM bookings WHERE user_id = u.id) AS booking_count,
           (SELECT COUNT(*) FROM notifications WHERE user_id = u.id) AS notification_count,
           (SELECT COUNT(*) FROM notifications WHERE user_id = u.id AND is_read = FALSE) AS unread_notification_count
    FROM users u
    WHERE 1 = 1
  `;
  const params = [];

  if (search) {
    query += ' AND (u.full_name LIKE ? OR u.email LIKE ? OR u.user_code LIKE ?)';
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  if (kyc && kyc !== 'all') {
    query += ' AND u.kyc_status = ?';
    params.push(kyc);
  }

  if (status && status !== 'all') {
    query += ' AND u.status = ?';
    params.push(status);
  }

  switch (sort) {
    case 'oldest':
      query += ' ORDER BY u.created_at ASC';
      break;
    case 'az':
      query += ' ORDER BY u.full_name ASC';
      break;
    default:
      query += ' ORDER BY u.created_at DESC';
  }

  try {
    const [users] = await conn.query(query, params);
    res.render('admin/users', {
      users,
      filters: req.query,
      notifyStatus: req.query.notify || null
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading users');
  }
});

router.get('/messages', async (req, res) => {
  try {
    const [messages] = await conn.query(
      `SELECT cm.*, u.user_code, u.full_name AS linked_user_name, a.username AS replied_by_name
       FROM contact_messages cm
       LEFT JOIN users u ON cm.user_id = u.id
       LEFT JOIN admins a ON cm.replied_by = a.id
       ORDER BY
         CASE WHEN cm.admin_reply IS NULL OR cm.admin_reply = '' THEN 0 ELSE 1 END ASC,
         cm.is_read ASC,
         cm.created_at DESC`
    );

    const [[summary]] = await conn.query(
      `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN is_read = FALSE THEN 1 ELSE 0 END) AS unread,
          SUM(CASE WHEN admin_reply IS NOT NULL AND admin_reply <> '' THEN 1 ELSE 0 END) AS replied
       FROM contact_messages`
    );

    res.render('admin/messages', {
      messages,
      status: req.query.status || null,
      summary: {
        total: summary.total || 0,
        unread: summary.unread || 0,
        replied: summary.replied || 0
      }
    });
  } catch (err) {
    console.error('Error loading messages:', err);
    res.status(500).send('Error loading messages');
  }
});

router.post('/messages/:id/read', async (req, res) => {
  const { id } = req.params;

  try {
    await conn.query(
      'UPDATE contact_messages SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP) WHERE id = ?',
      [id]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Error marking message as read:', err);
    res.status(500).json({ error: 'Failed to mark message as read' });
  }
});

router.post('/messages/:id/reply', async (req, res) => {
  const { id } = req.params;
  const reply = (req.body.reply || '').trim();

  if (!reply) {
    return res.redirect('/admin/messages?status=empty-reply');
  }

  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    const [[message]] = await connection.query(
      'SELECT id, user_id, full_name, email, subject FROM contact_messages WHERE id = ?',
      [id]
    );

    if (!message) {
      await connection.rollback();
      return res.redirect('/admin/messages?status=not-found');
    }

    await connection.query(
      `UPDATE contact_messages
       SET admin_reply = ?, replied_at = CURRENT_TIMESTAMP, replied_by = ?, is_read = TRUE,
           read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE id = ?`,
      [reply, req.session.adminId, id]
    );

    if (message.user_id) {
      const title = message.subject
        ? `Reply to: ${message.subject}`
        : 'Reply from support';
      const notificationMessage = `Support replied to your message: ${reply}`;

      await createNotification(connection, {
        userId: message.user_id,
        title,
        message: notificationMessage,
        type: 'info',
        linkUrl: getDashboardLink('notifications'),
        sourceType: 'contact_reply',
        sourceId: message.id
      });
    }

    await connection.commit();
    res.redirect('/admin/messages?status=replied');
  } catch (err) {
    await connection.rollback();
    console.error('Error replying to message:', err);
    res.redirect('/admin/messages?status=error');
  } finally {
    connection.release();
  }
});

router.get('/reports', async (req, res) => {
  try {
    // 1. Monthly Revenue
    const [monthlyRevenue] = await conn.query(`
      SELECT 
        DATE_FORMAT(pickup_date, '%Y-%m') AS month, 
        SUM(total_amount) AS revenue,
        COUNT(*) AS booking_count
      FROM bookings
      WHERE status IN ('confirmed', 'completed')
      GROUP BY month
      ORDER BY month DESC
    `);

    // 1b. Weekly Revenue
    const [weeklyRevenue] = await conn.query(`
      SELECT 
        CONCAT(YEAR(pickup_date), '-W', LPAD(WEEK(pickup_date, 1), 2, '0')) AS week, 
        SUM(total_amount) AS revenue,
        COUNT(*) AS booking_count
      FROM bookings
      WHERE status IN ('confirmed', 'completed')
      GROUP BY week
      ORDER BY week DESC
      LIMIT 12
    `);

    // 1c. Peak Days
    const [peakDays] = await conn.query(`
      SELECT DAYNAME(pickup_date) as day, COUNT(*) as count
      FROM bookings
      WHERE status IN ('confirmed', 'completed')
      GROUP BY day
      ORDER BY count DESC
    `);

    // 1d. Peak Hours
    const [peakHours] = await conn.query(`
      SELECT HOUR(pickup_date) as hour, COUNT(*) as count
      FROM bookings
      WHERE status IN ('confirmed', 'completed')
      GROUP BY hour
      ORDER BY hour ASC
    `);

    // 2. Full Booking History
    const [bookingHistory] = await conn.query(`
      SELECT b.*, u.full_name AS user_name, v.name AS vehicle_name
      FROM bookings b
      LEFT JOIN users u ON b.user_id = u.id
      LEFT JOIN vehicles v ON b.vehicle_id = v.id
      ORDER BY b.created_at DESC
    `);

    // 3. Vehicle Performance (Admin)
    const [vehiclePerformance] = await conn.query(`
      SELECT 
        v.name, 
        v.vehicle_code,
        v.category,
        v.brand,
        COUNT(b.id) AS booking_count,
        COALESCE(SUM(b.total_amount), 0) AS gross_revenue
      FROM vehicles v
      LEFT JOIN bookings b ON v.id = b.vehicle_id
      WHERE b.status IN ('confirmed', 'completed') OR b.id IS NULL
      GROUP BY v.id
      ORDER BY booking_count DESC
      LIMIT 10
    `);

    // 4. Partner Performance
    const [partnerPerformance] = await conn.query(`
      SELECT 
        pa.business_name,
        COUNT(b.id) AS total_bookings,
        COALESCE(SUM(p.partner_share), 0) AS total_payouts,
        COALESCE(SUM(p.system_commission), 0) AS total_commission
      FROM partner_applications pa
      JOIN vehicles v ON pa.id = v.partner_id
      JOIN bookings b ON v.id = b.vehicle_id
      JOIN payments p ON b.id = p.booking_id
      WHERE b.status IN ('confirmed', 'completed')
      GROUP BY pa.id
      ORDER BY total_commission DESC
    `);

    res.render('admin/reports', { 
      monthlyRevenue, 
      weeklyRevenue,
      peakDays,
      peakHours,
      bookingHistory, 
      vehiclePerformance, 
      partnerPerformance 
    });

  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading reports');
  }
});

router.post('/users/:id/notifications', async (req, res) => {
  const { id } = req.params;
  const title = (req.body.title || '').trim();
  const message = (req.body.message || '').trim();
  const type = req.body.type || 'info';
  const linkTarget = req.body.link_target || 'notifications';

  if (!title || !message) {
    return res.redirect('/admin/users?notify=empty');
  }

  try {
    const [[user]] = await conn.query('SELECT id FROM users WHERE id = ?', [id]);

    if (!user) {
      return res.redirect('/admin/users?notify=not-found');
    }

    await createNotification(conn, {
      userId: id,
      title,
      message,
      type,
      linkUrl: getDashboardLink(linkTarget),
      sourceType: 'admin_notice',
      sourceId: req.session.adminId || null
    });

    res.redirect('/admin/users?notify=sent');
  } catch (err) {
    console.error('Error creating manual notification:', err);
    res.redirect('/admin/users?notify=error');
  }
});

router.post('/users/:id/kyc', async (req, res) => {
  const { id } = req.params;
  const { status, rejection_reason } = req.body;

  if (!['verified', 'rejected'].includes(status)) {
    return res.status(400).send('Invalid status');
  }

  try {
    const [[user]] = await conn.query('SELECT full_name, email, dl_front, dl_back, aadhar_card FROM users WHERE id = ?', [id]);
    if (!user) return res.status(404).send('User not found');

    if (status === 'rejected') {
      // Robust deletion logic
      if (user) {
        [user.dl_front, user.dl_back, user.aadhar_card].forEach(doc => {
          if (doc && typeof doc === 'string') {
            const fileName = path.basename(doc);
            const filePath = path.join(__dirname, '..', 'assets', 'images', 'uploads', fileName);
            if (fs.existsSync(filePath)) {
              try {
                fs.unlinkSync(filePath);
              } catch (e) {
                console.error(`Failed to delete file ${filePath}:`, e);
              }
            }
          }
        });
      }

      // Clear document paths in database
      await conn.query('UPDATE users SET dl_front = NULL, dl_back = NULL, aadhar_card = NULL, kyc_status = ? WHERE id = ?', [status, id]);

      // Create notification with rejection reason
      const reasonText = rejection_reason ? ` Reason: ${rejection_reason}` : '';
      await createNotification(conn, {
        userId: id,
        title: 'KYC Verification Rejected',
        message: `Your KYC documents have been rejected.${reasonText} Please upload new documents and apply again.`,
        type: 'danger',
        linkUrl: getDashboardLink('kyc'),
        sourceType: 'kyc',
        sourceId: id
      });
 
      // Send Email (Non-blocking)
      sendKycStatusUpdate(user, 'rejected', rejection_reason).catch(e => console.error('KYC Reject Email Error:', e));

    } else {
      await conn.query('UPDATE users SET kyc_status = ? WHERE id = ?', [status, id]);

      // Create notification
      await createNotification(conn, {
        userId: id,
        title: 'KYC Verification Approved',
        message: 'Congratulations! Your KYC verification has been approved. You can now book vehicles without restrictions.',
        type: 'success',
        linkUrl: getDashboardLink('kyc'),
        sourceType: 'kyc',
        sourceId: id
      });

      // Send Email (Non-blocking)
      sendKycStatusUpdate(user, 'verified').catch(e => console.error('KYC Approve Email Error:', e));

    }

    res.redirect('/admin/users');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error updating KYC status');
  }
});

router.post('/users/:id/delete', async (req, res) => {
  const { id } = req.params;
  try {
    await conn.query('DELETE FROM users WHERE id = ?', [id]);
    res.redirect('/admin/users');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error deleting user');
  }
});


router.post('/settings', async (req, res) => {
  const appName = (req.body.app_name || '').trim();
  const supportEmail = (req.body.support_email || '').trim();
  const taxRate = Number(req.body.tax_rate);
  const currency = (req.body.currency || '').trim();

  if (!appName || !supportEmail || !Number.isFinite(taxRate) || taxRate < 0 || !currency) {
    return res.redirect('/admin/settings?status=invalid');
  }

  try {
    await ensureAppSettingsTable();
    const settingsToSave = {
      app_name: appName,
      support_email: supportEmail,
      tax_rate: String(taxRate),
      currency
    };

    for (const [key, value] of Object.entries(settingsToSave)) {
      await conn.query(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [key, value]
      );
    }

    res.redirect('/admin/config?status=saved');
  } catch (err) {
    console.error('Error saving admin settings:', err);
    res.redirect('/admin/config?status=error');
  }
});

router.get('/profile', async (req, res) => {
  try {
    const [[admin]] = await conn.query(
      'SELECT id, username, email FROM admins WHERE id = ?',
      [req.session.adminId]
    );

    if (!admin) {
      req.session.adminId = null;
      return res.redirect('/admin/login');
    }

    res.render('admin/profile', {
      admin,
      status: req.query.status || null
    });
  } catch (err) {
    console.error('Error loading admin profile:', err);
    res.redirect('/admin/dashboard');
  }
});




router.post('/profile', async (req, res) => {
  const email = (req.body.email || '').trim();
  const newPassword = (req.body.password || '').trim();

  if (!email) {
    return res.redirect('/admin/profile?status=invalid');
  }

  try {
    const updates = ['email = ?'];
    const params = [email];

    if (newPassword) {
      const hashedPassword = await bcrypt.hash(newPassword, 10);
      updates.push('password = ?');
      params.push(hashedPassword);
    }

    params.push(req.session.adminId);
    await conn.query(`UPDATE admins SET ${updates.join(', ')} WHERE id = ?`, params);

    res.redirect('/admin/profile?status=saved');
  } catch (err) {
    console.error('Error updating admin profile:', err);
    res.redirect('/admin/profile?status=error');
  }
});

router.get('/login', (req, res) => {
  const error = req.query.error === 'invalid';
  res.render('admin/login', { error });
});

router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  try {
    const [[admin]] = await conn.query('SELECT * FROM admins WHERE username = ?', [username]);
    if (!admin) {
      return res.redirect('/admin/login?error=invalid');
    }

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      return res.redirect('/admin/login?error=invalid');
    }

    req.session.adminId = admin.id;
    res.redirect('/admin/dashboard');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error during admin login');
  }
});

router.get('/logout', (req, res) => {
  req.session.adminId = null;
  req.session.destroy(() => {
    res.redirect('/admin/login');
  });
});

router.get('/', (req, res) => res.redirect('/admin/dashboard'));

// ==================== PARTNERSHIP MODULE ====================

router.get('/partners', async (req, res) => {
  try {
    const [partners] = await conn.query(`
      SELECT p.*, u.full_name, u.email 
      FROM partner_applications p 
      JOIN users u ON p.user_id = u.id 
      ORDER BY p.created_at DESC
    `);
    res.render('admin/partners', { partners, filters: req.query });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading partners');
  }
});

router.get('/partners/:id', async (req, res) => {
  try {
    const [[partner]] = await conn.query(`
      SELECT p.*, u.full_name, u.email 
      FROM partner_applications p 
      JOIN users u ON p.user_id = u.id 
      WHERE p.id = ?
    `, [req.params.id]);

    if (!partner) {
      return res.status(404).send('Partner application not found');
    }

    // Fetch all vehicles added by this partner with booking stats
    const [vehicles] = await conn.query(`
      SELECT v.*,
        COUNT(b.id)                                                      AS total_bookings,
        SUM(CASE WHEN b.status = 'completed'  THEN 1 ELSE 0 END)        AS completed_bookings,
        SUM(CASE WHEN b.status = 'pending'    THEN 1 ELSE 0 END)        AS pending_bookings,
        SUM(CASE WHEN b.status IN ('confirmed','completed') THEN b.total_amount ELSE 0 END) AS total_revenue
      FROM vehicles v
      LEFT JOIN bookings b ON b.vehicle_id = v.id
      WHERE v.partner_id = ?
      GROUP BY v.id
      ORDER BY v.created_at DESC
    `, [req.params.id]);

    res.render('admin/partner_detail', { partner, vehicles });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading partner details');
  }
});

router.post('/partners/:id/status', async (req, res) => {
  const { status, remarks, commission_rate } = req.body;
  try {
    const [[partner]] = await conn.query(`
      SELECT p.*, u.full_name, u.email 
      FROM partner_applications p 
      JOIN users u ON p.user_id = u.id 
      WHERE p.id = ?
    `, [req.params.id]);

    let updateQuery = 'UPDATE partner_applications SET status = ?, admin_remarks = ?';
    let updateParams = [status, remarks || null];

    if (commission_rate) {
      updateQuery += ', commission_rate = ?';
      updateParams.push(commission_rate);
    }

    updateQuery += ' WHERE id = ?';
    updateParams.push(req.params.id);

    await conn.query(updateQuery, updateParams);

    if (partner) {
      await createNotification(conn, {
        userId: partner.user_id,
        title: `Partnership Application ${status}`,
        message: `Your partnership application has been ${status}. ${remarks || ''}`,
        type: status === 'approved' ? 'success' : 'danger',
        linkUrl: '/become-partner',
        sourceType: 'partnership',
        sourceId: partner.id
      });
      
      // Send Email (Non-blocking)
      sendPartnerStatusUpdate(
        { full_name: partner.full_name, email: partner.email },
        status,
        remarks
      ).catch(e => console.error('Partner Status Email Error:', e));
    }

    res.redirect('/admin/partners?success=true');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error updating partner status');
  }
});

router.get('/partner-vehicles', async (req, res) => {
  try {
    const [vehicles] = await conn.query(`
      SELECT v.*, p.business_name,
      (SELECT COUNT(*) FROM vehicle_unavailability vu WHERE vu.vehicle_id = v.id AND vu.end_date > NOW()) as block_count
      FROM vehicles v 
      JOIN partner_applications p ON v.partner_id = p.id 
      ORDER BY v.created_at DESC
    `);
    res.render('admin/partner_vehicles', { vehicles, filters: req.query });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading partner vehicles');
  }
});

router.post('/partner-vehicles/:id/status', async (req, res) => {
  const { approval_status, document_status, remarks } = req.body;
  try {
    const [[vehicle]] = await conn.query('SELECT v.*, p.user_id FROM vehicles v JOIN partner_applications p ON v.partner_id = p.id WHERE v.id = ?', [req.params.id]);
    
    let updateFields = [];
    let params = [];
    
    if (approval_status) {
      updateFields.push('approval_status = ?');
      params.push(approval_status);
    }
    if (document_status) {
      updateFields.push('document_status = ?');
      params.push(document_status);
    }

    if (updateFields.length === 0) return res.redirect('/admin/partner-vehicles');

    params.push(req.params.id);
    await conn.query(`UPDATE vehicles SET ${updateFields.join(', ')} WHERE id = ?`, params);

    // Notify Partner
    if (vehicle) {
      const statusType = approval_status || document_status;
      await createNotification(conn, {
        userId: vehicle.user_id,
        title: `Vehicle Update: ${vehicle.name}`,
        message: `Your vehicle status has been updated to: ${statusType}. ${remarks || ''}`,
        type: statusType === 'approved' || statusType === 'verified' ? 'success' : 'danger',
        linkUrl: `/partner/vehicles/${req.params.id}/edit`,
        sourceType: 'vehicle_verification',
        sourceId: req.params.id
      });
    }

    res.redirect(`/admin/partner-vehicles/${req.params.id}?success=true`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Error updating vehicle status');
  }
});

router.get('/partner-vehicles/:id', async (req, res) => {
  try {
    const [[vehicle]] = await conn.query(`
      SELECT v.*, p.business_name, p.user_id as partner_user_id, u.full_name as partner_name, u.email as partner_email
      FROM vehicles v 
      JOIN partner_applications p ON v.partner_id = p.id 
      JOIN users u ON p.user_id = u.id
      WHERE v.id = ?
    `, [req.params.id]);

    if (!vehicle) return res.status(404).send('Vehicle not found');

    const bookingService = require('../utils/bookingService');
    const docStatus = bookingService.checkVehicleDocumentValidity(vehicle);

    res.render('admin/partner_vehicle_detail', { vehicle, docStatus });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading vehicle details');
  }
});



router.get('/newsletter', async (req, res) => {
  try {
    const [subscribers] = await conn.query('SELECT * FROM newsletter_subscribers ORDER BY subscribed_at DESC');
    res.render('admin/newsletter', { subscribers, query: req.query });
  } catch (err) {
    console.error('Newsletter List Error:', err);
    res.status(500).send('Error loading newsletter subscribers');
  }
});

router.post('/newsletter/:id/delete', async (req, res) => {
  try {
    await conn.query('DELETE FROM newsletter_subscribers WHERE id = ?', [req.params.id]);
    res.redirect('/admin/newsletter?delete=success');
  } catch (err) {
    console.error('Newsletter Delete Error:', err);
    res.redirect('/admin/newsletter?delete=error');
  }
});

router.post('/newsletter/:id/toggle', async (req, res) => {
  try {
    await conn.query('UPDATE newsletter_subscribers SET is_active = NOT is_active WHERE id = ?', [req.params.id]);
    res.redirect('/admin/newsletter?toggle=success');
  } catch (err) {
    console.error('Newsletter Toggle Error:', err);
    res.redirect('/admin/newsletter?toggle=error');
  }
});

router.post('/newsletter/send', async (req, res) => {
  const { subject, content } = req.body;

  if (!subject || !content) {
    return res.redirect('/admin/newsletter?send=error');
  }

  try {
    const [subscribers] = await conn.query('SELECT email FROM newsletter_subscribers WHERE is_active = TRUE');

    if (subscribers.length > 0) {
      await sendNewsletter(subscribers, subject, content);
    }

    res.redirect('/admin/newsletter?send=success');
  } catch (err) {
    console.error('Error sending newsletter:', err);
    res.redirect('/admin/newsletter?send=error');
  }
});

router.get('/reviews', async (req, res) => {
  try {
    const [reviews] = await conn.query(`
      SELECT r.*, u.full_name AS user_name, u.email AS user_email, v.name AS vehicle_name
      FROM vehicle_reviews r
      JOIN users u ON r.user_id = u.id
      JOIN vehicles v ON r.vehicle_id = v.id
      ORDER BY r.created_at DESC
    `);
    res.render('admin/reviews', { reviews, query: req.query });
  } catch (err) {
    console.error('Error fetching reviews:', err);
    res.status(500).send('Server Error');
  }
});

router.post('/reviews/:id/toggle', async (req, res) => {
  try {
    await conn.query('UPDATE vehicle_reviews SET is_hidden = NOT is_hidden WHERE id = ?', [req.params.id]);
    res.redirect('/admin/reviews?toggle=success');
  } catch (err) {
    console.error('Error toggling review visibility:', err);
    res.redirect('/admin/reviews?toggle=error');
  }
});

router.post('/reviews/:id/delete', async (req, res) => {
  try {
    await conn.query('DELETE FROM vehicle_reviews WHERE id = ?', [req.params.id]);
    res.redirect('/admin/reviews?delete=success');
  } catch (err) {
    console.error('Error deleting review:', err);
    res.redirect('/admin/reviews?delete=error');
  }
});

// Configuration Management (Consolidated)
router.get('/settings', (req, res) => res.redirect('/admin/config'));

router.get('/config', async (req, res) => {
  try {
    const settings = await getAppSettings();
    const [categories] = await conn.query('SELECT * FROM vehicle_categories ORDER BY name ASC');
    const [addons] = await conn.query('SELECT * FROM booking_addons ORDER BY name ASC');
    res.render('admin/config', { 
      settings, 
      categories, 
      addons, 
      query: req.query,
      status: req.query.status || null
    });
  } catch (err) {
    console.error(err);
    res.redirect('/admin/dashboard');
  }
});

router.post('/config/categories', async (req, res) => {
  const { slug, name, icon } = req.body;
  try {
    await conn.query('INSERT INTO vehicle_categories (slug, name, icon) VALUES (?, ?, ?)', [slug, name, icon]);
    res.redirect('/admin/config?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/config?error=1');
  }
});

router.post('/config/categories/:id/delete', async (req, res) => {
  try {
    await conn.query('DELETE FROM vehicle_categories WHERE id = ?', [req.params.id]);
    res.redirect('/admin/config?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/config?error=1');
  }
});

router.post('/config/addons', async (req, res) => {
  const { name, price_per_day, icon } = req.body;
  try {
    await conn.query('INSERT INTO booking_addons (name, price_per_day, icon) VALUES (?, ?, ?)', [name, price_per_day, icon]);
    res.redirect('/admin/config?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/config?error=1');
  }
});

router.post('/config/addons/:id/toggle', async (req, res) => {
  try {
    await conn.query('UPDATE booking_addons SET is_available = NOT is_available WHERE id = ?', [req.params.id]);
    res.redirect('/admin/config?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/config?error=1');
  }
});

router.post('/config/addons/:id/delete', async (req, res) => {
  try {
    await conn.query('DELETE FROM booking_addons WHERE id = ?', [req.params.id]);
    res.redirect('/admin/config?success=1');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/config?error=1');
  }
});

// ==================== PARTNER PAYOUT MANAGEMENT ====================
router.get('/earnings', async (req, res) => {
  const { status, partner_id } = req.query;

  let query = `
    SELECT
      pay.id AS payment_id,
      pay.booking_id,
      pay.partner_id,
      pay.total_amount,
      pay.system_commission,
      pay.partner_share,
      pay.payout_status,
      pay.payment_method,
      pay.created_at,
      pay.updated_at,
      b.booking_code,
      b.status AS booking_status,
      b.payment_method AS booking_payment_method,
      v.name AS vehicle_name,
      pa.business_name,
      pa.bank_name,
      pa.account_no,
      pa.ifsc_code,
      pa.account_holder
    FROM payments pay
    JOIN bookings b ON pay.booking_id = b.id
    JOIN vehicles v ON b.vehicle_id = v.id
    JOIN partner_applications pa ON pay.partner_id = pa.id
    WHERE 1=1
  `;
  const params = [];

  if (status && status !== 'all') {
    query += ' AND pay.payout_status = ?';
    params.push(status);
  }
  if (partner_id) {
    query += ' AND pay.partner_id = ?';
    params.push(partner_id);
  }

  query += ' ORDER BY pay.updated_at DESC';

  try {
    const [payments] = await conn.query(query, params);

    // Summary stats
    const [[summary]] = await conn.query(`
      SELECT
        SUM(total_amount) AS total_revenue,
        SUM(system_commission) AS total_commission,
        SUM(partner_share) AS total_payouts,
        SUM(CASE WHEN payout_status = 'requested' THEN partner_share ELSE 0 END) AS pending_requests,
        SUM(CASE WHEN payout_status = 'paid' THEN partner_share ELSE 0 END) AS total_paid,
        COUNT(*) AS total_records
      FROM payments
    `);

    const [partners] = await conn.query(
      'SELECT id, business_name FROM partner_applications WHERE status = \'approved\' ORDER BY business_name ASC'
    );

    res.render('admin/earnings', {
      payments,
      summary: summary || {},
      partners,
      filters: req.query,
      status: req.query.action || null
    });
  } catch (err) {
    console.error('Admin earnings page error:', err);
    res.status(500).send('Server Error');
  }
});

router.post('/payouts/:id/process-automated', async (req, res) => {
  const { id } = req.params;
  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    const payoutService = require('../utils/payoutService');
    const payout = await payoutService.processAutomatedPayout(connection, id);

    // Fetch payment for notification
    const [[payment]] = await connection.query(
      `SELECT pay.*, pa.user_id AS partner_user_id, b.booking_code
       FROM payments pay
       JOIN partner_applications pa ON pay.partner_id = pa.id
       JOIN bookings b ON pay.booking_id = b.id
       WHERE pay.id = ?`,
      [id]
    );

    if (payment) {
      const { createNotification } = require('../notificationService');
      await createNotification(connection, {
        userId: payment.partner_user_id,
        title: 'Payout Processed (Automated)',
        message: `Your payout of ₹${parseFloat(payment.partner_share).toFixed(2)} for booking ${payment.booking_code} has been processed via Razorpay.`,
        type: 'success',
        linkUrl: '/partner/payouts',
        sourceType: 'payout_automated',
        sourceId: id
      });
    }

    await connection.commit();
    res.redirect('/admin/earnings?action=paid_automated');
  } catch (err) {
    await connection.rollback();
    console.error('Automated payout error:', err);
    res.redirect(`/admin/earnings?action=error&msg=${encodeURIComponent(err.message)}`);
  } finally {
    connection.release();
  }
});

router.post('/payouts/:id/mark-paid', async (req, res) => {
  const { id } = req.params;
  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    // Fetch payment with partner user_id for notification
    const [[payment]] = await connection.query(
      `SELECT pay.*, pa.user_id AS partner_user_id, pa.business_name,
              b.booking_code, v.name AS vehicle_name
       FROM payments pay
       JOIN partner_applications pa ON pay.partner_id = pa.id
       JOIN bookings b ON pay.booking_id = b.id
       JOIN vehicles v ON b.vehicle_id = v.id
       WHERE pay.id = ?`,
      [id]
    );

    if (!payment) {
      await connection.rollback();
      return res.redirect('/admin/earnings?action=not-found');
    }

    if (payment.payout_status === 'paid' || payment.payout_status === 'collected_by_partner') {
      await connection.rollback();
      return res.redirect('/admin/earnings?action=already-paid');
    }

    // Mark as paid
    await connection.query(
      'UPDATE payments SET payout_status = \'paid\', updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [id]
    );

    // Notify the Partner
    await createNotification(connection, {
      userId: payment.partner_user_id,
      title: 'Payout Released',
      message: `Your payout of ₹${parseFloat(payment.partner_share).toFixed(2)} for booking ${payment.booking_code} (${payment.vehicle_name}) has been released to your bank account.`,
      type: 'success',
      linkUrl: '/partner/payouts',
      sourceType: 'payout_release',
      sourceId: id
    });

    await connection.commit();
    res.redirect('/admin/earnings?action=paid');
  } catch (err) {
    await connection.rollback();
    console.error('Mark-paid error:', err);
    res.redirect('/admin/earnings?action=error');
  } finally {
    connection.release();
  }
});

router.get('/invoices', async (req, res) => {
  try {
    const { type } = req.query;
    let query = 'SELECT * FROM invoices WHERE 1=1';
    const params = [];

    if (type && type !== 'all') {
      query += ' AND type = ?';
      params.push(type);
    }

    query += ' ORDER BY created_at DESC';
    const [invoices] = await conn.query(query, params);

    res.render('admin/invoices', { invoices, filters: req.query });
  } catch (err) {
    console.error('Error fetching invoices:', err);
    res.status(500).send('Server Error');
  }
});

router.get('/invoices/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [[invoice]] = await conn.query('SELECT * FROM invoices WHERE id = ?', [id]);

    if (!invoice) return res.status(404).send('Invoice not found');

    const [[booking]] = await conn.query(
      'SELECT b.booking_code, v.name AS vehicle_name FROM bookings b JOIN vehicles v ON b.vehicle_id = v.id WHERE b.id = ?',
      [invoice.booking_id]
    );

    res.render('admin/invoice-detail', { invoice, booking });
  } catch (err) {
    console.error('Error fetching invoice detail:', err);
    res.status(500).send('Server Error');
  }
});

module.exports = router;
