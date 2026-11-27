# ADR 091 — Domiciliation : pièces justificatives et contrat signé en ligne

**Date** : 2026-11-27
**Statut** : accepté — recette du 27/11, lot 5 (`docs/recette/2026-11-27.md`).
Prolonge l'ADR 075 (pièces justificatives), l'ADR 089 (devis accepté par le
client) et l'ADR 090 (destinataires des alertes). Les choix marqués « à
confirmer en recette » sont les choix par défaut du lot.

## Contexte

Notes de recette : la cloche du client doit dire « vos pièces justificatives
sont à déposer » après une demande de domiciliation ; l'admin ne sait pas où
valider les pièces et n'est pas prévenu quand elles arrivent ; après le devis
accepté, le contrat de domiciliation doit être remis, signé en ligne, validé,
et l'espace ouvert seulement alors ; la page du client devient « Pièces
justificatives & contrat ».

Ce qui existait : le dépôt et la vérification des pièces (ADR 075), sur la
fiche du client et sur le devis ; un courriel « pièce déposée » à l'adresse
générale du centre ; aucune trace du contrat de domiciliation dans le parcours
(les contrats du site viennent de l'accueil ou de Dolibarr, ADR 066).

## Décision

### 1. Le parcours, en quatre étapes

| Étape | Qui agit | Ce qui la clôt |
|---|---|---|
| Devis | le client | devis accepté (ADR 089) |
| Pièces justificatives | le client dépose, l'accueil vérifie | toutes les pièces demandées validées |
| Contrat | l'accueil remet, le client signe | signature en ligne |
| Ouverture | l'accueil valide | contrat validé : l'espace courrier s'ouvre |

Calculées par `contrats/domiciliation-regles.ts` (`dossierSteps`), sans état de
plus en base que celui du contrat. Le client lit les quatre étapes en tête de
`/compte/pieces`, avec « Fait », « À faire », « En cours au centre » ou « À
venir » en toutes lettres et une icône (jamais la couleur seule).

### 2. Le contrat remis et signé : `domiciliation_agreements`

Table du module `contrats` (`schema-domiciliation.ts`) : l'entreprise, le devis
accepté, le PDF remis (clé de stockage, version de clé, taille, empreinte
SHA-256), la remise (date, membre), la signature (date posée par la base,
personne de l'espace client, nom écrit, adresse IP, navigateur), la validation
(date posée par la base, membre), le retrait (date, membre, motif). États :
`remitted` → `signed` → `validated` ; `remitted` ou `signed` → `withdrawn`.
Un seul contrat ouvert par entreprise (colonne générée `open_live`, index
unique).

Règles de la base, `36-contrat-domiciliation.sql`, code `CA033` :

- un contrat se remet « à signer », par l'équipe, jamais depuis l'espace client ;
- son PDF, son entreprise, son devis et sa remise ne se remplacent jamais ;
- **seul le client signe**, sous sa portée (`@app_client_ids`), un contrat qui
  attend sa signature ; la base horodate ; une signature ne se réécrit plus ;
- seule l'équipe valide un contrat signé ou retire un contrat pas encore
  validé ; validé et retiré sont finaux ;
- rien ne se supprime (décision 6).

### 3. Signature électronique simple — *à confirmer en recette*

Le choix par défaut du lot : dans le site, sans prestataire. Le client ouvre le
PDF, coche « J'ai lu le contrat de domiciliation et je le signe au nom de la
société », écrit son prénom et son nom. Sont gardés avec le contrat : la date
et l'heure (base), la personne de l'espace client, le nom écrit, l'adresse IP
(lue derrière le relais nginx, `ipDuVisiteur`, réduite au /64 en IPv6) et le
navigateur. Le PDF signé est celui qui a été remis : figé, chiffré (ADR 020)
dans le stockage européen, son empreinte SHA-256 affichée au dossier.

Le site **ne génère pas de PDF** portant la signature : il n'a pas de
bibliothèque PDF et le lot n'en ajoute pas (CLAUDE.md : pas de dépendance sans
justification). La preuve est le PDF figé plus la ligne de signature,
immuable en base. Une signature avancée demanderait un prestataire européen
(Yousign…) : nouvelle dépendance, nouvel ADR, hors de ce lot.

### 4. Le modèle de contrat — *à confirmer en recette*

Réglages > Domiciliation > « Contrat de domiciliation »
(`/reglages/contrat-domiciliation`, droit `centre.configurer`,
`domiciliation_contract_models`) : un PDF déposé par l'admin, en ajout seul —
un nouveau dépôt sert aux remises suivantes, les contrats déjà remis gardent
leur copie. À la remise, l'accueil peut aussi joindre un PDF propre au client
(contrat déjà rempli à son nom) ; sans modèle, il doit le joindre.

### 5. Côté équipe : Domiciliation > « Pièces et contrats »

Nouvelle entrée du rayon Domiciliation, `/pieces-et-contrats` (droit
`pieces.valider`, accueil compris) : les dossiers en cours, ceux qui attendent
l'accueil d'abord (pièces à vérifier, contrat signé). Chaque dossier
(`/pieces-et-contrats/{client}`) réunit les pièces — validées ou refusées une à
une avec motif, l'encart de l'ADR 075 — et le contrat : le remettre, l'ouvrir,
le valider, le retirer.

Règles (`domiciliation-regles.ts`, testées) :

- le contrat se remet **une fois le devis de domiciliation accepté** ;
- il se valide **une fois signé et toutes les pièces demandées validées** —
  *à confirmer en recette*.

### 6. Alertes

- **Pièce déposée** (`client_document_received`) : part désormais aux
  destinataires des alertes « Domiciliation » (`alertAddresses`, ADR 090), et
  mène au dossier, rubrique des pièces.
- Trois messages de plus, modifiables dans Réglages > Courriels :
  `domiciliation_contract_remitted` (au client), `domiciliation_contract_signed`
  (aux destinataires « Domiciliation »), `domiciliation_contract_validated` (au
  client : « Votre domiciliation est ouverte »). Les deux messages au client
  relèvent de la préférence « contrats ».
- **Cloche de l'équipe** : une ligne par entreprise qui a des pièces à
  vérifier, une par contrat signé à valider, qui mène au dossier ; comptées
  dans « Demandes » (section « Pièces et contrats à traiter » du rayon
  Domiciliation), le menu et « Aujourd'hui », comme le veut l'ADR 070.
- **Cloche du client** : deux nouveautés (contrat à signer, domiciliation
  ouverte), et des **rappels** en tête du panneau, comptés dans la pastille,
  tant que la chose n'est pas faite : « Déposez vos pièces justificatives »
  (pièces manquantes ou refusées) et « Signez votre contrat de domiciliation ».
  Un rappel ne se marque pas lu : il part quand c'est fait.

### 7. L'ouverture de l'espace courrier

L'onglet « Courrier » paraît quand un contrat de domiciliation signé en ligne
est validé. Il paraît aussi, comme avant, pour un contrat de domiciliation en
cours (repris de Dolibarr ou saisi par l'accueil) ou du courrier déjà reçu :
les domiciliés d'avant ce parcours ne perdent pas leur courrier. *À confirmer
en recette.*

## Conséquences

- Aucune décision de `CLAUDE.md` n'est contredite. Les deux tables portent
  `tenant_id` (triggers `CA014` générés), les dates en UTC, pas de suppression.
  Le contrat signé n'est pas une facture : rien n'est facturé depuis le site.
- Migration de structure dans un commit à part ; règles dans
  `36-contrat-domiciliation.sql`.
- Le menu passe à 28 entrées (`menu.test.ts`).
- La rubrique de l'espace client s'appelle « Pièces justificatives & contrat ».
- Tests : `domiciliation-regles.test.ts` (remise, validation, signature,
  étapes, rappels), `domiciliation.db.test.ts` (règles de la base).
