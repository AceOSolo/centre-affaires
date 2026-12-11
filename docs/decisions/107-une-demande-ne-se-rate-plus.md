# ADR 107 — Une demande ne se rate plus : la direction en second recours, un bandeau quand personne n'est prévenu

**Date** : 2026-12-11
**Statut** : accepté — recette du 11/12, lot 5 (`docs/recette/2026-12-11.md`).
Amende l'ADR 090 (destinataires des alertes de demandes). Sans migration.

## Contexte

Note de recette : « une demande reçue mais ratée : personne n'a eu de courriel
ni rien ».

Le chemin d'une demande, rejoué sur une base de test
(`alertes.db.test.ts`, « sans exploitant, la direction… ») : le formulaire
public enregistre la demande, puis, après la réponse (`after()`), le
déclencheur (`notifyBookingRequestSubmitted`, et ses pareils pour la
domiciliation, le courrier, l'offre, les pièces, le devis accepté, le contrat
signé) demande à `alertes.ts` qui prévenir, et le moteur envoie et inscrit
l'issue au journal (« Messages envoyés »). La demande, elle, attend toujours
dans « Demandes » et dans la cloche : elle n'est jamais perdue, seulement
**non annoncée**.

Les cas, avant ce lot :

| Cas | Qui recevait | Trace |
|---|---|---|
| Aucun exploitant (seulement la direction), adresse du centre remplie | l'adresse du centre | ligne « Envoyé » au journal |
| Aucun exploitant, adresse du centre vide | **personne** | ligne « Non envoyé » au journal, nulle part ailleurs |
| Adresse du centre vide, des exploitants | les exploitants | « Envoyé » |
| SMTP non configuré | **personne** | ligne « SMTP non configuré » au journal, nulle part ailleurs |
| Alerte réglée sur un membre retiré depuis | l'adresse du centre, ou **personne** si elle est vide | « Envoyé » ou « Non envoyé » |

Aucun cas ne laisse une demande sans ligne au journal : la trace existe, mais
**seulement dans « Messages envoyés »**, que personne ne consulte sans raison.
Les cas « personne de prévenu » sont donc silencieux en pratique : aucun
exploitant et adresse du centre vide (le cas le plus probable en production,
où la direction est seule au premier démarrage), SMTP non configuré, ou les
seuls cochés retirés avec une adresse du centre vide. La ligne du journal du
jour de la demande ratée dit lequel (question posée au responsable).

## Décision

1. **Destinataires** (`resolveAlertRecipients`, `alertes.ts`) : les membres
   cochés pour le type de demande **s'il en reste d'actifs** ; sinon les
   exploitants ; sinon **la direction** ; sinon personne, et le moteur prend
   l'adresse du centre. Les cochés tous retirés ne mènent plus à l'adresse du
   centre : le défaut reprend.
2. **Bandeau** quand une demande n'a été annoncée à personne :
   `demandeNonAnnoncee()` lit la dernière alerte de demande du journal (les
   sept événements de `requestAlertEvents`). Si elle n'est pas partie (non
   envoyée, SMTP non configuré) ou si toutes ses adresses ont été refusées, le
   bandeau « Une demande n'a pu être annoncée à personne : réglez les
   alertes » s'affiche en tête d'« Aujourd'hui » et en tête du panneau de la
   cloche, avec la raison, un lien vers Réglages > Alertes des demandes (pour
   qui peut régler) et vers « Messages envoyés » filtré sur le jour. Il
   disparaît dès qu'une alerte part de nouveau, puisqu'elle devient la
   dernière. Pas de table ni de colonne : le journal suffit.
3. **Réglages > Alertes des demandes** dit, ligne par ligne, **qui reçoit
   aujourd'hui** (les noms, « par défaut, les exploitants », « par défaut, la
   direction, faute d'exploitant », ou l'adresse du centre), signale un envoi
   non configuré, et porte un bouton « M'envoyer un essai » : l'essai de
   courriel existant (ADR 059), sur le modèle « Demande de réservation ».
4. **Rayons** : un test vérifie que la demande de n'importe quel type de
   ressource est comptée par une ligne « Demandes » du menu (`menu.test.ts`) ;
   la cloche compte la même chose (ADR 070). Rien à corriger de ce côté.

## Choix par défaut, à confirmer en recette

- La direction est le **second recours**, avant l'adresse du centre.
- Le bandeau est visible de **tous les membres qui voient « Aujourd'hui »** et
  la cloche, accueil compris ; l'accueil, qui ne peut pas régler les alertes,
  est invité à prévenir un exploitant ou la direction.
- Un modèle « demande à valider » désactivé par le centre compte comme une
  alerte qui n'a prévenu personne : le bandeau le montre aussi.

## Justification

- La direction est toujours là (au moins un `super_admin` en production) : en
  faire le recours ferme le trou le plus probable sans rien demander au centre.
- Le bandeau lit le journal qui existe déjà : aucun stockage nouveau, et il
  dit vrai dans tous les cas, quelle que soit la cause (adresse, SMTP, refus).

## Alternatives écartées

- **Une colonne « annoncée » sur chaque demande** : sept tables concernées,
  une migration, pour une information que le journal porte déjà.
- **Bloquer l'enregistrement de la demande** quand personne n'est à prévenir :
  le client perdrait sa demande pour un défaut de réglage du centre.

## Conséquences

- `alertes.ts` : `resolveAlertRecipients`, `describeAlertReceivers`,
  `requestAlertEvents`, `announcedToNobody`, `demandeNonAnnoncee` ;
  `cloche.ts` porte les textes du bandeau, partagés avec la cloche du
  navigateur ; `demande-non-annoncee.tsx` est le bandeau d'« Aujourd'hui ».
- La route de la cloche lit une ligne de plus du journal à chaque
  interrogation (index `notification_deliveries_sent_idx`).
- Tests : `alertes.test.ts` (règle, textes), `alertes.db.test.ts` (les cas
  ci-dessus de bout en bout), `menu.test.ts` (rayons).
