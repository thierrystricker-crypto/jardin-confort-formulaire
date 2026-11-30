'use strict';
// Test complet du relais contre le FAUX pilote (aucun terminal, aucun simulateur).
// Usage : node test/scenario.js      (depuis le dossier relais-caisse)
// Lance le faux pilote et le relais sur des ports de test, joue tous les cas,
// vérifie le journal (aucune donnée de carte), puis arrête tout.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT_MPD = 47301, PORT_HTTP = 47302;
const ORIGINE = 'https://offres.jardin-confort.ch';
const JETON = 'test-'.padEnd(40, 'x');
const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'relais-test-'));
const fichierConfig = path.join(dossier, 'config.json');
fs.writeFileSync(fichierConfig, JSON.stringify({
  http_port: PORT_HTTP, jeton: JETON, mpd_port: PORT_MPD, ecr_id: '9', device_id: '99990009',
  origines: [ORIGINE], origines_motifs: ['^https://apercu-[a-z0-9-]+\\.example\\.app$'],
  trx_timeout_s: 3, delai_validation_s: 3, pause_apres_exception_ms: 1000, fermeture_intervalle_ms: 1500,
}, null, 2));

const enfants = [];
const lancer = (args) => { const p = spawn(process.execPath, args, { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] }); enfants.push(p); let sortie = ''; p.stdout.on('data', (d) => (sortie += d)); p.stderr.on('data', (d) => (sortie += d)); p.sortie = () => sortie; return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = 0, ko = 0;
function verifier(nom, cond, detail) {
  if (cond) { ok++; console.log('  ✔ ' + nom); } else { ko++; console.log('  ✘ ' + nom + (detail ? '  → ' + JSON.stringify(detail) : '')); }
}
async function api(methode, chemin, corps, opts = {}) {
  const h = { Origin: opts.origine ?? ORIGINE };
  if (opts.jeton !== null) h.Authorization = 'Bearer ' + (opts.jeton ?? JETON);
  if (corps !== undefined) h['Content-Type'] = opts.type ?? 'application/json';
  if (h.Origin === '') delete h.Origin;
  const r = await fetch(`http://127.0.0.1:${PORT_HTTP}${chemin}`, { method: methode, headers: h, body: corps === undefined ? undefined : JSON.stringify(corps) });
  let j = null; try { j = await r.json(); } catch { /* 204 */ }
  return { status: r.status, j, h: r.headers };
}
async function attendreEtape(id, etapes, ms = 15000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const { j } = await api('GET', '/operation/' + id);
    if (j && j.operation && etapes.includes(j.operation.etape)) return j.operation;
    await sleep(150);
  }
  const { j } = await api('GET', '/operation/' + id);
  return j && j.operation;
}

(async () => {
  lancer(['test/faux-mpd.js', String(PORT_MPD)]);
  await sleep(400);
  const relais = lancer(['relais.js', fichierConfig]);
  await sleep(2200);

  console.log('\nSécurité de l\'API');
  verifier('sans jeton → 401', (await api('GET', '/etat', undefined, { jeton: null })).status === 401);
  verifier('faux jeton → 401', (await api('GET', '/etat', undefined, { jeton: 'x' })).status === 401);
  verifier('origine inconnue → 403', (await api('GET', '/etat', undefined, { origine: 'https://example.com' })).status === 403);
  verifier('origine qui imite la prod → 403', (await api('GET', '/etat', undefined, { origine: 'https://offres.jardin-confort.ch.pirate.com' })).status === 403);
  verifier('motif de preview accepté', (await api('GET', '/etat', undefined, { origine: 'https://apercu-abc123.example.app' })).status === 200);
  const pre = await api('OPTIONS', '/debit', undefined, { jeton: null });
  verifier('pré-requête de la prod → 204 + CORS', pre.status === 204 && pre.h.get('access-control-allow-origin') === ORIGINE);
  verifier('POST sans application/json → 415', (await api('POST', '/debit', { montant_cts: 100, cle: 'x' }, { type: 'text/plain' })).status === 415);
  verifier('montant invalide → 400', (await api('POST', '/debit', { montant_cts: -5, cle: 'x' })).status === 400);
  verifier('reversal sans références → 400', (await api('POST', '/reversal', { montant_cts: 100, cle: 'r0' })).status === 400);

  console.log('\nDébit 1.00, validation, puis reversal (tour fermé au départ → ouverture automatique)');
  let r = await api('POST', '/debit', { montant_cts: 100, cle: 'vente-1:1' });
  verifier('débit créé (201)', r.status === 201, r.j);
  const id1 = r.j.operation.id;
  verifier('double-clic : même opération rendue', (await api('POST', '/debit', { montant_cts: 100, cle: 'vente-1:1' })).j.operation.id === id1);
  verifier('2e débit pendant le 1er → 409', (await api('POST', '/debit', { montant_cts: 100, cle: 'vente-2:1' })).status === 409);
  let op = await attendreEtape(id1, ['auth', 'erreur']);
  verifier('auth reçue', op.etape === 'auth', op);
  verifier('auth : liste blanche (pas de numéro de carte)', op.auth && op.auth.ref_number && op.auth.marque === 'Postcard' && !JSON.stringify(op).includes('5413330089604111'));
  verifier('ticket carte : numéro masqué', op.ticket && op.ticket.includes('4111') && !op.ticket.includes('8960'), op.ticket);
  verifier('message du terminal relayé', op.messages.some((m) => /carte/i.test(m.texte)), op.messages);
  r = await api('POST', `/operation/${id1}/valider`, {});
  op = await attendreEtape(id1, ['valide', 'a_verifier', 'erreur']);
  verifier('débit validé, 100 engagé', op.etape === 'valide' && op.fin.engage_cts === 100, op);
  verifier('valider une 2e fois → 409', (await api('POST', `/operation/${id1}/valider`, {})).status === 409);
  const refs = op.auth;
  r = await api('POST', '/reversal', { montant_cts: 100, cle: 'annul-1:1', ref_number: refs.ref_number, trx_ref_num: refs.trx_ref_num, auth_code: refs.auth_code });
  op = await attendreEtape(r.j.operation.id, ['auth', 'erreur', 'refuse']);
  verifier('reversal : auth sans carte', op.etape === 'auth', op);
  await api('POST', `/operation/${op.id}/valider`, {});
  op = await attendreEtape(op.id, ['valide', 'a_verifier', 'erreur']);
  verifier('reversal validé', op.etape === 'valide', op);
  r = await api('POST', '/reversal', { montant_cts: 100, cle: 'annul-faux:1', ref_number: '1', trx_ref_num: '2', auth_code: '3' });
  op = await attendreEtape(r.j.operation.id, ['refuse', 'erreur', 'auth']);
  verifier('reversal avec fausses références → refusé (606)', op.etape === 'refuse' && op.erreur.code === '606', op);

  console.log('\nAbandon par la caisse, puis fermeture du tour juste après (piège 11)');
  r = await api('POST', '/debit', { montant_cts: 9995, cle: 'vente-3:1' });
  await sleep(50); // abandon demandé AVANT l'envoi au terminal (pause après exception en cours)
  await api('POST', `/operation/${r.j.operation.id}/abandon`, {});
  op = await attendreEtape(r.j.operation.id, ['abandon', 'erreur']);
  verifier('abandon → 405', op.etape === 'abandon' && op.erreur.code === '405', op);
  const t0 = Date.now();
  r = await api('POST', '/tour/fermer', {});
  verifier('fermeture réussie malgré le refus initial', r.status === 200 && r.j.tour_ouvert === false, r.j);
  verifier('fermeture attendue après la pause (≥ 1 s)', Date.now() - t0 >= 900);

  console.log('\nDélai dépassé (aucune carte), refus de carte, absence de validation de la caisse');
  r = await api('POST', '/debit', { montant_cts: 605, cle: 'vente-4:1' });
  op = await attendreEtape(r.j.operation.id, ['delai', 'erreur'], 20000);
  verifier('aucune carte → 605', op.etape === 'delai', op);
  r = await api('POST', '/debit', { montant_cts: 610, cle: 'vente-5:1' });
  op = await attendreEtape(r.j.operation.id, ['refuse', 'erreur'], 20000);
  verifier('carte refusée → 611', op.etape === 'refuse' && op.erreur.code === '611', op);
  r = await api('POST', '/debit', { montant_cts: 250, cle: 'vente-6:1' });
  op = await attendreEtape(r.j.operation.id, ['auth']);
  op = await attendreEtape(r.j.operation.id, ['refuse_caisse', 'valide', 'erreur'], 15000);
  verifier('sans validation → refus automatique, rien d\'engagé', op.etape === 'refuse_caisse' && op.fin.engage_cts === 0 && op.fin.auto, op);
  r = await api('POST', '/debit', { montant_cts: 300, cle: 'vente-7:1' });
  op = await attendreEtape(r.j.operation.id, ['auth']);
  await api('POST', `/operation/${op.id}/refuser`, {});
  op = await attendreEtape(op.id, ['refuse_caisse', 'erreur']);
  verifier('refus explicite de la caisse → rien d\'engagé', op.etape === 'refuse_caisse' && op.fin.engage_cts === 0, op);

  console.log('\nJournal local');
  const fichiers = fs.readdirSync(path.join(dossier, 'journal'));
  const tout = fichiers.map((f) => fs.readFileSync(path.join(dossier, 'journal', f), 'utf8')).join('\n');
  verifier('événements écrits', fichiers.some((f) => f.startsWith('evenements-')) && /"evt":"auth"/.test(tout));
  verifier('aucun numéro de carte dans le journal', !tout.includes('5413330089604111') && !tout.includes('8960 4111') && !tout.includes('2812"'));
  verifier('aucune balance envoyée', !/balance/.test(tout));

  console.log(`\n${ok} réussis, ${ko} échoués`);
  if (ko) console.log('\n--- sortie du relais ---\n' + relais.sortie().slice(-4000));
  for (const p of enfants) p.kill();
  fs.rmSync(dossier, { recursive: true, force: true });
  process.exit(ko ? 1 : 0);
})().catch((e) => { console.error(e); for (const p of enfants) p.kill(); process.exit(1); });
