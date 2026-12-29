// Login do painel: palavra-passe uma vez -> cookie de sessão HttpOnly (N146).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { sendError, wrap } = require('../lib/errors');

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (req.method !== 'POST') return sendError(req, res, 405, 'method_not_allowed', 'Use POST.')
  return db.login(req, res);
};
module.exports = wrap(handler);
