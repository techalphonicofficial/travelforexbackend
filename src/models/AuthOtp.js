const { DataTypes } = require('sequelize');
const sequelize = require('../database');

/*
 * One-time passwords for signup, login and password reset.
 * Only a hash of the code is stored. payload holds what the step needs
 * after verification (pending signup details, user id).
 */
const AuthOtp = sequelize.define('AuthOtp', {
    id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true
    },
    purpose: {
        // SIGNUP, LOGIN, RESET
        type: DataTypes.STRING(20),
        allowNull: false
    },
    email: {
        type: DataTypes.STRING(200),
        allowNull: false
    },
    code_hash: {
        type: DataTypes.STRING(128),
        allowNull: false
    },
    payload: {
        type: DataTypes.JSONB,
        allowNull: true
    },
    attempts: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    send_count: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 1
    },
    last_sent_at: {
        type: DataTypes.DATE,
        allowNull: true
    },
    expires_at: {
        type: DataTypes.DATE,
        allowNull: false
    },
    consumed_at: {
        type: DataTypes.DATE,
        allowNull: true
    },
    ip: {
        type: DataTypes.STRING(64),
        allowNull: true
    }
}, {
    tableName: 'auth_otps',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
        { fields: ['email', 'purpose'] },
        { fields: ['created_at'] }
    ]
});

module.exports = AuthOtp;
