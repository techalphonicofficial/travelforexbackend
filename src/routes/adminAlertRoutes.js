const express = require('express');
const adminAlerts = require('../notifications/adminAlerts');

const router = express.Router();

// Topbar bell: staff only (customers / vendors have no admin alerts)
router.use((req, res, next) => {
    const type = String(req.session?.user?.type || '').toLowerCase();
    if (!req.session?.user || ['customer', 'vendor'].includes(type)) {
        return res.status(403).json({ success: false, message: 'Not allowed' });
    }
    return next();
});

router.get('/', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        return res.json({ success: true, data: await adminAlerts.listFor(req.session.user) });
    } catch (error) {
        console.error('Admin alerts error:', error.message);
        return res.status(500).json({ success: false, message: 'Unable to load notifications' });
    }
});

// { id } marks one alert read, no id marks all
router.post('/read', async (req, res) => {
    if (req.get('X-Requested-With') !== 'XMLHttpRequest') {
        return res.status(400).json({ success: false, message: 'Invalid request' });
    }
    try {
        const id = req.body?.id ? String(req.body.id) : null;
        if (id && !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ success: false, message: 'Invalid notification' });
        await adminAlerts.markRead(req.session.user, id);
        return res.json({ success: true, data: await adminAlerts.listFor(req.session.user) });
    } catch (error) {
        console.error('Admin alerts read error:', error.message);
        return res.status(500).json({ success: false, message: 'Unable to update notifications' });
    }
});

module.exports = router;
