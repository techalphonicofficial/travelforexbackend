const axios = require('axios');
const crypto = require('crypto');

/**
 * Mailercloud Email API provider.
 * https://apidoc.mailercloud.com/api-reference/email/send-email.md
 *
 * Same contract as MailchimpTransactionalProvider:
 *   key, channel, isConfigured(settings), send(settings, message), test(settings)
 *
 * - Key: app.mailercloud.com > Account > Integrations > API Keys
 *   (header "Authorization: <key>", no Bearer)
 * - "from" (and replyTo) must be a verified sender in Mailercloud
 * - Errors can come back as HTTP 200, so statusCode must be 1000
 */

const EMAIL_URL = 'https://email-api.mailercloud.com/email';
const PLAN_URL = 'https://cloudapi.mailercloud.com/v1/client/plan';
const TIMEOUT_MS = 15000;

/* Mailercloud status codes -> admin-readable text (never the API key) */
const KNOWN = {
    9001: 'Too many requests, try again shortly',
    9002: 'Daily email sending quota is over',
    9003: 'Invalid API key (authentication failure)',
    9011: 'Sender (From / Reply-to) email is not a verified sender in Mailercloud',
    9014: 'Mailercloud is temporarily unavailable',
    9017: 'Invalid sender address',
    9018: 'Invalid recipient email address',
    9024: 'API key is not allowed to send email (authorization failure)'
};

const describe = (data, fallback) => {
    if (data && data.statusCode) {
        return `Mailercloud ${data.statusCode}: ${KNOWN[data.statusCode] || data.message || 'request failed'}`;
    }
    const first = Array.isArray(data?.errors) ? data.errors[0] : null;
    if (first?.message) return `Mailercloud: ${first.message}`;
    return fallback;
};

class MailercloudProvider {
    constructor() {
        this.key = 'mailercloud';
        this.channel = 'email';
    }

    isConfigured(settings) {
        const email = settings?.email || {};
        return Boolean(email.mailercloudApiKey && email.fromEmail);
    }

    headers(settings) {
        return { Authorization: settings.email.mailercloudApiKey, 'Content-Type': 'application/json' };
    }

    async send(settings, message) {
        const email = settings.email;
        const messageId = crypto.randomUUID();

        // sender of this email type (each must be a verified sender in Mailercloud)
        const fromEmail = message.from?.email || email.fromEmail;
        const fromName = message.from?.name || email.fromName;

        const body = {
            version: '1.0',
            email: {
                from: fromEmail,
                ...(fromName && { fromName }),
                // only an explicitly set reply-to: it must be a verified sender too
                ...(email.replyToSet && { replyTo: [email.replyToSet] }),
                subject: message.subject,
                html: message.html,
                ...(message.text && { text: message.text }),
                recipients: {
                    to: [{ name: message.to.name || message.to.email, email: message.to.email }],
                    ...(message.bcc && { bcc: [message.bcc] })
                }
            },
            metadata: {
                campaignType: 'TRANSACTIONAL',
                messageId,
                timestamp: new Date().toISOString()
            }
        };

        let data;
        try {
            const response = await axios.post(EMAIL_URL, body, { timeout: TIMEOUT_MS, headers: this.headers(settings) });
            data = response.data;
        } catch (error) {
            const wrapped = new Error(
                error?.code === 'ECONNABORTED'
                    ? 'Mailercloud did not respond in time'
                    : describe(error?.response?.data, error?.message || 'Mailercloud request failed')
            );
            wrapped.status = error?.response?.status;
            throw wrapped;
        }

        if (Number(data?.statusCode) !== 1000) {
            throw new Error(describe(data, 'Mailercloud did not accept the email'));
        }
        // Mailercloud returns no id of its own: keep ours
        return { messageId, status: 'sent' };
    }

    /*
     * Key check before a test email (account plan endpoint). Only a clear
     * auth failure stops the test; anything else lets the test email decide.
     */
    async test(settings) {
        try {
            const response = await axios.get(PLAN_URL, { timeout: TIMEOUT_MS, headers: this.headers(settings) });
            const plan = response.data?.data?.plan;
            return { ok: true, detail: `API key accepted by Mailercloud${plan ? ` (plan: ${plan})` : ''}` };
        } catch (error) {
            const status = error?.response?.status;
            if (status === 401 || status === 403) {
                return { ok: false, detail: 'Mailercloud rejected the API key. Copy it again from Account > Integrations > API Keys.' };
            }
            return { ok: true, detail: 'Mailercloud account check skipped' };
        }
    }
}

module.exports = MailercloudProvider;
