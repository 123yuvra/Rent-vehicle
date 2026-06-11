const express = require('express');
const router = express.Router();
const passport = require('passport');
const conn = require('../conn');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const path = require('path');
const multer = require('multer');
const fs = require('fs');

const { 
  createNotification, 
  getDashboardLink, 
  normalizeDashboardTab 
} = require('../notificationService');

const { 
  sendWelcomeEmail, 
  sendPasswordResetEmail, 
  sendBookingRequestReceived,
  sendBookingConfirmation, 
  sendPartnerStatusUpdate 
} = require('../utils/mailer');

const bookingService = require('../utils/bookingService');
const validators = require('../utils/validators');

const isAuthenticated = (req, res, next) => {
  if (req.session.userId || req.isAuthenticated()) {
    return next();
  }
  const redirectUrl = req.originalUrl;
  res.redirect(`/login?returnTo=${encodeURIComponent(redirectUrl)}`);
};


// user pages
router.get(['/', '/home', '/index'], async (req, res) => {
  try {
    const [vehicles] = await conn.query("SELECT * FROM vehicles WHERE approval_status = 'approved' AND status NOT IN ('maintenance', 'blocked')");
    res.render('user/index', { vehicles });
  } catch (err) {
    console.error(err);
    res.render('user/index', { vehicles: [] });
  }
});

router.get('/about', (req, res) => {
  res.render('user/about');
});

router.get('/terms', (req, res) => {
  res.render('user/terms');
});

router.get('/privacy', (req, res) => {
  res.render('user/privacy');
});

router.get('/cancellation', (req, res) => {
  res.render('user/cancellation');
});

router.get('/faq', (req, res) => {
  res.render('user/faq');
});

router.get('/vehicles', async (req, res) => {
  const {
    category,
    city,
    minPrice,
    maxPrice,
    search,
    pickup,
    dropoff,
    pickup_date,
    return_date
  } = req.query;
  const selectedPickupDate = pickup_date || pickup || '';
  const selectedReturnDate = return_date || dropoff || '';
  let query = 'SELECT * FROM vehicles WHERE 1=1';
  const params = [];

  if (category && category !== 'all') {
    query += ' AND category = ?';
    params.push(category);
  }
  if (city && city !== 'all') {
    query += ' AND city = ?';
    params.push(city);
  }
  if (minPrice) {
    query += ' AND price_per_day >= ?';
    params.push(minPrice);
  }
  if (maxPrice) {
    query += ' AND price_per_day <= ?';
    params.push(maxPrice);
  }
  if (search) {
    query += ' AND (name LIKE ? OR description LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }

  // Mandatory Filter: Only show approved and currently available/unblocked vehicles
  query += " AND approval_status = 'approved' AND status NOT IN ('maintenance', 'blocked')";

  // Date-based Availability Filter
  if (selectedPickupDate && selectedReturnDate) {
    // 1. Exclude vehicles with conflicting bookings
    query += ` AND id NOT IN (
      SELECT vehicle_id FROM bookings 
      WHERE status NOT IN ('cancelled', 'completed')
      AND (pickup_date < ? AND return_date > ?)
    )`;
    params.push(selectedReturnDate, selectedPickupDate);

    // 2. Exclude vehicles with partner-blocked dates (unavailability)
    query += ` AND id NOT IN (
      SELECT vehicle_id FROM vehicle_unavailability
      WHERE (start_date < ? AND end_date > ?)
    )`;
    params.push(selectedReturnDate, selectedPickupDate);
  }

  try {
    const [vehicles] = await conn.query(query, params);
    res.render('user/vehicles', {
      vehicles,
      filters: {
        ...req.query,
        pickup_date: selectedPickupDate,
        return_date: selectedReturnDate
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading vehicles');
  }
});

router.get('/vehicle-details', async (req, res) => {
  const { id, pickup, dropoff, pickup_date, return_date } = req.query;
  const selectedPickupDate = pickup_date || pickup || '';
  const selectedReturnDate = return_date || dropoff || '';
  try {
    const [[vehicle]] = await conn.query('SELECT * FROM vehicles WHERE id = ?', [id]);
    if (!vehicle) return res.status(404).send('Vehicle not found');

    // Fetch reviews for this vehicle
    const [reviews] = await conn.query(
      'SELECT r.*, u.full_name FROM vehicle_reviews r JOIN users u ON r.user_id = u.id WHERE r.vehicle_id = ? AND r.is_hidden = FALSE ORDER BY r.created_at DESC',
      [id]
    );

    res.render('user/vehicle-details', {
      vehicle,
      reviews,
      dateQuery: {
        pickup_date: selectedPickupDate,
        return_date: selectedReturnDate
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading vehicle details');
  }
});


// Multer configuration for document uploads (directory is ensured by main server or ensure_schema)

// Configure multer for document uploads
const docStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, '..', 'assets', 'images', 'uploads'));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${Date.now()}_${file.fieldname}${ext}`);
  }
});

const uploadDocs = multer({ storage: docStorage });

router.get('/booking', async (req, res) => {
  const { vehicle_id } = req.query;
  const userId = req.session.userId;
  try {
    const [[vehicle]] = await conn.query('SELECT * FROM vehicles WHERE id = ?', [vehicle_id]);

    let user = null;
    if (userId) {
      const [[userRecord]] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
      user = userRecord;
    }

    const razorpayConfigured = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
    const [addons] = await conn.query('SELECT * FROM booking_addons WHERE is_available = TRUE LIMIT 4');
 
    res.render('user/booking', {
      vehicle,
      user,
      razorpayConfigured,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID,
      addons
    });
  } catch (err) {
    console.error(err);
    res.render('user/booking', {
      vehicle: null,
      user: null,
      razorpayConfigured: false,
      razorpayKeyId: null,
      addons: []
    });
  }
});

router.post('/booking/razorpay-order', validators.bookingSchema, async (req, res) => {
  const { vehicle_id, pickup_date, return_date, addons } = req.body;

  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    return res.status(503).json({ error: 'Online payments are currently unavailable. Please use Pay at Pickup.' });
  }

  try {
    const isAvailable = await bookingService.checkVehicleAvailability(conn, vehicle_id, pickup_date, return_date);
    if (!isAvailable) {
      return res.status(400).json({ error: 'Vehicle is already booked for these dates' });
    }

    const { total_amount } = await bookingService.calculateBookingTotals(conn, vehicle_id, pickup_date, return_date, addons);
    const amountPaise = total_amount * 100;

    const rzp = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });
    const order = await rzp.orders.create({
      amount: amountPaise,
      currency: 'INR',
      receipt: `bk_${Date.now()}`
    });
    res.json({
      key_id: process.env.RAZORPAY_KEY_ID,
      order_id: order.id,
      amount: order.amount,
      currency: order.currency || 'INR'
    });
  } catch (err) {
    console.error('Razorpay Order Error:', err);
    res.status(500).json({ error: err.message || 'Failed to create payment order' });
  }
});


router.post('/booking', uploadDocs.fields([
  { name: 'dl_front', maxCount: 1 },
  { name: 'dl_back', maxCount: 1 },
  { name: 'id_proof', maxCount: 1 }
]), validators.bookingSchema, async (req, res) => {
  const {
    vehicle_id, name, email, phone, emergency_contact,
    pickup_date, return_date, addons,
    razorpay_payment_id, razorpay_order_id, razorpay_signature,
    payment_method: paymentMethodRaw
  } = req.body;

  const connection = await conn.getConnection();
  try {
    await connection.beginTransaction();

    // 1. User Resolution (Auth or Guest)
    let userId = req.session.userId || (req.user ? req.user.id : null);
    let userRecord = null;

    if (userId) {
      const [[u]] = await connection.query('SELECT * FROM users WHERE id = ?', [userId]);
      userRecord = u;
    } else {
      const [[existing]] = await connection.query('SELECT * FROM users WHERE email = ? OR phone = ? LIMIT 1', [email, phone]);
      if (existing) {
        userId = existing.id;
        userRecord = existing;
      } else {
        const tempPassword = crypto.randomBytes(8).toString('hex');
        const hashedPassword = await bcrypt.hash(tempPassword, 10);
        const [userResult] = await connection.query(
          'INSERT INTO users (full_name, email, phone, password) VALUES (?, ?, ?, ?)',
          [name, email, phone, hashedPassword]
        );
        userId = userResult.insertId;
        const userCode = 'USR-' + String(userId).padStart(3, '0');
        await connection.query('UPDATE users SET user_code = ? WHERE id = ?', [userCode, userId]);
        console.log(`[GUEST USER] Email: ${email} | Temp Password: ${tempPassword}`);
      }
    }

    // 2. Document Handling
    const dl_front = (req.files['dl_front'] ? `/img/uploads/${req.files['dl_front'][0].filename}` : null) || userRecord?.dl_front;
    const dl_back = (req.files['dl_back'] ? `/img/uploads/${req.files['dl_back'][0].filename}` : null) || userRecord?.dl_back;
    const id_proof = (req.files['id_proof'] ? `/img/uploads/${req.files['id_proof'][0].filename}` : null) || userRecord?.aadhar_card;

    // 3. Availability & Totals
    const [[vehicle]] = await connection.query('SELECT id, status, name, partner_id FROM vehicles WHERE id = ?', [vehicle_id]);
    if (!vehicle) throw new Error('Vehicle not found');

    const isAvailable = await bookingService.checkVehicleAvailability(connection, vehicle_id, pickup_date, return_date);
    if (!isAvailable) throw new Error('Vehicle unavailable for selected dates.');

    const totals = await bookingService.calculateBookingTotals(connection, vehicle_id, pickup_date, return_date, Array.isArray(addons) ? addons : (addons ? [addons] : []));
    const payment = bookingService.resolvePaymentFields(req.body);

    // 4. Create Booking
    const [result] = await connection.query(
      `INSERT INTO bookings (
        user_id, vehicle_id, pickup_date, return_date, 
        base_amount, addons_amount, tax_amount, refundable_deposit, total_amount, 
        addons, emergency_contact, dl_front, dl_back, id_proof, 
        payment_method, payment_status, payment_reference, razorpay_order_id, 
        status, partner_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        userId, vehicle_id, pickup_date, return_date,
        totals.base_amount, totals.addons_amount, totals.tax_amount, totals.refundable_deposit, totals.total_amount,
        Array.isArray(addons) ? addons.join(', ') : (addons || ''),
        emergency_contact, dl_front, dl_back, id_proof,
        payment.payment_method, payment.payment_status, payment.payment_reference, payment.razorpay_order_id,
        vehicle.partner_id ? 'pending' : 'accepted'
      ]
    );

    const bookingId = result.insertId;
    const bookingCode = 'BK-' + String(bookingId).padStart(4, '0');
    await connection.query('UPDATE bookings SET booking_code = ? WHERE id = ?', [bookingCode, bookingId]);
    await connection.query('UPDATE vehicles SET status = "booked" WHERE id = ?', [vehicle_id]);

    await createNotification(connection, {
      userId,
      title: 'Booking request submitted',
      message: `Your booking ${bookingCode} for ${vehicle.name} has been received.`,
      type: 'info',
      linkUrl: getDashboardLink('bookings'),
      sourceType: 'booking',
      sourceId: bookingId
    });

    sendBookingRequestReceived({ full_name: name || userRecord?.full_name, email: email || userRecord?.email }, { 
        booking_code: bookingCode, 
        vehicle_name: vehicle.name 
    }).catch(e => console.error('Email Error:', e));

    await connection.commit();
    res.redirect('/user/dashboard?booked=success');
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Booking Error:', err);
    res.status(err.code === 'PAYMENT_VERIFY' ? 400 : 500).send(err.message || 'Booking failed.');
  } finally {
    connection.release();
  }
});

// Auth & Dashboard
router.get('/login', (req, res) => {
  res.render('user/login', {
    error: req.query.error === 'invalid',
    registered: req.query.registered === 'success',
    reset: req.query.reset === 'success',
    returnTo: req.query.returnTo || ''
  });
});

router.post('/login', validators.loginSchema, async (req, res) => {
  const { email, password, returnTo } = req.body;
  try {
    const [[user]] = await conn.query('SELECT * FROM users WHERE email = ?', [email]);
    if (user && user.password) {
      const isMatch = await bcrypt.compare(password, user.password);
      if (isMatch) {
        req.session.userId = user.id;
        const redirectUrl = returnTo && returnTo.startsWith('/') ? returnTo : '/user/dashboard';
        return res.redirect(redirectUrl);
      }
    }
    res.redirect('/login?error=invalid' + (returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''));
  } catch (err) {
    console.error('Login Error:', err);
    res.status(500).send('Error during login');
  }
});

router.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

router.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login?error=auth_failed' }),
  function (req, res) {
    req.session.userId = req.user.id;
    res.redirect('/user/dashboard');
  }
);

router.get('/forgot-password', (req, res) => {
  res.render('user/forgot-password', {
    sent: req.query.sent === 'success',
    error: req.query.error || null
  });
});

router.post('/forgot-password', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  if (!email) return res.redirect('/forgot-password?error=missing');

  try {
    const [[user]] = await conn.query('SELECT id, email FROM users WHERE email = ? LIMIT 1', [email]);
    if (user) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

      await conn.query(
        'UPDATE users SET reset_token = ?, reset_token_expires_at = ? WHERE id = ?',
        [tokenHash, expiresAt, user.id]
      );

      const resetLink = `${process.env.BASE_URL || 'http://localhost:3000'}/reset-password?token=${rawToken}`;
      sendPasswordResetEmail(user, resetLink).catch(e => console.error('Reset Email Error:', e));
    }
    return res.redirect('/forgot-password?sent=success');
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.redirect('/forgot-password?error=server');
  }
});

router.get('/reset-password', async (req, res) => {
  const token = (req.query.token || '').trim();
  if (!token) return res.redirect('/forgot-password?error=invalid_token');

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const [[user]] = await conn.query(
      'SELECT id FROM users WHERE reset_token = ? AND reset_token_expires_at > NOW() LIMIT 1',
      [tokenHash]
    );

    if (!user) {
      return res.render('user/reset-password', {
        token: '',
        error: 'This reset link is invalid or expired.',
        success: false
      });
    }

    return res.render('user/reset-password', { token, error: null, success: false });
  } catch (err) {
    console.error('Reset password page error:', err);
    return res.render('user/reset-password', {
      token: '',
      error: 'Unable to process this reset link.',
      success: false
    });
  }
});

router.post('/reset-password', async (req, res) => {
  const { token, password, confirmPassword } = req.body;

  if (!token) return res.redirect('/forgot-password?error=invalid_token');
  if (!password || password.length < 6) {
    return res.render('user/reset-password', { token, error: 'Password must be at least 6 characters.', success: false });
  }
  if (password !== confirmPassword) {
    return res.render('user/reset-password', { token, error: 'Passwords do not match.', success: false });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const [[user]] = await conn.query(
      'SELECT id FROM users WHERE reset_token = ? AND reset_token_expires_at > NOW() LIMIT 1',
      [tokenHash]
    );

    if (!user) {
      return res.render('user/reset-password', { token: '', error: 'Invalid or expired link.', success: false });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await conn.query(
      'UPDATE users SET password = ?, reset_token = NULL, reset_token_expires_at = NULL WHERE id = ?',
      [hashedPassword, user.id]
    );

    return res.redirect('/login?reset=success');
  } catch (err) {
    console.error('Reset password submit error:', err);
    return res.render('user/reset-password', { token, error: 'Unable to reset password.', success: false });
  }
});

router.get('/logout', (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    req.session.destroy(() => {
      res.redirect('/');
    });
  });
});

router.get('/register', (req, res) => res.render('user/register'));

router.post('/register', uploadDocs.fields([
  { name: 'dl_front', maxCount: 1 },
  { name: 'dl_back', maxCount: 1 },
  { name: 'aadhar_card', maxCount: 1 }
]), validators.registerSchema, async (req, res) => {
  const { firstName, lastName, email, phone, password } = req.body;

  if (!req.files || !req.files['dl_front'] || !req.files['dl_back'] || !req.files['aadhar_card']) {
    return res.status(400).send('All documents (DL Front, DL Back, and Aadhar Card) are required.');
  }

  const dl_front = `/img/uploads/${req.files['dl_front'][0].filename}`;
  const dl_back = `/img/uploads/${req.files['dl_back'][0].filename}`;
  const aadhar_card = `/img/uploads/${req.files['aadhar_card'][0].filename}`;

  const fullName = `${firstName} ${lastName}`;
  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    const [[existing]] = await connection.query('SELECT id FROM users WHERE email = ? OR phone = ?', [email, phone]);
    if (existing) {
      await connection.rollback();
      return res.status(400).send('User already exists with this email or phone.');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await connection.query(
      'INSERT INTO users (full_name, email, phone, password, status, dl_front, dl_back, aadhar_card) VALUES (?, ?, ?, ?, "active", ?, ?, ?)',
      [fullName, email, phone, hashedPassword, dl_front, dl_back, aadhar_card]
    );

    const userId = result.insertId;
    const userCode = 'USR-' + String(userId).padStart(3, '0');
    await connection.query('UPDATE users SET user_code = ? WHERE id = ?', [userCode, userId]);

    sendWelcomeEmail({ id: userId, full_name: fullName, email: email }).catch(e => console.error('Email Error:', e));

    // Notify Admin of New User
    await createNotification(connection, {
      userId: null, // Admin
      title: 'New User Registered',
      message: `${fullName} (${email}) has just joined the platform.`,
      type: 'info',
      linkUrl: `/admin/users?search=${encodeURIComponent(userCode)}`,
      sourceType: 'user_registration',
      sourceId: userId
    });

    await connection.commit();
    res.redirect('/login?registered=success');
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Registration Error:', err);
    res.status(500).send('Registration failed. Please try again.');
  } finally {
    if (connection) connection.release();
  }
});

router.get('/user/dashboard', isAuthenticated, async (req, res) => {
  const userId = req.session.userId || req.user.id;


  const update_status = req.query.update;
  const kyc_status = req.query.kyc;
  const activeTab = normalizeDashboardTab(req.query.tab || (req.query['v-pills-kyc-tab'] ? 'kyc' : 'dashboard'));

  try {
    if (activeTab === 'notifications') {
      await conn.query(
        `UPDATE notifications
         SET is_read = TRUE,
             read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
         WHERE user_id = ? AND is_read = FALSE`,
        [userId]
      );
    }

    const [[user]] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
    const [bookings] = await conn.query(
      `SELECT
         b.*,
         v.name AS vehicle_name,
         v.image_url,
         v.brand AS vehicle_brand,
         v.category AS vehicle_category,
         vr.rating AS submitted_rating,
         vr.review_text AS submitted_review
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       LEFT JOIN vehicle_reviews vr ON vr.booking_id = b.id
       WHERE b.user_id = ?
       ORDER BY b.created_at DESC`,
      [userId]
    );

    // Show the most recent notifications first while keeping summary counts for the UI.
    const [notifications] = await conn.query(
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY is_read ASC, created_at DESC LIMIT 25',
      [userId]
    );
    const [[notificationCounts]] = await conn.query(
      `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN is_read = FALSE THEN 1 ELSE 0 END) AS unread_total,
          SUM(CASE WHEN type = 'success' THEN 1 ELSE 0 END) AS success_total,
          SUM(CASE WHEN type = 'warning' THEN 1 ELSE 0 END) AS warning_total
       FROM notifications
       WHERE user_id = ?`,
      [userId]
    );

    // Find the most relevant active/upcoming ride
    // Logic: Look for 'confirmed' or 'pending' status. Since ordered by created_at DESC, the first one is the latest.
    const activeBooking = bookings.find(b => b.status === 'confirmed' || b.status === 'pending') || null;

    res.render('user/dashboard', {
      user,
      bookings,
      activeBooking,
      notifications,
      activeTab,
      notificationSummary: {
        total: notificationCounts.total || 0,
        unread: notificationCounts.unread_total || 0,
        success: notificationCounts.success_total || 0,
        warning: notificationCounts.warning_total || 0
      },
      unreadNotificationCount: notificationCounts.unread_total || 0,
      update_status,
      kyc_status,
      query: req.query
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading dashboard');
  }
});

router.get('/booking/:id/bill', isAuthenticated, async (req, res) => {
  const { id } = req.params;
  const userId = req.session.userId || req.user.id;
  try {
    const [[booking]] = await conn.query(
      `SELECT b.*, v.name AS vehicle_name, v.brand AS vehicle_brand, v.image_url AS vehicle_image,
              v.category AS vehicle_category, v.vehicle_code,
              u.full_name AS user_name, u.email AS user_email, u.phone AS user_phone
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       JOIN users u ON b.user_id = u.id
       WHERE b.id = ? AND b.user_id = ?`,
      [id, userId]
    );

    if (!booking) return res.status(404).send('Booking not found');

    // Fetch settings for tax and currency if possible
    let settings = { app_name: 'Rental Bike', tax_rate: '10', currency: 'INR (₹)', support_email: 'support@rentalbike.com' };
    try {
      const [rows] = await conn.query('SELECT setting_key, setting_value FROM app_settings');
      rows.forEach(row => {
        settings[row.setting_key] = row.setting_value;
      });
    } catch (e) {
      // app_settings table might not exist yet
    }

    res.render('user/booking-bill', { booking, settings });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error generating bill');
  }
});

router.get('/user/bookings/:id', isAuthenticated, async (req, res) => {
  const { id } = req.params;
  const userId = req.session.userId || req.user.id;
  try {
    const [[booking]] = await conn.query(
      `SELECT b.*, 
              v.name AS vehicle_name, v.brand AS vehicle_brand, v.image_url AS vehicle_image,
              v.category AS vehicle_category, v.vehicle_code,
              p.business_name AS partner_name, p.phone AS partner_phone, p.address AS partner_address
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       LEFT JOIN partner_applications p ON v.partner_id = p.id
       WHERE b.id = ? AND b.user_id = ?`,
      [id, userId]
    );

    if (!booking) return res.status(404).send('Booking not found');

    res.render('user/booking-details', { booking });
  } catch (err) {
    console.error('User Booking Detail Error:', err);
    res.status(500).send('Server Error');
  }
});


router.post('/user/update-profile', isAuthenticated, validators.profileUpdateSchema, async (req, res) => {
  const { full_name, phone } = req.body;
  const userId = req.session.userId || req.user.id;

  try {
    await conn.query(
      'UPDATE users SET full_name = ?, phone = ? WHERE id = ?',
      [full_name.trim(), phone.trim(), userId]
    );
    res.redirect('/user/dashboard?tab=profile&update=success');
  } catch (err) {
    console.error('Profile Update Error:', err);
    res.redirect('/user/dashboard?tab=profile&update=error');
  }
});



router.post('/booking/:id/cancel', isAuthenticated, async (req, res) => {
  const { id } = req.params;
  const userId = req.session.userId || req.user.id;
  try {
    const [[booking]] = await conn.query('SELECT * FROM bookings WHERE id = ? AND user_id = ?', [id, userId]);
    if (!booking) return res.status(403).send('Booking not found or not authorized');

    if (booking.status === 'cancelled' || booking.status === 'completed') {
      return res.redirect('/user/dashboard');
    }

    const connection = await conn.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('UPDATE bookings SET status = ? WHERE id = ?', ['cancelled', id]);
      await connection.query('UPDATE vehicles SET status = ? WHERE id = ?', ['available', booking.vehicle_id]);
      await createNotification(connection, {
        userId: req.session.userId,
        title: 'Booking cancelled',
        message: `Your booking ${booking.booking_code || `#${booking.id}`} has been cancelled successfully.`,
        type: 'warning',
        linkUrl: getDashboardLink('bookings'),
        sourceType: 'booking',
        sourceId: booking.id
      });
      await connection.commit();
      res.redirect('/user/dashboard?cancelled=success');
    } catch (err) {
      await connection.rollback();
      console.error(err);
      res.status(500).send('Error cancelling booking');
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).send('Error cancelling booking');
  }
});

router.post('/booking/:id/rate', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');

  const { id } = req.params;
  const ratingValue = Number(req.body.rating);
  const reviewText = (req.body.review_text || '').trim();

  if (!Number.isFinite(ratingValue) || ratingValue < 1 || ratingValue > 5) {
    return res.redirect('/user/dashboard?tab=bookings&rating=invalid');
  }

  const connection = await conn.getConnection();
  try {
    await connection.beginTransaction();

    const [[booking]] = await connection.query(
      `SELECT id, user_id, vehicle_id, status, booking_code
       FROM bookings
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
      [id, req.session.userId]
    );

    if (!booking) {
      await connection.rollback();
      return res.redirect('/user/dashboard?tab=bookings&rating=not_found');
    }

    if (booking.status !== 'completed') {
      await connection.rollback();
      return res.redirect('/user/dashboard?tab=bookings&rating=not_allowed');
    }

    await connection.query(
      `INSERT INTO vehicle_reviews (booking_id, user_id, vehicle_id, rating, review_text)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         rating = VALUES(rating),
         review_text = VALUES(review_text),
         updated_at = CURRENT_TIMESTAMP`,
      [booking.id, req.session.userId, booking.vehicle_id, ratingValue, reviewText || null]
    );

    const [[vehicleRating]] = await connection.query(
      `SELECT ROUND(AVG(rating), 1) AS avg_rating
       FROM vehicle_reviews
       WHERE vehicle_id = ?`,
      [booking.vehicle_id]
    );

    await connection.query(
      'UPDATE vehicles SET rating = ? WHERE id = ?',
      [vehicleRating.avg_rating || 0, booking.vehicle_id]
    );

    await createNotification(connection, {
      userId: req.session.userId,
      title: 'Thanks for your review',
      message: `Your rating for booking ${booking.booking_code || `#${booking.id}`} was saved successfully.`,
      type: 'success',
      linkUrl: getDashboardLink('bookings'),
      sourceType: 'review',
      sourceId: booking.id
    });

    await connection.commit();
    return res.redirect('/user/dashboard?tab=bookings&rating=success');
  } catch (err) {
    await connection.rollback();
    console.error('Vehicle rating submission error:', err);
    return res.redirect('/user/dashboard?tab=bookings&rating=error');
  } finally {
    connection.release();
  }
});

router.get('/profile', isAuthenticated, async (req, res) => {
  const userId = req.session.userId || req.user.id;
  try {
    const [[user]] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
    res.render('user/profile', { user });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading profile');
  }
});

router.get('/contact', async (req, res) => {
  let user = null;
  if (req.session.userId) {
    try {
      const [[u]] = await conn.query('SELECT * FROM users WHERE id = ?', [req.session.userId]);
      user = u || null;
    } catch (e) {
      console.error('Contact GET user fetch error:', e);
    }
  }
  res.render('user/contact', {
    user,
    sent: req.query.sent || null
  });
});

router.post('/contact', async (req, res) => {
  const { full_name, email, phone, subject, message } = req.body;

  // Basic validation
  if (!full_name || !email || !subject || !message) {
    return res.redirect('/contact?sent=error');
  }

  try {
    let linkedUserId = req.session.userId || null;

    if (!linkedUserId) {
      const [[matchedUser]] = await conn.query(
        'SELECT id FROM users WHERE email = ? LIMIT 1',
        [email.trim()]
      );
      linkedUserId = matchedUser ? matchedUser.id : null;
    }

    const [messageResult] = await conn.query(
      'INSERT INTO contact_messages (user_id, full_name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?, ?)',
      [linkedUserId, full_name.trim(), email.trim(), phone ? phone.trim() : null, subject.trim(), message.trim()]
    );

    if (linkedUserId) {
      await createNotification(conn, {
        userId: linkedUserId,
        title: 'Support request received',
        message: `We received your message about "${subject.trim()}". Our team will reply to you here as soon as possible.`,
        type: 'info',
        linkUrl: getDashboardLink('notifications'),
        sourceType: 'contact_message',
        sourceId: messageResult.insertId
      });
    }

    // Notify Admin of New Message
    await createNotification(conn, {
      userId: null, // Admin
      title: 'New Support Message',
      message: `From: ${full_name} | Subject: ${subject.trim()}`,
      type: 'primary',
      linkUrl: '/admin/messages',
      sourceType: 'contact',
      sourceId: messageResult.insertId
    });

    res.redirect('/contact?sent=success');
  } catch (err) {
    console.error('Contact form submission error:', err);
    res.redirect('/contact?sent=error');
  }
});

router.post('/subscribe', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();

  if (!email) {
    return res.redirect('/?subscribe=invalid');
  }

  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailPattern.test(email)) {
    return res.redirect('/?subscribe=invalid');
  }

  try {
    await conn.query(
      `INSERT INTO newsletter_subscribers (email, is_active)
       VALUES (?, TRUE)
       ON DUPLICATE KEY UPDATE
         is_active = TRUE,
         subscribed_at = CURRENT_TIMESTAMP`,
      [email]
    );

    res.redirect('/?subscribe=success');
  } catch (err) {
    console.error('Newsletter subscription error:', err);
    res.redirect('/?subscribe=error');
  }
});

// KYC Document Upload
router.post('/upload-kyc', isAuthenticated, uploadDocs.fields([
  { name: 'dl_front', maxCount: 1 },
  { name: 'dl_back', maxCount: 1 },
  { name: 'aadhar_card', maxCount: 1 }
]), async (req, res) => {
  const userId = req.session.userId || req.user.id;
  const files = req.files;

  try {
    // Get current user data
    const [[user]] = await conn.query('SELECT dl_front, dl_back, aadhar_card FROM users WHERE id = ?', [userId]);

    // Delete old files if they exist
    const fs = require('fs');
    const path = require('path');
    const uploadDir = path.join(__dirname, '..', 'assets', 'images', 'uploads');

    if (user) {
      [user.dl_front, user.dl_back, user.aadhar_card].forEach(doc => {
        if (doc && doc.startsWith('/assets/images/uploads/')) {
          const filePath = path.join(__dirname, '..', doc.replace('/assets', 'assets'));
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
        }
      });
    }

    // Update with new files
    const dl_front = files['dl_front'] ? `/assets/images/uploads/${files['dl_front'][0].filename}` : user.dl_front;
    const dl_back = files['dl_back'] ? `/assets/images/uploads/${files['dl_back'][0].filename}` : user.dl_back;
    const aadhar_card = files['aadhar_card'] ? `/assets/images/uploads/${files['aadhar_card'][0].filename}` : user.aadhar_card;

    await conn.query(
      'UPDATE users SET dl_front = ?, dl_back = ?, aadhar_card = ? WHERE id = ?',
      [dl_front, dl_back, aadhar_card, userId]
    );

    // Notify Admin of Document Upload
    const [[userData]] = await conn.query('SELECT full_name FROM users WHERE id = ?', [userId]);
    await createNotification(conn, {
      userId: null, // Admin
      title: 'KYC Documents Uploaded',
      message: `${userData.full_name} has uploaded new KYC documents.`,
      type: 'warning',
      linkUrl: `/admin/users?search=${encodeURIComponent(userData.full_name)}`,
      sourceType: 'kyc_upload',
      sourceId: userId
    });

    res.redirect('/user/dashboard?v-pills-kyc-tab&kyc=uploaded');
  } catch (err) {
    console.error('KYC Upload Error:', err);
    res.redirect('/user/dashboard?v-pills-kyc-tab&kyc=error');
  }
});

// Apply for KYC Verification
router.post('/apply-kyc', isAuthenticated, async (req, res) => {
  const userId = req.session.userId || req.user.id;

  try {
    // Check if all documents are uploaded
    const [[user]] = await conn.query('SELECT dl_front, dl_back, aadhar_card FROM users WHERE id = ?', [userId]);

    if (!user.dl_front || !user.dl_back || !user.aadhar_card) {
      return res.redirect('/user/dashboard?v-pills-kyc-tab&kyc=missing');
    }

    // Set status to pending
    await conn.query('UPDATE users SET kyc_status = ? WHERE id = ?', ['pending', userId]);

    await createNotification(conn, {
      userId,
      title: 'KYC submitted for review',
      message: 'Your KYC documents were submitted successfully. Our team is now reviewing them.',
      type: 'info',
      linkUrl: getDashboardLink('kyc'),
      sourceType: 'kyc',
      sourceId: userId
    });

    res.redirect('/user/dashboard?v-pills-kyc-tab&kyc=applied');
  } catch (err) {
    console.error('KYC Apply Error:', err);
    res.redirect('/user/dashboard?v-pills-kyc-tab&kyc=error');
  }
});

// Mark notification as read
router.post('/notification/:id/read', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not authenticated' });

  const { id } = req.params;
  const userId = req.session.userId;
  const shouldMarkRead = !(
    req.body &&
    (req.body.read === false || req.body.read === 'false' || req.body.read === 0 || req.body.read === '0')
  );

  try {
    const [result] = await conn.query(
      `UPDATE notifications
       SET is_read = ?,
           read_at = CASE
             WHEN ? THEN COALESCE(read_at, CURRENT_TIMESTAMP)
             ELSE NULL
           END
       WHERE id = ? AND user_id = ?`,
      [shouldMarkRead, shouldMarkRead, id, userId]
    );

    if (!result.affectedRows) {
      return res.status(404).json({ error: 'Notification not found' });
    }

    const [[counts]] = await conn.query(
      'SELECT COUNT(*) AS unread_total FROM notifications WHERE user_id = ? AND is_read = FALSE',
      [userId]
    );

    res.json({
      success: true,
      read: shouldMarkRead,
      unreadTotal: counts.unread_total || 0
    });
  } catch (err) {
    console.error('Mark notification read error:', err);
    res.status(500).json({ error: 'Failed to mark as read' });
  }
});

router.post('/notifications/read-all', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not authenticated' });

  const userId = req.session.userId;

  try {
    await conn.query(
      `UPDATE notifications
       SET is_read = TRUE,
           read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
       WHERE user_id = ? AND is_read = FALSE`,
      [userId]
    );

    res.json({
      success: true,
      unreadTotal: 0
    });
  } catch (err) {
    console.error('Mark all notifications read error:', err);
    res.status(500).json({ error: 'Failed to mark all notifications as read' });
  }
});



// --- Partnership Module Routes ---

const requireAuth = (req, res, next) => {
  if (!req.session.userId) return res.redirect('/login');
  next();
};

const requirePartner = async (req, res, next) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    const [[partner]] = await conn.query('SELECT * FROM partner_applications WHERE user_id = ? AND status = "approved"', [req.session.userId]);
    if (!partner) return res.status(403).send('Access Denied: You are not an approved partner.');
    req.partner = partner;
    next();
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
};

router.get('/become-partner', requireAuth, async (req, res) => {
  try {
    const [[application]] = await conn.query('SELECT * FROM partner_applications WHERE user_id = ?', [req.session.userId]);
    res.render('user/partnership_apply', { application, success: req.query.success });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/become-partner', requireAuth, uploadDocs.fields([
  { name: 'identity_proof_file', maxCount: 1 },
  { name: 'address_proof_file', maxCount: 1 },
  { name: 'business_address_proof_file', maxCount: 1 },
  { name: 'owner_photo', maxCount: 1 },
  { name: 'partnership_deed', maxCount: 1 },
  { name: 'incorporation_cert', maxCount: 1 },
  { name: 'gst_reg', maxCount: 1 }
]), async (req, res) => {
  const {
    business_name, business_type, city, phone, address,
    identity_proof_type, identity_proof_number,
    address_proof_type,
    business_address_proof_type,
    num_employees, nature_of_work,
    bank_name, account_no, ifsc_code, account_holder
  } = req.body;

  const files = req.files || {};
  const identity_proof_file = files.identity_proof_file ? `/img/uploads/${files.identity_proof_file[0].filename}` : null;
  const address_proof_file = files.address_proof_file ? `/img/uploads/${files.address_proof_file[0].filename}` : null;
  const business_address_proof_file = files.business_address_proof_file ? `/img/uploads/${files.business_address_proof_file[0].filename}` : null;
  const owner_photo = files.owner_photo ? `/img/uploads/${files.owner_photo[0].filename}` : null;
  const partnership_deed = files.partnership_deed ? `/img/uploads/${files.partnership_deed[0].filename}` : null;
  const incorporation_cert = files.incorporation_cert ? `/img/uploads/${files.incorporation_cert[0].filename}` : null;
  const gst_reg = files.gst_reg ? `/img/uploads/${files.gst_reg[0].filename}` : null;

  try {
    const [[existing]] = await conn.query('SELECT * FROM partner_applications WHERE user_id = ?', [req.session.userId]);

    // Prepare column-value mapping
    const applicationData = {
      user_id: req.session.userId,
      business_name,
      business_type,
      city,
      phone,
      address,
      identity_proof_type,
      identity_proof_number,
      identity_proof_file,
      address_proof_type,
      address_proof_file,
      business_address_proof_type,
      business_address_proof_file,
      num_employees: parseInt(num_employees) || 0,
      nature_of_work,
      owner_photo,
      partnership_deed,
      incorporation_cert,
      gst_reg,
      bank_name,
      account_no,
      ifsc_code,
      account_holder,
      status: 'pending'
    };

    if (existing) {
      if (existing.status === 'rejected' || existing.status === 'docs_requested') {
        const setClause = Object.keys(applicationData).map(key => `${key}=?`).join(', ');
        const values = Object.values(applicationData);
        values.push(existing.id);
        await conn.query(`UPDATE partner_applications SET ${setClause} WHERE id=?`, values);
        return res.redirect('/become-partner?success=updated');
      }
      return res.status(400).send('You already have an application.');
    }

    const columns = Object.keys(applicationData).join(', ');
    const placeholders = Object.keys(applicationData).map(() => '?').join(', ');
    const [result] = await conn.query(
      `INSERT INTO partner_applications (${columns}) VALUES (${placeholders})`,
      Object.values(applicationData)
    );

    // Notify Admin
    await createNotification(conn, {
      userId: null, // Admin notification
      title: 'New Partner Application',
      message: `A new partner application from "${business_name}" is pending review.`,
      type: 'info',
      linkUrl: '/admin/partners',
      sourceType: 'partner',
      sourceId: result.insertId
    });

    res.redirect('/become-partner?success=true');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error: ' + err.message);
  }
});


router.get('/partner/profile', requirePartner, async (req, res) => {
  try {
    res.render('user/partner_profile', {
      partner: req.partner,
      success: req.query.success === 'true',
      error: req.query.error === 'true'
    });
  } catch (err) {
    console.error('Partner Profile GET Error:', err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/profile/update', requirePartner, async (req, res) => {
  const { 
    business_name, business_type, phone, city, address,
    account_holder, bank_name, account_no, ifsc_code
  } = req.body;

  try {
    await conn.query(
      `UPDATE partner_applications SET 
        business_name = ?, 
        business_type = ?, 
        phone = ?, 
        city = ?, 
        address = ?, 
        account_holder = ?, 
        bank_name = ?, 
        account_no = ?, 
        ifsc_code = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        business_name, business_type, phone, city, address,
        account_holder, bank_name, account_no, ifsc_code,
        req.partner.id
      ]
    );

    // Notify Admin of Profile Update
    await createNotification(conn, {
      userId: null, // Admin
      title: 'Partner Profile Updated',
      message: `Partner "${business_name}" has updated their business/bank details.`,
      type: 'info',
      linkUrl: `/admin/partners/${req.partner.id}`,
      sourceType: 'partner_update',
      sourceId: req.partner.id
    });

    res.redirect('/partner/profile?success=true');
  } catch (err) {
    console.error('Partner Profile Update Error:', err);
    res.redirect('/partner/profile?error=true');
  }
});

router.get('/partner/dashboard', requirePartner, async (req, res) => {
  try {
    const [[earnings]] = await conn.query(`
      SELECT SUM(b.total_amount * 0.85) as total 
      FROM bookings b 
      JOIN vehicles v ON b.vehicle_id = v.id 
      WHERE v.partner_id = ? AND b.status IN ('confirmed', 'completed')
    `, [req.partner.id]);

    const [[wallet]] = await conn.query(
      `SELECT
         SUM(CASE WHEN payout_status = 'pending' THEN partner_share ELSE 0 END) AS pending_total,
         SUM(CASE WHEN payout_status = 'paid' THEN partner_share ELSE 0 END) AS paid_total,
         COUNT(*) AS transactions
       FROM payments
       WHERE partner_id = ?`,
      [req.partner.id]
    );

    const [vehicles] = await conn.query('SELECT * FROM vehicles WHERE partner_id = ?', [req.partner.id]);
    const [bookings] = await conn.query(
      `SELECT b.*, v.name as vehicle_name, u.full_name as user_name 
       FROM bookings b 
       JOIN vehicles v ON b.vehicle_id = v.id 
       JOIN users u ON b.user_id = u.id 
       WHERE v.partner_id = ? ORDER BY b.created_at DESC LIMIT 10`,
      [req.partner.id]
    );

    // Get most booked vehicle
    const [[mostBooked]] = await conn.query(`
      SELECT v.name, COUNT(b.id) as booking_count
      FROM vehicles v
      LEFT JOIN bookings b ON v.id = b.vehicle_id
      WHERE v.partner_id = ?
      GROUP BY v.id
      ORDER BY booking_count DESC
      LIMIT 1
    `, [req.partner.id]);

    // Get average fleet rating
    const [[fleetRating]] = await conn.query(`
      SELECT ROUND(AVG(r.rating), 1) as avg_rating, COUNT(r.id) as total_reviews
      FROM vehicle_reviews r
      JOIN vehicles v ON r.vehicle_id = v.id
      WHERE v.partner_id = ?
    `, [req.partner.id]);

    res.render('user/partner_dashboard', {
      partner: req.partner,
      stats: {
        earnings: earnings.total || 0,
        vehicles: vehicles.length,
        pendingPayout: wallet?.pending_total || 0,
        paidOut: wallet?.paid_total || 0,
        payoutTransactions: wallet?.transactions || 0,
        mostBooked: mostBooked || { name: 'N/A', booking_count: 0 },
        fleetRating: fleetRating?.avg_rating || 0,
        totalReviews: fleetRating?.total_reviews || 0
      },
      vehicles,
      bookings
    });
  } catch (err) {

    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/payouts/request', requirePartner, async (req, res) => {
  try {
    const [result] = await conn.query(
      `UPDATE payments
       SET payout_status = 'requested',
           updated_at = CURRENT_TIMESTAMP
       WHERE partner_id = ? AND payout_status = 'pending'`,
      [req.partner.id]
    );

    if (result.affectedRows > 0) {
      // Notify Admin
      await createNotification(conn, {
        userId: null, // Admin
        title: 'Payout Requested',
        message: `Partner "${req.partner.business_name}" has requested a payout for their earnings.`,
        type: 'warning',
        linkUrl: '/admin/earnings',
        sourceType: 'payout_request',
        sourceId: req.partner.id
      });
    }

    res.redirect('/partner/payouts?request=success');
  } catch (err) {
    console.error('Payout request error:', err);
    res.status(500).send('Server Error');
  }
});
router.get('/partner/payouts', requirePartner, async (req, res) => {
  try {
    const [[summary]] = await conn.query(
      `SELECT
         SUM(CASE WHEN payout_status = 'pending' THEN partner_share ELSE 0 END) AS pending_total,
         SUM(CASE WHEN payout_status = 'requested' THEN partner_share ELSE 0 END) AS requested_total,
         SUM(CASE WHEN payout_status = 'paid' THEN partner_share ELSE 0 END) AS paid_total,
         SUM(CASE WHEN payout_status = 'collected_by_partner' THEN partner_share ELSE 0 END) AS cod_total,
         COUNT(*) AS transactions
       FROM payments
       WHERE partner_id = ?`,
      [req.partner.id]
    );

    const [transactions] = await conn.query(
      `SELECT
         pay.*,
         b.booking_code,
         b.status AS booking_status,
         b.payment_method,
         v.name AS vehicle_name
       FROM payments pay
       JOIN bookings b ON pay.booking_id = b.id
       JOIN vehicles v ON b.vehicle_id = v.id
       WHERE pay.partner_id = ?
       ORDER BY pay.created_at DESC`,
      [req.partner.id]
    );

    res.render('user/partner_payouts', {
      partner: req.partner,
      summary: {
        pending: summary?.pending_total || 0,
        requested: summary?.requested_total || 0,
        paid: summary?.paid_total || 0,
        cod: summary?.cod_total || 0,
        transactions: summary?.transactions || 0
      },
      transactions
    });
  } catch (err) {
    console.error('Partner payouts page error:', err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/reports', requirePartner, async (req, res) => {
  try {
    // 1. Monthly Earnings breakdown
    const [monthlyEarnings] = await conn.query(`
      SELECT 
        DATE_FORMAT(b.pickup_date, '%Y-%m') AS month, 
        SUM(p.partner_share) AS earnings,
        COUNT(b.id) AS booking_count
      FROM bookings b
      JOIN payments p ON b.id = p.booking_id
      WHERE p.partner_id = ? AND b.status IN ('confirmed', 'completed')
      GROUP BY month
      ORDER BY month DESC
    `, [req.partner.id]);

    // 1b. Weekly Earnings breakdown
    const [weeklyEarnings] = await conn.query(`
      SELECT 
        CONCAT(YEAR(b.pickup_date), '-W', LPAD(WEEK(b.pickup_date, 1), 2, '0')) AS week, 
        SUM(p.partner_share) AS earnings,
        COUNT(b.id) AS booking_count
      FROM bookings b
      JOIN payments p ON b.id = p.booking_id
      WHERE p.partner_id = ? AND b.status IN ('confirmed', 'completed')
      GROUP BY week
      ORDER BY week DESC
      LIMIT 12
    `, [req.partner.id]);

    // 1c. Peak Time Analysis
    const [peakDays] = await conn.query(`
      SELECT DAYNAME(b.pickup_date) as day, COUNT(b.id) as count
      FROM bookings b
      JOIN vehicles v ON b.vehicle_id = v.id
      WHERE v.partner_id = ? AND b.status IN ('confirmed', 'completed')
      GROUP BY day
      ORDER BY count DESC
    `, [req.partner.id]);

    const [peakHours] = await conn.query(`
      SELECT HOUR(b.pickup_date) as hour, COUNT(b.id) as count
      FROM bookings b
      JOIN vehicles v ON b.vehicle_id = v.id
      WHERE v.partner_id = ? AND b.status IN ('confirmed', 'completed')
      GROUP BY hour
      ORDER BY hour ASC
    `, [req.partner.id]);

    // 2. Vehicle Performance Reports
    const [vehiclePerformance] = await conn.query(`
      SELECT 
        v.name, 
        v.vehicle_code,
        v.category,
        v.image_url,
        COUNT(b.id) AS booking_count,
        COALESCE(SUM(p.partner_share), 0) AS total_earnings
      FROM vehicles v
      LEFT JOIN bookings b ON v.id = b.vehicle_id
      LEFT JOIN payments p ON b.id = p.booking_id
      WHERE v.partner_id = ?
      GROUP BY v.id
      ORDER BY booking_count DESC
    `, [req.partner.id]);

    // 3. All time stats for comparison
    const [[allTimeStats]] = await conn.query(`
      SELECT 
        COUNT(b.id) as total_bookings,
        SUM(p.partner_share) as total_earnings
      FROM bookings b
      JOIN payments p ON b.id = p.booking_id
      WHERE p.partner_id = ? AND b.status IN ('confirmed', 'completed')
    `, [req.partner.id]);

    // 4. Detailed history for export/table
    const [bookingHistory] = await conn.query(`
      SELECT 
        b.booking_code,
        b.pickup_date,
        b.return_date,
        b.status,
        b.total_amount,
        p.partner_share,
        v.name as vehicle_name,
        u.full_name as user_name
      FROM bookings b
      JOIN payments p ON b.id = p.booking_id
      JOIN vehicles v ON b.vehicle_id = v.id
      JOIN users u ON b.user_id = u.id
      WHERE p.partner_id = ?
      ORDER BY b.created_at DESC
    `, [req.partner.id]);

    res.render('user/partner_earnings_report', {
      partner: req.partner,
      monthlyEarnings,
      weeklyEarnings,
      peakDays,
      peakHours,
      vehiclePerformance,
      allTimeStats: allTimeStats || { total_bookings: 0, total_earnings: 0 },
      bookingHistory
    });
  } catch (err) {
    console.error('Partner reports page error:', err);
    res.status(500).send('Server Error');
  }
});



router.get('/partner/reviews', requirePartner, async (req, res) => {
  try {
    const [reviews] = await conn.query(`
      SELECT r.*, v.name as vehicle_name, v.vehicle_code, u.full_name as user_name
      FROM vehicle_reviews r
      JOIN vehicles v ON r.vehicle_id = v.id
      JOIN users u ON r.user_id = u.id
      WHERE v.partner_id = ?
      ORDER BY r.created_at DESC
    `, [req.partner.id]);

    const [[stats]] = await conn.query(`
      SELECT ROUND(AVG(r.rating), 1) as avg_rating, COUNT(*) as total_count
      FROM vehicle_reviews r
      JOIN vehicles v ON r.vehicle_id = v.id
      WHERE v.partner_id = ?
    `, [req.partner.id]);

    res.render('user/partner_reviews', {
      partner: req.partner,
      reviews,
      stats: stats || { avg_rating: 0, total_count: 0 }
    });
  } catch (err) {
    console.error('Partner reviews page error:', err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/invoices', requirePartner, async (req, res) => {
  try {
    const [invoices] = await conn.query(
      `SELECT * FROM invoices 
       WHERE (type = 'commission' AND booking_id IN (SELECT b.id FROM bookings b JOIN vehicles v ON b.vehicle_id = v.id WHERE v.partner_id = ?))
          OR (type = 'rental' AND booking_id IN (SELECT b.id FROM bookings b JOIN vehicles v ON b.vehicle_id = v.id WHERE v.partner_id = ?))
       ORDER BY created_at DESC`,
      [req.partner.id, req.partner.id]
    );
    res.render('user/partner_invoices', { invoices, partner: req.partner });
  } catch (err) {
    console.error('Partner invoices fetch error:', err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/invoices/:id', requirePartner, async (req, res) => {
  try {
    const { id } = req.params;
    const [[invoice]] = await conn.query(
      `SELECT * FROM invoices 
       WHERE id = ? AND booking_id IN (SELECT b.id FROM bookings b JOIN vehicles v ON b.vehicle_id = v.id WHERE v.partner_id = ?)`,
      [id, req.partner.id]
    );

    if (!invoice) return res.status(404).send('Invoice not found');

    const [[booking]] = await conn.query(
      'SELECT b.booking_code, v.name AS vehicle_name FROM bookings b JOIN vehicles v ON b.vehicle_id = v.id WHERE b.id = ?',
      [invoice.booking_id]
    );

    res.render('user/invoice_view', { invoice, booking });
  } catch (err) {
    console.error('Partner invoice detail fetch error:', err);
    res.status(500).send('Server Error');
  }
});

const vehicleUploads = multer.diskStorage({
  destination: (req, file, cb) => {
    // ensure the directory exists first
    const dir = path.join(__dirname, '..', 'assets', 'images', 'vehicles');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    cb(null, `partner_${Date.now()}_${file.originalname}`);
  }
});
const uploadVehicle = multer({ storage: vehicleUploads });

// Configuration for vehicle document uploads
const vehicleDocUpload = uploadVehicle.fields([
  { name: 'image', maxCount: 1 },
  { name: 'rc_front', maxCount: 1 },
  { name: 'rc_back', maxCount: 1 },
  { name: 'insurance_copy', maxCount: 1 },
  { name: 'puc_copy', maxCount: 1 }
]);

router.get('/partner/vehicles', requirePartner, async (req, res) => {
  try {
    const [vehicles] = await conn.query(`
      SELECT v.*, 
      (SELECT COUNT(*) FROM vehicle_unavailability vu WHERE vu.vehicle_id = v.id AND vu.end_date > NOW()) as block_count,
      (SELECT COUNT(*) FROM vehicle_unavailability vu WHERE vu.vehicle_id = v.id AND NOW() BETWEEN vu.start_date AND vu.end_date) as is_blocked_now
      FROM vehicles v WHERE v.partner_id = ?`, 
      [req.partner.id]
    );
    res.render('user/partner_vehicles', { vehicles });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/add', requirePartner, vehicleDocUpload, async (req, res) => {
  const { name, brand, city, category, type, transmission, description, price_per_day, hourly_rate, features, specs, insurance_expiry, puc_expiry } = req.body;
  const files = req.files || {};
  
  // Image URL handling
  const image_url = files.image 
    ? `/assets/images/vehicles/${files.image[0].filename}` 
    : (req.body.image_url || null);

  // Document paths
  const rc_front = files.rc_front ? `/assets/images/vehicles/${files.rc_front[0].filename}` : null;
  const rc_back = files.rc_back ? `/assets/images/vehicles/${files.rc_back[0].filename}` : null;
  const insurance_copy = files.insurance_copy ? `/assets/images/vehicles/${files.insurance_copy[0].filename}` : null;
  const puc_copy = files.puc_copy ? `/assets/images/vehicles/${files.puc_copy[0].filename}` : null;

  const vCode = 'V-' + Math.floor(1000 + Math.random() * 9000);

  try {
    const [result] = await conn.query(
      `INSERT INTO vehicles (
        partner_id, vehicle_code, name, brand, city, category, type, transmission, 
        description, price_per_day, hourly_rate, features, specs, image_url, 
        rc_front, rc_back, insurance_copy, insurance_expiry, puc_copy, puc_expiry,
        approval_status, document_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending')`,
      [
        req.partner.id, vCode, name, brand, city, category, type, transmission, 
        description, price_per_day, hourly_rate || null, features || null, specs || null, image_url,
        rc_front, rc_back, insurance_copy, insurance_expiry || null, puc_copy, puc_expiry || null
      ]
    );

    // Notify Admin
    await createNotification(conn, {
      userId: null, // Admin
      title: 'New Vehicle for Approval',
      message: `Partner "${req.partner.business_name}" added a new vehicle: ${name}. Please review documents.`,
      type: 'info',
      linkUrl: '/admin/partner-vehicles',
      sourceType: 'vehicle_approval',
      sourceId: result.insertId
    });

    res.redirect('/partner/vehicles?success=added');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/availability', requirePartner, async (req, res) => {
  try {
    const [vehicles] = await conn.query(
      `SELECT v.*, 
       (SELECT COUNT(*) FROM vehicle_unavailability vu WHERE vu.vehicle_id = v.id AND vu.end_date > NOW()) as active_blocks
       FROM vehicles v WHERE v.partner_id = ?`,
      [req.partner.id]
    );

    const [allBlocks] = await conn.query(
      `SELECT vu.*, v.name as vehicle_name, v.brand as vehicle_brand 
       FROM vehicle_unavailability vu 
       JOIN vehicles v ON vu.vehicle_id = v.id 
       WHERE v.partner_id = ? 
       ORDER BY vu.start_date ASC`,
      [req.partner.id]
    );

    res.render('user/partner_availability', { vehicles, allBlocks });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/vehicles/:id/edit', requirePartner, async (req, res) => {
  try {
    const [[vehicle]] = await conn.query(
      'SELECT * FROM vehicles WHERE id = ? AND partner_id = ?',
      [req.params.id, req.partner.id]
    );

    if (!vehicle) {
      return res.status(404).send('Vehicle not found or access denied');
    }

    // Fetch blocked date ranges
    const [unavailability] = await conn.query(
      'SELECT * FROM vehicle_unavailability WHERE vehicle_id = ? ORDER BY start_date ASC',
      [vehicle.id]
    );

    res.render('user/partner_vehicle_edit', { vehicle, unavailability });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/:id/update', requirePartner, vehicleDocUpload, async (req, res) => {
  const { id } = req.params;
  const { 
    name, brand, city, category, type, transmission, description, 
    price_per_day, hourly_rate, features, specs, existing_image,
    existing_rc_front, existing_rc_back, existing_insurance_copy, 
    existing_puc_copy, insurance_expiry, puc_expiry 
  } = req.body;
  
  const files = req.files || {};
  
  // Ownership check
  try {
    // Ownership check & fetch current files for cleanup
    const [[vehicle]] = await conn.query('SELECT * FROM vehicles WHERE id = ? AND partner_id = ?', [id, req.partner.id]);
    if (!vehicle) return res.status(403).send('Unauthorized');

    const fs = require('fs');
    const path = require('path');
    const deleteFile = (filePath) => {
      if (!filePath) return;
      const fullPath = path.join(__dirname, '..', filePath.replace(/^\//, ''));
      if (fs.existsSync(fullPath)) {
        try { fs.unlinkSync(fullPath); } catch (e) { console.error('Cleanup Error:', e); }
      }
    };

    // Image URL handling
    let image_url = existing_image;
    if (files.image) {
      if (vehicle.image_url && vehicle.image_url.includes('/vehicles/')) deleteFile(vehicle.image_url);
      image_url = `/assets/images/vehicles/${files.image[0].filename}`;
    } else if (req.body.image_url) {
      image_url = req.body.image_url;
    }

    // Document handling & status tracking
    let docsChanged = false;
    
    const handleDoc = (fieldName, existingValue) => {
      if (files[fieldName]) {
        docsChanged = true;
        if (existingValue) deleteFile(existingValue);
        return `/assets/images/vehicles/${files[fieldName][0].filename}`;
      }
      return existingValue;
    };

    const rc_front = handleDoc('rc_front', existing_rc_front);
    const rc_back = handleDoc('rc_back', existing_rc_back);
    const insurance_copy = handleDoc('insurance_copy', existing_insurance_copy);
    const puc_copy = handleDoc('puc_copy', existing_puc_copy);

    // If expiries changed, we also consider it a doc change
    if (insurance_expiry !== (vehicle.insurance_expiry ? vehicle.insurance_expiry.toISOString().split('T')[0] : null)) docsChanged = true;
    if (puc_expiry !== (vehicle.puc_expiry ? vehicle.puc_expiry.toISOString().split('T')[0] : null)) docsChanged = true;

    // Status logic: Only reset if critical things changed
    let newApprovalStatus = vehicle.approval_status;
    let newDocStatus = vehicle.document_status;

    if (docsChanged) {
      newDocStatus = 'pending';
      newApprovalStatus = 'pending'; // Docs impact approval
    }

    // Core details change (price, name, etc.) might require re-approval of the listing
    if (name !== vehicle.name || brand !== vehicle.brand || price_per_day != vehicle.price_per_day) {
      newApprovalStatus = 'pending';
    }

    await conn.query(
      `UPDATE vehicles SET 
        name = ?, brand = ?, city = ?, category = ?, type = ?, transmission = ?, 
        description = ?, price_per_day = ?, hourly_rate = ?, features = ?, specs = ?, 
        image_url = ?, rc_front = ?, rc_back = ?, insurance_copy = ?, 
        insurance_expiry = ?, puc_copy = ?, puc_expiry = ?,
        approval_status = ?, document_status = ?
       WHERE id = ?`,
      [
        name, brand, city, category, type, transmission, 
        description, price_per_day, hourly_rate || null, features || null, specs || null, 
        image_url, rc_front, rc_back, insurance_copy, 
        insurance_expiry || null, puc_copy, puc_expiry || null,
        newApprovalStatus, newDocStatus,
        id
      ]
    );

    // Notify Admin only if re-approval is needed
    if (newApprovalStatus === 'pending') {
      await createNotification(conn, {
        userId: null, // Admin
        title: docsChanged ? 'Vehicle Documents Updated' : 'Vehicle Listing Updated',
        message: `Partner "${req.partner.business_name}" updated ${docsChanged ? 'documents' : 'details'} for: ${name}. Re-approval required.`,
        type: 'warning',
        linkUrl: '/admin/partner-vehicles',
        sourceType: 'vehicle_approval',
        sourceId: id
      });
    }

    res.redirect('/partner/vehicles?success=updated');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/:id/delete', requirePartner, async (req, res) => {
  const { id } = req.params;
  try {
    const [[vehicle]] = await conn.query('SELECT id FROM vehicles WHERE id = ? AND partner_id = ?', [id, req.partner.id]);
    if (!vehicle) return res.status(403).send('Unauthorized');

    await conn.query('DELETE FROM vehicles WHERE id = ?', [id]);
    res.redirect('/partner/vehicles?success=deleted');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/:id/status', requirePartner, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body; // expected 'available', 'maintenance', or 'blocked'
  
  if (!['available', 'maintenance', 'blocked'].includes(status)) {
    return res.status(400).send('Invalid status');
  }

  try {
    const [[vehicle]] = await conn.query('SELECT id, status FROM vehicles WHERE id = ? AND partner_id = ?', [id, req.partner.id]);
    if (!vehicle) return res.status(403).send('Unauthorized');

    // Prevent toggling if currently booked
    if (vehicle.status === 'booked') {
      return res.redirect('/partner/vehicles?error=booked');
    }

    await conn.query('UPDATE vehicles SET status = ? WHERE id = ?', [status, id]);
    res.redirect('/partner/vehicles?status_updated=success');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/:id/block-dates', requirePartner, async (req, res) => {
  const { id } = req.params;
  const { start_date, end_date, reason } = req.body;

  if (!start_date || !end_date) {
    return res.status(400).send('Start and End dates are required.');
  }

  try {
    const [[vehicle]] = await conn.query('SELECT id FROM vehicles WHERE id = ? AND partner_id = ?', [id, req.partner.id]);
    if (!vehicle) return res.status(403).send('Unauthorized');

    // Check for conflicts with existing bookings
    const isAvailable = await bookingService.checkVehicleAvailability(conn, id, start_date, end_date);
    if (!isAvailable) {
      return res.redirect(`/partner/vehicles/${id}/edit?error=conflict`);
    }

    await conn.query(
      'INSERT INTO vehicle_unavailability (vehicle_id, start_date, end_date, reason) VALUES (?, ?, ?, ?)',
      [id, start_date, end_date, reason || 'Partner personal use']
    );

    res.redirect('/partner/vehicles?success=blocked');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/vehicles/:id/unblock-dates/:unid', requirePartner, async (req, res) => {
  const { id, unid } = req.params;
  try {
    const [[vehicle]] = await conn.query('SELECT id FROM vehicles WHERE id = ? AND partner_id = ?', [id, req.partner.id]);
    if (!vehicle) return res.status(403).send('Unauthorized');

    await conn.query('DELETE FROM vehicle_unavailability WHERE id = ? AND vehicle_id = ?', [unid, id]);
    res.redirect('/partner/vehicles?success=unblocked');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/bookings/:id/accept', requirePartner, async (req, res) => {
  try {
    await conn.query('UPDATE bookings SET partner_status="accepted", status="confirmed" WHERE id=? AND vehicle_id IN (SELECT id FROM vehicles WHERE partner_id=?)', [req.params.id, req.partner.id]);
    
    // Notify User
    const [[booking]] = await conn.query('SELECT user_id, booking_code FROM bookings WHERE id = ?', [req.params.id]);
    if (booking) {
      await createNotification(conn, {
        userId: booking.user_id,
        title: 'Booking Accepted',
        message: `Your booking ${booking.booking_code || `#${req.params.id}`} has been accepted by the partner.`,
        type: 'success',
        linkUrl: '/user/dashboard?tab=bookings',
        sourceType: 'booking',
        sourceId: req.params.id
      });
    }

    res.redirect('/partner/dashboard?booking=accepted');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.get('/partner/bookings/:id', requirePartner, async (req, res) => {
  const { id } = req.params;
  try {
    const [[booking]] = await conn.query(
      `SELECT b.*, 
              v.name AS vehicle_name, v.brand AS vehicle_brand, v.image_url AS vehicle_image,
              v.category AS vehicle_category, v.vehicle_code, v.price_per_day,
              u.full_name AS user_name, u.email AS user_email, u.phone AS user_phone,
              u.dl_front AS user_dl_front, u.dl_back AS user_dl_back, u.aadhar_card AS user_id_proof
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       JOIN users u ON b.user_id = u.id
       WHERE b.id = ? AND v.partner_id = ?`,
      [id, req.partner.id]
    );

    if (!booking) return res.status(404).send('Booking not found');

    res.render('user/partner_booking_details', { booking, partner: req.partner });
  } catch (err) {
    console.error('Partner Booking Detail Error:', err);
    res.status(500).send('Server Error');
  }
});


router.post('/partner/bookings/:id/reject', requirePartner, async (req, res) => {
  try {
    await conn.query('UPDATE bookings SET partner_status="rejected", status="cancelled" WHERE id=? AND vehicle_id IN (SELECT id FROM vehicles WHERE partner_id=?)', [req.params.id, req.partner.id]);
    
    // Notify User
    const [[booking]] = await conn.query('SELECT user_id, booking_code FROM bookings WHERE id = ?', [req.params.id]);
    if (booking) {
      await createNotification(conn, {
        userId: booking.user_id,
        title: 'Booking Rejected',
        message: `Your booking ${booking.booking_code || `#${req.params.id}`} was unfortunately rejected by the partner.`,
        type: 'danger',
        linkUrl: '/user/dashboard?tab=bookings',
        sourceType: 'booking',
        sourceId: req.params.id
      });
    }

    res.redirect('/partner/dashboard?booking=rejected');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.post('/partner/bookings/:id/complete', requirePartner, async (req, res) => {
  const { id } = req.params;
  const connection = await conn.getConnection();
  
  try {
    await connection.beginTransaction();

    // 1. Verify booking belongs to partner and is confirmed
    const [[booking]] = await connection.query(
      `SELECT b.id, b.user_id, b.booking_code, v.name AS vehicle_name
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       WHERE b.id = ? AND v.partner_id = ? AND b.status = "confirmed"`,
      [id, req.partner.id]
    );

    if (!booking) {
      await connection.rollback();
      return res.status(404).send('Booking not found, not confirmed, or access denied');
    }

    // 2. Update booking and vehicle status
    await connection.query('UPDATE bookings SET status = "completed" WHERE id = ?', [id]);
    await connection.query('UPDATE vehicles v JOIN bookings b ON v.id = b.vehicle_id SET v.status = "available" WHERE b.id = ?', [id]);

    // 3. Process Commission
    await bookingService.processBookingCommission(connection, id);

    // 4. Notify User
    await createNotification(connection, {
      userId: booking.user_id,
      title: 'Ride Completed',
      message: `Your ride with ${booking.vehicle_name} is complete. Thank you for riding with us!`,
      type: 'success',
      linkUrl: `/user/dashboard?tab=bookings`,
      sourceType: 'booking',
      sourceId: id
    });

    await connection.commit();
    res.redirect(`/partner/bookings/${id}?status=completed`);
  } catch (err) {
    await connection.rollback();
    console.error('Partner Booking Completion Error:', err);
    res.status(500).send('Server Error');
  } finally {
    connection.release();
  }
});

router.post('/partner/bookings/:id/cancel', requirePartner, async (req, res) => {
  const { id } = req.params;
  try {
    // Check if booking is confirmed and belongs to partner
    const [[booking]] = await conn.query(
      `SELECT b.id, b.user_id, b.booking_code, b.vehicle_id, b.status, b.partner_status
       FROM bookings b
       JOIN vehicles v ON b.vehicle_id = v.id
       WHERE b.id = ? AND v.partner_id = ?`,
      [id, req.partner.id]
    );

    if (!booking) return res.status(404).send('Booking not found');
    if (booking.status !== 'confirmed') return res.status(400).send('Only confirmed bookings can be cancelled by partner');

    const connection = await conn.getConnection();
    try {
      await connection.beginTransaction();

      await connection.query('UPDATE bookings SET status = "cancelled", partner_status = "rejected" WHERE id = ?', [id]);
      await connection.query('UPDATE vehicles SET status = "available" WHERE id = ?', [booking.vehicle_id]);

      await createNotification(connection, {
        userId: booking.user_id,
        title: 'Booking Cancelled by Partner',
        message: `Your booking ${booking.booking_code || `#${id}`} was cancelled by the partner. We apologize for the inconvenience.`,
        type: 'danger',
        linkUrl: '/user/dashboard?tab=bookings',
        sourceType: 'booking',
        sourceId: id
      });

      await connection.commit();
      res.redirect('/partner/dashboard?booking=cancelled');
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error('Partner Cancellation Error:', err);
    res.status(500).send('Server Error');
  }
});

router.post('/booking/:id/rate', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');

  const { id } = req.params;
  const userId = req.session.userId;
  const rating = parseFloat(req.body.rating);
  const review_text = (req.body.review_text || '').trim();

  if (isNaN(rating) || rating < 1 || rating > 5) {
    return res.redirect('/user/dashboard?tab=bookings&rating=invalid');
  }

  const connection = await conn.getConnection();

  try {
    await connection.beginTransaction();

    // 1. Verify booking exists, belongs to user, and is completed
    const [[booking]] = await connection.query(
      'SELECT id, vehicle_id, status FROM bookings WHERE id = ? AND user_id = ?',
      [id, userId]
    );

    if (!booking) {
      await connection.rollback();
      return res.status(404).send('Booking not found or access denied');
    }

    if (booking.status !== 'completed') {
      await connection.rollback();
      return res.redirect('/user/dashboard?tab=bookings&rating=not_allowed');
    }

    // 2. Insert or Update review
    await connection.query(
      `INSERT INTO vehicle_reviews (booking_id, user_id, vehicle_id, rating, review_text)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rating = VALUES(rating), review_text = VALUES(review_text)`,
      [id, userId, booking.vehicle_id, rating, review_text]
    );

    // 3. Recalculate and update vehicle's average rating
    const [[ratingData]] = await connection.query(
      'SELECT AVG(rating) as avg_rating FROM vehicle_reviews WHERE vehicle_id = ?',
      [booking.vehicle_id]
    );

    const newAvgRating = parseFloat(ratingData.avg_rating) || 0;

    await connection.query(
      'UPDATE vehicles SET rating = ? WHERE id = ?',
      [newAvgRating.toFixed(1), booking.vehicle_id]
    );

    await connection.commit();
    res.redirect('/user/dashboard?tab=bookings&rating=success');
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Rating Error:', err);
    res.redirect('/user/dashboard?tab=bookings&rating=error');
  } finally {
    if (connection) connection.release();
  }
});

router.post('/booking/:id/cancel', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');

  const { id } = req.params;
  const userId = req.session.userId;

  try {
    const [[booking]] = await conn.query('SELECT status, vehicle_id FROM bookings WHERE id = ? AND user_id = ?', [id, userId]);
    if (!booking) return res.status(404).send('Booking not found');

    if (booking.status === 'completed' || booking.status === 'cancelled') {
      return res.redirect('/user/dashboard?tab=bookings&cancel=not_allowed');
    }

    await conn.query('UPDATE bookings SET status = "cancelled" WHERE id = ?', [id]);
    await conn.query('UPDATE vehicles SET status = "available" WHERE id = ?', [booking.vehicle_id]);

    // Notify Admin of Cancellation
    const [[userData]] = await conn.query('SELECT full_name FROM users WHERE id = ?', [userId]);
    const [[bookingData]] = await conn.query('SELECT booking_code FROM bookings WHERE id = ?', [id]);
    await createNotification(conn, {
      userId: null, // Admin
      title: 'Booking Cancelled by User',
      message: `${userData.full_name} has cancelled booking ${bookingData.booking_code || `#${id}`}.`,
      type: 'danger',
      linkUrl: '/admin/bookings',
      sourceType: 'booking_cancel',
      sourceId: id
    });

    res.redirect('/user/dashboard?tab=bookings&cancel=success');
  } catch (err) {
    console.error('Cancel Error:', err);
    res.redirect('/user/dashboard?tab=bookings&cancel=error');
  }
});

module.exports = router;
