-- PharmaSys: dernier contrôle prioritaire par produit dans un même inventaire.
--
-- Règle : dans un inventaire donné, si un produit est contrôlé plusieurs fois
-- (erreur de comptage, recomptage), seul le DERNIER contrôle compte dans les écarts,
-- pertes, surplus et KPI. Les contrôles précédents ne sont pas supprimés : ils sont
-- marqués "remplacés" (remplace_par = id du contrôle qui les remplace) pour garder la trace.
--
-- Exception volontaire : un ancien contrôle dont le stock a DÉJÀ été corrigé
-- (stock_corrige = true) reste actif, car le stock réel a effectivement été modifié.
-- Les contrôles de vente (source = 'VENTE') ne sont jamais concernés.

-- 1) Colonnes de traçabilité
ALTER TABLE public.controles_inventaire
  ADD COLUMN IF NOT EXISTS remplace_par bigint,
  ADD COLUMN IF NOT EXISTS remplace_le timestamptz;

CREATE INDEX IF NOT EXISTS idx_controles_inventaire_actifs
  ON public.controles_inventaire (tenant_id, inventaire_id, produit_id)
  WHERE remplace_par IS NULL;

-- 2) Enregistrement d'un contrôle : le nouveau remplace automatiquement les précédents
CREATE OR REPLACE FUNCTION enregistrer_controle_tournant(
  p_produit_id bigint,
  p_stock_physique numeric,
  p_cause text DEFAULT NULL,
  p_observation text DEFAULT '',
  p_auteur text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant_id uuid;
  v_nom text;
  v_stock numeric;
  v_pua numeric;
  v_ecart numeric;
  v_valeur numeric;
  v_id bigint;
  v_inventaire_id bigint;
  v_remplaces integer := 0;
BEGIN
  v_tenant_id := current_tenant_id();
  IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF p_stock_physique IS NULL OR p_stock_physique < 0 THEN RAISE EXCEPTION 'Stock physique invalide'; END IF;

  SELECT nom, stock, pua INTO v_nom, v_stock, v_pua
  FROM inventaire
  WHERE id = p_produit_id AND tenant_id = v_tenant_id AND actif = true
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;

  v_ecart := p_stock_physique - COALESCE(v_stock,0);
  v_valeur := v_ecart * COALESCE(v_pua,0);

  SELECT id INTO v_inventaire_id
  FROM inventaires
  WHERE tenant_id = v_tenant_id AND statut = 'EN_COURS'
  ORDER BY date_inventaire DESC
  LIMIT 1;
  IF v_inventaire_id IS NULL THEN
    INSERT INTO inventaires(auteur, statut, tenant_id)
    VALUES(COALESCE(NULLIF(p_auteur,''),'Système'), 'EN_COURS', v_tenant_id)
    RETURNING id INTO v_inventaire_id;
  END IF;

  INSERT INTO controles_inventaire(
    inventaire_id, produit_id, produit_nom, stock_systeme, stock_physique,
    ecart, valeur_ecart, statut, cause, observation, stock_corrige, auteur, tenant_id
  ) VALUES (
    v_inventaire_id, p_produit_id, v_nom, v_stock, p_stock_physique,
    v_ecart, v_valeur,
    CASE WHEN v_ecart = 0 THEN 'CONFORME' ELSE 'A_ANALYSER' END,
    p_cause, COALESCE(p_observation,''), false, COALESCE(NULLIF(p_auteur,''),'Système'), v_tenant_id
  ) RETURNING id INTO v_id;

  -- Le dernier contrôle du produit dans cet inventaire remplace les précédents
  -- (sauf ceux dont le stock a déjà été corrigé).
  UPDATE controles_inventaire
  SET remplace_par = v_id, remplace_le = now()
  WHERE tenant_id = v_tenant_id
    AND inventaire_id = v_inventaire_id
    AND produit_id = p_produit_id
    AND id <> v_id
    AND remplace_par IS NULL
    AND stock_corrige = false
    AND COALESCE(source,'INVENTAIRE') = 'INVENTAIRE';
  GET DIAGNOSTICS v_remplaces = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', true, 'controle_id', v_id, 'inventaire_id', v_inventaire_id,
    'produit_id', p_produit_id, 'stock_systeme', v_stock,
    'stock_physique', p_stock_physique, 'ecart', v_ecart,
    'controles_remplaces', v_remplaces
  );
END;
$$;
GRANT EXECUTE ON FUNCTION enregistrer_controle_tournant(bigint,numeric,text,text,text) TO anon, authenticated;

-- 3) Traitement d'un contrôle : on refuse de corriger le stock à partir d'un contrôle remplacé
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
AS $$
DECLARE
  v_tenant_id uuid;
  c controles_inventaire%ROWTYPE;
  v_stock numeric;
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

  IF c.stock_corrige AND p_corriger_stock THEN
    UPDATE controles_inventaire
      SET cause=p_cause, observation=COALESCE(p_observation,''), statut=COALESCE(p_statut,statut)
      WHERE id=c.id;
    RETURN jsonb_build_object('success',true,'already_corrected',true);
  END IF;

  IF p_corriger_stock THEN
    SELECT stock INTO v_stock FROM inventaire
    WHERE id=c.produit_id AND tenant_id=v_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;

    UPDATE inventaire SET stock=c.stock_physique
    WHERE id=c.produit_id AND tenant_id=v_tenant_id;

    INSERT INTO mouvements_stock(
      date, assistant, produit_id, produit, type, quantite,
      stock_avant, stock_apres, observation, tenant_id
    ) VALUES (
      to_char(now(),'DD/MM/YYYY HH24:MI:SS'), c.auteur, c.produit_id, c.produit_nom,
      'AJUSTEMENT_INVENTAIRE', abs(c.stock_physique-c.stock_systeme),
      v_stock, c.stock_physique, COALESCE(p_observation,'Correction inventaire'), v_tenant_id
    );
  END IF;

  UPDATE controles_inventaire
  SET cause=p_cause,
      observation=COALESCE(p_observation,''),
      statut=COALESCE(p_statut,statut),
      stock_corrige=stock_corrige OR p_corriger_stock
  WHERE id=c.id;

  RETURN jsonb_build_object('success',true,'stock_corrige',p_corriger_stock,'stock_apres',CASE WHEN p_corriger_stock THEN c.stock_physique ELSE v_stock END);
END;
$$;
GRANT EXECUTE ON FUNCTION traiter_controle_tournant(bigint,text,text,text,boolean) TO anon, authenticated;

-- 4) Reprise de l'existant : dans chaque inventaire, on garde le dernier contrôle de chaque produit
WITH dernier AS (
  SELECT DISTINCT ON (tenant_id, inventaire_id, produit_id)
         id, tenant_id, inventaire_id, produit_id
  FROM public.controles_inventaire
  WHERE inventaire_id IS NOT NULL
    AND COALESCE(source,'INVENTAIRE') = 'INVENTAIRE'
  ORDER BY tenant_id, inventaire_id, produit_id, date_controle DESC, id DESC
)
UPDATE public.controles_inventaire c
SET remplace_par = d.id, remplace_le = now()
FROM dernier d
WHERE c.tenant_id = d.tenant_id
  AND c.inventaire_id = d.inventaire_id
  AND c.produit_id = d.produit_id
  AND c.id <> d.id
  AND c.remplace_par IS NULL
  AND c.stock_corrige = false
  AND COALESCE(c.source,'INVENTAIRE') = 'INVENTAIRE';

-- 5) Recalcul des totaux déjà enregistrés dans les inventaires (écarts, pertes, surplus)
UPDATE public.inventaires i
SET nb_ecarts = s.nb_ecarts,
    pertes    = s.pertes,
    surplus   = s.surplus
FROM (
  SELECT inventaire_id,
         count(*) FILTER (WHERE ecart <> 0)                          AS nb_ecarts,
         COALESCE(sum(abs(valeur_ecart)) FILTER (WHERE ecart < 0), 0) AS pertes,
         COALESCE(sum(valeur_ecart)      FILTER (WHERE ecart > 0), 0) AS surplus
  FROM public.controles_inventaire
  WHERE inventaire_id IS NOT NULL AND remplace_par IS NULL
  GROUP BY inventaire_id
) s
WHERE i.id = s.inventaire_id;

-- 6) Vue "derniers contrôles" : UNE seule ligne par produit (le contrôle le plus récent,
-- tous inventaires confondus, anciens inventaires inclus), même si un ancien contrôle
-- a déjà été corrigé. C'est cette vue qui alimente la liste des écarts à analyser.
-- Le filtre "écart <> 0" s'applique APRÈS le choix du dernier contrôle : si le dernier
-- comptage est conforme, le produit disparaît de la liste, quelles que soient les erreurs passées.
-- Les pointages de ventes (source = 'VENTE') restent affichés tels quels.
DROP VIEW IF EXISTS public.controles_inventaire_derniers;
CREATE VIEW public.controles_inventaire_derniers
WITH (security_invoker = true) AS
SELECT d.* FROM (
  SELECT DISTINCT ON (c.tenant_id, c.produit_id) c.*
  FROM public.controles_inventaire c
  WHERE COALESCE(c.source,'INVENTAIRE') <> 'VENTE'
    AND c.remplace_par IS NULL
  ORDER BY c.tenant_id, c.produit_id, c.date_controle DESC, c.id DESC
) d
UNION ALL
SELECT v.* FROM public.controles_inventaire v WHERE v.source = 'VENTE';

GRANT SELECT ON public.controles_inventaire_derniers TO anon, authenticated;
