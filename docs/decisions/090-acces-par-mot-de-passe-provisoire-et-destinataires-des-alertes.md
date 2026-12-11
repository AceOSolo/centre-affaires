# ADR 090 — Comptes sans mot de passe, mot de passe provisoire de l'équipe, destinataires des alertes

**Date** : 2026-11-27
**Statut** : accepté — recette du 27/11, lot 4 (`docs/recette/2026-11-27.md`).
Amende l'ADR 068 (comptes par invitation) et l'ADR 038 (messages au centre).
Migration `0029_destinataires_alertes_mot_de_passe_provisoire`.
**Amendé par l'ADR 107** (recette du 11/12) : sans exploitant, la direction
reçoit les alertes avant l'adresse du centre ; les cochés tous retirés font
reprendre le défaut ; un bandeau dit quand une demande n'a été annoncée à
personne.

## Contexte

Notes de recette : « lien magique : le compte n'a pas de mot de passe, le client
ne sait plus se connecter, il n'apparaît pas dans la liste des comptes » ;
« ajouter un admin : pouvoir lui fixer un mot de passe » ; « l'admin est
prévenu par courriel d'une demande à valider ; choisir quels admins reçoivent
quelles demandes ».

Ce qui existait déjà (ADR 068) : l'accusé de réception d'une demande porte un
bouton « Choisir mon mot de passe » ; la page de connexion propose « Mot de
passe oublié ». Il n'y a pas de lien magique de connexion : le « lien magique »
est ce lien d'invitation.

**Cause trouvée** : une personne à qui l'équipe a ouvert l'accès d'une
entreprise (fiche client > accès, ou « Inviter un client ») est inscrite par son
adresse ; son compte ne naît qu'à l'ouverture de l'invitation. Tant qu'elle ne
l'a pas ouverte, elle n'a **aucun compte** :

- une demande sur le site lui répondait « vous avez déjà un compte,
  connectez-vous », sans lien — or elle n'a pas de mot de passe ;
- « Mot de passe oublié » ne lui envoyait rien : Better Auth ne prépare de lien
  que pour un compte existant ;
- elle n'apparaissait pas dans « Comptes », qui liste les comptes.

## Décision

1. **Demande du site** (`modules/comptes/demandes-site.ts`) : une adresse qui a
   un accès **en cours** à une entreprise, sans mot de passe, reçoit le lien
   « Choisir mon mot de passe » ; le compte est créé, paraît dans « Comptes », et
   la personne entre dans l'espace de son entreprise (retrouvée par l'adresse,
   pas de fiche neuve). Un accès retiré, l'équipe, un compte suspendu ou déjà
   doté d'un mot de passe : l'accusé seul, comme avant.
2. **Mot de passe oublié** (`lib/auth/compte-invite.ts`, crochet de
   `/request-password-reset`) : une adresse sans compte mais avec un accès en
   cours dans le centre (entreprise ou équipe) reçoit un compte sans mot de
   passe, puis le lien. La réponse reste identique pour une adresse inconnue.
3. **« Comptes »** dit « Mot de passe pas encore choisi » pour un compte né
   d'une invitation ou d'une demande et jamais activé.
4. **Équipe : mot de passe provisoire** (`lib/auth/mot-de-passe-provisoire.ts`).
   À l'ajout d'un membre, deux façons : le lien d'invitation (inchangé) ou un
   mot de passe provisoire saisi par l'admin. Aucun courriel ne part dans ce
   cas ; le mot de passe n'est rendu dans aucune réponse ni écrit dans aucun
   journal, seule son empreinte est gardée. Colonne
   `auth_users.password_change_required` (champ additionnel de Better Auth, lu
   avec la session) : tant qu'elle est vraie, `requireStaff` mène à
   `/auth/mot-de-passe-provisoire`, où la personne choisit le sien (différent du
   provisoire) ; ses autres sessions sont fermées. L'adresse est tenue pour
   confirmée : l'équipe l'inscrit et remet le mot de passe en main propre. Une
   adresse qui a déjà un mot de passe (cliente du centre) est refusée : elle
   garde le sien, on l'invite par lien.
5. **Destinataires des alertes** (`modules/notifications/alertes.ts`, table
   `request_alert_recipients`, Réglages > Tous les services > « Alertes des
   demandes », droit `equipe.gerer`). Un type de demande par produit de
   `produits.ts`, plus « Autres demandes » ; pour chacun, les membres cochés.
   `destinatairesAlerte(tenantId, typeDemande)` est la fonction commune ; le
   lot 5 s'en sert pour « pièces reçues ». Branchés : demande de réservation
   (le produit de la ressource), de domiciliation et de courrier
   (« Domiciliation »), offre demandée (« Autres demandes »). Le courriel de la
   réservation mène désormais à la demande elle-même
   (`/demandes?produit=…#demande-…`).
6. **Moteur** (`moteur.ts`) : un message « au centre » part aux adresses que le
   déclencheur donne ; sans adresse, à l'adresse du centre, comme avant.

## Choix par défaut, à confirmer en recette

- Sans réglage pour un type, **tous les exploitants** le reçoivent (pas la
  direction ni l'accueil). Un membre retiré ne reçoit plus rien.
- L'adresse générale du centre **ne reçoit plus** ces quatre alertes dès qu'il
  y a quelqu'un à prévenir ; elle reste le recours quand personne ne l'est
  (aucun exploitant, ou les seuls cochés retirés depuis).
- Une fois le réglage enregistré, chaque type est figé sur ses cases : un
  exploitant ajouté ensuite ne reçoit rien tant qu'on ne l'a pas coché. L'écran
  refuse un type sans personne.
- Les autres messages au centre (état des lieux signé, pièce déposée,
  réservation modifiée ou annulée par le client) partent toujours à l'adresse du
  centre ; le lot 5 branche « pièce déposée ».

## Conséquences

- Aucune décision de `CLAUDE.md` n'est contredite. La table porte `tenant_id`
  (triggers `CA014` générés) ; pas de code d'erreur ni de fichier de règles
  nécessaire (`CA032` et `76-destinataires-alertes.sql` restent libres).
- Le journal de drizzle-kit était abîmé (0026 à 0028 écrites à la main, sans
  instantané ; une entrée « 0017_envoi_devis_crm » en fin) : `generate`
  produisait un « 0018 » et écrasait un instantané. La migration de ce lot est
  numérotée 0029, avec l'instantané complet du schéma et une entrée d'index 29 :
  la génération suivante repart proprement de 0030.
- Tests : `alertes.test.ts`, `alertes.db.test.ts`,
  `mot-de-passe-provisoire.db.test.ts`, `demandes-site.db.test.ts`,
  `mot-de-passe-oublie.db.test.ts`.
