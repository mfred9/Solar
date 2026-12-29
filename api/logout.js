// Termina a sessão do painel (apaga o cookie).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { sendError, wrap } = require('../lib/errors');

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (req.method !== 'POST') return sendError(req, res, 405, 'method_not_allowed', 'Use POST.')
  return db.logout(req, res);
};
module.exports = wrap(handler);
