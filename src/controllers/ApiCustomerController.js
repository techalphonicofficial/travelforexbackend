const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* OTP / rate-limit errors carry their own status and customer message */
const otpFail = (res, error, fallback) => {
    const status = Number(error?.status);
    if (status >= 400 && status < 600) {
        return res.status(status).json({
            success: false,
            message: error.message || fallback,
            ...(error.retryAfter && { retryAfter: error.retryAfter })
        });
    }
    console.error(fallback, error);
    return res.status(500).json({ success: false, message: fallback });
};

class ApiCustomerController {
    constructor(authService, customerService, leadRepo, otpService = null, notificationService = null) {
        this.authService = authService;
        this.customerService = customerService;
        this.leadRepo = leadRepo;
        // email OTP for signup / login / password reset
        this.otpService = otpService;
        this.notificationService = notificationService;
    }

    async otpRequired(purpose) {
        if (!this.otpService || !this.notificationService) return false;
        try {
            return await this.notificationService.otpRequired(purpose);
        } catch (error) {
            console.error('OTP settings check failed:', error.message);
            return false;
        }
    }

    registeredResponse(res, user) {
        const token = this.authService.generateToken(user);
        const roleName = user.role_name || (user.role ? user.role.name : null);
        return res.status(201).json({
            success: true,
            message: 'Customer registered successfully',
            data: {
                user: { id: user.id, name: user.name, email: user.email, type: user.type, role_id: user.role_id || null, role_name: roleName, phone_number: user.phone_number, token }
            }
        });
    }

    loggedInResponse(res, user) {
        const token = this.authService.generateToken(user);
        const roleName = user.role_name || (user.role ? user.role.name : null);
        return res.json({
            success: true,
            message: 'Login successful',
            data: {
                user: { id: user.id, name: user.name, email: user.email, type: user.type, role_id: user.role_id || null, role_name: roleName },
                token
            }
        });
    }

    /*
     * POST /customers/register
     * With email OTP on: checks the details, emails a code and returns
     * { otpRequired, data: { challengeId } }. The account is created only
     * in /register/verify.
     */
    async register(req, res) {
        try {
            const { name, email, password, phone } = req.body || {};
            const address = String(email || '').trim();

            if (!name || !address || !password) {
                return res.status(400).json({ success: false, message: 'Name, email and password are required' });
            }
            if (!EMAIL_REGEX.test(address)) {
                return res.status(400).json({ success: false, message: 'Enter a valid email address' });
            }
            if (await this.authService.emailTaken(address)) {
                return res.status(409).json({ success: false, message: 'An account with this email already exists. Please log in.' });
            }

            if (await this.otpRequired('SIGNUP')) {
                const passwordHash = await this.authService.hashPassword(password);
                const challenge = await this.otpService.create({
                    purpose: 'SIGNUP',
                    email: address,
                    name: String(name).trim(),
                    payload: { name: String(name).trim(), email: address, phone_number: phone || null, passwordHash },
                    ip: req.ip
                });
                return res.status(200).json({
                    success: true,
                    otpRequired: true,
                    message: `We have sent a 6-digit code to ${challenge.email}`,
                    data: challenge
                });
            }

            const { user } = await this.authService.customerRegister({ name, email: address, password, phone_number: phone });
            return this.registeredResponse(res, user);
        } catch (error) {
            return otpFail(res, error, 'Unable to create your account. Please try again.');
        }
    }

    // POST /customers/register/verify { challengeId, otp }
    async verifyRegister(req, res) {
        try {
            if (!this.otpService) return res.status(404).json({ success: false, message: 'Not found' });
            const { challengeId, otp } = req.body || {};
            const challenge = await this.otpService.verify(challengeId, otp, 'SIGNUP');
            const pending = challenge.payload || {};

            // someone may have registered this email in the meantime
            if (await this.authService.emailTaken(pending.email)) {
                return res.status(409).json({ success: false, message: 'An account with this email already exists. Please log in.' });
            }

            const { user } = await this.authService.customerRegisterHashed(pending);
            return this.registeredResponse(res, user);
        } catch (error) {
            return otpFail(res, error, 'Unable to verify the code. Please try again.');
        }
    }

    /*
     * POST /customers/login
     * With email OTP on: checks the password, emails a code and returns
     * { otpRequired, data: { challengeId } }; the token comes from /login/verify.
     */
    async login(req, res) {
        try {
            const { email, password } = req.body || {};

            if (!email || !password) {
                return res.status(400).json({ success: false, message: 'Email and password are required' });
            }

            const user = await this.authService.login(email, password);

            if (await this.otpRequired('LOGIN')) {
                const challenge = await this.otpService.create({
                    purpose: 'LOGIN',
                    email: user.email,
                    name: user.name,
                    payload: { userId: user.id },
                    ip: req.ip
                });
                return res.json({
                    success: true,
                    otpRequired: true,
                    message: `We have sent a 6-digit code to ${challenge.email}`,
                    data: challenge
                });
            }

            return this.loggedInResponse(res, user);
        } catch (error) {
            if (error.message === 'User not found' || error.message === 'Invalid credentials') {
                return res.status(401).json({ success: false, message: 'Invalid credentials' });
            }
            if (error.message === 'Account is deactivated') {
                return res.status(403).json({ success: false, message: 'Your account is deactivated. Please contact support.' });
            }
            return otpFail(res, error, 'Unable to log in right now. Please try again.');
        }
    }

    // POST /customers/login/verify { challengeId, otp }
    async verifyLogin(req, res) {
        try {
            if (!this.otpService) return res.status(404).json({ success: false, message: 'Not found' });
            const { challengeId, otp } = req.body || {};
            const challenge = await this.otpService.verify(challengeId, otp, 'LOGIN');
            const user = await this.authService.findUserForSession(challenge.payload?.userId);
            return this.loggedInResponse(res, user);
        } catch (error) {
            if (error.message === 'Account is deactivated') {
                return res.status(403).json({ success: false, message: 'Your account is deactivated. Please contact support.' });
            }
            if (error.message === 'User not found') {
                return res.status(400).json({ success: false, message: 'Please log in again.' });
            }
            return otpFail(res, error, 'Unable to verify the code. Please try again.');
        }
    }

    // POST /customers/otp/resend { challengeId, purpose: SIGNUP | LOGIN }
    async resendOtp(req, res) {
        try {
            if (!this.otpService) return res.status(404).json({ success: false, message: 'Not found' });
            const { challengeId } = req.body || {};
            const purpose = String(req.body?.purpose || '').toUpperCase();
            if (!['SIGNUP', 'LOGIN'].includes(purpose)) {
                return res.status(400).json({ success: false, message: 'Invalid request' });
            }
            const challenge = await this.otpService.resend(challengeId, purpose);
            return res.json({ success: true, message: `A new code has been sent to ${challenge.email}`, data: challenge });
        } catch (error) {
            return otpFail(res, error, 'Unable to send a new code. Please try again.');
        }
    }

    async getProfile(req, res) {
        try {
            const userId = req.user.id;
            const profile = await this.customerService.getCustomerProfile(userId);

            if (!profile) {
                return res.status(404).json({ success: false, message: 'Profile not found' });
            }

            res.json({
                success: true,
                data: profile
            });
        } catch (error) {
            res.status(500).json({ success: false, message: error.message });
        }
    }

    async updateProfile(req, res) {
        try {
            const userId = req.user.id;
            const updateData = req.body;

            // Exclude sensitive fields from customer-driven update
            const { id, user_id, ...safeData } = updateData;

            await this.customerService.updateProfile(userId, safeData);

            res.json({
                success: true,
                message: 'Profile updated successfully'
            });
        } catch (error) {
            res.status(500).json({ success: false, message: error.message });
        }
    }

    async changePassword(req, res) {
        try {
            const userId = req.user.id;
            const { password } = req.body;

            if (!password) {
                return res.status(400).json({ success: false, message: 'New password is required' });
            }

            await this.authService.changePassword(userId, password);

            res.json({
                success: true,
                message: 'Password updated successfully'
            });
        } catch (error) {
            res.status(500).json({ success: false, message: error.message });
        }
    }

    async getMyInquiries(req, res) {
        try {
            const userId = req.user.id;
            const inquiries = await this.leadRepo.findByCustomerId(userId);

            res.json({
                success: true,
                data: inquiries
            });
        } catch (error) {
            res.status(500).json({ success: false, message: error.message });
        }
    }

    /*
     * POST /customers/forgot-password { email }
     * Emails a reset code. The answer is the same whether or not the email
     * is registered, and the code is never returned in the response.
     */
    async forgotPassword(req, res) {
        try {
            const email = String(req.body?.email || '').trim();
            if (!email) return res.status(400).json({ success: false, message: 'Email is required' });

            const generic = {
                success: true,
                message: 'If an account exists for this email, we have sent a 6-digit code to it.'
            };

            if (!this.otpService || !(await this.notificationService?.emailReady())) {
                return res.status(503).json({ success: false, message: 'Password reset by email is not available right now. Please contact support.' });
            }

            const { fn, col, where } = require('sequelize');
            const user = await this.authService.userRepo.model.findOne({
                where: where(fn('LOWER', col('email')), email.toLowerCase()),
                attributes: ['id', 'name', 'email', 'status']
            });
            if (!user || !user.status) return res.json(generic);

            await this.otpService.create({
                purpose: 'RESET',
                email: user.email,
                name: user.name,
                payload: { userId: user.id },
                ip: req.ip
            });
            return res.json(generic);
        } catch (error) {
            return otpFail(res, error, 'Unable to send the reset code. Please try again.');
        }
    }

    // POST /customers/reset-password { email, token (the emailed code), password }
    async resetPassword(req, res) {
        try {
            const { email, token, password } = req.body || {};
            if (!email || !token || !password) {
                return res.status(400).json({ success: false, message: 'Email, code and new password are required' });
            }
            if (!this.otpService) {
                return res.status(503).json({ success: false, message: 'Password reset is not available right now.' });
            }

            const challenge = await this.otpService.verifyLatest(email, token, 'RESET');
            await this.authService.setPasswordForUser(challenge.payload?.userId, password);

            res.json({
                success: true,
                message: 'Password reset successfully'
            });
        } catch (error) {
            return otpFail(res, error, 'Unable to reset the password. Please try again.');
        }
    }

}

module.exports = ApiCustomerController;
