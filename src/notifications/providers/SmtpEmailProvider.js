/**
 * SMTP email provider: reuses the SMTP sender and settings already used for
 * package booking emails (CRM Settings > Email Credentials).
 * Same contract as MailchimpTransactionalProvider.
 */
class SmtpEmailProvider {
    constructor(bookingEmailService) {
        this.key = 'smtp';
        this.channel = 'email';
        this.mailer = bookingEmailService;
    }

    async isConfigured() {
        if (!this.mailer) return false;
        try {
            return await this.mailer.isSmtpConfigured();
        } catch {
            return false;
        }
    }

    async send(settings, message) {
        const base = await this.mailer.getSmtpConfig();
        // sender of this email type; the SMTP account must be allowed to send as it
        const fromAddress = message.from?.email || base.fromAddress;
        const fromName = String(message.from?.name || '').replace(/[\r\n"<>]/g, ' ').trim();
        const config = message.from?.email
            ? { ...base, fromAddress, from: fromName ? `${fromName} <${fromAddress}>` : fromAddress }
            : base;
        const to = message.to.name
            ? `${String(message.to.name).replace(/[\r\n"<>]/g, ' ').trim()} <${message.to.email}>`
            : message.to.email;
        await this.mailer.sendMail(config, {
            to,
            // the SMTP sender writes the subject header as is: keep it ASCII
            subject: String(message.subject).replace(/[^\x20-\x7E]/g, '').trim(),
            html: message.html,
            text: message.text
        });
        if (message.bcc) {
            await this.mailer.sendMail(config, {
                to: message.bcc,
                subject: `[Copy] ${String(message.subject).replace(/[^\x20-\x7E]/g, '').trim()}`,
                html: message.html,
                text: message.text
            }).catch((error) => console.error('SMTP admin copy failed:', error.message));
        }
        return { messageId: null, status: 'sent' };
    }

    async test() {
        const ok = await this.isConfigured();
        return {
            ok,
            detail: ok
                ? 'SMTP settings found (CRM Settings > Email Credentials)'
                : 'SMTP is not set up in CRM Settings > Email Credentials'
        };
    }
}

module.exports = SmtpEmailProvider;
