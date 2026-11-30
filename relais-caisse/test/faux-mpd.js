'use strict';
// FAUX pilote SIX MPD, pour tester le relais sans terminal ni simulateur.
// Rejoue les comportements relevés sur le VRAI terminal le 30.11.2026 (doc 22 §4, §5, §8) :
//   - 408 si une commande arrive moins de 1 s après la connexion (rattachement) ;
//   - 504 sur un débit quand le tour est fermé ; état du tour PARTAGÉ entre connexions ;
//   - débit : auth après ~1 s (la « carte »), puis transaction-end selon outcome ;
//   - reversal : accepté sans carte, exige les références d'origine (sinon 606) ;
//   - abort pendant l'attente de carte → 405 ; aucune carte en trx-timeout → 605 ;
//   - fermeture refusée (405 puis 506) si elle suit une exception de moins de 2 s (piège 11).
// Montants spéciaux (multiples de 5 ct, comme les totaux de la caisse) : 605 → aucune carte (délai) ; 610 → refus de la carte ; 9995 → aucune carte (pour l'abandon).
// Données de carte fictives (pour vérifier le masquage). Usage : node faux-mpd.js <port>

const net = require('net');
const PORT = Number(process.argv[2] || 47301);

let activation = 0;
let derniereException = 0;
let refusFermeture = 0;
let seq = 51000;
const autorisations = new Map(); // ref-number -> {trx, auth, montant}

function attr(x, n) { const m = x.match(new RegExp('\\s' + n + '="([^"]*)"')); return m ? m[1] : ''; }
function nom(x) { const m = x.match(/^<([a-zA-Z-]+)/); return m ? m[1] : '?'; }

net.createServer((sock) => {
  const connecteA = Date.now();
  let tampon = Buffer.alloc(0);
  let enCours = null; // { minuteur, xml }
  let attenteFinish = null;

  const envoyer = (xml) => {
    const b = Buffer.from(xml, 'latin1');
    if (!sock.destroyed) sock.write(Buffer.concat([Buffer.from([0, 0, 0, b.length >> 8, b.length & 255]), b]));
  };
  const status = (lecteur = 1) => envoyer(`<status id="" device-status-code="1" device-event-code="0" device-application-key="" device-aid="" activation-state="${activation}" connection-state="0" reader-status-code="${lecteur}" card-processing-info="0" has-card-infos="0" />`);
  const exception = (code, msg) => { derniereException = Date.now(); envoyer(`<exception exception-code="${code}" exception-message="${msg}" id="" native-message="" native-status="" />`); };

  function auth(montant, fonction, refs) {
    seq += 1;
    const ref = String(seq).padStart(8, '0');
    const trx = refs ? refs.trx : String(6950000000 + seq);
    const code = refs ? refs.auth : 'Ab' + (seq % 10000);
    if (fonction === 'debit') autorisations.set(ref, { trx, auth: code, montant });
    attenteFinish = { montant, minuteur: setTimeout(() => { attenteFinish = null; }, 60000) };
    envoyer(`<transaction-auth id="" amount="${montant}" amount-other="0" auth-code="${code}" ref-number="${ref}" trx-seq-num="${ref}" trx-ref-num="${trx}" ecrseq="${seq}" time="20261130 12:39:00" card-number="5413330089604111" card-expiration="2812" printable-card-number="541333XXXXXX4111" pos-entry-mode="05" terminal-id="99990009" application-name="Postcard" application-label="PostFinance Card" brand-id="21" encrypted-pan="ZZZ" acq-id="00000000004" commit-timeout="60" currency="CHF"><receipt>PostFinance Card&#10;5413 3300 8960 4111&#10;Montant CHF ${(montant / 100).toFixed(2)}&#10;Autorisation ${code}</receipt></transaction-auth>`);
  }

  function traiter(xml) {
    const n = nom(xml);
    if (Date.now() - connecteA < 1000) return exception(408, 'Occup&#233; par une autre application');
    if (n === 'open-request') {
      status(0); status(1);
      setTimeout(() => { activation = 1; status(1); envoyer(`<open-response id="" ecrseq="${seq}" ecrid="${attr(xml, 'ecrid')}" actseq="313" terminal-id="99990009" mpd-server-version="2.00.035"><receipt>Entree utilisateur</receipt></open-response>`); }, 300);
    } else if (n === 'close-request') {
      // Refus sans relancer le délai : c'est l'exception d'ORIGINE qui compte (vu en réel le 30.11).
      if (Date.now() - derniereException < 2000) { refusFermeture++; const t = derniereException; exception(refusFermeture % 2 ? 405 : 506, refusFermeture % 2 ? 'L&apos;op&#233;ration a &#233;t&#233; interrompue' : 'Essayer plus tard'); derniereException = t; return; }
      setTimeout(() => { activation = 0; status(0); envoyer(`<close-response id="" ecrid="${attr(xml, 'ecrid')}" ecrseq="${seq}"><receipt>Fermeture</receipt></close-response>`); }, 300);
    } else if (n === 'transaction-start') {
      if (activation !== 1) return exception(504, 'Tour ferm&#233;');
      if (enCours || attenteFinish) return exception(408, 'Occup&#233;');
      const montant = Number(attr(xml, 'amount'));
      const fonction = attr(xml, 'function');
      if (fonction === 'reversal') {
        const o = autorisations.get(attr(xml, 'ref-number'));
        if (!o || o.trx !== attr(xml, 'trx-ref-num') || o.auth !== attr(xml, 'auth-code') || o.montant !== montant) return setTimeout(() => exception(606, 'R&#233;f&#233;rence d&apos;annulation invalide'), 200);
        return setTimeout(() => auth(montant, 'reversal', o), 400); // sans carte
      }
      const timeout = Number(attr(xml, 'trx-timeout')) * 1000;
      if (montant === 605) { enCours = { minuteur: setTimeout(() => { enCours = null; exception(605, 'Time-out du client'); }, timeout) }; return; }
      if (montant === 9995) { enCours = { minuteur: setTimeout(() => { enCours = null; exception(605, 'Time-out du client'); }, timeout) }; return; }
      if (montant === 610) { enCours = { minuteur: setTimeout(() => { enCours = null; exception(611, 'Paiement comptant ou autre carte'); }, 800) }; return; }
      envoyer(`<device-msg id="" message-text="Pr&#233;senter la carte" />`);
      enCours = { minuteur: setTimeout(() => { enCours = null; status(2); auth(montant, 'debit'); }, 1000) };
    } else if (n === 'abort') {
      if (enCours) { clearTimeout(enCours.minuteur); enCours = null; setTimeout(() => exception(405, 'L&apos;op&#233;ration a &#233;t&#233; interrompue'), 100); }
    } else if (n === 'transaction-finish') {
      if (!attenteFinish) return exception(408, 'Occup&#233;');
      clearTimeout(attenteFinish.minuteur);
      const m = attenteFinish.montant; attenteFinish = null;
      const outcome = attr(xml, 'outcome');
      setTimeout(() => envoyer(`<transaction-end id="" outcome="${outcome}" amount="0" commited-amount="${outcome === '1' ? m : 0}" operation-phase="3" />`), 15);
    } else if (n === 'balance-request') {
      throw new Error('INTERDIT : balance envoyée par le relais');
    }
  }

  sock.on('data', (d) => {
    tampon = Buffer.concat([tampon, d]);
    while (tampon.length >= 5) {
      const len = tampon.readUInt16BE(3);
      if (tampon.length < 5 + len) break;
      const xml = tampon.slice(5, 5 + len).toString('latin1');
      tampon = tampon.slice(5 + len);
      traiter(xml);
    }
  });
  sock.on('error', () => {});
}).listen(PORT, '127.0.0.1', () => console.log('faux pilote MPD sur 127.0.0.1:' + PORT));
