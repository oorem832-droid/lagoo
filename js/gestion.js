/* =====================================================================
   LAGOO : GESTION LOCATIVE
   Managers (your team) manage properties, leases, rent, costs, breakdowns and payouts.
   Landlords follow everything online (read-only, they approve quotes and confirm payouts).
   Tenants see their rent and payments and report breakdowns.
   Access is decided by the database (supabase/gestion.sql): this file only shows what
   the logged-in person is allowed to read.
   Uses helpers from app.js: sb, user, profile, view, esc, money, val, toast, requireAuth,
   skeletons, shrink, waLink, telLink, COMMUNES, QUARTIERS_BY_COMMUNE.
   ===================================================================== */

const GL = { access: null, team: [] };

const GL_METHODS = { especes: 'Espèces', wave: 'Wave', orange_money: 'Orange Money', mtn_momo: 'MTN MoMo', moov_money: 'Moov Money', virement: 'Virement bancaire', cheque: 'Chèque', autre: 'Autre' };
const GL_CATS = { plomberie: 'Plomberie / fuite', electricite: 'Électricité', climatisation: 'Climatisation', menuiserie: 'Portes, fenêtres, serrures', toiture: 'Toiture / infiltration', peinture: 'Murs / peinture', securite: 'Sécurité / gardiennage', nuisibles: 'Nuisibles', autre: 'Autre' };
const GL_TK_STATUS = { nouveau: 'Nouveau', en_cours: 'En cours', attente_accord: 'Attente accord propriétaire', resolu: 'Résolu', ferme: 'Fermé' };
const GL_QUOTE = { aucun: '', en_attente: 'Devis en attente', accepte: 'Devis accepté', refuse: 'Devis refusé' };
const GL_EXP_CATS = { reparation: 'Réparation', entretien: 'Entretien', eau_electricite: 'Eau / électricité', gardiennage: 'Gardiennage', impots: 'Impôts et taxes', assurance: 'Assurance', autre: 'Autre' };
const GL_PAID_BY = { gestionnaire: 'Avancé par le gestionnaire', proprietaire: 'Payé par le propriétaire', locataire: 'Payé par le locataire' };
const GL_UNIT_TYPES = { appartement: 'Appartement', studio: 'Studio', chambre: 'Chambre', villa: 'Villa', maison: 'Maison', magasin: 'Magasin / boutique', bureau: 'Bureau', autre: 'Autre' };
const GL_PROP_TYPES = { immeuble: 'Immeuble', cour_commune: 'Cour commune', residence: 'Résidence', villa: 'Villa', maison: 'Maison', commerce: 'Local commercial', autre: 'Autre' };
const OPEN_TK = ['nouveau', 'en_cours', 'attente_accord'];

/* ---------- small helpers ---------- */
const glToday = () => new Date().toLocaleDateString('sv-SE');           // YYYY-MM-DD, local time
const glMonth = d => (d || glToday()).slice(0, 7) + '-01';               // first day of the month
const glFmtMonth = p => { const s = new Date(p + 'T12:00:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); };
const glFmtDate = d => d ? new Date(d.length > 10 ? d : d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const glAddMonths = (p, n) => { const d = new Date(p + 'T12:00:00'); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('sv-SE').slice(0, 7) + '-01'; };
const glInt = id => { const v = parseInt(String(val(id)).replace(/\s/g, ''), 10); return isNaN(v) ? null : v; };
const glOpt = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const glPill = (txt, cls) => `<span class="pill gl-${cls}">${esc(txt)}</span>`;
const glErr = e => toast('Erreur : ' + (e?.message || e));

/* rent maths: months from the lease start to this month (or the lease end) */
function glLeaseMonths(l, upTo) {
  const last = glMonth(upTo || glToday());
  const end = l.end_date ? glMonth(l.end_date) : last;
  const stop = end < last ? end : last;
  const out = []; let m = glMonth(l.start_date);
  while (m <= stop && out.length < 600) { out.push(m); m = glAddMonths(m, 1); }
  return out;
}
function glDueDate(l, period) { return period.slice(0, 8) + String(l.due_day).padStart(2, '0'); }
function glMonthStatus(l, period, paid) {
  const due = l.rent + l.charges;
  if (paid >= due && due > 0) return { key: 'paid', label: 'Payé' };
  const late = glToday() > glDueDate(l, period);
  if (paid > 0) return { key: late ? 'late' : 'partial', label: late ? 'Partiel, en retard' : 'Partiel' };
  return late ? { key: 'late', label: 'En retard' } : { key: 'soon', label: 'À venir' };
}
/* per lease: paid by period, arrears (unpaid amounts whose due date has passed) */
function glLedger(l, payments) {
  const byP = {};
  payments.filter(p => p.lease_id === l.id).forEach(p => { byP[p.period] = (byP[p.period] || 0) + p.amount; });
  let arrears = 0, lateMonths = 0;
  const months = glLeaseMonths(l).map(m => {
    const paid = byP[m] || 0, st = glMonthStatus(l, m, paid);
    if (st.key === 'late') { arrears += Math.max(0, l.rent + l.charges - paid); lateMonths++; }
    return { period: m, paid, due: l.rent + l.charges, st };
  });
  return { byP, months, arrears, lateMonths };
}

/* generic dialog for forms */
function glModal(title, html, onSave, saveLabel = 'Enregistrer') {
  let ov = document.getElementById('glOverlay');
  if (!ov) {
    ov = document.createElement('div'); ov.id = 'glOverlay'; ov.className = 'overlay';
    document.body.appendChild(ov);
    ov.addEventListener('click', e => { if (e.target === ov) glClose(); });
  }
  ov.hidden = false;
  ov.innerHTML = `<div class="dialog gl-dialog" role="dialog" aria-modal="true" aria-labelledby="glmTitle">
    <button class="dialog-x" onclick="glClose()" aria-label="Fermer">✕</button>
    <h2 id="glmTitle">${esc(title)}</h2>${html}
    <p class="err" id="glm-err"></p>
    ${onSave ? `<div class="actions"><button class="btn btn-primary" id="glm-save">${esc(saveLabel)}</button><button class="btn btn-line" onclick="glClose()">Annuler</button></div>` : ''}</div>`;
  if (onSave) document.getElementById('glm-save').addEventListener('click', async e => {
    const b = e.currentTarget, err = document.getElementById('glm-err');
    err.textContent = ''; b.disabled = true;
    try { const msg = await onSave(); if (msg) { err.textContent = msg; b.disabled = false; return; } glClose(); }
    catch (ex) { err.textContent = ex.message || String(ex); b.disabled = false; }
  });
  setTimeout(() => { if (!ov.contains(document.activeElement)) ov.querySelector('input,select,textarea')?.focus(); }, 30);
}
function glClose() { const ov = document.getElementById('glOverlay'); if (ov) { ov.hidden = true; ov.innerHTML = ''; } }
document.addEventListener('keydown', e => { if (e.key === 'Escape') glClose(); });

async function glAccess(force) {
  if (!user) return (GL.access = null);
  if (GL.access && !force && GL.access._uid === user.id) return GL.access;
  const { data, error } = await sb.rpc('gl_my_access');
  GL.access = error ? { staff: false, admin: false, landlord: false, tenant: false, _error: error.message } : data;
  GL.access._uid = user.id;
  return GL.access;
}
const glStaff = () => !!GL.access?.staff;

/* signed links for private photos / receipts */
async function glSigned(paths) {
  const ok = paths.filter(Boolean);
  if (!ok.length) return {};
  const { data } = await sb.storage.from('gestion').createSignedUrls(ok, 3600);
  const m = {}; (data || []).forEach(r => { if (r.signedUrl) m[r.path] = r.signedUrl; });
  return m;
}
async function glUpload(path, file) {
  const blob = file.type?.startsWith('image/') ? await shrink(file) : file;
  const { error } = await sb.storage.from('gestion').upload(path, blob, { contentType: blob.type || 'image/jpeg' });
  if (error) throw error;
  return path;
}

/* =====================================================================
   ROUTER  #/gestion , #/gestion/bien/12 , #/gestion/panne/5 , #/gestion/recu/9
   ===================================================================== */
async function viewGestion(parts, params) {
  if (!user) {
    requireAuth(location.hash || '#/gestion');
    view.innerHTML = `<div class="page"><div class="panel empty"><b>Espace gestion locative</b>
      Connectez-vous avec l'email que votre gestionnaire LAGOO a enregistré pour vous (propriétaire ou locataire).
      <div class="actions" style="justify-content:center"><button class="btn btn-primary" onclick="openAuth('login')">Se connecter</button><button class="btn btn-line" onclick="openAuth('register')">Créer mon compte</button></div></div></div>`;
    return;
  }
  view.innerHTML = '<div class="page gl-page">' + skeletons(2) + '</div>';
  const a = await glAccess(true);
  if (a._error) { view.innerHTML = `<div class="page"><div class="panel empty"><b>Gestion locative indisponible</b>${esc(a._error)}</div></div>`; return; }
  if (parts[0] === 'bien' && parts[1]) return glPropertyPage(parseInt(parts[1], 10), params.get('tab') || 'logements');
  if (parts[0] === 'panne' && parts[1]) return glTicketPage(parseInt(parts[1], 10));
  if (parts[0] === 'recu' && parts[1]) return glReceipt(parseInt(parts[1], 10));
  if (a.staff) return glStaffHome(params.get('tab') || 'apercu');
  if (a.landlord || a.tenant) return glPersonalHome();
  view.innerHTML = `<div class="page"><h1>Gestion locative</h1><p class="sub">${esc(user.email)}</p>
    <div class="panel empty"><b>Aucun bien lié à votre compte</b>
    Votre espace s'ouvre dès que votre gestionnaire LAGOO enregistre votre email (<b>${esc(user.email)}</b>) sur votre bien (propriétaire) ou sur votre bail (locataire).
    Si vous venez de créer votre compte, confirmez d'abord votre email avec le lien reçu.</div></div>`;
}

/* data loaders (RLS returns only what this person may see) */
async function glLoadAll() {
  const [pr, un, le, pa, tk, ex, po] = await Promise.all([
    sb.from('gl_properties').select('*').order('name'),
    sb.from('gl_units').select('*').order('label'),
    sb.from('gl_leases').select('*').order('start_date', { ascending: false }),
    sb.from('gl_payments').select('*').order('paid_on', { ascending: false }),
    sb.from('gl_tickets').select('*').order('created_at', { ascending: false }),
    sb.from('gl_expenses').select('*').order('spent_on', { ascending: false }),
    sb.from('gl_payouts').select('*').order('paid_on', { ascending: false })
  ]);
  const err = [pr, un, le, pa, tk, ex, po].find(r => r.error);
  if (err) throw err.error;
  const d = { props: pr.data, units: un.data, leases: le.data, pays: pa.data, tickets: tk.data, exps: ex.data, payouts: po.data };
  d.unitById = Object.fromEntries(d.units.map(u => [u.id, u]));
  d.propById = Object.fromEntries(d.props.map(p => [p.id, p]));
  d.leaseById = Object.fromEntries(d.leases.map(l => [l.id, l]));
  d.activeLease = {}; d.leases.filter(l => l.status === 'active').forEach(l => { d.activeLease[l.unit_id] = l; });
  return d;
}
function glPropStats(d, pid) {
  const units = d.units.filter(u => u.property_id === pid);
  const leases = d.leases.filter(l => d.unitById[l.unit_id]?.property_id === pid);
  const active = leases.filter(l => l.status === 'active');
  const month = glMonth();
  let expected = 0, collectedMonth = 0, arrears = 0;
  active.forEach(l => {
    const lg = glLedger(l, d.pays);
    if (glLeaseMonths(l).includes(month)) expected += l.rent + l.charges;
    collectedMonth += lg.byP[month] || 0;
    arrears += lg.arrears;
  });
  const openTk = d.tickets.filter(t => d.unitById[t.unit_id]?.property_id === pid && OPEN_TK.includes(t.status));
  const bal = glBalance(d, pid);
  return { units: units.length, occupied: active.length, vacant: units.length - active.length, expected, collectedMonth, arrears, openTk: openTk.length, balance: bal.balance };
}
/* what the manager owes the landlord: rent collected − costs advanced by the manager − commission − payouts made */
function glBalance(d, pid, from, to) {
  const p = d.propById[pid]; if (!p) return {};
  const inRange = x => (!from || x >= from) && (!to || x <= to);
  const leaseIds = new Set(d.leases.filter(l => d.unitById[l.unit_id]?.property_id === pid).map(l => l.id));
  const collected = d.pays.filter(x => leaseIds.has(x.lease_id) && inRange(x.paid_on)).reduce((a, x) => a + x.amount, 0);
  const costs = d.exps.filter(x => x.property_id === pid && x.paid_by === 'gestionnaire' && inRange(x.spent_on)).reduce((a, x) => a + x.amount, 0);
  const commission = Math.round(collected * Number(p.commission_pct) / 100);
  const paidOut = d.payouts.filter(x => x.property_id === pid && inRange(x.paid_on)).reduce((a, x) => a + x.amount, 0);
  const net = collected - costs - commission;
  return { collected, costs, commission, net, paidOut, balance: net - paidOut };
}

/* =====================================================================
   STAFF HOME (admin + managers)
   ===================================================================== */
async function glStaffHome(tab) {
  const tabs = { apercu: 'Aperçu', biens: 'Biens', loyers: 'Loyers du mois', pannes: 'Pannes', ...(GL.access.admin ? { equipe: 'Équipe' } : {}) };
  if (!tabs[tab]) tab = 'apercu';
  view.innerHTML = `<div class="page gl-page">
    <div class="admin-head"><h1>Gestion locative</h1><button class="btn btn-primary" onclick="glPropertyForm()">+ Nouveau bien</button></div>
    <div class="tabs">${Object.entries(tabs).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('')}</div>
    <div id="glbody">${skeletons(2)}</div></div>`;
  view.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { location.hash = '#/gestion?tab=' + b.dataset.t; }));
  const body = document.getElementById('glbody');
  if (tab === 'equipe') return glTeam(body);
  let d; try { d = await glLoadAll(); } catch (e) { body.innerHTML = `<div class="panel empty"><b>Erreur</b>${esc(e.message)}</div>`; return; }
  GL.data = d;
  if (GL.access.admin && !GL.team.length) { const { data } = await sb.rpc('gl_team'); GL.team = data || []; }
  if (tab === 'biens') return glPropList(body, d);
  if (tab === 'loyers') return glRentBoard(body, d, null, glMonth());
  if (tab === 'pannes') return glTicketList(body, d, null);
  return glOverview(body, d);
}

function glOverview(body, d) {
  const month = glMonth();
  let expected = 0, collected = 0, arrears = 0;
  const late = [];
  d.leases.filter(l => l.status === 'active').forEach(l => {
    const lg = glLedger(l, d.pays);
    if (glLeaseMonths(l).includes(month)) expected += l.rent + l.charges;
    collected += lg.byP[month] || 0; arrears += lg.arrears;
    if (lg.arrears > 0) late.push({ l, lg });
  });
  const units = d.units.length, occupied = d.leases.filter(l => l.status === 'active').length;
  const open = d.tickets.filter(t => OPEN_TK.includes(t.status));
  const soon = d.leases.filter(l => l.status === 'active' && l.end_date && l.end_date <= new Date(Date.now() + 60 * 864e5).toLocaleDateString('sv-SE'));
  const vacant = d.units.filter(u => !d.activeLease[u.id]);
  if (!d.props.length) {
    body.innerHTML = `<div class="panel empty"><b>Aucun bien pour l'instant</b>Commencez par ajouter un bien (immeuble, villa, cour commune…), puis ses logements et les baux des locataires.
      <div class="actions" style="justify-content:center"><button class="btn btn-primary" onclick="glPropertyForm()">+ Ajouter un bien</button></div></div>`;
    return;
  }
  body.innerHTML = `
    <div class="sums gl-sums">
      <div><span>Biens</span><b>${d.props.length}</b></div>
      <div><span>Logements occupés</span><b>${occupied} / ${units}</b></div>
      <div><span>Loyers attendus (${esc(glFmtMonth(month))})</span><b>${money(expected)}</b></div>
      <div><span>Encaissé ce mois</span><b>${money(collected)}</b></div>
      <div class="${arrears ? 'warn' : ''}"><span>Impayés</span><b>${money(arrears)}</b></div>
      <div class="${open.length ? 'warn' : ''}"><span>Pannes ouvertes</span><b>${open.length}</b></div>
    </div>
    <div class="gl-cols">
      <div class="panel"><h2>Loyers en retard</h2>${late.length ? late.sort((a, b) => b.lg.arrears - a.lg.arrears).map(({ l, lg }) => {
        const u = d.unitById[l.unit_id], p = d.propById[u?.property_id];
        return `<div class="gl-line"><div><b>${esc(l.tenant_name)}</b><div class="loc">${esc(p?.name || '')} · ${esc(u?.label || '')} · ${lg.lateMonths} mois</div></div>
          <div class="gl-right"><b class="gl-red">${money(lg.arrears)}</b><button class="btn btn-teal btn-sm" onclick="glPaymentForm(${l.id})">Encaisser</button></div></div>`;
      }).join('') : '<p class="loc">Aucun retard. 👍</p>'}</div>
      <div class="panel"><h2>Pannes ouvertes</h2>${open.length ? open.slice(0, 8).map(t => glTicketLine(t, d)).join('') : '<p class="loc">Aucune panne en cours.</p>'}
        ${open.length > 8 ? '<a href="#/gestion?tab=pannes">Voir toutes les pannes</a>' : ''}</div>
      <div class="panel"><h2>Logements libres</h2>${vacant.length ? vacant.map(u => `<div class="gl-line"><div><b>${esc(u.label)}</b><div class="loc">${esc(d.propById[u.property_id]?.name || '')}${u.rent_default ? ' · ' + money(u.rent_default) + '/mois' : ''}</div></div>
          <button class="btn btn-line btn-sm" onclick="glLeaseForm(${u.id})">Nouveau bail</button></div>`).join('') : '<p class="loc">Tous les logements sont loués.</p>'}</div>
      <div class="panel"><h2>Baux qui se terminent (60 jours)</h2>${soon.length ? soon.map(l => `<div class="gl-line"><div><b>${esc(l.tenant_name)}</b><div class="loc">${esc(d.unitById[l.unit_id]?.label || '')} · fin le ${glFmtDate(l.end_date)}</div></div></div>`).join('') : '<p class="loc">Aucun bail ne se termine bientôt.</p>'}</div>
    </div>`;
}

function glPropList(body, d) {
  body.innerHTML = d.props.length ? '<div class="gl-grid">' + d.props.map(p => {
    const s = glPropStats(d, p.id);
    return `<a class="gl-card" href="#/gestion/bien/${p.id}">
      <div class="gl-card-top"><b>${esc(p.name)}</b>${p.archived ? glPill('Archivé', 'mute') : ''}</div>
      <div class="loc">📍 ${esc([p.quartier, p.commune].filter(Boolean).join(', ') || 'Adresse non renseignée')}</div>
      <div class="loc">Propriétaire : ${esc(p.landlord_name || '—')}${GL.access.admin && p.manager_id ? ' · Gestionnaire : ' + esc((GL.team.find(m => m.id === p.manager_id) || {}).full_name || '') : ''}</div>
      <div class="gl-kpis"><span><b>${s.occupied}/${s.units}</b> occupés</span><span><b>${money(s.collectedMonth)}</b> ce mois</span>
        <span class="${s.arrears ? 'gl-red' : ''}"><b>${money(s.arrears)}</b> impayés</span><span><b>${s.openTk}</b> panne${s.openTk === 1 ? '' : 's'}</span></div></a>`;
  }).join('') + '</div>' : `<div class="panel empty"><b>Aucun bien</b><button class="btn btn-primary" onclick="glPropertyForm()">+ Ajouter un bien</button></div>`;
}

/* ---------- property form ---------- */
function glPropertyForm(id) {
  const p = id ? GL.data.propById[id] : { commission_pct: 10, property_type: 'immeuble' };
  const managers = GL.team.filter(m => m.role === 'manager');
  glModal(id ? 'Modifier le bien' : 'Nouveau bien', `
    <div class="field"><label for="gp-name">Nom du bien *</label><input id="gp-name" maxlength="120" value="${esc(p.name || '')}" placeholder="Ex : Résidence Les Palmiers"></div>
    <div class="row"><div class="field"><label for="gp-type">Type</label><select id="gp-type">${glOpt(GL_PROP_TYPES, p.property_type)}</select></div>
      <div class="field"><label for="gp-commune">Commune</label><select id="gp-commune"><option value="">—</option>${COMMUNES.map(c => `<option ${c === p.commune ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div>
    <div class="row"><div class="field"><label for="gp-quartier">Quartier</label><input id="gp-quartier" value="${esc(p.quartier || '')}" list="gp-qlist"><datalist id="gp-qlist"></datalist></div>
      <div class="field"><label for="gp-address">Adresse / repère</label><input id="gp-address" value="${esc(p.address || '')}"></div></div>
    <h3 class="gl-h3">Propriétaire</h3>
    <div class="field"><label for="gp-lname">Nom</label><input id="gp-lname" value="${esc(p.landlord_name || '')}"></div>
    <div class="row"><div class="field"><label for="gp-lemail">Email (pour son accès en ligne)</label><input id="gp-lemail" type="email" value="${esc(p.landlord_email || '')}"></div>
      <div class="field"><label for="gp-lphone">Téléphone</label><input id="gp-lphone" type="tel" value="${esc(p.landlord_phone || '')}"></div></div>
    <p class="hint">Le propriétaire crée son compte LAGOO avec cet email : il voit alors ce bien, ses loyers, ses dépenses et ses pannes.</p>
    <div class="row"><div class="field"><label for="gp-pct">Commission de gestion (% des loyers encaissés)</label><input id="gp-pct" type="number" min="0" max="100" step="0.5" value="${esc(p.commission_pct)}"></div>
      ${GL.access.admin ? `<div class="field"><label for="gp-mgr">Gestionnaire</label><select id="gp-mgr"><option value="">Moi (administrateur)</option>${managers.map(m => `<option value="${m.id}" ${m.id === p.manager_id ? 'selected' : ''}>${esc(m.full_name || m.email)}</option>`).join('')}</select></div>` : ''}</div>
    <div class="field"><label for="gp-notes">Notes internes</label><textarea id="gp-notes" style="min-height:60px">${esc(p.notes || '')}</textarea></div>
    ${id ? `<label class="chk-inline"><input type="checkbox" id="gp-arch" ${p.archived ? 'checked' : ''}> Bien archivé (n'est plus géré)</label>` : ''}`,
  async () => {
    if (val('gp-name').length < 2) return 'Donnez un nom au bien.';
    const em = val('gp-lemail').toLowerCase();
    if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return "L'email du propriétaire n'est pas valide.";
    const row = { name: val('gp-name'), property_type: val('gp-type'), commune: val('gp-commune'), quartier: val('gp-quartier'), address: val('gp-address'),
      landlord_name: val('gp-lname'), landlord_email: em, landlord_phone: val('gp-lphone'), commission_pct: Number(val('gp-pct') || 0), notes: val('gp-notes') };
    if (GL.access.admin) row.manager_id = val('gp-mgr') || user.id;
    if (id) row.archived = document.getElementById('gp-arch').checked;
    const r = id ? await sb.from('gl_properties').update(row).eq('id', id).select('id').single() : await sb.from('gl_properties').insert(row).select('id').single();
    if (r.error) return r.error.message;
    toast('Bien enregistré.');
    location.hash = '#/gestion/bien/' + r.data.id;
    if (id) await route();
  });
  const fill = () => { const q = QUARTIERS_BY_COMMUNE[val('gp-commune')] || []; document.getElementById('gp-qlist').innerHTML = q.map(x => `<option value="${esc(x)}">`).join(''); };
  document.getElementById('gp-commune').addEventListener('change', fill); fill();
}

/* =====================================================================
   PROPERTY PAGE (staff: full control ; landlord: read-only + decisions)
   ===================================================================== */
async function glPropertyPage(pid, tab) {
  let d; try { d = await glLoadAll(); } catch (e) { view.innerHTML = `<div class="page"><div class="panel empty"><b>Erreur</b>${esc(e.message)}</div></div>`; return; }
  GL.data = d;
  if (GL.access.admin && !GL.team.length) { const { data } = await sb.rpc('gl_team'); GL.team = data || []; }
  const p = d.propById[pid];
  if (!p) { view.innerHTML = '<div class="page"><div class="panel empty"><b>Bien introuvable</b>Il n\'existe pas ou vous n\'y avez pas accès.<a class="btn btn-teal" href="#/gestion">Retour</a></div></div>'; return; }
  const staff = glStaff() && (GL.access.admin || p.manager_id === user.id);
  const s = glPropStats(d, pid);
  const tabs = { logements: 'Logements et baux', loyers: 'Loyers', pannes: 'Pannes', depenses: 'Dépenses', bilan: 'Bilan', reversements: 'Reversements', journal: 'Journal' };
  if (!tabs[tab]) tab = 'logements';
  const pendingQ = d.tickets.filter(t => d.unitById[t.unit_id]?.property_id === pid && t.quote_status === 'en_attente').length;
  const pendingPo = d.payouts.filter(x => x.property_id === pid && !x.confirmed_at && !x.disputed_note).length;
  view.innerHTML = `<div class="page gl-page">
    <a class="crumb" href="#/gestion">← Gestion locative</a>
    <div class="admin-head"><div><h1>${esc(p.name)}</h1><p class="loc">📍 ${esc([p.address, p.quartier, p.commune].filter(Boolean).join(', ') || 'Adresse non renseignée')} · ${esc(GL_PROP_TYPES[p.property_type] || '')}</p>
      <p class="loc">Propriétaire : <b>${esc(p.landlord_name || '—')}</b>${p.landlord_email ? ' · ' + esc(p.landlord_email) : ''}${p.landlord_phone ? ' · ' + esc(p.landlord_phone) : ''} · Commission ${esc(p.commission_pct)} %</p></div>
      ${staff ? `<button class="btn btn-line btn-sm" onclick="glPropertyForm(${pid})">Modifier le bien</button>` : ''}</div>
    ${!staff && (pendingQ || pendingPo) ? `<div class="gl-alert">${pendingQ ? `🔧 ${pendingQ} devis attend${pendingQ > 1 ? 'ent' : ''} votre accord (onglet Pannes). ` : ''}${pendingPo ? `💸 ${pendingPo} reversement${pendingPo > 1 ? 's' : ''} à confirmer (onglet Reversements).` : ''}</div>` : ''}
    <div class="sums gl-sums">
      <div><span>Logements occupés</span><b>${s.occupied} / ${s.units}</b></div>
      <div><span>Loyers attendus ce mois</span><b>${money(s.expected)}</b></div>
      <div><span>Encaissé ce mois</span><b>${money(s.collectedMonth)}</b></div>
      <div class="${s.arrears ? 'warn' : ''}"><span>Impayés</span><b>${money(s.arrears)}</b></div>
      <div><span>Solde dû au propriétaire</span><b>${money(s.balance)}</b></div>
    </div>
    <div class="tabs">${Object.entries(tabs).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}${k === 'pannes' && s.openTk ? `<span class="badge">${s.openTk}</span>` : ''}</button>`).join('')}</div>
    <div id="glbody"></div></div>`;
  view.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { location.hash = `#/gestion/bien/${pid}?tab=${b.dataset.t}`; }));
  const body = document.getElementById('glbody');
  GL.pageStaff = staff;
  if (tab === 'loyers') return glRentBoard(body, d, pid, glMonth());
  if (tab === 'pannes') return glTicketList(body, d, pid);
  if (tab === 'depenses') return glExpenses(body, d, pid);
  if (tab === 'bilan') return glStatement(body, d, pid, new Date().getFullYear());
  if (tab === 'reversements') return glPayouts(body, d, pid);
  if (tab === 'journal') return glJournal(body, pid);
  return glUnits(body, d, pid);
}

/* ---------- units & leases ---------- */
function glUnits(body, d, pid) {
  const staff = GL.pageStaff;
  const units = d.units.filter(u => u.property_id === pid);
  body.innerHTML = `${staff ? '<div class="actions" style="margin:0 0 14px"><button class="btn btn-primary btn-sm" onclick="glUnitForm(' + pid + ')">+ Ajouter un logement</button></div>' : ''}
    ${units.length ? units.map(u => {
      const l = d.activeLease[u.id];
      const past = d.leases.filter(x => x.unit_id === u.id && x.status === 'ended');
      const lg = l ? glLedger(l, d.pays) : null;
      return `<div class="panel gl-unit">
        <div class="gl-unit-head"><div><b class="gl-unit-name">${esc(u.label)}</b> <span class="loc">${esc(GL_UNIT_TYPES[u.unit_type] || '')}${u.bedrooms ? ' · ' + u.bedrooms + ' ch.' : ''}</span></div>
          <div>${l ? glPill('Loué', 'ok') : glPill('Libre', 'warn')} ${staff ? `<button class="btn btn-line btn-sm" onclick="glUnitForm(${pid},${u.id})">Modifier</button>` : ''}</div></div>
        ${l ? `<div class="gl-lease">
            <div><span class="lbl">Locataire</span><b>${esc(l.tenant_name)}</b><div class="loc">${esc(l.tenant_phone)}${l.tenant_email ? ' · ' + esc(l.tenant_email) : ''}</div>
              ${staff && l.tenant_phone ? `<div class="actions" style="margin-top:6px"><a class="btn btn-line btn-sm" href="${telLink(l.tenant_phone)}">Appeler</a><a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="${waLink(l.tenant_phone, 'Bonjour ' + l.tenant_name + ', ici LAGOO, votre gestionnaire. ')}">WhatsApp</a></div>` : ''}</div>
            <div><span class="lbl">Loyer</span><b>${money(l.rent)}</b>${l.charges ? `<div class="loc">+ ${money(l.charges)} de charges</div>` : ''}<div class="loc">Échéance le ${l.due_day} du mois</div></div>
            <div><span class="lbl">Bail</span>depuis le ${glFmtDate(l.start_date)}${l.end_date ? `<div class="loc">jusqu'au ${glFmtDate(l.end_date)}</div>` : ''}${l.deposit ? `<div class="loc">Caution : ${money(l.deposit)}</div>` : ''}</div>
            <div><span class="lbl">Situation</span>${lg.arrears ? `<b class="gl-red">${money(lg.arrears)} en retard</b>` : '<b class="gl-green">À jour</b>'}</div>
          </div>
          <div class="gl-months">${lg.months.slice(-12).map(m => `<span class="gl-m gl-${m.st.key}" title="${esc(glFmtMonth(m.period))} : ${esc(m.st.label)} (${money(m.paid)} / ${money(m.due)})">${new Date(m.period + 'T12:00:00').toLocaleDateString('fr-FR', { month: 'short' })}</span>`).join('')}</div>
          ${staff ? `<div class="actions"><button class="btn btn-teal btn-sm" onclick="glPaymentForm(${l.id})">Encaisser un loyer</button><button class="btn btn-line btn-sm" onclick="glLeaseForm(${u.id},${l.id})">Modifier le bail</button><button class="btn btn-line btn-sm" onclick="glEndLease(${l.id})">Fin du bail</button><button class="btn btn-line btn-sm" onclick="glTicketForm(${u.id})">Signaler une panne</button></div>` : ''}`
        : `<p class="loc" style="margin-top:8px">Aucun locataire.${u.rent_default ? ' Loyer prévu : ' + money(u.rent_default) + '/mois.' : ''}</p>${staff ? `<div class="actions"><button class="btn btn-primary btn-sm" onclick="glLeaseForm(${u.id})">Nouveau bail</button></div>` : ''}`}
        ${past.length ? `<details class="gl-past"><summary>Anciens locataires (${past.length})</summary>${past.map(x => `<div class="loc">${esc(x.tenant_name)} : ${glFmtDate(x.start_date)} → ${glFmtDate(x.end_date)} · ${money(x.rent)}/mois</div>`).join('')}</details>` : ''}
      </div>`;
    }).join('') : `<div class="panel empty"><b>Aucun logement</b>${staff ? 'Ajoutez les appartements, studios, chambres ou magasins de ce bien.' : ''}</div>`}`;
}
function glUnitForm(pid, uid) {
  const u = uid ? GL.data.unitById[uid] : { unit_type: 'appartement', bedrooms: 0, rent_default: '' };
  glModal(uid ? 'Modifier le logement' : 'Nouveau logement', `
    <div class="field"><label for="gu-label">Nom du logement *</label><input id="gu-label" maxlength="80" value="${esc(u.label || '')}" placeholder="Ex : Appartement A2, Chambre 3, Magasin 1"></div>
    <div class="row3"><div class="field"><label for="gu-type">Type</label><select id="gu-type">${glOpt(GL_UNIT_TYPES, u.unit_type)}</select></div>
      <div class="field"><label for="gu-beds">Chambres</label><input id="gu-beds" type="number" min="0" value="${esc(u.bedrooms)}"></div>
      <div class="field"><label for="gu-rent">Loyer prévu (FCFA)</label><input id="gu-rent" type="number" min="0" step="1000" value="${esc(u.rent_default)}"></div></div>
    <div class="field"><label for="gu-notes">Notes</label><textarea id="gu-notes" style="min-height:60px">${esc(u.notes || '')}</textarea></div>
    ${uid ? `<button class="btn btn-danger btn-sm" type="button" onclick="glDeleteUnit(${uid})">Supprimer ce logement</button>` : ''}`,
  async () => {
    if (!val('gu-label')) return 'Donnez un nom au logement.';
    const row = { property_id: pid, label: val('gu-label'), unit_type: val('gu-type'), bedrooms: glInt('gu-beds') || 0, rent_default: glInt('gu-rent') || 0, notes: val('gu-notes') };
    const r = uid ? await sb.from('gl_units').update(row).eq('id', uid) : await sb.from('gl_units').insert(row);
    if (r.error) return r.error.message;
    toast('Logement enregistré.'); await route();
  });
}
async function glDeleteUnit(uid) {
  if (!confirm('Supprimer ce logement, ses baux, ses loyers et ses pannes ? Cette action est définitive (elle reste visible dans le journal).')) return;
  const { error } = await sb.from('gl_units').delete().eq('id', uid);
  if (error) return glErr(error);
  glClose(); toast('Logement supprimé.'); await route();
}
function glLeaseForm(uid, lid) {
  const u = GL.data.unitById[uid];
  const l = lid ? GL.data.leaseById[lid] : { rent: u?.rent_default || '', charges: 0, due_day: 5, start_date: glToday(), deposit: 0 };
  glModal(lid ? 'Modifier le bail' : `Nouveau bail : ${u?.label || ''}`, `
    <div class="field"><label for="gl-tn">Nom du locataire *</label><input id="gl-tn" value="${esc(l.tenant_name || '')}"></div>
    <div class="row"><div class="field"><label for="gl-tp">Téléphone</label><input id="gl-tp" type="tel" value="${esc(l.tenant_phone || '')}"></div>
      <div class="field"><label for="gl-te">Email (pour son accès en ligne)</label><input id="gl-te" type="email" value="${esc(l.tenant_email || '')}"></div></div>
    <p class="hint">Avec son email, le locataire suit ses paiements et signale les pannes depuis son téléphone.</p>
    <div class="row3"><div class="field"><label for="gl-rent">Loyer mensuel (FCFA) *</label><input id="gl-rent" type="number" min="0" step="1000" value="${esc(l.rent)}"></div>
      <div class="field"><label for="gl-ch">Charges mensuelles</label><input id="gl-ch" type="number" min="0" step="500" value="${esc(l.charges)}"></div>
      <div class="field"><label for="gl-due">Jour d'échéance (1 à 28)</label><input id="gl-due" type="number" min="1" max="28" value="${esc(l.due_day)}"></div></div>
    <div class="row3"><div class="field"><label for="gl-start">Début *</label><input id="gl-start" type="date" value="${esc(l.start_date)}"></div>
      <div class="field"><label for="gl-end">Fin (optionnel)</label><input id="gl-end" type="date" value="${esc(l.end_date || '')}"></div>
      <div class="field"><label for="gl-dep">Caution (FCFA)</label><input id="gl-dep" type="number" min="0" step="1000" value="${esc(l.deposit)}"></div></div>
    <div class="field"><label for="gl-ln">Notes</label><textarea id="gl-ln" style="min-height:60px">${esc(l.notes || '')}</textarea></div>`,
  async () => {
    const rent = glInt('gl-rent'), due = glInt('gl-due');
    if (val('gl-tn').length < 2) return 'Indiquez le nom du locataire.';
    if (rent === null || rent < 0) return 'Indiquez le loyer.';
    if (!val('gl-start')) return 'Indiquez la date de début.';
    if (!(due >= 1 && due <= 28)) return "Le jour d'échéance doit être entre 1 et 28.";
    const em = val('gl-te').toLowerCase();
    if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return "L'email du locataire n'est pas valide.";
    const row = { unit_id: uid, tenant_name: val('gl-tn'), tenant_phone: val('gl-tp'), tenant_email: em, rent, charges: glInt('gl-ch') || 0, due_day: due,
      start_date: val('gl-start'), end_date: val('gl-end') || null, deposit: glInt('gl-dep') || 0, notes: val('gl-ln') };
    const r = lid ? await sb.from('gl_leases').update(row).eq('id', lid) : await sb.from('gl_leases').insert(row);
    if (r.error) return r.error.message.includes('one_active') ? 'Ce logement a déjà un bail en cours. Terminez-le d\'abord.' : r.error.message;
    toast('Bail enregistré.'); await route();
  });
}
function glEndLease(lid) {
  glModal('Fin du bail', `<p style="margin-bottom:12px">Le logement redevient libre. L'historique des paiements est conservé.</p>
    <div class="field"><label for="ge-date">Date de fin</label><input id="ge-date" type="date" value="${glToday()}"></div>`, async () => {
    const { error } = await sb.from('gl_leases').update({ status: 'ended', end_date: val('ge-date') || glToday() }).eq('id', lid);
    if (error) return error.message;
    toast('Bail terminé.'); await route();
  }, 'Terminer le bail');
}

/* ---------- rent board ---------- */
function glRentBoard(body, d, pid, month) {
  const staff = pid ? GL.pageStaff : true;
  const leases = d.leases.filter(l => (!pid || d.unitById[l.unit_id]?.property_id === pid) && glLeaseMonths(l, month).includes(month) && (l.status === 'active' || !l.end_date || l.end_date >= month));
  const rows = leases.map(l => { const lg = glLedger(l, d.pays); const paid = lg.byP[month] || 0; return { l, lg, paid, st: glMonthStatus(l, month, paid) }; });
  const due = rows.reduce((a, r) => a + r.l.rent + r.l.charges, 0), got = rows.reduce((a, r) => a + r.paid, 0);
  const pays = d.pays.filter(x => x.period === month && rows.some(r => r.l.id === x.lease_id));
  body.innerHTML = `
    <div class="gl-monthbar"><button class="btn btn-line btn-sm" id="gm-prev" aria-label="Mois précédent">‹</button><b>${esc(glFmtMonth(month))}</b><button class="btn btn-line btn-sm" id="gm-next" aria-label="Mois suivant">›</button>
      <span class="loc">Encaissé ${money(got)} sur ${money(due)}</span></div>
    ${rows.length ? `<div class="gl-table-wrap"><table class="gl-table"><thead><tr><th>Locataire</th><th>Logement</th><th class="num">Dû</th><th class="num">Payé</th><th>Statut</th><th class="num">Retard total</th>${staff ? '<th></th>' : ''}</tr></thead><tbody>
      ${rows.map(r => { const u = d.unitById[r.l.unit_id]; return `<tr><td><b>${esc(r.l.tenant_name)}</b></td><td>${esc(u?.label || '')}${pid ? '' : `<div class="loc">${esc(d.propById[u?.property_id]?.name || '')}</div>`}</td>
        <td class="num">${money(r.l.rent + r.l.charges)}</td><td class="num">${money(r.paid)}</td><td>${glPill(r.st.label, r.st.key)}</td>
        <td class="num ${r.lg.arrears ? 'gl-red' : ''}">${money(r.lg.arrears)}</td>
        ${staff ? `<td>${r.paid < r.l.rent + r.l.charges ? `<button class="btn btn-teal btn-sm" onclick="glPaymentForm(${r.l.id},'${month}')">Encaisser</button>` : ''}</td>` : ''}</tr>`; }).join('')}
      </tbody></table></div>` : '<div class="panel empty"><b>Aucun bail ce mois-ci</b></div>'}
    <div class="panel" style="margin-top:16px"><h2>Paiements enregistrés pour ${esc(glFmtMonth(month))}</h2>
      ${pays.length ? pays.map(x => glPayLine(x, d, staff)).join('') : '<p class="loc">Aucun paiement enregistré pour ce mois.</p>'}</div>`;
  document.getElementById('gm-prev').addEventListener('click', () => glRentBoard(body, d, pid, glAddMonths(month, -1)));
  document.getElementById('gm-next').addEventListener('click', () => glRentBoard(body, d, pid, glAddMonths(month, 1)));
}
function glPayLine(x, d, staff) {
  const l = d.leaseById[x.lease_id];
  return `<div class="gl-line"><div><b>${money(x.amount)}</b> · ${esc(l?.tenant_name || '')} <span class="loc">(${esc(glFmtMonth(x.period))})</span>
    <div class="loc">Reçu le ${glFmtDate(x.paid_on)} · ${esc(GL_METHODS[x.method] || x.method)}${x.reference ? ' · Réf. ' + esc(x.reference) : ''}${x.note ? ' · ' + esc(x.note) : ''}</div></div>
    <div class="gl-right"><a class="btn btn-line btn-sm" href="#/gestion/recu/${x.id}">Reçu</a>${staff ? `<button class="btn btn-line btn-sm" onclick="glPaymentForm(${x.lease_id},null,${x.id})">Modifier</button>` : ''}</div></div>`;
}
function glPaymentForm(lid, period, payId) {
  const d = GL.data, l = d.leaseById[lid];
  const x = payId ? d.pays.find(p => p.id === payId) : null;
  const lg = glLedger(l, d.pays);
  // default period: the oldest month not fully paid, else the current month
  const firstUnpaid = lg.months.find(m => m.paid < m.due);
  const per = x?.period || period || firstUnpaid?.period || glMonth();
  const left = Math.max(0, l.rent + l.charges - (lg.byP[per] || 0));
  const months = [...new Set([...glLeaseMonths(l, glAddMonths(glMonth(), 2)), per])].sort().reverse();
  glModal(x ? 'Modifier le paiement' : `Encaisser : ${l.tenant_name}`, `
    <p class="loc" style="margin-bottom:12px">${esc(d.unitById[l.unit_id]?.label || '')} · loyer ${money(l.rent)}${l.charges ? ' + ' + money(l.charges) + ' de charges' : ''}${lg.arrears ? ` · <b class="gl-red">${money(lg.arrears)} en retard</b>` : ''}</p>
    <div class="row"><div class="field"><label for="gy-per">Mois payé</label><select id="gy-per">${months.map(m => `<option value="${m}" ${m === per ? 'selected' : ''}>${esc(glFmtMonth(m))}${lg.byP[m] ? ' (déjà ' + money(lg.byP[m]) + ')' : ''}</option>`).join('')}</select></div>
      <div class="field"><label for="gy-amt">Montant reçu (FCFA) *</label><input id="gy-amt" type="number" min="1" step="500" value="${x ? x.amount : left || ''}"></div></div>
    <div class="row"><div class="field"><label for="gy-date">Date de réception</label><input id="gy-date" type="date" value="${x?.paid_on || glToday()}"></div>
      <div class="field"><label for="gy-met">Moyen de paiement</label><select id="gy-met">${glOpt(GL_METHODS, x?.method || 'especes')}</select></div></div>
    <div class="field"><label for="gy-ref">Référence de la transaction (Wave, Orange Money…)</label><input id="gy-ref" value="${esc(x?.reference || '')}" placeholder="Recommandé : le propriétaire la voit"></div>
    <div class="field"><label for="gy-note">Note</label><input id="gy-note" value="${esc(x?.note || '')}"></div>
    <p class="hint">Chaque paiement, chaque modification et chaque suppression sont visibles par le propriétaire dans le journal du bien.</p>
    ${x ? `<button class="btn btn-danger btn-sm" type="button" onclick="glDeletePayment(${x.id})">Supprimer ce paiement</button>` : ''}`,
  async () => {
    const amt = glInt('gy-amt');
    if (!(amt > 0)) return 'Indiquez le montant reçu.';
    const row = { lease_id: lid, period: val('gy-per'), amount: amt, paid_on: val('gy-date') || glToday(), method: val('gy-met'), reference: val('gy-ref'), note: val('gy-note') };
    const r = x ? await sb.from('gl_payments').update(row).eq('id', x.id) : await sb.from('gl_payments').insert(row);
    if (r.error) return r.error.message;
    toast('Paiement enregistré.'); await route();
  });
  document.getElementById('gy-per').addEventListener('change', e => {
    if (x) return; const m = e.target.value; document.getElementById('gy-amt').value = Math.max(0, l.rent + l.charges - (lg.byP[m] || 0)) || '';
  });
}
async function glDeletePayment(id) {
  if (!confirm('Supprimer ce paiement ? La suppression reste visible par le propriétaire dans le journal.')) return;
  const { error } = await sb.from('gl_payments').delete().eq('id', id);
  if (error) return glErr(error);
  glClose(); toast('Paiement supprimé.'); await route();
}

/* ---------- printable rent receipt ---------- */
async function glReceipt(id) {
  const { data: x } = await sb.from('gl_payments').select('*').eq('id', id).maybeSingle();
  if (!x) { view.innerHTML = '<div class="page"><div class="panel empty"><b>Reçu introuvable</b></div></div>'; return; }
  const { data: l } = await sb.from('gl_leases').select('*').eq('id', x.lease_id).maybeSingle();
  let place = '';
  const { data: homes } = await sb.rpc('gl_my_homes');
  const h = (homes || []).find(z => z.lease_id === x.lease_id);
  if (h) place = `${h.unit_label}, ${h.property_name}${h.quartier ? ', ' + h.quartier : ''}${h.commune ? ', ' + h.commune : ''}`;
  else {
    const { data: u } = await sb.from('gl_units').select('label, property:gl_properties(name, quartier, commune, landlord_name)').eq('id', l.unit_id).maybeSingle();
    if (u) place = `${u.label}, ${u.property.name}${u.property.quartier ? ', ' + u.property.quartier : ''}${u.property.commune ? ', ' + u.property.commune : ''}`;
  }
  view.innerHTML = `<div class="page gl-page"><a class="crumb no-print" href="javascript:history.back()">← Retour</a>
    <div class="panel gl-receipt">
      <div class="gl-receipt-head"><span class="brand-word">lag<b>oo</b></span><div><b>REÇU DE LOYER</b><div class="loc">N° ${String(x.id).padStart(6, '0')}</div></div></div>
      <p>Nous avons reçu de <b>${esc(l?.tenant_name || '')}</b> la somme de <b>${money(x.amount)}</b>
      au titre du loyer${l?.charges ? ' et des charges' : ''} de <b>${esc(glFmtMonth(x.period))}</b>${place ? ` pour le logement : <b>${esc(place)}</b>` : ''}.</p>
      <div class="gl-receipt-grid"><div><span class="lbl">Date de réception</span>${glFmtDate(x.paid_on)}</div><div><span class="lbl">Moyen de paiement</span>${esc(GL_METHODS[x.method] || x.method)}</div>
        ${x.reference ? `<div><span class="lbl">Référence</span>${esc(x.reference)}</div>` : ''}<div><span class="lbl">Loyer mensuel</span>${money((l?.rent || 0) + (l?.charges || 0))}</div></div>
      <p class="loc" style="margin-top:18px">Reçu émis par LAGOO, gestionnaire du bien, le ${glFmtDate(x.created_at)}. Ce reçu ne vaut que pour la somme indiquée.</p>
    </div>
    <div class="actions no-print"><button class="btn btn-primary" onclick="window.print()">Imprimer / enregistrer en PDF</button></div></div>`;
}

/* ---------- tickets (pannes) ---------- */
function glTicketLine(t, d) {
  const u = d?.unitById?.[t.unit_id], p = u ? d.propById[u.property_id] : null;
  return `<a class="gl-line gl-tk" href="#/gestion/panne/${t.id}"><div><b>${t.urgency === 'urgente' ? '🔴 ' : ''}${esc(t.title)}</b>
    <div class="loc">${esc(GL_CATS[t.category] || '')}${u ? ' · ' + esc(u.label) : ''}${p ? ' · ' + esc(p.name) : ''} · signalé ${esc(timeAgo(t.created_at))}${t.reporter_name ? ' par ' + esc(t.reporter_name) : ''}</div></div>
    <div class="gl-right">${glPill(GL_TK_STATUS[t.status], 'tk-' + t.status)}${t.quote_status !== 'aucun' ? glPill(GL_QUOTE[t.quote_status] + (t.quote_amount ? ' ' + money(t.quote_amount) : ''), 'q-' + t.quote_status) : ''}</div></a>`;
}
function glTicketList(body, d, pid, filter = 'open') {
  const staff = pid ? GL.pageStaff : true;
  const all = d.tickets.filter(t => !pid || d.unitById[t.unit_id]?.property_id === pid);
  const rows = filter === 'open' ? all.filter(t => OPEN_TK.includes(t.status)) : all;
  const units = d.units.filter(u => !pid || u.property_id === pid);
  body.innerHTML = `<div class="results-bar"><select id="gt-f" class="btn btn-line btn-sm" style="padding:6px 10px"><option value="open">En cours (${all.filter(t => OPEN_TK.includes(t.status)).length})</option><option value="all" ${filter === 'all' ? 'selected' : ''}>Toutes (${all.length})</option></select>
    ${staff && units.length ? `<button class="btn btn-primary btn-sm" onclick="glTicketForm()">+ Signaler une panne</button>` : ''}</div>
    ${rows.length ? '<div class="panel">' + rows.map(t => glTicketLine(t, d)).join('') + '</div>' : '<div class="panel empty"><b>Aucune panne</b>Les pannes signalées par les locataires ou le gestionnaire apparaissent ici.</div>'}`;
  document.getElementById('gt-f').addEventListener('change', e => glTicketList(body, d, pid, e.target.value));
  GL.ticketUnits = units;
}
function glTicketForm(uid) {
  const units = uid ? [GL.data.unitById[uid]] : (GL.ticketUnits || GL.data.units);
  glModal('Signaler une panne', `
    <div class="field"><label for="gk-unit">Logement *</label><select id="gk-unit">${units.map(u => `<option value="${u.id}">${esc(u.label)} · ${esc(GL.data.propById[u.property_id]?.name || '')}</option>`).join('')}</select></div>
    ${glTicketFields()}`, async () => glSaveTicket(parseInt(val('gk-unit'), 10), GL.data.activeLease[parseInt(val('gk-unit'), 10)]?.id || null, GL.data.unitById[parseInt(val('gk-unit'), 10)].property_id));
  glBindPhotos();
}
const glTicketFields = () => `
    <div class="field"><label for="gk-title">Problème en quelques mots *</label><input id="gk-title" maxlength="120" placeholder="Ex : fuite sous l'évier de la cuisine"></div>
    <div class="row"><div class="field"><label for="gk-cat">Catégorie</label><select id="gk-cat">${glOpt(GL_CATS, 'plomberie')}</select></div>
      <div class="field"><label for="gk-urg">Urgence</label><select id="gk-urg"><option value="normale">Normale</option><option value="urgente">Urgente (eau, électricité, sécurité)</option></select></div></div>
    <div class="field"><label for="gk-desc">Description</label><textarea id="gk-desc" maxlength="4000" style="min-height:90px" placeholder="Depuis quand ? Où exactement ?"></textarea></div>
    <div class="field"><label>Photos (jusqu'à 4)</label><input id="gk-photos" type="file" accept="image/*" multiple><div class="previews" id="gk-prev"></div></div>`;
let glTkFiles = [];
function glBindPhotos() {
  glTkFiles = [];
  document.getElementById('gk-photos').addEventListener('change', e => {
    glTkFiles = Array.from(e.target.files).filter(f => f.type.startsWith('image/')).slice(0, 4);
    document.getElementById('gk-prev').innerHTML = glTkFiles.map(f => `<div class="pv"><img src="${URL.createObjectURL(f)}" alt=""></div>`).join('');
  });
}
async function glSaveTicket(unitId, leaseId, propertyId, folder) {
  if (val('gk-title').length < 3) return 'Décrivez le problème en quelques mots.';
  const { data: t, error } = await sb.from('gl_tickets').insert({ unit_id: unitId, lease_id: leaseId, title: val('gk-title'), category: val('gk-cat'), urgency: val('gk-urg'), description: val('gk-desc') }).select('id').single();
  if (error) return error.message;
  let failed = 0;
  for (const f of glTkFiles) {
    try {
      const path = `${propertyId}/${folder || 'pannes'}/t${t.id}-${crypto.randomUUID()}.jpg`;
      await glUpload(path, f);
      const r = await sb.from('gl_ticket_events').insert({ ticket_id: t.id, body: '', photo_path: path });
      if (r.error) failed++;
    } catch { failed++; }
  }
  toast(failed ? `Panne signalée (${failed} photo(s) non envoyée(s)).` : 'Panne signalée. Le gestionnaire est prévenu dans son tableau de bord.');
  location.hash = '#/gestion/panne/' + t.id;
}

async function glTicketPage(tid) {
  const { data: t } = await sb.from('gl_tickets').select('*').eq('id', tid).maybeSingle();
  if (!t) { view.innerHTML = '<div class="page"><div class="panel empty"><b>Panne introuvable</b><a class="btn btn-teal" href="#/gestion">Retour</a></div></div>'; return; }
  const [{ data: evs }, { data: unit }] = await Promise.all([
    sb.from('gl_ticket_events').select('*').eq('ticket_id', tid).order('created_at'),
    sb.from('gl_units').select('id,label,property_id, property:gl_properties(id,name,manager_id,landlord_email)').eq('id', t.unit_id).maybeSingle()
  ]);
  let place = unit ? `${unit.label} · ${unit.property.name}` : '', propertyId = unit?.property_id;
  let folder = 'pannes';
  if (!unit) { // tenant: no access to units table, use their homes
    const { data: homes } = await sb.rpc('gl_my_homes'); const h = (homes || []).find(x => x.lease_id === t.lease_id);
    if (h) { place = `${h.unit_label} · ${h.property_name}`; propertyId = h.property_id; folder = 'l' + h.lease_id; }
  }
  const staff = glStaff() && unit && (GL.access.admin || unit.property.manager_id === user.id);
  const landlord = unit && !staff && unit.property.landlord_email === (user.email || '').toLowerCase();
  if (staff) { try { GL.data = await glLoadAll(); } catch { /* the expense shortcut needs it; the page still works */ } }
  const canPhoto = staff || !unit;   // landlords comment without photos; tenants post in their lease folder
  const urls = await glSigned((evs || []).map(e => e.photo_path));
  const roleLbl = { gestionnaire: 'Gestionnaire', proprietaire: 'Propriétaire', locataire: 'Locataire' };
  view.innerHTML = `<div class="page gl-page">
    <a class="crumb" href="${unit ? '#/gestion/bien/' + unit.property_id + '?tab=pannes' : '#/gestion'}">← Retour</a>
    <div class="admin-head"><div><h1>${t.urgency === 'urgente' ? '🔴 ' : ''}${esc(t.title)}</h1><p class="loc">${esc(place)} · ${esc(GL_CATS[t.category] || '')} · signalé le ${glFmtDate(t.created_at)}${t.reporter_name ? ' par ' + esc(t.reporter_name) : ''}</p></div>
      <div>${glPill(GL_TK_STATUS[t.status], 'tk-' + t.status)} ${t.quote_status !== 'aucun' ? glPill(GL_QUOTE[t.quote_status], 'q-' + t.quote_status) : ''}</div></div>
    ${t.description ? `<div class="panel"><p class="desc">${esc(t.description)}</p></div>` : ''}
    ${landlord && t.quote_status === 'en_attente' ? `<div class="panel gl-quote"><h2>Devis à valider : ${money(t.quote_amount)}</h2>
      <p class="loc">Le gestionnaire attend votre accord avant de lancer les travaux.</p>
      <div class="field"><label for="gq-note">Message (optionnel)</label><input id="gq-note"></div>
      <div class="actions"><button class="btn btn-primary" onclick="glQuote(${t.id},true)">J'accepte le devis</button><button class="btn btn-danger" onclick="glQuote(${t.id},false)">Je refuse</button></div></div>` : ''}
    ${staff ? `<div class="panel"><h2>Suivi (gestionnaire)</h2>
      <div class="row3"><div class="field"><label for="gs-st">Statut</label><select id="gs-st">${glOpt(GL_TK_STATUS, t.status)}</select></div>
        <div class="field"><label for="gs-q">Devis (FCFA)</label><input id="gs-q" type="number" min="0" step="500" value="${t.quote_amount ?? ''}"></div>
        <div class="field"><label for="gs-c">Coût final (FCFA)</label><input id="gs-c" type="number" min="0" step="500" value="${t.final_cost ?? ''}"></div></div>
      <p class="hint">Un devis saisi ou modifié part automatiquement en validation chez le propriétaire.${t.quote_status !== 'aucun' ? ' État actuel : ' + esc(GL_QUOTE[t.quote_status]) + '.' : ''}</p>
      <div class="actions"><button class="btn btn-teal btn-sm" onclick="glSaveTicketStaff(${t.id})">Enregistrer</button>
        ${t.final_cost ? `<button class="btn btn-line btn-sm" onclick="glExpenseForm(${unit.property_id}, null, {ticket_id:${t.id}, unit_id:${t.unit_id}, amount:${t.final_cost}, description:${esc(JSON.stringify('Réparation : ' + t.title))}})">Enregistrer la dépense</button>` : ''}</div></div>` : ''}
    <div class="panel"><h2>Échanges</h2>
      <div class="gl-events">${(evs || []).length ? evs.map(e => `<div class="gl-ev ${e.author_id === user.id ? 'me' : ''}"><div class="loc"><b>${esc(e.author_name || '')}</b> · ${esc(roleLbl[e.author_role] || '')} · ${glFmtDate(e.created_at)} ${new Date(e.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div>
        ${e.body ? `<p>${esc(e.body)}</p>` : ''}${e.photo_path && urls[e.photo_path] ? `<a href="${esc(urls[e.photo_path])}" target="_blank" rel="noopener"><img class="gl-photo" src="${esc(urls[e.photo_path])}" alt="Photo jointe"></a>` : ''}</div>`).join('') : '<p class="loc">Pas encore de message.</p>'}</div>
      ${t.status !== 'ferme' ? `<div class="field" style="margin-top:12px"><label for="gc-body">Votre message</label><textarea id="gc-body" style="min-height:70px"></textarea></div>
      ${canPhoto ? '<div class="field"><label for="gc-photo">Ajouter une photo</label><input id="gc-photo" type="file" accept="image/*"></div>' : ''}
      <button class="btn btn-primary btn-sm" id="gc-send">Envoyer</button>` : '<p class="loc">Cette panne est fermée.</p>'}</div></div>`;
  document.getElementById('gc-send')?.addEventListener('click', async e => {
    const b = e.currentTarget, file = document.getElementById('gc-photo')?.files[0];
    if (!val('gc-body') && !file) return toast('Écrivez un message ou ajoutez une photo.');
    b.disabled = true;
    try {
      let path = null;
      if (file) path = await glUpload(`${propertyId}/${folder}/t${t.id}-${crypto.randomUUID()}.jpg`, file);
      const { error } = await sb.from('gl_ticket_events').insert({ ticket_id: t.id, body: val('gc-body'), photo_path: path });
      if (error) throw error;
      glTicketPage(tid);
    } catch (ex) { b.disabled = false; glErr(ex); }
  });
}
async function glSaveTicketStaff(tid) {
  const q = val('gs-q'), c = val('gs-c');
  const { error } = await sb.from('gl_tickets').update({ status: val('gs-st'), quote_amount: q === '' ? null : parseInt(q, 10), final_cost: c === '' ? null : parseInt(c, 10) }).eq('id', tid);
  if (error) return glErr(error);
  toast('Panne mise à jour.'); glTicketPage(tid);
}
async function glQuote(tid, accept) {
  if (!confirm(accept ? 'Accepter ce devis ? Le gestionnaire pourra lancer les travaux.' : 'Refuser ce devis ?')) return;
  const { error } = await sb.rpc('gl_quote_decision', { tid, accept, p_note: val('gq-note') });
  if (error) return glErr(error);
  toast(accept ? 'Devis accepté.' : 'Devis refusé.'); glTicketPage(tid);
}

/* ---------- expenses ---------- */
async function glExpenses(body, d, pid) {
  const staff = GL.pageStaff;
  const rows = d.exps.filter(x => x.property_id === pid);
  const urls = await glSigned(rows.map(r => r.receipt_path));
  const total = rows.reduce((a, x) => a + x.amount, 0);
  body.innerHTML = `<div class="results-bar"><span class="count">${rows.length} dépense${rows.length === 1 ? '' : 's'} · total ${money(total)}</span>
    ${staff ? `<button class="btn btn-primary btn-sm" onclick="glExpenseForm(${pid})">+ Ajouter une dépense</button>` : ''}</div>
    ${rows.length ? '<div class="panel">' + rows.map(x => `<div class="gl-line"><div><b>${money(x.amount)}</b> · ${esc(x.description)}
      <div class="loc">${glFmtDate(x.spent_on)} · ${esc(GL_EXP_CATS[x.category] || '')}${x.unit_id ? ' · ' + esc(d.unitById[x.unit_id]?.label || '') : ''} · ${esc(GL_PAID_BY[x.paid_by])}
      ${x.ticket_id ? ` · <a href="#/gestion/panne/${x.ticket_id}">voir la panne</a>` : ''}</div></div>
      <div class="gl-right">${x.receipt_path && urls[x.receipt_path] ? `<a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="${esc(urls[x.receipt_path])}">Justificatif</a>` : '<span class="loc">sans justificatif</span>'}
      ${staff ? `<button class="btn btn-line btn-sm" onclick="glExpenseForm(${pid},${x.id})">Modifier</button>` : ''}</div></div>`).join('') + '</div>'
      : '<div class="panel empty"><b>Aucune dépense</b>Réparations, entretien, factures… avec leur justificatif.</div>'}`;
}
function glExpenseForm(pid, xid, preset) {
  const d = GL.data, x = xid ? d.exps.find(e => e.id === xid) : { category: 'reparation', paid_by: 'gestionnaire', spent_on: glToday(), ...(preset || {}) };
  const units = d.units.filter(u => u.property_id === pid);
  glModal(xid ? 'Modifier la dépense' : 'Nouvelle dépense', `
    <div class="field"><label for="gx-desc">Description *</label><input id="gx-desc" maxlength="300" value="${esc(x.description || '')}" placeholder="Ex : remplacement du robinet, cuisine A2"></div>
    <div class="row"><div class="field"><label for="gx-amt">Montant (FCFA) *</label><input id="gx-amt" type="number" min="1" step="500" value="${esc(x.amount || '')}"></div>
      <div class="field"><label for="gx-date">Date</label><input id="gx-date" type="date" value="${esc(x.spent_on)}"></div></div>
    <div class="row"><div class="field"><label for="gx-cat">Catégorie</label><select id="gx-cat">${glOpt(GL_EXP_CATS, x.category)}</select></div>
      <div class="field"><label for="gx-unit">Logement concerné</label><select id="gx-unit"><option value="">Tout le bien</option>${units.map(u => `<option value="${u.id}" ${u.id === x.unit_id ? 'selected' : ''}>${esc(u.label)}</option>`).join('')}</select></div></div>
    <div class="field"><label for="gx-by">Qui a payé ?</label><select id="gx-by">${glOpt(GL_PAID_BY, x.paid_by)}</select>
      <p class="hint">« Avancé par le gestionnaire » est déduit des loyers reversés au propriétaire.</p></div>
    <div class="field"><label for="gx-file">Justificatif (photo de la facture ou du reçu)</label><input id="gx-file" type="file" accept="image/*,application/pdf">${x.receipt_path ? '<p class="hint">Un justificatif est déjà joint ; en choisir un autre le remplace.</p>' : ''}</div>
    ${xid ? `<button class="btn btn-danger btn-sm" type="button" onclick="glDeleteExpense(${xid})">Supprimer cette dépense</button>` : ''}`,
  async () => {
    const amt = glInt('gx-amt');
    if (val('gx-desc').length < 2) return 'Décrivez la dépense.';
    if (!(amt > 0)) return 'Indiquez le montant.';
    const row = { property_id: pid, description: val('gx-desc'), amount: amt, spent_on: val('gx-date') || glToday(), category: val('gx-cat'),
      unit_id: val('gx-unit') ? parseInt(val('gx-unit'), 10) : null, paid_by: val('gx-by'), ticket_id: x.ticket_id || null };
    const f = document.getElementById('gx-file').files[0];
    if (f) row.receipt_path = await glUpload(`${pid}/depenses/${crypto.randomUUID()}.${f.type === 'application/pdf' ? 'pdf' : 'jpg'}`, f);
    const r = xid ? await sb.from('gl_expenses').update(row).eq('id', xid) : await sb.from('gl_expenses').insert(row);
    if (r.error) return r.error.message;
    toast('Dépense enregistrée.');
    if (location.hash.startsWith('#/gestion/bien/')) await route(); else location.hash = `#/gestion/bien/${pid}?tab=depenses`;
  });
}
async function glDeleteExpense(id) {
  if (!confirm('Supprimer cette dépense ? La suppression reste visible dans le journal.')) return;
  const { error } = await sb.from('gl_expenses').delete().eq('id', id);
  if (error) return glErr(error);
  glClose(); toast('Dépense supprimée.'); await route();
}

/* ---------- monthly statement for the landlord ---------- */
function glStatement(body, d, pid, year) {
  const p = d.propById[pid];
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    const from = `${year}-${String(m).padStart(2, '0')}-01`, to = glAddMonths(from, 1);
    if (from > glToday()) break;
    const b = glBalance(d, pid, from, new Date(new Date(to + 'T12:00:00') - 864e5).toLocaleDateString('sv-SE'));
    rows.push({ from, ...b });
  }
  const tot = rows.reduce((a, r) => ({ collected: a.collected + r.collected, costs: a.costs + r.costs, commission: a.commission + r.commission, net: a.net + r.net, paidOut: a.paidOut + r.paidOut }), { collected: 0, costs: 0, commission: 0, net: 0, paidOut: 0 });
  const all = glBalance(d, pid);
  body.innerHTML = `<div class="gl-monthbar"><button class="btn btn-line btn-sm" id="gy-prev" aria-label="Année précédente">‹</button><b>${year}</b><button class="btn btn-line btn-sm" id="gy-next" aria-label="Année suivante">›</button>
      <button class="btn btn-line btn-sm no-print" onclick="window.print()">Imprimer</button></div>
    <p class="loc" style="margin-bottom:12px">Net pour le propriétaire = loyers encaissés − dépenses avancées par le gestionnaire − commission de gestion (${esc(p.commission_pct)} %).</p>
    <div class="gl-table-wrap"><table class="gl-table"><thead><tr><th>Mois</th><th class="num">Loyers encaissés</th><th class="num">Dépenses</th><th class="num">Commission</th><th class="num">Net propriétaire</th><th class="num">Reversé</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(glFmtMonth(r.from))}</td><td class="num">${money(r.collected)}</td><td class="num">${money(r.costs)}</td><td class="num">${money(r.commission)}</td><td class="num"><b>${money(r.net)}</b></td><td class="num">${money(r.paidOut)}</td></tr>`).join('')}
      <tr class="gl-total"><td>Total ${year}</td><td class="num">${money(tot.collected)}</td><td class="num">${money(tot.costs)}</td><td class="num">${money(tot.commission)}</td><td class="num">${money(tot.net)}</td><td class="num">${money(tot.paidOut)}</td></tr>
    </tbody></table></div>
    <div class="sums gl-sums" style="margin-top:16px"><div><span>Net total depuis le début</span><b>${money(all.net)}</b></div><div><span>Total reversé</span><b>${money(all.paidOut)}</b></div>
      <div class="${all.balance > 0 ? 'warn' : ''}"><span>Reste à reverser</span><b>${money(all.balance)}</b></div></div>`;
  document.getElementById('gy-prev').addEventListener('click', () => glStatement(body, d, pid, year - 1));
  document.getElementById('gy-next').addEventListener('click', () => glStatement(body, d, pid, Math.min(year + 1, new Date().getFullYear())));
}

/* ---------- payouts to the landlord ---------- */
function glPayouts(body, d, pid) {
  const staff = GL.pageStaff;
  const rows = d.payouts.filter(x => x.property_id === pid);
  const bal = glBalance(d, pid);
  body.innerHTML = `<div class="results-bar"><span class="count">Reste à reverser : <b>${money(bal.balance)}</b></span>
    ${staff ? `<button class="btn btn-primary btn-sm" onclick="glPayoutForm(${pid})">+ Enregistrer un reversement</button>` : ''}</div>
    ${!staff ? '<p class="loc" style="margin-bottom:12px">Confirmez chaque reversement dès que vous l\'avez reçu. S\'il n\'est jamais arrivé, signalez-le : le gestionnaire le verra immédiatement.</p>' : ''}
    ${rows.length ? '<div class="panel">' + rows.map(x => `<div class="gl-line"><div><b>${money(x.amount)}</b> · ${glFmtDate(x.paid_on)} · ${esc(GL_METHODS[x.method] || x.method)}${x.reference ? ' · Réf. ' + esc(x.reference) : ''}
        ${x.note ? `<div class="loc">${esc(x.note)}</div>` : ''}${x.disputed_note ? `<div class="gl-red">⚠ Le propriétaire signale : « ${esc(x.disputed_note)} »</div>` : ''}</div>
      <div class="gl-right">${x.confirmed_at ? glPill('Reçu, confirmé le ' + glFmtDate(x.confirmed_at), 'ok') : x.disputed_note ? glPill('Contesté', 'late') : glPill('En attente de confirmation', 'warn')}
        ${!staff && !x.confirmed_at ? `<button class="btn btn-primary btn-sm" onclick="glPayoutAnswer(${x.id},true)">J'ai bien reçu</button>${!x.disputed_note ? `<button class="btn btn-danger btn-sm" onclick="glPayoutAnswer(${x.id},false)">Pas reçu</button>` : ''}` : ''}
        ${staff ? `<button class="btn btn-line btn-sm" onclick="glPayoutForm(${pid},${x.id})">Modifier</button>` : ''}</div></div>`).join('') + '</div>'
      : '<div class="panel empty"><b>Aucun reversement</b>Les sommes versées au propriétaire apparaissent ici, avec sa confirmation de réception.</div>'}`;
}
function glPayoutForm(pid, xid) {
  const x = xid ? GL.data.payouts.find(z => z.id === xid) : { paid_on: glToday(), method: 'wave', amount: Math.max(0, glBalance(GL.data, pid).balance) || '' };
  glModal(xid ? 'Modifier le reversement' : 'Reversement au propriétaire', `
    <div class="row"><div class="field"><label for="gv-amt">Montant (FCFA) *</label><input id="gv-amt" type="number" min="1" step="500" value="${esc(x.amount)}"></div>
      <div class="field"><label for="gv-date">Date</label><input id="gv-date" type="date" value="${esc(x.paid_on)}"></div></div>
    <div class="row"><div class="field"><label for="gv-met">Moyen</label><select id="gv-met">${glOpt(GL_METHODS, x.method)}</select></div>
      <div class="field"><label for="gv-ref">Référence de la transaction</label><input id="gv-ref" value="${esc(x.reference || '')}"></div></div>
    <div class="field"><label for="gv-note">Note (période concernée…)</label><input id="gv-note" value="${esc(x.note || '')}"></div>
    <p class="hint">Le propriétaire doit confirmer la réception dans son espace. Modifier un reversement déjà confirmé annule sa confirmation.</p>
    ${xid ? `<button class="btn btn-danger btn-sm" type="button" onclick="glDeletePayout(${xid})">Supprimer</button>` : ''}`,
  async () => {
    const amt = glInt('gv-amt');
    if (!(amt > 0)) return 'Indiquez le montant.';
    const row = { property_id: pid, amount: amt, paid_on: val('gv-date') || glToday(), method: val('gv-met'), reference: val('gv-ref'), note: val('gv-note') };
    const r = xid ? await sb.from('gl_payouts').update(row).eq('id', xid) : await sb.from('gl_payouts').insert(row);
    if (r.error) return r.error.message;
    toast('Reversement enregistré.'); await route();
  });
}
async function glDeletePayout(id) {
  if (!confirm('Supprimer ce reversement ? La suppression reste visible dans le journal.')) return;
  const { error } = await sb.from('gl_payouts').delete().eq('id', id);
  if (error) return glErr(error);
  glClose(); toast('Reversement supprimé.'); await route();
}
async function glPayoutAnswer(id, received) {
  let note = '';
  if (!received) { note = prompt('Expliquez brièvement (ex : « rien reçu sur mon Wave ») :') || ''; if (!note) return; }
  else if (!confirm('Confirmer que vous avez bien reçu ce montant ?')) return;
  const { error } = await sb.rpc('gl_payout_answer', { pid_payout: id, received, p_note: note });
  if (error) return glErr(error);
  toast(received ? 'Réception confirmée. Merci.' : 'Signalement envoyé au gestionnaire.'); await route();
}

/* ---------- journal ---------- */
async function glJournal(body, pid) {
  body.innerHTML = skeletons(1);
  const { data, error } = await sb.from('gl_journal').select('*').eq('property_id', pid).order('created_at', { ascending: false }).limit(300);
  if (error) { body.innerHTML = `<div class="panel empty"><b>Erreur</b>${esc(error.message)}</div>`; return; }
  const act = { ajout: '➕ Ajout', modification: '✏️ Modification', suppression: '🗑 Suppression' };
  const diff = r => {
    if (r.action !== 'modification' || !r.old_data || !r.new_data) return '';
    const skip = ['updated_at', 'created_at', 'recorded_by'];
    const ch = Object.keys(r.new_data).filter(k => !skip.includes(k) && JSON.stringify(r.old_data[k]) !== JSON.stringify(r.new_data[k]));
    return ch.length ? '<div class="loc">' + ch.map(k => `${esc(k)} : ${esc(String(r.old_data[k] ?? '—'))} → ${esc(String(r.new_data[k] ?? '—'))}`).join(' · ') + '</div>' : '';
  };
  body.innerHTML = `<p class="loc" style="margin-bottom:12px">Toutes les opérations sur ce bien, enregistrées automatiquement. Personne ne peut modifier ni effacer ce journal.</p>
    ${(data || []).length ? '<div class="panel">' + data.map(r => `<div class="gl-line"><div><b>${act[r.action] || esc(r.action)}</b> · ${esc(r.summary)}${diff(r)}
      <div class="loc">${glFmtDate(r.created_at)} ${new Date(r.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} · par ${esc(r.actor_name)}</div></div></div>`).join('') + '</div>' : '<div class="panel empty"><b>Journal vide</b></div>'}`;
}

/* ---------- team (admin) ---------- */
async function glTeam(body) {
  const { data, error } = await sb.rpc('gl_team');
  if (error) { body.innerHTML = `<div class="panel empty"><b>Erreur</b>${esc(error.message)}</div>`; return; }
  GL.team = data || [];
  body.innerHTML = `<div class="panel"><h2>Ajouter un gestionnaire</h2>
      <p class="hint" style="margin-bottom:12px">La personne crée d'abord son compte sur le site (lien « Espace gestion » en bas de page), puis vous saisissez son email ici. Elle ne verra que les biens que vous lui attribuez.</p>
      <div class="row"><div class="field"><label for="gm-email">Email</label><input id="gm-email" type="email"></div>
      <div class="field" style="align-self:end"><button class="btn btn-primary" id="gm-add">Nommer gestionnaire</button></div></div></div>
    <div class="panel"><h2>Équipe</h2>${GL.team.map(m => `<div class="gl-line"><div><b>${esc(m.full_name || '—')}</b><div class="loc">${esc(m.email)}</div></div>
      <div class="gl-right">${glPill(m.role === 'admin' ? 'Administrateur' : 'Gestionnaire', m.role === 'admin' ? 'ok' : 'soon')}
      ${m.role === 'manager' ? `<button class="btn btn-danger btn-sm" onclick="glSetRole('${esc(m.email)}','user')">Retirer</button>` : ''}</div></div>`).join('')}</div>`;
  document.getElementById('gm-add').addEventListener('click', () => glSetRole(val('gm-email'), 'manager'));
}
async function glSetRole(email, role) {
  if (!email) return toast('Saisissez un email.');
  if (role === 'user' && !confirm(`Retirer l'accès gestionnaire de ${email} ? Ses biens restent enregistrés ; attribuez-les à quelqu'un d'autre.`)) return;
  const { error } = await sb.rpc('gl_set_role', { target_email: email, new_role: role });
  if (error) return glErr(error);
  toast(role === 'manager' ? 'Gestionnaire ajouté.' : 'Accès retiré.');
  GL.team = []; glTeam(document.getElementById('glbody'));
}

/* =====================================================================
   LANDLORD + TENANT HOME
   ===================================================================== */
async function glPersonalHome() {
  const a = GL.access;
  view.innerHTML = `<div class="page gl-page"><h1>Mon espace gestion</h1><p class="sub">${esc(profile?.full_name || user.email)}</p><div id="gl-landlord"></div><div id="gl-tenant"></div></div>`;
  if (a.landlord) await glLandlordHome(document.getElementById('gl-landlord'));
  if (a.tenant) await glTenantHome(document.getElementById('gl-tenant'), a.landlord);
}
async function glLandlordHome(box) {
  let d; try { d = await glLoadAll(); } catch (e) { box.innerHTML = `<div class="panel empty"><b>Erreur</b>${esc(e.message)}</div>`; return; }
  GL.data = d;
  const mine = d.props.filter(p => p.landlord_email === (user.email || '').toLowerCase() && !p.archived);
  const quotes = d.tickets.filter(t => t.quote_status === 'en_attente' && mine.some(p => p.id === d.unitById[t.unit_id]?.property_id));
  const pos = d.payouts.filter(x => !x.confirmed_at && !x.disputed_note && mine.some(p => p.id === x.property_id));
  box.innerHTML = `<h2 class="gl-h2">Mes biens</h2>
    ${quotes.length ? `<div class="gl-alert">🔧 ${quotes.length} devis attend${quotes.length > 1 ? 'ent' : ''} votre accord : ${quotes.map(t => `<a href="#/gestion/panne/${t.id}">${esc(t.title)} (${money(t.quote_amount)})</a>`).join(', ')}</div>` : ''}
    ${pos.length ? `<div class="gl-alert">💸 ${pos.length} reversement${pos.length > 1 ? 's' : ''} à confirmer : ${pos.map(x => `<a href="#/gestion/bien/${x.property_id}?tab=reversements">${money(x.amount)} du ${glFmtDate(x.paid_on)}</a>`).join(', ')}</div>` : ''}
    <div class="gl-grid">${mine.map(p => { const s = glPropStats(d, p.id); return `<a class="gl-card" href="#/gestion/bien/${p.id}">
      <div class="gl-card-top"><b>${esc(p.name)}</b></div><div class="loc">📍 ${esc([p.quartier, p.commune].filter(Boolean).join(', '))}</div>
      <div class="gl-kpis"><span><b>${s.occupied}/${s.units}</b> loués</span><span><b>${money(s.collectedMonth)}</b> encaissés ce mois</span>
        <span class="${s.arrears ? 'gl-red' : ''}"><b>${money(s.arrears)}</b> impayés</span><span><b>${s.openTk}</b> panne${s.openTk === 1 ? '' : 's'}</span>
        <span><b>${money(s.balance)}</b> à vous reverser</span></div></a>`; }).join('')}</div>`;
}
async function glTenantHome(box, alsoLandlord) {
  const [{ data: homes, error }, { data: pays }, { data: tks }] = await Promise.all([
    sb.rpc('gl_my_homes'),
    sb.from('gl_payments').select('*').order('period', { ascending: false }),
    sb.from('gl_tickets').select('*').order('created_at', { ascending: false })
  ]);
  if (error) { box.innerHTML = `<div class="panel empty"><b>Erreur</b>${esc(error.message)}</div>`; return; }
  GL.homes = homes || [];
  box.innerHTML = (alsoLandlord ? '<h2 class="gl-h2">Mon logement</h2>' : '') + GL.homes.map(h => {
    const l = { id: h.lease_id, rent: h.rent, charges: h.charges, due_day: h.due_day, start_date: h.start_date, end_date: h.end_date };
    const lg = glLedger(l, pays || []);
    const mine = (pays || []).filter(x => x.lease_id === h.lease_id);
    const myTk = (tks || []).filter(t => t.lease_id === h.lease_id);
    const active = h.status === 'active';
    return `<div class="panel">
      <div class="gl-unit-head"><div><b class="gl-unit-name">${esc(h.unit_label)}</b> <span class="loc">· ${esc(h.property_name)}</span><div class="loc">📍 ${esc([h.address, h.quartier, h.commune].filter(Boolean).join(', '))}</div></div>
        ${active ? glPill('Bail en cours', 'ok') : glPill('Bail terminé', 'mute')}</div>
      <div class="gl-lease"><div><span class="lbl">Loyer mensuel</span><b>${money(h.rent + h.charges)}</b>${h.charges ? `<div class="loc">dont ${money(h.charges)} de charges</div>` : ''}</div>
        <div><span class="lbl">Échéance</span>le ${h.due_day} de chaque mois</div>
        <div><span class="lbl">Ma situation</span>${lg.arrears ? `<b class="gl-red">${money(lg.arrears)} en retard</b>` : '<b class="gl-green">À jour 👍</b>'}</div>
        <div><span class="lbl">Mon gestionnaire</span>${esc(h.manager_name || 'LAGOO')}${h.manager_phone ? `<div class="actions" style="margin-top:6px"><a class="btn btn-line btn-sm" target="_blank" rel="noopener" href="${waLink(h.manager_phone, 'Bonjour, je suis locataire de ' + h.unit_label + ' (' + h.property_name + '). ')}">WhatsApp</a></div>` : ''}</div></div>
      <div class="gl-months">${lg.months.slice(-12).map(m => `<span class="gl-m gl-${m.st.key}" title="${esc(glFmtMonth(m.period))} : ${esc(m.st.label)}">${new Date(m.period + 'T12:00:00').toLocaleDateString('fr-FR', { month: 'short' })}</span>`).join('')}</div>
      ${active ? `<div class="actions"><button class="btn btn-primary" onclick="glTenantReport(${h.lease_id})">🔧 Signaler une panne</button></div>` : ''}
      <h3 class="gl-h3">Mes paiements</h3>${mine.length ? mine.map(x => `<div class="gl-line"><div><b>${money(x.amount)}</b> · ${esc(glFmtMonth(x.period))}<div class="loc">reçu le ${glFmtDate(x.paid_on)} · ${esc(GL_METHODS[x.method] || '')}${x.reference ? ' · Réf. ' + esc(x.reference) : ''}</div></div>
        <a class="btn btn-line btn-sm" href="#/gestion/recu/${x.id}">Reçu</a></div>`).join('') : '<p class="loc">Aucun paiement enregistré pour l\'instant.</p>'}
      <h3 class="gl-h3">Mes signalements</h3>${myTk.length ? myTk.map(t => glTicketLine(t, null)).join('') : '<p class="loc">Aucune panne signalée.</p>'}
    </div>`;
  }).join('');
}
function glTenantReport(leaseId) {
  const h = GL.homes.find(x => x.lease_id === leaseId);
  glModal('Signaler une panne', `<p class="loc" style="margin-bottom:12px">${esc(h.unit_label)} · ${esc(h.property_name)}. Le gestionnaire est prévenu et vous suivez la réparation ici.</p>${glTicketFields()}`,
    async () => glSaveTicket(h.unit_id, h.lease_id, h.property_id, 'l' + h.lease_id), 'Envoyer le signalement');
  glBindPhotos();
}
