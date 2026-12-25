'use strict';
const { createHandler } = require('./lib/app');
const { readSettings } = require('./lib/settings');
const { getStore } = require('./lib/store');

module.exports = createHandler({ getStore, settings: readSettings(require('./settings.json')), adminKeyHash: process.env.ADMIN_KEY_HASH });
