const { DataTypes } = require('sequelize');
const sequelize = require('../database');

/*
 * Every customer notification (email now; SMS / WhatsApp later).
 * dedupe_key stops the same event being sent twice (e.g. a payment
 * callback that arrives again).
 */
const NotificationLog = sequelize.define('NotificationLog', {
    id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true
    },
    event: {
        type: DataTypes.STRING(60),
        allowNull: false
    },
    channel: {
        type: DataTypes.STRING(20),
        allowNull: false
    },
    provider: {
        type: DataTypes.STRING(40),
        allowNull: true
    },
    recipient: {
        type: DataTypes.STRING(200),
        allowNull: false
    },
    subject: {
        type: DataTypes.STRING(255),
        allowNull: true
    },
    status: {
        // PENDING, SENT, FAILED, SKIPPED
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'PENDING'
    },
    provider_message_id: {
        type: DataTypes.STRING(120),
        allowNull: true
    },
    error_message: {
        type: DataTypes.TEXT,
        allowNull: true
    },
    dedupe_key: {
        type: DataTypes.STRING(200),
        allowNull: true,
        unique: true
    },
    booking_id: {
        type: DataTypes.STRING(64),
        allowNull: true
    },
    meta: {
        type: DataTypes.JSONB,
        allowNull: true
    },
    sent_at: {
        type: DataTypes.DATE,
        allowNull: true
    }
}, {
    tableName: 'notification_logs',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
        { fields: ['created_at'] },
        { fields: ['booking_id'] }
    ]
});

module.exports = NotificationLog;
