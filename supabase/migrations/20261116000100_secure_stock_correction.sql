-- PharmaSys: correction de stock sécurisée après un contrôle d'inventaire.
--
-- Problèmes évités :
--  1) Corriger le stock à partir d'un ANCIEN contrôle (inventaire d'hier, déjà clôturé) alors que le produit
--     a été recompté ou corrigé depuis : le stock était écrasé par un vieux chiffre.
--  2) Écraser le stock par le chiffre compté sans tenir compte des ventes/entrées faites entre le comptage
--     et l'analyse : le stock redevenait faux.
--
-- Nouvelle logique :
--  * On ne peut corriger le stock que depuis le DERNIER contrôle du produit, tous inventaires confondus
--    (même si cet ancien inventaire est clôturé).
--  * La correction applique l'ÉCART constaté au stock ACTUEL (stock actuel + écart), et non le chiffre compté.
--    Sans mouvement entre-temps, le résultat est identique au chiffre compté.
--  * Si un ajustement de stock a déjà eu lieu pour ce produit après le comptage, la correction est refusée :
--    il faut refaire un contrôle pour obtenir un écart à jour.
--  * Une correction déjà appliquée n'est jamais appliquée deux fois.

CREATE OR REPLACE FUNCTION traiter_controle_tournant(
  p_controle_id bigint,
  p_cause text,
  p_observation text,
  p_statut text,
  p_corriger_stock boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid;
  c controles_inventaire%ROWTYPE;
  v_stock numeric;
  v_nouveau numeric;
  v_plus_recent bigint;
BEGIN
  v_tenant_id := current_tenant_id();
  IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;

  SELECT * INTO c FROM controles_inventaire
  WHERE id = p_controle_id AND tenant_id = v_tenant_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contrôle introuvable'; END IF;

  IF c.remplace_par IS NOT NULL THEN
    RAISE EXCEPTION 'Ce contrôle a été remplacé par un contrôle plus récent (#%). Analysez le dernier contrôle.', c.remplace_par;
  END IF;

  -- Déjà corrigé : on met seulement à jour la cause, l'observation et le statut (jamais de seconde correction)
  IF c.stock_corrige AND p_corriger_stock THEN
    UPDATE controles_inventaire
      SET cause = p_cause, observation = COALESCE(p_observation,''), statut = COALESCE(p_statut, statut)
      WHERE id = c.id;
    RETURN jsonb_build_object('success', true, 'already_corrected', true);
  END IF;

  IF p_corriger_stock THEN
    -- Sécurité 1 : seul le dernier contrôle du produit (tous inventaires) peut corriger le stock
    IF COALESCE(c.source,'INVENTAIRE') <> 'VENTE' THEN
      SELECT id INTO v_plus_recent
      FROM controles_inventaire
      WHERE tenant_id = v_tenant_id
        AND produit_id = c.produit_id
        AND id > c.id
        AND remplace_par IS NULL
        AND COALESCE(source,'INVENTAIRE') <> 'VENTE'
      ORDER BY id DESC
      LIMIT 1;
      IF v_plus_recent IS NOT NULL THEN
        RAISE EXCEPTION 'Un contrôle plus récent existe pour ce produit (#%). Corrigez le stock à partir de ce dernier contrôle.', v_plus_recent;
      END IF;
    END IF;

    -- Sécurité 2 : le stock a déjà été ajusté après ce comptage
    IF EXISTS (
      SELECT 1 FROM mouvements_stock m
      WHERE m.tenant_id = v_tenant_id
        AND m.produit_id = c.produit_id
        AND m.type IN ('AJUSTEMENT','AJUSTEMENT_INVENTAIRE')
        AND m.created_at > c.date_controle
    ) THEN
      RAISE EXCEPTION 'Le stock de ce produit a déjà été ajusté après ce comptage. Refaites un contrôle pour obtenir un écart à jour.';
    END IF;

    SELECT stock INTO v_stock FROM inventaire
    WHERE id = c.produit_id AND tenant_id = v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;

    -- Sécurité 3 : on applique l'écart au stock actuel (les ventes faites depuis le comptage sont conservées)
    v_nouveau := GREATEST(0, COALESCE(v_stock,0) + COALESCE(c.ecart,0));

    UPDATE inventaire SET stock = v_nouveau
    WHERE id = c.produit_id AND tenant_id = v_tenant_id;

    INSERT INTO mouvements_stock(
      date, assistant, produit_id, produit, type, quantite,
      stock_avant, stock_apres, observation, tenant_id
    ) VALUES (
      to_char(now(),'DD/MM/YYYY HH24:MI:SS'), c.auteur, c.produit_id, c.produit_nom,
      'AJUSTEMENT_INVENTAIRE', abs(v_nouveau - COALESCE(v_stock,0)),
      COALESCE(v_stock,0), v_nouveau,
      COALESCE(NULLIF(p_observation,''),'Correction inventaire')
        || ' [écart appliqué : ' || COALESCE(c.ecart,0) || ' ; compté : ' || COALESCE(c.stock_physique,0) || ']',
      v_tenant_id
    );
  END IF;

  UPDATE controles_inventaire
  SET cause = p_cause,
      observation = COALESCE(p_observation,''),
      statut = COALESCE(p_statut, statut),
      stock_corrige = stock_corrige OR p_corriger_stock
  WHERE id = c.id;

  RETURN jsonb_build_object(
    'success', true,
    'stock_corrige', p_corriger_stock,
    'stock_avant', v_stock,
    'stock_apres', CASE WHEN p_corriger_stock THEN v_nouveau ELSE v_stock END,
    'ecart_applique', CASE WHEN p_corriger_stock THEN c.ecart ELSE 0 END
  );
END;
$$;
GRANT EXECUTE ON FUNCTION traiter_controle_tournant(bigint,text,text,text,boolean) TO anon, authenticated;
