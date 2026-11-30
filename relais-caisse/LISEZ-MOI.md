# Relais de caisse — terminal de paiement fixe

Petit programme Node.js, **sans aucune dépendance**, qui tourne sur le poste de caisse.
Il fait le lien entre la caisse web (`/caisse`) et le **pilote SIX MPD** déjà installé
sur le poste (service `eftmpd`), qui parle au terminal de paiement.

```
/caisse (Chrome, https)  →  relais (127.0.0.1, jeton)  →  pilote SIX MPD (local)  →  terminal
```

> 🔴 **Ce dossier est dans un dépôt PUBLIC.** Aucune adresse, aucun numéro de terminal,
> aucun port du poste, aucun jeton ici. Tout cela vit dans la **configuration locale**,
> hors dépôt : `%ProgramData%\JardinConfort\relais-caisse\config.json`.

## Ce que le relais fait — et ne fait jamais

- **Une seule session** avec le pilote, **une opération à la fois**.
- Ouverture / fermeture du tour, débit, validation, refus, **reversal** (annulation avec les
  références d'origine), **abandon**.
- **Toute autorisation est conclue** : si la caisse ne valide pas dans le délai
  (`delai_validation_s`, 40 s par défaut), le relais **refuse** lui-même — **rien n'est débité**.
- L'autorisation est **écrite sur disque** (journal local) **avant** d'être annoncée à la caisse.
- **Données de carte** : seuls les champs d'une liste blanche sortent du relais ; le numéro de carte
  est masqué partout (journal, ticket carte).
- Pièges du terminal respectés : réessai sur 408, pause après toute exception, fermeture du tour
  réessayée sur 405 / 506, réouverture du tour sur 504.
- **Jamais** de clôture journalière (balance), de « Setup Download » ni de « Driver Shutdown » :
  ces commandes n'existent pas dans ce code.
- L'API n'écoute que sur **127.0.0.1**. **N'ouvrir aucun port dans le pare-feu.**

## Installation sur le poste de caisse

1. **Node.js** doit être installé (`%ProgramFiles%\nodejs\node.exe`).
2. Copier ce dossier `relais-caisse` sur le poste (par ex. `C:\JardinConfort\relais-caisse`).
3. Clic droit sur **`installer-tache.cmd`** → **Exécuter en tant qu'administrateur**.
   Au premier passage, il crée la configuration avec un **jeton neuf**, puis s'arrête : il faut la compléter.
4. Compléter `%ProgramData%\JardinConfort\relais-caisse\config.json` (bloc-notes en administrateur) :

   | Clé | Valeur |
   |---|---|
   | `http_port` | port local de l'API du relais (libre, **pas** celui du pilote) |
   | `mpd_port` | port local du pilote SIX MPD — **doc projet 22** |
   | `ecr_id` | identifiant de caisse auprès du terminal — **jamais `1`** (celui de Cashflow) |
   | `device_id` | identifiant du terminal — **doc projet 22** |
   | `origines` | sites autorisés à appeler le relais (la prod y est déjà) |
   | `origines_motifs` | motifs `^…$` facultatifs, pour les adresses de preview |
   | `jeton` | **déjà rempli** — à saisir une fois dans les réglages du poste de `/caisse` |

5. Relancer **`installer-tache.cmd`** en administrateur : il vérifie la config, crée la tâche
   `\JardinConfort\RelaisCaisse` (au démarrage de Windows, compte SYSTEM, relancée si elle s'arrête)
   et la démarre. Il doit afficher `Running`.
6. Dans Chrome, ouvrir `/caisse` → réglages du poste → **jumeler le relais** (port + jeton), puis
   **« Autoriser »** quand Chrome demande l'accès aux applis de l'appareil.

Désinstaller : `desinstaller-tache.cmd` en administrateur (la config et le journal sont conservés).

## Tester sans terminal

`lancer-tests.cmd` (ou `node test\scenario.js`) lance un **faux pilote** qui rejoue les comportements
relevés sur le vrai terminal, puis joue 31 cas : sécurité de l'API, débit, double-clic, validation,
reversal, abandon, délai, refus, refus automatique, fermeture après exception, masquage du journal.
**Aucun argent, aucun terminal, aucun simulateur** ; ports de test, dossier temporaire.

## Journal (à garder : c'est une preuve)

`%ProgramData%\JardinConfort\relais-caisse\journal\`
- `evenements-AAAA-MM-JJ.jsonl` — opérations, autorisations, validations (écrit avant tout envoi à la caisse) ;
- `trace-AAAA-MM-JJ.txt` — échanges avec le pilote, données de carte masquées.

## API (pour la caisse)

Toutes les requêtes : `Authorization: Bearer <jeton>` ; les actions sont des `POST` en `application/json`.

| Requête | Effet |
|---|---|
| `GET /etat` | relais, connexion au pilote, tour ouvert, lecteur, opération en cours, messages du terminal |
| `POST /tour/ouvrir` · `POST /tour/fermer` | tour du terminal (la fermeture attend et réessaie si le terminal la refuse) |
| `POST /debit {montant_cts, cle}` | lance un débit ; `cle` = `<id du ticket>:<n° de part>:<essai>` — même clé = même opération (double-clic) |
| `POST /reversal {montant_cts, cle, ref_number, trx_ref_num, auth_code}` | annulation avec les références d'origine (sans carte) |
| `GET /operation/:id` | étape : `en_file`, `demarrage`, `attente_carte`, `auth`, `finalisation`, puis finale : `valide`, `refuse`, `refuse_caisse`, `abandon`, `delai`, `erreur`, `a_verifier` |
| `POST /operation/:id/valider` · `/refuser` | décision de la caisse sur une auth (`valider` = débit engagé) |
| `POST /operation/:id/abandon` | abandon pendant l'attente de carte (→ 405) |

`a_verifier` : le terminal a peut-être débité sans confirmation claire — **contrôler sur le terminal**.
