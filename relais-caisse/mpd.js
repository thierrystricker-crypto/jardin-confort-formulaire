'use strict';
// Session unique avec le pilote SIX MPD local (protocole : doc projet 22 §4 et §5).
// Trame : 5 octets 00 00 00 LL LL (longueur big-endian) + un élément XML ASCII.
// Une opération à la fois (file d'attente). Pièges couverts :
//   - réessai sur 408 (occupé / rattachement en cours) ;
//   - pause après toute exception avant la commande suivante ;
//   - fermeture du tour réessayée sur 405 / 506 (piège 11) ;
//   - une auth est TOUJOURS conclue : sans décision de la caisse dans le délai,
//     le relais envoie lui-même transaction-finish outcome="0" (rien n'est débité) ;
//   - jamais de transaction-finish après une exception ;
//   - réouverture du tour sur 504.
// Aucune clôture journalière (balance), aucun Setup Download, aucun Driver Shutdown :
// ces commandes n'existent pas dans ce code.

const net = require('net');
const crypto = require('crypto');

const { masquer, decoder, attr, nom, sleep, extraireAuth, ticketCarte } = require('./mpd-outils');

const FINALES = new Set(['valide', 'refuse', 'refuse_caisse', 'abandon', 'delai', 'erreur', 'a_verifier']);

class Mpd {
  constructor(cfg, journal) {
    this.cfg = cfg;
    this.journal = journal;
    this.sock = null;
    this.tampon = Buffer.alloc(0);
    this.attentes = [];
    this.connecte = false;
    this.pretA = 0;            // pas de commande avant (rattachement asynchrone, piège 5)
    this.pauseJusqua = 0;      // pause après exception (piège 11)
    this.activation = null;    // activation-state : 1 tour ouvert, 0 fermé
    this.lecteur = null;       // reader-status-code
    this.derniereException = null;
    this.messages = [];        // device-msg récents
    this.file = Promise.resolve();
    this.opCourante = null;
    this.ops = new Map();
    this.parCle = new Map();
    this.decisions = new Map();
  }

  // ── Connexion ──
  demarrer() { this._connecter(); }
  _connecter() {
    const { mpd_hote, mpd_port } = this.cfg;
    const s = net.createConnection({ host: mpd_hote, port: mpd_port });
    this.sock = s;
    s.on('connect', () => {
      this.connecte = true;
      this.tampon = Buffer.alloc(0);
      this.pretA = Date.now() + this.cfg.pause_connexion_ms;
      this.journal.trace(`connecté au pilote ${mpd_hote}:${mpd_port}`);
    });
    s.on('data', (d) => this._donnees(d));
    s.on('error', (e) => this.journal.trace('erreur socket : ' + e.message));
    s.on('close', () => {
      if (this.connecte) this.journal.trace('connexion au pilote fermée');
      this.connecte = false;
      this.activation = null;
      const a = this.attentes; this.attentes = [];
      for (const w of a) w.ko(new Error('connexion au pilote perdue'));
      if (!this.arret) setTimeout(() => this._connecter(), this.cfg.reconnexion_ms);
    });
  }
  arreter() { this.arret = true; if (this.sock) this.sock.destroy(); }

  _donnees(d) {
    this.tampon = Buffer.concat([this.tampon, d]);
    while (this.tampon.length >= 5) {
      const len = this.tampon.readUInt16BE(3);
      if (this.tampon.length < 5 + len) break;
      const xml = this.tampon.slice(5, 5 + len).toString('latin1');
      this.tampon = this.tampon.slice(5 + len);
      this._recu(xml);
    }
  }
  _recu(xml) {
    const n = nom(xml);
    if (n === 'application-info') this.journal.trace('<- application-info ' + attr(xml, 'application-name'));
    else this.journal.trace('<- ' + masquer(xml.replace(/<receipt[\s\S]*$/, '<receipt …>')));
    if (n === 'status') {
      const a = attr(xml, 'activation-state'); if (a !== '') this.activation = Number(a);
      const l = attr(xml, 'reader-status-code'); if (l !== '') this.lecteur = Number(l);
    } else if (n === 'device-msg') {
      // Format exact à confirmer au premier essai réel : texte interne s'il y en a,
      // sinon les attributs (hors id) mis bout à bout.
      const interne = xml.replace(/<[^>]*>/g, ' ').trim();
      const attrs = [...xml.replace(/>[\s\S]*$/, '').matchAll(/\s([a-z0-9-]+)="([^"]*)"/gi)]
        .filter((x) => x[1] !== 'id' && x[2] !== '').map((x) => decoder(x[2]));
      const m = { at: new Date().toISOString(), texte: masquer(decoder(interne) || attrs.join(' · ')) };
      this.messages = [...this.messages.slice(-9), m];
      if (this.opCourante) this.opCourante.messages.push(m);
    } else if (n === 'exception') {
      const code = attr(xml, 'exception-code');
      this.derniereException = { code, message: attr(xml, 'exception-message'), at: new Date().toISOString() };
      if (code !== '408') this.pauseJusqua = Date.now() + this.cfg.pause_apres_exception_ms;
    }
    this.attentes = this.attentes.filter((w) => { if (w.noms.includes(n)) { w.ok(xml); return false; } return true; });
  }

  _envoyer(xml) {
    if (!this.connecte) throw new Error('pilote MPD non connecté');
    const b = Buffer.from(xml, 'latin1');
    this.sock.write(Buffer.concat([Buffer.from([0, 0, 0, b.length >> 8, b.length & 255]), b]));
    this.journal.trace('-> ' + masquer(xml));
  }
  _attendre(noms, ms) {
    return new Promise((ok, ko) => {
      const w = { noms, ok: (x) => { clearTimeout(t); ok(x); }, ko: (e) => { clearTimeout(t); ko(e); } };
      const t = setTimeout(() => { this.attentes = this.attentes.filter((x) => x !== w); ko(new Error('pas de réponse du pilote (' + noms.join('/') + ')')); }, ms);
      this.attentes.push(w);
    });
  }
  async _pret() {
    for (let i = 0; i < 600 && !this.connecte; i++) await sleep(100); // jusqu'à 60 s pour (re)connecter
    if (!this.connecte) throw new Error('pilote MPD injoignable');
    const attente = Math.max(this.pretA, this.pauseJusqua) - Date.now();
    if (attente > 0) await sleep(attente);
  }
  /** Envoie une requête ; réessaie tant que le pilote répond 408. */
  async _requete(xml, reponses, ms, apresEnvoi) {
    for (let i = 1; ; i++) {
      await this._pret();
      const p = this._attendre([...reponses, 'exception'], ms);
      this._envoyer(xml);
      if (apresEnvoi) apresEnvoi();
      const r = await p;
      if (nom(r) === 'exception' && attr(r, 'exception-code') === '408' && i < this.cfg.essais_408) {
        this.journal.trace(`408 occupé — nouvel essai dans 2 s (${i})`);
        await sleep(2000);
        continue;
      }
      return r;
    }
  }
  _enFile(fn) {
    const run = this.file.then(() => fn());
    this.file = run.catch(() => {});
    return run;
  }

  // ── Tour ──
  _openXml() {
    const c = this.cfg;
    return `<open-request id="" operation-mode="interactive" ecrid="${c.ecr_id}" cashier="${c.caissier}" use-mode="0" printer-width="${c.largeur_ticket}" language="${c.langue}" device-id="${c.device_id}" receipt-options="1" auto-mode="1" mpd-client-version="1.06.030" display-text1="0" display-text2="0" />`;
  }
  async _ouvrir() {
    const r = await this._requete(this._openXml(), ['open-response'], 60000);
    if (nom(r) === 'exception') throw Object.assign(new Error('ouverture refusée : ' + attr(r, 'exception-code') + ' ' + attr(r, 'exception-message')), { code: attr(r, 'exception-code') });
    this.activation = 1;
    this.journal.ecrire({ evt: 'tour_ouvert', ecrseq: attr(r, 'ecrseq') });
  }
  async _fermer() {
    const c = this.cfg;
    const xml = `<close-request id="" ecrid="${c.ecr_id}" device-id="${c.device_id}" auto-mode="1" mpd-client-version="1.06.030" />`;
    for (let i = 1; i <= c.fermeture_essais; i++) {
      const r = await this._requete(xml, ['close-response'], 90000);
      if (nom(r) !== 'exception') { this.activation = 0; this.journal.ecrire({ evt: 'tour_ferme' }); return; }
      const code = attr(r, 'exception-code');
      if (code === '504') { this.activation = 0; this.journal.ecrire({ evt: 'tour_deja_ferme' }); return; }
      if (code !== '405' && code !== '506') throw Object.assign(new Error('fermeture refusée : ' + code + ' ' + attr(r, 'exception-message')), { code });
      this.journal.trace(`fermeture refusée (${code}) — nouvel essai dans ${c.fermeture_intervalle_ms / 1000} s (${i}/${c.fermeture_essais})`);
      await sleep(c.fermeture_intervalle_ms);
    }
    throw new Error('le terminal refuse toujours la fermeture du tour');
  }
  ouvrirTour() { return this._enFile(() => this._ouvrir()); }
  fermerTour() { return this._enFile(() => this._fermer()); }

  // ── Transactions (débit, reversal) ──
  _txXml(op) {
    const c = this.cfg, r = op.refs || {};
    return `<transaction-start id="" ecrid="${c.ecr_id}" printer-width="${c.largeur_ticket}" amount="${op.montant_cts}" amount-orig="0" function="${op.type}" options="0" language="${c.langue}" currency="CHF" ref-number="${r.ref_number || ''}" trx-ref-num="${r.trx_ref_num || ''}" auth-code="${r.auth_code || ''}" entry-mode="A" track2="" track3="" cvc="" device-id="${c.device_id}" trx-timeout="${c.trx_timeout_s}" card-remove-indicator="0" dcc-mode="3" dcc-original-date="" topup-issuer-name="" display-text1="0" display-text2="0" />`;
  }

  operationEnCours() {
    for (const op of this.ops.values()) if (!FINALES.has(op.etape)) return op;
    return null;
  }
  creerOperation(type, cle, montant_cts, refs) {
    if (this.parCle.has(cle)) return { op: this.parCle.get(cle), deja: true };
    const encours = this.operationEnCours();
    if (encours) return { encours };
    this._purger();
    const op = {
      id: crypto.randomBytes(8).toString('hex'), cle, type, montant_cts, refs: refs || null,
      etape: 'en_file', cree_at: new Date().toISOString(), messages: [],
      auth: null, ticket: null, erreur: null, fin: null, annule: false,
    };
    this.ops.set(op.id, op);
    this.parCle.set(cle, op);
    this.journal.ecrire({ evt: 'operation', id: op.id, cle, type, montant_cts, refs: op.refs });
    this._enFile(() => this._transaction(op)).catch((e) => {
      op.erreur = { message: e.message };
      op.etape = op.auth && !op.fin ? 'a_verifier' : 'erreur';
      this.journal.ecrire({ evt: op.etape, id: op.id, cle, message: e.message });
    });
    return { op };
  }
  async _transaction(op) {
    try {
      op.etape = 'demarrage';
      if (op.annule) return this._fin(op, 'abandon', { code: 'caisse', message: 'abandonné avant envoi au terminal' });
      if (this.activation !== 1) { await this._pret(); if (this.activation !== 1) await this._ouvrir(); }
      if (op.annule) return this._fin(op, 'abandon', { code: 'caisse', message: 'abandonné avant envoi au terminal' });
      this.opCourante = op;
      const delaiAuth = (this.cfg.trx_timeout_s + 60) * 1000;
      // « attente_carte » seulement quand le débit est VRAIMENT parti au terminal ;
      // un abandon demandé juste avant part aussitôt après lui.
      const envoye = () => {
        op.etape = 'attente_carte';
        if (op.annule) this._envoyer(`<abort id="" ecrid="${this.cfg.ecr_id}" use-mode="0" />`);
      };
      let r = await this._requete(this._txXml(op), ['transaction-auth'], delaiAuth, envoye);
      if (nom(r) === 'exception' && attr(r, 'exception-code') === '504') {
        this.activation = 0;
        op.etape = 'demarrage';
        await this._ouvrir();
        r = await this._requete(this._txXml(op), ['transaction-auth'], delaiAuth, envoye);
      }
      if (nom(r) === 'exception') {
        const code = attr(r, 'exception-code');
        return this._fin(op, code === '405' ? 'abandon' : code === '605' ? 'delai' : 'refuse', { code, message: attr(r, 'exception-message') });
      }
      // ── Auth reçue : écrite sur disque AVANT d'être annoncée à la caisse ──
      op.auth = extraireAuth(r);
      op.ticket = ticketCarte(r);
      op.auth_at = new Date().toISOString();
      this.journal.ecrire({ evt: 'auth', id: op.id, cle: op.cle, type: op.type, auth: op.auth, ticket: op.ticket });
      op.etape = 'auth';
      const decision = await new Promise((res) => {
        const t = setTimeout(() => res({ outcome: 0, auto: true }), this.cfg.delai_validation_s * 1000);
        this.decisions.set(op.id, (d) => { clearTimeout(t); res(d); });
      });
      this.decisions.delete(op.id);
      op.etape = 'finalisation';
      // Pas de _pret() bloquant ici : la pause d'exception ne concerne pas la conclusion d'une auth.
      const p = this._attendre(['transaction-end', 'exception'], 60000);
      this._envoyer(`<transaction-finish id="" outcome="${decision.outcome}" />`);
      const fin = await p;
      if (nom(fin) === 'exception') {
        return this._fin(op, 'a_verifier', { code: attr(fin, 'exception-code'), message: attr(fin, 'exception-message') });
      }
      const engage = Number(attr(fin, 'commited-amount')) || 0;
      op.fin = { outcome: decision.outcome, auto: !!decision.auto, engage_cts: engage, at: new Date().toISOString() };
      if (decision.outcome === 1) return this._fin(op, engage === op.auth.montant_cts ? 'valide' : 'a_verifier', null);
      return this._fin(op, 'refuse_caisse', decision.auto ? { code: 'delai_caisse', message: 'aucune validation de la caisse dans le délai : rien n\'a été débité' } : null);
    } finally {
      if (this.opCourante === op) this.opCourante = null;
    }
  }
  _fin(op, etape, erreur) {
    op.etape = etape;
    if (erreur) op.erreur = erreur;
    this.journal.ecrire({ evt: etape, id: op.id, cle: op.cle, type: op.type, erreur: op.erreur, fin: op.fin });
  }

  /** outcome 1 = valider (débit engagé), 0 = refuser (rien n'est débité). */
  decider(id, outcome) {
    const op = this.ops.get(id);
    if (!op) return { code: 404, erreur: 'opération inconnue' };
    if (op.etape !== 'auth') return { code: 409, erreur: `opération à l'étape « ${op.etape} », pas en attente de validation` };
    this.decisions.get(id)({ outcome });
    return { ok: true };
  }
  abandonner(id) {
    const op = this.ops.get(id);
    if (!op) return { code: 404, erreur: 'opération inconnue' };
    if (op.etape === 'en_file' || op.etape === 'demarrage') { op.annule = true; return { ok: true }; }
    if (op.etape === 'auth') return this.decider(id, 0); // carte déjà lue : on refuse la validation
    if (op.etape !== 'attente_carte') return { code: 409, erreur: `opération à l'étape « ${op.etape} »` };
    this._envoyer(`<abort id="" ecrid="${this.cfg.ecr_id}" use-mode="0" />`); // hors file : le débit attend la carte
    return { ok: true };
  }

  _purger() {
    const limite = Date.now() - 24 * 3600_000;
    for (const [id, op] of this.ops) {
      if (FINALES.has(op.etape) && Date.parse(op.cree_at) < limite) { this.ops.delete(id); this.parCle.delete(op.cle); }
    }
  }

  vueOperation(op) {
    if (!op) return null;
    const { id, cle, type, montant_cts, etape, cree_at, auth_at, auth, ticket, erreur, fin, messages } = op;
    return { id, cle, type, montant_cts, etape, finale: FINALES.has(etape), cree_at, auth_at: auth_at || null, auth, ticket, erreur, fin, messages: messages.slice(-5) };
  }
  etat() {
    return {
      connecte: this.connecte,
      tour_ouvert: this.activation === 1 ? true : this.activation === 0 ? false : null,
      lecteur: this.lecteur,
      derniere_exception: this.derniereException,
      operation_en_cours: this.vueOperation(this.operationEnCours()),
      messages: this.messages.slice(-5),
    };
  }
}

module.exports = { Mpd };
