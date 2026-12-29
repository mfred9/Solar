// Login do painel: palavra-passe uma vez -> cookie de sessão HttpOnly (N146).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  return db.login(req, res);
};
