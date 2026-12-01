# ADR 097 — Unités de temps : une ligne par unité, le reste replié

**Date** : 2026-12-01
**Statut** : accepté — amende l'écran de l'ADR 088. Recette du 01/12, lot 3.

## Contexte

Note de recette : la définition des unités est « trop compliquée pour rien ».
L'écran `/tarifs/unites` empilait la règle de passage, un tableau à cinq
colonnes (durée, quand, tarif, phrase) et un formulaire de neuf champs, dont
deux seuils libellés « À l'heure jusqu'à » et « Demi-journée jusqu'à » qui ne
disaient pas vers quelle unité on passait.

## Décision

1. **Une ligne par unité**, dans l'ordre heure, demi-journée, journée, semaine,
   mois : son nom et ses prix de la grille par défaut, sa durée (« Dure
   [4 h] »), puis le passage à la suivante (« Passe à la journée au-delà de
   [4 h] »). Le seuil se saisit sur la ligne de l'unité qu'on quitte. La
   journée, la semaine et le mois ne se règlent pas : leur ligne le dit en une
   phrase.
2. **« Plus d'options »** (replié, ouvert d'office si l'un de ses champs est en
   erreur) : la tolérance et les phrases pour le client.
3. Au-dessus, la règle de passage enregistrée, en toutes lettres (inchangée).
   Le tableau des unités quitte cet écran ; il reste sur `/tarifs`, en lecture.
4. Les colonnes, les valeurs en base et la règle de calcul (`thresholdUnit`,
   `quote()`, simulateur) ne changent pas. Un test vérifie que chaque valeur
   enregistrée a sa place sur une ligne ou sous « Plus d'options ».

## Choix par défaut, à confirmer en recette

- **Aucune règle de calcul ne change** : les deux « au-delà de » se règlent
  toujours ensemble (ADR 085). Remplir seulement « au-delà de 4 h, une
  journée » est refusé avec un message qui dit quoi ajouter (« Indiquez aussi
  quand l'heure passe à la demi-journée, ou videz les deux »). Les laisser
  vides garde l'unité la moins chère de la grille.
