const express = require('express');

const router = express.Router();
const service = () => require('../container').services.bookingContentService;

router.get('/', async (req, res) => {
    res.render('admin/booking-content/index', {
        title: 'Booking Content',
        content: await service().get(),
        success: req.query.success || '',
        error: req.query.error || '',
        user: req.session.user
    });
});

router.post('/', async (req, res) => {
    try {
        await service().save(req.body || {});
        return res.redirect('/admin/booking-content?success=' + encodeURIComponent('Booking content saved'));
    } catch (error) {
        console.error('Booking content save error:', error.message);
        return res.redirect('/admin/booking-content?error=' + encodeURIComponent('Unable to save'));
    }
});

module.exports = router;
