# ADR 092 — Courrier : demandes au même rang, prise en charge annoncée, adresses toujours enregistrées, mode et preuve de réexpédition

**Date** : 2026-11-27
**Statut** : accepté — recette du 27/11, lot 6 (`docs/recette/2026-11-27.md`).
Amende l'ADR 037 (demandes de courrier), l'ADR 078 (carnet d'adresses,
classement) et l'ADR 079 (écran de traitement). Migration
`0034_reexpedition_mode_preuve`.

## Contexte

Six notes de recette sur le courrier :

1. espace client : « Demander l'ouverture » était un gros bouton plein, la
   numérisation et la réexpédition des volets repliés ou de simples liens ;
2. back-office : « Valider » passait avant « Traiter la demande » ;
3. une adresse de réexpédition saisie n'entrait dans « Mes adresses » que si la
   case « Ajouter à mon carnet » était cochée ;
4. un courrier déjà classé affichait tout le formulaire de classement ;
5. l'accueil notait numéro de suivi et frais, sans preuve de dépôt ;
6. le client ne choisissait pas le mode d'envoi.

## Décision

### Demandes au même rang (espace client)

Sur la fiche d'un pli, les trois demandes — ouverture et numérisation, nouvelle
numérisation, réexpédition — sont trois volets repliés identiques ; le bouton
d'envoi, plein, est à l'intérieur de chacun. Dans le menu « Demander au
centre » de la boîte aux lettres, les trois sont le même bouton à contour.
`MailboxRequest` prend `emphasis` (`outline` par défaut, `primary` dans le
volet de la fiche).

### « Traiter la demande », puis « Prévenir le client de la prise en charge »

Dans la file des demandes, « Traiter la demande » est le bouton principal ;
dessous, en secondaire, « Prévenir le client de la prise en charge » (l'ancien
« Valider »). Sur l'écran de traitement, la section « Prise en charge » passe
après le traitement lui-même. L'action groupée devient « Prévenir les clients
de la prise en charge ».

Le libellé promet un avis : la prise en charge envoie désormais un courriel au
client et une ligne dans sa cloche, nouvel événement `mail_request_started`
(catégorie `mail`, le client peut y renoncer dans ses préférences, texte
modifiable dans les modèles). L'avis ne part que si la demande est encore en
cours. L'état affiché reste « Validée » côté équipe et « En cours de
traitement » côté client.

### Toute adresse de réexpédition dans « Mes adresses »

La case « Ajouter à mon carnet » disparaît : une adresse saisie, ou reprise
d'une demande passée, entre dans le carnet après la demande. Le doublon exact
(à la casse et aux espaces près, `sameForwardAddress`) ne se recrée pas ; un
carnet plein (20 adresses) n'empêche pas la demande. Le formulaire le dit sous
la saisie. Amende l'ADR 078, qui voulait que rien n'entre au carnet sans le
dire : c'est toujours dit, plus demandé.

Les adresses utilisées **avant** ce changement et absentes du carnet restent
proposées sous « Utilisée le … » ; elles entrent au carnet à leur prochain
usage. Pas de reprise en masse.

### Courrier déjà classé

Quand le pli a une catégorie, « Mon classement » se réduit à la catégorie
actuelle (et « Traité » / « À traiter ») et à un volet « Changer » qui ouvre le
formulaire. « Marquer comme non lu » et « Ignorer » restent visibles. Un pli
non classé garde le formulaire ouvert.

### Mode d'envoi choisi par le client

`mail_requests.forward_mode` : `simple` (lettre simple), `registered`
(recommandé sans accusé de réception), `registered_ar` (recommandé avec
accusé de réception). Obligatoire pour une nouvelle réexpédition, parmi les
modes proposés au moment de l'envoi ; figé avec l'adresse (trigger, CA008).
Nul pour les autres natures et pour les réexpéditions antérieures.

Les modes proposés et leur **prix indicatif** se règlent par centre dans
Réglages > Domiciliation > « Réexpédition du courrier »
(`/reglages/reexpedition`, `centre.configurer`), table
`mail_forward_mode_settings` (une ligne par centre et par mode, créée au
premier enregistrement). Au moins un mode reste proposé. Le prix indicatif est
montré au client à côté de chaque mode ; les frais réels restent ceux que
l'accueil relève à l'envoi (`postage_cents`), seuls repris par la facturation.

**Choix par défaut, à confirmer en recette** : sans réglage enregistré, lettre
simple et recommandé avec accusé de réception sont proposés, sans prix
annoncé. Le prix indicatif est à saisir par le centre.

### Preuve d'envoi

L'accueil dépose, en notant la réexpédition ou après, une photo ou un PDF du
bordereau ou de la preuve de dépôt (PDF, JPEG, PNG, 10 Mo, type lu dans les
octets comme une numérisation). Le fichier est chiffré au repos (ADR 020) et
déposé dans le stockage S3 européen sous une clé sans rien de lisible
(`reexpeditions/<centre>/<uuid>`) ; la demande en garde la clé, le type, la
taille et la version de clé (`forward_proof_*`, les quatre ensemble, sur une
réexpédition faite seulement). Un nouveau fichier remplace l'ancien, effacé du
stockage. Comme le suivi, seule l'équipe l'écrit : le trigger le compte avec
les frais.

Le client la voit sur la fiche du pli, dans le suivi de la demande
(`/compte/courrier/preuves/<demande>`) ; l'équipe sur l'écran de traitement
(`/courrier/demandes/<demande>/preuve`). Pas de journal d'accès : c'est un
reçu de La Poste, pas le contenu d'un pli.

## Limites connues

- L'anonymisation d'une entreprise (`90-rgpd.sql`) efface l'adresse des
  demandes mais pas l'objet de la preuve au stockage, qui porte l'adresse du
  destinataire : à ajouter à la purge des fichiers avant d'ouvrir le RGPD
  complet de la réexpédition.
- La facturation du courrier (lot 7) reprend les frais réels, jamais le prix
  indicatif.

## Conséquences

- Migration `0034` : deux colonnes d'énumération, quatre colonnes de preuve,
  leurs contraintes, la table `mail_forward_mode_settings`, la valeur
  `mail_request_started` des événements de notification.
- Règles : `60-courrier.sql` (gardes de `mail_requests`),
  `70-notifications.sql` (destinataire et catégorie du nouvel événement).
- Tests : `reexpedition-regles.test.ts` (modes, prix, choix) ;
  `reexpedition.db.test.ts` (mode figé, preuve réservée à l'équipe et aux
  réexpéditions faites, réglage par centre).
