# Revue de fiabilité Facebook — 5 décembre 2026

Taktak / Codex, 17:07 Montréal. Correctif empilé sur la PR #69, tête originale
`8d9f80c9a2e33306cf7a2593da42934d0311177b`, branche `codex/facebook-durable-20261205`.

## Défauts reproduits et correction

Deux services indépendants pouvaient répondre deux fois à la même personne. Une demande enregistrée avant un arrêt
ne reprenait jamais son traitement. Un lot signé de 101 messages perdait son dernier message malgré le HTTP 200.

La reprise est maintenant persistante, au démarrage puis toutes les 15 secondes. Une transaction PostgreSQL et un
verrou commun par Page/personne réservent la réponse avant l'appel Graph. Le résultat incertain reste à vérifier dans
Messenger; il n'autorise aucun renvoi automatique. Le reçu Graph doit correspondre au destinataire et contenir un
identifiant de message. Une réservation interrompue ne prouve ni un envoi ni une livraison.

Le délai de réponse reste lié à l'heure du message. Un message trop ancien, futur ou sans horodatage exploitable est
conservé pour l'équipe, sans réponse automatique. La reprise ne rouvre pas la fenêtre Meta. Tous les événements du
corps signé sont pris en compte, sous la limite HTTP existante de 512 Ko.

Les lectures Lead Ads ont une réservation avec jeton, un délai de reprise et trois tentatives au maximum. Un ancien
worker ne peut remplacer la réponse de sa relève. HTTP 200 sans tableau de champs ne vaut pas lecture réussie.
L'arrêt serveur attend la promesse de récupération active même lorsqu'un nouveau tick survient pendant une lecture DB.

La migration `20261205214900_facebook_followup_recovery` ajoute trois colonnes et trois index. La migration initiale de
création des demandes reste intacte. Les erreurs enregistrées sont génériques ou limitées au code Graph numérique;
elles ne recopient pas de jeton, de réponse fournisseur ou de détail de connexion.

## Vérifications

- Revue indépendante des réservations, de la reprise, des dates et des accusés effectuée par l'agent Deli; ses trois
  observations ont été corrigées et relues.
- PostgreSQL 17.11 réel et jetable, fuseau UTC comme la CI : **959 tests réussis, zéro échec, zéro ignoré**. Les 27 tests
  Facebook couvrent notamment concurrence, redémarrage, accusé perdu, délai dépassé, lecture relancée et worker périmé.
- **34/34 invariants métier prouvés**; seuils de couverture de chaque répertoire critique satisfaits sans abaissement.
- Typage, builds multipage et autonome réussis. Schéma Prisma et migrations identiques après application réelle.
- Le premier cluster local avait hérité du fuseau America/New_York : cela décalait une comparaison SQL de fixture
  `timestamp`/`timestamptz`. Le cluster de qualification utilise UTC. Les nettoyages de fixtures billing suppriment
  désormais leurs réservations temporaires pour rester indépendants de l'ordre des fichiers.
- Un scénario de suivi des impayés vérifie qu'un paiement régularisé sort des totaux de relance, y compris après une
  deuxième notification de succès, tandis qu'un client contacté y reste. Aucun code de facturation n'est changé.

## Publication et limites

Ces preuves concernent la branche. Avant main : CI du candidat exact et du candidat complet avec #69. Après main :
attendre le vrai job Deploy, son étape Roll exécutée et le SHA servi par `/healthz` et `/readyz`. Un job ignoré ou un
simple nouveau démarrage n'atteste pas la publication.

La dernière production documentée sert `b87903796627f4aca1133dca5b85cdcaaa273c02`. Les secrets Meta et la connexion de
la Page, les clés Stripe live et le parcours réel de réservation restent à recevoir. Aucun message Meta, appel,
commande ou paiement réel n'a été émis par cette revue. Voir [connexion Facebook](FACEBOOK_PAGE.md) et les limites
de production du journal récent; les anciennes notes d'octobre ne doivent pas remplacer les reçus plus récents.
