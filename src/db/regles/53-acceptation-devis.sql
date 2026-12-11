-- Parcours devis (ADR 089) : prévalidation par l'accueil, acceptation par le
-- client, issue passée à Dolibarr. Idempotent : rejoué par le migrateur dès que
-- le fichier change. Complète `52-devis.sql`, qui tient les états.
--
-- Ce que la base tient — SQLSTATE `CA031` :
--
-- - la prévalidation (remise du devis au client) est le fait d'un membre de
--   l'équipe, sur un devis ouvert ; sa date est posée par la base ; elle ne se
--   retire ni ne se refait ;
-- - l'acceptation dans l'espace client (personne connectée et nom écrit) ne se
--   pose qu'au passage « transmis » → « signé », sur un devis prévalidé, puis ne
--   change plus ;
-- - l'issue passée à Dolibarr ne se note que sur un devis signé ou refusé, une
--   fois ; sa date est posée par la base.
--
-- Et, `CA047` (ADR 106) : la remise au client sans attendre le CRM se pose une
-- fois, par l'accueil, sur un devis prévalidé encore « prêt » ; le client
-- peut alors l'accepter avant que le CRM l'ait repris.

DROP TRIGGER IF EXISTS proposals_acceptance_before_update;
--> statement-breakpoint

CREATE TRIGGER proposals_acceptance_before_update
BEFORE UPDATE ON proposals
FOR EACH ROW
BEGIN
  -- L'effacement RGPD (ADR 040) ne touche pas ces colonnes.
  IF COALESCE(@app_anonymization, '') <> 'on' THEN
    -- 1. Prévalidation.
    IF OLD.prevalidated_by_staff_id IS NULL AND NEW.prevalidated_by_staff_id IS NOT NULL THEN
      IF OLD.status NOT IN ('draft', 'ready', 'sent') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA031: Seul un devis ouvert se prévalide : celui-ci est signé, refusé ou annulé.';
      END IF;
      SET NEW.prevalidated_at = CURRENT_TIMESTAMP(3);
    ELSEIF NOT (NEW.prevalidated_by_staff_id <=> OLD.prevalidated_by_staff_id
                AND NEW.prevalidated_at <=> OLD.prevalidated_at) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA031: La prévalidation d''un devis est posée une fois, par l''accueil, puis ne change plus.';
    END IF;

    -- 2. Acceptation dans l'espace client.
    IF NOT (NEW.accepted_by_member_id <=> OLD.accepted_by_member_id
            AND NEW.accepted_by_name <=> OLD.accepted_by_name) THEN
      IF NOT ((OLD.status = 'sent' OR (OLD.status = 'ready' AND OLD.remitted_at IS NOT NULL))
              AND NEW.status = 'accepted'
              AND OLD.accepted_by_member_id IS NULL AND OLD.accepted_by_name IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA031: L''acceptation du client se pose à la signature du devis, puis ne change plus.';
      END IF;
      IF OLD.prevalidated_at IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA031: Un devis que l''accueil n''a pas prévalidé ne s''accepte pas depuis l''espace client.';
      END IF;
      IF NEW.accepted_by_member_id IS NULL OR NEW.accepted_by_name IS NULL
         OR TRIM(NEW.accepted_by_name) = '' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA031: L''acceptation porte la personne connectée et le nom qu''elle a écrit.';
      END IF;
    END IF;

    -- 4. Remise au client sans attendre le CRM (ADR 106, CA047) : par un
    --    membre de l'équipe, sur un devis prévalidé encore « prêt », une fois ;
    --    date de la base.
    IF OLD.remitted_by_staff_id IS NULL AND NEW.remitted_by_staff_id IS NOT NULL THEN
      IF OLD.status <> 'ready' OR NEW.status <> 'ready' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA047: Seul un devis prêt, pas encore dans le CRM, se remet au client sans l''attendre.';
      END IF;
      IF OLD.prevalidated_at IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA047: Prévalidez le devis avant de le remettre au client.';
      END IF;
      SET NEW.remitted_at = CURRENT_TIMESTAMP(3);
    ELSEIF NOT (NEW.remitted_by_staff_id <=> OLD.remitted_by_staff_id
                AND NEW.remitted_at <=> OLD.remitted_at) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA047: La remise d''un devis au client est posée une fois, par l''accueil, puis ne change plus.';
    END IF;

    -- 3. Issue passée à Dolibarr.
    IF OLD.outcome_pushed_at IS NULL AND NEW.outcome_pushed_at IS NOT NULL THEN
      IF NEW.status NOT IN ('accepted', 'refused') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA031: Seule l''issue d''un devis signé ou refusé se passe à Dolibarr.';
      END IF;
      SET NEW.outcome_pushed_at = CURRENT_TIMESTAMP(3);
    ELSEIF NOT (NEW.outcome_pushed_at <=> OLD.outcome_pushed_at) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA031: L''issue passée à Dolibarr se note une fois, puis ne change plus.';
    END IF;
  END IF;
END;
