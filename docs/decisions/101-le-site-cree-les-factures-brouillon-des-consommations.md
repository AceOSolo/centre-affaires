# ADR 101 — Le site crée les factures brouillon des consommations dans Dolibarr

**Date** : 2026-12-01
**Statut** : accepté — lot 7 de la recette du 01/12 (`docs/recette/2026-12-01.md`) ;
amende l'ADR 066 (« des données transmises, jamais des factures ») et l'ADR 093
§ 3 (« le site n'envoie rien de lui-même ») ; `CLAUDE.md` (Facturation) mis à
jour. Le mode d'avant reste le mode par défaut. Les choix marqués « à confirmer
en recette » attendent le responsable.

## Contexte

Note de recette : « Facturation mensuelle : cumul, traitement le X du mois, lien
avec le CRM : fonctionne ? ». Côté site, c'est prêt (ADR 066, ADR 093) : les
consommations (actes du courrier, affranchissement, pages en plus, réservations
sans devis) deviennent prêtes au bon moment. Mais le module Dolibarr qui devait
venir les chercher (`GET /api/dolibarr/consommations`) **n'a jamais été écrit** :
rien n'entre dans Dolibarr, rien n'est facturé.

Choix du responsable (01/12) : **le site pousse lui-même**, en facture
brouillon, comme il le fait déjà pour les devis (ADR 073).

**Contradiction avec `CLAUDE.md` et l'ADR 066** : le site crée une facture dans
Dolibarr. Elle reste **brouillon** : le site ne la valide jamais, ne lui donne pas
de numéro définitif, n'envoie rien au client. Le numéro, la validation, l'envoi,
les règlements, les relances et l'export comptable restent dans Dolibarr, à
l'équipe (ADR 046). Les écrans, droits et tâches de facturation du site restent
en sommeil (`/api/maintenance/facturation` reste arrêtée).

## Décision

### 1. Un choix par centre, coupé par défaut

Colonne `crm_connections.push_invoices` (faux par défaut), case « Le site crée les
factures brouillon dans le CRM » sous Réglages > Connexion au CRM, droit
`crm.gerer`. Elle exige l'adresse et la clé du CRM, et le flux « Consommations
facturables » ouvert (avec sa date de départ, ADR 066). Coupée : rien ne change,
le CRM peut venir chercher.

### 2. Regroupement

- **Au mois** (par défaut) : le jour d'envoi réglé (ADR 093,
  `monthlyMailCutoff`), une facture brouillon **par client et par mois**, une ligne
  par consommation du mois clos, **toutes consommations confondues** (courrier et
  réservations sans devis). Une réservation terminée en cours de mois attend
  donc le jour d'envoi, comme le courrier.
- **Au pli** (courrier d'un client au pli) : une facture brouillon **par
  consommation**, au passage suivant. Une réservation n'est jamais « au pli ».
- Le mois est celui de la prestation, dans le fuseau du centre (décision 4).

### 3. Sans doublon

- La facture porte une référence client stable : `CONSO-<client>-AAAA-MM`
  (`<client>` : 8 caractères de l'identifiant du client), `-P<consommation>` au
  pli.
- La référence est **posée sur les consommations avant l'appel** (colonne
  `crm_consumptions.crm_batch`, migration `0037`). Un passage cherche d'abord la
  facture de cette référence dans Dolibarr : trouvée (envoi interrompu après la
  création), il ne recrée rien et marque ses consommations.
- Une consommation qui arrive après la première facture de son mois (frais
  d'affranchissement relevés tard, réservation à cheval sur la fin du mois) en
  fait une seconde, `-2`, `-3`… : la première a pu être validée entre-temps.
- Chaque consommation reprise passe « transmise » avec l'identifiant et la
  référence de la facture — même effet que
  `POST /api/dolibarr/consommations/{id}/transmis`. Une consommation annulée entre
  la référence posée et l'envoi ne passe pas « transmise ».
- La garde de la base (`58-consommations.sql`, `CA019`) ne change pas : la
  référence n'est pas le contenu de la consommation.

### 4. Ce que fait un envoi

1. `GET /invoices?sqlfilters=(t.ref_client:=:'…')` — trouvée : rien de recréé ;
2. **le tiers** : le lien reçu de Dolibarr (`crm_links`), sinon la recherche des
   devis (SIRET, SIREN, adresse), sinon création d'un **client** (`client = 1`,
   pas un prospect : on le facture), avec les champs complémentaires des tiers
   réglés pour les devis ;
3. **les produits** : chaque `productRef` est cherché par sa référence
   (`GET /products/ref/…`) ; son prix est lu seulement si la consommation n'en a
   pas ;
4. `POST /invoices` : `socid`, `type` 0, `date` (jour de l'envoi, fuseau du
   centre), `ref_client`, `note_public` (« Prestations de novembre 2026 », au
   mois), `note_private` (créée par le site, à relire ; lignes sans prix), `lines` ;
5. lecture de la référence (`(PROV…)`), puis les consommations passent
   « transmises ».

**Lignes** : libellé = celui de la consommation ; prix = celui de la
consommation (devis figé d'une réservation), sinon celui du produit Dolibarr,
sinon **0**, compté dans la note privée et au journal ; remise en pourcentage
sur la ligne, remise en montant en ligne négative (comme les devis, ADR 073 § 5) ;
frais d'affranchissement en ligne à part.

Un échec laisse les consommations prêtes, avec leur référence : le passage
suivant reprend la même facture. Dolibarr injoignable : le passage s'arrête.

### 5. Déclenchement

- Après les gestes du courrier qui font une consommation (`after()`) : dépôt
  validé (ouverture, numérisation), réexpédition faite, affranchissement relevé.
- `POST /api/maintenance/factures-dolibarr` (`MAINTENANCE_TOKEN`), chaque jour
  (`infra/serveur/README.md`) : c'est lui qui fait les factures du mois le jour
  d'envoi.
- Chaque passage met d'abord le registre à jour (`syncConsumptions`). Un seul
  passage à la fois par processus ; 50 factures au plus par passage.
- Tout passe par la connexion, l'appel sortant sous garde et le journal des
  échanges existants (flux « Consommations facturables »).

## Choix par défaut, à confirmer en recette

1. **Coupé par défaut** (consigne du lot).
2. **Une facture par client et par mois, toutes consommations confondues**
   (consigne du lot).
3. **Libellé de ligne = celui de la consommation** (consigne du lot).
4. **Ligne sans prix connu à 0 €**, signalée dans la note privée et au journal :
   la facture se crée quand même, l'équipe complète. Autre choix possible :
   refuser la facture tant qu'un prix manque.
5. **TVA à 20 %** quand ni la consommation ni le produit Dolibarr ne la donnent,
   y compris pour les frais d'affranchissement refacturés.
6. **Tiers créé en client** (`client = 1`), avec les champs complémentaires des
   tiers déjà réglés pour les devis.
7. **Date de facture = jour de l'envoi** ; la période est dans `note_public`.

## Alternatives écartées

- **Attendre le module Dolibarr de récupération** : jamais écrit, pas de date.
- **Valider la facture** : numéro définitif consommé sans relecture, irréversible
  (même raison que l'ADR 073 pour les devis au départ).
- **Ajouter des lignes à la facture du mois déjà créée** : elle a pu être validée ;
  et retrouver quelles lignes y sont déjà demanderait de marquer chaque ligne
  dans Dolibarr. Une seconde facture est plus sûre.
- **Clé de doublon calculée du contenu, sans colonne** : une consommation
  arrivée entre l'interruption et la reprise changerait la clé et doublerait la
  facture.

## Conséquences

- **Migration `0037`** : `crm_connections.push_invoices`,
  `crm_consumptions.crm_batch`. Pas de règle nouvelle ; `CA043` réservé, pas
  utilisé.
- **Un seul des deux modes doit tourner** : si le connecteur de récupération
  existe un jour, ne pas cocher la case (ou la décocher).
- **Une consommation annulée après coup** (réservation annulée, pli retiré) suit
  la règle existante : elle passe « annulée » en gardant la référence de la
  facture, servie par `GET /api/dolibarr/consommations?statut=cancelled`. La
  ligne se retire ou l'avoir se fait **dans Dolibarr, par l'équipe** : le site
  ne touche pas à une facture déjà créée.
- L'utilisateur Dolibarr de la clé doit avoir le droit de **créer des factures**
  ; c'est le premier envoi qui le dit, au journal.
- Les champs complémentaires obligatoires d'une facture du Dolibarr du centre,
  s'il y en a, ne sont pas envoyés : un refus s'affiche au journal avec le JSON
  envoyé ; à ajouter s'il le faut.
- **Tests** : `crm/factures-brouillon.test.ts` (regroupement par client et par
  mois, fuseau, jour d'envoi, au pli, rang des références, lignes et prix, tiers
  créé ou repris, reprise sans doublon, client sans tiers refusé), et en base
  `crm/consommations.db.test.ts` (référence posée sur une prête, transmise par
  référence, annulée entre-temps écartée).
