# ADR 106 — Devis prévalidé : l'envoyer à Dolibarr maintenant, ou le remettre au client sans l'attendre

**Date** : 2026-12-11
**Statut** : accepté — recette du 11/12, lot 4. Amende l'ADR 089 § 2 (le devis
ne paraît chez le client qu'une fois repris par Dolibarr) et, pour un temps,
les ADR 043 et 046 (Dolibarr tient les devis). Les deux boutons ont été
confirmés par le responsable en début de lot ; le reste est marqué « à
confirmer en recette ».

## Contexte

Note de recette : « Prévalidé : il paraîtra dans l'espace client… dès que
Dolibarr l'aura repris » — pouvoir forcer à la main.

Ce que fait le code (ADR 073, 089) : un devis prévalidé reste « prêt » tant que
l'envoi du site, ou le connecteur, ne l'a pas mis dans Dolibarr ; il ne paraît
chez le client et le courriel « Votre devis est prêt » ne part qu'à ce moment.
L'envoi repart à la demande suivante ou par la tâche planifiée. Si l'envoi est
coupé, si Dolibarr est en panne ou refuse le devis, l'accueil n'a aucun moyen
de débloquer.

## Décision

### 1. « Envoyer maintenant à Dolibarr »

Sur la fiche d'un devis encore dans la file vers le CRM (« prêt », ou remis
puis clos avant d'y entrer, § 3), avec confirmation. Il relance **tout de
suite, pour ce seul devis**, le chemin de l'ADR 073 (`pushProposalNow`, qui
passe par le même `pushOnce` que l'envoi automatique, ou par `pushApiQuotes`
pour un CRM en ligne, ADR 102) — journal des échanges compris.

- Il part **même si la case « Le site crée les devis dans le CRM » est
  décochée** : c'est un geste de l'accueil, pas un envoi automatique.
- Le **flux « Devis » reste le coupe-circuit** (ADR 073 § 1) : coupé, rien ne
  part, et la fiche le dit. *À confirmer en recette.*
- Réussi : le devis passe « transmis » et, s'il est prévalidé, part au client
  comme aujourd'hui (une fois, § 4).
- Échoué : la phrase de l'erreur, sans le JSON envoyé, s'affiche sous le bouton,
  avec la date. Elle est relue au journal : elle reste après un rechargement.
- **Tracé** : une ligne de plus au journal des échanges, « Devis DV-… : envoi
  forcé par <nom>, réussi / échoué. <raison> ». Le journal n'a pas de colonne
  « membre » : le nom est dans la phrase, comme les autres traces du journal.
- Un seul passage à la fois par processus (comme l'envoi automatique) : si un
  passage tourne, « réessayez dans un instant ».

### 2. « Remettre au client sans attendre Dolibarr »

Proposé en second, **seulement** sur un devis prévalidé, encore « prêt », d'une
entreprise qui a un espace client, et **après un échec** du dernier envoi (lu
au journal) **ou sans connexion utilisable** (connexion absente ou incomplète,
flux « Devis » coupé). Avec confirmation.

Le devis paraît tout de suite dans l'espace client (« Devis envoyé, à
accepter ») et le courriel `proposal_remitted` part, avec les données du site :
le PDF est une vue (`CLAUDE.md`). La fiche dit « Remis au client le …, par …,
pas encore dans Dolibarr ».

Colonnes `proposals.remitted_at` (posée par la base) et
`remitted_by_staff_id` (migration 0039). Le statut ne change pas : le devis
**garde sa place dans la file vers le CRM** et y entre à la prochaine reprise.
Il ne revient plus en brouillon (le client l'a sous les yeux) : il s'annule et
se refait.

Sans espace client (prospect), le bouton n'est pas proposé : le site n'a nulle
part où remettre le devis, seul le CRM peut l'envoyer.

### 3. L'acceptation marche de la même façon

Le client accepte un devis remis comme un devis transmis : même page, même
case, même nom, même confirmation de la réservation. En base, l'état passe
« prêt » → « signé » (au lieu de « transmis » → « signé »), ce que les règles
permettent pour un devis remis seulement.

Accepté avant d'entrer dans le CRM, il **reste dans la file** :
`listProposalsForDolibarr({ withRemittedClosed })` le sert à l'envoi par le
site, qui le crée dans le CRM, pose son identifiant (`markProposalSent` accepte
ce cas), puis la synchronisation de l'issue (ADR 089 § 4) le clôt signé au même
passage.

La route du connecteur (`GET /api/dolibarr/devis`, mode « Dolibarr vient
chercher ») **ne sert pas** un devis déjà signé : son connecteur ne s'y attend
pas (champ `statut`). Dans ce mode, le devis accepté entre dans Dolibarr par
« Envoyer maintenant », qui marche même envoi coupé. *À confirmer en recette.*

### 4. Un seul courriel au client

`remittanceNoticeDue` : le courriel « Votre devis est prêt » part **à la
remise** (devis « prêt » remis), ou **à l'arrivée dans le CRM** d'un devis
prévalidé qui n'avait pas été remis — jamais les deux.

### 5. Ce que la remise change à la source du devis

**La remise sans Dolibarr fait du site, pour un temps, la source du devis vu
par le client** — contraire aux ADR 043 et 046, qui confient les devis à
Dolibarr. Le **numéro définitif reste celui de Dolibarr** ; jusque-là, le
devis porte son numéro de demande du site (`DV-AAAA-NNNN`), qui est aussi sa
`ref_client` dans Dolibarr. Le contenu est celui que Dolibarr recevra : le
devis est figé dès qu'il est validé (`CA016`), le site envoie toujours ses
prix (ADR 073 § 5).

### 6. Règles en base

- `52-devis.sql` (`CA016`) : « prêt » → « signé / refusé » permis pour un devis
  remis ; pas de retour en brouillon une fois remis ; la référence du CRM se
  pose aussi, une fois, sur un devis remis puis clos.
- `53-acceptation-devis.sql` : l'acceptation du client se pose sur un devis
  transmis **ou remis** ; nouvelle règle `CA047` — la remise se pose une fois,
  par l'accueil, sur un devis prévalidé encore « prêt », date de la base.
- Contrainte `proposals_status_dates` : un devis signé ou refusé a sa date de
  transmission **ou** sa date de remise.

### 7. Droits

Les deux gestes sont sous `demandes.traiter`, le droit qui permet déjà de
prévalider.

## Alternatives écartées

- **Un nouvel état « remis »** : tous les écrans, files et règles lisent
  l'état ; une date à côté de « prêt » suffit et garde le devis dans la file.
- **Faire passer le devis « transmis » sans Dolibarr** : la base exige
  l'identifiant du CRM pour cet état ; le mentir casserait la reprise.
- **Ne garder que le premier bouton** : proposé au responsable, qui a retenu
  les deux.

## Conséquences

- Un devis remis puis accepté entre dans le CRM **déjà signé** : le CRM voit la
  proposition créée puis close au même passage.
- La cloche et la page « Devis » de l'espace client comptent les devis remis
  comme à accepter ; la liste de l'accueil les marque « Devis envoyé ».
- Le journal des échanges porte une ligne par envoi forcé, avec le nom de qui
  l'a demandé.

## Tests

`parcours-devis.test.ts` (remise, étape, visibilité, un seul courriel,
conditions du second bouton, acceptation d'un devis remis),
`devis-remise.db.test.ts` (envoi forcé réussi malgré l'envoi coupé ; échoué
avec l'erreur en clair et le devis resté prêt ; flux coupé ; remise puis
reprise par Dolibarr sans second courriel ; remis, accepté, puis créé et clos
signé dans Dolibarr ; `CA047`) — Dolibarr simulé.
