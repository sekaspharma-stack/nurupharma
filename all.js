        /* ===== Fuseau horaire PharmaSys : Lubumbashi (CAT, UTC+2, sans heure d'été), quel que soit le fuseau du téléphone ===== */
        (function () {
            const TZ = 'Africa/Lubumbashi', OFF = 2 * 3600000;
            const NativeDate = Date, P = NativeDate.prototype;
            const def = (nom, fn) => Object.defineProperty(P, nom, { value: fn, writable: true, configurable: true });
            def('getTimezoneOffset', function () { return isNaN(P.getTime.call(this)) ? NaN : -120; });
            [['getFullYear','getUTCFullYear'],['getMonth','getUTCMonth'],['getDate','getUTCDate'],['getDay','getUTCDay'],
             ['getHours','getUTCHours'],['getMinutes','getUTCMinutes'],['getSeconds','getUTCSeconds'],['getMilliseconds','getUTCMilliseconds']]
            .forEach(([loc, utc]) => def(loc, function () {
                const t = P.getTime.call(this); if (isNaN(t)) return NaN;
                return P[utc].call(new NativeDate(t + OFF));
            }));
            [['setFullYear','setUTCFullYear'],['setMonth','setUTCMonth'],['setDate','setUTCDate'],['setHours','setUTCHours'],
             ['setMinutes','setUTCMinutes'],['setSeconds','setUTCSeconds'],['setMilliseconds','setUTCMilliseconds']]
            .forEach(([loc, utc]) => def(loc, function (...args) {
                const t = P.getTime.call(this); if (isNaN(t)) return NaN;
                const s = new NativeDate(t + OFF); P[utc].apply(s, args);
                const nt = P.getTime.call(s) - OFF; P.setTime.call(this, nt); return nt;
            }));
            ['toLocaleString','toLocaleDateString','toLocaleTimeString'].forEach(nom => {
                const orig = P[nom];
                def(nom, function (loc, opts) { return orig.call(this, loc, Object.assign({ timeZone: TZ }, opts || {})); });
            });
            const re = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;
            globalThis.Date = new Proxy(NativeDate, {
                construct(cible, args) {
                    if (args.length >= 2) { // new Date(an, mois, jour, h, min...) = heure de Lubumbashi
                        const [y, m = 0, d = 1, h = 0, mi = 0, s = 0, ms = 0] = args.map(Number);
                        return new cible(NativeDate.UTC((y >= 0 && y <= 99) ? 1900 + y : y, m, d, h, mi, s, ms) - OFF);
                    }
                    if (args.length === 1 && typeof args[0] === 'string' && re.test(args[0])) { // date-heure sans fuseau = Lubumbashi
                        return new cible(NativeDate.parse(args[0].replace(' ', 'T') + 'Z') - OFF);
                    }
                    return new cible(...args);
                }
            });
        })();
        let SUPABASE_URL = "";
        let SUPABASE_KEY = "";
        let TENANT_ID = null;
        let TENANT_NAME = "";
 let SESSION_TOKEN = null;
        let dbCloud = null;

        function getStoredConfig() {
            try { return JSON.parse(localStorage.getItem("pharma_supabase_config") || "null"); }
            catch(e) { return null; }
        }

        function saveConfig(url, key, tenantId, tenantName) {
            localStorage.setItem("pharma_supabase_config", JSON.stringify({ url, key, tenantId, tenantName }));
            if (tenantId) localStorage.setItem("pharma_tenant_id", tenantId);
        }

        function clearConfig() {
            localStorage.removeItem("pharma_supabase_config");
            localStorage.removeItem("pharma_user_session");
            localStorage.removeItem("pharma_session_token");
        }

        let supabaseClientUrl = "";
        let supabaseClientKey = "";

        function getOrCreateSupabaseClient(url, key) {
            if (!window.supabase || !window.supabase.createClient) {
                throw new Error("La bibliothèque Supabase n'est pas chargée. Vérifiez votre connexion internet.");
            }
            if (dbCloud && supabaseClientUrl === url && supabaseClientKey === key) {
                return dbCloud;
            }
            const client = window.supabase.createClient(url, key, {
                auth: {
                    persistSession: false,
                    autoRefreshToken: false,
                    detectSessionInUrl: false
                },
                global: {
                    headers: {
                        apikey: key
                    },
                    fetch: async (input, init = {}) => {
                        const headers = new Headers(init.headers || {});
                        headers.set("apikey", key);

                        const sessionToken = SESSION_TOKEN || localStorage.getItem("pharma_session_token");
                        if (sessionToken) headers.set("x-session-id", sessionToken);

                        const tenant = TENANT_ID || localStorage.getItem("pharma_tenant_id");
                        if (tenant) headers.set("x-tenant-id", tenant);

                        // PharmaSys utilise sa session applicative x-session-id,
                        // pas une session Supabase Auth. On conserve donc la clé
                        // publique comme Bearer pour PostgREST/RPC.
                        headers.set("Authorization", `Bearer ${key}`);

                        return fetch(input, { ...init, headers });
                    }
                }
            });
            dbCloud = client;
            supabaseClientUrl = url;
            supabaseClientKey = key;
            return client;
        }

        function initSupabaseClient(sessionToken) {
            const config = getStoredConfig();
            if (!config || !config.url || !config.key) return false;
            SUPABASE_URL = config.url;
            SUPABASE_KEY = config.key;
            TENANT_ID = config.tenantId || null;
            TENANT_NAME = config.tenantName || "";
            SESSION_TOKEN = sessionToken || localStorage.getItem("pharma_session_token") || null;
            getOrCreateSupabaseClient(SUPABASE_URL, SUPABASE_KEY);
            return true;
        }

        async function validerOnboarding(evt) {
            const btn = evt ? evt.currentTarget || evt.target : null;
            const orig = btn ? btn.innerHTML : "";
            if (btn) { btn.disabled = true; btn.innerText = "Connexion..."; }
            try {
                const rawUrl = document.getElementById("onboarding-url").value.trim();
                const key = document.getElementById("onboarding-key").value.trim();
                const tenantName = document.getElementById("onboarding-tenant-name").value.trim() || "Mon Espace";
                const url = rawUrl.replace(/\/+$/, "");
                if (!url || !key) throw new Error("Veuillez saisir l'URL et la clé Supabase.");
                if (!/^https:\/\/[^\s/]+\.supabase\.co$/i.test(url)) {
                    throw new Error("L'URL doit être au format https://xxxxx.supabase.co");
                }
                const response = await fetch(url + "/rest/v1/rpc/setup_tenant", {
                    method: "POST",
                    headers: {
                        "apikey": key,
                        "Authorization": "Bearer " + key,
                        "Content-Type": "application/json",
                        "Accept": "application/json"
                    },
                    body: JSON.stringify({ p_tenant_name: tenantName, p_admin_code: "admin" })
                });
                let setupResult = null;
                try { setupResult = await response.json(); } catch (_) { setupResult = null; }
                if (!response.ok) {
                    console.error("Supabase setup_tenant:", response.status, setupResult);
                    const message = String((setupResult && (setupResult.message || setupResult.error)) || (response.status + " " + response.statusText));
                    if (response.status === 401 || /invalid api key/i.test(message)) {
                        throw new Error("Clé Supabase invalide. Copiez la clé anon/publishable du projet Supabase (pas l'URL, pas le mot de passe, pas une clé expirée) et réessayez.");
                    }
                    if (response.status === 404 || /function .*setup_tenant.* does not exist|could not find the function/i.test(message)) {
                        throw new Error("La base Supabase n'est pas initialisée : appliquez les migrations du dossier supabase/migrations ou exécutez public/schema.sql, puis réessayez.");
                    }
                    if (response.status === 403 || /permission denied|not authorized/i.test(message)) {
                        throw new Error("Supabase refuse l'appel. Vérifiez les droits EXECUTE de setup_tenant et que la migration d'onboarding a bien été appliquée.");
                    }
                    throw new Error("Supabase a refusé la configuration : " + message);
                }
                const setup = typeof setupResult === "string" ? JSON.parse(setupResult) : setupResult;
                if (!setup || !setup.success || !setup.tenant_id) throw new Error("Configuration impossible : réponse Supabase invalide.");
                const tenantId = setup.tenant_id;
                saveConfig(url, key, tenantId, tenantName);
                if (!initSupabaseClient()) throw new Error("Impossible d'initialiser la connexion Supabase.");
                document.getElementById("onboarding-screen").style.display = "none";
                document.getElementById("login-screen").style.display = "block";
                document.getElementById("login-tenant-name").innerText = TENANT_NAME;
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            } catch(e) {
                console.error("Erreur onboarding:", e);
                alert("Erreur de connexion : " + (e.message || e));
                if (btn) { btn.disabled = false; btn.innerHTML = orig; }
            }
        }

        let inventaire = [];
        let historiqueVentes = [];
        let historiqueVentesTop10 = [];
        let mouvementsStock = [];
        let listeUtilisateurs = [];
        let panier = [];
        let utilisateurConnecte = null;
        let totalVentesFc = 0;
        let totalProfitFc = 0;
        let selectedProductIdAst = null;
        let selectedProductIdAdm = null;
        let produitControleActuel = null;
        let controleAnalyseActuel = null;
        let inventaireActuel = null;
        let ticketActuel = null;
        let pageActuelle = 0;
        const produitsParPage = 25;
        let filtreTexteTableau = "";
        let fileAttenteVentes = [];
        let isSyncing = false;
        let offlineDbPromise = null;
        let offlineOperations = [];
        let notificationTimer = null;
        let lastNotificationCount = 0;
        let clients = [];
        let financeTicketsCache = [];
        let financePaymentsCache = [];
        let financeCashCache = [];
        let mouvementsCaisseCache = [];
        let rapportJournalierCache = null;
        let stockAlertThreshold = 2;
        let stockAlertThresholdsByCategory = {};
        let productCategories = [];
        let catalogueCategorieSelectionnee = 'TOUTES';
        /* Panier de vente mobile : lisible et commandes tactiles */
        const cartMobileStyle=document.createElement('style');
        cartMobileStyle.textContent=`@media(max-width:600px){#cart-area .list-item{align-items:flex-start!important;gap:10px!important;padding:12px 0!important}#cart-area .list-item>div:first-child{min-width:0;flex:1}#cart-area .list-item>div:last-child{min-width:74px}#cart-area .list-item button{min-height:42px;min-width:42px;font-size:1rem}#cart-resume{font-size:.9rem!important;line-height:1.55}#btn-valider-panier{min-height:48px}#cart-area>div:last-child button{min-height:46px}}`;
        document.head.appendChild(cartMobileStyle);

        let assistantCategorieSelectionnee = 'TOUTES';

        function modeHorsLigneForce(){ return localStorage.getItem('pharma_force_offline') === '1'; }
        function reseauDisponible(){ return navigator.onLine && !modeHorsLigneForce(); }
        function basculerModeHorsLigne(){
            const actif=!modeHorsLigneForce();
            localStorage.setItem('pharma_force_offline', actif ? '1' : '0');
            setConnectionStatus(actif ? 'offline' : (navigator.onLine ? 'online' : 'offline'));
            mettreAJourBoutonModeHorsLigne();
            actualiserDiagnosticReseau();
            if(!actif && navigator.onLine) synchroniserFileAttente();
        }
        function mettreAJourBoutonModeHorsLigne(){
            const b=document.getElementById('btn-offline-mode'), d=document.getElementById('diag-toggle-offline');
            const actif=modeHorsLigneForce();
            if(b){ b.textContent=actif?'🟢 Mode local actif':'📴 Hors-ligne'; b.classList.toggle('active',actif); }
            if(d){ d.textContent=actif?'🟢 Désactiver le mode hors connexion':'📴 Forcer le mode hors connexion'; }
        }
        function enregistrerDerniereSync(ok, message){ localStorage.setItem('pharma_last_sync', JSON.stringify({at:new Date().toISOString(),ok:!!ok,message:message||''})); }
        async function testerConnexionReelle(){
            if(!reseauDisponible()) return {ok:false,label:'Hors ligne'};
            const url=(typeof SUPABASE_URL!=='undefined' && SUPABASE_URL)?SUPABASE_URL:null;
            if(!url) return {ok:true,label:'Internet disponible'};
            const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),5000);
            try{ const r=await fetch(url+'/rest/v1/',{method:'HEAD',cache:'no-store',signal:ctrl.signal,headers:{apikey:(typeof SUPABASE_KEY!=='undefined'?SUPABASE_KEY:''),Authorization:`Bearer ${typeof SUPABASE_KEY!=='undefined'?SUPABASE_KEY:''}`}}); clearTimeout(timer); return {ok:r.ok||r.status===401||r.status===404,label:r.ok||r.status===401||r.status===404?'Accessible':'Erreur HTTP '+r.status}; }
            catch(e){clearTimeout(timer);return {ok:false,label:'Inaccessible'};}
        }
        async function actualiserDiagnosticReseau(){
            const browser=navigator.onLine, forced=modeHorsLigneForce();
            const b=document.getElementById('diag-browser-online'), i=document.getElementById('diag-internet'), sp=document.getElementById('diag-supabase'), sw=document.getElementById('diag-sw'), lm=document.getElementById('diag-local-mode'), q=document.getElementById('diag-queue'), st=document.getElementById('diag-storage'), sy=document.getElementById('diag-sync'), tr=document.getElementById('diag-test-result'), pill=document.getElementById('diag-status-pill');
            if(b)b.textContent=browser?'🟢 Oui':'🔴 Non'; if(lm)lm.textContent=forced?'🟠 Forcé':'⚪ Automatique';
            let internet=await testerConnexionReelle(); if(i)i.textContent=internet.label;
            if(sp)sp.textContent=internet.ok?'🟢 Accessible':'🔴 Indisponible';
            if(sw){ if(!('serviceWorker' in navigator)) sw.textContent='🔴 Non supporté'; else { try{const reg=await navigator.serviceWorker.getRegistration('./');sw.textContent=reg&&reg.active?'🟢 Actif':'🟠 En installation';}catch(e){sw.textContent='🔴 Erreur';} } }
            try{offlineOperations=await idbGetOperations();}catch(e){}
            if(q)q.textContent=String(offlineOperations.length||0);
            if(st){let db='IndexedDB : disponible';try{const dbs=await indexedDB.databases();db+=` · ${dbs.length} base(s)`;}catch(e){}st.textContent=db;}
            const last=JSON.parse(localStorage.getItem('pharma_last_sync')||'null'); if(sy)sy.textContent=last?`${last.ok?'✅':'❌'} ${new Date(last.at).toLocaleString('fr-FR')} — ${last.message||''}`:'Aucune synchronisation récente.';
            const effective=reseauDisponible(); if(pill){pill.textContent=effective?'● En ligne':forced?'● Mode local forcé':'● Hors connexion';pill.className='status-pill '+(effective?'ok':'warn');}
            if(tr)tr.textContent=`Test terminé : navigateur=${browser?'OK':'KO'}, Internet=${internet.ok?'OK':'KO'}, Supabase=${internet.ok?'accessible':'inaccessible'}.`;
            mettreAJourBoutonModeHorsLigne();
        }
        async function synchroniserDepuisDiagnostic(){ if(!reseauDisponible()){alert('La synchronisation nécessite Internet et le mode local forcé doit être désactivé.');return;} await synchroniserFileAttente(); enregistrerDerniereSync(true,'Synchronisation manuelle terminée'); await actualiserDiagnosticReseau(); }

        function setConnectionStatus(status) {
            const indicator = document.getElementById("connection-indicator");
            const text = document.getElementById("connection-text");
            const banner = document.getElementById("offline-banner");
            if (!indicator || !text) return;
            indicator.className = status;
            const labels = { online: "En ligne", offline: "Hors-ligne", syncing: "Synchro..." };
            text.textContent = labels[status] || status;
            if (banner) banner.style.display = (status === "offline") ? "block" : "none";
            updateOfflineQueueBadge();
        }

        function openOfflineDb() {
            if (offlineDbPromise) return offlineDbPromise;
            offlineDbPromise = new Promise((resolve, reject) => {
                const req = indexedDB.open("PharmaSysOffline", 2);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains("operations")) {
                        const store = db.createObjectStore("operations", { keyPath: "operation_id" });
                        store.createIndex("created_at", "created_at", { unique:false });
                        store.createIndex("tenant_id", "tenant_id", { unique:false });
                    }
                    if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache", { keyPath:"key" });
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error || new Error("IndexedDB indisponible"));
            });
            return offlineDbPromise;
        }
        async function idbPutOperation(op) {
            const db = await openOfflineDb();
            return new Promise((resolve,reject)=>{ const tx=db.transaction("operations","readwrite"); tx.objectStore("operations").put(op); tx.oncomplete=()=>resolve(); tx.onerror=()=>reject(tx.error); });
        }
        async function idbDeleteOperation(id) {
            const db=await openOfflineDb();
            return new Promise((resolve,reject)=>{const tx=db.transaction("operations","readwrite");tx.objectStore("operations").delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});
        }
        async function idbGetOperations() {
            const db=await openOfflineDb();
            return new Promise((resolve,reject)=>{const tx=db.transaction("operations","readonly");const req=tx.objectStore("operations").getAll();req.onsuccess=()=>resolve((req.result||[]).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))));req.onerror=()=>reject(req.error);});
        }
        async function idbClearOperations(){const db=await openOfflineDb();return new Promise((resolve,reject)=>{const tx=db.transaction("operations","readwrite");tx.objectStore("operations").clear();tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
        async function idbSetCache(key,value){const db=await openOfflineDb();return new Promise((resolve,reject)=>{const tx=db.transaction("cache","readwrite");tx.objectStore("cache").put({key,value,updated_at:new Date().toISOString()});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
        async function idbGetCache(key){const db=await openOfflineDb();return new Promise((resolve,reject)=>{const tx=db.transaction("cache","readonly");const req=tx.objectStore("cache").get(key);req.onsuccess=()=>resolve(req.result?.value||null);req.onerror=()=>reject(req.error);});}
        async function sauvegarderCacheLocal(){try{await idbSetCache("inventaire",inventaire);await idbSetCache("clients",clients);await idbSetCache("historiqueVentes",historiqueVentes);await idbSetCache("mouvementsStock",mouvementsStock);await idbSetCache("utilisateurs",listeUtilisateurs);}catch(e){console.warn("Cache local:",e.message)}}
        async function restaurerCacheLocal(){try{const [inv,cl,hv,mv,us]=await Promise.all([idbGetCache("inventaire"),idbGetCache("clients"),idbGetCache("historiqueVentes"),idbGetCache("mouvementsStock"),idbGetCache("utilisateurs")]);if(inv)inventaire=inv;if(cl)clients=cl;if(hv)historiqueVentes=hv;if(mv)mouvementsStock=mv;if(us)listeUtilisateurs=us;refreshUI();return !!inv;}catch(e){console.warn("Restauration cache:",e.message);return false}}

        async function migrerAncienneFileAttente() {
            try {
                const old=JSON.parse(localStorage.getItem("pharma_file_attente")||"[]");
                for (const vente of old) {
                    const id=vente.operation_id||("SALE-"+(vente.ticket?.id||crypto.randomUUID()));
                    await idbPutOperation({operation_id:id,operation_type:"VENTE",tenant_id:TENANT_ID,payload:{ticket:vente.ticket,lignes:vente.lignes},created_at:vente.created_at||new Date().toISOString(),status:"PENDING"});
                }
                if (old.length) localStorage.removeItem("pharma_file_attente");
            } catch(e){ console.warn("Migration file offline:",e); }
        }
        async function chargerFileOffline() {
            try { offlineOperations=await idbGetOperations(); updateOfflineQueueBadge(); } catch(e){ console.warn(e); offlineOperations=[]; }
        }
        function updateOfflineQueueBadge() {
            const n=offlineOperations.length;
            const el=document.getElementById("offline-queue-count"); if(el) el.textContent=n?` · ${n} opération(s) en attente`:"";
            const b=document.getElementById("notification-count");
        }
        async function enqueueOfflineOperation(type,payload) {
            const operation_id=(crypto.randomUUID?crypto.randomUUID():("OFF-"+Date.now()+"-"+Math.random().toString(36).slice(2)));
            const op={operation_id,operation_type:type,tenant_id:TENANT_ID,payload,created_at:new Date().toISOString(),status:"PENDING"};
            await idbPutOperation(op); offlineOperations=await idbGetOperations(); updateOfflineQueueBadge(); setConnectionStatus("offline"); return op;
        }
        async function executerOperationOffline(op) {
            const {data,error}=await dbCloud.rpc("executer_operation_offline",{p_operation_id:op.operation_id,p_operation_type:op.operation_type,p_payload:op.payload});
            if(error){
                const msg=error.message||error.details||error.hint||"Erreur Supabase";
                const status=Number(error.status||0);
                if(status===401 || /Invalid API key|JWT|apikey/i.test(msg)){
                    throw new Error("AUTH_API_KEY: URL Supabase et clé anon/publishable incompatibles ou clé invalide.");
                }
                if(status===400 && /Session invalide|expirée|current_tenant/i.test(msg)){
                    throw new Error("AUTH_SESSION: session PharmaSys invalide ou expirée.");
                }
                throw new Error(msg);
            }
            if(!data || data.success!==true) throw new Error(data?.message||"Opération refusée par Supabase");
            return data;
        }
        async function synchroniserFileAttente() {
            if (isSyncing || !dbCloud) return;
            try { offlineOperations=await idbGetOperations(); } catch(e){ return; }
            if (!offlineOperations.length) return;
            if (!reseauDisponible()) { setConnectionStatus("offline"); return; }
            isSyncing=true; setConnectionStatus("syncing");
            const echecs=[];
            for(const op of offlineOperations){
                try { await executerOperationOffline(op); await idbDeleteOperation(op.operation_id); }
                catch(e){
                    const message=e?.message||String(e);
                    console.error("Erreur synchronisation",op.operation_type,message);
                    echecs.push(op);
                    if(/^AUTH_API_KEY:|^AUTH_SESSION:/i.test(message)){
                        enregistrerDerniereSync(false,message);
                        break;
                    }
                }
            }
            offlineOperations=await idbGetOperations(); isSyncing=false;
            if(offlineOperations.length===0){ setConnectionStatus("online"); await chargerDonnees(); }
            else setConnectionStatus(reseauDisponible()?"syncing":"offline");
            updateOfflineQueueBadge();
        }
        window.addEventListener("online",()=>{ setConnectionStatus(modeHorsLigneForce()?"offline":"online"); if(!modeHorsLigneForce()) synchroniserFileAttente(); chargerNotifications(); actualiserDiagnosticReseau(); });
        window.addEventListener("offline",()=>{setConnectionStatus("offline");actualiserDiagnosticReseau();});

        function nombre(valeur) {
            if (valeur === null || valeur === undefined) return 0;
            return parseFloat(valeur.toString().replace(",", ".")) || 0;
        }

        function joursAvantPeremption(datePeremption) {
            if (!datePeremption) return Infinity;
            return (new Date(datePeremption).getTime() - new Date(extraireDateCible()).getTime()) / 86400000;
        }

        function verifierPeremptionProche(datePeremption) {
            if (!datePeremption) return false;
            const dateRefText = extraireDateCible();
            const dateRef = new Date(dateRefText);
            const dateExp = new Date(datePeremption);
            const differenceEnTemps = dateExp.getTime() - dateRef.getTime();
            const differenceEnJours = differenceEnTemps / (1000 * 3600 * 24);
            return differenceEnJours <= 90;
        }

        async function obtenirNomPharmacie() {
            const { data, error } = await dbCloud.from("parametres_pharmacie").select("nom").limit(1).maybeSingle();
            if (error) { console.error(error); return "Sekas pharma"; }
            return (data && data.nom) || "Sekas pharma";
        }

        async function obtenirLogoPharmacie() {
            const { data, error } = await dbCloud.from("parametres_pharmacie").select("logo_url").limit(1).maybeSingle();
            if (error) { console.error(error); return ""; }
            return (data && data.logo_url) || "";
        }

        async function obtenirInfosPharmacie() {
            const { data, error } = await dbCloud.from("parametres_pharmacie").select("*").limit(1).maybeSingle();
            if (error) { console.error(error); return { nom:"Sekas pharma", adresse:"", telephone:"", email:"", rccm:"", slogan:"", logo_url:"" }; }
            return data || { nom:"Sekas pharma", adresse:"", telephone:"", email:"", rccm:"", slogan:"", logo_url:"" };
        }

        function rolePeutGerer(){ return !!utilisateurConnecte && ['admin','Administrateur','responsable','pharmacien'].includes(utilisateurConnecte.role); }

        // Vue des flux : un utilisateur voit ses propres opérations + celles de l'administrateur.
        // L'administrateur voit tous les flux du tenant.
        function estAdministrateur(){
            return !!utilisateurConnecte && ['admin','Administrateur'].includes(utilisateurConnecte.role);
        }
        function nomsAdministrateurs(){
            const noms = new Set();
            (listeUtilisateurs || []).forEach(u => {
                if (['admin','Administrateur'].includes(u.role) && u.nom) noms.add(String(u.nom).trim().toLowerCase());
            });
            if (estAdministrateur() && utilisateurConnecte?.nom) noms.add(String(utilisateurConnecte.nom).trim().toLowerCase());
            return noms;
        }
        function fluxVisiblesPourUtilisateur(rows){
            const source = Array.isArray(rows) ? rows : [];
            if (estAdministrateur()) return source;
            const nom = String(utilisateurConnecte?.nom || '').trim().toLowerCase();
            const admins = nomsAdministrateurs();
            return source.filter(r => {
                const auteur = String(r?.assistant || r?.utilisateur_nom || '').trim().toLowerCase();
                return auteur === nom || admins.has(auteur);
            });
        }

        function chargerNomPharmacie() {
            obtenirNomPharmacie().then(nom => {
                const headerNom = document.getElementById("header-pharmacy-name");
                const inputNom = document.getElementById("pharmacy-name-input");
                if (headerNom) headerNom.innerText = nom;
                if (inputNom) inputNom.value = nom;
            });
        }

        // Performance layer: keep navigation responsive and avoid repeatedly downloading large datasets.
        const PERF_LIMITS = { history: 500, movements: 500, cash: 200, financeTickets: 1000, financePayments: 1000 };
        const perfCache = { cash: null, cashAt: 0 };
        function runAfterPaint(fn) { const cb=()=>{try{Promise.resolve(fn()).catch(e=>console.warn("Deferred task:",e));}catch(e){console.warn("Deferred task:",e);}}; if(typeof requestIdleCallback==='function') requestIdleCallback(cb,{timeout:150}); else setTimeout(cb,0); }
        function cacheFresh(at,ttl=30000){return at>0&&(Date.now()-at)<ttl;}

        async function lireToutesLesLignes(construire) {
            // Supabase renvoie au maximum 1000 lignes par requête : on lit page par page.
            const taille = 1000; let tout = []; let debut = 0;
            while (true) {
                const { data, error } = await construire().range(debut, debut + taille - 1);
                if (error) throw error;
                const lot = data || [];
                tout = tout.concat(lot);
                if (lot.length < taille || debut > 500000) break;
                debut += taille;
            }
            return tout;
        }

        async function fetchAllRows(tableName, selectQuery, gteColumn, gteVal, lteColumn, lteVal) {
            let allData = [];
            let from = 0;
            let to = 999;
            let hasMore = true;
            while (hasMore) {
                let query = dbCloud.from(tableName).select(selectQuery).range(from, to);
                if (gteColumn && gteVal) query = query.gte(gteColumn, gteVal);
                if (lteColumn && lteVal) query = query.lte(lteColumn, lteVal);
                const { data, error } = await query;
                if (error) throw error;
                if (data && data.length > 0) {
                    allData = allData.concat(data);
                    from += 1000;
                    to += 1000;
                    if (data.length < 1000) hasMore = false;
                } else {
                    hasMore = false;
                }
            }
            return allData;
        }

        async function chargerDonnees() {
            if (!dbCloud || !TENANT_ID) return;
            try {
                let inv = null, errInv = null;
                try { inv = await lireToutesLesLignes(() => dbCloud.from("inventaire").select("*").order("nom", { ascending: true }).order("id", { ascending: true })); } catch (e) { errInv = e; }
                if (errInv) throw new Error("Lecture inventaire impossible : " + errInv.message);
                const { data: users, error: errUsers } = await dbCloud.from("utilisateurs").select("*").order("nom", { ascending: true });
                if (errUsers) throw new Error("Lecture utilisateurs impossible : " + errUsers.message);
                inventaire = inv || [];
                let controlesRecents = [], errControles = null;
                try { controlesRecents = await lireToutesLesLignes(() => dbCloud.from("controles_inventaire_derniers").select("id,inventaire_id,produit_id,stock_physique,ecart,statut,stock_corrige,date_controle,vente_apres_controle").or("source.is.null,source.neq.VENTE").order("id", { ascending: true })); } catch (e) { errControles = e; }
                if (errControles) { console.warn("Lecture des derniers contrôles impossible (migration SQL appliquée ?) :", errControles.message || errControles); controlesRecents = []; }
                const dejaVu = new Set();
                (controlesRecents || []).forEach(c => {
                    const pid = String(c.produit_id);
                    if (dejaVu.has(pid)) return;
                    dejaVu.add(pid);
                    const produit = inventaire.find(p => String(p.id) === pid);
                    if (!produit) return;
                    produit.dernier_controle = c.date_controle;
                    produit.dernier_controle_id = c.id;
                    // Écart non nul : "A surveiller" tant que ce n'est pas résolu ; une fois résolu/justifié ou stock corrigé -> retour à "Non inspecté"
                    const problemeClos = c.statut === "RESOLU" || c.statut === "JUSTIFIE" || (c.stock_corrige && c.statut !== "A_SUIVRE");
                    // "Conforme" redevient "Non inspecté" dès qu'une vente a eu lieu après le contrôle, ou après 14 jours sans vente.
                    const ageJours = (Date.now() - new Date(c.date_controle).getTime()) / 86400000;
                    const conformeValide = ageJours < 14 && !c.vente_apres_controle;
                    produit.statut_inventaire = Number(c.ecart) === 0 ? (conformeValide ? "CONFORME" : "NON_INSPECTE") : (problemeClos ? "NON_INSPECTE" : "A_SURVEILLER");
                });
                listeUtilisateurs = users || [];
                try { const { data: cData, error: cErr } = await dbCloud.from('clients').select('*').eq('actif',true).order('nom'); if (!cErr) clients = cData || []; } catch (_) { clients = []; }
                await chargerCategoriesProduits();
                remplirClientsVente();
                renderUsersList();

                const nomConnecte = utilisateurConnecte ? utilisateurConnecte.nom : "";
                const estAdmin = rolePeutGerer();

                if (estAdmin) {
                    const { data: vAdmin, error: errVAdmin } = await dbCloud.from("historique_ventes").select("*").order("date", { ascending: false }).limit(PERF_LIMITS.history);
                    if (errVAdmin) throw new Error("Lecture ventes impossible : " + errVAdmin.message);
                    historiqueVentes = vAdmin || [];
                    const { data: mAdmin, error: errMAdmin } = await dbCloud.from("mouvements_stock").select("*").order("created_at", { ascending: false }).limit(PERF_LIMITS.movements);
                    if (errMAdmin) throw new Error("Lecture mouvements impossible : " + errMAdmin.message);
                    mouvementsStock = mAdmin || [];
                    historiqueVentesTop10 = historiqueVentes.slice();
                } else {
                    const { data: vAssistant, error: errV } = await dbCloud.from("historique_ventes").select("*").eq("assistant", nomConnecte).order("date", { ascending: false }).limit(PERF_LIMITS.history);
                    if (errV) throw new Error("Lecture ventes impossible : " + errV.message);
                    historiqueVentes = vAssistant || [];
                    // Vue personnelle : propres mouvements + mouvements effectués par l'administrateur.
                    const { data: tousLesMouvements, error: errM } = await dbCloud.from("mouvements_stock").select("*").order("created_at", { ascending: false }).limit(PERF_LIMITS.movements);
                    if (errM) throw new Error("Lecture mouvements impossible : " + errM.message);
                    mouvementsStock = fluxVisiblesPourUtilisateur(tousLesMouvements || []);
                    historiqueVentesTop10 = historiqueVentes.slice();
                }

                await chargerSeuilStockCritique();
                const periode=document.getElementById('filter-mouvements-periode');
                if(periode && !periode.value) periode.value='today';
                const from=document.getElementById('movement-date-from'), to=document.getElementById('movement-date-to');
                if(from && !from.value) from.value=cleDateLocale(new Date());
                if(to && !to.value) to.value=cleDateLocale(new Date());

                totalVentesFc = 0;
                totalProfitFc = 0;
                historiqueVentes.filter(v => v.statut === "VALIDE").forEach(vente => {
                    totalVentesFc += nombre(vente.total);
                    totalProfitFc += nombre(vente.profit);
                });
                const kpiSales = document.getElementById("kpi-sales");
                const kpiProfit = document.getElementById("kpi-profit");
                if (kpiSales) kpiSales.innerText = totalVentesFc.toFixed(2).replace(/\.00$/, "") + " Fc";
                if (kpiProfit) kpiProfit.innerText = totalProfitFc.toFixed(2).replace(/\.00$/, "") + " Fc";
                refreshUI();
            } catch (error) {
                console.error("Erreur chargement des données :", error);
                setConnectionStatus("offline");
                alert("Impossible de charger les données Supabase : " + (error.message || error));
            }
        }

        function refreshUI() {
            try { renderBilanVentes(); } catch(e) { console.error(e); }
            try { renderPanier(); } catch(e) { console.error(e); }
            try { renderAlphabeticalCatalog(); } catch(e) { console.error(e); }
            try { renderRupturesStock(); } catch(e) { console.error(e); }
            runAfterPaint(() => {
                try { renderAdminScreen(); } catch(e) { console.error(e); }
                try { renderUsersList(); } catch(e) { console.error(e); }
                try { renderReappLog(); } catch(e) { console.error(e); }
                try { renderArchives(); } catch(e) { console.error(e); }
                try { chargerNomPharmacie(); } catch(e) { console.error(e); }
                try { renderMouvements(); } catch(e) { console.error(e); }
                try { renderTop10Ventes(); } catch(e) { console.error(e); }
                try { renderRepertoireManquants(); } catch(e) { console.error(e); }
            });
        }

        async function loginApp() {
            const code = document.getElementById("login-code").value.trim();
            if (!TENANT_ID) { alert("Aucun espace configur&eacute;. Veuillez reconfigurer l'application."); return; }
            try {
                const { data, error } = await dbCloud.rpc("authenticate_user", { p_code: code, p_tenant_id: TENANT_ID });
                if (error) { alert("Erreur de connexion : " + error.message); return; }
                const result = typeof data === "string" ? JSON.parse(data) : data;
                if (!result || !result.success) { alert(result.message || "Code secret incorrect."); return; }
                const user = result.user;
                const sessionToken = result.session_token;
                utilisateurConnecte = user;
                localStorage.setItem("pharma_user_session", JSON.stringify(user));
                localStorage.setItem("pharma_session_token", sessionToken);
                localStorage.setItem("pharma_session_validated_at", String(Date.now()));
                // Recreate client with session token in header for all subsequent requests
                initSupabaseClient(sessionToken);
                const { data: users } = await dbCloud.from("utilisateurs").select("*").order("nom", { ascending: true });
                if (users) listeUtilisateurs = users;
            document.getElementById("login-code").value = "";
            document.getElementById("login-screen").style.display = "none";
            document.querySelector(".container").style.display = "block";
            document.getElementById("navigation-bar").style.display = "flex";
            document.getElementById("btn-logout-ui").style.display = "block";
            document.getElementById("role-text").innerText = user.nom + " (" + (({admin:'Administrateur',assistant:'Assistant',caissier:'Caissier',pharmacien:'Pharmacien',responsable:'Responsable',lecture:'Consultation'}[user.role] || user.role)) + ")";
            if (rolePeutGerer()) {
                document.getElementById("tab-admin-nav").style.display = "flex";
                const astHint = document.getElementById("ast-click-hint"); if (astHint) astHint.style.display = "block";
            } else {
                document.getElementById("tab-admin-nav").style.display = "none";
                const astHint = document.getElementById("ast-click-hint"); if (astHint) astHint.style.display = "none";
            }
            switchScreen(rolePeutGerer() ? "admin" : "assistant");
            await chargerDonnees();
            demarrerNotifications();
            if(reseauDisponible()) synchroniserFileAttente();
            } catch(e) {
                console.error("Erreur login:", e);
                alert("Erreur de connexion : " + (e.message || e));
            }
        }

        async function logoutApp() {
            // Delete the session from the server
            if (SESSION_TOKEN) {
                try { await dbCloud.from("sessions").delete().eq("id", SESSION_TOKEN); } catch(e) { console.warn(e); }
            }
            utilisateurConnecte = null;
            localStorage.removeItem("pharma_user_session");
            localStorage.removeItem("pharma_session_token");
            SESSION_TOKEN = null;
            initSupabaseClient();
            document.querySelector(".container").style.display = "none";
            document.getElementById("navigation-bar").style.display = "none";
            document.getElementById("btn-logout-ui").style.display = "none";
            document.getElementById("btn-notifications").style.display = "none";
            if(notificationTimer){clearInterval(notificationTimer);notificationTimer=null;}
            document.getElementById("login-screen").style.display = "block";
            document.getElementById("role-text").innerText = "Veuillez vous connecter";
        }

        function modifierConfigSupabase() {
            const newUrl = document.getElementById("settings-supabase-url").value.trim();
            const newKey = document.getElementById("settings-supabase-key").value.trim();
            const newTenantName = document.getElementById("settings-tenant-name-input").value.trim();
            const config = getStoredConfig();
            const url = newUrl || config.url;
            const key = newKey || config.key;
            const tenantName = newTenantName || config.tenantName;
            if (!url || !key) { alert("URL et cl&eacute; requises."); return; }
            saveConfig(url, key, config.tenantId, tenantName);
            initSupabaseClient();
            document.getElementById("settings-tenant-name").innerText = TENANT_NAME;
            alert("Configuration mise &agrave; jour. L'application va recharger les donn&eacute;es.");
            chargerDonnees();
        }

        async function changerTenant() {
            const newTenantName = document.getElementById("settings-tenant-name-input").value.trim() || "Nouvel Espace";
            const config = getStoredConfig();
            if (!config) { alert("Aucune configuration existante."); return; }
            try {
                const testClient = getOrCreateSupabaseClient(config.url, config.key);
                const { data: setupResult, error: errSetup } = await testClient.rpc("setup_tenant", {
                    p_tenant_name: newTenantName,
                    p_admin_code: "admin"
                });
                if (errSetup) throw errSetup;
                const setup = typeof setupResult === "string" ? JSON.parse(setupResult) : setupResult;
                if (!setup || !setup.success) throw new Error("Création impossible.");
                saveConfig(config.url, config.key, setup.tenant_id, newTenantName);
                clearConfig();
                localStorage.setItem("pharma_supabase_config", JSON.stringify({ url: config.url, key: config.key, tenantId: setup.tenant_id, tenantName: newTenantName }));
                initSupabaseClient();
                logoutApp();
                document.getElementById("login-tenant-name").innerText = TENANT_NAME;
                alert("Nouvel espace cr&eacute;&eacute; : " + newTenantName + ". Veuillez vous connecter avec le code admin (par défaut: admin).");
            } catch(e) {
                alert("Erreur cr&eacute;ation espace : " + e.message);
            }
        }

        function reinitialiserConfig() {
            if (!confirm("Voulez-vous vraiment r&eacute;initialiser la configuration ? Vous devrez saisir &agrave; nouveau l'URL et la cl&eacute; Supabase.")) return;
            clearConfig();
            utilisateurConnecte = null;
            document.querySelector(".container").style.display = "none";
            document.getElementById("navigation-bar").style.display = "none";
            document.getElementById("btn-logout-ui").style.display = "none";
            document.getElementById("login-screen").style.display = "none";
            document.getElementById("onboarding-screen").style.display = "block";
        }

        function peuplerChampsConfig() {
            const config = getStoredConfig();
            if (!config) return;
            const elName = document.getElementById("settings-tenant-name");
            if (elName) elName.innerText = config.tenantName || "-";
            const elInputName = document.getElementById("settings-tenant-name-input");
            if (elInputName) elInputName.value = config.tenantName || "";
            const elUrl = document.getElementById("settings-supabase-url");
            if (elUrl) elUrl.value = config.url || "";
        }

        function extraireDateCible() {
            const maintenant = new Date();
            const offset = maintenant.getTimezoneOffset();
            return new Date(maintenant.getTime() - offset * 60000).toISOString().split("T")[0];
        }

        async function afficherSuiviStockMedicament(idProduit, nomMedicament) {
            try {
                const { data: mouvements, error } = await dbCloud.from("mouvements_stock").select("*").eq("produit_id", idProduit).order("created_at", { ascending: false });
                if (error) throw error;
                let html = `<div style="padding:15px;"><h3 style="margin-top:0;color:#1e3d2f;">Suivi de stock : ${nomMedicament || ""}</h3><table style="width:100%;border-collapse:collapse;text-align:left;font-size:14px;"><thead><tr style="background:#f4f4f4;"><th style="padding:10px;">Date</th><th style="padding:10px;">Utilisateur</th><th style="padding:10px;">Operation</th><th style="padding:10px;">Qte</th><th style="padding:10px;">Evolution</th></tr></thead><tbody>`;
                if (!mouvements || mouvements.length === 0) {
                    html += "<tr><td colspan='5' style='padding:10px;text-align:center;color:#777;'>Aucun mouvement.</td></tr>";
                } else {
                    mouvements.forEach(m => {
                        html += `<tr style="border-bottom:1px solid #eee;"><td style="padding:10px;">${m.date}</td><td style="padding:10px;"><b>${m.assistant}</b></td><td style="padding:10px;">${m.type}</td><td style="padding:10px;">${m.quantite}</td><td style="padding:10px;font-weight:bold;">${m.stock_avant} -> ${m.stock_apres}</td></tr>`;
                    });
                }
                html += "</tbody></table><button onclick='this.parentElement.parentElement.remove()' style='margin-top:15px;background:#c5221f;color:white;'>Fermer</button></div>";
                const boiteModale = document.createElement("div");
                boiteModale.id = "modal-suivi-stock";
                boiteModale.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:white;box-shadow:0 4px 20px rgba(0,0,0,0.3);border-radius:8px;z-index:10000;max-width:90%;width:600px;max-height:80vh;overflow-y:auto;border-top:5px solid #1e3d2f;";
                boiteModale.innerHTML = html;
                const ancienne = document.getElementById("modal-suivi-stock");
                if (ancienne) ancienne.remove();
                document.body.appendChild(boiteModale);
            } catch (error) {
                console.error("Erreur suivi stock:", error.message);
                alert("Impossible de charger le suivi de stock.");
            }
        }

        async function renderPeremptionAlerts(){const el=document.getElementById('admin-peremption-liste');if(!el)return;const arr=inventaire.filter(p=>p.actif!==false&&p.peremption).map(p=>({...p,j:joursAvantPeremption(p.peremption),val:nombre(p.stock)*nombre(p.pua)})).filter(p=>p.j<=180).sort((a,b)=>a.j-b.j);el.innerHTML=arr.length?arr.slice(0,20).map(p=>`<div style="padding:7px;border-bottom:1px solid #fde68a;display:flex;justify-content:space-between;gap:8px;"><span><b>${escapeHtml(p.nom)}</b><br><small>Exp. ${p.peremption.split('-').reverse().join('/')} · ${nombre(p.stock)} u · ${p.val.toFixed(0)} Fc immobilisés</small></span><b style="color:${p.j<=30?'#dc2626':p.j<=90?'#d97706':'#64748b'};">${p.j<0?'EXPIRÉ':Math.ceil(p.j)+' j'}</b></div>`).join(''):'<p style="color:#718096;">Aucun produit à risque dans les 180 jours.</p>'}

        function initialiserControleVentesDate(){
            const el=document.getElementById('controle-ventes-date'); if(!el)return;
            if(!el.value){ const d=new Date(); d.setDate(d.getDate()-1); el.value=dateLocaleISO(d); }
        }
        async function chargerControleVentesJour(){
            if(!dbCloud||!rolePeutGerer())return;
            const date=document.getElementById('controle-ventes-date')?.value||'';
            const sum=document.getElementById('controle-ventes-summary'), ass=document.getElementById('controle-ventes-assistants'), list=document.getElementById('controle-ventes-list');
            if(!date){alert('Choisissez une date.');return;}
            if(sum)sum.innerHTML='<span style="color:#64748b;">Chargement des ventes de la journée...</span>';
            if(ass)ass.innerHTML=''; if(list)list.innerHTML='';
            try{
                const {data,error}=await dbCloud.rpc('get_sales_control_day',{p_date:date}); if(error)throw error;
                const d=data||{}, rows=Array.isArray(d.movements)?d.movements:[];
                const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
                if(sum)sum.innerHTML=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;"><div style="padding:10px;background:white;border-radius:8px;"><small>Tickets</small><br><b>${Number(d.tickets||0)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Articles vendus</small><br><b>${Number(d.articles||0)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>CA</small><br><b>${money(d.ca)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Assistants</small><br><b>${Number(d.assistants_count||0)}</b></div></div>`;
                const grouped={}; rows.forEach(r=>{const k=String(r.assistant_id||'')+'|'+(r.assistant||'Système');(grouped[k]??=[]).push(r);});
                const groups=Object.entries(grouped).map(([k,v])=>({assistant_id:v[0].assistant_id,assistant:v[0].assistant||'Système',rows:v}));
                if(ass)ass.innerHTML=groups.length?groups.map(g=>`<div style="padding:10px;border:1px solid #e2e8f0;border-radius:10px;margin-bottom:8px;background:#fff;"><b>${g.assistant}</b> · ${g.rows.length} mouvement(s) · ${g.rows.reduce((s,r)=>s+nombre(r.quantite),0)} article(s)</div>`).join(''):'<p style="color:#718096;">Aucune vente validée pour cette date.</p>';
                if(list)list.innerHTML=rows.length?`<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;min-width:760px;"><thead><tr><th style="text-align:left;padding:7px;">Heure</th><th style="text-align:left;padding:7px;">Assistant</th><th style="text-align:left;padding:7px;">Produit</th><th style="padding:7px;">Avant</th><th style="padding:7px;">Vendu</th><th style="padding:7px;">Après</th><th style="padding:7px;">Physique</th><th style="padding:7px;">Écart</th><th style="padding:7px;">Action</th></tr></thead><tbody>${rows.map(r=>`<tr><td style="padding:7px;border-top:1px solid #e2e8f0;">${r.created_at?new Date(r.created_at).toLocaleTimeString('fr-FR'):''}</td><td style="padding:7px;border-top:1px solid #e2e8f0;">${r.assistant||'Système'}</td><td style="padding:7px;border-top:1px solid #e2e8f0;"><b>${r.produit||''}</b><br><small>Ticket ${r.ticket||''}</small></td><td style="padding:7px;border-top:1px solid #e2e8f0;text-align:center;">${nombre(r.stock_avant)}</td><td style="padding:7px;border-top:1px solid #e2e8f0;text-align:center;">${nombre(r.quantite)}</td><td style="padding:7px;border-top:1px solid #e2e8f0;text-align:center;font-weight:700;">${nombre(r.stock_apres)}</td><td style="padding:7px;border-top:1px solid #e2e8f0;"><input type="number" min="0" step="any" id="phys-${r.id}" value="${nombre(r.stock_physique??r.stock_apres)}" style="width:80px;margin:0;" ${r.stock_corrige?'disabled':''}></td><td id="ecart-${r.id}" style="padding:7px;border-top:1px solid #e2e8f0;text-align:center;">${nombre(r.ecart??0).toLocaleString('fr-FR')}</td><td style="padding:7px;border-top:1px solid #e2e8f0;">${r.controle_id?(r.stock_corrige?'<span style="color:#15803d;font-weight:700;">Stock corrigé</span>':`<button type="button" style="width:auto;padding:5px 8px;" onclick="enregistrerPointageVente(${Number(r.id)},${Number(r.produit_id)},${Number(r.stock_apres)},${Number(r.quantite)},${JSON.stringify(String(r.assistant||'Système'))},${JSON.stringify(String(r.produit||''))},${JSON.stringify(String(date))})">Mettre à jour l’écart</button> <button type="button" style="width:auto;padding:5px 8px;background:#b45309;" onclick="corrigerStockDepuisControle(${Number(r.controle_id)})">Corriger stock</button>`):`<button type="button" style="width:auto;padding:5px 8px;" onclick="enregistrerPointageVente(${Number(r.id)},${Number(r.produit_id)},${Number(r.stock_apres)},${Number(r.quantite)},${JSON.stringify(String(r.assistant||'Système'))},${JSON.stringify(String(r.produit||''))},${JSON.stringify(String(date))})">✓ Pointer</button>`}</td></tr>`).join('')}</tbody></table></div>`:'<p style="color:#718096;">Aucun mouvement de vente à contrôler.</p>';
                rows.forEach(r=>{const inp=document.getElementById('phys-'+r.id);const out=document.getElementById('ecart-'+r.id);if(inp&&out)inp.addEventListener('input',()=>{out.textContent=(Number(inp.value||0)-nombre(r.stock_apres)).toLocaleString('fr-FR');});});
            }catch(e){console.error(e);if(sum)sum.innerHTML=`<span style="color:#b91c1c;">Erreur : ${e.message}</span>`;}
        }
        async function enregistrerPointageVente(mouvementId,produitId,stockAttendu,quantiteVendue,assistant,produit,dateVente){
            const input=document.getElementById('phys-'+mouvementId); const stockPhysique=Number(input?.value);
            if(!Number.isFinite(stockPhysique)||stockPhysique<0){alert('Stock physique invalide.');return;}
            try{
                const {data,error}=await dbCloud.rpc('enregistrer_controle_vente',{p_mouvement_id:mouvementId,p_produit_id:produitId,p_vente_date:dateVente,p_assistant_id:null,p_assistant:assistant,p_produit_nom:produit,p_quantite_vendue:quantiteVendue,p_stock_attendu:stockAttendu,p_stock_physique:stockPhysique});
                if(error)throw error;
                const out=document.getElementById('ecart-'+mouvementId); if(out)out.textContent=(stockPhysique-stockAttendu).toLocaleString('fr-FR');
                await chargerControleVentesJour();
                alert(stockPhysique===stockAttendu?'Pointage enregistré : stock conforme.':'Écart enregistré. Le stock système n’a pas encore été modifié. Utilisez « Corriger stock » après vérification.');
            }catch(e){alert('Impossible d’enregistrer le pointage : '+e.message);}
        }

        async function corrigerStockDepuisControle(controleId){
            if(!controleId){alert('Identifiant de contrôle manquant. Rechargez le pointage puis réessayez.');return;}
            if(!confirm('Confirmer la correction du stock à partir de l’écart pointé ? La correction sera ajoutée au stock actuel afin de préserver les ventes et réapprovisionnements intervenus depuis la date contrôlée.'))return;
            try{
                const {data,error}=await dbCloud.rpc('corriger_stock_controle_vente',{p_controle_id:controleId,p_observation:'Correction depuis le contrôle physique des ventes'});
                if(error)throw error;
                await Promise.all([chargerControleVentesJour(), chargerMouvementsCaisse(true)]);
                if(typeof chargerInventaire==='function')await chargerInventaire();
                alert(`Stock corrigé. Variation appliquée : ${Number(data?.ecart||0).toLocaleString('fr-FR')} unité(s). Stock actuel après correction : ${Number(data?.stock_apres||0).toLocaleString('fr-FR')}.`);
            }catch(e){alert('Correction refusée : '+(e?.message||e));}
        }

        async function openAdminSubSection(sectionId) {
            document.getElementById("admin-main-menu-grid").style.display = "none";
            document.querySelectorAll(".admin-section").forEach(sec => sec.style.display = "none");
            document.getElementById(sectionId).style.display = "block";
            document.getElementById("btn-back-to-grid").style.display = "block";
            if (sectionId === "sub-admin-finances") {
                initialiserPeriodeFinance();
                requestAnimationFrame(() => chargerFinanceDashboard());
                initialiserDateRapportJournalier();
            }
            else if (sectionId === "sub-admin-controle-ventes") {
                initialiserControleVentesDate();
                requestAnimationFrame(() => chargerControleVentesJour());
            }
            else if (sectionId === "sub-admin-logistique") {
                await renderRupturesStock();
                await renderPeremptionAlerts();
                await renderRepertoireManquants();
                await afficherInventaireEnCours();
                await chargerHistoriqueInventaires();
            }
            else if (sectionId === "sub-admin-parametres") { peuplerChampsConfig(); renderSeuilsStockParCategorie(); }
            window.scrollTo({ top: 0, behavior: "smooth" });
        }

        function closeAdminSubSection() {
            document.querySelectorAll(".admin-section").forEach(sec => sec.style.display = "none");
            document.getElementById("btn-back-to-grid").style.display = "none";
            document.getElementById("admin-main-menu-grid").style.display = "grid";
        }

        async function chargerInfosPharmacie() {
            if (!dbCloud || !TENANT_ID) return;
            const { data, error } = await dbCloud.from("parametres_pharmacie").select("*").eq("tenant_id", TENANT_ID).maybeSingle();
            if (error) { console.error("Erreur paramètres pharmacie :", error); return; }
            if (!data) return;
            const setVal = (id, value) => { const el = document.getElementById(id); if (el) el.value = value || ""; };
            setVal("pharmacy-name-input", data.nom);
            setVal("pharmacy-address", data.adresse);
            setVal("pharmacy-phone", data.telephone);
            setVal("pharmacy-email", data.email);
            setVal("pharmacy-rccm", data.rccm);
            setVal("pharmacy-slogan", data.slogan);
            await chargerSeuilStockCritique();
            const preview = document.getElementById("logo-preview");
            if (preview) preview.innerHTML = data.logo_url ? `<img src="${data.logo_url}" style="width:120px;height:120px;object-fit:contain;border-radius:10px;border:1px solid #ddd;padding:6px;background:white;">` : "";
        }

        async function sauvegarderInfosPharmacie() {
            if (!dbCloud || !TENANT_ID) { alert("Session Supabase non initialisée."); return; }
            const nom = document.getElementById("pharmacy-name-input").value.trim();
            const adresse = document.getElementById("pharmacy-address").value.trim();
            const telephone = document.getElementById("pharmacy-phone").value.trim();
            const email = document.getElementById("pharmacy-email").value.trim();
            const rccm = document.getElementById("pharmacy-rccm").value.trim();
            const slogan = document.getElementById("pharmacy-slogan").value.trim();
            let logoUrl = null;

            try {
                const { data: existing, error: existingError } = await dbCloud.from("parametres_pharmacie")
                    .select("id,logo_url")
                    .eq("tenant_id", TENANT_ID)
                    .maybeSingle();
                if (existingError) throw existingError;
                logoUrl = existing ? existing.logo_url : null;

                const inputLogo = document.getElementById("pharmacy-logo");
                if (inputLogo && inputLogo.files && inputLogo.files.length > 0) {
                    const fichier = inputLogo.files[0];
                    const safeName = fichier.name.replace(/[^a-zA-Z0-9._-]/g, "_");
                    const nomFichier = `${TENANT_ID}/${Date.now()}_${safeName}`;
                    const { error: uploadError } = await dbCloud.storage.from("logos").upload(nomFichier, fichier, { upsert: true, contentType: fichier.type || undefined });
                    if (uploadError) throw new Error("Erreur upload logo : " + uploadError.message + ". Vérifiez que le bucket public 'logos' existe.");
                    const { data: publicData } = dbCloud.storage.from("logos").getPublicUrl(nomFichier);
                    logoUrl = publicData.publicUrl;
                }

                const payload = { nom, adresse, telephone, email, rccm, slogan, logo_url: logoUrl || "", tenant_id: TENANT_ID };
                if (existing) {
                    const { error } = await dbCloud.from("parametres_pharmacie").update(payload).eq("id", existing.id).eq("tenant_id", TENANT_ID);
                    if (error) throw error;
                } else {
                    const { error } = await dbCloud.from("parametres_pharmacie").insert([payload]);
                    if (error) throw error;
                }
                alert("Informations de la pharmacie enregistrées.");
                await chargerInfosPharmacie();
            } catch (error) {
                console.error("Erreur sauvegarde pharmacie :", error);
                alert(error.message || String(error));
            }
        }

        async function exporterDonnees() {
            try {
                const inv = await lireToutesLesLignes(() => dbCloud.from("inventaire").select("*").order("id", { ascending: true }));
                const ventes = await lireToutesLesLignes(() => dbCloud.from("historique_ventes").select("*").order("id", { ascending: true }));
                const mouv = await lireToutesLesLignes(() => dbCloud.from("mouvements_stock").select("*").order("id", { ascending: true }));
                const { data: users } = await dbCloud.from("utilisateurs").select("*");
                const sauvegarde = { version:1, date:new Date().toISOString(), inventaire:inv, historique_ventes:ventes, mouvements_stock:mouv, utilisateurs:users };
                const blob = new Blob([JSON.stringify(sauvegarde, null, 2)], { type:"application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url; a.download = "PharmaSys_Sauvegarde_" + new Date().toISOString().replace(/[:.]/g,"-") + ".json";
                document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
                alert("Sauvegarde exportee.");
            } catch (e) { console.error(e); alert("Erreur : " + e.message); }
        }

        async function importerDonnees(event) {
            const fichier = event.target.files[0];
            if (!fichier) return;
            if (!confirm("Toutes les donnees actuelles seront remplacees. Continuer ?")) { event.target.value = ""; return; }
            try {
                await exporterDonnees();
                const texte = await fichier.text();
                const sauvegarde = JSON.parse(texte);
                if (!sauvegarde.inventaire || !sauvegarde.historique_ventes) throw new Error("Fichier invalide.");
                await dbCloud.from("historique_ventes").delete().neq("id","");
                await dbCloud.from("mouvements_stock").delete().gt("id",0);
                await dbCloud.from("utilisateurs").delete().gt("id",0);
                await dbCloud.from("inventaire").delete().gt("id",0);
                if (sauvegarde.inventaire.length) { sauvegarde.inventaire.forEach(r => r.tenant_id = TENANT_ID); await dbCloud.from("inventaire").insert(sauvegarde.inventaire); }
                if (sauvegarde.utilisateurs && sauvegarde.utilisateurs.length) { sauvegarde.utilisateurs.forEach(r => r.tenant_id = TENANT_ID); await dbCloud.from("utilisateurs").insert(sauvegarde.utilisateurs); }
                if (sauvegarde.historique_ventes.length) { sauvegarde.historique_ventes.forEach(r => r.tenant_id = TENANT_ID); await dbCloud.from("historique_ventes").insert(sauvegarde.historique_ventes); }
                if (sauvegarde.mouvements_stock && sauvegarde.mouvements_stock.length) { sauvegarde.mouvements_stock.forEach(r => r.tenant_id = TENANT_ID); await dbCloud.from("mouvements_stock").insert(sauvegarde.mouvements_stock); }
                await chargerDonnees();
                alert("Donnees restaurees.");
            } catch (err) { console.error(err); alert("Restauration echouee : " + err.message); }
            event.target.value = "";
        }

        async function reinitialiserVentesCloud() {
            if (!utilisateurConnecte || !['admin','Administrateur'].includes(utilisateurConnecte.role)) { alert('Seul l administrateur peut réinitialiser les historiques.'); return; }
            if (!confirm('ATTENTION : cette opération supprime les ventes, tickets, lignes, historique des mouvements et toutes les données financières du tenant. Les médicaments, le stock, les clients, les utilisateurs et les paramètres sont conservés. Continuer ?')) return;
            const codeSecu = prompt('Saisir votre code administrateur pour confirmer :');
            if (codeSecu !== utilisateurConnecte.code) { alert('Code secret incorrect.'); return; }
            try {
                if (!reseauDisponible()) throw new Error('Cette opération critique nécessite une connexion Internet. Désactivez le mode hors connexion pour continuer.');
                const { data, error } = await dbCloud.rpc('reinitialiser_historique_systeme');
                if (error) throw error;
                if (!data || data.success !== true) throw new Error(data?.message || 'Réinitialisation non confirmée.');
                await idbClearOperations();
                offlineOperations=[];
                await chargerFileOffline();
                await chargerDonnees();
                await chargerFinanceDashboard();
                alert('Historique des ventes, tickets et données financières réinitialisés. Médicaments, stock et paramètres conservés.');
            } catch (err) { console.error(err); alert('Erreur lors de la réinitialisation : ' + (err.message || err)); }
        }

        async function enregistrerMouvementCloud(type, produit, quantite, avant, apres, observation, ticket) {
            const maintenant = new Date();
            const fragments = maintenant.toLocaleDateString("fr-FR").split("/");
            const dateFormateeFr = fragments[0] + "/" + fragments[1] + "/" + fragments[2] + " " + maintenant.toLocaleTimeString("fr-FR");
            const mouvement = { date:dateFormateeFr, created_at:maintenant.toISOString(), assistant:utilisateurConnecte.nom, produit_id:Number(produit.id), produit:produit.nom, type:type, quantite:nombre(quantite), stock_avant:nombre(avant), stock_apres:nombre(apres), observation:observation||"", ticket:ticket||null, tenant_id:TENANT_ID };
            const { error } = await dbCloud.from("mouvements_stock").insert([mouvement]);
            if (error) { console.error(error); alert("Erreur mouvements : " + error.message); return false; }
            return true;
        }

        async function saveUserCloud() {
            const idEdit = document.getElementById("user-id-edit").value;
            const nom = document.getElementById("user-name").value.trim();
            const code = document.getElementById("user-code").value.trim();
            const role = document.getElementById("user-role").value;
            if (!nom || !code) { alert("Veuillez remplir le nom et le code."); return; }
            const id = idEdit ? parseInt(idEdit, 10) : null;
            try {
                const payload = { nom:nom, code:code, role:role, actif:true, tenant_id:TENANT_ID };
                if (id !== null) payload.id = id;
                const { error } = await dbCloud.from("utilisateurs").upsert([payload]);
                if (error) throw error;
                alert("Utilisateur enregistre.");
                clearUserForm();
                await chargerDonnees();
            } catch (err) { alert("Erreur : " + err.message); }
        }

        async function toggleUserStatus(id, currentStatus) {
            await dbCloud.from("utilisateurs").update({ actif: !currentStatus }).eq("id", id);
            await chargerDonnees();
        }

        async function deleteUserCloud(id) {
            if (id === 99) { alert("Impossible de supprimer l Administrateur principal."); return; }
            if (confirm("Confirmer la suppression ?")) {
                await dbCloud.from("utilisateurs").delete().eq("id", id);
                await chargerDonnees();
            }
        }

        function editUserForm(id, nom, code, role) {
            document.getElementById("user-id-edit").value = id;
            document.getElementById("user-name").value = nom;
            document.getElementById("user-code").value = code;
            document.getElementById("user-role").value = role;
        }

        function clearUserForm() {
            const idEdit = document.getElementById("user-id-edit");
            const nameInput = document.getElementById("user-name");
            const codeInput = document.getElementById("user-code");
            const roleSelect = document.getElementById("user-role");
            if (idEdit) idEdit.value = "";
            if (nameInput) nameInput.value = "";
            if (codeInput) { codeInput.value = ""; codeInput.setAttribute("type","password"); }
            if (roleSelect) roleSelect.value = "assistant";
        }

        function renderUsersList() {
            const container = document.getElementById("admin-users-list");
            if (!container) return;
            if (!listeUtilisateurs || listeUtilisateurs.length === 0) {
                container.innerHTML = "<p style='color:#718096;text-align:center;padding:10px;'>Aucun personnel.</p>";
                return;
            }
            container.innerHTML = listeUtilisateurs.map(u => {
                const statusLabel = u.actif ? "Actif" : "Bloque";
                return `<div class="list-item" style="font-size:0.85rem;background:#f1f5f9;padding:8px;margin-bottom:5px;border-radius:6px;"><div><b>${u.nom}</b> (${u.role.toUpperCase()})<br><small>Code: **** | ${statusLabel}</small></div><div style="display:flex;gap:4px;"><button onclick='editUserForm(${u.id}, ${JSON.stringify(u.nom)}, ${JSON.stringify(u.code)}, ${JSON.stringify(u.role)})' style="width:auto;padding:6px 10px;font-size:0.75rem;background:var(--accent-blue);">Edit</button><button onclick='toggleUserStatus(${u.id}, ${u.actif})' style="width:auto;padding:6px 10px;font-size:0.75rem;" class="${u.actif ? "btn-secondary" : "btn-accent"}">${u.actif ? "Bloquer" : "Activer"}</button><button onclick='deleteUserCloud(${u.id})' style="width:auto;padding:6px 10px;font-size:0.75rem;background:var(--danger);">X</button></div></div>`;
            }).join("");
        }

        function renderReappLog() {
            const container = document.getElementById("admin-reapp-log");
            if (!container) return;
            const reapps = mouvementsStock.filter(m => m.type === "REAPPRO");
            if (reapps.length === 0) { container.innerHTML = "<p style='color:#718096;text-align:center;'>Aucun reapprovisionnement.</p>"; return; }
            container.innerHTML = reapps.map(r => {
                // Database values are untrusted text; escape before HTML insertion.
                const produit = escapeHtml(r.produit);
                const date = escapeHtml(r.date);
                const assistant = escapeHtml(r.assistant);
                const quantite = Number.isFinite(Number(r.quantite)) ? Number(r.quantite) : 0;
                return `<div class="list-item" style="font-size:0.85rem;background:#fffbeb;border-left:3px solid var(--warning);padding:8px;margin-bottom:5px;"><div><b>${produit}</b><br><small>Le ${date}</small><br>Auteur : <b>${assistant}</b></div><div style="text-align:right;"><span style="color:#b45309;font-weight:bold;">+ ${quantite} u.</span></div></div>`;
            }).join("");
        }

        function normaliserCategorieStock(categorie) {
            const c = String(categorie || "Non classé").trim();
            return c || "Non classé";
        }
        function getSeuilStockCategorie(categorie) {
            const key = normaliserCategorieStock(categorie).toLowerCase();
            const value = stockAlertThresholdsByCategory[key];
            return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 2;
        }
        function stockEstCritique(stock, categorie) {
            const qte = nombre(stock);
            if (qte <= 0) return true;
            return qte <= getSeuilStockCategorie(categorie);
        }
        function seuilStockTexte(categorie) {
            const seuil = getSeuilStockCategorie(categorie);
            return seuil > 0 ? String(seuil) : "aucun seuil";
        }
        async function chargerSeuilStockCritique() {
            if (!dbCloud || !TENANT_ID) return;
            try {
                const { data, error } = await dbCloud.from("seuils_stock_categories").select("categorie,seuil").eq("tenant_id", TENANT_ID);
                if (error) throw error;
                stockAlertThresholdsByCategory = {};
                (data || []).forEach(row => { stockAlertThresholdsByCategory[normaliserCategorieStock(row.categorie).toLowerCase()] = Math.max(0, Number(row.seuil) || 0); });
                renderSeuilsStockParCategorie();
                renderRupturesStock();
                renderAlphabeticalCatalog();
            } catch (e) {
                console.warn("Seuils stock par catégorie : valeurs par défaut utilisées", e);
                stockAlertThresholdsByCategory = {};
                renderSeuilsStockParCategorie();
            }
        }
        function renderSeuilsStockParCategorie() {
            const container = document.getElementById("settings-stock-category-thresholds");
            if (!container) return;
            // La liste doit inclure les catégories configurées même si aucun produit actif
            // n'y est encore affecté. Avant ce correctif, seule « Non classé » apparaissait
            // fréquemment dans les seuils lorsqu'une catégorie venait d'être créée.
            const categoriesMap = new Map();
            [
                ...(productCategories || []).map(normaliserCategorieStock),
                ...((inventaire || []).filter(p => p.actif !== false).map(p => normaliserCategorieStock(p.categorie)))
            ].forEach(cat => {
                const label = normaliserCategorieStock(cat);
                const key = label.toLocaleLowerCase('fr-FR');
                if (!categoriesMap.has(key)) categoriesMap.set(key, label);
            });
            const categories = [...categoriesMap.values()].sort((a,b) => a.localeCompare(b, "fr"));
            if (!categories.length) { container.innerHTML = "<p style='color:#64748b;'>Aucune catégorie trouvée. Ajoutez d'abord une catégorie aux articles.</p>"; return; }
            container.innerHTML = categories.map(cat => {
                const key = cat.toLowerCase();
                const seuil = Object.prototype.hasOwnProperty.call(stockAlertThresholdsByCategory, key) ? stockAlertThresholdsByCategory[key] : 2;
                return `<div style="display:flex;align-items:center;gap:10px;margin:8px 0;padding:8px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;"><div style="flex:1;font-weight:bold;">${cat}</div><label style="font-size:.8rem;color:#64748b;">Seuil</label><input type="number" min="0" step="1" data-stock-category="${cat.replace(/&/g,'&amp;').replace(/"/g,'&quot;')}" value="${seuil}" style="max-width:90px;margin:0;"></div>`;
            }).join("");
        }
        async function sauvegarderSeuilsStockParCategorie() {
            if (!dbCloud || !TENANT_ID) { alert("Session Supabase non initialisée."); return; }
            const inputs = [...document.querySelectorAll("#settings-stock-category-thresholds input[data-stock-category]")];
            if (!inputs.length) { alert("Aucune catégorie à configurer."); return; }
            try {
                const rows = inputs.map(input => {
                    const categorie = normaliserCategorieStock(input.getAttribute("data-stock-category"));
                    const seuil = Number(input.value);
                    if (!Number.isFinite(seuil) || seuil < 0) throw new Error("Le seuil de « " + categorie + " » doit être supérieur ou égal à 0.");
                    return { tenant_id: TENANT_ID, categorie, seuil: Math.floor(seuil) };
                });
                const { error } = await dbCloud.from("seuils_stock_categories").upsert(rows, { onConflict: "tenant_id,categorie" });
                if (error) throw error;
                stockAlertThresholdsByCategory = {};
                rows.forEach(row => { stockAlertThresholdsByCategory[row.categorie.toLowerCase()] = row.seuil; });
                renderSeuilsStockParCategorie();
                renderRupturesStock();
                renderAlphabeticalCatalog();
                alert("Les seuils d'alerte par catégorie ont été enregistrés.");
            } catch (e) { alert("Impossible d'enregistrer les seuils : " + (e.message || e)); }
        }

        function renderRupturesStock() {
            const container = document.getElementById("admin-ruptures-liste");
            if (!container) return;
            const articlesCritiques = inventaire.filter(p => p.actif !== false && stockEstCritique(p.stock, p.categorie));
            if (articlesCritiques.length === 0) { container.innerHTML = "<p style='color:#047857;text-align:center;padding:10px;'>Aucun medicament en rupture.</p>"; return; }
            container.innerHTML = articlesCritiques.map(p => {
                const qte = nombre(p.stock);
                const badgeText = qte === 0 ? "EPUISE" : qte + " restant";
                const badgeStyle = qte === 0 ? "background:#7f1d1d;color:#fff;" : "background:#b45309;color:#fff;";
                return `<div class="list-item" style="font-size:0.85rem;background:#fff;border-left:4px solid ${qte === 0 ? "var(--danger)" : "var(--warning)"};padding:8px 12px;margin-bottom:5px;border-radius:4px;cursor:pointer;" onclick='selectProduct(${p.id}, "adm")'><div><b>${p.nom}</b><br><small style="color:#64748b;">Catégorie : ${normaliserCategorieStock(p.categorie)} · Seuil : ${seuilStockTexte(p.categorie)}</small></div><span class="badge" style="${badgeStyle}">${badgeText}</span></div>`;
            }).join("");
        }

        function toggleRepertoireManquants() {
            const zone = document.getElementById("zone-repertoire-manquants");
            const btn = document.getElementById("btn-toggle-rep");
            if (zone.style.display === "none") { zone.style.display = "block"; btn.innerText = "Masquer"; renderRepertoireManquants(); }
            else { zone.style.display = "none"; btn.innerText = "Afficher"; }
        }

        function badgeStatut(statut) {
            const styles = {
                "RESOLU": "background:#dcfce7;color:#166534;",
                "JUSTIFIE": "background:#dbeafe;color:#1d4ed8;",
                "A_SUIVRE": "background:#f3e8ff;color:#7e22ce;",
                "CONFORME": "background:#dcfce7;color:#166534;",
                "CORRIGE": "background:#e0f2fe;color:#075985;"
            };
            const labels = { "RESOLU": "Resolu", "JUSTIFIE": "Justifie", "A_SUIVRE": "A suivre", "CONFORME": "Conforme", "CORRIGE": "Corrigé" };
            const s = styles[statut] || "background:#fef3c7;color:#92400e;";
            const l = labels[statut] || "A analyser";
            return `<span style="${s}padding:4px 10px;border-radius:20px;font-size:12px;font-weight:bold;">${l}</span>`;
        }

        async function renderRepertoireManquants() {
            const tbody = document.getElementById("table-body-manquants");
            if (!tbody) return;
            tbody.innerHTML = "";
            const filtreInput = document.getElementById("filter-manquants");
            const filtreTexte = filtreInput ? filtreInput.value.toLowerCase().trim() : "";
            let data = null, error = null;
            try { data = await lireToutesLesLignes(() => dbCloud.from("controles_inventaire_derniers").select("*").neq("ecart",0).order("date_controle",{ascending:false}).order("id",{ascending:false})); } catch (e) { error = e; }
            if (error) { console.error(error); tbody.innerHTML = "<tr><td colspan='9'>Erreur</td></tr>"; return; }
            let ecarts = data || [];
            const pertes = ecarts.filter(c => Number(c.ecart) < 0).reduce((s,c) => s + Math.abs(Number(c.valeur_ecart||0)),0);
            const surplus = ecarts.filter(c => Number(c.ecart) > 0).reduce((s,c) => s + Number(c.valeur_ecart||0),0);
            const totalControles = ecarts.length;
            const aAnalyser = ecarts.filter(c => c.statut === "A_ANALYSER").length;
            const elP = document.getElementById("kpi-pertes"); if (elP) elP.innerText = nombre(pertes) + " Fc";
            const elS = document.getElementById("kpi-surplus"); if (elS) elS.innerText = nombre(surplus) + " Fc";
            const elC = document.getElementById("kpi-controles"); if (elC) elC.innerText = totalControles;
            const elA = document.getElementById("kpi-analyser"); if (elA) elA.innerText = aAnalyser;
            if (filtreTexte) ecarts = ecarts.filter(c => c.produit_nom.toLowerCase().includes(filtreTexte));
            if (ecarts.length === 0) { tbody.innerHTML = "<tr><td colspan='9'>Aucun ecart.</td></tr>"; return; }
            ecarts.forEach(c => {
                const tr = document.createElement("tr");
                tr.innerHTML = `<td>${new Date(c.date_controle).toLocaleString("fr-FR")}</td><td>${escapeHtml(c.produit_nom)}</td><td>${c.stock_systeme}</td><td>${c.stock_physique}</td><td style="font-weight:bold;color:${c.ecart < 0 ? "var(--danger)" : "var(--success)"};">${c.ecart}</td><td>${c.valeur_ecart||0} Fc</td><td>${badgeStatut(c.statut)}</td><td>${escapeHtml(c.auteur||"")}</td><td><button onclick='ouvrirAnalyseInventaire(${c.id})' style="background:#2563eb;width:auto;padding:5px 10px;">Analyser</button></td>`;
                tbody.appendChild(tr);
            });
        }

        function filtrerCatalogueTableau(texte) {
            filtreTexteTableau = texte.toLowerCase().trim();
            pageActuelle = 0;
            renderAlphabeticalCatalog();
        }

        function changerPage(direction) {
            pageActuelle += direction;
            if (pageActuelle < 0) pageActuelle = 0;
            renderAlphabeticalCatalog();
        }

        let cataloguePeriodeVentes = { type: 'JOUR', debut: null, fin: null };

        function dateLocaleISO(d) { const x = new Date(d); return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0'); }
        function getVentesCataloguePeriode() {
            const now = new Date(); const today = dateLocaleISO(now); let debut=today, fin=today;
            if (cataloguePeriodeVentes.type==='HIER') { const d=new Date(now); d.setDate(d.getDate()-1); debut=fin=dateLocaleISO(d); }
            else if (cataloguePeriodeVentes.type==='SEMAINE') { const d=new Date(now); d.setDate(d.getDate()-6); debut=dateLocaleISO(d); }
            else if (cataloguePeriodeVentes.type==='MOIS') { const d=new Date(now); d.setDate(d.getDate()-29); debut=dateLocaleISO(d); }
            else if (cataloguePeriodeVentes.type==='PERSONNALISE') { debut=cataloguePeriodeVentes.debut||today; fin=cataloguePeriodeVentes.fin||today; }
            return historiqueVentes.filter(v => { const d=String(v.date||'').slice(0,10); return v.statut==='VALIDE' && d>=debut && d<=fin; });
        }
        function setCataloguePeriode(type) {
            cataloguePeriodeVentes.type=type;
            document.querySelectorAll('.catalog-period-btn').forEach(b=>b.classList.toggle('active',b.dataset.period===type));
            const custom=type==='PERSONNALISE';
            document.querySelectorAll('#catalog-date-debut,#catalog-date-fin,#catalog-date-appliquer').forEach(e=>e.style.display=custom?'inline-block':'none');
            if(custom){ const t=dateLocaleISO(new Date()); const a=document.getElementById('catalog-date-debut'), f=document.getElementById('catalog-date-fin'); if(a&&!a.value)a.value=t; if(f&&!f.value)f.value=t; }
            renderAlphabeticalCatalog();
        }
        function appliquerPeriodeCataloguePersonnalisee(){
            const a=document.getElementById('catalog-date-debut'), f=document.getElementById('catalog-date-fin');
            if(!a||!f||!a.value||!f.value) return alert('Veuillez sélectionner les deux dates.');
            if(a.value>f.value) return alert('La date de début doit être antérieure ou égale à la date de fin.');
            cataloguePeriodeVentes.debut=a.value; cataloguePeriodeVentes.fin=f.value; cataloguePeriodeVentes.type='PERSONNALISE'; renderAlphabeticalCatalog();
        }

        function renderAlphabeticalCatalog() {
            const tbodyAst = document.getElementById("catalog-table-body-ast");
            const tbodyAdm = document.getElementById("catalog-table-body-adm");
            const tfootAst = document.getElementById("catalog-table-foot-ast");
            const tfootAdm = document.getElementById("catalog-table-foot-adm");
            if (tbodyAst) tbodyAst.innerHTML = "";
            if (tbodyAdm) tbodyAdm.innerHTML = "";
            if (tfootAst) tfootAst.innerHTML = "";
            if (tfootAdm) tfootAdm.innerHTML = "";
            let listeFiltree = inventaire.filter(p => p.actif !== false);
            if (catalogueCategorieSelectionnee !== 'TOUTES') listeFiltree = listeFiltree.filter(p => produitDansCategorie(p, catalogueCategorieSelectionnee));
            if (filtreTexteTableau !== "") {
                let s = filtreTexteTableau.toLowerCase();
                listeFiltree = listeFiltree.filter(p => [p.nom,p.categorie,p.principe_actif,p.dosage,p.forme].some(v => String(v||'').toLowerCase().includes(s)));
            }
            let sommePuaTot = 0, sommePvuTot = 0, sommePvevo = 0, sommeBeneficesJ = 0;
            listeFiltree.forEach(p => {
                const ventesDuJour = getVentesCataloguePeriode().filter(v => v.produit_id === p.id);
                const qteVendue = ventesDuJour.reduce((acc, v) => acc + nombre(v.quantite || 0), 0);
                sommePuaTot += nombre(p.stock) * nombre(p.pua || 0);
                sommePvuTot += nombre(p.stock) * nombre(p.pvu || 0);
                sommePvevo += qteVendue * nombre(p.pvu || 0);
                sommeBeneficesJ += ventesDuJour.reduce((acc, v) => acc + nombre(v.profit || 0), 0);
            });
            const indexDebut = pageActuelle * produitsParPage;
            const produitsAafficher = listeFiltree.slice(indexDebut, indexDebut + produitsParPage);
            const totalPages = Math.ceil(listeFiltree.length / produitsParPage) || 1;
            const txtPage = "Page " + (pageActuelle + 1) + " / " + totalPages;
            if (document.getElementById("page-indicator-ast")) document.getElementById("page-indicator-ast").innerText = txtPage;
            if (document.getElementById("page-indicator-adm")) document.getElementById("page-indicator-adm").innerText = txtPage;
            let compteurLigne = indexDebut + 1;
            produitsAafficher.forEach(p => {
                const ventesDuJour = getVentesCataloguePeriode().filter(v => v.produit_id === p.id);
                const qteVendue = ventesDuJour.reduce((acc, v) => acc + nombre(v.quantite || 0), 0);
                const beneficeGeneres = ventesDuJour.reduce((acc, v) => acc + nombre(v.profit || 0), 0);
                const puatot = nombre(p.stock) * nombre(p.pua || 0);
                const pvutot = nombre(p.stock) * nombre(p.pvu || 0);
                const pvevo = qteVendue * nombre(p.pvu || 0);
                const estProchePeremption = verifierPeremptionProche(p.peremption);
                const styleNom = estProchePeremption ? "color:#e53e3e;font-weight:bold;" : "";
                const affichageDate = p.peremption ? `<br><small style="color:#718096;">Exp: ${p.peremption.split("-").reverse().join("/")}</small>` : "";
                const statutInv = p.statut_inventaire || "NON_INSPECTE";
                const badgeControle = statutInv === "CORRIGE"
                    ? "<span class='badge' style='background:#E0F2FE;color:#075985;padding:6px 10px;'>🔵 Corrigé</span>"
                    : statutInv === "CONFORME"
                    ? "<span class='badge' style='background:#DCFCE7;color:#166534;padding:6px 10px;'>🟢 Conforme</span>"
                    : statutInv === "A_SURVEILLER"
                        ? "<span class='badge' style='background:#FFEDD5;color:#9A3412;padding:6px 10px;'>🟠 A surveiller</span>"
                        : "<span class='badge' style='background:#E5E7EB;color:#4B5563;padding:6px 10px;'>⚪ Non inspecté</span>";
                let celluleControle = "<td>" + badgeControle + "</td>";
                if (rolePeutGerer()) {
                    const raccourciAnalyse = (statutInv === "A_SURVEILLER" && p.dernier_controle_id)
                        ? `<button onclick='ouvrirAnalyseInventaire(${p.dernier_controle_id});event.stopPropagation();' style="width:auto;margin:0 0 0 4px;padding:4px 8px;font-size:0.8rem;background:#16a34a;">🔍 Analyser</button>`
                        : "";
                    celluleControle = `<td style="white-space:nowrap;"><button onclick='lancerControleInventaire(${p.id});event.stopPropagation();' style="width:auto;margin:0;padding:4px 8px;font-size:0.8rem;background:none;border:none;cursor:pointer;">${badgeControle}</button>${raccourciAnalyse}</td>`;
                }
                const trContent = `<td style="color:#64748b;font-weight:bold;">${compteurLigne}</td><td><span style="${styleNom}">${escapeHtml(p.nom)}</span>${affichageDate}</td><td><small style="color:#475569;">${escapeHtml(normaliserCategorieProduit(p.categorie)||"À classer")}</small></td><td><span class="badge ${stockEstCritique(p.stock, p.categorie) ? "alert" : "ok"}">${nombre(p.stock)}</span></td><td style="color:#3182ce;background:#ebf8ff;">${nombre(p.pua||0)} Fc</td><td style="color:#38a169;background:#f0fff4;">${puatot.toFixed(2).replace(/\.00$/,"")} Fc</td><td style="color:#3182ce;background:#ebf8ff;">${nombre(p.pvu||0)} Fc</td><td style="color:#38a169;background:#f0fff4;">${pvutot.toFixed(2).replace(/\.00$/,"")} Fc</td><td style="color:#3182ce;background:#e2e8f0;">${pvevo.toFixed(2).replace(/\.00$/,"")} Fc<br><small>(${qteVendue} vendus)</small></td><td style="color:#38a169;background:#f0fff4;">${beneficeGeneres} Fc</td>${celluleControle}`;
                if (tbodyAst) {
                    const tr = document.createElement("tr"); tr.className = "clickable-row"; tr.innerHTML = trContent;
                    if (rolePeutGerer()) { tr.style.cursor = "pointer"; tr.onclick = () => { switchScreen("admin"); openAdminSubSection("sub-admin-logistique"); selectProduct(p.id, "adm"); }; }
                    tbodyAst.appendChild(tr);
                }
                if (tbodyAdm) {
                    const tr = document.createElement("tr"); tr.className = "clickable-row"; tr.style.cursor = "pointer"; tr.innerHTML = trContent; tr.onclick = () => { selectProduct(p.id, "adm"); };
                    tbodyAdm.appendChild(tr);
                }
                compteurLigne++;
            });
            const footContent = `<tr class="total-row"><td colspan="2">TOTAL PÉRIODE</td><td>-</td><td>-</td><td style="color:#3182ce;background:#ebf8ff;">-</td><td style="color:#38a169;background:#f0fff4;">${sommePuaTot.toFixed(2).replace(/\.00$/,"")} Fc</td><td style="color:#3182ce;background:#ebf8ff;">-</td><td style="color:#38a169;background:#f0fff4;">${sommePvuTot.toFixed(2).replace(/\.00$/,"")} Fc</td><td style="color:#3182ce;background:#e2e8f0;">${sommePvevo.toFixed(2).replace(/\.00$/,"")} Fc</td><td style="color:#38a169;background:#f0fff4;">${sommeBeneficesJ.toFixed(2).replace(/\.00$/,"")} Fc</td><td>-</td></tr>`;
            if (tfootAst && produitsAafficher.length > 0) tfootAst.innerHTML = footContent;
            if (tfootAdm && produitsAafficher.length > 0) tfootAdm.innerHTML = footContent;
        }

        function lancerControleInventaire(produitId) {
            const producto = inventaire.find(p => p.id == produitId);
            if (!producto) { alert("Produit introuvable"); return; }
            produitControleActuel = producto;
            document.getElementById("controle-modal").style.display = "block";
            document.getElementById("ctrl-produit").innerText = producto.nom;
            document.getElementById("ctrl-stock-theorique").innerText = nombre(producto.stock);
            document.getElementById("ctrl-stock-physique").value = "";
            document.getElementById("ctrl-resultat").style.display = "none";
        }

        function fermerControleInventaire() {
            document.getElementById("controle-modal").style.display = "none";
            produitControleActuel = null;
        }

        let controleEnvoiEnCours = false;
        async function validerControleInventaire() {
            // Anti double-clic : un seul envoi à la fois (évite les contrôles en double).
            if (controleEnvoiEnCours) return;
            controleEnvoiEnCours = true;
            const btnCtrl = document.getElementById("btn-valider-controle"); if (btnCtrl) btnCtrl.disabled = true;
            try { await validerControleInventaireInterne(); }
            finally { controleEnvoiEnCours = false; if (btnCtrl) btnCtrl.disabled = false; }
        }

        async function validerControleInventaireInterne() {
            if (!produitControleActuel) { alert("Aucun produit selectionne"); return; }
            // Un champ vide ne doit jamais compter comme 0 (sinon faux écart = tout le stock).
            const brutStock = String(document.getElementById("ctrl-stock-physique").value || "").trim().replace(",", ".");
            const stockPhysique = Number(brutStock);
            if (brutStock === "" || !Number.isFinite(stockPhysique) || stockPhysique < 0) { alert("Saisissez le stock physique compté (nombre supérieur ou égal à 0)."); return; }
            inventaireActuel = await recupererOuCreerInventaireEnCours();
            if (!inventaireActuel) { alert("Impossible de recuperer l inventaire."); return; }
            const producto = produitControleActuel;
            const stockTheorique = nombre(producto.stock);
            const ecart = stockPhysique - stockTheorique;
            const valeurEcart = ecart * nombre(producto.pua);
            try {
                const payload={p_produit_id:producto.id,p_stock_physique:stockPhysique,p_cause:null,p_observation:"Contrôle tournant",p_auteur:utilisateurConnecte.nom};
                if(!reseauDisponible()){await enqueueOfflineOperation("CONTROLE",payload);fermerControleInventaire();alert("Contrôle enregistré hors-ligne. Il sera synchronisé automatiquement.");return;}
                const { data, error } = await dbCloud.rpc("enregistrer_controle_tournant", payload);
                if (error) throw error;
                if (!data || data.success !== true) throw new Error("Le contrôle n'a pas été confirmé par Supabase.");
                await mettreAJourResumeInventaire(inventaireActuel.id);
                fermerControleInventaire();
                alert(ecart === 0 ? "Controle termine. Stock conforme." : "Ecart detecte. Ajoute aux analyses.");
            } catch (error) { console.error(error); alert("Erreur : " + error.message); }
        }

        async function ouvrirDernierControleProduit(produitId, idClique) {
            try {
                const { data: der, error } = await dbCloud.from("controles_inventaire_derniers").select("id,inventaire_id,date_controle").eq("produit_id", produitId).or("source.is.null,source.neq.VENTE").maybeSingle();
                if (error) throw error;
                if (!der) { alert("Aucun contrôle trouvé pour ce produit."); return; }
                if (idClique && String(der.id) !== String(idClique)) {
                    alert("Ce produit a été recontrôlé depuis (inventaire #" + der.inventaire_id + ", le " + new Date(der.date_controle).toLocaleString("fr-FR") + "). Son dernier contrôle s'ouvre.");
                }
                fermerDetailInventaire();
                await ouvrirAnalyseInventaire(der.id, true);
            } catch (e) { console.error(e); alert("Impossible d'ouvrir le dernier contrôle : " + (e.message || e)); }
        }

        async function ouvrirAnalyseInventaire(id, dejaRedirige) {
            const { data, error } = await dbCloud.from("controles_inventaire").select("*").eq("id", id).single();
            if (error) { console.error(error); alert("Impossible de charger ce controle"); return; }
            // Sécurité : on analyse toujours le DERNIER contrôle du produit (jamais un ancien, même d'un inventaire clôturé).
            if (!dejaRedirige && (data.source || "INVENTAIRE") !== "VENTE") {
                try {
                    const { data: der } = await dbCloud.from("controles_inventaire_derniers").select("id").eq("produit_id", data.produit_id).or("source.is.null,source.neq.VENTE").maybeSingle();
                    if (der && String(der.id) !== String(id)) { alert("Un contrôle plus récent existe pour ce produit : c'est lui qui s'ouvre."); return ouvrirAnalyseInventaire(der.id, true); }
                } catch (_) {}
            }
            controleAnalyseActuel = data;
            document.getElementById("analyse-produit").innerText = data.produit_nom;
            document.getElementById("analyse-systeme").innerText = data.stock_systeme;
            document.getElementById("analyse-reel").innerText = data.stock_physique;
            document.getElementById("analyse-ecart").innerText = data.ecart;
            document.getElementById("analyse-valeur").innerText = data.valeur_ecart + " Fc";
            let ajusteApres = false;
            if (!data.stock_corrige) {
                try {
                    const { data: mv } = await dbCloud.from("mouvements_stock").select("id").eq("produit_id", data.produit_id).in("type", ["AJUSTEMENT","AJUSTEMENT_INVENTAIRE"]).gt("created_at", data.date_controle).limit(1);
                    ajusteApres = !!(mv && mv.length);
                } catch (_) {}
            }
            const prodLocal = inventaire.find(p => String(p.id) === String(data.produit_id));
            const elActuel = document.getElementById("analyse-actuel"), elApres = document.getElementById("analyse-apres"), elAlerte = document.getElementById("analyse-alerte");
            if (!prodLocal) { elActuel.innerText = "-"; elApres.innerText = "-"; elAlerte.style.display = "none"; }
            else {
                const stockActuel = nombre(prodLocal.stock);
                elActuel.innerText = stockActuel;
                elApres.innerText = Math.max(0, stockActuel + nombre(data.ecart));
                const aBouge = Math.abs(stockActuel - nombre(data.stock_systeme)) > 0.0001;
                elAlerte.style.display = (aBouge && !data.stock_corrige) ? "block" : "none";
                elAlerte.innerText = "Le stock a changé depuis le comptage (ventes ou entrées). La correction applique seulement l'écart de " + data.ecart + ", elle ne remplace pas le stock par le chiffre compté.";
            }
            document.getElementById("analyse-cause").value = data.cause || "Erreur de comptage";
            document.getElementById("analyse-observation").value = data.observation || "";
            document.getElementById("analyse-statut").value = data.statut || "A_SUIVRE";
            const selectAction = document.getElementById("analyse-action-stock");
            selectAction.value = data.stock_corrige ? "CONSERVER" : "CORRIGER";
            selectAction.disabled = !!data.stock_corrige || ajusteApres;
            if (ajusteApres) {
                selectAction.value = "CONSERVER";
                elAlerte.style.display = "block";
                elAlerte.innerHTML = "Le stock de ce produit a déjà été ajusté après ce comptage : la correction est bloquée pour ne pas fausser le stock. Refaites un contrôle du produit.<br><button onclick=\"fermerAnalyseInventaire();lancerControleInventaire(" + Number(data.produit_id) + ")\" style=\"width:auto;margin-top:8px;padding:6px 12px;font-size:.85rem;\">Refaire le contrôle</button>";
            }
            document.getElementById("analyse-inventaire-modal").style.display = "block";
        }

        function fermerAnalyseInventaire() {
            document.getElementById("analyse-inventaire-modal").style.display = "none";
            controleAnalyseActuel = null;
        }

        async function enregistrerAnalyseInventaire() {
            if (!controleAnalyseActuel) { alert("Aucun controle selectionne"); return; }
            const btn = document.querySelector("#analyse-inventaire-modal button[onclick=\"enregistrerAnalyseInventaire()\"]");
            if (btn && btn.disabled) return;
            if (btn) { btn.disabled = true; btn.dataset.originalText = btn.innerText; btn.innerText = "Enregistrement..."; }
            try {
                const cause = document.getElementById("analyse-cause").value;
                const observation = document.getElementById("analyse-observation").value;
                const statut = document.getElementById("analyse-statut").value;
                const actionStock = document.getElementById("analyse-action-stock").value;
                const payload={p_controle_id:controleAnalyseActuel.id,p_cause:cause,p_observation:observation,p_statut:statut,p_corriger_stock:actionStock === "CORRIGER"};
                if(!reseauDisponible()){await enqueueOfflineOperation("ANALYSE_CONTROLE",payload);alert("Analyse enregistrée hors-ligne. Elle sera synchronisée automatiquement.");fermerAnalyseInventaire();return;}
                const { data, error } = await dbCloud.rpc("traiter_controle_tournant", payload);
                if (error) throw error;
                if (!data || data.success !== true) throw new Error("La correction n'a pas été confirmée par Supabase.");
                alert("Analyse enregistree.");
                fermerAnalyseInventaire();
                await chargerDonnees();
            } catch (error) {
                console.error(error);
                alert("Erreur : " + (error.message || error));
            } finally {
                if (btn) { btn.disabled = false; btn.innerText = btn.dataset.originalText || "Enregistrer"; }
            }
        }

        async function recupererOuCreerInventaireEnCours() {
            const { data: inventaireOuvert, error } = await dbCloud.from("inventaires").select("*").eq("statut","EN_COURS").order("date_inventaire",{ascending:false}).limit(1);
            if (error) console.error(error);
            if (inventaireOuvert && inventaireOuvert.length > 0) { inventaireActuel = inventaireOuvert[0]; return inventaireActuel; }
            const { data: nouveau, error: erreurCreation } = await dbCloud.from("inventaires").insert([{ auteur: utilisateurConnecte.nom, statut: "EN_COURS", tenant_id:TENANT_ID }]).select().single();
            if (erreurCreation) { console.error(erreurCreation); alert("Impossible de creer un inventaire."); return null; }
            inventaireActuel = nouveau;
            return inventaireActuel;
        }

        async function mettreAJourResumeInventaire(inventaireId) {
            const { count: totalActifs } = await dbCloud.from("inventaire").select("*",{count:"exact",head:true}).eq("actif",true);
            const { data: controles } = await dbCloud.from("controles_inventaire").select("produit_id,ecart,valeur_ecart").eq("inventaire_id",inventaireId).is("remplace_par",null);
            const listeControles = controles || [];
            const produitsControlesUniques = [...new Set(listeControles.map(c => c.produit_id))];
            const nbControles = produitsControlesUniques.length;
            const nbEcarts = listeControles.filter(c => Number(c.ecart) !== 0).length;
            const pertes = listeControles.filter(c => Number(c.ecart) < 0).reduce((s,c) => s + Math.abs(Number(c.valeur_ecart||0)),0);
            const surplus = listeControles.filter(c => Number(c.ecart) > 0).reduce((s,c) => s + Number(c.valeur_ecart||0),0);
            const avancement = totalActifs > 0 ? Number(((nbControles / totalActifs) * 100).toFixed(2)) : 0;
            let nouveauStatut = "EN_COURS";
            let dateCloture = null;
            if (nbControles >= totalActifs && totalActifs > 0) { nouveauStatut = "CLOTURE"; dateCloture = new Date().toISOString(); }
            await dbCloud.from("inventaires").update({ nb_produits_actifs:totalActifs, nb_produits_controles:nbControles, avancement:avancement, nb_ecarts:nbEcarts, pertes:pertes, surplus:surplus, statut:nouveauStatut, date_cloture:dateCloture }).eq("id",inventaireId);
        }

        async function chargerDonneesInventaire(id) {
            const { data: inv, error } = await dbCloud.from("inventaires").select("*").eq("id",id).single();
            if (error) throw error;
            const { data: controles, error: errC } = await dbCloud.from("controles_inventaire").select("*").eq("inventaire_id",id).order("date_controle",{ascending:true});
            if (errC) throw errC;
            return { inventaire: inv, controles: controles || [] };
        }

        async function voirInventaire(id) {
            const modal = document.getElementById("modal-detail-inventaire");
            const contenu = document.getElementById("contenu-detail-inventaire");
            contenu.innerHTML = "Chargement...";
            modal.style.display = "block";
            let inv, controles;
            try { const d = await chargerDonneesInventaire(id); inv = d.inventaire; controles = d.controles; }
            catch(e) { contenu.innerHTML = "Impossible de charger."; return; }
            const pourcentage = inv.nb_produits_actifs > 0 ? Math.round((inv.nb_produits_controles / inv.nb_produits_actifs) * 100) : 0;
            let html = `<div style="margin-bottom:20px;"><div style="font-size:24px;font-weight:bold;color:#065f46;">Inventaire #${inv.id}</div><div style="line-height:1.8;color:#555;"><div>Auteur : <b>${escapeHtml(inv.auteur)}</b></div><div>Debut : ${new Date(inv.date_inventaire).toLocaleString("fr-FR")}</div><div>Fin : ${inv.date_cloture ? new Date(inv.date_cloture).toLocaleString("fr-FR") : "En cours"}</div></div></div>`;
            html += `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:20px;"><div class="card" style="text-align:center;"><div style="font-size:24px;font-weight:bold;">${inv.nb_produits_actifs||0}</div><div>Actifs</div></div><div class="card" style="text-align:center;"><div style="font-size:24px;font-weight:bold;">${inv.nb_produits_controles||0}</div><div>Controles</div></div><div class="card" style="text-align:center;"><div style="font-size:24px;font-weight:bold;">${inv.nb_ecarts||0}</div><div>Ecarts</div></div></div>`;
            html += `<div style="margin-bottom:15px;"><div style="display:flex;justify-content:space-between;font-weight:bold;margin-bottom:6px;"><span>Progression</span><span>${pourcentage}%</span></div><div style="height:16px;background:#e5e7eb;border-radius:10px;overflow:hidden;"><div style="width:${pourcentage}%;height:100%;background:#16a34a;"></div></div></div>`;
            html += "<div style='overflow-x:auto;'><table class='table'><thead><tr><th>Date</th><th>Medicament</th><th>Theorique</th><th>Physique</th><th>Ecart</th><th>Valeur</th><th>Statut</th></tr></thead><tbody>";
            controles.forEach(c => {
                html += `<tr onclick="ouvrirDernierControleProduit(${c.produit_id},${c.id})" title="Ouvrir le dernier contrôle de ce produit" style="cursor:pointer;${c.remplace_par?'opacity:.55;text-decoration:line-through;':''}"><td>${new Date(c.date_controle).toLocaleString("fr-FR")}</td><td>${escapeHtml(c.produit_nom)}</td><td>${c.stock_systeme}</td><td>${c.stock_physique}</td><td style="font-weight:bold;color:${c.ecart<0?"#dc2626":c.ecart>0?"#16a34a":"#374151"};">${c.ecart}</td><td>${nombre(c.valeur_ecart||0)} Fc</td><td>${c.remplace_par?'<span style="background:#e5e7eb;color:#475569;padding:2px 8px;border-radius:10px;font-size:.75rem;">Remplacé</span>':badgeStatut(c.statut)}</td></tr>`;
            });
            html += "</tbody></table></div>";
            contenu.innerHTML = html;
        }

        function filtrerDetailInventaire() {
            const filtre = document.getElementById("recherche-detail-inventaire").value.toLowerCase();
            document.querySelectorAll("#contenu-detail-inventaire tbody tr").forEach(ligne => {
                ligne.style.display = ligne.innerText.toLowerCase().includes(filtre) ? "" : "none";
            });
        }

        function fermerDetailInventaire() { document.getElementById("modal-detail-inventaire").style.display = "none"; }

        async function afficherInventaireEnCours() {
            const zone = document.getElementById("inventaire-en-cours-info");
            if (!zone) return;
            const { data, error } = await dbCloud.from("inventaires").select("*").eq("statut","EN_COURS").order("date_inventaire",{ascending:false}).limit(1);
            if (error) { console.error(error); return; }
            if (!data || data.length === 0) { zone.innerHTML = "<div style='color:#718096;'>Aucun inventaire en cours.</div>"; return; }
            const inv = data[0];
            const { count: produitsActifs } = await dbCloud.from("inventaire").select("*",{count:"exact",head:true}).eq("actif",true);
            const { data: controles } = await dbCloud.from("controles_inventaire").select("produit_id,ecart,valeur_ecart").eq("inventaire_id",inv.id).is("remplace_par",null);
            const liste = controles || [];
            const produitsControles = [...new Set(liste.map(c => c.produit_id))];
            const nbControles = produitsControles.length;
            const pourcentage = produitsActifs > 0 ? Math.round((nbControles / produitsActifs) * 100) : 0;
            const nbEcarts = liste.filter(c => Number(c.ecart) !== 0).length;
            const pertes = liste.filter(c => Number(c.ecart) < 0).reduce((s,c) => s + Math.abs(Number(c.valeur_ecart||0)),0);
            const surplus = liste.filter(c => Number(c.ecart) > 0).reduce((s,c) => s + Number(c.valeur_ecart||0),0);
            zone.innerHTML = `<div style="line-height:1.9;"><div>Inventaire #${inv.id}</div><div>Debut : ${new Date(inv.date_inventaire).toLocaleString("fr-FR")}</div><div>Auteur : ${escapeHtml(inv.auteur)}</div><hr><div>Actifs : ${produitsActifs}</div><div>Controles : ${nbControles} / ${produitsActifs}</div><div>Avancement : ${pourcentage}%</div><div>Ecarts : ${nbEcarts}</div><div>Pertes : ${nombre(pertes)} Fc</div><div>Surplus : ${nombre(surplus)} Fc</div><div style="margin-top:12px;height:14px;background:#e5e7eb;border-radius:8px;overflow:hidden;"><div style="width:${pourcentage}%;height:100%;background:#16a34a;"></div></div></div>`;
        }

        async function chargerHistoriqueInventaires() {
            const tbody = document.getElementById("table-body-historique-inventaires");
            if (!tbody) return;
            tbody.innerHTML = "";
            const filtre = (document.getElementById("filter-historique-inventaire") ? document.getElementById("filter-historique-inventaire").value : "").toLowerCase().trim();
            const { data, error } = await dbCloud.from("inventaires").select("*").order("date_inventaire",{ascending:false});
            if (error) { console.error(error); tbody.innerHTML = "<tr><td colspan='10'>Erreur</td></tr>"; return; }
            let inventaires = data || [];
            if (filtre) inventaires = inventaires.filter(inv => String(inv.id).includes(filtre) || (inv.auteur||"").toLowerCase().includes(filtre));
            if (inventaires.length === 0) { tbody.innerHTML = "<tr><td colspan='10'>Aucun inventaire.</td></tr>"; return; }
            inventaires.forEach(inv => {
                const tr = document.createElement("tr");
                const statut = inv.statut === "CLOTURE" ? "<span style='color:#16a34a;'>Cloture</span>" : "<span style='color:#2563eb;'>En cours</span>";
                tr.innerHTML = `<td>#${inv.id}</td><td>${new Date(inv.date_inventaire).toLocaleString("fr-FR")}</td><td>${inv.date_cloture ? new Date(inv.date_cloture).toLocaleString("fr-FR") : "-"}</td><td>${inv.nb_produits_actifs||0}</td><td>${inv.nb_produits_controles||0}</td><td>${inv.nb_ecarts||0}</td><td>${nombre(inv.pertes||0)} Fc</td><td>${nombre(inv.surplus||0)} Fc</td><td>${statut}</td><td><button onclick='voirInventaire(${inv.id})' style="background:#2563eb;width:auto;padding:5px 10px;">Voir</button></td>`;
                tbody.appendChild(tr);
            });
        }

        function escapeHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
        function normaliserCategorieProduit(v) { return String(v || '').trim().replace(/\s+/g, ' '); }
        function categoriesCatalogueDisponibles() {
            const set = new Set((productCategories || []).map(normaliserCategorieProduit).filter(Boolean));
            inventaire.forEach(p => { const c = normaliserCategorieProduit(p.categorie); if (c && c.toLowerCase() !== 'non classé' && c.toLowerCase() !== 'non classe') set.add(c); });
            return [...set].sort((a,b)=>a.localeCompare(b,'fr'));
        }
        async function chargerCategoriesProduits() {
            if (!dbCloud || !TENANT_ID) return;
            try {
                const { data, error } = await dbCloud.from('categories_produits').select('nom,actif').eq('tenant_id', TENANT_ID).eq('actif', true).order('nom');
                if (error) throw error;
                productCategories = (data || []).map(x=>normaliserCategorieProduit(x.nom)).filter(Boolean);
            } catch (e) {
                console.warn('Catégories produits : utilisation des catégories existantes', e);
                productCategories = [];
            }
            remplirSelectCategories();
            renderProductCategoriesSettings();
            renderSeuilsStockParCategorie();
            renderCatalogueCategoryFilters();
            renderAssistantCategoryFilters();
        }
        function remplirSelectCategories() {
            const cats = categoriesCatalogueDisponibles();
            ['new-categorie','focus-input-categorie'].forEach(id => {
                const el=document.getElementById(id); if(!el) return;
                const current=normaliserCategorieProduit(el.value);
                el.innerHTML='<option value="">Choisir une catégorie...</option>'+cats.map(c=>`<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')+'<option value="Non classé">Non classé / À classer</option>';
                if(current) el.value=current;
            });
        }
        async function ajouterCategorieProduit() {
            const input=document.getElementById('new-product-category-setting');
            const nom=normaliserCategorieProduit(input?.value);
            if(!nom){ alert('Saisissez une catégorie.'); return; }
            if(!dbCloud || !TENANT_ID){ alert('Session Supabase non initialisée.'); return; }
            try {
                const { error }=await dbCloud.from('categories_produits').upsert([{tenant_id:TENANT_ID,nom,actif:true}],{onConflict:'tenant_id,nom'});
                if(error) throw error;
                if(input) input.value='';
                await chargerCategoriesProduits();
            } catch(e){ alert('Impossible d’ajouter la catégorie : '+(e.message||e)); }
        }
        async function supprimerCategorieProduit(nom) {
            if(!confirm('Retirer cette catégorie de la liste ? Les produits déjà classés ne seront pas modifiés.')) return;
            try {
                const { error }=await dbCloud.from('categories_produits').update({actif:false}).eq('tenant_id',TENANT_ID).eq('nom',nom);
                if(error) throw error;
                await chargerCategoriesProduits();
            } catch(e){ alert('Impossible de retirer la catégorie : '+(e.message||e)); }
        }
        function renderProductCategoriesSettings() {
            const zone=document.getElementById('settings-product-categories'); if(!zone) return;
            const cats=categoriesCatalogueDisponibles();
            zone.innerHTML=cats.length ? cats.map(c=>`<span style="display:inline-flex;align-items:center;gap:6px;padding:6px 9px;margin:4px;border-radius:18px;background:#eff6ff;border:1px solid #bfdbfe;font-size:.85rem;"><b>${escapeHtml(c)}</b><button onclick='supprimerCategorieProduit(${JSON.stringify(c)})' style="width:auto;padding:1px 6px;margin:0;background:#dc2626;font-size:.72rem;">×</button></span>`).join('') : '<span style="color:#64748b;">Aucune catégorie enregistrée.</span>';
        }
        function renderCatalogueCategoryFilters() {
            const cats=categoriesCatalogueDisponibles();
            ['catalog-category-filters-ast','catalog-category-filters-adm'].forEach(id=>{
                const zone=document.getElementById(id); if(!zone) return;
                zone.innerHTML=['TOUTES',...cats,'À classer'].map(c=>`<button onclick='choisirCategorieCatalogue(${JSON.stringify(c)})' style="width:auto;margin:0;padding:6px 10px;white-space:nowrap;background:${catalogueCategorieSelectionnee===c?'var(--primary)':'#e2e8f0'};color:${catalogueCategorieSelectionnee===c?'#fff':'#334155'};">${escapeHtml(c)}</button>`).join('');
            });
        }
        function choisirCategorieCatalogue(c){ catalogueCategorieSelectionnee=c; pageActuelle=0; renderCatalogueCategoryFilters(); renderAlphabeticalCatalog(); }
        function renderAssistantCategoryFilters() {
            const zone=document.getElementById('ast-category-filters'); if(!zone) return;
            const cats=categoriesCatalogueDisponibles();
            zone.innerHTML=['TOUTES',...cats].map(c=>`<button onclick='choisirCategorieAssistant(${JSON.stringify(c)})' style="width:auto;margin:0;padding:6px 10px;white-space:nowrap;background:${assistantCategorieSelectionnee===c?'var(--primary)':'#e2e8f0'};color:${assistantCategorieSelectionnee===c?'#fff':'#334155'};">${escapeHtml(c)}</button>`).join('');
        }
        function choisirCategorieAssistant(c){ assistantCategorieSelectionnee=c; renderAssistantCategoryFilters(); const q=document.getElementById('ast-search'); if(q){ q.value=''; searchProduct(' ', 'ast'); } }
        function produitSansCategorie(p){ const c=normaliserCategorieProduit(p.categorie).toLowerCase(); return !c || c==='non classé' || c==='non classe'; }
        function produitDansCategorie(p,c){ if(c==='TOUTES') return true; if(c==='À classer') return produitSansCategorie(p); return normaliserCategorieProduit(p.categorie).toLowerCase()===normaliserCategorieProduit(c).toLowerCase(); }
        function searchProduct(query, mode) {
            const resultsDiv = document.getElementById(mode + '-search-results');
            if (!resultsDiv) return;
            const cleanQuery = String(query || '').toLowerCase().trim();
            const inStockOnly = document.getElementById('ast-instock-only')?.checked !== false;
            let base = inventaire.filter(p => p.actif !== false && (mode !== 'ast' || !inStockOnly || nombre(p.stock) > 0));
            if (mode === 'ast' && assistantCategorieSelectionnee !== 'TOUTES') base = base.filter(p=>produitDansCategorie(p, assistantCategorieSelectionnee));
            if (!cleanQuery) {
                if (mode==='ast' && assistantCategorieSelectionnee !== 'TOUTES') {
                    const filtered=base.slice(0,12);
                    resultsDiv.innerHTML=filtered.map(p=>`<div onclick='selectProduct(${p.id}, "${mode}")'><b>${escapeHtml(p.nom)}</b><br><small>${escapeHtml(normaliserCategorieProduit(p.categorie)||'À classer')} · Stock: ${nombre(p.stock)} · ${nombre(p.pvu)} Fc</small></div>`).join('') || "<div style='padding:10px;color:#718096;'>Aucun produit disponible dans cette catégorie.</div>";
                    resultsDiv.style.display='block';
                } else resultsDiv.style.display='none';
                return;
            }
            let filtered = base.filter(p => [p.nom,p.categorie,p.principe_actif,p.dosage,p.forme].some(v=>String(v||'').toLowerCase().includes(cleanQuery)));
            if (filtered.length) {
                resultsDiv.innerHTML = filtered.slice(0,8).map(p=>`<div onclick='selectProduct(${p.id}, "${mode}")'><b>${escapeHtml(p.nom)}</b><br><small>${escapeHtml(normaliserCategorieProduit(p.categorie)||'À classer')} · Stock: ${nombre(p.stock)} · ${nombre(p.pvu)} Fc</small></div>`).join('');
            } else {
                const cats = categoriesCatalogueDisponibles().filter(c=>c.toLowerCase().includes(cleanQuery) || cleanQuery.includes(c.toLowerCase()));
                const alternatives=[];
                cats.forEach(c=>base.filter(p=>produitDansCategorie(p,c)).forEach(p=>alternatives.push({...p,_cat:c})));
                const unique=[...new Map(alternatives.map(p=>[p.id,p])).values()].slice(0,8);
                resultsDiv.innerHTML = unique.length ? `<div style='padding:8px 10px;color:#92400e;font-size:.8rem;'><b>Produit exact introuvable.</b> Alternatives de la même catégorie :</div>`+unique.map(p=>`<div onclick='selectProduct(${p.id}, "${mode}")'><b>${escapeHtml(p.nom)}</b><br><small>${escapeHtml(normaliserCategorieProduit(p.categorie))} · Stock: ${nombre(p.stock)} · ${nombre(p.pvu)} Fc</small></div>`).join('') : "<div style='padding:10px;color:#718096;'>Aucun produit exact. Choisissez une catégorie pour voir les alternatives disponibles.</div>";
            }
            resultsDiv.style.display = 'block';
        }

        function selectProduct(id, mode) {
            const resultsDiv = document.getElementById(mode + "-search-results");
            if (resultsDiv) resultsDiv.style.display = "none";
            const searchInput = document.getElementById(mode + "-search");
            if (searchInput) searchInput.value = "";
            const produit = inventaire.find(p => p.id === id);
            if (!produit) return;
            if (mode === "ast") {
                selectedProductIdAst = id;
                document.getElementById("ast-selected-area").style.display = "block";
                document.getElementById("ast-selected-name").innerText = produit.nom;
                if (verifierPeremptionProche(produit.peremption)) document.getElementById("ast-selected-name").style.color = "var(--danger)";
                else document.getElementById("ast-selected-name").style.color = "var(--primary-dark)";
                document.getElementById("stock-hint").innerText = "En stock : " + nombre(produit.stock) + " | P.V.U : " + nombre(produit.pvu) + " Fc" + (produit.peremption ? " | Perim. : " + produit.peremption.split("-").reverse().join("/") : "");
            } else if (mode === "adm") {
                selectedProductIdAdm = id;
                showAdminFocusCard(produit);
                document.getElementById("adm-focus-card").scrollIntoView({ behavior:"smooth", block:"center" });
            }
        }

        function showAdminFocusCard(produit) {
            document.getElementById("adm-focus-card").style.display = "block";
            document.getElementById("focus-nom").innerText = produit.nom;
            document.getElementById("focus-stock").innerText = nombre(produit.stock);
            document.getElementById("focus-input-pua").value = produit.pua;
            document.getElementById("focus-input-pvu").value = produit.pvu;
            if (document.getElementById("focus-input-categorie")) document.getElementById("focus-input-categorie").value = produit.categorie || "Non classé";
            document.getElementById("focus-input-peremption").value = produit.peremption || "";
            document.getElementById("focus-input-reapp").value = "";
            const badge = document.getElementById("focus-badge");
            if (verifierPeremptionProche(produit.peremption)) { badge.innerText = "Peremption proche !"; badge.className = "badge alert"; document.getElementById("focus-nom").style.color = "var(--danger)"; }
            else if (stockEstCritique(produit.stock, produit.categorie)) { badge.innerText = "Reappro necessaire"; badge.className = "badge alert"; document.getElementById("focus-nom").style.color = "var(--primary-dark)"; }
            else { badge.innerText = "Stock Ok"; badge.className = "badge ok"; document.getElementById("focus-nom").style.color = "var(--primary-dark)"; }
        }

        function ajouterAuPanier() {
            if (!selectedProductIdAst) return;
            const produit = inventaire.find(p => p.id == selectedProductIdAst);
            if (!produit) return;
            const qty = nombre(document.getElementById("sale-qty").value);
            if (isNaN(qty) || qty <= 0) { alert("Quantite incorrecte."); return; }
            if (qty > nombre(produit.stock)) { alert("Stock insuffisant."); return; }
            const existe = panier.find(l => l.id == produit.id);
            if (existe) {
                if (existe.quantite + qty > nombre(produit.stock)) { alert("Stock insuffisant."); return; }
                existe.quantite += qty;
            } else {
                panier.push({ id:produit.id, nom:produit.nom, pua:nombre(produit.pua), pvu:nombre(produit.pvu), quantite:qty, stock:nombre(produit.stock) });
            }
            renderPanier();
            document.getElementById("sale-qty").value = 1;
            document.getElementById("ast-selected-area").style.display = "none";
            selectedProductIdAst = null;
        }

        function actualiserPaiementVente() {
            const mode = document.getElementById('sale-payment-mode')?.value || 'ESPECES';
            const clientArea = document.getElementById('sale-client-area');
            const mixte = document.getElementById('sale-mixte-area');
            const hint = document.getElementById('sale-payment-hint');
            if (clientArea) clientArea.style.display = (mode === 'CREDIT' || mode === 'MIXTE') ? 'block' : 'none';
            if (mixte) mixte.style.display = mode === 'MIXTE' ? 'grid' : 'none';
            if (hint) hint.textContent = mode === 'CREDIT' ? 'La totalité sera portée au crédit du client.' : mode === 'MIXTE' ? 'Répartissez exactement le total entre les modes.' : 'Paiement comptant';
            remplirClientsVente();
        }
        function remplirClientsVente() {
            ['sale-client-id','credit-client-id'].forEach(id => { const el=document.getElementById(id); if(!el)return; const current=el.value; el.innerHTML=(id==='sale-client-id'?'<option value="">Sélectionner un client</option>':''); clients.forEach(c=>{const o=document.createElement('option');o.value=c.id;o.textContent=c.nom+(c.telephone?' — '+c.telephone:'');el.appendChild(o)}); if(current)el.value=current; });
        }
        // Compatibilité : validerPanier() utilise cet ancien nom.
        function construirePaiementsVente(total) { return construirePaiements(total); }

        function construirePaiements(total) {
            const mode = document.getElementById('sale-payment-mode')?.value || 'ESPECES';
            const clientId = document.getElementById('sale-client-id')?.value || null;
            if (mode === 'CREDIT') { if(!clientId) throw new Error('Sélectionnez un client pour une vente à crédit.'); return [{mode:'CREDIT',montant:Number(total),client_id:Number(clientId)}]; }
            if (mode === 'MIXTE') {
                const parts=[['ESPECES','pay-cash'],['MOBILE_MONEY','pay-mobile'],['CARTE','pay-card'],['CREDIT','pay-credit']].map(([m,id])=>({mode:m,montant:Number(document.getElementById(id)?.value||0)})).filter(x=>x.montant>0);
                const credit=parts.find(x=>x.mode==='CREDIT'); if(credit){if(!clientId)throw new Error('Sélectionnez un client pour la part à crédit.');credit.client_id=Number(clientId);}
                const sum=parts.reduce((a,x)=>a+x.montant,0); if(Math.abs(sum-total)>0.01)throw new Error('La répartition des paiements doit être exactement égale au total.'); return parts;
            }
            return [{mode:mode,montant:Number(total)}];
        }
        async function creerClientRapide(){
            const nom=prompt('Nom du client :'); if(!nom)return; const telephone=prompt('Téléphone (optionnel) :')||'';
            try{const {data,error}=await dbCloud.from('clients').insert([{nom:nom.trim(),telephone,tenant_id:TENANT_ID}]).select().single();if(error)throw error;clients.push(data);remplirClientsVente();const el=document.getElementById('sale-client-id');if(el)el.value=data.id;alert('Client créé.');}catch(e){alert('Impossible de créer le client : '+e.message)}
        }
        function ouvrirEnregistrementCaisse(){document.getElementById('cash-entry-modal').style.display='block'}
        function fermerMouvementCaisse(){document.getElementById('cash-entry-modal').style.display='none'}
        async function enregistrerMouvementCaisse(){
            const amount=Number(document.getElementById('cash-entry-amount').value||0); if(amount<=0){alert('Montant invalide.');return}
            const payload={p_type:document.getElementById('cash-entry-type').value,p_montant:amount,p_mode:'ESPECES',p_motif:document.getElementById('cash-entry-label').value||'',p_assistant:utilisateurConnecte?.nom||'Système'};
            try{if(!reseauDisponible()){await enqueueOfflineOperation('CAISSE',payload);fermerMouvementCaisse();alert('Mouvement de caisse enregistré hors-ligne.');return;} const {error}=await dbCloud.rpc('enregistrer_mouvement_caisse',payload);if(error)throw error;fermerMouvementCaisse();await chargerFinanceDashboard();alert('Mouvement de caisse enregistré.')}catch(e){alert('Erreur caisse : '+e.message)}
        }
        function ouvrirPaiementCredit(){remplirClientsVente();document.getElementById('credit-payment-modal').style.display='block'}
        function fermerPaiementCredit(){document.getElementById('credit-payment-modal').style.display='none'}
        async function enregistrerPaiementCredit(){
            const cid=Number(document.getElementById('credit-client-id').value||0), amount=Number(document.getElementById('credit-payment-amount').value||0); if(!cid||amount<=0){alert('Client et montant obligatoires.');return}
            const payload={p_client_id:cid,p_montant:amount,p_mode:'ESPECES',p_observation:document.getElementById('credit-payment-note').value||'',p_assistant:utilisateurConnecte?.nom||'Système'};
            try{if(!reseauDisponible()){await enqueueOfflineOperation('PAIEMENT_CREDIT',payload);fermerPaiementCredit();alert('Paiement de crédit enregistré hors-ligne.');return;} const {error}=await dbCloud.rpc('enregistrer_paiement_credit',payload);if(error)throw error;fermerPaiementCredit();await chargerFinanceDashboard();alert('Paiement enregistré.')}catch(e){alert('Erreur paiement : '+e.message)}
        }

        function obtenirPeriodeFinance(mode){
            const now=new Date();
            const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
            let debut=new Date(today), fin=new Date(today); fin.setHours(23,59,59,999);
            if(mode==='yesterday'){
                debut.setDate(debut.getDate()-1); fin=new Date(debut); fin.setHours(23,59,59,999);
            } else if(mode==='week'){
                const jour=(today.getDay()+6)%7; debut.setDate(debut.getDate()-jour);
            } else if(mode==='month'){
                debut=new Date(today.getFullYear(),today.getMonth(),1);
            } else if(mode==='custom'){
                const d=document.getElementById('finance-date-debut')?.value||'';
                const f=document.getElementById('finance-date-fin')?.value||'';
                if(!d||!f) throw new Error('Sélectionnez les deux dates de la période personnalisée.');
                if(d>f) throw new Error('La date de début doit être antérieure ou égale à la date de fin.');
                debut=new Date(d+'T00:00:00'); fin=new Date(f+'T23:59:59.999');
            }
            return {mode,debut:dateLocaleISO(debut),fin:dateLocaleISO(fin)};
        }
        function lirePeriodeFinance(){
            const mode=window.financePeriodeMode||'today';
            return obtenirPeriodeFinance(mode);
        }
        function libellePeriodeFinance(p){
            const labels={today:"Aujourd'hui",yesterday:'Hier',week:'Cette semaine',month:'Ce mois',custom:`Du ${p.debut} au ${p.fin}`};
            return labels[p.mode]||`${p.debut} → ${p.fin}`;
        }
        function initialiserPeriodeFinance(){
            if(!window.financePeriodeMode)window.financePeriodeMode='today';
            let p;
            if(window.financePeriodeMode==='custom' && document.getElementById('finance-date-debut')?.value && document.getElementById('finance-date-fin')?.value) p=obtenirPeriodeFinance('custom');
            else p=obtenirPeriodeFinance(window.financePeriodeMode==='custom'?'today':window.financePeriodeMode);
            const d=document.getElementById('finance-date-debut'),f=document.getElementById('finance-date-fin');
            if(d&&!d.value)d.value=p.debut; if(f&&!f.value)f.value=p.fin;
            document.querySelectorAll('.finance-period-btn').forEach(b=>b.classList.toggle('active',b.dataset.period===window.financePeriodeMode));
            const box=document.getElementById('finance-custom-dates'); if(box)box.style.display=window.financePeriodeMode==='custom'?'grid':'none';
            const label=document.getElementById('finance-period-label'); if(label)label.textContent=libellePeriodeFinance(window.financePeriodeMode==='custom' && d?.value && f?.value ? {mode:'custom',debut:d.value,fin:f.value} : p);
        }
        function setFinancePeriod(mode){
            window.financePeriodeMode=mode;
            if(mode==='custom'){
                const today=dateLocaleISO(new Date());
                const d=document.getElementById('finance-date-debut'),f=document.getElementById('finance-date-fin');
                if(d&&!d.value)d.value=today; if(f&&!f.value)f.value=today;
                initialiserPeriodeFinance();
                return;
            }
            initialiserPeriodeFinance();
            chargerFinanceDashboard();
        }
        function appliquerPeriodeFinanceCustom(){
            try{window.financePeriodeMode='custom'; initialiserPeriodeFinance(); chargerFinanceDashboard();}catch(e){alert(e.message)}
        }
        async function appliquerAuditFinance(){
            try{appliquerPeriodeFinanceCustom();}catch(e){alert(e.message)}
        }
        async function chargerFinanceDashboard(){
            if(!dbCloud)return;
            const k=document.getElementById('finance-kpi-grid'), summary=document.getElementById('finance-period-summary'), byAssistant=document.getElementById('finance-assistant-summary'), briefing=document.getElementById('pharmasys-briefing');
            if(k)k.innerHTML='<div class="card">Chargement des indicateurs...</div>';
            if(summary)summary.innerHTML='<div style="color:#64748b;">Calcul financier sécurisé en cours...</div>';
            if(briefing)briefing.innerHTML='<span style="color:#64748b;">Préparation du briefing PharmaSys...</span>';
            try{
                initialiserPeriodeFinance();
                const periode=lirePeriodeFinance();
                // L'historique des tickets est strictement aligné sur le filtre Finance.
                // On le charge en parallèle pour ne pas ralentir les KPI.
                chargerTickets(periode).catch(e => console.warn("Historique tickets :", e));
                const now=new Date();
                const fin7=dateLocaleISO(now);
                const debut7Date=new Date(now.getFullYear(),now.getMonth(),now.getDate());
                debut7Date.setDate(debut7Date.getDate()-6);
                const debut7=dateLocaleISO(debut7Date);
                // Deux agrégations serveur légères en parallèle : la période choisie + le briefing 7 jours.
                // Aucun historique complet n'est téléchargé dans le navigateur.
                const [periodRes, briefingRes]=await Promise.all([
                    dbCloud.rpc('get_finance_period_summary',{p_date_debut:periode.debut,p_date_fin:periode.fin}),
                    dbCloud.rpc('get_finance_period_summary',{p_date_debut:debut7,p_date_fin:fin7})
                ]);
                if(periodRes.error)throw periodRes.error;
                if(briefingRes.error)throw briefingRes.error;
                const d=periodRes.data||{};
                const briefingData=briefingRes.data||{};
                const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
                const ca=nombre(d.ventes_totales), marge=nombre(d.marge_brute), credit=nombre(d.dettes_creees), dep=nombre(d.depenses), net=nombre(d.net_encaisse_ajuste), beneficeApresDepenses=marge-dep, margePct=ca?marge/ca*100:0;
                const tickets=Number(d.tickets||0), panier=tickets?ca/tickets:0;
                const stockValue=inventaire.filter(p=>p.actif!==false).reduce((s,p)=>s+nombre(p.stock)*nombre(p.pua),0);
                const crit=inventaire.filter(p=>p.actif!==false&&stockEstCritique(p.stock,p.categorie)).length;
                const exp=inventaire.filter(p=>p.actif!==false&&p.peremption&&((new Date(p.peremption)-new Date())/86400000)<=90).length;
                renderBriefingFromSummary(briefingData);
                if(k)k.innerHTML=[['💰 Ventes totales',money(ca)],['💚 Bénéfice brut',money(marge)],['📉 Bénéfice après dépenses (estimé)',money(beneficeApresDepenses)],['%',margePct.toFixed(1)+' %'],['🧾 Tickets',tickets],['🛒 Panier moyen',money(panier)],['📦 Stock immobilisé',money(stockValue)],['💳 Dettes',money(credit)],['💸 Dépenses',money(dep)],['💵 Net encaissé ajusté',money(net)],['🔴 Ruptures',crit],['⏳ Péremptions <90j',exp]].map(x=>`<div class="card" style="margin:0;text-align:center;background:#fff;"><div style="font-size:.72rem;color:#64748b;font-weight:700;">${x[0]}</div><div style="font-size:1.15rem;font-weight:800;margin-top:5px;">${x[1]}</div></div>`).join('');
                if(summary)summary.innerHTML=`<div style="font-size:.82rem;color:#64748b;margin-bottom:8px;">${libellePeriodeFinance(periode)}</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;"><div style="padding:10px;background:white;border-radius:8px;"><small>Ventes totales</small><br><b>${money(ca)}</b></div><div style="padding:10px;background:#dcfce7;border-radius:8px;"><small>Bénéfice brut</small><br><b style="color:#166534;">${money(marge)}</b></div><div style="padding:10px;background:#f0fdf4;border-radius:8px;"><small>Bénéfice après dépenses (estimé)</small><br><b style="color:${beneficeApresDepenses<0?'#b91c1c':'#166534'};">${money(beneficeApresDepenses)}</b><br><small style="color:#64748b;">Marge brute − dépenses de la période</small></div><div style="padding:10px;background:white;border-radius:8px;"><small>Dettes créées</small><br><b style="color:#b45309;">${money(credit)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Dépenses</small><br><b style="color:#b45309;">${money(dep)}</b></div><div style="padding:10px;background:#dcfce7;border-radius:8px;"><small>Net / encaissé ajusté</small><br><b style="color:#166534;font-size:1.1rem;">${money(net)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Règlements de crédits</small><br><b>${money(d.reglements_credits)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Dette restante</small><br><b>${money(d.dette_restante)}</b></div></div>`;
                const rows=Array.isArray(d.assistants)?d.assistants:[];
                if(byAssistant)byAssistant.innerHTML=rows.length?`<b>Performance par assistant</b><div style="margin-top:6px;overflow:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="text-align:left;padding:6px;">Assistant</th><th style="padding:6px;">Ventes</th><th style="padding:6px;">Dettes</th><th style="padding:6px;">Dépenses</th><th style="padding:6px;">Net</th></tr></thead><tbody>${rows.map(a=>`<tr><td style="padding:6px;border-top:1px solid #e2e8f0;">${a.assistant||'Système'}</td><td style="padding:6px;border-top:1px solid #e2e8f0;text-align:right;">${money(a.ventes)}</td><td style="padding:6px;border-top:1px solid #e2e8f0;text-align:right;">${money(a.dettes)}</td><td style="padding:6px;border-top:1px solid #e2e8f0;text-align:right;">${money(a.depenses)}</td><td style="padding:6px;border-top:1px solid #e2e8f0;text-align:right;font-weight:700;">${money(a.net)}</td></tr>`).join('')}</tbody></table></div>`:'<span style="color:#64748b;">Aucune vente sur cette période.</span>';
                // Cache léger pour les widgets déjà présents, sans déclencher de nouvelles requêtes lourdes.
                financeTicketsCache=[]; financePaymentsCache=[]; financeCashCache=[];
                renderCreditDashboardFromSummary(d);
                renderExpensesFromSummary(d);
                renderCashDashboardFromSummary(d);
            }catch(e){console.error(e);if(k)k.innerHTML='<div class="card" style="color:#b91c1c;">Impossible de charger les finances : '+e.message+'</div>';if(summary)summary.innerHTML='<span style="color:#b91c1c;">'+e.message+'</span>'}
        }
        async function chargerJournalAuditPharmaSys(){
            const el=document.getElementById('pharmasys-audit-log');
            if(!el)return;
            if(!dbCloud){el.textContent='Connexion indisponible.';return;}
            el.innerHTML='<span style="color:#64748b;">Chargement du journal...</span>';
            try{
                const {data,error}=await dbCloud.from('journal_audit_pharmasys').select('created_at,actor_user_id,actor_role,action,entity_type,entity_id,ticket_id,reason,before_data,after_data').order('created_at',{ascending:false}).limit(40);
                if(error)throw error;
                const rows=Array.isArray(data)?data:[];
                if(!rows.length){el.innerHTML='<span style="color:#64748b;">Aucun événement enregistré pour le moment.</span>';return;}
                const safe=v=>escapeHtml(String(v??'—'));
                el.innerHTML='<div style="overflow:auto;max-height:320px;"><table style="width:100%;border-collapse:collapse;font-size:.8rem;"><thead><tr><th style="text-align:left;padding:6px;">Date</th><th style="text-align:left;padding:6px;">Action</th><th style="text-align:left;padding:6px;">Ticket / ligne</th><th style="text-align:left;padding:6px;">Acteur</th><th style="text-align:left;padding:6px;">Détail</th></tr></thead><tbody>'+rows.map(r=>'<tr><td style="padding:6px;border-top:1px solid #e2e8f0;white-space:nowrap;">'+safe(new Date(r.created_at).toLocaleString('fr-FR'))+'</td><td style="padding:6px;border-top:1px solid #e2e8f0;">'+safe(r.action)+'</td><td style="padding:6px;border-top:1px solid #e2e8f0;">'+safe(r.ticket_id||r.entity_id)+'</td><td style="padding:6px;border-top:1px solid #e2e8f0;">'+safe((r.actor_role||'—')+' #'+(r.actor_user_id??'—'))+'</td><td style="padding:6px;border-top:1px solid #e2e8f0;">'+safe(r.reason||'Opération enregistrée')+'</td></tr>').join('')+'</tbody></table></div>';
            }catch(e){console.error('Journal audit PharmaSys:',e);el.innerHTML='<span style="color:#b91c1c;">Journal indisponible : '+escapeHtml(e.message||String(e))+'</span>';}
        }
        function renderCashDashboardFromSummary(d){
            const el=document.getElementById('cash-dashboard'); if(!el)return;
            const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
            el.innerHTML=`<div style="font-size:1.5rem;font-weight:800;">Solde net caisse période : ${money(d.caisse_solde)}</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:10px;"><div style="background:#f0fdf4;padding:9px;border-radius:8px;"><b>Entrées</b><br>${money(d.caisse_entrees)}</div><div style="background:#fff7ed;padding:9px;border-radius:8px;"><b>Sorties</b><br>${money(d.caisse_sorties)}</div></div>`;
        }
        function renderCreditDashboardFromSummary(d){
            const el=document.getElementById('credit-dashboard'); if(!el)return;
            const rows=Array.isArray(d.credit_clients)?d.credit_clients:[];
            const total=rows.reduce((s,x)=>s+nombre(x.solde),0);
            el.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><b>${rows.length} débiteur(s) — ${total.toLocaleString('fr-FR')} Fc</b><button class="btn-secondary" style="width:auto;" onclick="ouvrirAuditCredit()">🔎 Voir la traçabilité</button></div><div style="margin-top:8px;">${rows.slice(0,20).map(x=>`<div style="display:flex;justify-content:space-between;padding:6px;border-bottom:1px solid #eee;"><span>${x.client_nom||('Client #'+x.client_id)}<br><small>Assistant(s) vendeur(s) : ${x.assistants||'—'}</small></span><b>${nombre(x.solde).toLocaleString('fr-FR')} Fc</b></div>`).join('')||'<p>Aucun crédit en cours.</p>'}</div>`;
        }
        function fermerAuditCredit(){const m=document.getElementById('credit-audit-modal');if(m)m.style.display='none'}
        async function ouvrirAuditCredit(){
            const m=document.getElementById('credit-audit-modal'), el=document.getElementById('credit-audit-content'); if(m)m.style.display='block'; if(!el)return; el.innerHTML='<div style="color:#64748b;">Chargement de la traçabilité...</div>';
            try{
                const {data,error}=await dbCloud.rpc('get_credit_ledger',{p_client_id:null}); if(error)throw error; const rows=Array.isArray(data)?data:[];
                const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
                el.innerHTML=rows.length?`<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:.84rem;"><thead><tr><th style="text-align:left;padding:7px;border-bottom:1px solid #ddd;">Client</th><th style="padding:7px;border-bottom:1px solid #ddd;">Vente</th><th style="padding:7px;border-bottom:1px solid #ddd;">Assistant vendeur</th><th style="padding:7px;border-bottom:1px solid #ddd;">Crédit</th><th style="padding:7px;border-bottom:1px solid #ddd;">Réglé</th><th style="padding:7px;border-bottom:1px solid #ddd;">Reste</th></tr></thead><tbody>${rows.map(r=>`<tr><td style="padding:7px;border-bottom:1px solid #eee;">${r.client_nom||'—'}</td><td style="padding:7px;border-bottom:1px solid #eee;text-align:center;">${r.ticket_id}<br><small>${r.date_vente||''}</small></td><td style="padding:7px;border-bottom:1px solid #eee;">${r.assistant||'Système'}</td><td style="padding:7px;border-bottom:1px solid #eee;text-align:right;">${money(r.montant_credit)}</td><td style="padding:7px;border-bottom:1px solid #eee;text-align:right;">${money(r.regle)}</td><td style="padding:7px;border-bottom:1px solid #eee;text-align:right;font-weight:800;">${money(r.reste)}</td></tr>`).join('')}</tbody></table></div>`:'<p style="color:#64748b;">Aucune vente à crédit.</p>';
            }catch(e){el.innerHTML=`<div style="color:#b91c1c;">Impossible de charger la traçabilité : ${e.message}</div>`}
        }
        function renderExpensesFromSummary(d){
            const summary=document.getElementById('admin-expenses-summary'),list=document.getElementById('admin-expenses-list');
            const rows=Array.isArray(d.depenses_detail)?d.depenses_detail:[];
            const total=nombre(d.depenses);
            if(summary)summary.innerHTML=`<b>${total.toLocaleString('fr-FR')} Fc</b> · ${rows.length} écriture(s) sur la période`;
            if(list)list.innerHTML=rows.slice(0,100).map(x=>`<div style="padding:8px;border-bottom:1px solid #fed7aa;display:flex;justify-content:space-between;gap:8px;"><div><b>${x.motif||'Dépense'}</b><br><small>${x.date||''} · ${x.assistant||'Système'}</small></div><b style="color:#b45309;">-${nombre(x.montant).toLocaleString('fr-FR')} Fc</b></div>`).join('')||'<p style="color:#718096;text-align:center;">Aucune dépense sur la période.</p>';
        }
        async function chargerAnalyseFinanceActuelle(){
            const mode=window.financePeriodeMode||'today';
            const map={today:'today',yesterday:'yesterday',week:'semaine',month:'mois',custom:'custom'};
            await chargerAnalyseVentes(map[mode]||'today');
        }
        function renderCashDashboard(){
            const el=document.getElementById('cash-dashboard'); if(!el)return;
            const total=financeCashCache.reduce((s,m)=>s+(m.type==='ENTREE'?1:-1)*nombre(m.montant),0);
            const byMode={};
            financeCashCache.forEach(m=>{const k=m.mode||'ESPECES';byMode[k]=(byMode[k]||0)+(m.type==='ENTREE'?1:-1)*nombre(m.montant)});
            const remboursements=financeCashCache.filter(m=>m.nature==='REMBOURSEMENT').reduce((s,m)=>s+nombre(m.montant),0);
            el.innerHTML=`<div style="font-size:1.7rem;font-weight:800;">Solde net caisse : ${total.toFixed(0)} Fc</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:10px;">${Object.entries(byMode).map(([m,v])=>`<div style="background:#f8fafc;padding:8px;border-radius:8px;"><b>${m.replace('_',' ')}</b><br>${v.toFixed(0)} Fc</div>`).join('')}</div>
            <div style="margin-top:10px;padding:9px;background:#fff7ed;border-radius:8px;"><b>Remboursements :</b> ${remboursements.toFixed(0)} Fc · <b>Écritures :</b> ${financeCashCache.length}</div>`;
        }

        function dateLocaleMouvement(m){
            if(m?.created_at){ const d=new Date(m.created_at); if(!Number.isNaN(d.getTime())) return d; }
            const txt=String(m?.date||'').trim();
            const match=txt.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
            if(match){ const d=new Date(Number(match[3]),Number(match[2])-1,Number(match[1]),Number(match[4]||0),Number(match[5]||0),Number(match[6]||0)); if(!Number.isNaN(d.getTime())) return d; }
            return null;
        }
        function cleDateLocale(d){ const x=new Date(d); return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; }
        function periodeMouvements(){
            const mode=document.getElementById('filter-mouvements-periode')?.value||'today';
            const now=new Date(); const debut=new Date(now.getFullYear(),now.getMonth(),now.getDate()); let fin=new Date(debut); fin.setHours(23,59,59,999);
            if(mode==='yesterday'){ debut.setDate(debut.getDate()-1); fin=new Date(debut); fin.setHours(23,59,59,999); }
            else if(mode==='week'){ const jour=(debut.getDay()+6)%7; debut.setDate(debut.getDate()-jour); fin=new Date(debut); fin.setDate(fin.getDate()+6); fin.setHours(23,59,59,999); }
            else if(mode==='month'){ debut.setDate(1); fin=new Date(debut.getFullYear(),debut.getMonth()+1,0,23,59,59,999); }
            else if(mode==='last7'){ debut.setDate(debut.getDate()-6); }
            else if(mode==='custom'){
                const from=document.getElementById('movement-date-from')?.value; const to=document.getElementById('movement-date-to')?.value;
                if(from) { const a=new Date(from+'T00:00:00'); if(!Number.isNaN(a.getTime())) debut.setTime(a.getTime()); }
                if(to) { const b=new Date(to+'T23:59:59.999'); if(!Number.isNaN(b.getTime())) fin.setTime(b.getTime()); }
            }
            return {debut,fin};
        }
        function mouvementsDansPeriode(rows){ const {debut,fin}=periodeMouvements(); return (rows||[]).filter(m=>{const d=dateLocaleMouvement(m);return d&&d>=debut&&d<=fin;}); }
        function changerPeriodeMouvements(mode){
            const box=document.getElementById('movement-custom-dates');
            if(box) box.style.display=mode==='custom'?'grid':'none';
            if(mode==='custom'){
                const today=cleDateLocale(new Date());
                const from=document.getElementById('movement-date-from'),to=document.getElementById('movement-date-to');
                if(from&&!from.value)from.value=today; if(to&&!to.value)to.value=today;
            }
            renderMouvementsParPeriode();
        }
        function renderMouvementsParPeriode(){ renderMouvements(); renderMouvementsCaisse(); }
        async function chargerMouvementsCaisse(force=false){
            if(!dbCloud)return;
            if(!force&&cacheFresh(perfCache.cashAt,30000)&&Array.isArray(perfCache.cash)){financeCashCache=perfCache.cash;if(typeof renderMouvementsCaisse==='function')renderMouvementsCaisse();return;}
            try{const {data,error}=await dbCloud.from('mouvements_caisse').select('*').order('created_at',{ascending:false}).limit(PERF_LIMITS.cash);if(error)throw error;financeCashCache=fluxVisiblesPourUtilisateur(data||[]);perfCache.cash=financeCashCache;perfCache.cashAt=Date.now();if(typeof renderMouvementsCaisse==='function')renderMouvementsCaisse();}catch(e){console.warn('Chargement mouvements caisse:',e);}
        }

        async function renderMouvementsCaisse(){
            const el=document.getElementById('shared-liste-mouvements-caisse'); if(!el)return;
            const filtre=(document.getElementById('filter-mouvements')?.value||'').toLowerCase().trim();
            let arr=mouvementsDansPeriode(mouvementsCaisseCache);
            if(filtre)arr=arr.filter(m=>[m.mode,m.type,m.nature,m.motif,m.assistant,m.ticket_id,m.reference_id].some(x=>String(x||'').toLowerCase().includes(filtre)));
            const k=document.getElementById('movement-kpi-cash');
            const sol=arr.reduce((s,m)=>s+(m.type==='ENTREE'?1:-1)*nombre(m.montant),0);
            if(k)k.innerHTML=`Caisse<b>${sol.toFixed(0)} Fc</b>`;
            const r=document.getElementById('movement-kpi-refunds');
            const x=arr.filter(m=>m.nature==='REMBOURSEMENT' && m.type==='SORTIE').reduce((s,m)=>s+nombre(m.montant),0);
            if(r)r.innerHTML=`Remboursements<b>${x.toLocaleString('fr-FR')} Fc</b>`;
            const b=document.getElementById('movement-kpi-benefit');
            if(b)b.innerHTML='Bénéfice<b>Chargement…</b>';
            try{
                const {debut,fin}=periodeMouvements();
                const d0=dateLocaleISO(debut), d1=dateLocaleISO(fin);
                const {data,error}=await dbCloud.rpc('get_finance_period_summary',{p_date_debut:d0,p_date_fin:d1});
                if(error)throw error;
                if(b)b.innerHTML=`Bénéfice<b>${nombre(data?.marge_brute).toLocaleString('fr-FR')} Fc</b>`;
                if(k)k.innerHTML=`Caisse<b>${(nombre(data?.caisse_entrees)-nombre(data?.caisse_sorties)).toLocaleString('fr-FR')} Fc</b>`;
                // Récupération dédiée des remboursements : ne pas dépendre du cache
                // filtré de l'historique, qui peut masquer les écritures d'un autre rôle.
                const finExclusive=new Date(fin); finExclusive.setDate(finExclusive.getDate()+1);
                const refundRes=await dbCloud.from('mouvements_caisse').select('montant,type,nature,created_at')
                  .eq('nature','REMBOURSEMENT').eq('type','SORTIE')
                  .gte('created_at',debut.toISOString()).lt('created_at',finExclusive.toISOString());
                if(!refundRes.error){
                  const totalRembourse= (refundRes.data||[]).reduce((s,m)=>s+nombre(m.montant),0);
                  if(r)r.innerHTML=`Remboursements<b>${totalRembourse.toLocaleString('fr-FR')} Fc</b>`;
                }
            }catch(e){if(b)b.innerHTML='Bénéfice<b>Indisponible</b>';console.warn('KPI bénéfice flux:',e);}
            if(!arr.length){el.innerHTML='<p style="text-align:center;color:#718096;">Aucun mouvement financier sur cette période.</p>';return;}
            el.innerHTML=arr.map(m=>{const entree=m.type==='ENTREE';const nature=m.nature||'MANUEL';return `<div class="list-item" style="background:#f8fafc;border-left:4px solid ${entree?'#16a34a':'#dc2626'};padding:9px 12px;margin-bottom:6px;border-radius:6px;font-size:.85rem;"><div><b>${entree?'+':'-'}${nombre(m.montant)} Fc</b> · ${m.mode||'ESPECES'} · <span style="font-weight:700;">${nature}</span><br><small>${m.created_at?new Date(m.created_at).toLocaleString('fr-FR'):''} · ${m.assistant||'Système'}</small><br><span>${m.motif||''}</span>${m.ticket_id?`<br><small>Ticket : ${m.ticket_id}</small>`:''}${m.reference_id?` · <small>Réf : ${m.reference_id}</small>`:''}</div></div>`}).join('');
        }
        let topsAvancesLimite=10, topsAvancesType='ventes', topsDormantJours=90;function changerJoursDormants(v){topsDormantJours=Number(v)||90;chargerTopsAvances('dormants')}function changerLimiteTops(v){topsAvancesLimite=Number(v)||10;chargerTopsAvances(topsAvancesType)}function selecteurLimiteTops(total,shown){return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;"><small style="color:#64748b;">${shown} affiché(s) sur ${total}</small>${topsAvancesType==='dormants'?`<label style="font-size:.85rem;">Sans vente depuis : <select onchange="changerJoursDormants(this.value)" style="width:auto;display:inline-block;padding:4px 8px;">${[30,60,90,180].map(n=>`<option value="${n}"${n===topsDormantJours?' selected':''}>${n} j</option>`).join('')}</select></label>`:''}<label style="font-size:.85rem;">Afficher : <select onchange="changerLimiteTops(this.value)" style="width:auto;display:inline-block;padding:4px 8px;">${[10,25,50,100].map(n=>`<option value="${n}"${n===topsAvancesLimite?' selected':''}>${n}</option>`).join('')}</select></label></div>`}
        async function chargerTopsAvances(type){type=type||topsAvancesType;topsAvancesType=type;const el=document.getElementById('advanced-tops');if(!el)return;const lines={};financeTicketsCache.forEach(t=>{});try{const data=await lireToutesLesLignes(()=>dbCloud.from('ticket_lignes').select('*').eq('statut','VALIDE').order('id',{ascending:true}));const now=Date.now(), agg={};(data||[]).forEach(l=>{const id=l.produit_id;if(!agg[id])agg[id]={nom:l.nom,qte:0,ca:0,marge:0};agg[id].qte+=nombre(l.quantite);agg[id].ca+=nombre(l.total);agg[id].marge+=nombre(l.profit)});let arr=Object.values(agg);if(type==='rentabilite')arr.sort((a,b)=>b.marge-a.marge);else if(type==='categories'){const cats={};(data||[]).forEach(l=>{const prod=inventaire.find(p=>String(p.id)===String(l.produit_id));const c=prod?.categorie||'Non classé';if(!cats[c])cats[c]={nom:c,qte:0,ca:0,marge:0};cats[c].qte+=nombre(l.quantite);cats[c].ca+=nombre(l.total);cats[c].marge+=nombre(l.profit)});arr=Object.values(cats).sort((a,b)=>b.ca-a.ca)}else if(type==='dormants'){const coupure=Date.now()-topsDormantJours*86400000;const vendus=new Set((data||[]).filter(l=>new Date(l.created_at).getTime()>=coupure).map(l=>String(l.produit_id)));arr=inventaire.filter(p=>p.actif!==false&&nombre(p.stock)>0&&!vendus.has(String(p.id))).map(p=>({nom:p.nom,stock:nombre(p.stock),immobilise:nombre(p.stock)*nombre(p.pua)})).sort((a,b)=>b.immobilise-a.immobilise)}else arr.sort((a,b)=>b.qte-a.qte);const totalTops=arr.length;arr=arr.slice(0,topsAvancesLimite);el.innerHTML=arr.length?`${selecteurLimiteTops(totalTops,arr.length)}<div style="max-height:70vh;overflow:auto;"><table class="table"><thead><tr><th>#</th><th>Produit</th>${type==='dormants'?'<th>Stock</th><th>Immobilisé</th>':'<th>Qté</th><th>CA</th><th>Marge</th>'}</tr></thead><tbody>${arr.map((x,i)=>`<tr><td>${i+1}</td><td><b>${escapeHtml(x.nom)}</b></td>${type==='dormants'?`<td>${x.stock}</td><td>${x.immobilise.toFixed(0)} Fc</td>`:`<td>${x.qte.toFixed(0)}</td><td>${x.ca.toFixed(0)} Fc</td><td>${x.marge.toFixed(0)} Fc</td>`}</tr>`).join('')}</tbody></table></div>`:'<p>Aucune donnée.</p>';renderMarginMatrix(agg)}catch(e){el.innerHTML='<p style="color:#b91c1c;">Erreur tops : '+e.message+'</p>'}}
        function renderMarginMatrix(agg){const el=document.getElementById('sales-margin-matrix');if(!el)return;const arr=Object.values(agg);const avgQ=arr.length?arr.reduce((s,x)=>s+x.qte,0)/arr.length:0;const avgM=arr.length?arr.reduce((s,x)=>s+x.marge,0)/arr.length:0;const buckets=[['⭐ Stars',arr.filter(x=>x.qte>=avgQ&&x.marge>=avgM)],['📦 Volume',arr.filter(x=>x.qte>=avgQ&&x.marge<avgM)],['💎 Opportunités',arr.filter(x=>x.qte<avgQ&&x.marge>=avgM)],['🐌 Dormants',arr.filter(x=>x.qte<avgQ&&x.marge<avgM)]];el.innerHTML='<h4>Matrice ventes × marge</h4><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;">'+buckets.map(b=>`<div style="background:#f8fafc;border-radius:10px;padding:10px;"><b>${b[0]}</b><br><small>${b[1].slice(0,5).map(x=>x.nom).join(', ')||'—'}</small></div>`).join('')+'</div>'}
        function renderCreditDashboard(){const el=document.getElementById('credit-dashboard');if(!el)return;const debts={};financeTicketsCache.forEach(t=>{if(nombre(t.montant_credit)>0&&t.client_id)debts[t.client_id]=(debts[t.client_id]||0)+nombre(t.montant_credit)});financePaymentsCache.forEach(p=>{if(p.client_id)debts[p.client_id]=(debts[p.client_id]||0)-nombre(p.montant)});const arr=Object.entries(debts).map(([id,d])=>({client:clients.find(c=>String(c.id)===id)?.nom||('Client #'+id),d:Math.max(0,d)})).filter(x=>x.d>0).sort((a,b)=>b.d-a.d);const total=arr.reduce((s,x)=>s+x.d,0);el.innerHTML=`<b>${arr.length} débiteur(s) — ${total.toFixed(0)} Fc</b><div style="margin-top:8px;">${arr.slice(0,8).map(x=>`<div style="display:flex;justify-content:space-between;padding:6px;border-bottom:1px solid #eee;"><span>${x.client}</span><b>${x.d.toFixed(0)} Fc</b></div>`).join('')||'<p>Aucun crédit en cours.</p>'}</div>`}
        function renderBriefingFromSummary(data){
            const el=document.getElementById('pharmasys-briefing');
            if(!el)return;
            const d=data||{};
            const ca7=nombre(d.ventes_totales);
            const tickets7=Number(d.tickets||0);
            const rupt=inventaire.filter(p=>p.actif!==false&&stockEstCritique(p.stock,p.categorie)).length;
            const exp=inventaire.filter(p=>p.actif!==false&&p.peremption&&((new Date(p.peremption)-new Date())/86400000)<=30).length;
            el.innerHTML=`<div style="font-size:.95rem;line-height:1.8;">CA 7 jours : <b>${ca7.toLocaleString('fr-FR')} Fc</b> · ${tickets7} tickets · 🔴 ${rupt} ruptures · ⏳ ${exp} péremptions &lt;30j.<br><b>Priorité :</b> ${rupt?'traiter les ruptures imminentes':'activité stock stable'}${exp?' puis sécuriser les produits proches de péremption.':''}</div>`;
        }
        function renderBriefing(){
            // Compatibilité avec les anciens appels : le briefing n'utilise plus financeTicketsCache.
            // Il reste volontairement vide tant qu'aucune agrégation serveur n'est disponible.
            const el=document.getElementById('pharmasys-briefing');
            if(!el)return;
            const rupt=inventaire.filter(p=>p.actif!==false&&stockEstCritique(p.stock,p.categorie)).length;
            const exp=inventaire.filter(p=>p.actif!==false&&p.peremption&&((new Date(p.peremption)-new Date())/86400000)<=30).length;
            el.innerHTML=`<div style="font-size:.95rem;line-height:1.8;">🔎 Données commerciales 7 jours en cours de préparation · 🔴 ${rupt} ruptures · ⏳ ${exp} péremptions &lt;30j.</div>`;
        }
        function renderSmartReorder(){const el=document.getElementById('smart-reorder-dashboard');if(!el)return;const since=new Date();since.setDate(since.getDate()-30);const sold={};historiqueVentes.filter(v=>v.statut==='VALIDE'&&new Date(v.date)>=since).forEach(v=>sold[v.produit_id]=(sold[v.produit_id]||0)+nombre(v.quantite));const rec=inventaire.filter(p=>p.actif!==false).map(p=>{const avg=(sold[p.id]||0)/30,lead=5,safety=Math.max(2,avg*2),need=Math.ceil(avg*(lead+7)+safety-nombre(p.stock));return{p,avg,need}}).filter(x=>x.need>0).sort((a,b)=>b.need-a.need).slice(0,10);el.innerHTML=rec.length?'<table class="table"><thead><tr><th>Produit</th><th>Stock</th><th>Conso/j</th><th>Rupture estimée</th><th>Suggestion</th></tr></thead><tbody>'+rec.map(x=>`<tr><td>${x.p.nom}</td><td>${nombre(x.p.stock)}</td><td>${x.avg.toFixed(1)}</td><td>${x.avg>0?(nombre(x.p.stock)/x.avg).toFixed(1)+' j':'—'}</td><td><b>${x.need}</b></td></tr>`).join('')+'</tbody></table>':'<p>Pas de réapprovisionnement urgent selon les 30 derniers jours.</p>'}
        function renderForecast(){const el=document.getElementById('sales-forecast-dashboard');if(!el)return;const days={};financeTicketsCache.forEach(t=>{days[t.date]=(days[t.date]||0)+nombre(t.montant_total)});const vals=Object.values(days);const avg=vals.length?vals.slice(-30).reduce((a,b)=>a+b,0)/Math.min(vals.length,30):0;el.innerHTML=`<h4>📈 Prévision simple</h4><p>CA moyen journalier récent : <b>${avg.toFixed(0)} Fc</b>. Prévision indicative des 7 prochains jours : <b>${(avg*7).toFixed(0)} Fc</b>.</p>`}
        function renderAnomalies(){const c=document.getElementById('cash-anomaly-dashboard'),s=document.getElementById('stock-anomaly-dashboard');if(!c||!s)return;const by={};financeTicketsCache.forEach(t=>{by[t.assistant]=(by[t.assistant]||0)+1});const avg=Object.values(by).length?Object.values(by).reduce((a,b)=>a+b,0)/Object.values(by).length:0;const unusual=Object.entries(by).filter(x=>x[1]>avg*2);const cancels=historiqueVentes.filter(v=>v.statut==='ANNULEE').length;c.innerHTML=`${unusual.length?'<b>⚠️ Activité inhabituelle :</b> '+unusual.map(x=>x[0]+' ('+x[1]+' tickets)').join(', '):'✅ Aucun pic de ventes inhabituel détecté.'}<br>${cancels?'⚠️ '+cancels+' ligne(s) de vente annulée(s) à vérifier.':'✅ Pas d’annulation détectée.'}`;const adj=mouvementsStock.filter(m=>String(m.type).includes('AJUSTEMENT')).reduce((o,m)=>{o[m.produit_id]=(o[m.produit_id]||0)+1;return o},{});const suspects=Object.entries(adj).filter(x=>x[1]>=2).slice(0,8);s.innerHTML='<b>📦 Anomalies stock :</b> '+(suspects.length?suspects.map(x=>(inventaire.find(p=>String(p.id)===x[0])?.nom||x[0])+' — '+x[1]+' ajustements').join('<br>'):'Aucune répétition d’ajustement détectée.')}

        async function chargerDepensesAssistant(){
            const list=document.getElementById('assistant-expense-list'), summary=document.getElementById('assistant-expense-summary');
            if(!utilisateurConnecte || rolePeutGerer()) return;
            if(!dbCloud){
                if(summary) summary.innerHTML='<span style="color:#64748b;">Connexion indisponible. Les dépenses seront actualisées dès que la connexion sera rétablie.</span>';
                if(list) list.innerHTML='<p style="color:#718096;text-align:center;">Aucune donnée distante disponible.</p>';
                return;
            }
            if(summary) summary.innerHTML='<span style="color:#64748b;">Actualisation des dépenses...</span>';
            if(list) list.innerHTML='<p style="color:#64748b;">Actualisation...</p>';
            try{
                const debut=new Date(); debut.setHours(0,0,0,0);
                const {data,error}=await dbCloud.from('mouvements_caisse').select('*').eq('nature','DEPENSE').eq('assistant_id',utilisateurConnecte.id).gte('created_at',debut.toISOString()).order('created_at',{ascending:false}).limit(100);
                if(error) throw error;
                const rows=data||[], total=rows.reduce((s,x)=>s+nombre(x.montant),0);
                if(summary) summary.innerHTML=`<b>Total signalé aujourd'hui : ${total.toLocaleString('fr-FR')} Fc</b> · ${rows.length} dépense(s)`;
                if(list) list.innerHTML=rows.length?rows.map(x=>`<div style="padding:8px;border-bottom:1px solid #fed7aa;display:flex;justify-content:space-between;gap:8px;"><div><b>${x.motif||'Dépense'}</b><br><small>${new Date(x.created_at).toLocaleTimeString('fr-FR')} · ${x.mode||'ESPECES'}</small></div><b style="color:#b45309;">-${nombre(x.montant).toLocaleString('fr-FR')} Fc</b></div>`).join(''):'<p style="color:#718096;text-align:center;">Aucune dépense signalée aujourd’hui.</p>';
            }catch(e){console.error(e);if(list)list.innerHTML=`<p style="color:#b91c1c;">Impossible de charger les dépenses : ${e.message}</p>`;}
        }
        async function enregistrerDepenseAssistant(){
            if(!utilisateurConnecte){alert('Veuillez vous connecter.');return;}
            const amount=Number(document.getElementById('assistant-expense-amount')?.value||0);
            const category=document.getElementById('assistant-expense-category')?.value||'AUTRE';
            const note=(document.getElementById('assistant-expense-note')?.value||'').trim();
            if(!Number.isFinite(amount)||amount<=0){alert('Saisissez un montant valide.');return;}
            if(!note){alert('Indiquez le motif de la dépense.');return;}
            const motif=`${category} — ${note}`;
            const payload={p_montant:amount,p_mode:'ESPECES',p_motif:motif,p_observation:note};
            try{
                if(!reseauDisponible()){
                    await enqueueOfflineOperation('DEPENSE_ASSISTANT',payload);
                    const a=document.getElementById('assistant-expense-amount'),n=document.getElementById('assistant-expense-note'); if(a)a.value=''; if(n)n.value='';
                    alert('Dépense enregistrée hors-ligne. Elle sera synchronisée à la reconnexion.');
                    return;
                }
                const {error}=await dbCloud.rpc('enregistrer_depense_assistant',payload); if(error)throw error;
                const a=document.getElementById('assistant-expense-amount'),n=document.getElementById('assistant-expense-note'); if(a)a.value=''; if(n)n.value='';
                await chargerDepensesAssistant();
                alert('Dépense signalée et enregistrée.');
            }catch(e){console.error(e);alert('Impossible d’enregistrer la dépense : '+e.message);}
        }
        async function chargerDepensesAdmin(){
            const list=document.getElementById('admin-expenses-list'), summary=document.getElementById('admin-expenses-summary');
            if(!dbCloud||!rolePeutGerer()||!list)return;
            list.innerHTML='<p style="color:#64748b;">Chargement...</p>';
            try{
                const periode=lirePeriodeFinance();
                let q=dbCloud.from('mouvements_caisse').select('*').eq('nature','DEPENSE').order('created_at',{ascending:false}).limit(300);
                if(periode.debut)q=q.gte('created_at',periode.debut+'T00:00:00').lte('created_at',periode.fin+'T23:59:59');
                const {data,error}=await q;if(error)throw error;
                const rows=data||[], total=rows.reduce((s,x)=>s+nombre(x.montant),0);
                const by={};rows.forEach(x=>{const k=x.assistant||'Inconnu';by[k]=(by[k]||0)+nombre(x.montant);});
                if(summary)summary.innerHTML=`<b>${total.toLocaleString('fr-FR')} Fc</b> · ${rows.length} dépense(s) · ${Object.entries(by).map(([k,v])=>`${k}: ${v.toLocaleString('fr-FR')} Fc`).join(' · ')||'Aucune'}`;
                list.innerHTML=rows.length?rows.map(x=>`<div style="padding:8px;border-bottom:1px solid #fed7aa;display:flex;justify-content:space-between;gap:8px;"><div><b>${x.motif||'Dépense'}</b><br><small>${new Date(x.created_at).toLocaleString('fr-FR')} · ${x.assistant||'Système'}</small></div><b style="color:#b45309;">-${nombre(x.montant).toLocaleString('fr-FR')} Fc</b></div>`).join(''):'<p style="color:#718096;text-align:center;">Aucune dépense sur la période.</p>';
            }catch(e){list.innerHTML=`<p style="color:#b91c1c;">Erreur : ${e.message}</p>`;}
        }
        async function chargerCreditsClients(){
            if(!dbCloud||!rolePeutGerer())return;
            try{
                const {data,error}=await dbCloud.rpc('get_credit_balances'); if(error)throw error;
                const rows=data||[], total=rows.reduce((s,x)=>s+nombre(x.solde),0), el=document.getElementById('credit-dashboard');
                if(!el)return;
                el.innerHTML=`<b>${rows.length} débiteur(s) — ${total.toLocaleString('fr-FR')} Fc</b><div style="margin-top:8px;">${rows.slice(0,20).map(x=>`<div style="display:flex;justify-content:space-between;padding:6px;border-bottom:1px solid #eee;"><span>${x.client_nom||('Client #'+x.client_id)}<br><small>${x.telephone||''}</small></span><b>${nombre(x.solde).toLocaleString('fr-FR')} Fc</b></div>`).join('')||'<p>Aucun crédit en cours.</p>'}</div>`;
            }catch(e){console.error(e);}
        }
        async function chargerHistoriqueTicketsAssistant(){
            const el=document.getElementById('assistant-sales-history'); if(!el||!dbCloud||!utilisateurConnecte)return;
            el.innerHTML='<p style="color:#64748b;">Chargement des tickets…</p>';
            try{
                let q=dbCloud.from('tickets').select('id,date,heure,assistant,assistant_id,nb_articles,montant_total,statut,mode_paiement').order('created_at',{ascending:false}).limit(100);
                if(!rolePeutGerer()) q=q.eq('assistant_id',utilisateurConnecte.id);
                const {data,error}=await q; if(error)throw error;
                const rows=data||[];
                el.innerHTML=rows.length?rows.map(t=>`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 2px;border-bottom:1px solid #e2e8f0;"><div style="min-width:0;"><b>Ticket ${String(t.id)}</b> ${t.statut==='ANNULEE'?'<span style="color:#dc2626;font-weight:700;">ANNULE</span>':''}<br><small>${t.date||''} ${t.heure||''} · ${Number(t.nb_articles||0)} article(s)</small><br><b>${nombre(t.montant_total).toLocaleString('fr-FR')} Fc</b></div><button type="button" style="width:auto;white-space:nowrap;padding:7px 10px;" onclick='afficherTicketDetail(${JSON.stringify(String(t.id))})'>Détail / actions</button></div>`).join(''):'<p style="color:#64748b;">Aucun ticket trouvé.</p>';
            }catch(e){console.error(e);el.innerHTML='<p style="color:#b91c1c;">Impossible de charger les tickets : '+String(e.message||e)+'</p>';}
        }

        async function chargerMesCredits(){
            if(!dbCloud||!utilisateurConnecte)return;
            const el=document.getElementById('assistant-credit-list');if(!el)return;
            try{
                const {data,error}=await dbCloud.from('tickets').select('id,date,heure,montant_total,montant_credit,client_id').eq('assistant_id',utilisateurConnecte.id).gt('montant_credit',0).eq('statut','VALIDE').order('created_at',{ascending:false}).limit(20);
                if(error)throw error;
                el.innerHTML=(data||[]).map(t=>`<div style="padding:7px;border-bottom:1px solid #e2e8f0;"><b>${clients.find(c=>String(c.id)===String(t.client_id))?.nom||'Client'}</b> · Ticket ${t.id}<br><small>${t.date} ${t.heure||''}</small><b style="float:right;color:#b45309;">${nombre(t.montant_credit).toLocaleString('fr-FR')} Fc</b></div>`).join('')||'<p style="color:#718096;text-align:center;">Aucune vente à crédit enregistrée.</p>';
            }catch(e){el.innerHTML=`<p style="color:#b91c1c;">Erreur crédits : ${e.message}</p>`;}
        }

        async function validerPanier() {
            if (!utilisateurConnecte) { alert("Veuillez vous connecter."); return; }
            if (!panier || panier.length === 0) { alert("Le panier est vide."); return; }
            const btn = document.getElementById("btn-valider-panier");
            const btnOriginalHTML = btn ? btn.innerHTML : "";
            if (btn) { btn.disabled = true; btn.innerHTML = "<span class='btn-spinner'></span>Validation..."; }

            try {
                const numeroTicket = genererNumeroTicket();
                const maintenant = new Date();
                const offset = maintenant.getTimezoneOffset();
                const dateLocale = new Date(maintenant.getTime() - offset * 60000).toISOString().split("T")[0];
                const heureLocale = maintenant.toLocaleTimeString("fr-FR");
                let montantTotal = 0, beneficeTotal = 0, nbArticles = 0;
                const lignesRpc = [];

                for (const ligne of panier) {
                    const produit = inventaire.find(p => p.id == ligne.id);
                    if (!produit) throw new Error("Produit introuvable : " + ligne.nom);
                    const qte = Number(ligne.quantite);
                    if (!Number.isFinite(qte) || qte <= 0) throw new Error("Quantité invalide pour " + produit.nom);
                    if (Number(produit.stock) < qte) throw new Error("Stock insuffisant pour " + produit.nom);
                    const pua = Number(ligne.pua ?? produit.pua ?? 0);
                    const pvu = Number(ligne.pvu ?? produit.pvu ?? 0);
                    montantTotal += qte * pvu;
                    beneficeTotal += qte * (pvu - pua);
                    nbArticles += qte;
                    lignesRpc.push({ produit_id: Number(produit.id), quantite: qte });
                }

                const paiements = construirePaiementsVente(montantTotal);
                if (!reseauDisponible()) {
                    const venteOffline = { ticket: { id:numeroTicket, date:dateLocale, heure:heureLocale, assistant:utilisateurConnecte.nom, assistant_id:utilisateurConnecte.id, nb_articles:nbArticles, montant_total:montantTotal, benefice_total:beneficeTotal, statut:"VALIDE", mode_paiement: paiements.length > 1 ? "MIXTE" : (paiements[0]?.mode || "ESPECES"), paiements:paiements }, lignes:[], mouvements:[], historique:[], stocks:[] };
                    for (const ligne of panier) {
                        const produit = inventaire.find(p => p.id == ligne.id);
                        const avant = Number(produit.stock);
                        const apres = Number((avant - Number(ligne.quantite)).toFixed(2));
                        const total = Number((Number(ligne.quantite) * Number(ligne.pvu)).toFixed(2));
                        const profit = Number((Number(ligne.quantite) * (Number(ligne.pvu) - Number(ligne.pua))).toFixed(2));
                        venteOffline.lignes.push({ ticket_id:numeroTicket, produit_id:produit.id, nom:produit.nom, quantite:ligne.quantite, pua:ligne.pua, pvu:ligne.pvu, total:total, profit:profit, statut:"VALIDE" });
                        venteOffline.historique.push({ id:numeroTicket+"-"+produit.id, date:dateLocale, heure:heureLocale, assistant:utilisateurConnecte.nom, assistant_id:utilisateurConnecte.id, produit_id:produit.id, nom:produit.nom, quantite:ligne.quantite, pua:ligne.pua, pvu:ligne.pvu, total:total, profit:profit, statut:"VALIDE" });
                        venteOffline.mouvements.push({ date:maintenant.toLocaleDateString("fr-FR")+" "+maintenant.toLocaleTimeString("fr-FR"), created_at:maintenant.toISOString(), assistant:utilisateurConnecte.nom, produit_id:Number(produit.id), produit:produit.nom, type:"VENTE", quantite:nombre(ligne.quantite), stock_avant:avant, stock_apres:apres, observation:"Vente "+numeroTicket, ticket:numeroTicket });
                        venteOffline.stocks.push({ id:produit.id, apres:apres });
                        produit.stock = apres;
                    }
                    await enqueueOfflineOperation("VENTE", {ticket: venteOffline.ticket, lignes: venteOffline.lignes, paiements: venteOffline.ticket.paiements});
                    panier = [];
                    renderPanier();
                    setConnectionStatus("offline");
                    alert("Vente enregistrée hors-ligne. Elle sera synchronisée à la reconnexion. Ticket : " + numeroTicket);
                    return;
                }

                setConnectionStatus("syncing");
                const { data, error } = await dbCloud.rpc("valider_vente", {
                    p_ticket_id: numeroTicket,
                    p_date: dateLocale,
                    p_heure: heureLocale,
                    p_assistant: utilisateurConnecte.nom,
                    p_assistant_id: utilisateurConnecte.id,
                    p_lignes: lignesRpc,
                    p_paiements: paiements
                });

                if (error) {
                    const status = Number(error.status || error.code || 0);
                    if (status === 401 || /invalid api key|api key/i.test(error.message || "")) {
                        throw new Error("Authentification Supabase refusée (401) : vérifiez que la clé anon/publishable correspond bien à l'URL du même projet Supabase.");
                    }
                    if (/function .*valider_vente|does not exist|schema cache/i.test(error.message || "")) {
                        throw new Error("La fonction Supabase valider_vente V13 n'est pas encore installée. Exécutez la migration V13 dans Supabase.");
                    }
                    throw new Error(error.message || "Validation de la vente impossible");
                }
                if (!data || data.success !== true) throw new Error("Supabase n'a pas confirmé la vente.");

                panier = [];
                renderPanier();
                const qty = document.getElementById("sale-qty"); if (qty) qty.value = 1;
                const selected = document.getElementById("ast-selected-area"); if (selected) selected.style.display = "none";
                selectedProductIdAst = null;
                await chargerDonnees();
                setConnectionStatus("online");
                alert("Vente enregistrée avec succès. Ticket : " + numeroTicket);
            } catch (err) {
                console.error("Erreur validerPanier :", err);
                alert("Vente non enregistrée : " + (err.message || err));
                setConnectionStatus(reseauDisponible() ? "online" : "offline");
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = btnOriginalHTML; }
            }
        }

        function genererNumeroTicket() {
            const maintenant = new Date();
            const annee = maintenant.getFullYear();
            const mois = String(maintenant.getMonth() + 1).padStart(2, "0");
            const jour = String(maintenant.getDate()).padStart(2, "0");
            const compteur = Date.now().toString().slice(-4);
            return "TK-" + annee + mois + jour + "-" + compteur;
        }

        function renderPanier() {
            const liste = document.getElementById("cart-list");
            const total = document.getElementById("cart-total");
            if (!liste || !total) return;
            liste.innerHTML = "";
            if (panier.length === 0) {
                liste.innerHTML = "<p style='text-align:center;color:#718096;'>Le panier est vide.</p>";
                total.innerText = "0 Fc";
                const resume = document.getElementById("cart-resume");
                if (resume) resume.innerHTML = "<div style='text-align:center;color:#718096;'>Aucun produit dans le panier.</div>";
                return;
            }
            let totalGeneral = 0;
            const itemsHtml = panier.map((item, index) => {
                const sousTotal = item.quantite * item.pvu;
                totalGeneral += sousTotal;
                const stockActuel = nombre(inventaire.find(p => p.id == item.id) ? inventaire.find(p => p.id == item.id).stock : 0);
                return `<div class="list-item" style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #e2e8f0;"><div><b>${item.nom}</b><br><span style="color:#2563eb;">Prix : ${nombre(item.pvu)} Fc</span><div style="display:flex;align-items:center;gap:8px;margin:8px 0;"><button onclick='diminuerQuantitePanier(${index})' style="width:auto;padding:4px 8px;">-</button><b style="min-width:30px;text-align:center;">${item.quantite}</b><button onclick='augmenterQuantitePanier(${index})' style="width:auto;padding:4px 8px;" ${item.quantite >= stockActuel ? "disabled" : ""}>+</button></div><div style="font-size:13px;color:#16a34a;font-weight:bold;">Sous-total : ${nombre(item.pvu * item.quantite)} Fc</div><div style="font-size:12px;">Stock : ${stockActuel} | Restera : ${stockActuel - item.quantite}</div></div><div style="text-align:right;"><div style="font-weight:bold;">${sousTotal.toFixed(2).replace(/\.00$/,"")} Fc</div><button style="margin-top:5px;background:#dc2626;padding:4px 8px;width:auto;" onclick='supprimerDuPanier(${index})'>X</button></div></div>`;
            });
            const resume = document.getElementById("cart-resume");
            let nbUnites = 0, benefice = 0;
            panier.forEach(item => { nbUnites += nombre(item.quantite); benefice += (nombre(item.pvu) - nombre(item.pua)) * nombre(item.quantite); });
            if (resume) {
                if (resume) resume.innerHTML = `<div style="display:flex;justify-content:space-between;"><span>Produits differents</span><b>${panier.length}</b></div><div style="display:flex;justify-content:space-between;margin-top:4px;"><span>Quantite totale</span><b>${nbUnites}</b></div><div style="display:flex;justify-content:space-between;margin-top:4px;"><span>Montant total</span><b>${totalGeneral.toFixed(2).replace(/\.00$/,"")} Fc</b></div><div style="display:flex;justify-content:space-between;margin-top:4px;color:#16a34a;"><span>Benefice estime</span><b>${benefice.toFixed(2).replace(/\.00$/,"")} Fc</b></div>`;
            }
            total.innerText = totalGeneral.toFixed(2).replace(/\.00$/,"") + " Fc";
        }

        function supprimerDuPanier(index) { panier.splice(index,1); renderPanier(); }
        function augmenterQuantitePanier(index) {
            const ligne = panier[index]; if (!ligne) return;
            const produit = inventaire.find(p => p.id == ligne.id); if (!produit) return;
            if (ligne.quantite + 1 > nombre(produit.stock)) { alert("Stock insuffisant."); return; }
            ligne.quantite++; renderPanier();
        }
        function diminuerQuantitePanier(index) {
            const ligne = panier[index]; if (!ligne) return;
            ligne.quantite--; if (ligne.quantite <= 0) panier.splice(index,1);
            renderPanier();
        }
        function viderPanier() {
            if (panier.length === 0) return;
            if (!confirm("Vider le panier ?")) return;
            panier = []; renderPanier();
        }

        async function annulerVente(idVente) {
            const evt = (typeof event !== "undefined") ? event : null;
            const btn = evt && evt.currentTarget ? evt.currentTarget : null;
            if (btn && btn.disabled) return;
            if (btn) { btn.disabled = true; btn.dataset.originalText = btn.innerText; btn.innerText = "Annulation..."; }
            try {
                const vente = historiqueVentes.find(v => String(v.id) === String(idVente));
                if (!vente) throw new Error("Vente introuvable");
                if (vente.statut === "ANNULEE") { alert("Vente deja annulee."); return; }
                if (!confirm("Annuler la vente de " + (vente.nom || "") + " ?")) return;
                const payload={p_historique_id:String(vente.id)};
                if(!reseauDisponible()){await enqueueOfflineOperation("ANNULER_LIGNE_HISTORIQUE",payload);alert("Annulation mise en attente hors-ligne. Le stock sera restauré lors de la synchronisation.");return;}
                const { data, error } = await dbCloud.rpc("annuler_ligne_ticket", payload);
                if (error) throw error;
                if (!data || data.success !== true) throw new Error(data && data.message ? data.message : "Annulation non confirmée");
                await chargerDonnees();
                alert("Article annulé : stock restitué et remboursement enregistré.");
            } catch (error) {
                console.error(error);
                alert("Erreur lors de l'annulation : " + (error.message || error));
            } finally {
                if (btn) { btn.disabled = false; btn.innerText = btn.dataset.originalText || "Annuler"; }
            }
        }

        async function annulerArticleTicket(ligneId) {
            const evt = (typeof event !== "undefined") ? event : null;
            const btn = evt && evt.currentTarget ? evt.currentTarget : null;
            if (btn && btn.disabled) return;
            if (btn) { btn.disabled = true; btn.dataset.originalText = btn.innerText; btn.innerText = "..."; }
            try {
                if (!confirm("Annuler cet article et restituer exactement sa quantité en stock ?")) return;
                const payload={p_ligne_id:Number(ligneId)};
                if(!reseauDisponible()){await enqueueOfflineOperation("ANNULER_ARTICLE",payload);alert("Annulation de l'article mise en attente hors-ligne.");return;}
                const { data, error } = await dbCloud.rpc("annuler_article_ticket", payload);
                if (error) throw error;
                if (!data || data.success !== true) throw new Error(data && data.message ? data.message : "Annulation non confirmée");
                await chargerDonnees();
                if (ticketActuel && ticketActuel.id) await afficherTicketDetail(ticketActuel.id);
                alert("Article annulé : stock restitué et remboursement enregistré.");
            } catch (error) {
                console.error(error);
                alert("Erreur lors de l'annulation de l'article : " + (error.message || error));
            } finally {
                if (btn) { btn.disabled = false; btn.innerText = btn.dataset.originalText || "Annuler"; }
            }
        }

        async function annulerTicket() {
            if (!ticketActuel || !ticketActuel.id) return;
            const btn = document.querySelector("#ticket-modal button[onclick=\"annulerTicket()\"]");
            if (btn && btn.disabled) return;
            if (ticketActuel.statut === "ANNULEE") { alert("Ticket deja annule."); return; }
            if (!confirm("Annuler entierement le ticket " + ticketActuel.id + " ? Le stock de toutes les lignes sera restitue.")) return;
            if (btn) { btn.disabled = true; btn.dataset.originalText = btn.innerText; btn.innerText = "..."; }
            try {
                const payload={p_ticket_id:String(ticketActuel.id)};
                if(!reseauDisponible()){await enqueueOfflineOperation("ANNULER_TICKET",payload);alert("Annulation du ticket mise en attente hors-ligne.");return;}
                const { data, error } = await dbCloud.rpc("annuler_ticket", payload);
                if (error) throw error;
                if (!data || data.success !== true) throw new Error(data && data.message ? data.message : "Annulation non confirmée");
                await chargerDonnees();
                document.getElementById("ticket-modal").style.display = "none";
                ticketActuel = null;
                alert("Ticket annulé : stock restitué et remboursements enregistrés selon les paiements d’origine.");
            } catch (error) {
                console.error(error);
                alert("Erreur lors de l'annulation du ticket : " + (error.message || error));
            } finally {
                if (btn) { btn.disabled = false; btn.innerText = btn.dataset.originalText || "C"; }
            }
        }

        async function imprimerTicket(ticketId) {
            try {
                const { data: ticket, error } = await dbCloud.from("tickets").select("*").eq("id", ticketId).single();
                if (error || !ticket) { alert("Ticket introuvable."); return; }
                const { data: lignes, error: errL } = await dbCloud.from("ticket_lignes").select("*").eq("ticket_id", ticketId);
                if (errL) { alert("Lignes introuvables."); return; }
                const infos = await obtenirInfosPharmacie();
                let html = "<html><head><title>Ticket " + ticketId + "</title><style>body{font-family:monospace;font-size:12px;width:280px;margin:0 auto;padding:10px;}h2{text-align:center;margin:5px 0;}hr{border:none;border-top:1px dashed #999;margin:8px 0;}table{width:100%;border-collapse:collapse;}td{padding:2px 0;}.right{text-align:right;}.center{text-align:center;}</style></head><body>";
                if (infos.logo_url) html += `<div class="center"><img src="${infos.logo_url}" style="width:80px;height:80px;object-fit:contain;"></div>`;
                html += "<h2>" + (infos.nom || "Pharmacie") + "</h2>";
                if (infos.adresse) html += `<div class="center">${infos.adresse}</div>`;
                if (infos.telephone) html += `<div class="center">Tel: ${infos.telephone}</div>`;
                html += "<hr><div>Ticket: " + ticketId + "</div><div>Date: " + ticket.date + " " + (ticket.heure||"") + "</div><div>Vendeur: " + ticket.assistant + "</div><hr><table>";
                (lignes||[]).forEach(l => {
                    html += `<tr><td>${l.quantite}x ${l.nom}</td><td class="right">${nombre(l.total)} Fc</td></tr>`;
                });
                html += `</table><hr><div style="font-size:16px;font-weight:bold;">TOTAL: ${nombre(ticket.montant_total)} Fc</div><hr>`;
                html += "<div class='center'>Merci de votre confiance</div>";
                if (infos.slogan) html += `<div class="center" style="font-style:italic;">${infos.slogan}</div>`;
                html += "</body></html>";
                const w = window.open("", "_blank");
                w.document.write(html); w.document.close(); w.print();
            } catch (e) { console.error(e); alert("Erreur impression : " + e.message); }
        }

        async function exporterTicketPDF() {
            if (!ticketActuel) return;
            alert("Export PDF non disponible dans cette version.");
        }

        async function partagerTicket() {
            if (!ticketActuel) return;
            const texte = "Ticket " + ticketActuel.id + " - Total: " + nombre(ticketActuel.montant_total) + " Fc";
            if (navigator.share) { try { await navigator.share({ title:"Ticket PharmaSys", text:texte }); } catch(e){} }
            else { navigator.clipboard.writeText(texte); alert("Ticket copie."); }
        }

        function fermerTicket() {
            document.getElementById("ticket-modal").style.display = "none";
            ticketActuel = null;
        }

        function renderBilanVentes() {
            const container = document.getElementById("bilan-ventes");
            if (!container) return;
            const ventesValides = historiqueVentes.filter(v => v.statut === "VALIDE");
            const nbVentes = ventesValides.length;
            const totalMontant = ventesValides.reduce((s,v) => s + nombre(v.total), 0);
            const totalBenefice = ventesValides.reduce((s,v) => s + nombre(v.profit), 0);
            container.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;"><div style="text-align:center;"><div style="font-size:11px;color:#718096;">Ventes</div><div style="font-size:20px;font-weight:bold;color:var(--primary-dark);">${nbVentes}</div></div><div style="text-align:center;"><div style="font-size:11px;color:#718096;">Montant</div><div style="font-size:20px;font-weight:bold;color:#2563eb;">${totalMontant.toFixed(0)} Fc</div></div><div style="text-align:center;"><div style="font-size:11px;color:#718096;">Benefice</div><div style="font-size:20px;font-weight:bold;color:#16a34a;">${totalBenefice.toFixed(0)} Fc</div></div></div>`;
        }

        function renderAdminScreen() {
            const log = document.getElementById("admin-sales-log");
            if (!log) return;
            const ventesTriees = [...historiqueVentes].sort((a,b) => (b.date + (b.heure||"")).localeCompare(a.date + (a.heure||"")));
            if (ventesTriees.length === 0) { log.innerHTML = "<p style='text-align:center;color:#718096;'>Aucune vente.</p>"; return; }
            log.innerHTML = ventesTriees.map(v => {
                const estAnnulee = v.statut === "ANNULEE";
                const bg = estAnnulee ? "#fef2f2" : "#f0fff4";
                const border = estAnnulee ? "var(--danger)" : "var(--success)";
                return `<div class="list-item" style="background:${bg};border-left:4px solid ${border};padding:8px 12px;margin-bottom:5px;border-radius:4px;font-size:0.85rem;"><div><b>${v.nom||""}</b> - ${nombre(v.quantite)} u a ${nombre(v.pvu)} Fc<br><small>${v.date} ${v.heure||""} | ${v.assistant}</small></div><div style="text-align:right;"><b>${nombre(v.total)} Fc</b>${estAnnulee ? " <span class='badge alert'>ANNULEE</span>" : ""}<button onclick='annulerVente(${JSON.stringify(v.id)})' style="width:auto;padding:4px 8px;font-size:0.75rem;background:var(--danger);margin-left:5px;" ${estAnnulee ? "disabled" : ""}>Annuler</button></div></div>`;
            }).join("");
        }

        function renderTop10Ventes() {
            const container = document.getElementById("admin-top-10-liste");
            if (!container) return;
            const ventesValides = historiqueVentesTop10.filter(v => v.statut === "VALIDE");
            const parProduit = {};
            ventesValides.forEach(v => {
                if (!parProduit[v.produit_id]) parProduit[v.produit_id] = { nom:v.nom, qte:0, montant:0, profit:0 };
                parProduit[v.produit_id].qte += nombre(v.quantite);
                parProduit[v.produit_id].montant += nombre(v.total);
                parProduit[v.produit_id].profit += nombre(v.profit);
            });
            const top10 = Object.values(parProduit).sort((a,b) => b.qte - a.qte).slice(0, 10);
            if (top10.length === 0) { container.innerHTML = "<p style='text-align:center;color:#718096;'>Aucune vente sur la periode.</p>"; return; }
            let html = "<table class='table'><thead><tr><th>#</th><th>Medicament</th><th>Qte vendue</th><th>Montant</th><th>Benefice</th></tr></thead><tbody>";
            top10.forEach((p, i) => {
                html += `<tr><td>${i+1}</td><td><b>${p.nom}</b></td><td>${p.qte}</td><td>${p.montant.toFixed(0)} Fc</td><td style="color:#16a34a;">${p.profit.toFixed(0)} Fc</td></tr>`;
            });
            html += "</tbody></table>";
            container.innerHTML = html;
        }

        function renderMouvements() {
            const container = document.getElementById("shared-liste-mouvements");
            if (!container) return;
            const note = document.getElementById('movement-visibility-note');
            if (note) note.innerHTML = estAdministrateur() ? "👑 <b>Administrateur :</b> vous voyez tous les flux de la pharmacie." : "👤 <b>Vue personnelle :</b> vous voyez vos flux et les modifications effectuées par l’administrateur.";
            const filtre = document.getElementById("filter-mouvements");
            const filtreTexte = filtre ? filtre.value.toLowerCase().trim() : "";
            let mouvementsAffiches = mouvementsDansPeriode(mouvementsStock).sort((a,b) => (dateLocaleMouvement(b)?.getTime()||0) - (dateLocaleMouvement(a)?.getTime()||0));
            if (filtreTexte) {
                mouvementsAffiches = mouvementsAffiches.filter(m =>
                    (m.produit||"").toLowerCase().includes(filtreTexte) ||
                    (m.type||"").toLowerCase().includes(filtreTexte) ||
                    (m.assistant||"").toLowerCase().includes(filtreTexte)
                );
            }
            if (mouvementsAffiches.length === 0) { container.innerHTML = "<p style='text-align:center;color:#718096;'>Aucun mouvement.</p>"; return; }
            container.innerHTML = mouvementsAffiches.map(m => {
                let couleur, icone;
                switch (m.type) {
                    case "VENTE": couleur = "#dc2626"; icone = "Vente"; break;
                    case "REAPPRO": couleur = "#16a34a"; icone = "Reappro"; break;
                    case "ANNULATION": couleur = "#f59e0b"; icone = "Annul."; break;
                    case "AJUSTEMENT_INVENTAIRE": couleur = "#2563eb"; icone = "Ajust."; break;
                    default: couleur = "#64748b"; icone = m.type;
                }
                return `<div class="list-item" style="background:#f8fafc;border-left:4px solid ${couleur};padding:8px 12px;margin-bottom:5px;border-radius:4px;font-size:0.85rem;"><div><b>${m.produit||""}</b><br><small>${m.date||""} | ${m.assistant||""}</small><br><span style="color:${couleur};font-weight:bold;">${icone}</span> ${nombre(m.quantite)} u (${nombre(m.stock_avant)} -> ${nombre(m.stock_apres)})</div></div>`;
            });
            const k=document.getElementById('movement-kpi-stock'); if(k)k.innerHTML=`Stock<b>${mouvementsAffiches.length} flux</b>`;
            renderMouvementsCaisse();
        }


        function renderArchives() {
            const container = document.getElementById("listeArchives");
            if (!container) return;
            const filtre = document.getElementById("filter-archives");
            const filtreTexte = filtre ? filtre.value.toLowerCase().trim() : "";
            const archives = inventaire.filter(p => p.actif === false);
            const archivesFiltrees = filtreTexte ? archives.filter(p => p.nom.toLowerCase().includes(filtreTexte)) : archives;
            if (archivesFiltrees.length === 0) { container.innerHTML = "<p style='text-align:center;color:#718096;'>Corbeille vide.</p>"; return; }
            container.innerHTML = archivesFiltrees.map(p => {
                return `<div class="list-item" style="background:#f8fafc;padding:8px 12px;margin-bottom:5px;border-radius:4px;font-size:0.85rem;"><div><b>${p.nom}</b><br><small>Stock: ${nombre(p.stock)} | P.V.U: ${nombre(p.pvu)} Fc</small></div><div><button onclick='restaurerProduit(${p.id})' style="width:auto;padding:4px 10px;font-size:0.75rem;background:var(--success);">Restaurer</button></div></div>`;
            }).join("");
        }

        async function archiverProduit() {
            if (!selectedProductIdAdm) return;
            if (!confirm("Archiver cet article ? Il sera deplace vers la corbeille.")) return;
            await dbCloud.from("inventaire").update({ actif: false }).eq("id", selectedProductIdAdm);
            document.getElementById("adm-focus-card").style.display = "none";
            selectedProductIdAdm = null;
            await chargerDonnees();
            alert("Article archive.");
        }

        async function restaurerProduit(id) {
            await dbCloud.from("inventaire").update({ actif: true }).eq("id", id);
            await chargerDonnees();
            alert("Article restaure.");
        }

        async function addNewProduct() {
            const nom = document.getElementById("new-nom").value.trim();
            const pua = nombre(document.getElementById("new-pua").value);
            const pvu = nombre(document.getElementById("new-pvu").value);
            const stock = nombre(document.getElementById("new-stock").value);
            const categorie = document.getElementById("new-categorie").value.trim() || "Non classé";
            if (!nom) { alert("Veuillez saisir un nom."); return; }
            const { error } = await dbCloud.from("inventaire").insert([{ nom:nom, pua:pua, pvu:pvu, stock:stock, categorie:categorie, actif:true, tenant_id:TENANT_ID }]);
            if (error) { alert("Erreur : " + error.message); return; }
            document.getElementById("new-nom").value = "";
            document.getElementById("new-pua").value = "0";
            document.getElementById("new-pvu").value = "0";
            document.getElementById("new-stock").value = "0"; document.getElementById("new-categorie").value = "";
            await chargerDonnees();
            alert("Medicament ajoute.");
        }

        async function modifierProduit() {
            if (!selectedProductIdAdm) return;
            const nom = document.getElementById("focus-nom").innerText.trim();
            const pua = nombre(document.getElementById("focus-input-pua").value);
            const pvu = nombre(document.getElementById("focus-input-pvu").value);
            const peremption = document.getElementById("focus-input-peremption").value || null;
            const categorie = document.getElementById("focus-input-categorie")?.value.trim() || "Non classé";
            const { error } = await dbCloud.from("inventaire").update({ nom:nom, pua:pua, pvu:pvu, peremption:peremption, categorie:categorie }).eq("id", selectedProductIdAdm);
            if (error) { alert("Erreur : " + error.message); return; }
            await chargerDonnees();
            alert("Caracteristiques enregistrees.");
        }

        async function applyReapp() {
            if (!selectedProductIdAdm) return;
            const qte = nombre(document.getElementById("focus-input-reapp").value);
            if (qte <= 0) { alert("Quantite invalide."); return; }
            const produit = inventaire.find(p => p.id == selectedProductIdAdm);
            if (!produit) return;
            const payload={p_produit_id:produit.id,p_quantite:qte,p_observation:"Reapprovisionnement",p_assistant:utilisateurConnecte?utilisateurConnecte.nom:"Système"};
            if(!reseauDisponible()){produit.stock=nombre(produit.stock)+qte;await enqueueOfflineOperation("REAPPRO",payload);document.getElementById("focus-input-reapp").value="";showAdminFocusCard(produit);alert("Réapprovisionnement enregistré hors-ligne. Il sera synchronisé automatiquement.");return;}
            const { data, error } = await dbCloud.rpc("reapprovisionner_stock", payload);
            if (error) { alert("Erreur réapprovisionnement : " + error.message); return; }
            if (!data || data.success !== true) { alert("Réapprovisionnement non confirmé."); return; }
            document.getElementById("focus-input-reapp").value = "";
            await chargerDonnees();
            showAdminFocusCard(inventaire.find(p => p.id == selectedProductIdAdm));
            alert("Stock approvisionne de " + qte + " unites.");
        }

        function switchScreen(screen) {
            const screenIds=["screen-assistant","screen-mouvements","screen-reseau","screen-admin"];
            screenIds.forEach(id=>{const el=document.getElementById(id);if(el)el.style.display="none";});
            document.querySelectorAll(".nav-item").forEach(b=>b.classList.remove("active"));
            const map={assistant:["screen-assistant","nav-assistant"],mouvements:["screen-mouvements","nav-mouvements"],reseau:["screen-reseau","nav-reseau"],admin:["screen-admin","tab-admin-nav"]};
            const cfg=map[screen]; if(!cfg)return; if(screen==='admin'&&(!utilisateurConnecte||!rolePeutGerer()))return;
            const el=document.getElementById(cfg[0]),nav=document.getElementById(cfg[1]); if(el)el.style.display="block"; if(nav)nav.classList.add("active");
            runAfterPaint(async()=>{
                if(screen==='assistant'){if(typeof chargerDepensesAssistant==='function')await chargerDepensesAssistant();if(typeof chargerMesCredits==='function')await chargerMesCredits();if(typeof chargerHistoriqueTicketsAssistant==='function')await chargerHistoriqueTicketsAssistant();}
                else if(screen==='mouvements'){if(typeof renderMouvements==='function')renderMouvements();if(typeof chargerMouvementsCaisse==='function')await chargerMouvementsCaisse();}
                else if(screen==='reseau'){if(typeof actualiserDiagnosticReseau==='function')actualiserDiagnosticReseau();}
                else if(screen==='admin'){if(typeof closeAdminSubSection==='function')closeAdminSubSection();if(typeof renderAdminScreen==='function')renderAdminScreen();if(typeof renderTop10Ventes==='function')renderTop10Ventes();}
            });
        }

        async function chargerTickets(periode = null) {
            if (!dbCloud) return;
            const container = document.getElementById("admin-sales-log");
            if (!container) return;

            // L'historique suit exactement la période active de Finance.
            // Par défaut, Finance est initialisé sur "Aujourd'hui" : l'historique
            // affiche donc uniquement les tickets du jour.
            let p = periode;
            try {
                if (!p || !p.debut || !p.fin) {
                    initialiserPeriodeFinance();
                    p = lirePeriodeFinance();
                }
            } catch (e) {
                console.warn("Période historique tickets :", e);
                p = obtenirPeriodeFinance('today');
            }

            container.innerHTML = `<p style="text-align:center;color:#718096;padding:10px;">Actualisation de l'historique...</p>`;

            let query = dbCloud
                .from("tickets")
                .select("*")
                .gte("date", p.debut)
                .lte("date", p.fin)
                .order("date", { ascending: false })
                .order("heure", { ascending: false });

            // La journée est le cas normal et reste très léger.
            // Pour une période plus longue, on demande explicitement plusieurs
            // pages afin de ne pas subir la limite Supabase par défaut de 1000 lignes.
            const pageSize = 1000;
            let tickets = [];
            let from = 0;

            try {
                while (true) {
                    const { data, error } = await query.range(from, from + pageSize - 1);
                    if (error) throw error;
                    const batch = data || [];
                    tickets.push(...batch);
                    if (batch.length < pageSize) break;
                    from += pageSize;
                }
            } catch (error) {
                console.error("Erreur tickets :", error);
                container.innerHTML = `<p style="text-align:center;color:#dc2626;">Impossible de charger les tickets : ${error.message}</p>`;
                return;
            }

            if (!tickets.length) {
                container.innerHTML = `<p style="text-align:center;color:#718096;">Aucun ticket pour ${libellePeriodeFinance(p)}.</p>`;
                return;
            }

            // On conserve volontairement la présentation historique du premier ZIP.
            container.innerHTML = tickets.map(t => {
                const statut = String(t.statut || "").toUpperCase();
                const annule = statut === "ANNULEE";
                const bg = annule ? "#fff7ed" : "#f0fff4";
                const border = annule ? "#f59e0b" : "var(--success)";
                const statutLabel = annule
                    ? ` <span style="color:#b45309;font-weight:700;">· ANNULÉ</span>`
                    : "";
                return `<div class="list-item" style="background:${bg};border-left:4px solid ${border};padding:8px 12px;margin-bottom:5px;border-radius:4px;font-size:0.85rem;cursor:pointer;" onclick="afficherTicketDetail('${String(t.id).replace(/'/g, "&#39;")}')"><div><b>Ticket ${t.id}</b>${statutLabel}<br><small>${t.date} ${(t.heure||"")} | ${t.assistant || "—"} | ${(t.nb_articles||0)} articles</small></div><div style="text-align:right;"><b>${nombre(t.montant_total)} Fc</b></div></div>`;
            }).join("");
        }

        async function afficherTicketDetail(ticketId) {
            try {
                const { data: ticket, error } = await dbCloud.from("tickets").select("*").eq("id", ticketId).single();
                if (error || !ticket) return;
                if (!rolePeutGerer() && String(ticket.assistant_id) !== String(utilisateurConnecte?.id)) { alert("Vous ne pouvez consulter que vos propres tickets."); return; }
                const { data: lignes, error: errL } = await dbCloud.from("ticket_lignes").select("*").eq("ticket_id", ticketId);
                if (errL) return;
                ticketActuel = ticket;
                const infos = await obtenirInfosPharmacie();
                let html = "<div style=\"text-align:center;margin-bottom:15px;\">";
                if (infos.logo_url) html += "<img src=\"" + infos.logo_url + "\" style=\"width:80px;height:80px;object-fit:contain;margin-bottom:5px;\">";
                html += "<h2 style=\"margin:0;color:var(--primary-dark);\">" + (infos.nom||"Pharmacie") + "</h2>";
                if (infos.adresse) html += "<div style=\"font-size:12px;color:#666;\">" + infos.adresse + "</div>";
                if (infos.telephone) html += "<div style=\"font-size:12px;color:#666;\">Tel: " + infos.telephone + "</div>";
                html += "</div><hr style=\"border:none;border-top:1px dashed #ccc;\">";
                html += "<div style=\"font-size:13px;margin-bottom:10px;\"><div>Ticket: <b>" + ticket.id + "</b></div><div>Date: " + ticket.date + " " + (ticket.heure||"") + "</div><div>Vendeur: " + ticket.assistant + "</div></div>";
                html += "<hr style=\"border:none;border-top:1px dashed #ccc;\"><table style=\"width:100%;font-size:13px;\"><thead><tr><th style=\"text-align:left;padding:4px 0;\">Produit</th><th style=\"text-align:center;\">Qte</th><th style=\"text-align:right;\">Prix</th><th style=\"text-align:right;\">Total</th><th style=\"text-align:right;\">Action</th></tr></thead><tbody>";
                (lignes||[]).forEach(l => {
                    const estAnnulee = l.statut === "ANNULEE";
                    html += "<tr><td style=\"padding:4px 0;\">" + l.nom + (estAnnulee ? " <span style=\"color:#dc2626;font-size:11px;\">ANNULEE</span>" : "") + "</td><td style=\"text-align:center;\">" + l.quantite + "</td><td style=\"text-align:right;\">" + nombre(l.pvu) + " Fc</td><td style=\"text-align:right;\">" + nombre(l.total) + " Fc</td><td style=\"text-align:right;\"><button " + (estAnnulee ? "disabled" : "") + " onclick=\"annulerArticleTicket(" + l.id + ")\" style=\"width:auto;padding:4px 7px;font-size:11px;background:#dc2626;\">Annuler</button></td></tr>";
                });
                html += "</tbody></table><hr style=\"border:none;border-top:1px dashed #ccc;\">";
                html += "<div style=\"display:flex;justify-content:space-between;font-size:18px;font-weight:bold;margin-top:10px;\"><span>TOTAL</span><span>" + nombre(ticket.montant_total) + " Fc</span></div>";
                html += "<div style=\"text-align:center;margin-top:15px;font-size:12px;color:#666;\">Merci de votre confiance</div>";
                document.getElementById("ticket-contenu").innerHTML = html;
                document.getElementById("ticket-modal").style.display = "block";
            } catch (e) { console.error(e); }
        }

        async function chargerAnalyseVentes(periode) {
            const setLoading = (id, text) => { const el = document.getElementById(id); if (el) el.innerHTML = `<p style="text-align:center;color:#718096;">${text}</p>`; };
            try {
                if (!dbCloud) throw new Error("Connexion Supabase indisponible.");
                let query = dbCloud.from("tickets").select("*").eq("statut", "VALIDE");
                const maintenant = new Date();
                if (periode === "custom" || periode === "today" || periode === "yesterday" || periode === "week" || periode === "month") {
                    const p = periode === 'custom' ? lirePeriodeFinance() : obtenirPeriodeFinance(periode === 'semaine' ? 'week' : periode === 'mois' ? 'month' : periode);
                    query=query.gte('date',p.debut).lte('date',p.fin);
                } else if (periode === "semaine" || periode === "mois") {
                    const p=obtenirPeriodeFinance(periode==='semaine'?'week':'month');
                    query=query.gte('date',p.debut).lte('date',p.fin);
                }
                let tickets = null, error = null;
                try { const baseTickets = query.order("date", { ascending: true }).order("id", { ascending: true }); tickets = await lireToutesLesLignes(() => baseTickets); } catch (e) { error = e; }
                if (error) throw error;
                const ventesValides = tickets || [];
                const nbTickets = ventesValides.length;
                const totalMontant = ventesValides.reduce((s,t) => s + nombre(t.montant_total), 0);
                const totalBenefice = ventesValides.reduce((s,t) => s + nombre(t.benefice_total), 0);
                const nbArticles = ventesValides.reduce((s,t) => s + nombre(t.nb_articles), 0);
                const titre = periode === 'today' ? "d'aujourd'hui" : periode === 'yesterday' ? "d'hier" : periode === "semaine" ? "de la semaine" : periode === "mois" ? "du mois" : periode === "custom" ? `du ${document.getElementById('finance-date-debut')?.value||''} au ${document.getElementById('finance-date-fin')?.value||''}` : "de la période";
                const resume = document.getElementById("ticket-summary");
                if (resume) resume.innerHTML = `<h3 style="margin:0 0 10px;color:var(--primary-dark);">Analyse ${titre}</h3><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;"><div style="text-align:center;"><div style="font-size:11px;color:#666;">Tickets</div><div style="font-size:20px;font-weight:bold;">${nbTickets}</div></div><div style="text-align:center;"><div style="font-size:11px;color:#666;">Articles</div><div style="font-size:20px;font-weight:bold;">${nbArticles}</div></div><div style="text-align:center;"><div style="font-size:11px;color:#666;">Montant</div><div style="font-size:20px;font-weight:bold;color:#2563eb;">${totalMontant.toFixed(0)} Fc</div></div><div style="text-align:center;"><div style="font-size:11px;color:#666;">Bénéfice</div><div style="font-size:20px;font-weight:bold;color:#16a34a;">${totalBenefice.toFixed(0)} Fc</div></div></div>`;
                const p = periode==='custom' ? lirePeriodeFinance() : (['today','yesterday','semaine','mois'].includes(periode) ? obtenirPeriodeFinance(periode==='semaine'?'week':periode==='mois'?'month':periode) : null);
                const d1=p?.debut||null, d2=p?.fin||null;
                await Promise.all([chargerTopProduits(d1,d2), chargerPerformanceAssistants(d1,d2), chargerGraphiqueVentes(ventesValides), chargerSynthesePeriode(ventesValides,periode)]);
            } catch (e) {
                console.error("Erreur analyse ventes :", e);
                setLoading("ticket-summary", "Impossible de charger l'analyse : " + (e.message || e));
                setLoading("top-products-summary", "Données indisponibles");
                setLoading("assistant-performance-summary", "Données indisponibles");
                setLoading("sales-period-summary", "Données indisponibles");
                setLoading("sales-chart", "Données indisponibles");
            }
        }

        async function chargerTopProduits(dateDebut, dateFin) {
            const construireLignes = () => { let q = dbCloud.from("ticket_lignes").select("*").eq("statut", "VALIDE"); if (dateDebut) q = q.gte("created_at", dateDebut + "T00:00:00"); if (dateFin) q = q.lte("created_at", dateFin + "T23:59:59"); return q.order("id", { ascending: true }); };
            let lignes = null, error = null;
            try { lignes = await lireToutesLesLignes(construireLignes); } catch (e) { error = e; }
            if (error) { console.error(error); const c=document.getElementById("top-products-summary"); if(c)c.innerHTML=`<p style="color:#dc2626;text-align:center;">Impossible de charger le top produits : ${error.message}</p>`; return; }
            const parProduit = {};
            (lignes||[]).forEach(l => {
                if (!parProduit[l.produit_id]) parProduit[l.produit_id] = { nom:l.nom, qte:0, montant:0 };
                parProduit[l.produit_id].qte += nombre(l.quantite);
                parProduit[l.produit_id].montant += nombre(l.total);
            });
            const top = Object.values(parProduit).sort((a,b) => b.qte - a.qte).slice(0, 10);
            const container = document.getElementById("top-products-summary");
            if (!container) return;
            if (top.length === 0) { container.innerHTML = "<p style=\"color:#718096;text-align:center;\">Aucune vente.</p>"; return; }
            let html = "<h3 style=\"margin:0 0 10px;color:var(--primary-dark);\">Top 10 produits</h3><table class=\"table\"><thead><tr><th>#</th><th>Produit</th><th>Qte</th><th>Montant</th></tr></thead><tbody>";
            top.forEach((p, i) => { html += "<tr><td>" + (i+1) + "</td><td>" + p.nom + "</td><td>" + p.qte + "</td><td>" + p.montant.toFixed(0) + " Fc</td></tr>"; });
            html += "</tbody></table>";
            container.innerHTML = html;
        }

        async function chargerPerformanceAssistants(dateDebut, dateFin) {
            const construireTickets = () => { let q = dbCloud.from("tickets").select("*").eq("statut", "VALIDE"); if (dateDebut) q = q.gte("date", dateDebut); if (dateFin) q = q.lte("date", dateFin); return q.order("id", { ascending: true }); };
            let tickets = null, error = null;
            try { tickets = await lireToutesLesLignes(construireTickets); } catch (e) { error = e; }
            if (error) { console.error(error); const c=document.getElementById("assistant-performance-summary"); if(c)c.innerHTML=`<p style="color:#dc2626;text-align:center;">Impossible de charger les performances : ${error.message}</p>`; return; }
            const parAssistant = {};
            (tickets||[]).forEach(t => {
                if (!parAssistant[t.assistant]) parAssistant[t.assistant] = { nb:0, montant:0, benefice:0, articles:0 };
                parAssistant[t.assistant].nb++;
                parAssistant[t.assistant].montant += nombre(t.montant_total);
                parAssistant[t.assistant].benefice += nombre(t.benefice_total);
                parAssistant[t.assistant].articles += nombre(t.nb_articles);
            });
            const liste = Object.entries(parAssistant).sort((a,b) => b[1].montant - a[1].montant);
            const container = document.getElementById("assistant-performance-summary");
            if (!container) return;
            if (liste.length === 0) { container.innerHTML = "<p style=\"color:#718096;text-align:center;\">Aucune donnee.</p>"; return; }
            let html = "<h3 style=\"margin:0 0 10px;color:var(--primary-dark);\">Performance des assistants</h3><table class=\"table\"><thead><tr><th>Assistant</th><th>Tickets</th><th>Articles</th><th>Montant</th><th>Benefice</th></tr></thead><tbody>";
            liste.forEach(([nom, d]) => { html += "<tr><td><b>" + nom + "</b></td><td>" + d.nb + "</td><td>" + d.articles + "</td><td>" + d.montant.toFixed(0) + " Fc</td><td style=\"color:#16a34a;\">" + d.benefice.toFixed(0) + " Fc</td></tr>"; });
            html += "</tbody></table>";
            container.innerHTML = html;
        }

        async function chargerGraphiqueVentes(tickets) {
            const container = document.getElementById("sales-chart");
            if (!container) return;
            const parDate = {};
            tickets.forEach(t => { parDate[t.date] = (parDate[t.date]||0) + nombre(t.montant_total); });
            const dates = Object.keys(parDate).sort();
            if (dates.length === 0) { container.innerHTML = "<p style=\"color:#718096;text-align:center;\">Aucune donnee.</p>"; return; }
            const maxVal = Math.max(...Object.values(parDate));
            let html = "<h3 style=\"margin:0 0 10px;color:var(--primary-dark);\">Ventes par jour</h3>";
            html += "<div style=\"display:flex;align-items:flex-end;gap:4px;height:120px;padding:10px 0;\">";
            dates.forEach(d => {
                const val = parDate[d];
                const hauteur = maxVal > 0 ? (val / maxVal * 100) : 0;
                const jour = d.split("-").reverse().slice(0,2).join("/");
                html += "<div style=\"flex:1;display:flex;flex-direction:column;align-items:center;\"><div style=\"width:100%;background:linear-gradient(180deg,#10b981,#059669);border-radius:4px 4px 0 0;height:" + hauteur + "%;min-height:4px;\"></div><div style=\"font-size:9px;color:#666;margin-top:4px;\">" + jour + "</div></div>";
            });
            html += "</div>";
            container.innerHTML = html;
        }

        async function chargerSynthesePeriode(tickets, periode) {
            const container = document.getElementById("sales-period-summary");
            if (!container) return;
            const nbTickets = tickets.length;
            const totalMontant = tickets.reduce((s,t) => s + nombre(t.montant_total), 0);
            const totalBenefice = tickets.reduce((s,t) => s + nombre(t.benefice_total), 0);
            const panierMoyen = nbTickets > 0 ? totalMontant / nbTickets : 0;
            const nbJours = periode === "semaine" ? 7 : 30;
            const moyenneJour = totalMontant / nbJours;
            let html = "<h3 style=\"margin:0 0 10px;color:var(--primary-dark);\">Synthese de la periode</h3>";
            html += "<div style=\"display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;\">";
            html += "<div style=\"text-align:center;padding:10px;background:#f0fdf4;border-radius:8px;\"><div style=\"font-size:11px;color:#666;\">Panier moyen</div><div style=\"font-size:18px;font-weight:bold;color:#16a34a;\">" + panierMoyen.toFixed(0) + " Fc</div></div>";
            html += "<div style=\"text-align:center;padding:10px;background:#eff6ff;border-radius:8px;\"><div style=\"font-size:11px;color:#666;\">Moyenne / jour</div><div style=\"font-size:18px;font-weight:bold;color:#2563eb;\">" + moyenneJour.toFixed(0) + " Fc</div></div>";
            html += "<div style=\"text-align:center;padding:10px;background:#fef3c7;border-radius:8px;\"><div style=\"font-size:11px;color:#666;\">Tickets / jour</div><div style=\"font-size:18px;font-weight:bold;color:#b45309;\">" + (nbTickets/nbJours).toFixed(1) + "</div></div>";
            html += "</div>";
            container.innerHTML = html;
        }

        function initialiserDateRapportJournalier(){
            const el=document.getElementById('rapport-journalier-date');
            if(el && !el.value)el.value=dateLocaleISO(new Date());
        }
        async function chargerRapportJournalier(){
            try{
                initialiserDateRapportJournalier();
                const dateRapport=document.getElementById('rapport-journalier-date')?.value||dateLocaleISO(new Date());
                const {data,error}=await dbCloud.rpc('get_rapport_journalier',{p_date:dateRapport});
                if(error)throw error;
                rapportJournalierCache=data;
                const el=document.getElementById('rapport-journalier-preview');
                if(!el)return;
                const v=data.ventes||{}, c=data.tresorerie||{}, p=data.paiements||{};
                const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
                el.innerHTML=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;"><div style="padding:10px;background:white;border-radius:8px;"><small>CA brut</small><br><b>${money(v.ca_brut)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Annulations</small><br><b style="color:#b91c1c;">-${money(v.annulations)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>CA net</small><br><b>${money(v.ca_net)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Bénéfice</small><br><b>${money(v.benefice_net)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Solde ouverture</small><br><b>${money(c.solde_ouverture)}</b></div><div style="padding:10px;background:white;border-radius:8px;"><small>Solde clôture</small><br><b>${money(c.solde_cloture)}</b></div></div><div style="margin-top:10px;padding:10px;background:white;border-radius:8px;"><b>Paiements :</b> Espèces ${money(p.ESPECES)} · Mobile Money ${money(p.MOBILE_MONEY)} · Carte ${money(p.CARTE)} · Crédit ${money(p.CREDIT)}<br><b>Remboursements :</b> ${money(c.remboursements)} · <b>Dépenses :</b> ${money(c.depenses)} · <b>Tickets annulés :</b> ${v.tickets_annules||0}</div>`;
                return data;
            }catch(e){console.error(e);const el=document.getElementById('rapport-journalier-preview');if(el)el.innerHTML=`<span style="color:#b91c1c;">Erreur : ${e.message}</span>`;throw e;}
        }
        async function imprimerRapportJournalier(){
            try{
                const data=rapportJournalierCache||await chargerRapportJournalier();
                const dateRapport=document.getElementById('rapport-journalier-date')?.value||data.date||dateLocaleISO(new Date());
                const v=data.ventes||{}, c=data.tresorerie||{}, p=data.paiements||{}, mouvements=data.mouvements||[];
                const w=window.open('','_blank'); if(!w)throw new Error('La fenêtre d’impression a été bloquée par le navigateur.');
                const money=x=>Number(x||0).toLocaleString('fr-FR')+' Fc';
                w.document.write(`<html><head><title>Rapport journalier ${dateRapport}</title><style>body{font-family:Arial,sans-serif;padding:24px;color:#172033}h1{margin-bottom:4px}h2{margin-top:24px;border-bottom:1px solid #ddd;padding-bottom:6px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.box{border:1px solid #ddd;border-radius:8px;padding:10px}.value{font-size:18px;font-weight:800;margin-top:4px}table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #ddd;padding:7px;text-align:left}th{background:#f3f4f6}.negative{color:#b91c1c}.positive{color:#15803d}@media print{button{display:none}}</style></head><body><h1>Rapport journalier — ${new Date(dateRapport+'T00:00:00').toLocaleDateString('fr-FR')}</h1><div>PharmaSys · généré le ${new Date().toLocaleString('fr-FR')}</div><h2>Ventes</h2><div class='grid'><div class='box'>CA brut<div class='value'>${money(v.ca_brut)}</div></div><div class='box'>Annulations<div class='value negative'>-${money(v.annulations)}</div></div><div class='box'>CA net<div class='value'>${money(v.ca_net)}</div></div><div class='box'>Bénéfice net<div class='value'>${money(v.benefice_net)}</div></div><div class='box'>Tickets validés<div class='value'>${v.tickets||0}</div></div><div class='box'>Tickets annulés<div class='value'>${v.tickets_annules||0}</div></div></div><h2>Trésorerie</h2><div class='grid'><div class='box'>Ouverture<div class='value'>${money(c.solde_ouverture)}</div></div><div class='box'>Entrées<div class='value positive'>+${money(c.entrees)}</div></div><div class='box'>Sorties<div class='value negative'>-${money(c.sorties)}</div></div><div class='box'>Remboursements<div class='value negative'>-${money(c.remboursements)}</div></div><div class='box'>Dépenses<div class='value negative'>-${money(c.depenses)}</div></div><div class='box'>Solde clôture<div class='value'>${money(c.solde_cloture)}</div></div></div><h2>Paiements</h2><table><tr><th>Mode</th><th>Montant</th></tr>${Object.entries(p).map(([k,val])=>`<tr><td>${k.replace('_',' ')}</td><td>${money(val)}</td></tr>`).join('')}</table><h2>Mouvements caisse</h2><table><tr><th>Heure</th><th>Nature</th><th>Mode</th><th>Montant</th><th>Motif</th><th>Utilisateur</th></tr>${mouvements.map(m=>`<tr><td>${new Date(m.created_at).toLocaleTimeString('fr-FR')}</td><td>${m.nature||''}</td><td>${m.mode||''}</td><td class='${m.type==='ENTREE'?'positive':'negative'}'>${m.type==='ENTREE'?'+':'-'}${money(m.montant)}</td><td>${m.motif||''}</td><td>${m.assistant||''}</td></tr>`).join('')}</table></body></html>`);
                w.document.close(); w.focus(); setTimeout(()=>w.print(),250);
            }catch(e){console.error(e);alert('Impossible de générer le rapport journalier : '+e.message);}
        }

        async function migrerAnciennesVentesVersTickets() {
            if (!confirm("Migrer les anciennes ventes vers le systeme de tickets ?")) return;
            try {
                const { data: anciennes, error } = await dbCloud.from("historique_ventes").select("*").eq("statut", "VALIDE");
                if (error) throw error;
                let compteur = 0;
                const ticketsExistants = new Set();
                (anciennes||[]).forEach(v => {
                    const prefix = v.id.split("-")[0];
                    if (prefix && prefix.startsWith("TK")) ticketsExistants.add(prefix);
                });
                for (const v of (anciennes||[])) {
                    const prefix = v.id.split("-")[0];
                    if (!prefix || !prefix.startsWith("TK") || ticketsExistants.has(prefix)) continue;
                    await dbCloud.from("tickets").insert([{ id:prefix, date:v.date, heure:v.heure||"", assistant:v.assistant, assistant_id:v.assistant_id, nb_articles:nombre(v.quantite), montant_total:nombre(v.total), benefice_total:nombre(v.profit), statut:"VALIDE", tenant_id:TENANT_ID }]);
                    ticketsExistants.add(prefix);
                    compteur++;
                }
                alert(compteur + " tickets crees.");
            } catch (e) { console.error(e); alert("Erreur : " + e.message); }
        }

        async function chargerNotifications(force=false){
            if(!dbCloud || !utilisateurConnecte || !['admin','Administrateur','responsable','pharmacien'].includes(utilisateurConnecte.role)) return;
            try{
                const {data,error}=await dbCloud.from('notifications').select('*').order('created_at',{ascending:false}).limit(50);
                if(error) throw error;
                const arr=data||[], unread=arr.filter(n=>!n.lu).length;
                const previousUnread=lastNotificationCount;
                lastNotificationCount=unread;
                const btn=document.getElementById('btn-notifications'), count=document.getElementById('notification-count');
                if(btn)btn.style.display='block'; if(count)count.textContent=unread;
                const el=document.getElementById('notifications-list');
                if(el)el.innerHTML=arr.length?arr.map(n=>`<div style="padding:11px;border-bottom:1px solid #e5e7eb;background:${n.lu?'#fff':'#eff6ff'};border-radius:8px;margin-bottom:6px;"><div style="display:flex;justify-content:space-between;gap:8px;"><b>${n.niveau==='CRITIQUE'?'🔴':n.niveau==='IMPORTANT'?'🟠':'🟢'} ${n.titre}</b><small>${new Date(n.created_at).toLocaleString('fr-FR')}</small></div><div style="margin-top:4px;">${n.message}</div><small style="color:#64748b;">Action par : ${n.utilisateur_nom||'Système'}</small></div>`).join(''):'<p style="padding:15px;color:#64748b;text-align:center;">Aucune notification.</p>';
                if(unread>0 && force===false && 'Notification' in window && Notification.permission==='granted' && unread>0 && unread>previousUnread){ new Notification('PharmaSys',{body:`${unread} notification(s) à consulter.`}); }
            }catch(e){console.warn('Notifications:',e.message)}
        }
        function ouvrirNotifications(){const m=document.getElementById('notifications-modal');if(m)m.style.display='block';chargerNotifications(true)}
        function fermerNotifications(){const m=document.getElementById('notifications-modal');if(m)m.style.display='none'}
        async function marquerNotificationsLues(){if(!dbCloud)return;try{await dbCloud.rpc('marquer_notifications_lues');await chargerNotifications(true)}catch(e){console.warn(e)}}
        function demarrerNotifications(){if(!rolePeutGerer())return;chargerNotifications(true);if(notificationTimer)clearInterval(notificationTimer);notificationTimer=setInterval(()=>chargerNotifications(false),15000);if('Notification' in window && Notification.permission==='default') Notification.requestPermission().catch(()=>{});}

        let deferredInstallPrompt = null;
        function estDejaInstallee(){ return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; }
        function mettreAJourBoutonInstallation(){ const b=document.getElementById('btn-install-app'); if(!b)return; b.style.display=(deferredInstallPrompt&&!estDejaInstallee())?'block':'none'; }
        async function installerApplication(){
            if(!deferredInstallPrompt){ alert('L installation sera proposée automatiquement lorsque le navigateur la rendra disponible.'); return; }
            const promptEvent=deferredInstallPrompt; deferredInstallPrompt=null; mettreAJourBoutonInstallation();
            try{ await promptEvent.prompt(); await promptEvent.userChoice; }catch(e){console.warn('Installation PWA:',e)}
        }
        function initialiserPWA(){
            if('serviceWorker' in navigator){ navigator.serviceWorker.register('./sw.js').catch(e=>console.warn('Service Worker:',e)); }
            window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredInstallPrompt=e;mettreAJourBoutonInstallation();});
            window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;mettreAJourBoutonInstallation();});
            mettreAJourBoutonInstallation();
        }

        async function initApp() {
            const main = document.querySelector(".container");
            const nav = document.getElementById("navigation-bar");
            const onboarding = document.getElementById("onboarding-screen");
            const login = document.getElementById("login-screen");
            if (main) main.style.display = "none";
            if (nav) nav.style.display = "none";
            if (onboarding) onboarding.style.display = "none";
            if (login) login.style.display = "none";
            const hasConfig = initSupabaseClient();
            if (!hasConfig) {
                if (onboarding) onboarding.style.display = "block";
                return;
            }
            document.getElementById("login-tenant-name").innerText = TENANT_NAME;
            document.getElementById("login-screen").style.display = "block";
            const storedSession = localStorage.getItem("pharma_user_session");
            const storedToken = localStorage.getItem("pharma_session_token");
            if (storedSession && storedToken) {
                // Validate the session token server-side before trusting it
                try {
                    const { data: valResult, error: valErr } = await dbCloud.rpc("validate_session", { p_token: storedToken });
                    if (valErr) throw valErr;
                    const parsed = typeof valResult === "string" ? JSON.parse(valResult) : valResult;
                    if (parsed && parsed.success) {
                        const sess = parsed.session;
                        utilisateurConnecte = { id: sess.user_id, nom: sess.nom, code: sess.code || "", role: sess.role, actif: true, tenant_id: sess.tenant_id };
                        initSupabaseClient(storedToken);
                        document.getElementById("login-screen").style.display = "none";
                        document.querySelector(".container").style.display = "block";
                        document.getElementById("navigation-bar").style.display = "flex";
                        document.getElementById("btn-logout-ui").style.display = "block";
                        document.getElementById("role-text").innerText = utilisateurConnecte.nom + " (" + ({admin:'Administrateur',assistant:'Assistant',caissier:'Caissier',pharmacien:'Pharmacien',responsable:'Responsable',lecture:'Consultation'}[utilisateurConnecte.role] || utilisateurConnecte.role) + ")";
                        if (rolePeutGerer()) {
                            document.getElementById("tab-admin-nav").style.display = "flex";
                            const astHint = document.getElementById("ast-click-hint"); if (astHint) astHint.style.display = "block";
                        } else {
                            document.getElementById("tab-admin-nav").style.display = "none";
                            const astHint = document.getElementById("ast-click-hint"); if (astHint) astHint.style.display = "none";
                        }
                        switchScreen(rolePeutGerer() ? "admin" : "assistant");
                        await chargerDonnees();
                        demarrerNotifications();
                        if(reseauDisponible()) synchroniserFileAttente();
                    } else {
                        // Session expired or invalid — clean up
                        localStorage.removeItem("pharma_user_session");
                        localStorage.removeItem("pharma_session_token");
                        initSupabaseClient();
                    }
                } catch(e) {
                    console.warn("Session validation failed:", e.message);
                    const validatedAt=Number(localStorage.getItem("pharma_session_validated_at")||0);
                    if(!reseauDisponible() && validatedAt && Date.now()-validatedAt < 24*60*60*1000){
                        try{
                            utilisateurConnecte=JSON.parse(storedSession);
                            initSupabaseClient(storedToken);
                            document.getElementById("login-screen").style.display="none";
                            document.querySelector(".container").style.display="block";
                            document.getElementById("navigation-bar").style.display="flex";
                            document.getElementById("btn-logout-ui").style.display="block";
                            document.getElementById("role-text").innerText=utilisateurConnecte.nom+" (mode hors-ligne)";
                            switchScreen(rolePeutGerer()?"admin":"assistant");
                            await restaurerCacheLocal();
                        }catch(_){localStorage.removeItem("pharma_user_session");localStorage.removeItem("pharma_session_token");}
                    } else {
                        localStorage.removeItem("pharma_user_session");
                        localStorage.removeItem("pharma_session_token");
                        localStorage.removeItem("pharma_session_validated_at");
                        initSupabaseClient();
                    }
                }
            }
            await migrerAncienneFileAttente();
            await chargerFileOffline();
            if (reseauDisponible()) synchroniserFileAttente();
            setConnectionStatus(reseauDisponible() ? "online" : "offline");
            await chargerInfosPharmacie();
            chargerNomPharmacie();
        }

        window.addEventListener("DOMContentLoaded", function() {
            initialiserPWA();
            mettreAJourBoutonModeHorsLigne();
            setTimeout(actualiserDiagnosticReseau, 1200);
            const toggleBtn = document.getElementById("toggle-login-code");
            if (toggleBtn) {
                toggleBtn.addEventListener("click", function() {
                    const input = document.getElementById("login-code");
                    input.type = input.type === "password" ? "text" : "password";
                });
            }
            const toggleUserCode = document.getElementById("toggle-user-code");
            if (toggleUserCode) {
                toggleUserCode.addEventListener("click", function() {
                    const input = document.getElementById("user-code");
                    input.type = input.type === "password" ? "text" : "password";
                });
            }
            initApp();
        });
    