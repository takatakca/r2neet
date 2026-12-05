# Facebook Page → demandes de service R2NETTE

FR d’abord, English below.

## Ce que fait le code (livré)

- `GET /api/v1/facebook/webhook` : la poignée de main Meta (jeton de vérification).
- `POST /api/v1/facebook/webhook` : chaque livraison est vérifiée avec la signature `X-Hub-Signature-256` (secret de
  l’application). Une livraison non signée ou falsifiée est refusée (401) et rien n’est enregistré.
- Message Messenger ou bouton (postback) → une demande dans **/admin › Facebook**. Une seule fois par message (Facebook
  renvoie parfois la même livraison). La personne reçoit **une** réponse automatique par jour, en français puis en
  anglais, avec le lien `https://r2nette.ca/book?utm_source=facebook&utm_medium=messenger` (prix fixe, taxes affichées
  avant de confirmer).
- Formulaire Lead Ads → une demande avec nom, courriel, téléphone et réponses, lues par l’API Graph.
- Rien n’est réservé ni facturé depuis Facebook. L’équipe passe la demande à Contactée, Réservée ou Fermée.
- Sans paramètres `FACEBOOK_*`, le webhook répond 503 et la carte « Facebook Page » de /admin › Integrations reste
  NOT CONFIGURED.

## Fiabilité de la réception (revue du 5 décembre 2026)

La demande est conservée en base avant la réponse au webhook. Un worker reprend les demandes non traitées au
démarrage et toutes les 15 secondes. Les identifiants Facebook restent uniques; tous les événements valides d'un lot
sont conservés, dans la limite du corps HTTP de 512 Ko.

La réponse Messenger est réservée dans une transaction PostgreSQL, par Page et par personne, avant l'appel Graph.
Deux instances ne peuvent donc pas réserver deux réponses automatiques dans les mêmes 24 heures. Une demande arrivée
trop tard ne rouvre pas la fenêtre de réponse de Meta. Un horodatage absent, nul ou invalide conserve la demande pour
suivi humain, sans autoriser de réponse automatique. Si l'appel ou son accusé est incertain, aucun renvoi automatique
n'est fait : l'équipe doit vérifier la conversation Facebook avant une intervention manuelle. Un statut réservé
après un arrêt peut correspondre à un envoi non effectué ou accepté dont l'accusé manque; il ne prouve pas une livraison.

Les champs Lead Ads sont relus après une panne, avec au plus trois tentatives et des délais persistants. Un jeton de
réservation empêche un ancien worker de remplacer les champs récupérés par sa relève. Après trois échecs, la demande
reste visible pour revue par l'équipe. Une réponse HTTP 200 sans tableau de champs lisible ne vaut pas lecture réussie.

Source fournisseur : [fenêtre standard de Messenger](https://developers.facebook.com/docs/messenger-platform/send-messages/).
Les tests PostgreSQL et les fournisseurs simulés vérifient la reprise du code; ils ne remplacent pas la connexion de la
Page et la réception d'une vraie demande. La version Graph reste `v21.0`, encore supportée jusqu'au 21 janvier 2027
selon le [calendrier Meta](https://developers.facebook.com/docs/graph-api/changelog/versions/); prévoir sa migration avant cette date.

## Connexion de la Page (une fois)

1. **developers.facebook.com** › votre application R2NETTE (type Entreprise) :
   - Paramètres › De base : URL de politique de confidentialité `https://r2nette.ca/privacy`, URL des instructions de
     suppression des données `https://r2nette.ca/privacy#facebook`. Copier la **clé secrète de l’application**.
   - Ajouter les produits **Messenger** et **Webhooks**.
   - Messenger › Paramètres de l’API : connecter la Page R2NETTE, **générer le jeton d’accès de la Page** (le copier).
2. **GitHub** › `takatakca/r2neet` › Settings › Environments › `production` › secrets :
   `FACEBOOK_APP_SECRET` (clé secrète), `FACEBOOK_PAGE_ACCESS_TOKEN` (jeton de Page), `FACEBOOK_PAGE_ID` (identifiant
   de la Page : Page › À propos › Transparence), `FACEBOOK_VERIFY_TOKEN` (une longue phrase aléatoire de votre choix).
3. GitHub › Actions › **Server setup** › Run workflow (`r2nette.ca`), puis **Deploy** (ou le prochain merge).
4. Meta › Webhooks › objet **Page** : URL de rappel `https://r2nette.ca/api/v1/facebook/webhook`, jeton de vérification
   = `FACEBOOK_VERIFY_TOKEN`. Abonner les champs `messages`, `messaging_postbacks`, `leadgen`.
5. **r2nette.ca/admin › Facebook** › « Abonner la Page à l’application » (compte propriétaire).
6. Pour que le public (et pas seulement les administrateurs de l’app) écrive à la Page : Meta › Examen de l’application,
   demander `pages_messaging` (et `leads_retrieval`, `pages_manage_metadata`, `pages_show_list` pour les formulaires),
   puis passer l’application en mode **Live**.
7. Page Facebook › bouton d’action « Réserver » → `https://r2nette.ca/book?utm_source=facebook&utm_medium=page_button`.

Test de fin : écrire à la Page depuis un compte personnel → la réponse avec le lien arrive → la demande apparaît dans
/admin › Facebook.

## English

The webhook is `https://r2nette.ca/api/v1/facebook/webhook` (fields `messages`, `messaging_postbacks`, `leadgen`).
Signed deliveries only; each Messenger message or lead form becomes one request in /admin › Facebook; one automatic
bilingual reply per person per day with the booking link; nothing is booked or charged from Facebook. The owner sets the
four `FACEBOOK_*` secrets in the GitHub `production` environment, runs Server setup and Deploy, saves the callback URL in
Meta, clicks « Abonner la Page » in /admin, gets `pages_messaging` (and lead permissions) approved, and switches the app
to Live.
