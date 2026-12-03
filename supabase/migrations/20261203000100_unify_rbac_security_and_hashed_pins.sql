-- ============================================================================
-- PharmaSys — Unification RBAC, Durcissement RLS/Sessions & Hachage des PINs
-- Migration 100 % additive et non destructive (aucune perte de données).
-- À exécuter dans Supabase > SQL Editor > New query > Run.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extension pgcrypto (pour le hachage bcrypt des codes secrets agents)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Extension pgcrypto déjà disponible : %', SQLERRM;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Fonctions de session & matrice des rôles unifiée
--    Chaque fonction vérifie que la session n'est pas expirée ET que le compte
--    utilisateur est toujours actif (u.actif = true). Révocation instantanée
--    dès qu'un admin bloque ou supprime un agent.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_session_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN COALESCE(current_setting('request.headers', true)::json->>'x-session-id', '')
         ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (current_setting('request.headers', true)::json->>'x-session-id')::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.tenant_id
  FROM public.sessions AS s
  JOIN public.utilisateurs AS u
    ON u.id = s.user_id AND u.tenant_id = s.tenant_id
  WHERE s.id = public.current_session_id()
    AND s.expires_at > now()
    AND u.actif = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_id()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.user_id
  FROM public.sessions AS s
  JOIN public.utilisateurs AS u
    ON u.id = s.user_id AND u.tenant_id = s.tenant_id
  WHERE s.id = public.current_session_id()
    AND s.expires_at > now()
    AND u.actif = true
  LIMIT 1;
$$;

-- Lit le rôle en direct depuis public.utilisateurs pour refléter immédiatement
-- tout changement de rôle effectué par l'administrateur.
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.role
  FROM public.sessions AS s
  JOIN public.utilisateurs AS u
    ON u.id = s.user_id AND u.tenant_id = s.tenant_id
  WHERE s.id = public.current_session_id()
    AND s.expires_at > now()
    AND u.actif = true
  LIMIT 1;
$$;

-- Administrateur strict : gestion du personnel, réinitialisation historique, suppressions
CREATE OR REPLACE FUNCTION public.is_current_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT lower(COALESCE(public.current_user_role(), '')) IN ('admin', 'administrateur');
$$;

-- Responsable / Gestionnaire : aligné avec rolePeutGerer() côté interface
-- (Finances, Contrôle ventes, Audit, Caisse manuelle, Paramètres, Catégories, Seuils)
CREATE OR REPLACE FUNCTION public.is_current_manager()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT lower(COALESCE(public.current_user_role(), ''))
         IN ('admin', 'administrateur', 'pharmacien', 'responsable');
$$;

-- Utilisateur habilité à écrire (tous sauf 'lecture')
CREATE OR REPLACE FUNCTION public.is_current_writer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT lower(COALESCE(public.current_user_role(), ''))
         IN ('admin', 'administrateur', 'pharmacien', 'responsable', 'assistant', 'caissier');
$$;

GRANT EXECUTE ON FUNCTION public.current_session_id() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_tenant_id() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_id() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_manager() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_writer() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Déconnexion serveur propre : logout_session(p_token)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.logout_session(p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
BEGIN
  IF p_token IS NOT NULL THEN
    DELETE FROM public.sessions WHERE id = p_token;
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION public.logout_session(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.logout_session(uuid) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. Hachage transparent des codes secrets (pgcrypto bcrypt)
--    - Conserve les codes existants : aucun mot de passe perdu pour les agents.
--    - N'hache jamais deux fois un hash commençant par '$2'.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_pharmasys_hash_user_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
      RAISE EXCEPTION 'Code secret obligatoire pour créer un utilisateur';
    END IF;
    IF NEW.code NOT LIKE '$2%' THEN
      NEW.code := crypt(btrim(NEW.code), gen_salt('bf', 10));
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
      NEW.code := OLD.code;
    ELSIF NEW.code IS DISTINCT FROM OLD.code AND NEW.code NOT LIKE '$2%' THEN
      NEW.code := crypt(btrim(NEW.code), gen_salt('bf', 10));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pharmasys_hash_user_code ON public.utilisateurs;
CREATE TRIGGER trg_pharmasys_hash_user_code
  BEFORE INSERT OR UPDATE ON public.utilisateurs
  FOR EACH ROW EXECUTE FUNCTION public.trg_pharmasys_hash_user_code();

-- Conversion douce des codes existants encore en clair vers bcrypt
UPDATE public.utilisateurs
SET code = crypt(btrim(code), gen_salt('bf', 10))
WHERE code IS NOT NULL
  AND btrim(code) <> ''
  AND code NOT LIKE '$2%';

-- Authentification compatible bcrypt (et rétrocompatible si hash absent)
-- Ne renvoie plus le code secret dans le payload JSON de session.
CREATE OR REPLACE FUNCTION public.authenticate_user(p_code text, p_tenant_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
SET timezone = 'Africa/Lubumbashi'
AS $function$
DECLARE
  v_user record;
  v_session_id uuid;
  v_clean_code text := btrim(COALESCE(p_code, ''));
BEGIN
  IF v_clean_code = '' OR p_tenant_id IS NULL THEN
    RETURN json_build_object('success', false, 'message', 'Code incorrect ou compte désactivé');
  END IF;

  SELECT u.id, u.nom, u.role, u.actif, u.tenant_id
    INTO v_user
  FROM public.utilisateurs AS u
  WHERE u.tenant_id = p_tenant_id
    AND u.actif = true
    AND (
      (u.code LIKE '$2%' AND u.code = crypt(v_clean_code, u.code))
      OR (u.code NOT LIKE '$2%' AND u.code = v_clean_code)
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'Code incorrect ou compte désactivé');
  END IF;

  INSERT INTO public.sessions (user_id, tenant_id, role)
  VALUES (v_user.id, v_user.tenant_id, v_user.role)
  RETURNING id INTO v_session_id;

  RETURN json_build_object(
    'success', true,
    'user', json_build_object(
      'id', v_user.id,
      'nom', v_user.nom,
      'role', v_user.role,
      'actif', v_user.actif,
      'tenant_id', v_user.tenant_id
    ),
    'session_token', v_session_id
  );
END;
$function$;

REVOKE ALL PRIVILEGES ON FUNCTION public.authenticate_user(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.authenticate_user(text, uuid) TO anon, authenticated;

-- Gestion sécurisée des utilisateurs (vérifie unicité du PIN malgré le sel aléatoire)
CREATE OR REPLACE FUNCTION public.save_utilisateur(
  p_id bigint DEFAULT NULL,
  p_nom text DEFAULT '',
  p_code text DEFAULT '',
  p_role text DEFAULT 'assistant',
  p_actif boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  v_nom text := btrim(COALESCE(p_nom, ''));
  v_code text := btrim(COALESCE(p_code, ''));
  v_role text := COALESCE(NULLIF(btrim(p_role), ''), 'assistant');
  v_saved_id bigint;
  v_conflict_nom text;
BEGIN
  IF v_tenant_id IS NULL OR NOT public.is_current_admin() THEN
    RAISE EXCEPTION 'Gestion du personnel réservée à l’administrateur';
  END IF;
  IF v_nom = '' THEN
    RAISE EXCEPTION 'Le nom de l’agent est obligatoire';
  END IF;
  IF v_role NOT IN ('admin', 'Administrateur', 'pharmacien', 'responsable', 'caissier', 'assistant', 'lecture') THEN
    RAISE EXCEPTION 'Rôle utilisateur invalide : %', v_role;
  END IF;

  IF p_id IS NULL AND v_code = '' THEN
    RAISE EXCEPTION 'Le code secret est obligatoire pour un nouvel agent';
  END IF;

  IF v_code <> '' THEN
    SELECT u.nom INTO v_conflict_nom
    FROM public.utilisateurs AS u
    WHERE u.tenant_id = v_tenant_id
      AND (p_id IS NULL OR u.id <> p_id)
      AND (
        (u.code LIKE '$2%' AND u.code = crypt(v_code, u.code))
        OR (u.code NOT LIKE '$2%' AND u.code = v_code)
      )
    LIMIT 1;
    IF v_conflict_nom IS NOT NULL THEN
      RAISE EXCEPTION 'Ce code secret est déjà attribué à « % ». Choisissez un code unique.', v_conflict_nom;
    END IF;
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE public.utilisateurs
    SET nom = v_nom,
        role = v_role,
        actif = COALESCE(p_actif, true),
        code = CASE WHEN v_code <> '' THEN v_code ELSE code END
    WHERE id = p_id
      AND tenant_id = v_tenant_id
    RETURNING id INTO v_saved_id;
    IF v_saved_id IS NULL THEN
      RAISE EXCEPTION 'Utilisateur introuvable dans cet espace';
    END IF;
  ELSE
    INSERT INTO public.utilisateurs (nom, code, role, actif, tenant_id)
    VALUES (v_nom, v_code, v_role, COALESCE(p_actif, true), v_tenant_id)
    RETURNING id INTO v_saved_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'id', v_saved_id);
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION public.save_utilisateur(bigint, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_utilisateur(bigint, text, text, text, boolean) TO anon, authenticated;

-- Vérification serveur du code secret courant (remplace la comparaison côté navigateur)
CREATE OR REPLACE FUNCTION public.verify_current_user_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  v_user_id bigint := public.current_user_id();
  v_clean text := btrim(COALESCE(p_code, ''));
  v_ok boolean := false;
BEGIN
  IF v_tenant_id IS NULL OR v_user_id IS NULL OR v_clean = '' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.utilisateurs AS u
    WHERE u.id = v_user_id
      AND u.tenant_id = v_tenant_id
      AND u.actif = true
      AND (
        (u.code LIKE '$2%' AND u.code = crypt(v_clean, u.code))
        OR (u.code NOT LIKE '$2%' AND u.code = v_clean)
      )
  ) INTO v_ok;

  RETURN jsonb_build_object('valid', COALESCE(v_ok, false));
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION public.verify_current_user_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_current_user_code(text) TO anon, authenticated;

-- Réinitialisation historique sécurisée (vérifie le code admin si fourni)
DROP FUNCTION IF EXISTS public.reinitialiser_historique_systeme();
CREATE OR REPLACE FUNCTION public.reinitialiser_historique_systeme(p_admin_code text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  t uuid := public.current_tenant_id();
  v_user_id bigint := public.current_user_id();
  v_clean text := btrim(COALESCE(p_admin_code, ''));
  v_code_ok boolean := false;
BEGIN
  IF t IS NULL OR v_user_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF NOT public.is_current_admin() THEN
    RAISE EXCEPTION 'Autorisation administrateur requise';
  END IF;

  IF v_clean <> '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.utilisateurs u
      WHERE u.id = v_user_id AND u.tenant_id = t AND u.actif = true
        AND (
          (u.code LIKE '$2%' AND u.code = crypt(v_clean, u.code))
          OR (u.code NOT LIKE '$2%' AND u.code = v_clean)
        )
    ) INTO v_code_ok;
    IF NOT v_code_ok THEN
      RAISE EXCEPTION 'Code secret administrateur incorrect';
    END IF;
  END IF;

  -- Préserve intégralement inventaire/stock, utilisateurs, clients et paramètres pharmacie.
  DELETE FROM public.notifications WHERE tenant_id = t;
  DELETE FROM public.operations_sync WHERE tenant_id = t;
  DELETE FROM public.paiements WHERE tenant_id = t;
  DELETE FROM public.mouvements_caisse WHERE tenant_id = t;
  DELETE FROM public.mouvements_stock WHERE tenant_id = t;
  DELETE FROM public.historique_ventes WHERE tenant_id = t;
  DELETE FROM public.ticket_lignes WHERE tenant_id = t;
  DELETE FROM public.tickets WHERE tenant_id = t;

  RETURN jsonb_build_object(
    'success', true,
    'tenant_id', t,
    'message', 'Historique commercial et financier supprimé; médicaments, stock, clients, utilisateurs et paramètres conservés'
  );
END;
$$;

REVOKE ALL PRIVILEGES ON FUNCTION public.reinitialiser_historique_systeme(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reinitialiser_historique_systeme(text) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. Verrouillage RLS complet (table tenants, rôle lecture, rôles gestionnaires)
-- ----------------------------------------------------------------------------

-- Table tenants : plus aucune lecture/modification/suppression publique globale !
-- La création d'espace passe exclusivement par setup_tenant() (SECURITY DEFINER).
DROP POLICY IF EXISTS "tenants_select_all" ON public.tenants;
DROP POLICY IF EXISTS "tenants_insert_all" ON public.tenants;
DROP POLICY IF EXISTS "tenants_update_all" ON public.tenants;
DROP POLICY IF EXISTS "tenants_delete_all" ON public.tenants;
DROP POLICY IF EXISTS "tenants_select_own" ON public.tenants;
CREATE POLICY "tenants_select_own" ON public.tenants
  FOR SELECT TO anon, authenticated
  USING (id = public.current_tenant_id());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tenants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tenants TO anon, authenticated;

-- inventaire : lecture pour tous du tenant, écriture interdite au rôle 'lecture', suppression admin strict
DROP POLICY IF EXISTS "inv_select" ON public.inventaire;
DROP POLICY IF EXISTS "inv_insert" ON public.inventaire;
DROP POLICY IF EXISTS "inv_update" ON public.inventaire;
DROP POLICY IF EXISTS "inv_delete" ON public.inventaire;
CREATE POLICY "inv_select" ON public.inventaire FOR SELECT TO anon, authenticated
  USING (tenant_id = public.current_tenant_id());
CREATE POLICY "inv_insert" ON public.inventaire FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "inv_update" ON public.inventaire FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_writer())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "inv_delete" ON public.inventaire FOR DELETE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_admin());

-- clients : écriture interdite au rôle 'lecture', suppression admin strict
DROP POLICY IF EXISTS "clients_select" ON public.clients;
DROP POLICY IF EXISTS "clients_insert" ON public.clients;
DROP POLICY IF EXISTS "clients_update" ON public.clients;
DROP POLICY IF EXISTS "clients_delete" ON public.clients;
CREATE POLICY "clients_select" ON public.clients FOR SELECT TO anon, authenticated
  USING (tenant_id = public.current_tenant_id());
CREATE POLICY "clients_insert" ON public.clients FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "clients_update" ON public.clients FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_writer())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "clients_delete" ON public.clients FOR DELETE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_admin());

-- tickets, ticket_lignes, historique_ventes, mouvements_stock, inventaires, controles_inventaire
DROP POLICY IF EXISTS "tkt_insert" ON public.tickets;
DROP POLICY IF EXISTS "tkt_update" ON public.tickets;
CREATE POLICY "tkt_insert" ON public.tickets FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "tkt_update" ON public.tickets FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "tl_insert" ON public.ticket_lignes;
DROP POLICY IF EXISTS "tl_update" ON public.ticket_lignes;
CREATE POLICY "tl_insert" ON public.ticket_lignes FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "tl_update" ON public.ticket_lignes FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "hv_insert" ON public.historique_ventes;
DROP POLICY IF EXISTS "hv_update" ON public.historique_ventes;
CREATE POLICY "hv_insert" ON public.historique_ventes FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "hv_update" ON public.historique_ventes FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "ms_insert" ON public.mouvements_stock;
DROP POLICY IF EXISTS "ms_update" ON public.mouvements_stock;
CREATE POLICY "ms_insert" ON public.mouvements_stock FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "ms_update" ON public.mouvements_stock FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "inv_cycle_insert" ON public.inventaires;
DROP POLICY IF EXISTS "inv_cycle_update" ON public.inventaires;
CREATE POLICY "inv_cycle_insert" ON public.inventaires FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "inv_cycle_update" ON public.inventaires FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "ci_insert" ON public.controles_inventaire;
DROP POLICY IF EXISTS "ci_update" ON public.controles_inventaire;
CREATE POLICY "ci_insert" ON public.controles_inventaire FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_writer());
CREATE POLICY "ci_update" ON public.controles_inventaire FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

-- parametres_pharmacie, categories_produits, seuils_stock_categories, notifications, caisse, paiements, audit
DROP POLICY IF EXISTS "pp_insert" ON public.parametres_pharmacie;
DROP POLICY IF EXISTS "pp_update" ON public.parametres_pharmacie;
CREATE POLICY "pp_insert" ON public.parametres_pharmacie FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "pp_update" ON public.parametres_pharmacie FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "categories_produits_insert" ON public.categories_produits;
DROP POLICY IF EXISTS "categories_produits_update" ON public.categories_produits;
DROP POLICY IF EXISTS "categories_produits_delete" ON public.categories_produits;
CREATE POLICY "categories_produits_insert" ON public.categories_produits FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "categories_produits_update" ON public.categories_produits FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "categories_produits_delete" ON public.categories_produits FOR DELETE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "ssc_insert" ON public.seuils_stock_categories;
DROP POLICY IF EXISTS "ssc_update" ON public.seuils_stock_categories;
DROP POLICY IF EXISTS "ssc_delete" ON public.seuils_stock_categories;
CREATE POLICY "ssc_insert" ON public.seuils_stock_categories FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "ssc_update" ON public.seuils_stock_categories FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "ssc_delete" ON public.seuils_stock_categories FOR DELETE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "caisse_insert" ON public.mouvements_caisse;
CREATE POLICY "caisse_insert" ON public.mouvements_caisse FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "paiements_insert" ON public.paiements;
CREATE POLICY "paiements_insert" ON public.paiements FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "reglements_credit_select" ON public.reglements_credit_lignes;
DROP POLICY IF EXISTS "reglements_credit_insert" ON public.reglements_credit_lignes;
CREATE POLICY "reglements_credit_select" ON public.reglements_credit_lignes FOR SELECT TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager());
CREATE POLICY "reglements_credit_insert" ON public.reglements_credit_lignes FOR INSERT TO anon, authenticated
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "audit_pharmasys_admin_read" ON public.journal_audit_pharmasys;
CREATE POLICY "audit_pharmasys_admin_read" ON public.journal_audit_pharmasys FOR SELECT TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager());

DROP POLICY IF EXISTS "notifications_update" ON public.notifications;
CREATE POLICY "notifications_update" ON public.notifications FOR UPDATE TO anon, authenticated
  USING (tenant_id = public.current_tenant_id() AND public.is_current_manager())
  WITH CHECK (tenant_id = public.current_tenant_id() AND public.is_current_manager());

-- ----------------------------------------------------------------------------
-- 6. Harmonisation des RPC & Triggers métier (timezone = Africa/Lubumbashi)
-- ----------------------------------------------------------------------------

-- A) Triggers d'annulation : gestionnaires tout ticket ; assistant & caissier leurs propres tickets
CREATE OR REPLACE FUNCTION public.pharmasys_guard_ticket_cancellation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_role text := lower(COALESCE(public.current_user_role(), ''));
  v_user_id bigint := public.current_user_id();
  v_tenant uuid := public.current_tenant_id();
BEGIN
  IF NEW.statut IS DISTINCT FROM OLD.statut AND upper(COALESCE(NEW.statut, '')) = 'ANNULEE' THEN
    IF v_tenant IS NULL OR NEW.tenant_id <> v_tenant THEN
      RAISE EXCEPTION 'Session invalide ou tenant non autorisé';
    END IF;
    IF v_role NOT IN ('admin', 'administrateur', 'pharmacien', 'responsable')
       AND NOT (v_role IN ('assistant', 'caissier') AND v_user_id IS NOT NULL AND OLD.assistant_id = v_user_id) THEN
      RAISE EXCEPTION 'Annulation refusée : seuls les responsables ou le vendeur propriétaire du ticket peuvent annuler';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.pharmasys_guard_line_cancellation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_role text := lower(COALESCE(public.current_user_role(), ''));
  v_user_id bigint := public.current_user_id();
  v_tenant uuid := public.current_tenant_id();
  v_ticket_assistant bigint;
BEGIN
  IF NEW.statut IS DISTINCT FROM OLD.statut AND upper(COALESCE(NEW.statut, '')) = 'ANNULEE' THEN
    IF v_tenant IS NULL OR NEW.tenant_id <> v_tenant THEN
      RAISE EXCEPTION 'Session invalide ou tenant non autorisé';
    END IF;
    SELECT t.assistant_id INTO v_ticket_assistant
    FROM public.tickets t
    WHERE t.id = OLD.ticket_id AND t.tenant_id = v_tenant;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ticket introuvable pour cette annulation'; END IF;
    IF v_role NOT IN ('admin', 'administrateur', 'pharmacien', 'responsable')
       AND NOT (v_role IN ('assistant', 'caissier') AND v_user_id IS NOT NULL AND v_ticket_assistant = v_user_id) THEN
      RAISE EXCEPTION 'Annulation refusée : seuls les responsables ou le vendeur propriétaire du ticket peuvent annuler un article';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- B) Trigger identité vendeur : protège assistant ET caissier, bloque 'lecture'
CREATE OR REPLACE FUNCTION public.trg_pharmasys_ticket_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_role text := lower(COALESCE(public.current_user_role(), ''));
  v_user_id bigint := public.current_user_id();
  v_nom text;
BEGIN
  IF v_role = 'lecture' THEN
    RAISE EXCEPTION 'Mode consultation seule : création de ticket interdite';
  END IF;
  IF v_role IN ('assistant', 'caissier') THEN
    IF NEW.assistant_id IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'Un vendeur ne peut enregistrer une vente qu''à son propre nom';
    END IF;
    SELECT nom INTO v_nom
    FROM public.utilisateurs
    WHERE id = v_user_id AND tenant_id = public.current_tenant_id() AND actif = true;
    IF v_nom IS NULL OR NEW.assistant IS DISTINCT FROM v_nom THEN
      RAISE EXCEPTION 'Identité du vendeur invalide';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- C) Dépenses assistant/caissier/responsable (bloque 'lecture')
CREATE OR REPLACE FUNCTION public.enregistrer_depense_assistant(
  p_montant numeric,
  p_mode text DEFAULT 'ESPECES',
  p_motif text DEFAULT '',
  p_observation text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  v_user_id bigint := public.current_user_id();
  v_role text := lower(COALESCE(public.current_user_role(), ''));
  v_nom text;
  v_id bigint;
  v_mode text := COALESCE(NULLIF(p_mode, ''), 'ESPECES');
  v_motif text := COALESCE(NULLIF(btrim(p_motif), ''), 'Dépense agent');
BEGIN
  IF v_tenant_id IS NULL OR v_user_id IS NULL THEN
    RAISE EXCEPTION 'Session invalide ou expirée';
  END IF;

  IF v_role NOT IN ('assistant', 'caissier', 'admin', 'administrateur', 'pharmacien', 'responsable') THEN
    RAISE EXCEPTION 'Rôle non autorisé à enregistrer une dépense';
  END IF;

  IF p_montant IS NULL OR p_montant <= 0 THEN
    RAISE EXCEPTION 'Montant de dépense invalide';
  END IF;

  IF v_mode NOT IN ('ESPECES', 'MOBILE_MONEY', 'CARTE') THEN
    RAISE EXCEPTION 'Mode de paiement de dépense invalide';
  END IF;

  SELECT nom INTO v_nom
  FROM public.utilisateurs
  WHERE id = v_user_id AND tenant_id = v_tenant_id AND actif = true;
  IF v_nom IS NULL THEN
    RAISE EXCEPTION 'Utilisateur actif introuvable';
  END IF;

  INSERT INTO public.mouvements_caisse(
    type, montant, mode, motif, assistant, assistant_id, tenant_id,
    nature, reference_id, observation
  ) VALUES (
    'SORTIE', p_montant, v_mode, v_motif, v_nom, v_user_id, v_tenant_id,
    'DEPENSE', NULL, COALESCE(p_observation, '')
  ) RETURNING id INTO v_id;

  UPDATE public.mouvements_caisse
  SET reference_id = 'DEP-' || v_id::text
  WHERE id = v_id;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_id,
    'assistant_id', v_user_id,
    'assistant', v_nom,
    'montant', p_montant,
    'nature', 'DEPENSE'
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.enregistrer_depense_assistant(numeric, text, text, text) TO anon, authenticated;

-- D) Mouvement de caisse manuel : réservé aux gestionnaires (is_current_manager)
CREATE OR REPLACE FUNCTION public.enregistrer_mouvement_caisse(
  p_type text, p_montant numeric, p_mode text, p_motif text, p_assistant text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  t uuid := public.current_tenant_id();
  v_uid bigint := public.current_user_id();
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'Session invalide'; END IF;
  IF NOT public.is_current_manager() THEN
    RAISE EXCEPTION 'Mouvement manuel de caisse réservé aux responsables';
  END IF;
  IF p_type NOT IN ('ENTREE', 'SORTIE') OR p_montant IS NULL OR p_montant <= 0 THEN
    RAISE EXCEPTION 'Mouvement de caisse invalide';
  END IF;
  INSERT INTO public.mouvements_caisse(
    type, montant, mode, motif, assistant, assistant_id, tenant_id, nature, reference_id, observation
  ) VALUES (
    p_type, p_montant, COALESCE(NULLIF(p_mode, ''), 'ESPECES'), COALESCE(p_motif, ''),
    COALESCE(NULLIF(p_assistant, ''), 'Système'), v_uid, t,
    CASE WHEN p_type = 'ENTREE' THEN 'ENTREE_MANUELLE' ELSE 'SORTIE_MANUELLE' END,
    NULL, COALESCE(p_motif, '')
  );
  RETURN jsonb_build_object('success', true);
END;
$$;
GRANT EXECUTE ON FUNCTION public.enregistrer_mouvement_caisse(text, numeric, text, text, text) TO anon, authenticated;

-- E) Finance & Contrôle physique des ventes : is_current_manager() pour pharmacien & responsable
CREATE OR REPLACE FUNCTION public.get_finance_period_summary(
  p_date_debut date,
  p_date_fin date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  v_result jsonb;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF p_date_debut IS NULL OR p_date_fin IS NULL OR p_date_debut > p_date_fin THEN
    RAISE EXCEPTION 'Période financière invalide';
  END IF;
  IF NOT public.is_current_manager() THEN RAISE EXCEPTION 'Accès réservé aux responsables'; END IF;

  WITH sales AS (
    SELECT t.id, t.assistant_id, t.assistant, t.montant_total, t.benefice_total, t.montant_credit, t.date
    FROM public.tickets t
    WHERE t.tenant_id = v_tenant AND t.statut = 'VALIDE'
      AND t.date BETWEEN p_date_debut AND p_date_fin
  ),
  exp AS (
    SELECT mc.id, mc.assistant_id, mc.assistant, mc.montant, mc.motif, mc.created_at
    FROM public.mouvements_caisse mc
    WHERE mc.tenant_id = v_tenant AND mc.type = 'SORTIE' AND mc.nature = 'DEPENSE'
      AND mc.created_at >= p_date_debut::timestamptz
      AND mc.created_at < (p_date_fin + 1)::timestamptz
  ),
  pay AS (
    SELECT COALESCE(SUM(p.montant) FILTER (WHERE p.nature = 'REGLEMENT_CREDIT'), 0) AS reglements
    FROM public.paiements p
    WHERE p.tenant_id = v_tenant
      AND p.created_at >= p_date_debut::timestamptz
      AND p.created_at < (p_date_fin + 1)::timestamptz
  ),
  credit_sales AS (
    SELECT t.client_id, COALESCE(SUM(t.montant_credit), 0) montant
    FROM public.tickets t
    WHERE t.tenant_id = v_tenant AND t.statut = 'VALIDE' AND t.montant_credit > 0 AND t.client_id IS NOT NULL
    GROUP BY t.client_id
  ),
  credit_payments AS (
    SELECT p.client_id, COALESCE(SUM(p.montant), 0) montant
    FROM public.paiements p
    WHERE p.tenant_id = v_tenant AND p.nature = 'REGLEMENT_CREDIT' AND p.montant > 0 AND p.client_id IS NOT NULL
    GROUP BY p.client_id
  ),
  balances AS (
    SELECT c.id AS client_id, c.nom AS client_nom, c.telephone,
      GREATEST(0, COALESCE(cs.montant, 0) - COALESCE(cp.montant, 0)) AS solde
    FROM public.clients c
    LEFT JOIN credit_sales cs ON cs.client_id = c.id
    LEFT JOIN credit_payments cp ON cp.client_id = c.id
    WHERE c.tenant_id = v_tenant AND c.actif = true
  ),
  assistant_sales AS (
    SELECT s.assistant_id, COALESCE(s.assistant, 'Système') assistant, COALESCE(SUM(s.montant_total), 0) ventes, COALESCE(SUM(s.montant_credit), 0) dettes
    FROM sales s GROUP BY s.assistant_id, COALESCE(s.assistant, 'Système')
  ),
  assistant_exp AS (
    SELECT e.assistant_id, COALESCE(e.assistant, 'Système') assistant, COALESCE(SUM(e.montant), 0) depenses
    FROM exp e GROUP BY e.assistant_id, COALESCE(e.assistant, 'Système')
  ),
  assistant_rows AS (
    SELECT COALESCE(a.assistant_id, b.assistant_id) assistant_id, COALESCE(a.assistant, b.assistant, 'Système') assistant,
           COALESCE(a.ventes, 0) ventes, COALESCE(a.dettes, 0) dettes, COALESCE(b.depenses, 0) depenses
    FROM assistant_sales a FULL OUTER JOIN assistant_exp b ON b.assistant_id = a.assistant_id
  ),
  cash AS (
    SELECT COALESCE(SUM(m.montant) FILTER (WHERE m.type = 'ENTREE'), 0) entrees,
           COALESCE(SUM(m.montant) FILTER (WHERE m.type = 'SORTIE'), 0) sorties
    FROM public.mouvements_caisse m
    WHERE m.tenant_id = v_tenant AND m.created_at >= p_date_debut::timestamptz AND m.created_at < (p_date_fin + 1)::timestamptz
  )
  SELECT jsonb_build_object(
    'date_debut', p_date_debut,
    'date_fin', p_date_fin,
    'ventes_totales', COALESCE((SELECT SUM(montant_total) FROM sales), 0),
    'marge_brute', COALESCE((SELECT SUM(benefice_total) FROM sales), 0),
    'dettes_creees', COALESCE((SELECT SUM(montant_credit) FROM sales), 0),
    'depenses', COALESCE((SELECT SUM(montant) FROM exp), 0),
    'tickets', COALESCE((SELECT COUNT(*) FROM sales), 0),
    'reglements_credits', COALESCE((SELECT reglements FROM pay), 0),
    'dette_restante', COALESCE((SELECT SUM(solde) FROM balances), 0),
    'net_encaisse_ajuste', COALESCE((SELECT SUM(montant_total) FROM sales), 0)
      - COALESCE((SELECT SUM(montant_credit) FROM sales), 0)
      - COALESCE((SELECT SUM(montant) FROM exp), 0),
    'caisse_entrees', COALESCE((SELECT entrees FROM cash), 0),
    'caisse_sorties', COALESCE((SELECT sorties FROM cash), 0),
    'caisse_solde', COALESCE((SELECT entrees - sorties FROM cash), 0),
    'assistants', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'assistant_id', assistant_id, 'assistant', assistant, 'ventes', ventes, 'dettes', dettes, 'depenses', depenses,
        'net', ventes - dettes - depenses) ORDER BY ventes DESC, assistant
      ) FROM assistant_rows), '[]'::jsonb),
    'depenses_detail', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'assistant', assistant, 'montant', montant, 'motif', motif, 'date', to_char(created_at, 'DD/MM/YYYY HH24:MI')
      ) ORDER BY created_at DESC) FROM exp), '[]'::jsonb),
    'credit_clients', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'client_id', b.client_id, 'client_nom', b.client_nom, 'telephone', b.telephone, 'solde', b.solde,
        'assistants', COALESCE((SELECT string_agg(DISTINCT COALESCE(t.assistant, 'Système'), ', ') FROM public.tickets t WHERE t.tenant_id = v_tenant AND t.client_id = b.client_id AND t.statut = 'VALIDE' AND t.montant_credit > 0), '')
      ) ORDER BY b.solde DESC) FROM balances b WHERE b.solde > 0), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_finance_period_summary(date, date) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_sales_control_day(p_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE v_tenant uuid := public.current_tenant_id(); v_result jsonb;
BEGIN
  IF v_tenant IS NULL OR NOT public.is_current_manager() THEN
    RAISE EXCEPTION 'Accès réservé aux responsables';
  END IF;
  WITH rows AS (
    SELECT ms.id, ms.created_at, ms.assistant_id, ms.assistant, ms.produit_id,
           ms.produit, ms.quantite, ms.stock_avant, ms.stock_apres, ms.ticket,
           ci.id AS controle_id, ci.stock_physique, ci.ecart,
           COALESCE(ci.stock_corrige, false) AS stock_corrige
    FROM public.mouvements_stock ms
    LEFT JOIN public.controles_inventaire ci
      ON ci.tenant_id = ms.tenant_id AND ci.mouvement_id = ms.id
    WHERE ms.tenant_id = v_tenant AND ms.type = 'VENTE'
      AND ms.created_at >= p_date::timestamptz
      AND ms.created_at < (p_date + 1)::timestamptz
  )
  SELECT jsonb_build_object(
    'date', p_date,
    'tickets', COALESCE((SELECT COUNT(DISTINCT ticket) FROM rows), 0),
    'articles', COALESCE((SELECT SUM(quantite) FROM rows), 0),
    'ca', COALESCE((SELECT SUM(t.montant_total) FROM public.tickets t
      WHERE t.tenant_id = v_tenant AND t.date = p_date AND t.statut = 'VALIDE'), 0),
    'assistants_count', COALESCE((SELECT COUNT(DISTINCT COALESCE(assistant_id::text, assistant)) FROM rows), 0),
    'movements', COALESCE((SELECT jsonb_agg(to_jsonb(rows) ORDER BY created_at, id) FROM rows), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_sales_control_day(date) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.enregistrer_controle_vente(
  p_mouvement_id bigint,
  p_produit_id bigint,
  p_vente_date date,
  p_assistant_id bigint,
  p_assistant text,
  p_produit_nom text,
  p_quantite_vendue numeric,
  p_stock_attendu numeric,
  p_stock_physique numeric
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  v_id bigint; v_ecart numeric; v_assistant_id bigint; v_assistant text;
  v_produit_id bigint; v_produit text; v_stock numeric; v_qty numeric; v_date date;
  v_existing_corrected boolean;
BEGIN
  IF v_tenant IS NULL OR NOT public.is_current_manager() THEN
    RAISE EXCEPTION 'Pointage réservé aux responsables';
  END IF;
  IF p_stock_physique IS NULL OR p_stock_physique < 0 THEN
    RAISE EXCEPTION 'Stock physique invalide';
  END IF;
  SELECT ms.assistant_id, ms.assistant, ms.produit_id, ms.produit,
         ms.stock_apres, ms.quantite, ms.created_at::date
  INTO v_assistant_id, v_assistant, v_produit_id, v_produit, v_stock, v_qty, v_date
  FROM public.mouvements_stock ms
  WHERE ms.id = p_mouvement_id AND ms.tenant_id = v_tenant AND ms.type = 'VENTE';
  IF NOT FOUND OR v_produit_id IS NULL THEN RAISE EXCEPTION 'Mouvement de vente introuvable'; END IF;

  SELECT id, stock_corrige INTO v_id, v_existing_corrected
  FROM public.controles_inventaire
  WHERE tenant_id = v_tenant AND mouvement_id = p_mouvement_id
  FOR UPDATE;
  IF COALESCE(v_existing_corrected, false) THEN
    RAISE EXCEPTION 'Ce contrôle a déjà été corrigé ; créez un nouvel inventaire si un nouvel écart est constaté';
  END IF;

  v_ecart := p_stock_physique - v_stock;
  INSERT INTO public.controles_inventaire(
    produit_id, produit_nom, stock_systeme, stock_physique, ecart, valeur_ecart,
    statut, cause, observation, stock_corrige, auteur, date_controle, tenant_id,
    assistant_id, vente_date, quantite_vendue, stock_attendu, source, mouvement_id
  ) VALUES (
    v_produit_id, COALESCE(v_produit, p_produit_nom, ''), v_stock, p_stock_physique,
    v_ecart, 0, CASE WHEN v_ecart = 0 THEN 'CONFORME' ELSE 'A_ANALYSER' END,
    NULL, 'Pointage vente du ' || COALESCE(v_date, p_vente_date)::text || ' · Assistant: ' || COALESCE(v_assistant, p_assistant, 'Système'),
    false, COALESCE(v_assistant, p_assistant, 'Administration'), now(), v_tenant,
    COALESCE(v_assistant_id, p_assistant_id), COALESCE(v_date, p_vente_date),
    COALESCE(v_qty, p_quantite_vendue), v_stock, 'VENTE', p_mouvement_id
  )
  ON CONFLICT (tenant_id, mouvement_id) WHERE mouvement_id IS NOT NULL
  DO UPDATE SET
    stock_systeme = EXCLUDED.stock_systeme,
    stock_physique = EXCLUDED.stock_physique,
    ecart = EXCLUDED.ecart,
    valeur_ecart = EXCLUDED.valeur_ecart,
    statut = EXCLUDED.statut,
    observation = EXCLUDED.observation,
    date_controle = now()
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('success', true, 'id', v_id, 'ecart', v_ecart);
END;
$$;
GRANT EXECUTE ON FUNCTION public.enregistrer_controle_vente(bigint, bigint, date, bigint, text, text, numeric, numeric, numeric) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.corriger_stock_controle_vente(
  p_controle_id bigint,
  p_observation text DEFAULT 'Correction depuis le contrôle physique des ventes'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant uuid := public.current_tenant_id();
  c public.controles_inventaire%ROWTYPE;
  v_stock_avant numeric;
  v_stock_apres numeric;
  v_ecart numeric;
  v_nom text;
BEGIN
  IF v_tenant IS NULL OR NOT public.is_current_manager() THEN
    RAISE EXCEPTION 'Correction réservée aux responsables';
  END IF;

  SELECT * INTO c
  FROM public.controles_inventaire
  WHERE id = p_controle_id
    AND tenant_id = v_tenant
    AND source = 'VENTE'
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Contrôle de vente introuvable'; END IF;
  IF c.stock_corrige THEN RAISE EXCEPTION 'Ce contrôle a déjà été appliqué au stock'; END IF;
  IF c.ecart IS NULL THEN RAISE EXCEPTION 'Écart de stock manquant'; END IF;

  SELECT stock, nom INTO v_stock_avant, v_nom
  FROM public.inventaire
  WHERE id = c.produit_id AND tenant_id = v_tenant
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable dans ce tenant'; END IF;

  v_ecart := c.stock_physique - c.stock_systeme;
  v_stock_apres := v_stock_avant + v_ecart;
  IF v_stock_apres < 0 THEN
    RAISE EXCEPTION 'Correction refusée : elle rendrait le stock négatif (%)', v_stock_apres;
  END IF;

  IF v_ecart <> 0 THEN
    UPDATE public.inventaire
    SET stock = v_stock_apres, dernier_controle = now()
    WHERE id = c.produit_id AND tenant_id = v_tenant;

    INSERT INTO public.mouvements_stock(
      date, assistant, produit_id, produit, type, quantite,
      stock_avant, stock_apres, observation, tenant_id
    ) VALUES (
      to_char(now(), 'DD/MM/YYYY HH24:MI:SS'),
      COALESCE(NULLIF(c.auteur, ''), 'Administration'),
      c.produit_id, COALESCE(NULLIF(c.produit_nom, ''), v_nom, 'Produit'),
      'AJUSTEMENT_INVENTAIRE', abs(v_ecart), v_stock_avant, v_stock_apres,
      COALESCE(NULLIF(p_observation, ''), 'Correction depuis contrôle physique ventes')
        || ' · Contrôle #' || c.id || ' · Écart historique ' || v_ecart,
      v_tenant
    );
  END IF;

  UPDATE public.controles_inventaire
  SET stock_corrige = true,
      statut = CASE WHEN v_ecart = 0 THEN 'CONFORME' ELSE 'CORRIGE' END,
      cause = COALESCE(cause, 'Écart constaté au contrôle physique des ventes'),
      observation = concat_ws(' · ', NULLIF(observation, ''), NULLIF(p_observation, ''))
  WHERE id = c.id AND tenant_id = v_tenant;

  RETURN jsonb_build_object(
    'success', true,
    'controle_id', c.id,
    'ecart', v_ecart,
    'stock_avant', v_stock_avant,
    'stock_apres', v_stock_apres,
    'stock_corrige', true
  );
END;
$$;
REVOKE ALL ON FUNCTION public.corriger_stock_controle_vente(bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.corriger_stock_controle_vente(bigint, text) TO anon, authenticated;

-- F) Blocage explicite du rôle 'lecture' dans valider_vente, réappro et contrôles
CREATE OR REPLACE FUNCTION public.valider_vente(
    p_ticket_id text, p_date date, p_heure text, p_assistant text, p_assistant_id bigint, p_lignes jsonb, p_paiements jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
    v_tenant_id uuid := public.current_tenant_id();
    v_ligne jsonb; v_pay jsonb; v_produit_id bigint; v_quantite numeric;
    v_stock_avant numeric; v_stock_apres numeric; v_pua numeric; v_pvu numeric; v_nom text;
    v_total numeric := 0; v_profit numeric := 0; v_nb_articles numeric := 0; v_paytotal numeric := 0;
    v_mode_paiement text := 'ESPECES'; v_client_id bigint := NULL; v_credit numeric := 0;
    v_payments jsonb := COALESCE(p_paiements, '[]'::jsonb);
BEGIN
    IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
    IF NOT public.is_current_writer() THEN RAISE EXCEPTION 'Mode consultation seule : vente interdite'; END IF;
    IF COALESCE(trim(p_ticket_id), '') = '' THEN RAISE EXCEPTION 'Numéro de ticket invalide'; END IF;
    IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) = 0 THEN
      RAISE EXCEPTION 'Le panier est vide';
    END IF;
    IF EXISTS(SELECT 1 FROM public.tickets t WHERE t.id = p_ticket_id AND t.tenant_id = v_tenant_id) THEN
      RAISE EXCEPTION 'Ce ticket existe déjà';
    END IF;

    FOR v_ligne IN SELECT * FROM jsonb_array_elements(p_lignes) LOOP
      v_produit_id := NULLIF(v_ligne->>'produit_id', '')::bigint;
      v_quantite := NULLIF(v_ligne->>'quantite', '')::numeric;
      IF v_produit_id IS NULL OR v_quantite IS NULL OR v_quantite <= 0 THEN
        RAISE EXCEPTION 'Produit ou quantité invalide';
      END IF;
      SELECT p.nom, p.stock, p.pua, p.pvu
      INTO v_nom, v_stock_avant, v_pua, v_pvu
      FROM public.inventaire p
      WHERE p.id = v_produit_id AND p.tenant_id = v_tenant_id AND p.actif = true
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable : %', v_produit_id; END IF;
      IF COALESCE(v_stock_avant, 0) < v_quantite THEN
        RAISE EXCEPTION 'Stock insuffisant pour %. Disponible: %, demandé: %', v_nom, v_stock_avant, v_quantite;
      END IF;
      v_nb_articles := v_nb_articles + v_quantite;
      v_total := v_total + v_quantite * COALESCE(v_pvu, 0);
      v_profit := v_profit + v_quantite * (COALESCE(v_pvu, 0) - COALESCE(v_pua, 0));
    END LOOP;

    FOR v_pay IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
      IF NULLIF(v_pay->>'montant', '')::numeric IS NULL OR (v_pay->>'montant')::numeric <= 0 THEN
        RAISE EXCEPTION 'Montant de paiement invalide';
      END IF;
      v_paytotal := v_paytotal + (v_pay->>'montant')::numeric;
    END LOOP;
    IF jsonb_array_length(COALESCE(p_paiements, '[]'::jsonb)) = 0 THEN
      v_payments := jsonb_build_array(jsonb_build_object('mode', 'ESPECES', 'montant', v_total));
      v_paytotal := v_total;
    END IF;
    IF ABS(v_paytotal - v_total) > 0.01 THEN
      RAISE EXCEPTION 'Les paiements (%,) ne correspondent pas au total (%)', v_paytotal, v_total;
    END IF;

    FOR v_pay IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
      IF COALESCE(v_pay->>'mode', 'ESPECES') = 'CREDIT' THEN
        IF NULLIF(v_pay->>'client_id', '')::bigint IS NULL THEN
          RAISE EXCEPTION 'Un client est obligatoire pour un crédit';
        END IF;
        IF v_client_id IS NULL THEN
          v_client_id := NULLIF(v_pay->>'client_id', '')::bigint;
        ELSIF v_client_id <> NULLIF(v_pay->>'client_id', '')::bigint THEN
          RAISE EXCEPTION 'Un seul client peut porter le crédit d’une vente';
        END IF;
        IF NOT EXISTS(SELECT 1 FROM public.clients c WHERE c.id = v_client_id AND c.tenant_id = v_tenant_id AND c.actif = true) THEN
          RAISE EXCEPTION 'Client crédit introuvable';
        END IF;
        v_credit := v_credit + (v_pay->>'montant')::numeric;
      END IF;
    END LOOP;
    IF jsonb_array_length(v_payments) > 1 THEN
      v_mode_paiement := 'MIXTE';
    ELSE
      v_mode_paiement := COALESCE(v_payments->0->>'mode', 'ESPECES');
    END IF;

    INSERT INTO public.tickets(id, date, heure, assistant, assistant_id, nb_articles, montant_total, benefice_total, statut, mode_paiement, client_id, montant_paye, montant_credit, tenant_id)
    VALUES(p_ticket_id, p_date, p_heure, p_assistant, p_assistant_id, v_nb_articles, v_total, v_profit, 'VALIDE', v_mode_paiement, v_client_id, v_total - v_credit, v_credit, v_tenant_id);

    FOR v_ligne IN SELECT * FROM jsonb_array_elements(p_lignes) LOOP
      v_produit_id := (v_ligne->>'produit_id')::bigint;
      v_quantite := (v_ligne->>'quantite')::numeric;
      SELECT p.nom, p.stock, p.pua, p.pvu INTO v_nom, v_stock_avant, v_pua, v_pvu
      FROM public.inventaire p WHERE p.id = v_produit_id AND p.tenant_id = v_tenant_id FOR UPDATE;
      v_stock_apres := v_stock_avant - v_quantite;
      UPDATE public.inventaire p SET stock = v_stock_apres WHERE p.id = v_produit_id AND p.tenant_id = v_tenant_id;
      INSERT INTO public.ticket_lignes(ticket_id, produit_id, nom, quantite, pua, pvu, total, profit, statut, tenant_id)
      VALUES(p_ticket_id, v_produit_id, v_nom, v_quantite, v_pua, v_pvu, v_quantite * COALESCE(v_pvu, 0), v_quantite * (COALESCE(v_pvu, 0) - COALESCE(v_pua, 0)), 'VALIDE', v_tenant_id);
      INSERT INTO public.historique_ventes(id, date, heure, assistant, assistant_id, produit_id, nom, quantite, pua, pvu, total, profit, statut, tenant_id)
      VALUES(p_ticket_id || '-' || v_produit_id, p_date, p_heure, p_assistant, p_assistant_id, v_produit_id, v_nom, v_quantite, v_pua, v_pvu, v_quantite * COALESCE(v_pvu, 0), v_quantite * (COALESCE(v_pvu, 0) - COALESCE(v_pua, 0)), 'VALIDE', v_tenant_id);
      INSERT INTO public.mouvements_stock(date, assistant, assistant_id, produit_id, produit, type, quantite, stock_avant, stock_apres, observation, ticket, tenant_id)
      VALUES(to_char(now(), 'DD/MM/YYYY HH24:MI:SS'), p_assistant, p_assistant_id, v_produit_id, v_nom, 'VENTE', v_quantite, v_stock_avant, v_stock_apres, 'Vente ' || p_ticket_id, p_ticket_id, v_tenant_id);
    END LOOP;

    FOR v_pay IN SELECT * FROM jsonb_array_elements(v_payments) LOOP
      INSERT INTO public.paiements(ticket_id, client_id, montant, mode, observation, assistant, tenant_id)
      VALUES(p_ticket_id, NULLIF(v_pay->>'client_id', '')::bigint, (v_pay->>'montant')::numeric, COALESCE(v_pay->>'mode', 'ESPECES'), 'Paiement vente', p_assistant, v_tenant_id);
      IF COALESCE(v_pay->>'mode', 'ESPECES') <> 'CREDIT' THEN
        INSERT INTO public.mouvements_caisse(type, montant, mode, motif, ticket_id, client_id, assistant, assistant_id, tenant_id)
        VALUES('ENTREE', (v_pay->>'montant')::numeric, COALESCE(v_pay->>'mode', 'ESPECES'), 'Vente ' || p_ticket_id, p_ticket_id, NULLIF(v_pay->>'client_id', '')::bigint, p_assistant, p_assistant_id, v_tenant_id);
      END IF;
    END LOOP;

    RETURN jsonb_build_object('success', true, 'ticket_id', p_ticket_id, 'nb_articles', v_nb_articles, 'montant_total', v_total, 'benefice_total', v_profit, 'montant_credit', v_credit, 'client_id', v_client_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.valider_vente(text, date, text, text, bigint, jsonb, jsonb) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.reapprovisionner_stock(
  p_produit_id bigint,
  p_quantite numeric,
  p_observation text DEFAULT 'Reapprovisionnement',
  p_assistant text DEFAULT 'Système'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  v_nom text; v_avant numeric; v_apres numeric;
BEGIN
  IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF NOT public.is_current_writer() THEN RAISE EXCEPTION 'Mode consultation seule : réapprovisionnement interdit'; END IF;
  IF p_quantite IS NULL OR p_quantite <= 0 THEN RAISE EXCEPTION 'Quantité invalide'; END IF;

  SELECT nom, stock INTO v_nom, v_avant FROM public.inventaire
  WHERE id = p_produit_id AND tenant_id = v_tenant_id AND actif = true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;
  v_apres := COALESCE(v_avant, 0) + p_quantite;

  UPDATE public.inventaire SET stock = v_apres WHERE id = p_produit_id AND tenant_id = v_tenant_id;
  INSERT INTO public.mouvements_stock(date, assistant, assistant_id, produit_id, produit, type, quantite, stock_avant, stock_apres, observation, tenant_id)
  VALUES(to_char(now(), 'DD/MM/YYYY HH24:MI:SS'), COALESCE(NULLIF(p_assistant, ''), 'Système'), public.current_user_id(), p_produit_id, v_nom, 'REAPPRO', p_quantite, v_avant, v_apres, COALESCE(p_observation, 'Reapprovisionnement'), v_tenant_id);

  RETURN jsonb_build_object('success', true, 'stock_avant', v_avant, 'stock_apres', v_apres);
END;
$$;
GRANT EXECUTE ON FUNCTION public.reapprovisionner_stock(bigint, numeric, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.enregistrer_controle_tournant(
  p_produit_id bigint,
  p_stock_physique numeric,
  p_cause text DEFAULT NULL,
  p_observation text DEFAULT '',
  p_auteur text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  v_nom text; v_stock numeric; v_pua numeric; v_ecart numeric; v_valeur numeric;
  v_id bigint; v_inventaire_id bigint; v_remplaces integer := 0;
BEGIN
  IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF NOT public.is_current_writer() THEN RAISE EXCEPTION 'Mode consultation seule : contrôle interdit'; END IF;
  IF p_stock_physique IS NULL OR p_stock_physique < 0 THEN RAISE EXCEPTION 'Stock physique invalide'; END IF;

  SELECT nom, stock, pua INTO v_nom, v_stock, v_pua
  FROM public.inventaire
  WHERE id = p_produit_id AND tenant_id = v_tenant_id AND actif = true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;

  v_ecart := p_stock_physique - COALESCE(v_stock, 0);
  v_valeur := v_ecart * COALESCE(v_pua, 0);

  SELECT id INTO v_inventaire_id
  FROM public.inventaires
  WHERE tenant_id = v_tenant_id AND statut = 'EN_COURS'
  ORDER BY date_inventaire DESC LIMIT 1;
  IF v_inventaire_id IS NULL THEN
    INSERT INTO public.inventaires(auteur, statut, tenant_id)
    VALUES(COALESCE(NULLIF(p_auteur, ''), 'Système'), 'EN_COURS', v_tenant_id)
    RETURNING id INTO v_inventaire_id;
  END IF;

  INSERT INTO public.controles_inventaire(
    inventaire_id, produit_id, produit_nom, stock_systeme, stock_physique,
    ecart, valeur_ecart, statut, cause, observation, stock_corrige, auteur, tenant_id
  ) VALUES (
    v_inventaire_id, p_produit_id, v_nom, v_stock, p_stock_physique,
    v_ecart, v_valeur,
    CASE WHEN v_ecart = 0 THEN 'CONFORME' ELSE 'A_ANALYSER' END,
    p_cause, COALESCE(p_observation, ''), false, COALESCE(NULLIF(p_auteur, ''), 'Système'), v_tenant_id
  ) RETURNING id INTO v_id;

  UPDATE public.controles_inventaire
  SET remplace_par = v_id, remplace_le = now()
  WHERE tenant_id = v_tenant_id
    AND inventaire_id = v_inventaire_id
    AND produit_id = p_produit_id
    AND id <> v_id
    AND remplace_par IS NULL
    AND stock_corrige = false
    AND COALESCE(source, 'INVENTAIRE') = 'INVENTAIRE';
  GET DIAGNOSTICS v_remplaces = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', true, 'controle_id', v_id, 'inventaire_id', v_inventaire_id,
    'produit_id', p_produit_id, 'stock_systeme', v_stock,
    'stock_physique', p_stock_physique, 'ecart', v_ecart,
    'controles_remplaces', v_remplaces
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.enregistrer_controle_tournant(bigint, numeric, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.traiter_controle_tournant(
  p_controle_id bigint,
  p_cause text,
  p_observation text,
  p_statut text,
  p_corriger_stock boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET timezone = 'Africa/Lubumbashi'
AS $$
DECLARE
  v_tenant_id uuid := public.current_tenant_id();
  c public.controles_inventaire%ROWTYPE;
  v_stock numeric; v_nouveau numeric; v_plus_recent bigint;
BEGIN
  IF v_tenant_id IS NULL THEN RAISE EXCEPTION 'Session invalide ou expirée'; END IF;
  IF NOT public.is_current_writer() THEN RAISE EXCEPTION 'Mode consultation seule : analyse interdite'; END IF;

  SELECT * INTO c FROM public.controles_inventaire
  WHERE id = p_controle_id AND tenant_id = v_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contrôle introuvable'; END IF;

  IF c.remplace_par IS NOT NULL THEN
    RAISE EXCEPTION 'Ce contrôle a été remplacé par un contrôle plus récent (#%). Analysez le dernier contrôle.', c.remplace_par;
  END IF;

  IF c.stock_corrige AND p_corriger_stock THEN
    UPDATE public.controles_inventaire
      SET cause = p_cause, observation = COALESCE(p_observation, ''), statut = COALESCE(p_statut, statut)
      WHERE id = c.id;
    RETURN jsonb_build_object('success', true, 'already_corrected', true);
  END IF;

  IF p_corriger_stock THEN
    IF NOT public.is_current_manager() THEN
      RAISE EXCEPTION 'Correction de stock réservée aux responsables';
    END IF;
    IF COALESCE(c.source, 'INVENTAIRE') <> 'VENTE' THEN
      SELECT id INTO v_plus_recent
      FROM public.controles_inventaire
      WHERE tenant_id = v_tenant_id AND produit_id = c.produit_id AND id > c.id
        AND remplace_par IS NULL AND COALESCE(source, 'INVENTAIRE') <> 'VENTE'
      ORDER BY id DESC LIMIT 1;
      IF v_plus_recent IS NOT NULL THEN
        RAISE EXCEPTION 'Un contrôle plus récent existe pour ce produit (#%). Corrigez le stock à partir de ce dernier contrôle.', v_plus_recent;
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.mouvements_stock m
      WHERE m.tenant_id = v_tenant_id AND m.produit_id = c.produit_id
        AND m.type IN ('AJUSTEMENT', 'AJUSTEMENT_INVENTAIRE')
        AND m.created_at > c.date_controle
    ) THEN
      RAISE EXCEPTION 'Le stock de ce produit a déjà été ajusté après ce comptage. Refaites un contrôle pour obtenir un écart à jour.';
    END IF;

    SELECT stock INTO v_stock FROM public.inventaire
    WHERE id = c.produit_id AND tenant_id = v_tenant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;

    v_nouveau := GREATEST(0, COALESCE(v_stock, 0) + COALESCE(c.ecart, 0));
    UPDATE public.inventaire SET stock = v_nouveau WHERE id = c.produit_id AND tenant_id = v_tenant_id;

    INSERT INTO public.mouvements_stock(
      date, assistant, assistant_id, produit_id, produit, type, quantite,
      stock_avant, stock_apres, observation, tenant_id
    ) VALUES (
      to_char(now(), 'DD/MM/YYYY HH24:MI:SS'), c.auteur, public.current_user_id(), c.produit_id, c.produit_nom,
      'AJUSTEMENT_INVENTAIRE', abs(v_nouveau - COALESCE(v_stock, 0)),
      COALESCE(v_stock, 0), v_nouveau,
      COALESCE(NULLIF(p_observation, ''), 'Correction inventaire')
        || ' [écart appliqué : ' || COALESCE(c.ecart, 0) || ' ; compté : ' || COALESCE(c.stock_physique, 0) || ']',
      v_tenant_id
    );
  END IF;

  UPDATE public.controles_inventaire
  SET cause = p_cause, observation = COALESCE(p_observation, ''),
      statut = COALESCE(p_statut, statut),
      stock_corrige = stock_corrige OR p_corriger_stock
  WHERE id = c.id;

  RETURN jsonb_build_object(
    'success', true, 'stock_corrige', p_corriger_stock,
    'stock_avant', v_stock,
    'stock_apres', CASE WHEN p_corriger_stock THEN v_nouveau ELSE v_stock END,
    'ecart_applique', CASE WHEN p_corriger_stock THEN c.ecart ELSE 0 END
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.traiter_controle_tournant(bigint, text, text, text, boolean) TO anon, authenticated;

-- Marqueur de migration
CREATE TABLE IF NOT EXISTS public.pharmasys_migrations_meta (
  id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.pharmasys_migrations_meta(id)
VALUES ('V14_UNIFIED_RBAC_HASHED_PINS_SECURITY')
ON CONFLICT (id) DO NOTHING;

COMMIT;
