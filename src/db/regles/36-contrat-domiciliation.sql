-- Contrat de domiciliation remis et signé en ligne (recette du 27/11, lot 5,
-- ADR 091) : domiciliation_contract_models, domiciliation_agreements.
-- Code d'erreur : CA033.
--
-- Idempotent : rejoué par le migrateur dès que le fichier change.
--
-- Ce que la base garantit, quelles que soient les erreurs du code :
--
-- - le modèle de contrat est un réglage du back-office : jamais écrit depuis
--   l'espace client, jamais modifié ni supprimé (un nouveau dépôt est une
--   ligne de plus) ;
-- - un contrat se remet « à signer », par l'équipe, jamais depuis l'espace
--   client ; son PDF (clé, empreinte, taille) ne se remplace jamais ;
-- - seul le client signe, pour une entreprise de sa portée, un contrat qui
--   attend sa signature ; la base horodate la signature, qui ne se réécrit
--   plus ;
-- - seule l'équipe valide (un contrat signé) ou retire (un contrat pas encore
--   validé) ; la base horodate l'un et l'autre ; validé et retiré sont finaux ;
-- - un contrat ne se supprime pas (décision 6).
--
-- Le message d'un SIGNAL tient en 128 caractères.

-- ---------------------------------------------------------------------------
-- 1. Modèle de contrat : réglage du back-office, en ajout seul
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS domiciliation_contract_models_before_insert;
--> statement-breakpoint
CREATE TRIGGER domiciliation_contract_models_before_insert
BEFORE INSERT ON domiciliation_contract_models
FOR EACH ROW
BEGIN
  IF @app_client_ids IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 1142,
      MESSAGE_TEXT = 'Le modèle de contrat est un réglage du back-office.';
  END IF;
  SET NEW.created_at = CURRENT_TIMESTAMP(3);
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS domiciliation_contract_models_before_update;
--> statement-breakpoint
CREATE TRIGGER domiciliation_contract_models_before_update
BEFORE UPDATE ON domiciliation_contract_models
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
    'CA033: Un modèle de contrat déposé ne change pas : déposez-en un nouveau.';
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS domiciliation_contract_models_before_delete;
--> statement-breakpoint
CREATE TRIGGER domiciliation_contract_models_before_delete
BEFORE DELETE ON domiciliation_contract_models
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
    'CA033: Un modèle de contrat déposé ne se supprime pas.';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Contrats remis
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS domiciliation_agreements_before_insert;
--> statement-breakpoint
CREATE TRIGGER domiciliation_agreements_before_insert
BEFORE INSERT ON domiciliation_agreements
FOR EACH ROW
BEGIN
  IF @app_client_ids IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 1142,
      MESSAGE_TEXT = 'Le contrat de domiciliation est remis par l''équipe du centre.';
  END IF;
  IF NEW.status <> 'remitted' OR NEW.signed_at IS NOT NULL OR NEW.signed_by_member_id IS NOT NULL
     OR NEW.signer_name IS NOT NULL OR NEW.validated_at IS NOT NULL OR NEW.withdrawn_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
      'CA033: Un contrat se remet à signer : le client le signe, puis l''équipe le valide.';
  END IF;
  SET NEW.remitted_at = CURRENT_TIMESTAMP(3);
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS domiciliation_agreements_before_update;
--> statement-breakpoint
CREATE TRIGGER domiciliation_agreements_before_update
BEFORE UPDATE ON domiciliation_agreements
FOR EACH ROW
BEGIN
  DECLARE v_ids text;
  SET v_ids = @app_client_ids;

  -- Le PDF remis, l'entreprise, le devis et la remise sont figés.
  IF NOT (NEW.id <=> OLD.id AND NEW.tenant_id <=> OLD.tenant_id AND NEW.client_id <=> OLD.client_id
          AND NEW.proposal_id <=> OLD.proposal_id AND NEW.model_id <=> OLD.model_id
          AND NEW.file_name <=> OLD.file_name AND NEW.storage_key <=> OLD.storage_key
          AND NEW.encryption_key_version <=> OLD.encryption_key_version
          AND NEW.byte_size <=> OLD.byte_size AND NEW.sha256 <=> OLD.sha256
          AND NEW.remitted_at <=> OLD.remitted_at AND NEW.remitted_by <=> OLD.remitted_by
          AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
      'CA033: Le contrat remis ne se remplace pas : retirez-le et remettez-en un autre.';
  END IF;

  IF OLD.status IN ('validated', 'withdrawn') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
      'CA033: Ce contrat est validé ou retiré : il ne change plus.';
  END IF;

  -- Une signature ne se réécrit pas.
  IF OLD.signed_at IS NOT NULL AND NOT (NEW.signed_at <=> OLD.signed_at
          AND NEW.signed_by_member_id <=> OLD.signed_by_member_id AND NEW.signer_name <=> OLD.signer_name
          AND NEW.signer_ip <=> OLD.signer_ip AND NEW.signer_user_agent <=> OLD.signer_user_agent) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
      'CA033: Une signature ne se réécrit pas.';
  END IF;

  IF v_ids IS NOT NULL THEN
    -- Espace client : signer, rien d'autre, pour une entreprise de la portée.
    IF NOT FIND_IN_SET(OLD.client_id, v_ids) THEN
      SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 1142,
        MESSAGE_TEXT = 'Écriture refusée : hors de la portée client de ce compte.';
    END IF;
    IF NOT (OLD.status = 'remitted' AND NEW.status = 'signed') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA033: Seul un contrat qui attend votre signature se signe.';
    END IF;
    IF NOT (NEW.validated_by <=> OLD.validated_by AND NEW.withdrawn_by <=> OLD.withdrawn_by
            AND NEW.withdrawal_reason <=> OLD.withdrawal_reason) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA033: L''espace client signe le contrat ; l''équipe le valide.';
    END IF;
    IF NEW.signed_by_member_id IS NULL OR NEW.signer_name IS NULL OR TRIM(NEW.signer_name) = '' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA033: Une signature porte le nom du signataire.';
    END IF;
    SET NEW.signed_at = CURRENT_TIMESTAMP(3);
  ELSE
    -- Équipe : valider un contrat signé, retirer un contrat pas encore validé.
    IF NOT (NEW.status <=> OLD.status) THEN
      IF NEW.status = 'validated' AND OLD.status = 'signed' THEN
        SET NEW.validated_at = CURRENT_TIMESTAMP(3);
      ELSEIF NEW.status = 'withdrawn' THEN
        SET NEW.withdrawn_at = CURRENT_TIMESTAMP(3);
      ELSEIF NEW.status = 'signed' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA033: Seul le client signe son contrat, depuis son espace.';
      ELSE
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
          'CA033: Un contrat se valide une fois signé par le client.';
      END IF;
    ELSEIF NOT (NEW.signed_at <=> OLD.signed_at AND NEW.validated_at <=> OLD.validated_at
                AND NEW.withdrawn_at <=> OLD.withdrawn_at) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
        'CA033: Les dates de signature et de validation sont posées par la base.';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS domiciliation_agreements_before_delete;
--> statement-breakpoint
CREATE TRIGGER domiciliation_agreements_before_delete
BEFORE DELETE ON domiciliation_agreements
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT =
    'CA033: Un contrat de domiciliation ne se supprime pas : il se retire.';
END;
