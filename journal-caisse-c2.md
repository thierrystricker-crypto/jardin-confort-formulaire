# Journal — Caisse boutique, chantier C2 (relais local et paiement carte piloté)

> Session du 30.11.2026. Branche `caisse-c2`, **PR #92**, merge `e1870f6` dans `main`.
> Suite : branche `caisse-postes` (moyens de paiement selon le poste, ce journal).
> Cadrage de référence : docs 22 (terminal) et 23 (caisse) du Projet claude.ai.
> 🔴 Dépôt public : ni adresse, ni numéro de terminal, ni port du poste, ni jeton ici. Ce
> journal n'illustre qu'avec des numéros de document.

## Décisions (Thierry, 30.11.2026)

1. **Relais Node local** sur le poste de caisse, sans dépendance, dans `relais-caisse/` du dépôt ;
   configuration (ports, ECR, terminal, jeton, origines) **hors dépôt** :
   `%ProgramData%\JardinConfort\relais-caisse\config.json`, dossier réservé à SYSTEM et aux
   administrateurs. ECR ≠ 1 (celui de Cashflow).
2. **Série TEST** : le relais ne sert que si « Essai RÉEL » est coché sur le poste (il débite
   vraiment). Sinon saisie manuelle, comme avant.
3. **Retour partiel** d'une vente carte : remboursement manuel au terminal. Le **reversal**
   piloté ne sert qu'à annuler exactement un paiement piloté (toute la transaction d'origine).
4. Le **tour du terminal** se ferme avec la caisse et se rouvre tout seul au premier paiement
   (la fermeture de caisse rouvre aussitôt une session : on ne peut pas suivre l'ouverture SQL).
5. Impressions 80 mm : contenu ramené à **64 mm** (la Star perd 4 mm de chaque côté).
6. **Paiement fiche et son annulation : deux exemplaires** identiques, saut de page entre
   eux ; une réimpression (DUPLICATA) en un seul.
7. **Moyens selon le poste** (branche `caisse-postes`) : le poste comptoir encaisse tout ;
   les autres postes n'encaissent qu'au **terminal mobile**, ou « 📤 Envoyer au comptoir »
   (ticket en attente). Plus de cash hors du tiroir.

## Ce qui est livré

**Relais (`relais-caisse/`)** — `mpd.js` (session unique avec le pilote SIX MPD, une
opération à la fois, réessai sur 408, pause après exception, fermeture du tour réessayée sur
405 / 506, réouverture sur 504, **auth toujours conclue** : sans décision de la caisse dans
40 s, refus automatique — rien n'est débité), `http.js` (API sur 127.0.0.1 seulement, jeton
`Bearer`, origines en liste blanche, actions en `POST application/json` donc toujours une
pré-requête), `journal.js` (événements écrits et synchronisés sur disque AVANT d'annoncer
l'auth ; données de carte en liste blanche, numéros masqués), installation en tâche planifiée
SYSTEM (`installer-tache.cmd` / `.ps1`), **faux pilote** + 31 tests (`lancer-tests.cmd`).
Aucune commande de clôture journalière, Setup Download ni Driver Shutdown dans le code.

**Base — `040-caisse-terminal.sql`, exécutée le 30.11.2026** — `caisse_terminal_operations`
(ajout seul, trigger d'immutabilité, RLS sans policy) : une ligne par événement `auth`,
`valide`, `refuse_caisse`, `a_verifier` ; `unique (operation_id, evt)`. `caisse_rapport` :
clé `carte_par_marque`. Aucun trigger existant ni `encaisser_vente_caisse` modifié.

**App** — `lib/terminal-relais.ts` (jumelage du poste en localStorage, appels au relais) ;
`app/api/caisse/terminal` (journal des opérations ; `?origine=`, `?orphelins=1`) ;
`app/api/caisse/ventes` : un paiement **piloté** n'est accepté que si le journal porte
l'auth ET la validation pour ce ticket, ce montant et cette série ; un reversal doit annuler
un paiement du ticket d'origine ; `carte_ref` rempli **depuis la base**. `Encaissement` :
`TerminalPilote` (envoi, suivi, abandon, reversal) ; la saisie manuelle reste (mobile,
secours). 🗄 Caisse : `RelaisPoste` (jumelage, test, tour, essai réel, alerte des opérations
validées sans ticket). Ticket : marque, référence, **ticket carte du terminal** intégré
(monospace étroite et grasse, 40 colonnes), plus de « quittance annexe » quand toutes les
cartes sont pilotées, picto noir et blanc en tête. Rapport : « Terminal fixe par marque ».

## Contrôles faits

- 31 tests du relais contre le faux pilote (sécurité de l'API, débit, double-clic, reversal,
  abandon 405, délai 605, refus, refus automatique, fermeture après exception, journal masqué).
- Preview + faux pilote : `TKT-TEST-2026-00005` à `-00008` (vente, reversal, ticket carte,
  rapport X, alerte d'une opération sans ticket provoquée exprès).
- **Essai réel, Cashflow fermé, 1.00 CHF : `TKT-TEST-2026-00009` (débit piloté) puis
  `TKT-TEST-2026-00010` (annulation par reversal, sans carte).** Relais retiré ensuite
  (`desinstaller-tache.cmd`) ; Cashflow reprend la main jusqu'à la bascule.

## Pièges relevés

- **Chrome : accès local** — la première requête d'un site https vers 127.0.0.1 demande une
  permission (« accéder à d'autres applis de cet appareil »), **par origine** : chaque adresse
  de preview la redemande. Ne jamais appeler le relais au chargement : la demande naît d'un clic.
- **Une requête sans jeton atteint le relais sans pré-requête** : aucune action ne doit
  dépendre d'autre chose que jeton + origine.
- **Arrondi à 5 centimes de la caisse** : un montant de test non multiple de 5 (99.99) devient
  100.00. Les montants spéciaux du faux pilote sont des multiples de 5.
- **Le faux pilote garde ses transactions en mémoire** : redémarré, il refuse le reversal
  d'un débit fait avant (606). Pas un défaut de la caisse.
- **Barre d'outils Vercel** (« INP Issue ») : masque le bas de l'écran en preview seulement.
- **`%ProgramData%` est caché** et le dossier du relais réservé aux administrateurs : ouvrir la
  config depuis un PowerShell administrateur (`notepad <chemin>`).
- **Star** : « Type de découpe, page : Pas de découpe » → pas de coupe entre deux pages d'un
  même document ; le pilote **ouvre le tiroir à chaque document** (duplicata compris).
- **Chrome demande toujours confirmation avant d'imprimer**, sauf lancé avec `--kiosk-printing`
  (à réserver à un profil Chrome dédié à la caisse, après une première impression manuelle
  sur la Star).
- **Courier New** sort en pointillés sur la Star et déborde des 64 mm sur 40 colonnes.

## Reste ouvert

- **Bascule** (fin de Cashflow) : réinstaller le relais, jumeler le poste **en prod**.
  ❓ Validation Worldline pour encaisser via MPD avec notre caisse (doc 22 §7).
- **Impression par le relais** (commandes directes à la Star) : tiroir seulement sur une vente
  encaissée, plus de fenêtre d'impression. Chantier à part.
- Raccourci « Caisse » en mode application (profil Chrome dédié, `--kiosk-printing`).
- Bouton « Reprendre ce paiement » pour une opération validée au terminal sans ticket.
- À vérifier sur la Star : coupe entre les deux exemplaires d'un paiement fiche (réglage
  « Type de découpe, page »), picto en tête.
