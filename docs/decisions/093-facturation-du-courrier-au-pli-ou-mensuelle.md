# ADR 093 — Facturation du courrier au pli ou mensuelle, factures par mois dans l'espace client

**Date** : 2026-11-27
**Statut** : accepté — lot 7 de la recette du 27/11 (`docs/recette/2026-11-27.md`) ;
complète l'ADR 066 (registre des consommations : quand le courrier est
« prêt ») et l'ADR 081 (page « Dépenses et factures ») ; la facturation du
site reste en sommeil (ADR 046)

## Contexte

Notes de recette :

- « Facturation au pli ou mensuelle, réglable ; frais d'affranchissement
  ajoutés à la facture » ;
- « Facturation mensuelle : cumul, traitement automatique le X du mois, dans
  l'appli ou par le CRM » ;
- « Espace client `/compte/factures` : d'abord le total par mois, le détail au
  clic ».

**Contradiction avec `CLAUDE.md` (Facturation)** : « ne pas rouvrir d'écran ni
de tâche qui facture depuis le site ». Ce lot n'en rouvre aucun : le site ne
fait toujours **aucune facture**. Il règle **quand** il transmet les actes du
courrier à Dolibarr (registre des consommations, ADR 066) ; Dolibarr en fait la
facture et la renvoie (flux « Factures », ADR 081). Faire les factures dans le
site demanderait de revenir sur l'ADR 046 : pas dans ce lot.

Ce qui existait : les actes du courrier (ouverture, pages en plus,
numérisation, réexpédition et son affranchissement relevé, ADR 092) étaient
déjà des consommations, prêtes **au mois clos** (le 1er du mois suivant), que
le connecteur Dolibarr vient lire chaque nuit (`GET /api/dolibarr/consommations`).

## Décision

### 1. Deux modes, réglés par centre et par client

- **Mensuel** : les actes d'un mois sont cumulés et deviennent prêts ensemble
  le **jour d'envoi** (1 à 28) du mois suivant, dans le calendrier du centre.
- **Au pli** : chaque acte est prêt dès qu'il est fait ; une réexpédition, dès
  son affranchissement relevé par l'accueil.

Réglages :

- **Réglages > Domiciliation > « Facturation du courrier »**
  (`/reglages/facturation-courrier`, `centre.configurer`) : le mode par défaut
  et le jour d'envoi. Table `mail_billing_settings`, une ligne au plus par
  centre ; sans ligne, les valeurs par défaut.
- **Fiche client > « Facturation du courrier »** (`clients.gerer`) : « Comme le
  centre », « Au pli » ou « Mensuel ». Table `client_mail_billing` (mode nul :
  celui du centre), remplacée sur place, jamais supprimée.

Deux tables à part plutôt qu'une colonne sur `clients` : rien ne touche la
table des clients (ni ses triggers), et le réglage reste au module courrier.

### 2. La règle tient dans `isReady` (ADR 066)

`consumptionWindow` reçoit le jour d'envoi et le mode de chaque client :

- au mois : l'acte est prêt s'il est d'avant le **début du mois en cours** à
  partir du jour d'envoi, d'avant le début du **mois précédent** avant ce jour
  (`monthlyMailCutoff`, `courrier/facturation-regles.ts`). Le jour 1, c'est
  exactement le « mois clos » d'avant : **rien ne change sans réglage** ;
- au pli : prêt dès fait (jamais dans le futur).

Le reste du registre ne bouge pas : instantané figé, empreinte, annulation et
remplacement quand la source change, une consommation vivante par source,
accusé de réception.

**Le mode part avec l'acte** : il est gardé dans les détails de l'instantané
(`facturation`), et le CRM lit `courrier.facturation` (`pli` ou `mensuel`) et
`courrier.periode` (`AAAA-MM`, mois de l'acte) pour regrouper les actes d'un
mois sur une facture par tiers (`docs/integrations/dolibarr.md`).

### 3. L'envoi : le passage du CRM, pas une tâche du site

Le site **n'envoie rien de lui-même** (ADR 066 § 5 et 6 : le connecteur vient
chercher). « Transmis le X du mois » veut dire : le X, les actes du mois écoulé
deviennent prêts d'un coup, et le passage suivant du connecteur Dolibarr (chaque
nuit) les reprend en un envoi. Au pli, un acte est repris au passage suivant :
**conseillé toutes les heures** quand un client est au pli (réglage côté
Dolibarr, sa tâche planifiée ; rien à poser sur le serveur du site).

Aucune tâche planifiée nouvelle, aucune variable nouvelle. Le lot de
facturation du 1er du mois (`/api/maintenance/facturation`) reste arrêté.

### 4. Espace client : une ligne par mois, le détail au clic

`/compte/factures` (« Dépenses et factures ») s'ouvre sur un tableau **Mois
par mois** (`crm/compte-mois.ts`, `compte-mois.tsx`) :

| Mois | Dépenses estimées HT | Facturé TTC | État | Détail |
|---|---|---|---|---|

- **Dépenses estimées** : celles de l'ADR 081, inchangées (colonne absente si
  le centre ne montre pas les dépenses) ;
- **Facturé** : les factures reçues de Dolibarr **émises ce mois-là**, avoirs
  déduits, annulées écartées, par devise ;
- **État** : celui de la facture la plus pressante (Échue, À payer, Payée,
  Avoir), sinon « En cours » (mois en cours) ou « Pas de facture » ; libellé
  et icône, jamais la couleur seule ;
- **Détail** (`?mois=AAAA-MM#detail`) : les dépenses du mois ligne par ligne
  et les factures du mois (carte, état, PDF, virement), en lecture seule.

En tête, le reste à payer de toutes les factures ; sous le tableau, une phrase
dit comment le courrier de l'entreprise est facturé (« chaque mois : … le 1er
du mois suivant » ou « au pli »), seulement si elle a du courrier.

## Choix par défaut, à confirmer en recette

1. **Mensuel, le 1er du mois, pour tous** (consigne du lot) : sans réglage,
   le comportement d'avant.
2. **Dolibarr fait la facture** à partir des consommations reçues (consigne du
   lot), côté Dolibarr, hors du site.
3. **Au pli, Dolibarr repasse toutes les heures** (sinon : à son prochain
   passage de nuit). « Dès la saisie » = prêt dès la saisie.
4. **Jour d'envoi de 1 à 28** : tous les mois l'ont.
5. **Une facture se range au mois de son émission** : la facture mensuelle de
   novembre, émise début décembre, est sur la ligne de décembre ; une phrase
   sous le tableau le dit. Le flux « Factures » ne porte pas la période
   facturée ; l'ajouter demanderait un champ de plus au format.
6. **Au pli, un pli se corrige jusqu'à la fin de son mois** (`CA017`) : une
   correction des pages après la reprise annule l'acte repris (Dolibarr fait
   l'avoir) et en donne un nouveau, comme pour une réservation déplacée.
7. **Le mode s'applique aux prochains actes** : un acte déjà prêt ou repris
   garde le mode qu'il avait.
8. Le tableau montre les mois de la période des dépenses (12 par défaut) et
   tout mois où une facture a été émise (60 factures au plus).

## Alternatives écartées

- **Le site crée lui-même la facture ou ses lignes dans Dolibarr** (comme les
  devis, ADR 073) : ce serait faire la facture depuis le site, contraire à
  l'ADR 046 et à la consigne du lot.
- **Une tâche planifiée du site le X du mois** : inutile, le connecteur vient
  déjà chercher chaque nuit ; ce qui change, c'est ce qui est prêt.
- **Transmettre au pli sans attendre la fin du mois et sans annulation** : une
  correction de pages se perdrait ; le registre sait déjà annuler et remplacer.
- **Une colonne sur `clients`** : voir § 1.

## Conséquences

- **Migration `0035`** : tables `mail_billing_settings` et
  `client_mail_billing`. Pas de fichier de règles (`68-facturation-courrier.sql`
  réservé, pas utilisé) : la garde du centre (`CA014`) est posée sur toute
  table à `tenant_id`, le jour d'envoi est borné par un `CHECK`. `CA035`
  réservé, pas utilisé.
- **Pour le développeur Dolibarr** : deux champs de plus dans
  `courrier` (`facturation`, `periode`), et la fréquence conseillée au pli
  (`docs/integrations/dolibarr.md`).
- **Tests** : `courrier/facturation-regles.test.ts`, `crm/compte-mois.test.ts`,
  `crm/consommations.test.ts` (au pli, au mois le 5, janvier), et en base
  `crm/consommations.db.test.ts` (« au pli, le courrier du jour part tout de
  suite »).
