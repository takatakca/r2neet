# Prix horaire 35 $/45 $ — Matt 2026-12-27 10:53 EST

Ordre Matt : ménage de base 35 $/heure, grand ménage 45 $/heure, 3 heures,
5 $ de rabais sur le 4 heures (total, pas par heure). Avant taxes; les annonces montrent « + taxes »,
le site calcule les taxes exactes avant la confirmation.

## Catalogue (avant taxes)

- Base 1 personne : 3 h = 105 $ · 4 h = 140 − 5 = 135 $
- Grand ménage 1 personne : 3 h = 135 $ · 4 h = 180 − 5 = 175 $
- Options 1 personne 4 h ajoutées : `svc_basic_1x4`, `svc_deep_1x4`
  (le booking affiche une option par durée, la moins d'employés d'abord,
  donc 4 h montre maintenant le prix 1 personne).
- 2 personnes = 2× le prix 1 personne : base 3 h 210 $/4 h 270 $,
  grand 3 h 270 $/4 h 350 $; 2 h fermé au public (base 140 $, grand 180 $).
- Deuxième employé inchangé : +35 $/h base, +45 $/h grand.
- Promos semaine lundi −20 %/mercredi −15 %/dimanche −5 % et fréquence
  −10/−15/−25 % s'appliquent sur ces bases, toujours non cumulables
  (meilleur rabais unique). Crédit produits 12 $ = 13,80 $ taxes incluses
  inchangé.
- Copie FR/EN/ES : prix « par visite + taxes » et note horaire dans le
  booking. Aucune mention de frais de transport dans la copie client.

## Totaux de référence — Basic 3 h, produits client, taxes incluses

- Dimanche −5 % : 105 − 5,25 = 99,75 + 25,00 = 124,75;
  TPS 6,24 + TVQ 12,44 = **143,43 $**
- Lundi −20 % : 105 − 21,00 = 84,00 + 25,00 = 109,00;
  TPS 5,45 + TVQ 10,87 = **125,32 $**
- Mercredi −15 % : 105 − 15,75 = 89,25 + 25,00 = 114,25;
  TPS 5,71 + TVQ 11,40 = **131,36 $**
- Sans promo : 130,00 + TPS 6,50 + TVQ 12,97 = 149,47 $

(Anciens totaux 148,90/129,92/136,25 de la PR #108 remplacés.)

## Preuve locale

- Suite complète PostgreSQL local : 1069/1069 (50 fichiers)
- `tsc --noEmit`, `npm run build`, `npm run build:single` : verts
- Rollback : main 372379b7 (PR #108 déployée, Deploy 52132743793)
- PR #107 HOLD intouchée

Suite : CI exacte verte → fusion → déploiement unique Actions main →
image SHA → Contabo → preuve live (totaux ci-dessus, /services avec
1x4, captures mobiles) + réservation TEST dimanche pay-later 0 $ annulée.

— Taktak, 2026-12-27
