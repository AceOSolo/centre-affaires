# ADR 089 — Parcours devis : prévalidation par l'accueil, acceptation par le client

**Date** : 2026-11-27
**Statut** : accepté — recette du 27/11, lot 3. Amende l'ADR 043 (issue rapportée
par Dolibarr seul), l'ADR 073 § 6 (« l'issue reste le travail du connecteur ») et
s'articule avec l'ADR 086. Les choix marqués « à confirmer en recette » sont les
choix par défaut du lot.

## Contexte

Notes de recette : « Confirmée » est le mauvais nom — c'est le devis qui est
envoyé, le client doit l'accepter ; parcours voulu : demande, prévalidation par
l'admin, devis envoyé, devis accepté par le client, accès au service ; l'espace
client doit montrer ses devis avant l'engagement ; `/devis` : pas de validation
à la main avant l'envoi à Dolibarr, plus d'ajout de ligne manuel.

Ce que faisait le code : « Valider la demande » confirmait la réservation
(« Confirmée ») alors que le devis venait seulement de partir ; le client ne
voyait jamais son devis dans son espace ; l'issue (signé, refusé) n'arrivait que
par `POST /api/dolibarr/devis/{id}/issue`, appelé par le connecteur.

**Point 1 de la recette, déjà réglé par l'ADR 086** (vérifié dans le code, rien
à ajouter) : une demande chiffrée naît « prête » et part vers Dolibarr sans
geste de l'accueil (`validatesOnCreation`), ses lignes (ressource, matériel,
forfait) sont posées seules, et le formulaire « Ajouter une ligne » de `/devis/…`
ne paraît que pour un brouillon — un devis incomplet ou créé par l'accueil.

## Décision

### 1. Les étapes d'une demande

| Étape | Ce qui la fait | Réservation |
|---|---|---|
| Demande reçue | la demande et son devis (dans Dolibarr d'office, ADR 086) | en attente, créneau bloqué |
| Prévalidée | clic de l'accueil, devis pas encore repris par Dolibarr | en attente |
| Devis envoyé | prévalidé **et** dans Dolibarr : visible et envoyé au client | en attente, créneau bloqué |
| Devis accepté | acceptation du client, ou signature dans Dolibarr | **confirmée**, service ouvert |
| Refusée / Annulée | refus de l'accueil ou devis non signé / annulation | annulée, créneau libéré |

Calculées par `parcours-devis.ts` (`requestStage`, `proposalStage`), à partir de
l'état de la réservation et de celui de son devis : pas d'état de plus en base.
« Confirmée » ne reste que pour une réservation sans devis (enregistrée par
l'équipe, confirmation immédiate). Même vocabulaire au back-office (« Demandes »,
`/devis`, fiche réservation), dans l'espace client (accueil, « Réservations »,
nouvelle rubrique « Devis »), dans les courriels et les cloches. Couleurs : les
bleus de marque existants, toujours avec le libellé.

### 2. La prévalidation porte sur la remise du devis (articulation avec l'ADR 086)

L'ADR 086 crée et valide la proposition dans Dolibarr d'office : c'est un
numéro définitif, rien n'est envoyé au client. La prévalidation de l'accueil est
donc ce qui **remet** le devis au client : colonnes
`proposals.prevalidated_at` (posée par la base) et `prevalidated_by_staff_id`.
Le devis ne paraît dans l'espace client, et le courriel « Votre devis est prêt »
(`proposal_remitted`) ne part, qu'une fois prévalidé **et** repris par Dolibarr —
tout de suite si l'accueil prévalide un devis déjà transmis, au passage d'envoi
suivant sinon. Une demande prévalidée quitte la file « Demandes » et la cloche
(elle attend le client) et paraît dans « En attente du client ».

Sur la carte d'une demande : « Prévalider et envoyer le devis » en premier ;
« Confirmer sans attendre le devis » reste en second (accord donné autrement,
par téléphone, sur papier). Sans devis : « Confirmer la réservation ». Le devis
d'une domiciliation (sans réservation) se prévalide depuis « Devis à compléter
ou à prévalider » ou sa fiche ; le contrat qui suit est le lot 5.

### 3. Le client accepte depuis son espace — *à confirmer en recette*

Page « Devis » (`/compte/devis`, et `/compte/devis/{id}`) : montant, validité
(jour de la demande + 90 jours, comme dans Dolibarr), état, lignes et totaux.
Acceptation : case « J'accepte ce devis » + nom et prénom, **horodatée par la
base et journalisée** sur le devis (`outcome_at`, `accepted_by_member_id`,
`accepted_by_name`). Refusée après la validité. Dans la même transaction, la
réservation en attente est confirmée avec son matériel ; l'accueil reçoit
`proposal_accepted`, le client `booking_request_accepted` (texte revu).

L'appartenance au compte est vérifiée en code (lecture sous `inClientSpace`,
filtre `client_id`) ; l'écriture se fait hors portée client, comme l'issue venue
de Dolibarr, parce qu'un client ne peut pas confirmer lui-même une réservation
(`CA015`). La base tient le reste (`CA031`).

Écartées : la page de signature en ligne de Dolibarr (une seule voie, pas les
deux) et un prestataire de signature (dépendance nouvelle).

### 4. L'issue fait le tour, dans les deux sens

À chaque passage de l'envoi des devis (`pushReadyProposals`, après chaque
demande et par `/api/maintenance/devis-dolibarr`), `syncProposalOutcomes` :

- **vers Dolibarr** : un devis accepté (ou refusé) clôt sa proposition par
  `POST /proposals/{id}/close` (`status` 2 signée, 3 non signée), avec en note
  privée qui a accepté et quand ; une proposition brouillon est d'abord validée.
  `outcome_pushed_at` évite de recommencer ; un échec se reprend au passage
  suivant et se lit au journal ;
- **depuis Dolibarr** : une proposition transmise que l'accueil a signée (2, 4)
  ou classée non signée (3) dans Dolibarr donne son issue au devis du site.

L'issue, d'où qu'elle vienne (`recordProposalOutcome`, route `…/issue`
comprise), s'applique à la demande dans la même transaction : signée, la
réservation est confirmée ; refusée, elle est annulée (« Devis refusé. ») et le
créneau libéré. La cascade se fait en code : MySQL interdit à un trigger d'écrire
dans la table qui le déclenche (déjà le cas pour le matériel, ADR 062).

Centre en mode « Dolibarr vient chercher » (envoi coupé, ADR 073 § 1) : rien ne
part ni n'est lu ; le connecteur rapporte l'issue par `…/issue` comme avant.

### 5. Règle en base — `53-acceptation-devis.sql`, `CA031`

Prévalidation par un membre de l'équipe, sur un devis ouvert, une fois, date de
la base ; acceptation du client seulement au passage transmis → signé, sur un
devis prévalidé, avec la personne et un nom non vide, puis figée ; issue passée
à Dolibarr seulement sur un devis signé ou refusé, une fois.

## Conséquences

- Les devis transmis avant cette version ne sont pas prévalidés : ils ne
  paraissent pas dans l'espace client. Ceux d'une domiciliation encore ouverts
  apparaissent dans « Devis à compléter ou à prévalider » : à prévalider ou à
  annuler une fois.
- Le créneau d'un devis envoyé reste bloqué tant que le client n'a pas répondu ;
  pas d'expiration automatique (la validité de 90 jours n'empêche que
  l'acceptation). À voir en recette.
- Deux événements de notification (`proposal_remitted`, `proposal_accepted`),
  modifiables dans Réglages > Courriels ; la cloche client montre « Devis envoyé ».
- L'utilisateur Dolibarr de la clé doit pouvoir clore les propositions.
- Un prospect sans espace client ne peut pas accepter en ligne : il crée son
  espace par le lien de l'accusé de réception (ADR 068), ou l'accueil confirme.
- `QUOTE_VALIDITY_DAYS` passe dans `parcours-devis.ts` (module pur, servi au
  navigateur) ; `devis-dolibarr.ts` le réexporte.

## Tests

`parcours-devis.test.ts` (étapes, visibilité, prévalidation, validité au fuseau
du centre, acceptation), `parcours-devis.db.test.ts` (devis visible une fois
prévalidé, acceptation une fois et par la bonne entreprise, `CA031`, demande
qui quitte la file, confirmée ou libérée par l'issue de Dolibarr),
`dolibarr-api.test.ts` (clôture signée, validation d'un brouillon avant,
proposition déjà close).
