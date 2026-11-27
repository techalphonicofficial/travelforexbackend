const axios = require('axios');

/**
 * Mailchimp Transactional (Mandrill) email provider.
 * https://mailchimp.com/developer/transactional/api/messages/send-new-message/
 *
 * Provider contract (every channel provider implements the same):
 *   key, channel
 *   isConfigured(settings) -> boolean
 *   send(settings, message) -> { messageId, status }  (throws on failure)
 *   test(settings) -> { ok, detail }
 */

const API_URL = 'https://mandrillapp.com/api/1.0';
const TIMEOUT_MS = 15000;

/* Mandrill errors -> short admin-readable text (never the API key) */
const describeError = (error) => {
    const data = error?.response?.data;
    if (data && data.name) return `${data.name}: ${data.message || 'request failed'}`;
    if (error?.code === 'ECONNABORTED') return 'Mailchimp did not respond in time';
    return error?.message || 'Mailchimp request failed';
};

class MailchimpTransactionalProvider {
    constructor() {
        this.key = 'mailchimp';
        this.channel = 'email';
    }

    isConfigured(settings) {
        const email = settings?.email || {};
        return Boolean(email.mailchimpApiKey && email.fromEmail);
    }

    async call(path, body) {
        try {
            const response = await axios.post(`${API_URL}${path}`, body, {
                timeout: TIMEOUT_MS,
                headers: { 'Content-Type': 'application/json' }
            });
            return response.data;
        } catch (error) {
            const wrapped = new Error(describeError(error));
            wrapped.status = error?.response?.status;
            throw wrapped;
        }
    }

    async send(settings, message) {
        const email = settings.email;
        const to = [{ email: message.to.email, name: message.to.name || undefined, type: 'to' }];

        const result = await this.call('/messages/send', {
            key: email.mailchimpApiKey,
            message: {
                subject: message.subject,
                html: message.html,
                text: message.text,
                // sender of this email type (admin: Senders), else the default
                from_email: message.from?.email || email.fromEmail,
                from_name: message.from?.name || email.fromName || undefined,
                to,
                ...(email.replyTo && { headers: { 'Reply-To': email.replyTo } }),
                ...(message.bcc && { bcc_address: message.bcc }),
                important: Boolean(message.important),
                // OTP / account mails: no tracking pixels or rewritten links
                track_opens: !message.sensitive,
                track_clicks: !message.sensitive,
                auto_text: !message.text,
                preserve_recipients: false,
                tags: (message.tags || []).slice(0, 5)
            },
            async: false
        });

        const row = Array.isArray(result) ? result[0] : null;
        if (!row) throw new Error('Mailchimp returned no result');
        if (['rejected', 'invalid'].includes(row.status)) {
            throw new Error(`Mailchimp ${row.status}${row.reject_reason ? `: ${row.reject_reason}` : ''}`);
        }
        return { messageId: row._id || null, status: row.status };
    }

    /* Checks the key without sending a mail */
    async test(settings) {
        const result = await this.call('/users/ping2', { key: settings.email.mailchimpApiKey });
        return { ok: result?.PING === 'PONG!', detail: 'API key accepted by Mailchimp Transactional' };
    }
}

module.exports = MailchimpTransactionalProvider;
