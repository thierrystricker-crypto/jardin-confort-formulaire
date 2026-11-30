'use strict';
// Journal local du relais, dans le dossier de la config (hors dépôt).
//   evenements-AAAA-MM-JJ.jsonl : opérations, auth, validations — écrit et synchronisé
//     sur disque (fsync) AVANT que l'auth soit annoncée à la caisse. Preuve de secours.
//   trace-AAAA-MM-JJ.txt        : échanges XML avec le pilote, données de carte masquées.
// Aucune donnée de carte n'y entre : l'auth est filtrée par liste blanche (mpd.js).

const fs = require('fs');
const path = require('path');
const { masquer } = require('./mpd-outils');

function jourZurich(d = new Date()) {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Zurich' }).format(d);
}

class Journal {
  constructor(dossier, echo) {
    this.dossier = dossier;
    this.echo = echo;
    fs.mkdirSync(dossier, { recursive: true });
  }
  ecrire(obj) {
    const ligne = masquer(JSON.stringify({ at: new Date().toISOString(), ...obj })) + '\n';
    const fd = fs.openSync(path.join(this.dossier, `evenements-${jourZurich()}.jsonl`), 'a');
    try { fs.writeSync(fd, ligne); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (this.echo) process.stdout.write('[evt] ' + ligne);
  }
  trace(texte) {
    const ligne = new Date().toISOString().slice(11, 23) + '  ' + masquer(texte) + '\n';
    try { fs.appendFileSync(path.join(this.dossier, `trace-${jourZurich()}.txt`), ligne); } catch { /* le journal ne doit jamais faire tomber le relais */ }
    if (this.echo) process.stdout.write(ligne);
  }
}

module.exports = { Journal };
