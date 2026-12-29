// Termina a sessão do painel (apaga o cookie).
const db = require('../lib/db');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  return db.logout(req, res);
};
