# Rapide 2 Nette — promos semaine, confirmation client, layout (2026-12-27)

Ordres de Matt, 2026-12-27 10:31–10:36 EST. Base `main bd69d05c` (rollback).
PR #107 HOLD non touchée.

## Promos jours de semaine, non cumulables

- Lundi −20 % (`LUNDI20`), mercredi −15 % (`MERCREDI15`), dimanche −5 %
  (`DIMANCHE5`), sur la ligne ménage, selon le jour de visite
  America/Toronto (`eligibleWeekdays` sur `Promotion`, garde dans
  `promotionEligible`).
- **Non cumulable = meilleur rabais unique global** : la promo semaine
  seule est comparée au rabais fréquence (−10/−15/−25 %) **plus** le
  crédit produits BIENVENUE12 ensemble. Le plus gros gagne; égalité =
  formule existante (fréquence/crédit). Le client ne paie jamais plus
  parce qu'une promo semaine existe.
- `startAt` dans le schéma quote; le booking envoie `startAt` et re-cote
  au changement de jour/heure. À la réservation, si le jour du hold ne
  correspond plus au jour coté (total différent), `409
  QUOTE_REPRICE_REQUIRED` — jamais un autre montant en silence.
- Totaux Basic 3 h, produits client, taxes incluses : dimanche
  **148,90 $**, lundi **129,92 $** (88,00 + 25,00 = 113,00; TPS 5,65 +
  TVQ 11,27), mercredi **136,25 $**.
- Affichage FR/EN/ES dans le hero bleu et à l'étape date/heure, avec
  « Réservez en ligne dès maintenant votre service — aucune carte de
  crédit nécessaire. » Aucune mention de frais de transport dans la copie.

## Confirmation client + alerte proprio

- `BOOKING_CONFIRMED` courriel + texto au client à la réservation
  (`notifyCustomerBookingConfirmed`, dédupe par réservation/canal,
  locale du compte sinon FR). Fournisseur non configuré = ligne
  SUPPRESSED, jamais un faux envoi.
- Alerte proprio déjà codée (`notifyOwnerNewBooking`) : courriel
  `OWNER_NOTIFY_EMAIL` ou défaut r2nette.ca@gmail.com, texto seulement si
  `OWNER_NOTIFY_SMS` est défini. Fournisseurs : `EMAIL_API_URL`,
  `EMAIL_API_KEY`, `EMAIL_FROM`, `TWILIO_ACCOUNT_SID`,
  `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_NUMBER`. Présence en production à
  prouver par la réservation TEST; aucun secret posé par cet agent.

## 2 h fermé

- `svc_basic_2x2` et `svc_deep_2x2` : `publiclyBookable: false` (absents
  de `GET /api/v1/services`, quote et disponibilité refusés). Prix
  historiques conservés dans le catalogue.

## Layout mobile — réordonnancement seulement, rien enlevé

Ordre exact de Matt : 1) menu en haut (logo + EN|FR|ES + hamburger);
2) hero bleu (Réserver mon ménage + Appeler + promo semaine + Offre
nouveau client 13,80 $ dans le bleu); 3) directement sous le bleu
« Quel type de ménage? » (ménage de base / grand ménage, durée 3 h
110,00 $ / 4 h 260,00 $ par visite, prix exacts inchangés); 4) « Un
ménage professionnel en trois étapes simples »; 5) le reste existant
(commercial, avis, pied de page…).

Inventaire : 5 sections avant, 5 après; 0 ligne enlevée dans
`web/index.html` (24 ajoutées : promo semaine + CSS). Bulle
« Besoin d'aide? » réduite sur mobile et onglet témoins plus petit au
bas, pour ne plus couvrir contenu ni CTA.

## Preuve locale (avant PR)

- `tsc --noEmit` vert; build + build:single verts; bundle 296 Ko.
- Suite complète sur PostgreSQL local : **1070/1070 tests, 50 fichiers**,
  invariants **34/34**. CI GitHub (PostgreSQL 16) fait foi avant fusion.
- Suite : PR → CI exacte verte → fusion → déploiement unique (Actions
  main → image SHA → Contabo) → preuve live (healthz, promo FR/EN/ES,
  quotes dimanche/lundi/mercredi, 2 h absent) → réservation TEST
  dimanche pay-later 0 $, annulée immédiatement, courriels/texto prouvés
  ou noms d'env manquants rapportés. Rollback : image `bd69d05c`.

— Taktak, 2026-12-27
