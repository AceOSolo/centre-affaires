# ADR 096 — « Véhicule » au lieu de « Camion », ajout de ressource selon le rayon

**Date** : 2026-12-01
**Statut** : accepté — recette du 01/12, lot 2. Amende l'ADR 053 (nom du rayon).
Les choix par défaut marqués « à confirmer en recette » sont à valider par le
responsable produit.

## Contexte

Deux notes de recette :

- le rayon et ses écrans parlent de « Camion », alors que le centre loue des
  véhicules (le type en base est déjà `vehicule`, la clé du produit
  `vehicules`) ;
- « Nouvelle ressource », ouverte depuis le parc des véhicules, propose tous
  les types (salle, bureau…) et revient au parc complet.

## Décision

### 1. Le rayon s'appelle « Véhicule »

Le libellé du produit (`ressources/produits.ts`) devient « Véhicule », **au
singulier comme les autres rayons** (à confirmer en recette). Il nomme le
rayon du menu, son groupe de Réglages, sa ligne de « Demandes » et le réglage
des alertes, qui le lisent tous dans `produits.ts`. Les autres textes suivent :
« Planning des véhicules », formulaire de demande « Véhicule » (au lieu de
« Camion ou utilitaire »), message du permis, descriptions des réglages et
des notifications, doc Dolibarr.

Rien ne change en base : ni le type `vehicule`, ni la clé `vehicules`, ni les
adresses (`?type=vehicule`, `?produit=vehicules`). Un formulaire ou un
courriel dont le centre a modifié le texte garde ce texte.

### 2. « Nouvelle ressource » part du rayon où l'on est

`/ressources/nouvelle` lit `?type=` ou `?produit=` (`creation-contexte.ts`) :

- avec un type connu : les types de son produit, ce type choisi ;
- avec un produit connu : ses types, le premier choisi ;
- un produit d'un seul type (Salles, Domiciliation, Véhicule, Matériel) :
  pas de liste, le type est dit en clair ;
- sans contexte ou avec un contexte inconnu : tous les types, comme avant.

Le parc filtré (`/ressources?type=…`) passe son filtre au bouton « Nouvelle
ressource » et à celui de l'état vide. « Annuler » et le lien de retour
ramènent au parc d'où l'on vient ; après enregistrement, la fiche créée reçoit
ce parc en `?retour=`, que son lien de retour suit.

Le contexte n'est qu'un confort d'écran : le serveur accepte toujours tout
type valide, comme avant.

## Conséquences

- Les liens « Ajouter une ressource » des plannings et des autres écrans
  restent sans contexte (liste complète) : seule la note du parc est traitée.
- Les commentaires du code qui parlent du « camion » n'ont pas tous été
  réécrits ; ils désignent le même type `vehicule`.
