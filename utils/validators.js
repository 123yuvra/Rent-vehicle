const { body, validationResult } = require('express-validator');

/**
 * Middleware to handle validation results
 */
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    // If it's an AJAX request or expects JSON
    if (req.xhr || req.headers.accept.indexOf('json') > -1) {
      return res.status(400).json({ 
        success: false, 
        errors: errors.array().map(err => ({ field: err.path, message: err.msg })) 
      });
    }

    // For regular form submissions, store errors in session and redirect back
    // Or for now, just send a simple error response that's more descriptive than 400
    const errorMessages = errors.array().map(err => err.msg).join(', ');
    return res.status(400).send(`Validation Error: ${errorMessages}`);
  }
  next();
};

/**
 * Registration Validation Schema
 */
const registerSchema = [
  body('firstName').trim().notEmpty().withMessage('First name is required'),
  body('lastName').trim().notEmpty().withMessage('Last name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('phone').isLength({ min: 10 }).withMessage('Phone number must be at least 10 digits'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('confirmPassword').custom((value, { req }) => {
    if (value !== req.body.password) {
      throw new Error('Passwords do not match');
    }
    return true;
  })
];

/**
 * Login Validation Schema
 */
const loginSchema = [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').notEmpty().withMessage('Password is required')
];

/**
 * Booking Validation Schema
 */
const bookingSchema = [
  body('vehicle_id').notEmpty().withMessage('Vehicle ID is required'),
  body('pickup_date').isISO8601().withMessage('Valid pickup date is required'),
  body('return_date').isISO8601().withMessage('Valid return date is required')
    .custom((value, { req }) => {
      if (new Date(value) <= new Date(req.body.pickup_date)) {
        throw new Error('Return date must be after pickup date');
      }
      return true;
    }),
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('phone').isLength({ min: 10 }).withMessage('Valid phone number is required')
];

/**
 * Profile Update Schema
 */
const profileUpdateSchema = [
  body('full_name').trim().isLength({ min: 3 }).withMessage('Full name must be at least 3 characters'),
  body('phone').isLength({ min: 10 }).withMessage('Phone number must be at least 10 digits')
];

module.exports = {
  validate,
  registerSchema,
  loginSchema,
  bookingSchema,
  profileUpdateSchema
};
