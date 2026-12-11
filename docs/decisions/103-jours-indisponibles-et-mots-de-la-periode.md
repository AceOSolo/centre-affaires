# ADR 103 — Les jours indisponibles ne se proposent plus ; les mots de la période suivent le produit

**Date** : 2026-12-11
**Statut** : accepté — lot 1 de la recette du 11/12 (`docs/recette/2026-12-11.md`).
Complète l'ADR 095 (choix du jour) et l'ADR 094 (Google Agenda). Pas de
migration, pas de réglage nouveau.
Les choix marqués **à confirmer en recette** ont été tranchés par défaut.

## Contexte

Notes de recette : « le message “pas disponible…” est étrange : griser les
dates non disponibles, voire ne pas les proposer » ; « formulaires véhicule et
matériel : “Arrivée” et “Départ” inversés ; pour le matériel, plutôt début et
fin ».

On choisissait un jour, puis le formulaire répondait « Le véhicule n'est pas
disponible ce jour-là » ou « Plus de créneau libre ce jour-là ». Le
calendrier « Autre date » était celui du navigateur, qui ne sait pas griser un
jour.

## Décision

1. **Les jours fermés ou complets sont lus d'un coup**, côté serveur, sur
   toute la fenêtre des demandes (du premier jour permis à la date limite du
   centre) : une lecture des horaires, des fermetures et des créneaux occupés —
   ceux venus de Google Agenda compris —, pas un appel par jour
   (`loadPublicDaysAction`, `loadPortalUnavailableDays`). La règle
   (`unavailableDays`, `jours-proposes.ts`) est celle du formulaire : un jour
   est libre s'il propose au moins une heure d'arrivée. Sinon il est
   **« complet »** (tout ce qui est ouvert est pris) ou **« fermé »** (pas
   d'ouverture, ou l'ouverture du jour déjà passée, préavis compris). Seuls les
   jours et leur raison sortent, jamais ce qui les occupe.
2. **Les pastilles sautent ces jours** et montrent les six prochains jours
   libres. **Le calendrier « Autre date » devient un calendrier du mois** du
   site (le champ date du navigateur ne sait pas griser) : les jours
   indisponibles y sont grisés **et barrés**, leur raison dite aux lecteurs
   d'écran (« mardi 15 décembre, complet ») et au survol, une ligne
   « Jours barrés : fermés ou complets » sous le mois. Ils restent atteignables
   au clavier (flèches, Page précédente/suivante) mais ne se choisissent pas.
3. **Le jour par défaut** (le premier jour permis), s'il est fermé ou complet,
   cède la place au premier jour libre. Un jour arrivé par une adresse ou
   devenu complet entre-temps garde le message d'avant, en filet de sécurité,
   avec un bouton « Prochain jour libre : mer. 16 déc. ».
4. **La date limite se dit** sous le choix du jour d'arrivée : « Demandes
   jusqu'au 11 mars 2027. » (réglage « Horaires et réservation »,
   `booking_horizon_days`).
5. **Un jeu de mots par produit** (`reservations/mots-periode.ts`, rangé par
   produit de `produits.ts`) :
   - espaces (salles, bureaux) : « Arrivée » / « Départ », inchangé ;
   - véhicule : « Départ » (prise du véhicule) / « Retour » ;
   - matériel : « Début de la location » / « Fin de la location ».
   Ils servent aux titres des groupes, aux noms des champs (résumé des
   erreurs, lecteurs d'écran), aux heures d'ouverture du récapitulatif et aux
   messages d'erreur, sur la page publique, la réservation et la modification
   dans l'espace client. Le formulaire de l'équipe disait déjà « Jour du
   début » / « Jour de fin », juste pour tous les produits : inchangé.

**À confirmer en recette** : les jours sans créneau sont **retirés des
pastilles et grisés dans le calendrier** (les deux idées de la note) ; les
mots ci-dessus.

## Justification

Un jour qu'on ne peut pas réserver n'a rien à faire parmi les choix : le
proposer, puis le refuser, fait faire un aller-retour pour rien. Lire toute la
fenêtre d'un coup coûte trois lectures, quel que soit le nombre de jours, et
le calcul est celui qui propose déjà les heures : les deux ne peuvent pas se
contredire.

## Alternatives écartées

- **Un appel par jour affiché** : 90 jours (365 au plus) d'allers-retours.
- **Garder le champ date du navigateur** : il ne sait ni griser ni barrer un
  jour.
- **Retirer les jours sans les griser dans le calendrier** : un mois troué ne
  se lit plus ; grisé et barré, on voit pourquoi.

## Conséquences

- Le jour de fin garde le même composant, sans jours grisés : ce qu'il peut
  proposer dépend de l'heure d'arrivée choisie, et les messages de fin
  (« Choisissez un retour plus tôt ») restent la règle.
- Le calendrier du mois ne se tape plus au clavier chiffre par chiffre : il se
  parcourt aux flèches, ce qui retire le cas des années « 0002, 0020… » de
  l'ADR 095.
