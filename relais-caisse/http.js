'use strict';
// API HTTP locale du relais. Écoute sur 127.0.0.1 UNIQUEMENT.
// Trois verrous, prouvés le 30.11.2026 depuis Chrome :
//   1. la permission « accès local » de Chrome, propre à chaque site ;
//   2. l'origine : liste blanche de la config (exacte, ou motif ^…$) ;
//   3. le jeton : Authorization: Bearer <jeton de la config>.
// Toute action est un POST application/json : Chrome fait alors une pré-requête,
// qu'une origine inconnue ne passe pas. Aucune action sans jeton.

const http = require('http');
const crypto = require('crypto');

const MAX_CORPS = 8 * 1024;

function creerServeur(cfg, mpd, journal) {
  const motifs = (cfg.origines_motifs || []).map((m) => new RegExp(m));
  const origineOk = (o) => (cfg.origines || []).includes(o) || motifs.some((re) => re.test(o));
  const jetonAttendu = Buffer.from('Bearer ' + cfg.jeton);
  const jetonOk = (h) => {
    const b = Buffer.from(h || '');
    return b.length === jetonAttendu.length && crypto.timingSafeEqual(b, jetonAttendu);
  };

  function repondre(res, code, obj) {
    res.statusCode = code;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(obj));
  }
  function lireCorps(req) {
    return new Promise((ok, ko) => {
      let taille = 0; const morceaux = [];
      req.on('data', (c) => { taille += c.length; if (taille > MAX_CORPS) { ko(Object.assign(new Error('corps trop gros'), { code: 413 })); req.destroy(); } else morceaux.push(c); });
      req.on('end', () => {
        const t = Buffer.concat(morceaux).toString('utf8');
        if (!t) return ok({});
        try { ok(JSON.parse(t)); } catch { ko(Object.assign(new Error('JSON invalide'), { code: 400 })); }
      });
      req.on('error', ko);
    });
  }
  const entier = (v) => (Number.isInteger(v) ? v : null);
  const texte = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

  return http.createServer(async (req, res) => {
    const origine = req.headers.origin || '';
    if (origine && !origineOk(origine)) return repondre(res, 403, { erreur: 'origine refusée' });
    if (origine) {
      res.setHeader('Access-Control-Allow-Origin', origine);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
    if (!jetonOk(req.headers.authorization)) return repondre(res, 401, { erreur: 'jeton absent ou faux' });

    const url = new URL(req.url, 'http://127.0.0.1');
    const chemin = url.pathname;
    try {
      if (req.method === 'GET' && chemin === '/etat') {
        return repondre(res, 200, { relais: 'jc-relais-caisse', version: cfg.version, ...mpd.etat() });
      }
      const mOp = chemin.match(/^\/operation\/([0-9a-f]{16})(?:\/(valider|refuser|abandon))?$/);
      if (req.method === 'GET' && mOp && !mOp[2]) {
        const op = mpd.ops.get(mOp[1]);
        return op ? repondre(res, 200, { operation: mpd.vueOperation(op) }) : repondre(res, 404, { erreur: 'opération inconnue' });
      }

      if (req.method !== 'POST') return repondre(res, 405, { erreur: 'méthode non permise' });
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return repondre(res, 415, { erreur: 'application/json attendu' });
      const corps = await lireCorps(req);

      if (chemin === '/tour/ouvrir') { await mpd.ouvrirTour(); return repondre(res, 200, { ok: true, ...mpd.etat() }); }
      if (chemin === '/tour/fermer') { await mpd.fermerTour(); return repondre(res, 200, { ok: true, ...mpd.etat() }); }

      if (chemin === '/debit' || chemin === '/reversal') {
        const montant = entier(corps.montant_cts);
        const cle = texte(corps.cle, 80);
        if (!montant || montant <= 0 || montant > cfg.montant_max_cts) return repondre(res, 400, { erreur: 'montant invalide' });
        if (!cle) return repondre(res, 400, { erreur: 'clé d\'opération manquante' });
        let refs = null;
        if (chemin === '/reversal') {
          refs = { ref_number: texte(corps.ref_number, 20), trx_ref_num: texte(corps.trx_ref_num, 20), auth_code: texte(corps.auth_code, 20) };
          if (!refs.ref_number || !refs.trx_ref_num || !refs.auth_code) return repondre(res, 400, { erreur: 'références d\'origine incomplètes' });
        }
        const r = mpd.creerOperation(chemin === '/debit' ? 'debit' : 'reversal', cle, montant, refs);
        if (r.encours) return repondre(res, 409, { erreur: 'une opération est déjà en cours au terminal', operation: mpd.vueOperation(r.encours) });
        return repondre(res, r.deja ? 200 : 201, { operation: mpd.vueOperation(r.op), deja: !!r.deja });
      }

      if (mOp && mOp[2]) {
        const r = mOp[2] === 'abandon' ? mpd.abandonner(mOp[1]) : mpd.decider(mOp[1], mOp[2] === 'valider' ? 1 : 0);
        if (!r.ok) return repondre(res, r.code, { erreur: r.erreur });
        return repondre(res, 200, { ok: true, operation: mpd.vueOperation(mpd.ops.get(mOp[1])) });
      }
      return repondre(res, 404, { erreur: 'route inconnue' });
    } catch (e) {
      journal.trace('erreur API ' + chemin + ' : ' + e.message);
      return repondre(res, e.code === 413 || e.code === 400 ? e.code : 502, { erreur: e.message, code: typeof e.code === 'string' ? e.code : undefined });
    }
  });
}

module.exports = { creerServeur };
