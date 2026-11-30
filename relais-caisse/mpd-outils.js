'use strict';
// Outils XML et masquage des données de carte, partagés par le relais.

// ── Outils XML ────────────────────────────────────────────────────────────────
const SENSIBLES = ['card-number', 'printable-card-number', 'card-expiration', 'encrypted-pan', 'track2', 'track3',
  'card-track1', 'card-track2', 'card-track3', 'card-pan-hash', 'chip-pan-hash', 'card-icc', 'card-app-exp-date', 'cvc'];

/** Masque les attributs de carte et toute suite de 13 à 19 chiffres (garde les 4 derniers). */
function masquer(s) {
  let r = String(s);
  for (const a of SENSIBLES) r = r.replace(new RegExp('\\b' + a + '="[^"]*"', 'g'), a + '="***"');
  r = r.replace(/\b(\d[ -]?){9,15}(\d{4})\b/g, (m, _x, fin) => '*'.repeat(Math.max(0, m.replace(/\D/g, '').length - 4)) + fin);
  return r;
}
function decoder(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function attr(x, n) { const m = x.match(new RegExp('\\s' + n + '="([^"]*)"')); return m ? decoder(m[1]) : ''; }
function nom(x) { const m = x.match(/^<([a-zA-Z-]+)/); return m ? m[1] : '?'; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Champs de l'auth qui sortent du relais : LISTE BLANCHE. Tout le reste reste ici.
const CHAMPS_AUTH = {
  'auth-code': 'auth_code', 'ref-number': 'ref_number', 'trx-ref-num': 'trx_ref_num', 'trx-seq-num': 'trx_seq_num',
  'application-name': 'marque', 'application-label': 'marque_libelle', 'brand-id': 'brand_id',
  'amount': 'montant_cts', 'currency': 'devise', 'pos-entry-mode': 'mode_saisie', 'time': 'heure_terminal',
  'ecrseq': 'ecrseq', 'acq-id': 'acq_id',
};
function extraireAuth(xml) {
  const a = {};
  for (const [src, dst] of Object.entries(CHAMPS_AUTH)) a[dst] = attr(xml, src);
  a.montant_cts = Number(a.montant_cts) || 0;
  return a;
}
/** Texte du ticket carte (éléments <receipt>), balises retirées, chiffres de carte masqués. */
function ticketCarte(xml) {
  const blocs = [];
  const re = /<receipt\b[^>]*>([\s\S]*?)<\/receipt>/g;
  let m;
  while ((m = re.exec(xml))) blocs.push(masquer(decoder(m[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))).replace(/\r/g, ''));
  return blocs.length ? blocs.join('\n') : null;
}

module.exports = { SENSIBLES, masquer, decoder, attr, nom, sleep, extraireAuth, ticketCarte };
