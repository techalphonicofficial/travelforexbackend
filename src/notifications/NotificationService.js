/**
 * Sends customer notifications on every enabled channel.
 *
 *   notify('BOOKING_CONFIRMED', { to, data, dedupeKey })
 *
 * - Channel + provider come from admin settings (NotificationSettings).
 * - Providers are swappable: register a class with the same contract
 *   (see providers/MailchimpTransactionalProvider.js). SMS / WhatsApp
 *   providers plug in the same way and get their text from templates.js.
 * - Each send is logged in notification_logs; dedupeKey makes repeated
 *   events (duplicate payment callbacks etc.) send only once.
 * - Booking emails never throw into the booking flow; OTP sends do throw
 *   (critical: the customer must get the code).
 */

const NotificationSettings = require('./NotificationSettings');
const { TEMPLATES, testEmail } = require('./templates');

const MAX_ERROR = 1000;

class NotificationService {
    constructor({ settings, NotificationLog, AuthOtp, providers = [] }) {
        this.settings = settings;
        this.NotificationLog = NotificationLog;
        this.AuthOtp = AuthOtp;
        this.providers = {};
        providers.forEach((provider) => this.registerProvider(provider));
        this.tablesReady = null;
    }

    registerProvider(provider) {
        this.providers[provider.channel] = this.providers[provider.channel] || {};
        this.providers[provider.channel][provider.key] = provider;
    }

    /* notification_logs / auth_otps (also created by migrations) */
    ensureTables() {
        if (!this.tablesReady) {
            this.tablesReady = Promise.all([
                this.NotificationLog.sync(),
                this.AuthOtp ? this.AuthOtp.sync() : null
            ]).catch((error) => {
                this.tablesReady = null;
                throw error;
            });
        }
        return this.tablesReady;
    }

    providerFor(channel, settings) {
        const key = settings?.[channel]?.provider;
        return key ? this.providers[channel]?.[key] || null : null;
    }

    /* Can emails be sent right now? (OTP is only enforced when true) */
    async emailReady(settings = null) {
        const current = settings || await this.settings.get();
        const provider = this.providerFor('email', current);
        if (!provider) return false;
        return Boolean(await provider.isConfigured(current));
    }

    async otpRequired(purpose) {
        const settings = await this.settings.get();
        if (purpose === 'SIGNUP' && !settings.otp.signup) return false;
        if (purpose === 'LOGIN' && !settings.otp.login) return false;
        return this.emailReady(settings);
    }

    /*
     * Reserve a log row. Returns the row, or null when this dedupeKey was
     * already sent (or is being sent). A failed earlier attempt is retried.
     */
    async reserve(fields) {
        await this.ensureTables();
        if (!fields.dedupe_key) return this.NotificationLog.create(fields);

        const [row, created] = await this.NotificationLog.findOrCreate({
            where: { dedupe_key: fields.dedupe_key },
            defaults: fields
        });
        if (created) return row;
        if (row.status === 'FAILED') {
            await row.update({ ...fields, status: 'PENDING', error_message: null });
            return row;
        }
        return null;
    }

    async notify(event, { to = {}, data = {}, dedupeKey = null, bookingId = null, critical = false } = {}) {
        const template = TEMPLATES[event];
        if (!template) throw new Error(`Unknown notification event ${event}`);

        const settings = await this.settings.get();
        const content = template(settings.brand, data);
        const results = [];

        for (const channel of NotificationSettings.CHANNELS) {
            if (!settings.events?.[event]?.[channel] || !content[channel]) continue;

            const recipient = channel === 'email' ? String(to.email || '').trim().toLowerCase() : String(to.phone || '').trim();
            const provider = this.providerFor(channel, settings);

            if (!recipient || (channel === 'email' && !NotificationSettings.isEmail(recipient))) {
                results.push({ channel, status: 'SKIPPED', reason: 'no recipient' });
                continue;
            }
            if (!provider || !(await provider.isConfigured(settings))) {
                if (critical) throw Object.assign(new Error('Email sending is not set up'), { status: 503 });
                results.push({ channel, status: 'SKIPPED', reason: 'provider not configured' });
                continue;
            }

            let log = null;
            try {
                log = await this.reserve({
                    event,
                    channel,
                    provider: provider.key,
                    recipient,
                    subject: content[channel].subject || null,
                    status: 'PENDING',
                    dedupe_key: dedupeKey ? `${dedupeKey}:${channel}` : null,
                    booking_id: bookingId ? String(bookingId) : null,
                    meta: data.purpose ? { purpose: data.purpose } : null
                });
                if (!log) {
                    // same event already sent (or being sent) for this booking
                    results.push({ channel, status: 'SKIPPED', reason: 'already sent' });
                    continue;
                }
            } catch (error) {
                console.error('Notification log error:', error.message);
                // without the log a booking email could go twice: skip it;
                // an OTP still goes out (the customer is waiting for it)
                if (dedupeKey) {
                    results.push({ channel, status: 'SKIPPED', reason: 'log unavailable' });
                    continue;
                }
                log = null;
            }

            try {
                const sent = await provider.send(settings, {
                    to,
                    ...content[channel],
                    // OTP from noreply@, bookings from booking@ ... (admin: Senders)
                    from: NotificationSettings.senderFor(settings, event),
                    bcc: !critical && settings.email.adminCopy && channel === 'email' ? settings.email.adminCopy : undefined,
                    tags: [event.toLowerCase()]
                });
                if (log) {
                    await log.update({
                        status: 'SENT',
                        provider_message_id: sent?.messageId || null,
                        sent_at: new Date()
                    }).catch(() => {});
                }
                results.push({ channel, status: 'SENT' });
            } catch (error) {
                console.error(`Notification ${event} (${channel}) failed:`, error.message);
                if (log) {
                    await log.update({ status: 'FAILED', error_message: String(error.message).slice(0, MAX_ERROR) }).catch(() => {});
                }
                if (critical) {
                    throw Object.assign(new Error('We could not send the OTP email. Please try again in a minute.'), { status: 503, cause: error });
                }
                results.push({ channel, status: 'FAILED', error: error.message });
            }
        }
        return results;
    }

    /* Booking emails: fire-and-forget, one send per booking + event */
    notifyBooking(event, booking) {
        const row = booking && booking.get ? booking.get({ plain: true }) : booking;
        if (!row?.id) return;
        const data = row.booking_data || {};
        const contact = data.contact || data.primaryGuest || {};
        const lead = (Array.isArray(data.passengers) ? data.passengers[0] : null) || data.primaryGuest || {};

        setImmediate(() => {
            this.notify(event, {
                to: {
                    email: String(contact.email || '').replace(/^mailto:/, '').trim(),
                    phone: contact.mobile || null,
                    name: [lead.firstName, lead.lastName].filter(Boolean).join(' ') || null
                },
                data: { booking: row },
                dedupeKey: `booking:${row.id}:${event}`,
                bookingId: row.id
            }).catch((error) => console.error(`Booking notification ${event} failed:`, error.message));
        });
    }

    /* Admin "send test email", from the sender of the chosen email type */
    async sendTest(toEmail, group = null) {
        const settings = await this.settings.get({ fresh: true });
        const provider = this.providerFor('email', settings);
        if (!provider) throw new Error('Choose an email provider and save the settings first');
        if (!(await provider.isConfigured(settings))) throw new Error('The selected email provider is not fully set up');

        const check = await provider.test(settings);
        if (!check.ok) throw new Error(check.detail || 'Provider check failed');

        await this.ensureTables();
        const from = NotificationSettings.senderFor(settings, group || '');
        const log = await this.NotificationLog.create({
            event: 'TEST', channel: 'email', provider: provider.key, recipient: toEmail, subject: `Test email from ${from.email}`, status: 'PENDING'
        }).catch(() => null);
        try {
            const sent = await provider.send(settings, { to: { email: toEmail }, ...testEmail(settings.brand), from, tags: ['test'] });
            if (log) await log.update({ status: 'SENT', provider_message_id: sent?.messageId || null, sent_at: new Date() }).catch(() => {});
            return { detail: check.detail, status: sent?.status || 'sent', from: from.email };
        } catch (error) {
            if (log) await log.update({ status: 'FAILED', error_message: String(error.message).slice(0, MAX_ERROR) }).catch(() => {});
            throw error;
        }
    }

    async recentLogs(limit = 50) {
        try {
            await this.ensureTables();
            const rows = await this.NotificationLog.findAll({ order: [['created_at', 'DESC']], limit });
            return rows.map((row) => row.get({ plain: true }));
        } catch (error) {
            console.error('Notification logs load error:', error.message);
            return [];
        }
    }
}

module.exports = NotificationService;
