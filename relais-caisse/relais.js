'use strict';
// Relais de caisse Jardin-Confort — point d'entrée.
// Fait le lien entre la caisse web (/caisse) et le pilote SIX MPD local du poste.
// 🔴 Ce fichier est dans un dépôt PUBLIC : aucune adresse, aucun TID, aucun port,
// aucun jeton ici. Tout vient du fichier de configuration local, hors dépôt :
//   node relais.js [chemin\config.json]
//   défaut : %ProgramData%\JardinConfort\relais-caisse\config.json
// Modèle : config.exemple.json. Mode d'emploi : LISEZ-MOI.md.

const fs = require('fs');
const path = require('path');
const { Mpd } = require('./mpd');
const { Journal } = require('./journal');
const { creerServeur } = require('./http');

const VERSION = '1.0.0';

const DEFAUTS = {
  mpd_hote: '127.0.0.1',
  caissier: '1',
  langue: 'fr',
  largeur_ticket: 40,
  trx_timeout_s: 60,            // délai laissé au client pour présenter sa carte
  delai_validation_s: 40,       // sans décision de la caisse : refus automatique (commit-timeout du terminal : 60 s)
  pause_connexion_ms: 1500,     // piège 5 : pas de commande dès l'ouverture de la connexion
  pause_apres_exception_ms: 5000, // piège 11
  fermeture_essais: 12,
  fermeture_intervalle_ms: 10000,
  essais_408: 6,
  reconnexion_ms: 5000,
  montant_max_cts: 5000000,     // 50 000.– par opération
  origines: [],
  origines_motifs: [],
};
const OBLIGATOIRES = ['http_port', 'jeton', 'mpd_port', 'ecr_id', 'device_id'];

function chargerConfig(fichier) {
  const brut = JSON.parse(fs.readFileSync(fichier, 'utf8').replace(/^\uFEFF/, ''));
  const cfg = { ...DEFAUTS, ...brut, version: VERSION };
  const manque = OBLIGATOIRES.filter((k) => cfg[k] === undefined || cfg[k] === null || cfg[k] === '');
  if (manque.length) throw new Error('config incomplète : ' + manque.join(', '));
  if (String(cfg.jeton).length < 32) throw new Error('jeton trop court (32 caractères au moins)');
  if (String(cfg.ecr_id) === '1') throw new Error('ecr_id 1 est celui de Cashflow : en choisir un autre');
  if (!cfg.origines.length && !cfg.origines_motifs.length) throw new Error('aucune origine autorisée');
  for (const m of cfg.origines_motifs) if (!m.startsWith('^') || !m.endsWith('$')) throw new Error('motif d\'origine non ancré (^…$) : ' + m);
  cfg.dossier_journal = cfg.dossier_journal || path.join(path.dirname(fichier), 'journal');
  return cfg;
}

const CONFIG_DEFAUT = path.join(process.env.ProgramData || 'C:\\ProgramData', 'JardinConfort', 'relais-caisse', 'config.json');

/** Crée la config locale depuis le modèle, avec un jeton tiré au hasard (jamais écrasée). */
function creerConfig(fichier) {
  if (fs.existsSync(fichier)) { console.log('Config déjà présente, rien n\'est changé : ' + fichier); return; }
  const modele = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.exemple.json'), 'utf8'));
  modele.jeton = require('crypto').randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(fichier), { recursive: true });
  fs.writeFileSync(fichier, JSON.stringify(modele, null, 2) + '\n');
  console.log('Config créée avec un jeton neuf : ' + fichier);
  console.log('À COMPLÉTER : http_port, mpd_port, ecr_id, device_id, origines (voir LISEZ-MOI).');
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--creer-config') return creerConfig(args[1] || CONFIG_DEFAUT);
  const verifier = args[0] === '--verifier';
  const fichier = (verifier ? args[1] : args[0]) || process.env.RELAIS_CONFIG || CONFIG_DEFAUT;
  let cfg;
  try { cfg = chargerConfig(fichier); } catch (e) { console.error('Relais : ' + e.message + ' (' + fichier + ')'); process.exit(1); }
  if (verifier) { console.log('Config valide : ' + fichier + ' (ECR ' + cfg.ecr_id + ', ' + (cfg.origines.length + cfg.origines_motifs.length) + ' origine(s) autorisée(s))'); return; }

  const journal = new Journal(cfg.dossier_journal, process.stdout.isTTY || process.env.RELAIS_ECHO === '1');
  const mpd = new Mpd(cfg, journal);
  const serveur = creerServeur(cfg, mpd, journal);
  serveur.on('error', (e) => { journal.trace('ERREUR serveur HTTP : ' + e.message); process.exit(1); });
  serveur.listen(cfg.http_port, '127.0.0.1', () => {
    journal.trace(`relais ${VERSION} démarré — API sur 127.0.0.1 (port de la config), ECR ${cfg.ecr_id}`);
    mpd.demarrer();
  });
  // Une erreur imprévue arrête le relais : la tâche planifiée le relance (LISEZ-MOI).
  process.on('uncaughtException', (e) => { journal.trace('ERREUR fatale : ' + (e && e.stack || e)); process.exit(1); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { journal.trace('arrêt demandé'); mpd.arreter(); process.exit(0); });
}

if (require.main === module) main();
module.exports = { chargerConfig, DEFAUTS };
