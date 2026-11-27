const NotificationSettings = require('../notifications/NotificationSettings');

/* Admin: Settings > Notifications (email provider, events, OTP, test, log) */
class AdminNotificationController {
    constructor(notificationSettings, notificationService) {
        this.settings = notificationSettings;
        this.notifications = notificationService;
    }

    async index(req, res) {
        try {
            const settings = await this.settings.get({ fresh: true });
            const [logs, emailReady] = await Promise.all([
                this.notifications.recentLogs(50),
                this.notifications.emailReady(settings).catch(() => false)
            ]);
            // stored keys never go to the browser: only "saved, ends with ..."
            const savedKey = (value) => (value ? `••••${String(value).slice(-4)}` : '');
            const savedKeys = {
                mailchimp: savedKey(settings.email.mailchimpApiKey),
                mailercloud: savedKey(settings.email.mailercloudApiKey)
            };

            return res.render('admin/notifications/index', {
                title: 'Notification Settings',
                settings: {
                    ...settings,
                    email: { ...settings.email, mailchimpApiKey: undefined, mailercloudApiKey: undefined, savedKeys }
                },
                providers: NotificationSettings.PROVIDERS,
                events: NotificationSettings.EVENTS,
                senderGroups: NotificationSettings.SENDER_GROUPS,
                channels: NotificationSettings.CHANNELS,
                logs,
                emailReady,
                success: req.query.success || '',
                error: req.query.error || '',
                user: req.session.user
            });
        } catch (error) {
            console.error('Admin notification settings error:', error);
            return res.status(500).send('Internal Server Error');
        }
    }

    async save(req, res) {
        try {
            await this.settings.save(req.body || {});
            return res.redirect('/admin/notifications?success=' + encodeURIComponent('Notification settings saved'));
        } catch (error) {
            return res.redirect('/admin/notifications?error=' + encodeURIComponent(error.message || 'Unable to save settings'));
        }
    }

    // POST /admin/notifications/test { email }  (XHR)
    async test(req, res) {
        try {
            const email = String(req.body?.email || '').trim().toLowerCase();
            if (!NotificationSettings.isEmail(email)) {
                return res.status(400).json({ success: false, message: 'Enter a valid email address' });
            }
            const group = NotificationSettings.SENDER_GROUPS.find((g) => g.key === req.body?.group)?.key || null;
            const result = await this.notifications.sendTest(email, group);
            return res.json({ success: true, message: `Test email sent to ${email} from ${result.from}. ${result.detail}.` });
        } catch (error) {
            return res.status(400).json({ success: false, message: error.message || 'Test email failed' });
        }
    }
}

module.exports = AdminNotificationController;
