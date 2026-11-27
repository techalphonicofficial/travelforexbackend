/**
 * Notification settings (admin: Settings > Notifications), stored in
 * app_settings. One provider per channel; a new provider (email, SMS or
 * WhatsApp) only needs an entry in PROVIDERS and a provider class
 * registered in NotificationService.
 */

const CHANNELS = ['email', 'sms', 'whatsapp'];

/* Selectable providers per channel. available:false = shown as "coming soon". */
const PROVIDERS = {
    email: [
        { key: 'mailercloud', label: 'Mailercloud', available: true, apiKeyField: 'mailercloud_api_key' },
        { key: 'mailchimp', label: 'Mailchimp Transactional (Mandrill)', available: true, apiKeyField: 'mailchimp_api_key' },
        { key: 'smtp', label: 'SMTP (CRM Settings > Email Credentials)', available: true }
    ],
    sms: [],
    whatsapp: []
};

/* Customer notifications. Channels other than email are prepared for later. */
const EVENTS = [
    { key: 'AUTH_OTP', label: 'OTP: signup, login and password reset', group: 'Account', required: true },
    { key: 'BOOKING_CREATED', label: 'Booking received (payment started)', group: 'Bookings' },
    { key: 'PAYMENT_SUCCESS', label: 'Payment successful', group: 'Bookings' },
    { key: 'PAYMENT_FAILED', label: 'Payment failed', group: 'Bookings' },
    { key: 'BOOKING_CONFIRMED', label: 'Booking confirmed', group: 'Bookings' },
    { key: 'PNR_GENERATED', label: 'Flight PNR / e-ticket issued', group: 'Bookings' },
    { key: 'BOOKING_FAILED', label: 'Booking failed after payment (refund)', group: 'Bookings' }
];

/*
 * Sender per type of email (each event group). Empty = default sender.
 * A new group of events (e.g. 'Refunds') only needs an entry here.
 */
const SENDER_GROUPS = [
    { key: 'Account', label: 'OTP & account emails', hint: 'Signup, login and password reset codes', example: 'noreply@yourdomain.com', exampleName: 'No Reply' },
    { key: 'Bookings', label: 'Booking emails', hint: 'Booking received, payment, confirmation, PNR, failure', example: 'booking@yourdomain.com', exampleName: 'Bookings' }
];

const KEYS = {
    emailProvider: 'notify_email_provider',
    mailchimpApiKey: 'notify_mailchimp_api_key',
    mailercloudApiKey: 'notify_mailercloud_api_key',
    fromEmail: 'notify_email_from_email',
    fromName: 'notify_email_from_name',
    replyTo: 'notify_email_reply_to',
    adminCopy: 'notify_admin_copy_email',
    siteUrl: 'notify_site_url',
    logoUrl: 'notify_logo_url',
    events: 'notify_events',
    otpSignup: 'notify_otp_signup',
    otpLogin: 'notify_otp_login',
    senders: 'notify_senders'
};

const CACHE_MS = 30 * 1000;

const clean = (value) => (value === undefined || value === null ? '' : String(value).trim());
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(value));

const defaultEvents = () =>
    EVENTS.reduce((acc, event) => ({
        ...acc,
        [event.key]: { email: true, sms: false, whatsapp: false }
    }), {});

class NotificationSettings {
    constructor(appSettingRepo) {
        this.repo = appSettingRepo;
        this.cache = null;
    }

    async read(key) {
        try {
            return clean(await this.repo.get(key));
        } catch (error) {
            console.error(`Notification setting ${key} could not be read:`, error.message);
            return '';
        }
    }

    async load() {
        const entries = await Promise.all(
            Object.entries(KEYS).map(async ([name, key]) => [name, await this.read(key)])
        );
        const raw = Object.fromEntries(entries);

        // fall back to the company profile for sender / support details
        const [companyName, companyEmail, companyPhone, companyLogo] = await Promise.all([
            this.read('company_name'),
            this.read('company_email'),
            this.read('company_phone'),
            this.read('company_logo_url')
        ]);

        let events = defaultEvents();
        try {
            const stored = raw.events ? JSON.parse(raw.events) : null;
            if (stored && typeof stored === 'object') {
                Object.keys(events).forEach((key) => {
                    events[key] = { ...events[key], ...(stored[key] || {}) };
                });
            }
        } catch {
            events = defaultEvents();
        }
        // OTP emails cannot be switched off while OTP is required
        events.AUTH_OTP.email = true;

        // sender per email type ({ Account: { email, name }, Bookings: {...} })
        let senders = {};
        try {
            const stored = raw.senders ? JSON.parse(raw.senders) : {};
            SENDER_GROUPS.forEach((group) => {
                const item = stored?.[group.key] || {};
                senders[group.key] = { email: clean(item.email).toLowerCase(), name: clean(item.name) };
            });
        } catch {
            senders = {};
        }

        const provider = raw.emailProvider || 'none';
        return {
            email: {
                provider,
                mailchimpApiKey: raw.mailchimpApiKey,
                mailercloudApiKey: raw.mailercloudApiKey,
                fromEmail: raw.fromEmail,
                fromName: raw.fromName || companyName || '',
                replyTo: raw.replyTo || companyEmail || '',
                // reply-to typed in admin (Mailercloud needs it to be a verified sender)
                replyToSet: raw.replyTo,
                adminCopy: raw.adminCopy
            },
            brand: {
                name: companyName || raw.fromName || 'Travel Forex',
                supportEmail: companyEmail || raw.replyTo || '',
                supportPhone: companyPhone || '',
                // email clients need a full https URL
                logoUrl: raw.logoUrl || (/^https?:\/\//i.test(companyLogo) ? companyLogo : ''),
                siteUrl: (raw.siteUrl || process.env.FRONTEND_URL || 'https://travel-forex.com').replace(/\/+$/, '')
            },
            events,
            senders,
            otp: {
                // default on; OTP only applies once email sending is set up
                signup: raw.otpSignup !== 'false',
                login: raw.otpLogin !== 'false'
            }
        };
    }

    /* Sender for an event (or an event group): its own sender, else the default */
    static senderFor(settings, eventOrGroup) {
        const group = EVENTS.find((e) => e.key === eventOrGroup)?.group || eventOrGroup;
        const own = settings?.senders?.[group] || {};
        return {
            email: own.email || settings?.email?.fromEmail || '',
            name: own.name || settings?.email?.fromName || ''
        };
    }

    async get({ fresh = false } = {}) {
        if (!fresh && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
        const value = await this.load();
        this.cache = { at: Date.now(), value };
        return value;
    }

    /*
     * Admin save. The API key is replaced only when a new one is typed
     * (the form never shows the stored key).
     */
    async save(body = {}) {
        const provider = clean(body.email_provider).toLowerCase();
        const allowed = ['none', ...PROVIDERS.email.filter((p) => p.available).map((p) => p.key)];
        if (!allowed.includes(provider)) throw new Error('Choose a valid email provider');

        const fromEmail = clean(body.from_email).toLowerCase();
        const providerInfo = PROVIDERS.email.find((p) => p.key === provider);
        if (providerInfo && provider !== 'smtp' && !isEmail(fromEmail)) {
            throw new Error(`Enter the sender (From) email address verified in ${providerInfo.label}`);
        }
        ['reply_to', 'admin_copy_email'].forEach((field) => {
            if (clean(body[field]) && !isEmail(body[field])) throw new Error(`Enter a valid ${field.replace(/_/g, ' ')}`);
        });
        ['site_url', 'logo_url'].forEach((field) => {
            if (clean(body[field]) && !/^https?:\/\/\S+$/i.test(clean(body[field]))) {
                throw new Error(`${field === 'site_url' ? 'Website URL' : 'Logo URL'} must start with https://`);
            }
        });

        // API keys: replaced only when a new one is typed
        const apiKeys = [
            { provider: 'mailchimp', setting: KEYS.mailchimpApiKey, value: clean(body.mailchimp_api_key), label: 'Mailchimp Transactional' },
            { provider: 'mailercloud', setting: KEYS.mailercloudApiKey, value: clean(body.mailercloud_api_key), label: 'Mailercloud' }
        ];
        for (const item of apiKeys) {
            if (item.provider === provider && !item.value && !(await this.read(item.setting))) {
                throw new Error(`Enter the ${item.label} API key`);
            }
        }

        // sender per email type; blank = default sender
        const senders = {};
        SENDER_GROUPS.forEach((group) => {
            const email = clean(body[`sender_${group.key}_email`]).toLowerCase();
            const name = clean(body[`sender_${group.key}_name`]);
            if (email && !isEmail(email)) throw new Error(`Enter a valid sender email for ${group.label}`);
            senders[group.key] = { email, name };
        });

        const events = defaultEvents();
        EVENTS.forEach((event) => {
            CHANNELS.forEach((channel) => {
                events[event.key][channel] = channel === 'email'
                    ? (event.required ? true : body[`event_${event.key}_${channel}`] === 'on')
                    : false; // SMS / WhatsApp: no provider yet
            });
        });

        const writes = [
            [KEYS.emailProvider, provider],
            [KEYS.fromEmail, fromEmail],
            [KEYS.fromName, clean(body.from_name)],
            [KEYS.replyTo, clean(body.reply_to).toLowerCase()],
            [KEYS.adminCopy, clean(body.admin_copy_email).toLowerCase()],
            [KEYS.siteUrl, clean(body.site_url)],
            [KEYS.logoUrl, clean(body.logo_url)],
            [KEYS.events, JSON.stringify(events)],
            [KEYS.otpSignup, body.otp_signup === 'on' ? 'true' : 'false'],
            [KEYS.otpLogin, body.otp_login === 'on' ? 'true' : 'false'],
            [KEYS.senders, JSON.stringify(senders)]
        ];
        apiKeys.forEach((item) => {
            if (item.value) writes.push([item.setting, item.value]);
        });

        for (const [key, value] of writes) {
            await this.repo.set(key, value);
        }
        this.cache = null;
        return this.get({ fresh: true });
    }
}

NotificationSettings.CHANNELS = CHANNELS;
NotificationSettings.PROVIDERS = PROVIDERS;
NotificationSettings.EVENTS = EVENTS;
NotificationSettings.SENDER_GROUPS = SENDER_GROUPS;
NotificationSettings.KEYS = KEYS;
NotificationSettings.isEmail = isEmail;

module.exports = NotificationSettings;
