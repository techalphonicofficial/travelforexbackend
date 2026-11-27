const express = require('express');

const router = express.Router();

const { controllers } = require('../container');

const an = (method) => (req, res) =>
    controllers.adminNotificationController[method](req, res);

// Settings > Notifications
router.get('/', an('index'));
router.post('/', an('save'));
router.post('/test', an('test'));

module.exports = router;
