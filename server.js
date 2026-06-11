require('dotenv').config({ quiet: true }); 

const express = require('express');
const path = require('path');
const helmet = require('helmet');
const conn = require('./conn');
const { ensureSchema } = require('./ensure_schema');
const passport = require('./passportConfig');




const app = express();
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);

// Shared Session middleware configuration
const sessionStore = new MySQLStore({
  clearExpired: true,
  checkExpirationInterval: 900000, // 15 minutes
  expiration: 10 * 365 * 24 * 60 * 60 * 1000 // 10 years
}, conn);

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'rental-bike-secret-key-change-me',
  resave: false,
  saveUninitialized: false,
  store: sessionStore,
  cookie: { 
    maxAge: 10 * 365 * 24 * 60 * 60 * 1000, // 10 years for cookie expiry
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production'
  }
});

// Configure Middlewares
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: false,
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());

// Static files
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/css', express.static(path.join(__dirname, 'assets/css')));
app.use('/js', express.static(path.join(__dirname, 'assets/js')));
app.use('/img', express.static(path.join(__dirname, 'assets/images')));

// User-specific global middleware
app.use(async (req, res, next) => {
  if (req.path.startsWith('/admin')) {
    return next();
  }
  res.locals.query = req.query || {};
  
  // Globally available categories for all user views
  try {
    const [categories] = await conn.query('SELECT * FROM vehicle_categories');
    res.locals.categories = categories || [];
  } catch (err) {
    console.error('Error fetching categories:', err);
    res.locals.categories = [];
  }

  // Unified User Handling: Check both Passport and manual session
  const userId = req.session.userId || (req.user ? req.user.id : null);
  
  if (userId) {
    try {
      // If Passport has already populated req.user, use it; otherwise fetch from DB
      let user = (req.user && req.user.id === userId) ? req.user : null;
      
      if (!user) {
        const [[userRecord]] = await conn.query('SELECT * FROM users WHERE id = ?', [userId]);
        user = userRecord;
      }

      if (user) {
        const [[partner]] = await conn.query('SELECT status FROM partner_applications WHERE user_id = ? AND status = "approved"', [user.id]);
        user.isPartner = !!partner;
        
        // Ensure session has userId for backward compatibility
        if (!req.session.userId) req.session.userId = user.id;
      }
      res.locals.user = user || null;
    } catch (err) {
      console.error('Session/User fetch error:', err);
      res.locals.user = null;
    }
  } else {
    res.locals.user = null;
  }
  next();
});

// Admin-specific global middleware
app.use('/admin', (req, res, next) => {
  res.locals.query = req.query || {};
  next();
});

// Load routes
const userRoutes = require('./Routes/user');
const adminRoutes = require('./Routes/admin');

// Mount routes
app.use('/admin', adminRoutes);
app.use('/', userRoutes);

// Root redirect for admin
app.get('/admin', (req, res) => {
  res.redirect('/admin/dashboard');
});

// 404 Handler for Admin App
app.use('/admin', (req, res) => {
  res.status(404).send('Admin Page Not Found');
});

// 404 Handler for Main App
app.use((req, res) => {
  res.status(404).render('user/index', { error: 'Page not found', vehicles: [] });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('SERVER ERROR:', err);
  res.status(500).send('Something went wrong on the server.');
});

const http = require('http');
const socketUtil = require('./utils/socket');
const { execSync } = require('child_process');

/**
 * Forcefully clears a port if it's already in use (Windows optimized)
 */
async function killPort(port) {
  if (process.platform !== 'win32') return; 
  try {
    const stdout = execSync(`netstat -ano | findstr LISTENING`).toString();
    const lines = stdout.trim().split('\n');
    const pidsToKill = new Set();
    
    for (const line of lines) {
      if (line.includes(`:${port}`)) {
        const parts = line.trim().split(/\s+/);
        const localAddr = parts[1];
        if (localAddr && (localAddr.endsWith(`:${port}`) || localAddr.endsWith(`[::]:${port}`))) {
          const pid = parts[parts.length - 1];
          if (pid && pid !== '0' && pid != process.pid) {
            pidsToKill.add(pid);
          }
        }
      }
    }

    if (pidsToKill.size > 0) {
      for (const pid of pidsToKill) {
        console.log(`[Auto-Recovery] Clearing port ${port} (Process ID: ${pid})...`);
        try { 
          execSync(`taskkill /F /PID ${pid}`); 
        } catch(e) {
          // Process might have exited already
        }
      }
      // Wait a bit for the OS to release the port
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (e) {
    // Likely no process listening
  }
}

async function startServer() {
  try {
    await ensureSchema();
    
    const PORT = process.env.PORT || 1000; // Use port 1000 for unified server

    // Pre-emptive port clearance to prevent EADDRINUSE
    await killPort(PORT);
    
    // Small delay to allow OS to release ports
    await new Promise(resolve => setTimeout(resolve, 1000));

    const server = http.createServer(app);

    socketUtil.init(server);

    // Helper to start listening with retries
    const listenWithRetry = (server, port, name) => {
      let attempts = 0;
      const maxAttempts = 3;
      
      const attempt = () => {
        server.listen(port, () => {
          console.log(`${name} running at http://localhost:${port}`);
        }).on('error', async (e) => {
          if (e.code === 'EADDRINUSE' && attempts < maxAttempts) {
            attempts++;
            console.log(`[Auto-Recovery] Port ${port} busy, retrying (${attempts}/${maxAttempts})...`);
            await killPort(port);
            setTimeout(attempt, 1000);
          } else {
            console.error(`${name} failed to start:`, e);
          }
        });
      };
      attempt();
    };

    listenWithRetry(server, PORT, 'Main Server');

    // Graceful Shutdown
    const shutdown = () => {
      console.log('\n[Shutdown] Closing server...');
      server.close();
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

  } catch (error) {
    console.error('Server failed to start:', error);
    process.exit(1);
  }
}

startServer();
