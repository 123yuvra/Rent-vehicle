const nodemailer = require('nodemailer');

// Configure transport (Update these in your .env)
const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.example.com',
    port: process.env.SMTP_PORT || 587,
    secure: process.env.SMTP_SECURE === 'true', // true for 465, false for other ports
    auth: {
        user: process.env.SMTP_USER || 'user@example.com',
        pass: process.env.SMTP_PASS || 'password'
    }
});

// Verify connection configuration
transporter.verify(function (error, success) {
    if (error) {
        // console.warn('[MAILER] Connection failed. Emails will not be sent.', error.message);
    } else {
        // console.log('[MAILER] Ready to send emails.');
    }
});

const defaultFrom = `"${process.env.APP_NAME || 'Rental Bike'}" <${process.env.SMTP_USER || 'no-reply@rentalbike.com'}>`;

/**
 * Send a generic email
 */
async function sendEmail({ to, subject, text, html }) {
    try {
        const info = await transporter.sendMail({
            from: defaultFrom,
            to,
            subject,
            text,
            html
        });
        // console.log('[MAILER] Message sent: %s', info.messageId);
        return info;
    } catch (error) {
        // console.error('[MAILER] Error sending email:', error);
        return null;
    }
}

/**
 * Welcome Email
 */
async function sendWelcomeEmail(user) {
    return sendEmail({
        to: user.email,
        subject: `Welcome to ${process.env.APP_NAME || 'Rental Bike'}!`,
        html: `
            <h1>Welcome, ${user.full_name}!</h1>
            <p>Thank you for joining our platform. You can now browse and book vehicles easily.</p>
            <p><a href="${process.env.BASE_URL || 'http://localhost:3000'}/login">Login to your dashboard</a></p>
        `
    });
}

/**
 * Password Reset Email
 */
async function sendPasswordResetEmail(user, resetLink) {
    return sendEmail({
        to: user.email,
        subject: 'Password Reset Request',
        html: `
            <h3>Hello ${user.full_name},</h3>
            <p>You requested a password reset. Click the button below to set a new password:</p>
            <p><a href="${resetLink}" style="background: #f39c12; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">Reset Password</a></p>
            <p>If you didn't request this, you can safely ignore this email.</p>
        `
    });
}

/**
 * Booking Request Received Email
 */
async function sendBookingRequestReceived(user, booking) {
    return sendEmail({
        to: user.email,
        subject: `Booking Request Received - ${booking.booking_code}`,
        html: `
            <h3>Booking Request Received</h3>
            <p>Hi ${user.full_name}, we have received your booking request for <strong>${booking.vehicle_name}</strong>.</p>
            <p><strong>Booking ID:</strong> ${booking.booking_code}</p>
            <p><strong>Status:</strong> Pending Approval</p>
            <p>We will notify you once your booking is confirmed.</p>
        `
    });
}

/**
 * Booking Confirmation Email
 */
async function sendBookingConfirmation(user, booking) {
    return sendEmail({
        to: user.email,
        subject: `Booking Confirmed - ${booking.booking_code}`,
        html: `
            <h3>Booking Confirmed!</h3>
            <p>Hi ${user.full_name}, your booking for <strong>${booking.vehicle_name}</strong> has been confirmed.</p>
            <p><strong>Booking ID:</strong> ${booking.booking_code}</p>
            <p><strong>Pickup Date:</strong> ${new Date(booking.pickup_date).toLocaleString()}</p>
            <p><strong>Total Amount:</strong> ₹${booking.total_amount}</p>
            <p>Thank you for riding with us!</p>
        `
    });
}

/**
 * KYC Status Update Email
 */
async function sendKycStatusUpdate(user, status, reason = '') {
    const isApproved = status === 'verified';
    return sendEmail({
        to: user.email,
        subject: `KYC Verification ${isApproved ? 'Approved' : 'Rejected'}`,
        html: `
            <h3>KYC Status Update</h3>
            <p>Hi ${user.full_name}, your KYC verification has been <strong>${status}</strong>.</p>
            ${!isApproved && reason ? `<p><strong>Reason:</strong> ${reason}</p>` : ''}
            <p>${isApproved ? 'You can now book vehicles without restrictions.' : 'Please log in and re-upload valid documents.'}</p>
        `
    });
}

/**
 * Partner Status Update Email
 */
async function sendPartnerStatusUpdate(user, status, remarks = '') {
    const isApproved = status === 'approved';
    return sendEmail({
        to: user.email,
        subject: `Partnership Application ${isApproved ? 'Approved' : 'Rejected'}`,
        html: `
            <h3>Partnership Application Update</h3>
            <p>Hi ${user.full_name}, your application to become a partner has been <strong>${status}</strong>.</p>
            ${remarks ? `<p><strong>Remarks:</strong> ${remarks}</p>` : ''}
            <p>${isApproved ? 'Welcome to our fleet! You can now start adding your vehicles from your dashboard.' : 'Thank you for your interest. You may contact support for further details.'}</p>
        `
    });
}

/**
 * Newsletter Broadcast
 */
async function sendNewsletter(subscribers, subject, content) {
    // Note: For large lists, you'd use a BCC or a loop with delays
    // Here we use a simple loop for demonstration
    for (const sub of subscribers) {
        await sendEmail({
            to: sub.email,
            subject: subject,
            html: `
                <div style="font-family: Inter, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee;">
                    ${content}
                    <hr style="margin-top: 30px; border: 0; border-top: 1px solid #eee;">
                    <p style="font-size: 12px; color: #999; text-align: center;">
                        You received this because you subscribed to our newsletter. <br>
                        <a href="${process.env.BASE_URL || 'http://localhost:3000'}/unsubscribe?email=${sub.email}">Unsubscribe</a>
                    </p>
                </div>
            `
        });
    }
}

module.exports = {
    sendEmail,
    sendWelcomeEmail,
    sendPasswordResetEmail,
    sendBookingRequestReceived,
    sendBookingConfirmation,
    sendKycStatusUpdate,
    sendPartnerStatusUpdate,
    sendNewsletter
};
