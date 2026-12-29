// Login do painel: palavra-passe uma vez -> cookie de sessão HttpOnly (N146).
const db = require('../lib/db');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  return db.login(req, res);
};
