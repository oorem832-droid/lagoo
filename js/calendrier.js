/* =====================================================================
   LAGOO : availability calendar for short stays (séjours courts)
   - Visitors: see the nights already taken, choose arrival / departure / guests,
     and send a request with those dates (the database refuses taken dates).
   - Admin: block nights (confirmed booking, owner unavailable, booked elsewhere),
     or block a request's dates in one click.
   A block covers the nights from start_date to the night before end_date (end_date = departure day).
   Uses helpers from app.js: sb, view, esc, money, val, toast, adminGuard.
   ===================================================================== */

const CAL_DAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
const calISO = d => d.toLocaleDateString('sv-SE');
const calAdd = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return calISO(d); };
const calNights = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
const calFmt = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const calFmtLong = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
function calBusySet(blocks) {
  const s = new Set();
  (blocks || []).forEach(b => { for (let d = b.start_date; d < b.end_date; d = calAdd(d, 1)) s.add(d); });
  return s;
}

/* A two-month calendar. opts: { busy:Set, onChange(sel), months:2 }. Returns the state object. */
function calMount(box, opts) {
  const today = calISO(new Date());
  const st = { busy: opts.busy || new Set(), start: null, end: null, month: today.slice(0, 7) + '-01', ...opts };
  const free = (a, b) => { for (let d = a; d < b; d = calAdd(d, 1)) if (st.busy.has(d)) return false; return true; };
  function monthHTML(m) {
    const first = new Date(m + 'T12:00:00');
    const lead = (first.getDay() + 6) % 7;                      // Monday first
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    let cells = '<span class="cal-pad"></span>'.repeat(lead);
    for (let i = 1; i <= days; i++) {
      const d = m.slice(0, 8) + String(i).padStart(2, '0');
      const past = d < today, busy = st.busy.has(d);
      const inSel = st.start && (d === st.start || (st.end && d > st.start && d < st.end));
      const isEnd = st.end && d === st.end;
      // which days can be clicked
      let can = !past;
      if (st.start && !st.end && d > st.start) can = free(st.start, d) || !busy;   // a departure, or a new arrival further on
      else if (busy) can = false;                                                 // choosing an arrival
      const cls = ['cal-d', past && 'past', busy && 'busy', inSel && 'sel', d === st.start && 'start', isEnd && 'end', d === today && 'today'].filter(Boolean).join(' ');
      cells += `<button type="button" class="${cls}" data-d="${d}" ${can ? '' : 'disabled'} aria-label="${esc(calFmtLong(d))}${busy ? ', déjà réservé' : ''}${d === st.start ? ', arrivée' : ''}${isEnd ? ', départ' : ''}">${i}</button>`;
    }
    const title = first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    return `<div class="cal-m"><div class="cal-title">${esc(title.charAt(0).toUpperCase() + title.slice(1))}</div>
      <div class="cal-grid">${CAL_DAYS.map(x => `<span class="cal-h">${x}</span>`).join('')}${cells}</div></div>`;
  }
  function draw() {
    const m2 = calAdd(st.month, 32).slice(0, 7) + '-01';
    box.innerHTML = `<div class="cal">
      <div class="cal-nav"><button type="button" class="btn btn-line btn-sm" data-nav="-1" aria-label="Mois précédent" ${st.month <= today.slice(0, 7) + '-01' ? 'disabled' : ''}>‹</button>
        <span class="cal-hint">${st.start && !st.end ? 'Choisissez la date de départ' : st.start ? `${calFmt(st.start)} → ${calFmt(st.end)}` : (st.hint || 'Choisissez la date d\'arrivée')}</span>
        <button type="button" class="btn btn-line btn-sm" data-nav="1" aria-label="Mois suivant">›</button></div>
      <div class="cal-months">${monthHTML(st.month)}${(st.months || 2) > 1 ? monthHTML(m2) : ''}</div>
      <div class="cal-legend"><span><i class="lg-free"></i>Disponible</span><span><i class="lg-busy"></i>Déjà réservé</span>${st.start ? '<button type="button" class="cal-clear">Effacer les dates</button>' : ''}</div></div>`;
    box.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => { st.month = calAdd(st.month, b.dataset.nav === '1' ? 32 : -1).slice(0, 7) + '-01'; draw(); }));
    box.querySelectorAll('.cal-d:not([disabled])').forEach(b => b.addEventListener('click', () => {
      const d = b.dataset.d;
      if (!st.start || st.end || d <= st.start || !free(st.start, d)) { st.start = d; st.end = null; }
      else st.end = d;
      draw(); st.onChange?.(st);
    }));
    box.querySelector('.cal-clear')?.addEventListener('click', () => { st.start = st.end = null; draw(); st.onChange?.(st); });
  }
  st.redraw = draw;
  draw();
  return st;
}

/* ---------- visitor: listing page ---------- */
async function calListing(l) {
  if (l.listing_type !== 'short_stay') return null;
  const card = document.getElementById('contactCard');
  const msgField = document.getElementById('r-msg')?.closest('.field');
  if (!card || !msgField) return null;
  const wrap = document.createElement('div');
  wrap.className = 'cal-wrap';
  const maxG = l.max_guests || 10;
  wrap.innerHTML = `<div class="field"><label>Vos dates de séjour *</label><div id="cal-box"><div class="cal-loading">Chargement du calendrier…</div></div></div>
    <div class="row"><div class="field"><label for="r-guests">Voyageurs</label><select id="r-guests">${Array.from({ length: maxG }, (_, i) => `<option value="${i + 1}" ${i === 1 && maxG > 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>
      <div class="field"><label>Estimation</label><div class="cal-total" id="cal-total">—</div></div></div>`;
  msgField.parentNode.insertBefore(wrap, msgField);
  // On a phone the calendar sits below the description: give a shortcut right under the price.
  const price = document.querySelector('.detail-grid .price');
  if (price && !document.getElementById('cal-jump')) price.insertAdjacentHTML('afterend',
    '<button type="button" class="btn btn-primary cal-jump" id="cal-jump">📅 Voir les disponibilités et réserver</button>');
  document.getElementById('cal-jump')?.addEventListener('click', () => document.getElementById('cal-box')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  card.querySelector('.hint').textContent = 'Choisissez vos dates : les nuits grisées sont déjà réservées. Nous confirmons avec le propriétaire, puis nous vous rappelons.';
  const { data, error } = await sb.rpc('listing_busy', { lid: l.id });
  const box = document.getElementById('cal-box');
  if (!box) return null;
  const total = st => {
    const el = document.getElementById('cal-total');
    if (!st.start || !st.end) { el.textContent = '—'; return; }
    const n = calNights(st.start, st.end);
    el.innerHTML = `<b>${money(n * l.price)}</b><span class="loc"> · ${n} nuit${n > 1 ? 's' : ''}</span>`;
  };
  const st = calMount(box, { busy: calBusySet(error ? [] : data), onChange: total });
  if (error) box.insertAdjacentHTML('beforeend', '<p class="hint">Le calendrier n\'a pas pu être chargé ; indiquez vos dates dans le message.</p>');
  window._calStay = { st, failed: !!error };
  return st;
}
/* values to add to the request (null = nothing to add, string = error message) */
function calRequestFields(l) {
  if (l.listing_type !== 'short_stay' || !window._calStay) return {};
  const { st, failed } = window._calStay;
  if (!st.start || !st.end) return failed ? {} : 'Choisissez votre date d\'arrivée et votre date de départ dans le calendrier.';
  return { check_in: st.start, check_out: st.end, guests: parseInt(val('r-guests'), 10) || null };
}
function calStayLine(r) {
  if (!r.check_in) return '';
  const n = calNights(r.check_in, r.check_out);
  return `<div class="stay-line">📅 Séjour du <b>${esc(calFmtLong(r.check_in))}</b> au <b>${esc(calFmtLong(r.check_out))}</b> · ${n} nuit${n > 1 ? 's' : ''}${r.guests ? ` · ${r.guests} voyageur${r.guests > 1 ? 's' : ''}` : ''}</div>`;
}

/* ---------- admin: block a request's dates in one click ---------- */
async function calBlockLead(leadId, listingId, checkIn, checkOut, name) {
  if (!confirm(`Bloquer les nuits du ${calFmtLong(checkIn)} au ${calFmtLong(checkOut)} ? Elles apparaîtront comme réservées pour les visiteurs.`)) return;
  const { error } = await sb.from('listing_blocks').insert({ listing_id: listingId, start_date: checkIn, end_date: checkOut, kind: 'reserve', note: 'Demande de ' + name, lead_id: leadId });
  if (error) return toast('Erreur : ' + error.message);
  toast('Dates bloquées dans le calendrier.');
  const b = document.getElementById('blk-' + leadId); if (b) { b.outerHTML = '<span class="pill active">✓ Dates bloquées</span>'; }
}

/* ---------- admin: calendar page of a listing  #/admin/calendrier/12 ---------- */
async function viewAdminCalendar(id) {
  if (!adminGuard()) return;
  view.innerHTML = '<div class="page">' + skeletons(1) + '</div>';
  const [{ data: l }, { data: blocks, error }] = await Promise.all([
    sb.from('listings').select('id,title,listing_type,price').eq('id', id).maybeSingle(),
    sb.from('listing_blocks').select('*').eq('listing_id', id).order('start_date')
  ]);
  if (!l) { view.innerHTML = '<div class="page"><div class="panel empty"><b>Annonce introuvable</b></div></div>'; return; }
  if (error) { view.innerHTML = `<div class="page"><div class="panel empty"><b>Calendrier indisponible</b>${esc(error.message)}<br>Exécutez d'abord supabase/calendrier.sql dans Supabase.</div></div>`; return; }
  const today = calISO(new Date());
  const upcoming = (blocks || []).filter(b => b.end_date > today), past = (blocks || []).filter(b => b.end_date <= today);
  view.innerHTML = `<div class="page" style="max-width:860px">
    <a class="crumb" href="#/admin?tab=listings">← Annonces</a>
    <h1>Calendrier</h1><p class="sub">${esc(l.title)} · Réf. ${l.id}${l.listing_type !== 'short_stay' ? ' · <b>Attention : le calendrier ne s\'affiche aux visiteurs que pour les séjours courts.</b>' : ''}</p>
    <div class="panel"><h2>Bloquer des nuits</h2>
      <p class="hint" style="margin-bottom:10px">Cliquez sur la date d'arrivée puis sur la date de départ. La nuit du départ reste libre pour le voyageur suivant.</p>
      <div id="acal"></div>
      <div class="row3" style="margin-top:12px"><div class="field"><label for="ab-kind">Motif</label><select id="ab-kind"><option value="reserve">Réservé (client confirmé, Airbnb…)</option><option value="indisponible">Indisponible (propriétaire, travaux…)</option></select></div>
        <div class="field" style="grid-column:span 2"><label for="ab-note">Note interne (invisible pour les visiteurs)</label><input id="ab-note" maxlength="300" placeholder="Ex : réservé sur Airbnb, M. Koné"></div></div>
      <button class="btn btn-primary" id="ab-save" disabled>Bloquer ces nuits</button></div>
    <div class="panel"><h2>Nuits bloquées à venir</h2>${upcoming.length ? upcoming.map(b => `<div class="gl-line"><div><b>${esc(calFmtLong(b.start_date))} → ${esc(calFmtLong(b.end_date))}</b> · ${calNights(b.start_date, b.end_date)} nuit${calNights(b.start_date, b.end_date) > 1 ? 's' : ''}
        <div class="loc">${b.kind === 'reserve' ? 'Réservé' : 'Indisponible'}${b.note ? ' · ' + esc(b.note) : ''}</div></div>
        <button class="btn btn-danger btn-sm" onclick="calDeleteBlock(${b.id},${id})">Libérer</button></div>`).join('') : '<p class="loc">Aucune nuit bloquée : tout le calendrier est ouvert.</p>'}
      ${past.length ? `<details class="gl-past"><summary>Séjours passés (${past.length})</summary>${past.map(b => `<div class="loc">${esc(calFmtLong(b.start_date))} → ${esc(calFmtLong(b.end_date))}${b.note ? ' · ' + esc(b.note) : ''}</div>`).join('')}</details>` : ''}</div></div>`;
  const saveBtn = document.getElementById('ab-save');
  const st = calMount(document.getElementById('acal'), { busy: calBusySet(blocks), hint: 'Choisissez le premier jour', onChange: s => { saveBtn.disabled = !(s.start && s.end); } });
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    const { error: e } = await sb.from('listing_blocks').insert({ listing_id: id, start_date: st.start, end_date: st.end, kind: val('ab-kind'), note: val('ab-note') });
    if (e) { saveBtn.disabled = false; return toast('Erreur : ' + e.message); }
    toast('Nuits bloquées.'); viewAdminCalendar(id);
  });
}
async function calDeleteBlock(bid, lid) {
  if (!confirm('Libérer ces nuits ? Elles redeviennent disponibles pour les visiteurs.')) return;
  const { error } = await sb.from('listing_blocks').delete().eq('id', bid);
  if (error) return toast('Erreur : ' + error.message);
  toast('Nuits libérées.'); viewAdminCalendar(lid);
}
