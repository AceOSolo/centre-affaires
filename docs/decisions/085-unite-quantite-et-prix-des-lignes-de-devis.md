# ADR 085 — Seuils d'unité, quantité de service et prix repris de Dolibarr

**Date** : 2026-11-27
**Statut** : accepté — amende l'ADR 023 (unité la moins chère) et l'ADR 073
(prix toujours celui du site).

## Contexte

Demande de l'exploitant : chaque salle, véhicule ou appareil porte un produit
Dolibarr différent à l'heure, à la demi-journée, à la journée (et à la
semaine) ; la durée demandée doit désigner le bon ; la quantité de la ligne doit
pouvoir être multipliée ; sans prix dans la grille du site, le prix vient du CRM.

## Décision

1. **Seuils** (Réglages, règles tarifaires ; `tenants.half_day_from_minutes`,
   `day_from_minutes`, les deux ou aucun). Sur un créneau d'un jour : heure sous
   le premier, une demi-journée à partir du premier, une journée à partir du
   second, **même si une autre unité coûte moins**. Sans seuils, l'ADR 023
   s'applique. Une formule choisie (ADR 076) et les périodes de plusieurs jours
   (ADR 061) ne changent pas. Unité imposée sans prix dans la grille et sans
   produit réglé : le moins cher.
2. **Quantité de service** : à côté de chaque identifiant de produit, un entier
   (1 sans réglage) qui multiplie la quantité de la ligne de devis.
3. **Prix** : la grille du site ; à défaut, le prix de vente et la TVA du produit
   Dolibarr de l'unité (`GET /products/{id}`). Le devis resté sans ligne est
   chiffré et validé au moment de l'envoi (ADR 073), pour un créneau à venir.

## Conséquences

- Le multiplicateur porte sur la ligne du devis, **pas sur le prix figé de la
  réservation** : avec une quantité autre que 1, le montant annoncé au demandeur
  et celui du devis diffèrent. À valider.
- Le prix de Dolibarr n'est repris que si le site pousse ses devis (ADR 073) et
  que le devis n'a aucune ligne : une option de matériel sans prix, à côté d'une
  salle chiffrée, n'est pas ajoutée. Le demandeur n'a vu aucun montant.
