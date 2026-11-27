/**
 * Email OTP for signup, login and password reset.
 *
 * - 6-digit code, valid 10 minutes, 5 wrong tries per code
 * - resend after 30 seconds, at most 5 sends per code
 * - at most 6 new codes per email + purpose per hour
 * - only an HMAC of the code is stored; a code can be used once
 */

const crypto = require('crypto');
const { Op } = require('sequelize');

const OTP_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 30;
const MAX_SENDS = 5;
const MAX_PER_HOUR = 6;

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

const secret = () => process.env.OTP_SECRET || process.env.JWT_SECRET || 'your_default_secret';

class OtpService {
    constructor(AuthOtp, notificationService) {
        this.AuthOtp = AuthOtp;
        this.notifications = notificationService;
    }

    static normalizeEmail(email) {
        return String(email || '').trim().toLowerCase();
    }

    static mask(email) {
        const [name, domain] = String(email).split('@');
        if (!domain) return email;
        const visible = name.length <= 2 ? name.slice(0, 1) : name.slice(0, 2);
        return `${visible}${'*'.repeat(Math.max(1, name.length - visible.length))}@${domain}`;
    }

    hash(id, code) {
        return crypto.createHmac('sha256', secret()).update(`${id}:${code}`).digest('hex');
    }

    newCode() {
        return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    }

    async send(challenge, code, name) {
        await this.notifications.notify('AUTH_OTP', {
            to: { email: challenge.email, name },
            data: { code, purpose: challenge.purpose, minutes: OTP_MINUTES, name },
            critical: true
        });
    }

    publicView(challenge) {
        return {
            challengeId: challenge.id,
            email: OtpService.mask(challenge.email),
            expiresIn: OTP_MINUTES * 60,
            resendIn: RESEND_SECONDS
        };
    }

    /* New code for email + purpose (sends the email) */
    async create({ purpose, email, payload = null, name = null, ip = null }) {
        await this.notifications.ensureTables();
        const address = OtpService.normalizeEmail(email);

        const recent = await this.AuthOtp.count({
            where: { email: address, purpose, created_at: { [Op.gt]: new Date(Date.now() - 60 * 60 * 1000) } }
        });
        if (recent >= MAX_PER_HOUR) {
            throw httpError(429, 'Too many OTP requests. Please try again after some time.');
        }

        // older open codes for the same purpose stop working
        await this.AuthOtp.update(
            { consumed_at: new Date() },
            { where: { email: address, purpose, consumed_at: null } }
        );

        const id = crypto.randomUUID();
        const code = this.newCode();
        const challenge = await this.AuthOtp.create({
            id,
            purpose,
            email: address,
            code_hash: this.hash(id, code),
            payload,
            attempts: 0,
            send_count: 1,
            last_sent_at: new Date(),
            expires_at: new Date(Date.now() + OTP_MINUTES * 60 * 1000),
            ip
        });

        try {
            await this.send(challenge, code, name);
        } catch (error) {
            await challenge.destroy().catch(() => {});
            throw error;
        }
        return this.publicView(challenge);
    }

    async findOpen(challengeId, purpose) {
        if (!challengeId || !/^[0-9a-f-]{36}$/i.test(String(challengeId))) {
            throw httpError(400, 'This code has expired. Please request a new one.');
        }
        const challenge = await this.AuthOtp.findByPk(challengeId);
        if (!challenge || challenge.purpose !== purpose || challenge.consumed_at) {
            throw httpError(400, 'This code has expired. Please request a new one.');
        }
        return challenge;
    }

    /* Same challenge, new code */
    async resend(challengeId, purpose, name = null) {
        const challenge = await this.findOpen(challengeId, purpose);
        const waited = (Date.now() - new Date(challenge.last_sent_at || 0).getTime()) / 1000;
        if (waited < RESEND_SECONDS) {
            throw httpError(429, `Please wait ${Math.ceil(RESEND_SECONDS - waited)} seconds before requesting a new code.`, {
                retryAfter: Math.ceil(RESEND_SECONDS - waited)
            });
        }
        if (challenge.send_count >= MAX_SENDS || challenge.attempts >= MAX_ATTEMPTS) {
            throw httpError(429, 'Too many attempts. Please start again.');
        }

        const code = this.newCode();
        await challenge.update({
            code_hash: this.hash(challenge.id, code),
            send_count: challenge.send_count + 1,
            last_sent_at: new Date(),
            expires_at: new Date(Date.now() + OTP_MINUTES * 60 * 1000)
        });
        await this.send(challenge, code, name || challenge.payload?.name || null);
        return this.publicView(challenge);
    }

    /* Checks the code; on success the challenge is used up and returned */
    async verify(challengeId, code, purpose) {
        const challenge = await this.findOpen(challengeId, purpose);
        if (new Date(challenge.expires_at).getTime() < Date.now()) {
            throw httpError(400, 'This code has expired. Please request a new one.');
        }
        if (challenge.attempts >= MAX_ATTEMPTS) {
            throw httpError(429, 'Too many wrong attempts. Please request a new code.');
        }

        const given = String(code || '').replace(/\D/g, '');
        const expected = Buffer.from(challenge.code_hash, 'hex');
        const actual = Buffer.from(this.hash(challenge.id, given), 'hex');
        const ok = given.length === 6 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

        if (!ok) {
            const tried = Number(challenge.attempts) + 1;
            await challenge.increment('attempts');
            const left = MAX_ATTEMPTS - tried;
            throw httpError(400, left > 0
                ? `Incorrect code. ${left} attempt${left > 1 ? 's' : ''} left.`
                : 'Too many wrong attempts. Please request a new code.');
        }

        // single use, even with two requests at the same moment
        const [used] = await this.AuthOtp.update(
            { consumed_at: new Date() },
            { where: { id: challenge.id, consumed_at: null } }
        );
        if (!used) throw httpError(400, 'This code has already been used. Please request a new one.');
        return challenge;
    }

    /* Password reset: the latest open code for this email */
    async verifyLatest(email, code, purpose) {
        await this.notifications.ensureTables();
        const challenge = await this.AuthOtp.findOne({
            where: { email: OtpService.normalizeEmail(email), purpose, consumed_at: null },
            order: [['created_at', 'DESC']]
        });
        if (!challenge) throw httpError(400, 'Invalid or expired code');
        return this.verify(challenge.id, code, purpose);
    }
}

OtpService.OTP_MINUTES = OTP_MINUTES;

module.exports = OtpService;
