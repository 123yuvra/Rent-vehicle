const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const conn = require('./conn');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID || 'dummy',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'dummy',
    callbackURL: "/auth/google/callback"
  },
  async function(accessToken, refreshToken, profile, cb) {
    try {
      if (process.env.GOOGLE_CLIENT_ID === 'your_google_client_id_here' || !process.env.GOOGLE_CLIENT_ID) {
        return cb(new Error("Google Client ID is not configured"), null);
      }

      const email = profile.emails && profile.emails.length > 0 ? profile.emails[0].value : null;
      if (!email) {
        return cb(new Error("No email found in Google profile"), null);
      }

      // Check if user exists by google_id
      const [[existingUserByGoogle]] = await conn.query('SELECT * FROM users WHERE google_id = ?', [profile.id]);
      if (existingUserByGoogle) {
        return cb(null, existingUserByGoogle);
      }

      // Check if user exists by email
      const [[existingUserByEmail]] = await conn.query('SELECT * FROM users WHERE email = ?', [email]);
      if (existingUserByEmail) {
        // Link google_id to existing user
        await conn.query('UPDATE users SET google_id = ?, auth_provider = ? WHERE id = ?', [profile.id, 'google', existingUserByEmail.id]);
        existingUserByEmail.google_id = profile.id;
        existingUserByEmail.auth_provider = 'google';
        return cb(null, existingUserByEmail);
      }

      // Create new user
      const fullName = profile.displayName || 'Google User';
      const phone = null; 
      
      const hashedPassword = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 10);
      
      const [insertResult] = await conn.query(
        'INSERT INTO users (full_name, email, phone, password, google_id, auth_provider, status, kyc_status) VALUES (?, ?, ?, ?, ?, ?, "active", "pending")',
        [fullName, email, phone, hashedPassword, profile.id, 'google']
      );

      const userId = insertResult.insertId;
      const userCode = 'USR-' + String(userId).padStart(3, '0');
      await conn.query('UPDATE users SET user_code = ? WHERE id = ?', [userCode, userId]);

      const [[newUser]] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
      return cb(null, newUser);

    } catch (err) {
      return cb(err, null);
    }
  }
));

// We only need to serialize/deserialize user ID for passport session
passport.serializeUser(function(user, done) {
  done(null, user.id);
});

passport.deserializeUser(async function(id, done) {
  try {
    const [[user]] = await conn.query('SELECT * FROM users WHERE id = ?', [id]);
    done(null, user);
  } catch (err) {
    done(err, null);
  }
});

module.exports = passport;
