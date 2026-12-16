/**
 * 💸 Zu bezahlen – eigene Rechnungen (Eingangsrechnungen) in der Buchungsübersicht
 *
 * Quelle: Google-Tabelle "Rechnungsliste – bezahlt / offen" (gehört eisfavorit@gmail.com).
 * Die tägliche Rechnungs-Prüfung trägt dort neue Rechnungen ein.
 *
 * - Anzeige: Firestore-Sammlung "zuBezahlen" (auf allen Geräten sofort sichtbar),
 *   zusätzlich lokaler Zwischenspeicher, falls Firestore gerade nicht erreichbar ist.
 * - "🔄 Aktualisieren": liest die Google-Tabelle (Google-Anmeldung mit eisfavorit@gmail.com)
 *   und übernimmt neue Rechnungen nach Firestore.
 * - "✓ Bezahlt": setzt den Status in Firestore UND in der Google-Tabelle auf "bezahlt",
 *   damit die tägliche Prüfung die Rechnung nie wieder zum Bezahlen vorlegt.
 * - QR-Code (GiroCode) zum Bezahlen mit der Sparkassen-App, am Handy direkt
 *   über "An Sparkassen-App teilen".
 */
(function () {
    'use strict';

    const SHEET_ID = '1yqNm622v4aohmU3MdRKiwPF_TQfHly695z0DfdclLtI';
    const SHEET_TAB = 'Rechnungen';
    const SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/edit';
    const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
    const COLL = 'zuBezahlen';
    const CACHE_KEY = 'eisfavorite_zuBezahlen_cache';
    const QR_LIB = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';

    let db = null;
    let items = [];
    let token = null;
    let tokenExpires = 0;
    let tokenClient = null;
    let tokenWaiters = [];
    let showPaid = false;
    let sectionOpen = false;
    let lastSync = null;

    // ---------- Hilfsfunktionen ----------
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function parseDate(str) {
        if (!str) return null;
        const m = String(str).trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
        if (!m) return null;
        return new Date(+m[3], +m[2] - 1, +m[1]);
    }
    function todayStr() {
        const d = new Date();
        return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear();
    }
    function parseAmount(v) {
        if (typeof v === 'number') return v;
        const s = String(v || '').replace(/[^\d,.-]/g, '');
        if (!s) return 0;
        // "1.234,56" oder "267,75" oder "267.75"
        if (s.indexOf(',') >= 0) return parseFloat(s.replace(/\./g, '').replace(',', '.')) || 0;
        return parseFloat(s) || 0;
    }
    function money(n) {
        return (Number(n) || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
    }
    function daysUntil(dueStr) {
        const due = parseDate(dueStr);
        if (!due) return null;
        const t = new Date(); t.setHours(0, 0, 0, 0);
        return Math.round((due - t) / 86400000);
    }
    function keyOf(it) {
        const base = it.nr ? (it.steller + '_' + it.nr) : (it.steller + '_' + it.betrag + '_' + it.rdatum);
        return String(base).toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 140) || ('rechnung-' + Date.now());
    }
    function isOpen(it) { return (it.status || 'offen') === 'offen'; }

    function saveCache() {
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ items, lastSync })); } catch (e) {}
    }
    function loadCache() {
        try {
            const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
            if (c && Array.isArray(c.items)) { items = c.items; lastSync = c.lastSync || null; }
        } catch (e) {}
    }

    // ---------- Google-Anmeldung für die Tabelle ----------
    function getToken() {
        return new Promise((resolve, reject) => {
            if (token && Date.now() < tokenExpires - 60000) return resolve(token);
            if (typeof GMAIL_OAUTH_CLIENT_ID === 'undefined') return reject(new Error('Google-Anmeldung nicht verfügbar (js/gmail-api.js fehlt).'));
            if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) return reject(new Error('Google-Anmeldedienst nicht geladen. Bitte Seite neu laden.'));
            tokenWaiters.push({ resolve, reject });
            if (!tokenClient) {
                tokenClient = google.accounts.oauth2.initTokenClient({
                    client_id: GMAIL_OAUTH_CLIENT_ID,
                    scope: SCOPE,
                    login_hint: 'eisfavorit@gmail.com',
                    callback: function (resp) {
                        const w = tokenWaiters; tokenWaiters = [];
                        if (resp.error) { w.forEach(x => x.reject(new Error('Google-Anmeldung fehlgeschlagen: ' + resp.error))); return; }
                        token = resp.access_token;
                        tokenExpires = Date.now() + (Number(resp.expires_in) || 3000) * 1000;
                        w.forEach(x => x.resolve(token));
                    },
                    error_callback: function (err) {
                        const w = tokenWaiters; tokenWaiters = [];
                        w.forEach(x => x.reject(new Error('Google-Anmeldung abgebrochen' + (err && err.type ? ' (' + err.type + ')' : ''))));
                    }
                });
            }
            tokenClient.requestAccessToken({ prompt: '' });
        });
    }

    async function sheetsFetch(url, opts) {
        const t = await getToken();
        const res = await fetch(url, Object.assign({}, opts || {}, {
            headers: Object.assign({ 'Authorization': 'Bearer ' + t, 'Content-Type': 'application/json' }, (opts && opts.headers) || {})
        }));
        if (res.status === 401) { token = null; throw new Error('Google-Anmeldung abgelaufen – bitte nochmal klicken.'); }
        if (!res.ok) {
            const txt = await res.text();
            if (res.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(txt)) {
                const m = txt.match(/https:\/\/console\.developers\.google\.com\/apis\/api\/sheets\.googleapis\.com\/overview\?project=\d+/);
                const err = new Error('SHEETS_API_DISABLED');
                err.link = m ? m[0] : 'https://console.cloud.google.com/apis/library/sheets.googleapis.com';
                throw err;
            }
            throw new Error('Google-Tabelle: Fehler ' + res.status + ' ' + txt.slice(0, 200));
        }
        return res.json();
    }

    async function readSheet() {
        const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + SHEET_ID + '/values/' + encodeURIComponent(SHEET_TAB + '!A1:P1000');
        const data = await sheetsFetch(url);
        const rows = data.values || [];
        const out = [];
        for (let i = 1; i < rows.length; i++) {
            const r = rows[i];
            if (!r || !r[2]) continue;
            const it = {
                eingang: r[0] || '', postfach: r[1] || '', steller: r[2] || '', nr: r[3] || '',
                rdatum: r[4] || '', fuer: r[5] || '', betrag: parseAmount(r[6]), iban: (r[7] || '').replace(/\s+/g, ''),
                faellig: r[8] || '', status: (r[9] || 'offen').trim(), bezahltAm: r[10] || '',
                aufbewahren: r[11] || '', hinweis: r[12] || '', bic: r[13] || '', empfaenger: r[14] || '',
                zweck: r[15] || '', sheetRow: i + 1
            };
            it.id = keyOf(it);
            out.push(it);
        }
        return out;
    }

    async function writeSheetPaid(it) {
        // Zeile frisch suchen (falls sich die Tabelle verändert hat)
        const fresh = await readSheet();
        const row = fresh.find(x => x.id === it.id);
        if (!row) throw new Error('Rechnung in der Google-Tabelle nicht gefunden.');
        const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + SHEET_ID + '/values/' +
            encodeURIComponent(SHEET_TAB + '!J' + row.sheetRow + ':K' + row.sheetRow) + '?valueInputOption=RAW';
        await sheetsFetch(url, { method: 'PUT', body: JSON.stringify({ values: [[it.status, it.bezahltAm || '']] }) });
    }

    // ---------- Firestore ----------
    function startFirestore() {
        const tryInit = () => {
            if (typeof firebase === 'undefined' || !firebase.apps || !firebase.apps.length || !firebase.firestore) {
                return setTimeout(tryInit, 800);
            }
            const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
            const go = () => {
                try {
                    db = firebase.firestore();
                    db.collection(COLL).onSnapshot(snap => {
                        const list = [];
                        snap.forEach(doc => list.push(Object.assign({}, doc.data(), { id: doc.id })));
                        items = list;
                        saveCache();
                        render();
                    }, err => {
                        console.warn('zuBezahlen: Firestore nicht lesbar – nutze Zwischenspeicher.', err && err.message);
                        db = null;
                    });
                } catch (e) { console.warn('zuBezahlen: Firestore-Fehler', e); db = null; }
            };
            if (!isLocal && firebase.auth) {
                firebase.auth().onAuthStateChanged(u => { if (u) go(); });
            } else {
                go();
            }
        };
        tryInit();
    }

    async function saveItems(list) {
        if (!db) return;
        const batch = db.batch();
        list.forEach(it => {
            const clean = Object.assign({}, it);
            delete clean.sheetRow;
            Object.keys(clean).forEach(k => clean[k] === undefined && delete clean[k]);
            clean.lastModifiedMs = Date.now();
            batch.set(db.collection(COLL).doc(it.id), clean, { merge: true });
        });
        await batch.commit();
    }

    // ---------- Aktionen ----------
    async function refresh(btn) {
        setBusy(btn, '⏳ Lade...');
        try {
            const sheet = await readSheet();
            const byId = new Map(items.map(x => [x.id, x]));
            const toFirestore = [];
            const toSheetPaid = [];
            sheet.forEach(s => {
                const cur = byId.get(s.id);
                if (!cur) { toFirestore.push(s); return; }
                // In der App als bezahlt markiert, in der Tabelle noch offen -> Tabelle nachziehen
                if (cur.status === 'bezahlt' && s.status !== 'bezahlt') { toSheetPaid.push(cur); return; }
                // Tabelle hat neueren Stand (z. B. dort auf bezahlt gesetzt) -> übernehmen
                const merged = Object.assign({}, cur, s, { status: s.status || cur.status, bezahltAm: s.bezahltAm || cur.bezahltAm || '' });
                if (JSON.stringify(stripMeta(merged)) !== JSON.stringify(stripMeta(cur))) toFirestore.push(merged);
            });
            for (const it of toSheetPaid) { try { await writeSheetPaid(it); } catch (e) { console.warn(e); } }
            if (db) {
                await saveItems(toFirestore);
            } else {
                const m = new Map(items.map(x => [x.id, x]));
                toFirestore.forEach(x => m.set(x.id, Object.assign({}, m.get(x.id) || {}, x)));
                items = Array.from(m.values());
            }
            lastSync = new Date().toLocaleString('de-DE');
            saveCache();
            render();
        } catch (e) {
            showError(e);
        } finally {
            setBusy(btn, null);
        }
    }
    function stripMeta(o) { const c = Object.assign({}, o); delete c.lastModifiedMs; delete c.sheetRow; delete c.id; return c; }

    async function markPaid(id, btn) {
        const it = items.find(x => x.id === id);
        if (!it) return;
        if (!confirm('Rechnung als BEZAHLT markieren?\n\n' + it.steller + ' – Nr. ' + (it.nr || '-') + '\n' + money(it.betrag) +
            '\n\nNur bestätigen, wenn die Überweisung wirklich raus ist.')) return;
        setBusy(btn, '⏳');
        const upd = Object.assign({}, it, { status: 'bezahlt', bezahltAm: todayStr() });
        try {
            if (db) await saveItems([upd]); else { Object.assign(it, upd); saveCache(); render(); }
        } catch (e) { setBusy(btn, null); return showError(e); }
        try {
            await writeSheetPaid(upd);
        } catch (e) {
            if (e.message === 'SHEETS_API_DISABLED') showError(e);
            else alert('✓ In der App als bezahlt gespeichert.\n\nDie Google-Tabelle konnte gerade nicht aktualisiert werden (' + e.message +
                ').\nSie wird beim nächsten „🔄 Aktualisieren“ automatisch nachgezogen.');
        }
        setBusy(btn, null);
    }

    async function markOpen(id) {
        const it = items.find(x => x.id === id);
        if (!it || !confirm('Rechnung wieder auf OFFEN setzen?')) return;
        const upd = Object.assign({}, it, { status: 'offen', bezahltAm: '' });
        if (db) await saveItems([upd]); else { Object.assign(it, upd); saveCache(); render(); }
        try { await writeSheetPaid(upd); } catch (e) { console.warn(e); }
    }

    function setBusy(btn, text) {
        if (!btn) return;
        if (text) { btn.dataset.orig = btn.dataset.orig || btn.innerHTML; btn.innerHTML = text; btn.disabled = true; }
        else { if (btn.dataset.orig) btn.innerHTML = btn.dataset.orig; btn.disabled = false; }
    }
    function showError(e) {
        if (e && e.message === 'SHEETS_API_DISABLED') {
            if (confirm('Die Verbindung zur Google-Tabelle ist noch nicht freigeschaltet.\n\n' +
                'Einmalig nötig: In Google Cloud die „Google Sheets API“ aktivieren (1 Klick auf „Aktivieren“).\n\nJetzt die Seite dafür öffnen?')) {
                window.open(e.link, '_blank');
            }
            return;
        }
        const msg = e && e.message ? e.message : String(e);
        if (/popup_failed_to_open|popup_closed/.test(msg)) {
            setHint('Google-Anmeldefenster wurde nicht geöffnet. Bitte oben auf „🔄 Aktualisieren“ tippen' +
                (/popup_failed_to_open/.test(msg) ? ' (und Pop-ups für diese Seite erlauben, falls der Browser fragt).' : '.'));
            return;
        }
        alert('❌ ' + msg);
    }
    function setHint(text) {
        const foot = document.getElementById('zbFoot');
        if (foot) { foot.textContent = '⚠️ ' + text; foot.style.color = '#b26a00'; }
    }

    // ---------- QR-Code (GiroCode) ----------
    function loadQrLib() {
        return new Promise((resolve, reject) => {
            if (typeof qrcode !== 'undefined') return resolve();
            const s = document.createElement('script');
            s.src = QR_LIB; s.onload = () => resolve(); s.onerror = () => reject(new Error('QR-Bibliothek konnte nicht geladen werden.'));
            document.head.appendChild(s);
        });
    }
    function epcPayload(it) {
        return ['BCD', '002', '1', 'SCT', it.bic || '', (it.empfaenger || it.steller || '').slice(0, 70),
            (it.iban || '').replace(/\s+/g, ''), 'EUR' + (Number(it.betrag) || 0).toFixed(2), '', '',
            (it.zweck || ('Rechnung ' + (it.nr || ''))).slice(0, 140), ''].join('\n');
    }
    function makeQrCanvas(it) {
        const q = qrcode(0, 'M');
        q.addData(unescape(encodeURIComponent(epcPayload(it))), 'Byte'); // UTF-8
        q.make();
        const n = q.getModuleCount(), cell = Math.floor(720 / (n + 8)), qs = cell * (n + 8);
        const W = 800, H = qs + 380;
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
        g.fillStyle = '#111'; g.font = 'bold 30px Arial'; g.fillText((it.steller || '').slice(0, 40), 40, 50);
        g.fillStyle = '#b31414'; g.font = 'bold 30px Arial'; g.fillText('Bezahlen bis: ' + (it.faellig || '-'), 40, 92);
        const ox = Math.round((W - qs) / 2), oy = 115;
        g.fillStyle = '#000';
        for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) {
            if (q.isDark(r, col)) g.fillRect(ox + (col + 4) * cell, oy + (r + 4) * cell, cell, cell);
        }
        let y = oy + qs + 40; g.font = '24px Arial'; g.fillStyle = '#111';
        [['Betrag', money(it.betrag)], ['Empfänger', it.empfaenger || it.steller], ['IBAN', it.iban], ['Zweck', it.zweck]].forEach(([k, v]) => {
            g.fillStyle = '#666'; g.fillText(k + ':', 40, y); g.fillStyle = '#111'; g.fillText(String(v || '').slice(0, 48), 190, y); y += 40;
        });
        g.fillStyle = '#666'; g.font = '20px Arial'; g.fillText('Sparkassen-App: Bild teilen → Sparkasse  oder  Überweisung → Foto/QR-Code', 40, H - 30);
        return c;
    }

    async function openPay(id) {
        const it = items.find(x => x.id === id);
        if (!it) return;
        try { await loadQrLib(); } catch (e) { return showError(e); }
        const canvas = makeQrCanvas(it);
        const dataUrl = canvas.toDataURL('image/png');
        const fname = 'QR ' + (it.nr || '') + ' ' + (it.steller || '').replace(/[^\wäöüÄÖÜß -]/g, '').slice(0, 30) + '.png';
        const ov = document.createElement('div');
        ov.id = 'zbModal';
        ov.innerHTML =
            '<div class="zb-modal-box">' +
            '<button class="zb-x" title="Schließen">✕</button>' +
            '<h2>' + esc(it.steller) + ' – Nr. ' + esc(it.nr || '-') + '</h2>' +
            '<div class="zb-due-big">Bezahlen bis: ' + esc(it.faellig || '-') + ' · ' + esc(money(it.betrag)) + '</div>' +
            '<img class="zb-qr" alt="GiroCode" src="' + dataUrl + '">' +
            '<div class="zb-actions">' +
            '<button class="zb-btn zb-share">📲 An Sparkassen-App teilen</button>' +
            '<a class="zb-btn zb-dl" download="' + esc(fname) + '" href="' + dataUrl + '">💾 Bild speichern</a>' +
            '</div>' +
            '<p class="zb-hint"><b>Handy:</b> „An Sparkassen-App teilen“ → <b>Sparkasse</b> wählen – die Überweisung ist dann fertig ausgefüllt.<br>' +
            '<b>Am PC:</b> QR-Code mit der Sparkassen-App scannen (Überweisung → Foto/QR-Code) oder unten die Felder kopieren.</p>' +
            '<table class="zb-fields">' +
            [['Empfänger', it.empfaenger || it.steller], ['IBAN', it.iban], ['BIC', it.bic], ['Betrag', (Number(it.betrag) || 0).toFixed(2).replace('.', ',')], ['Verwendungszweck', it.zweck]]
                .map(([k, v]) => '<tr><td>' + k + '</td><td><b>' + esc(v || '-') + '</b></td><td>' + (v ? '<button class="zb-copy" data-v="' + esc(v) + '">Kopieren</button>' : '') + '</td></tr>').join('') +
            '<tr><td>Aufbewahren bis</td><td>' + esc(it.aufbewahren || '-') + '</td><td></td></tr>' +
            '</table>' +
            (it.hinweis ? '<p class="zb-note">Hinweis: ' + esc(it.hinweis) + '</p>' : '') +
            '<p class="zb-hint">Vor dem Absenden in der App Betrag und Empfänger mit der Rechnung vergleichen.</p>' +
            '</div>';
        document.body.appendChild(ov);
        const close = () => ov.remove();
        ov.addEventListener('click', e => { if (e.target === ov) close(); });
        ov.querySelector('.zb-x').onclick = close;
        ov.querySelectorAll('.zb-copy').forEach(b => b.onclick = () => {
            const v = b.getAttribute('data-v');
            const done = () => { b.textContent = 'Kopiert ✓'; b.classList.add('ok'); setTimeout(() => { b.textContent = 'Kopieren'; b.classList.remove('ok'); }, 1500); };
            if (navigator.clipboard) navigator.clipboard.writeText(v).then(done, () => prompt('Zum Kopieren:', v)); else prompt('Zum Kopieren:', v);
        });
        const shareBtn = ov.querySelector('.zb-share');
        shareBtn.onclick = () => {
            canvas.toBlob(async blob => {
                const file = new File([blob], fname, { type: 'image/png' });
                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    try { await navigator.share({ files: [file], title: 'Überweisung ' + (it.steller || '') }); } catch (e) { /* abgebrochen */ }
                } else {
                    alert('Teilen geht nur am Handy.\n\nAm PC: QR-Code mit der Sparkassen-App vom Bildschirm scannen oder „Bild speichern“.');
                }
            }, 'image/png');
        };
    }

    // ---------- Oberfläche ----------
    function injectStyles() {
        const css = `
        #zbCard{flex:1;min-width:280px;border-radius:12px;padding:25px;box-shadow:0 4px 15px rgba(0,0,0,.1);cursor:pointer;transition:transform .3s;color:#333}
        #zbCard:hover{transform:translateY(-2px)}
        #zbCard.zb-open{background:linear-gradient(135deg,#ff9a9e 0%,#f6416c 100%)}
        #zbCard.zb-overdue{background:linear-gradient(135deg,#f6416c 0%,#c0392b 100%);color:#fff}
        #zbCard.zb-ok{background:linear-gradient(135deg,#a8e063 0%,#56ab2f 100%)}
        #zbCard .zb-icon{font-size:2.5em;margin-bottom:10px}
        #zbCard .zb-label{font-size:.9em;margin-bottom:5px;font-weight:500;opacity:.85}
        #zbCard .zb-count{font-size:2.2em;font-weight:bold}
        #zbCard .zb-sub{font-size:.85rem;margin-top:5px;opacity:.95}
        #zbSection{display:none;margin-bottom:20px;background:#fff;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.1);overflow:hidden}
        #zbSection.show{display:block}
        #zbSection .zb-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:18px 20px;border-bottom:3px solid #f6416c}
        #zbSection .zb-head h2{margin:0;font-size:1.5em;color:#333}
        .zb-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
        .zb-btn{border:none;border-radius:8px;padding:9px 14px;font-weight:600;cursor:pointer;background:#667eea;color:#fff;text-decoration:none;display:inline-block;font-size:.95em}
        .zb-btn.sec{background:#eee;color:#333}
        .zb-btn.paid{background:#28a745}
        .zb-btn.pay{background:linear-gradient(135deg,#f6416c,#c0392b)}
        .zb-btn:disabled{opacity:.6;cursor:wait}
        .zb-list{padding:10px 20px 20px}
        .zb-item{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding:14px 0;border-bottom:1px solid #eee}
        .zb-item:last-child{border-bottom:none}
        .zb-item.is-paid{opacity:.6}
        .zb-title{font-weight:700;font-size:1.05em;color:#222}
        .zb-meta{font-size:.88em;color:#666;margin-top:3px}
        .zb-amt{font-size:1.35em;font-weight:800;color:#222;min-width:120px;text-align:right}
        .zb-badge{display:inline-block;padding:3px 9px;border-radius:12px;font-size:.8em;font-weight:700;margin-left:6px;background:#eee;color:#444}
        .zb-badge.red{background:#c0392b;color:#fff}.zb-badge.orange{background:#f39c12;color:#fff}.zb-badge.green{background:#28a745;color:#fff}
        .zb-right{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
        .zb-empty{padding:25px;text-align:center;color:#28a745;font-weight:700}
        .zb-foot{padding:0 20px 15px;font-size:.8em;color:#888}
        #zbModal{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:20px 10px}
        .zb-modal-box{background:#fff;color:#222;border-radius:14px;max-width:560px;width:100%;padding:22px;position:relative;box-shadow:0 10px 40px rgba(0,0,0,.3)}
        .zb-modal-box h2{margin:0 30px 6px 0;font-size:1.3em;color:#222}
        .zb-due-big{color:#b31414;font-weight:800;font-size:1.1em;margin-bottom:10px}
        .zb-qr{width:100%;max-width:420px;display:block;margin:0 auto 12px;border:1px solid #ddd;border-radius:8px}
        .zb-actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-bottom:10px}
        .zb-x{position:absolute;top:12px;right:12px;border:none;background:#eee;border-radius:50%;width:34px;height:34px;font-size:1.1em;cursor:pointer}
        .zb-hint{font-size:.88em;color:#555;line-height:1.5}
        .zb-note{font-size:.9em;color:#b36b00;font-weight:600}
        .zb-fields{width:100%;border-collapse:collapse;font-size:.95em;margin:8px 0}
        .zb-fields td{padding:7px 6px;border-bottom:1px solid #eee;word-break:break-all;color:#222}
        .zb-fields td:first-child{color:#666;white-space:nowrap;word-break:normal}
        .zb-copy{padding:5px 10px;border:1px solid #c0392b;background:#fff;color:#c0392b;border-radius:6px;cursor:pointer;font-size:.85em;white-space:nowrap}
        .zb-copy.ok{background:#28a745;color:#fff;border-color:#28a745}
        body.dark-mode #zbSection{background:#2d2d2d}
        body.dark-mode #zbSection .zb-head h2,body.dark-mode .zb-title,body.dark-mode .zb-amt{color:#eee}
        body.dark-mode .zb-item{border-color:#444}
        body.dark-mode .zb-meta{color:#aaa}
        body.dark-mode .zb-btn.sec{background:#444;color:#eee}
        @media(max-width:600px){.zb-amt{text-align:left;min-width:0}.zb-right{width:100%;justify-content:space-between}}
        `;
        const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    }

    function injectUi() {
        const anchor = document.getElementById('newRequestsCard');
        const row = anchor ? anchor.parentElement : null;
        const card = document.createElement('div');
        card.id = 'zbCard';
        card.className = 'zb-ok';
        card.title = 'Rechnungen, die du bezahlen musst';
        card.onclick = toggleSection;
        if (row) row.insertBefore(card, row.firstChild);

        const sec = document.createElement('div');
        sec.id = 'zbSection';
        sec.innerHTML =
            '<div class="zb-head"><h2>💸 Zu bezahlen</h2><div class="zb-tools">' +
            '<button class="zb-btn" id="zbRefresh">🔄 Aktualisieren</button>' +
            '<label style="font-size:.9em;cursor:pointer"><input type="checkbox" id="zbShowPaid"> bezahlte zeigen</label>' +
            '<a class="zb-btn sec" href="' + SHEET_URL + '" target="_blank" rel="noopener">📄 Rechnungsliste</a>' +
            '</div></div><div class="zb-list" id="zbList"></div><div class="zb-foot" id="zbFoot"></div>';
        const before = document.getElementById('newRequestsSection');
        if (before && before.parentElement) before.parentElement.insertBefore(sec, before);
        else if (row && row.parentElement) row.parentElement.insertBefore(sec, row.nextSibling);
        else document.body.appendChild(sec);

        sec.querySelector('#zbRefresh').onclick = e => refresh(e.currentTarget);
        sec.querySelector('#zbShowPaid').onchange = e => { showPaid = e.target.checked; render(); };
        sec.addEventListener('click', e => {
            const b = e.target.closest('button[data-act]');
            if (!b) return;
            const id = b.getAttribute('data-id');
            const act = b.getAttribute('data-act');
            if (act === 'pay') openPay(id);
            if (act === 'paid') markPaid(id, b);
            if (act === 'reopen') markOpen(id);
        });
    }

    function toggleSection() {
        sectionOpen = !sectionOpen;
        const sec = document.getElementById('zbSection');
        if (sec) sec.classList.toggle('show', sectionOpen);
        if (sectionOpen) {
            scrollToSection(true);
            // Beim Öffnen automatisch neue Rechnungen aus der Tabelle holen -
            // aber nur, wenn das ohne Google-Fenster geht (schon angemeldet) oder
            // der Nutzer gerade selbst geklickt hat. Sonst blockiert der Browser
            // das Anmelde-Fenster (popup_failed_to_open).
            const hasToken = token && Date.now() < tokenExpires - 60000;
            const userClicked = !navigator.userActivation || navigator.userActivation.isActive;
            if (hasToken || userClicked) refresh(document.getElementById('zbRefresh'));
            else setHint('Zum Laden neuer Rechnungen oben auf „🔄 Aktualisieren“ tippen.');
        }
    }

    // Zum Bereich "Zu bezahlen" runterscrollen (offene Menüs/Fenster vorher schließen,
    // damit am Handy kein schwarzes/leeres Bild stehen bleibt)
    function scrollToSection(smooth) {
        const sec = document.getElementById('zbSection');
        if (!sec || !sec.classList.contains('show')) return;
        document.querySelectorAll('#zbModal').forEach(m => m.remove());
        document.getElementById('burgerDropdown')?.classList.remove('active');
        document.body.style.overflow = '';
        document.documentElement.style.overflow = '';
        const top = sec.getBoundingClientRect().top + window.pageYOffset - 10;
        try { window.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' }); }
        catch (e) { window.scrollTo(0, Math.max(0, top)); }
    }

    function dueBadge(it) {
        if (it.status === 'bezahlt') return '<span class="zb-badge green">✓ bezahlt' + (it.bezahltAm ? ' am ' + esc(it.bezahltAm) : '') + '</span>';
        if (it.status === 'wird abgebucht') return '<span class="zb-badge">wird abgebucht</span>';
        if (it.status && it.status !== 'offen') return '<span class="zb-badge">' + esc(it.status) + '</span>';
        const d = daysUntil(it.faellig);
        if (d === null) return '<span class="zb-badge">kein Datum</span>';
        if (d < 0) return '<span class="zb-badge red">ÜBERFÄLLIG seit ' + (-d) + ' Tag' + (d === -1 ? '' : 'en') + '</span>';
        if (d === 0) return '<span class="zb-badge red">heute fällig</span>';
        if (d <= 3) return '<span class="zb-badge orange">in ' + d + ' Tag' + (d === 1 ? '' : 'en') + '</span>';
        return '<span class="zb-badge">in ' + d + ' Tagen</span>';
    }

    function render() {
        const open = items.filter(isOpen).sort((a, b) => (parseDate(a.faellig) || 8.64e15) - (parseDate(b.faellig) || 8.64e15));
        const sum = open.reduce((s, x) => s + (Number(x.betrag) || 0), 0);
        const overdue = open.filter(x => { const d = daysUntil(x.faellig); return d !== null && d <= 0; });

        const card = document.getElementById('zbCard');
        if (card) {
            card.className = open.length === 0 ? 'zb-ok' : (overdue.length ? 'zb-overdue' : 'zb-open');
            const next = open[0];
            card.innerHTML =
                '<div class="zb-icon">' + (open.length ? '💸' : '✅') + '</div>' +
                '<div class="zb-label">Zu bezahlen</div>' +
                '<div class="zb-count">' + (open.length ? esc(money(sum)) : 'Alles bezahlt') + '</div>' +
                '<div class="zb-sub">' + (open.length
                    ? open.length + ' Rechnung' + (open.length === 1 ? '' : 'en') + (overdue.length ? ' · ⚠️ ' + overdue.length + ' überfällig' : '') +
                      (next && next.faellig ? ' · nächste bis ' + esc(next.faellig) : '')
                    : 'Klicken zum Anzeigen') + '</div>';
        }

        const list = document.getElementById('zbList');
        if (!list) return;
        const shown = showPaid
            ? items.slice().sort((a, b) => (isOpen(b) - isOpen(a)) || ((parseDate(a.faellig) || 0) - (parseDate(b.faellig) || 0)))
            : open;
        if (!shown.length) {
            list.innerHTML = '<div class="zb-empty">✅ Keine offenen Rechnungen.</div>';
        } else {
            list.innerHTML = shown.map(it => {
                const o = isOpen(it);
                const canPay = o && it.iban;
                return '<div class="zb-item' + (it.status === 'bezahlt' ? ' is-paid' : '') + '">' +
                    '<div><div class="zb-title">' + esc(it.steller) + ' – Nr. ' + esc(it.nr || '-') + (it.fuer ? ' <span style="font-weight:400;color:#888">(' + esc(it.fuer) + ')</span>' : '') + dueBadge(it) + '</div>' +
                    '<div class="zb-meta">Bezahlen bis ' + esc(it.faellig || '-') + ' · Rechnung vom ' + esc(it.rdatum || '-') + ' · aufbewahren bis ' + esc(it.aufbewahren || '-') +
                    (it.hinweis ? ' · ' + esc(it.hinweis) : '') + '</div></div>' +
                    '<div class="zb-right"><div class="zb-amt">' + esc(money(it.betrag)) + '</div>' +
                    (canPay ? '<button class="zb-btn pay" data-act="pay" data-id="' + esc(it.id) + '">📱 Überweisen</button>' : '') +
                    (o ? '<button class="zb-btn paid" data-act="paid" data-id="' + esc(it.id) + '">✓ Bezahlt</button>' : '') +
                    (it.status === 'bezahlt' ? '<button class="zb-btn sec" data-act="reopen" data-id="' + esc(it.id) + '">↩ wieder offen</button>' : '') +
                    '</div></div>';
            }).join('');
        }
        const foot = document.getElementById('zbFoot');
        if (foot) foot.style.color = '';
        if (foot) foot.textContent = (lastSync ? 'Zuletzt mit der Rechnungsliste abgeglichen: ' + lastSync + '. ' : '') +
            'Neue Rechnungen trägt die tägliche Prüfung (7:12 Uhr) in die Rechnungsliste ein.';
    }

    function init() {
        injectStyles();
        injectUi();
        loadCache();
        render();
        startFirestore();
        window.ZuBezahlen = { refresh: () => refresh(document.getElementById('zbRefresh')), open: () => { if (!sectionOpen) toggleSection(); else scrollToSection(true); } };
        // Vom Dashboard aus (?zuBezahlen=1): Bereich direkt öffnen
        try {
            if (new URLSearchParams(location.search).get('zuBezahlen')) {
                setTimeout(() => window.ZuBezahlen.open(), 400);
                [1200, 2500, 4000].forEach(t => setTimeout(() => scrollToSection(false), t));
            }
        } catch (e) {}
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
