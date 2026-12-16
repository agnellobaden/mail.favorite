// Liest aus dem Text einer Terminanfrage (Brief, E-Mail, WhatsApp-Screenshot,
// Notiz - per Texterkennung erkannt) die Angaben für das Buchungsformular in
// buchungen-uebersicht.html heraus. Läuft komplett im Browser, keine API.
//
//   parseBookingText(text, { today: new Date(), flavorNames: ['Vanille', ...] })
//
// Liefert immer alle Felder (leerer String = nicht gefunden) plus "unclear"
// mit Hinweisen, was geprüft werden sollte. Tests: email-import-service/
// test-termin-parser.js
(function (root) {
    'use strict';

    const MONTHS = {
        jan: 1, januar: 1, feb: 2, februar: 2, 'mär': 3, 'märz': 3, maerz: 3, mrz: 3, marz: 3, apr: 4, april: 4,
        mai: 5, jun: 6, juni: 6, jul: 7, juli: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
        okt: 10, oktober: 10, nov: 11, november: 11, dez: 12, dezember: 12
    };
    const MONTH_RE = '(Januar|Jan|Februar|Feb|März|Maerz|Marz|Mär|Mrz|April|Apr|Mai|Juni|Jun|Juli|Jul|August|Aug|September|Sept|Sep|Oktober|Okt|November|Nov|Dezember|Dez)';
    const WEEKDAYS = { sonntag: 0, so: 0, montag: 1, mo: 1, dienstag: 2, di: 2, mittwoch: 3, mi: 3, donnerstag: 4, do: 4, freitag: 5, fr: 5, samstag: 6, sa: 6, sonnabend: 6 };
    const NUMBER_WORDS = { ein: 1, eine: 1, einer: 1, eins: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, fuenf: 5 };
    const OCCASIONS = ['Kindergeburtstag', 'Hochzeit', 'Geburtstag', 'Firmenfeier', 'Firmenfest', 'Firmenjubiläum', 'Sommerfest', 'Betriebsfest',
        'Mitarbeiterfest', 'Jubiläum', 'Taufe', 'Kommunion', 'Konfirmation', 'Schulfest', 'Kinderfest', 'Vereinsfest',
        'Straßenfest', 'Hoffest', 'Tag der offenen Tür', 'Weihnachtsfeier', 'Abschlussfeier', 'Einweihung', 'Messe',
        'Polterabend', 'Gartenfest', 'Grillfest', 'Abiball', 'Einschulung', 'Kita-Fest', 'Kitafest', 'Gemeindefest', 'Dorffest'];
    const LOCATION_WORDS = ['Garten', 'Halle', 'Turnhalle', 'Festhalle', 'Stadthalle', 'Vereinsheim', 'Firmengelände', 'Firmenparkplatz',
        'Parkplatz', 'Schulhof', 'Innenhof', 'Hof', 'Festzelt', 'Zelt', 'Biergarten', 'Terrasse', 'Sportplatz', 'Sportgelände',
        'Clubhaus', 'Gemeindehaus', 'Gemeindesaal', 'Kirchplatz', 'Marktplatz', 'Kantine', 'Werkhalle', 'Kita', 'Kindergarten', 'Schule'];
    const LEGAL = '(?:GmbH\\s*&\\s*Co\\.?\\s*KG|GmbH|gGmbH|AG|KG|UG(?:\\s*\\(haftungsbeschränkt\\))?|OHG|GbR|e\\.\\s?K\\.|e\\.\\s?V\\.|eV)';
    // Endungen ohne i-Flag: nur der erste Buchstabe darf groß oder klein sein
    const STREET_SUFFIX = '(?:' + ['stra(?:ß|ss|b|fi|8)e', 'str\\.?', 'weg', 'gasse', 'platz', 'allee', 'ring', 'ufer', 'damm', 'pfad', 'steige', 'steig',
        'hof', 'berg', 'graben', 'markt', 'chaussee', 'wall', 'anlage', 'park', 'feld', 'grund', 'tal', 'höhe', 'hohe', 'winkel', 'zeile',
        'garten', 'wiese', 'halde', 'acker'].map(w => '[' + w[0] + w[0].toUpperCase() + ']' + w.slice(1)).join('|') + ')';
    const STREET_PREFIX = '(?:Am|An der|An den|Auf der|Auf dem|Im|In der|In den|Zum|Zur|Hinter der|Hinter dem|Unter der|Alte|Neue|Obere|Untere)';

    // Orte im Einsatzgebiet (Städte mit mehreren PLZ ohne PLZ -> bleibt leer)
    const TOWNS = {
        'Rastatt': '76437', 'Kuppenheim': '76456', 'Gaggenau': '76571', 'Baden-Baden': '', 'Karlsruhe': '', 'Ettlingen': '76275',
        'Bühl': '77815', 'Bühlertal': '77830', 'Achern': '77855', 'Sinzheim': '76547', 'Iffezheim': '76473', 'Hügelsheim': '76549',
        'Durmersheim': '76448', 'Bietigheim': '76467', 'Bischweier': '76476', 'Muggensturm': '76461', 'Ötigheim': '76470',
        'Steinmauern': '76479', 'Elchesheim-Illingen': '76477', 'Au am Rhein': '76474', 'Malsch': '76316', 'Gernsbach': '76593',
        'Forbach': '76596', 'Weisenbach': '76599', 'Loffenau': '76597', 'Ottersweier': '77833', 'Rheinmünster': '77836',
        'Lichtenau': '77839', 'Bretten': '75015', 'Bruchsal': '', 'Pforzheim': '', 'Offenburg': '', 'Lahr': '', 'Freudenstadt': '72250',
        'Landau': '', 'Speyer': '', 'Rheinstetten': '76287', 'Waldbronn': '76337', 'Marxzell': '76359', 'Bad Herrenalb': '76332',
        'Ottenhöfen': '77883', 'Kappelrodeck': '77876', 'Sasbach': '77880', 'Neuweier': '76534', 'Steinbach': '76534'
    };

    const pad = n => String(n).padStart(2, '0');
    const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

    // Typische OCR-Verwechslungen in Zahlen (O->0, l/I->1) korrigieren
    function fixDigits(text) {
        return text.replace(/(?<![A-Za-zÄÖÜäöüß])[0-9OolI][0-9OolI.:\/\-]*[0-9OolI](?![A-Za-zÄÖÜäöüß])/g, tok => {
            const digits = (tok.match(/\d/g) || []).length;
            const letters = (tok.match(/[OolI]/g) || []).length;
            return digits >= 1 && letters <= digits ? tok.replace(/[Oo]/g, '0').replace(/[lI]/g, '1') : tok;
        });
    }

    function normalize(raw) {
        let t = String(raw || '').replace(/\r/g, '');
        t = t.replace(/[|]/g, 'I').replace(/[‐‑‒–—]/g, '-').replace(/[„“”]/g, '"').replace(/ /g, ' ');
        t = t.replace(/[ \t]+/g, ' ');
        t = fixDigits(t);
        // Umbrüche wie im Handy-Screenshot wieder zusammenfügen:
        // Telefonnummer "0176\n12312312" und Hausnummer "Am Sonnenhang\n4, 76571 Gaggenau"
        t = t.replace(/((?:\+\s?49|(?<!\d)0)[\d \/\-]{2,8}) ?\n(?=\d{3,})/g, '$1 ');
        t = t.replace(/ ?\n(\d{1,4}\s?[a-z]?\s*,\s*\d{5}\s)/g, ' $1');
        t = t.replace(/((?:^|[\s,])\d{5}) ?\n(?=[A-ZÄÖÜ][a-zäöüß])/g, '$1 '); // "76532\nBaden-Baden"
        t = t.replace(new RegExp('(\\b\\d{1,2}\\.) ?\\n(?=' + MONTH_RE + ')', 'g'), '$1 '); // "13.\nJuni 2027"
        t = t.replace(/((?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag),?) ?\n(?=(?:den )?\d)/g, '$1 '); // "Sonntag,\n13.06."
        t = t.replace(/(\s(?:Am|An der|Auf der|Im|In der|Zum|Zur)) ?\n(?=[A-ZÄÖÜ][a-zäöüß\-]+\s\d{1,4}\b)/g, '$1 '); // "Am\nSonnenhang 4"
        // häufige Lesefehler der Texterkennung
        t = t.replace(/(\d\s?)[UYVu]hr\b/g, '$1Uhr').replace(/\b(\d{1,2})\s?[UYV]hr\b/g, '$1 Uhr')
            .replace(/\bict\b/g, 'ist').replace(/(\d)\s+bie\s+(?=\d)/g, '$1 bis ').replace(/\bvnd\b/g, 'und')
            .replace(/([a-zäöü])[ce]tr\.(?=\s?\d)/g, '$1str.');
        return t;
    }

    function capitalizeName(s) {
        return s.split(/(\s|-)/).map(p => p.length > 1 && p === p.toUpperCase() ? p[0] + p.slice(1).toLowerCase() : p).join('');
    }

    function parseBookingText(rawText, options) {
        const opts = options || {};
        const today = new Date(opts.today || Date.now());
        today.setHours(0, 0, 0, 0);
        const flavorNames = opts.flavorNames || [];

        const out = { name: '', company: '', email: '', phone: '', date: '', timeStart: '', timeEnd: '', guests: '', scoopsPerGuest: '',
            street: '', plz: '', city: '', location: '', billingCompany: '', billingStreet: '', billingPlz: '', billingCity: '',
            flavors: '', notes: '', unclear: '' };
        const warnings = [];

        const text = normalize(rawText);
        const allLines = text.split('\n').map(l => l.trim()).filter(Boolean);

        // Eisfavorite-eigene Angaben (Empfängeradresse im Brief) ausblenden
        const own = new Set();
        allLines.forEach((l, i) => {
            if (/favori[tf]enstr/i.test(l)) {
                own.add(i);
                if (/\b[27]6456\b/.test(allLines[i + 1] || '')) own.add(i + 1);
                if (/^ei[sc]\s?-?favori/i.test(allLines[i - 1] || '')) own.add(i - 1);
            } else if (/^(an\s+)?(das\s+)?eis\s?-?favorit\w*(\s*-?\s*team)?\.?\s*$/i.test(l)) {
                own.add(i);
            } else if (/(info|kontakt|eisfavorit)@eisfavorit/i.test(l) && !/^(von|from)\s*:/i.test(l)) {
                own.add(i);
            }
        });
        const lines = allLines.filter((l, i) => !own.has(i));
        // E-Mail-Kopfzeilen (Gesendet/Datum/Betreff) gelten nicht als Veranstaltungsdatum
        const isHeader = l => /^(gesendet|sent|datum|date|an|to|cc|betreff|subject|von|from)\s*:/i.test(l) && /(\d{1,2}:\d{2}|@|um\s+\d)/i.test(l);
        const isLetterDate = l => /^[A-ZÄÖÜ][\wäöüß .\-]{1,30},\s*(den\s+)?\d{1,2}\.\s?(\d{1,2}\.|\s?[A-Za-zä]+)\s?\d{2,4}\s*$/.test(l);
        const body = lines.join('\n');
        const lower = body.toLowerCase();

        // ---- "Bezeichnung: Wert"-Zeilen sammeln (Formular-/Listenstil)
        const labels = [];
        lines.forEach((l, i) => {
            const m = l.match(/^([A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß .\/\-()]{1,40}?)\s*[:=]\s*(.*)$/);
            if (m) {
                let value = m[2].trim();
                // Wert steht in der nächsten Zeile ("Name:\nMaria Huber")
                if (!value && lines[i + 1] && !/:\s*/.test(lines[i + 1].slice(0, 25))) value = lines[i + 1];
                labels.push({ key: m[1].trim().toLowerCase(), value, line: i });
            }
        });
        const label = re => {
            const rx = new RegExp('^(?:' + re + ')$', 'i');
            const hit = labels.find(x => rx.test(x.key) && x.value);
            return hit ? hit.value : '';
        };

        // ---- E-Mail (auch "Von: Maria Huber <maria@x.de>")
        const mails = (body.match(/[A-Za-z0-9._%+\-]+\s?@\s?[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}/g) || [])
            .map(m => m.replace(/\s/g, '').toLowerCase())
            .filter(m => !/eisfavorit/.test(m));
        if (mails.length) out.email = mails[0].replace(/[.,;]+$/, '');

        // ---- Telefon
        const phoneFrom = s => {
            const cands = String(s).match(/(?:\+\s?49|0049|\(?0)[\d \/\-().]{5,22}\d/g) || [];
            for (let c of cands) {
                const digits = c.replace(/\D/g, '');
                const national = digits.replace(/^0049/, '0').replace(/^49/, '0');
                if (national.length < 8 || national.length > 13) continue;
                if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(c.trim())) continue; // Datum
                return c.replace(/[^\d+\/\- ()]/g, '').replace(/\s+/g, ' ').trim();
            }
            return '';
        };
        // Alle Nummern sammeln und bewerten: Ansprechpartner/Handy vor
        // Firmenzentrale ("...-0") im Briefkopf
        const phoneCands = [];
        lines.forEach((l, i) => {
            if (isHeader(l)) return;
            const cleaned = l.replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, ' ').replace(/\b\d{5}\s+[A-ZÄÖÜ]/g, ' ').replace(/\b\d{1,2}[:.]\d{2}\s*(uhr)?/gi, ' ');
            const re = /(?:\+\s?49|0049|\(?0)[\d \/\-().]{5,22}\d/g;
            let m;
            while ((m = re.exec(cleaned))) {
                const p = phoneFrom(m[0]);
                if (!p) continue;
                const national = p.replace(/\D/g, '').replace(/^0049/, '0').replace(/^49/, '0');
                const before = cleaned.slice(Math.max(0, m.index - 35), m.index).toLowerCase();
                let score = 0;
                if (/(tel|fon|handy|mobil|erreichbar|anrufen|nummer|whatsapp|ruf)/.test(before)) score += 2;
                if (/(handy|mobil|whatsapp|privat)/.test(before) || national.startsWith('01')) score += 2;
                if (/(ansprechpartner|kontakt|vor ort|erreichbar|herr |frau |mein|meine|unter)/i.test(l)) score += 2;
                if (/-\s?0$/.test(p) || /(zentrale|fax)/.test(before)) score -= 3;
                if (national.replace(/\D/g, '').length < 9) score -= 1;
                phoneCands.push({ p, score, i });
            }
        });
        if (phoneCands.length) {
            phoneCands.sort((a, b) => b.score - a.score || a.i - b.i);
            out.phone = phoneCands[0].p;
        }

        // ---- Datum
        const dateCands = [];
        const addDate = (d, m, y, lineText, posInLine, weekdayWord) => {
            d = parseInt(d, 10); m = parseInt(m, 10);
            if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12)) return;
            let year = y ? parseInt(y, 10) : 0;
            if (year && year < 100) year += 2000;
            let explicitYear = !!year;
            if (!year) {
                year = today.getFullYear();
                if (new Date(year, m - 1, d) < today) year++;
            }
            let dt = new Date(year, m - 1, d);
            if (dt.getDate() !== d) return; // 31.02. o.ä.
            const wd = weekdayWord ? WEEKDAYS[weekdayWord.toLowerCase().replace(/\.$/, '')] : undefined;
            let weekdayOk = null;
            if (wd !== undefined) {
                weekdayOk = dt.getDay() === wd;
                if (!weekdayOk && !explicitYear) {
                    // ohne Jahr: das nächste Jahr nehmen, in dem der Wochentag passt
                    for (let k = 1; k <= 6; k++) {
                        const alt = new Date(year + k, m - 1, d);
                        if (alt.getDay() === wd) { dt = alt; weekdayOk = true; break; }
                    }
                }
            }
            const before = lineText.slice(Math.max(0, posInLine - 45), posInLine).toLowerCase();
            let score = 0;
            if (/(veranstaltung|termin|datum|event|feier|fest|findet|wann|tag|hochzeit|geburtstag|am|für den|fuer den|on)\s*[:.,]?\s*(den\s+)?(\w+\.?,?\s*(den\s+)?)?$/.test(before)) score += 3;
            if (/(veranstaltung|termin|event|wann)/.test(before)) score += 2;
            if (wd !== undefined) score += 2;
            if (isHeader(lineText) || isLetterDate(lineText)) score -= 6;
            if (/(geboren|geb\.|rechnung vom|angebot vom|schreiben vom|stand)/.test(before)) score -= 6;
            if (dt < today) score -= 8;
            dateCands.push({ dt, score, weekdayOk });
        };
        lines.forEach(l => {
            let m;
            const wdRe = '(?:(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonnabend|Sonntag|Mo|Di|Mi|Do|Fr|Sa|So)\\.?,?\\s*(?:den\\s+)?)?';
            const numRe = new RegExp(wdRe + '\\b(\\d{1,2})\\s?[./]\\s?(\\d{1,2})(?:\\s?[./]\\s?(\\d{4}|\\d{2}))?(?![\\d:])\\.?', 'gi');
            while ((m = numRe.exec(l))) {
                // "15.30 Uhr" ist eine Uhrzeit, kein Datum
                if (!m[4] && /^\s*Uhr/i.test(l.slice(numRe.lastIndex))) continue;
                if (!m[4] && !/\./.test(m[0].slice(-1)) && !m[1] && !/[./]\s?$/.test(m[0])) {
                    // "12.6" ohne Punkt am Ende - nur mit Kontext akzeptieren
                    if (!/(am|den|datum|termin)\s*$/i.test(l.slice(0, m.index))) continue;
                }
                addDate(m[2], m[3], m[4], l, m.index, m[1]);
            }
            const wordRe = new RegExp(wdRe + '\\b(\\d{1,2})\\.?\\s*' + MONTH_RE + '\\.?\\s*(\\d{4})?', 'gi');
            while ((m = wordRe.exec(l))) {
                const key = m[3].toLowerCase();
                addDate(m[2], MONTHS[key] || MONTHS[key.slice(0, 3)], m[4], l, m.index, m[1]);
            }
            const isoRe = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
            while ((m = isoRe.exec(l))) addDate(m[3], m[2], m[1], l, m.index);
        });
        if (dateCands.length) {
            dateCands.sort((a, b) => b.score - a.score || a.dt - b.dt);
            const best = dateCands[0];
            if (best.score > -6) {
                out.date = iso(best.dt);
                if (best.weekdayOk === false) warnings.push('Wochentag passt nicht zum Datum');
                const others = new Set(dateCands.filter(c => c.score > -6 && iso(c.dt) !== out.date).map(c => iso(c.dt)));
                if (others.size) warnings.push('mehrere Daten im Text');
            }
        }

        // ---- Uhrzeit
        const timeLines = lines.filter(l => !isHeader(l) && !isLetterDate(l)).join('\n');
        const hm = (h, m) => {
            h = parseInt(h, 10); m = m ? parseInt(m, 10) : 0;
            return h >= 0 && h <= 24 && m >= 0 && m < 60 ? pad(h === 24 ? 0 : h) + ':' + pad(m) : '';
        };
        const T = '(\\d{1,2})(?:\\s?[:.h]\\s?(\\d{2}))?';
        const range = timeLines.match(new RegExp('(?:von\\s+|zwischen\\s+)?\\b' + T + '\\s*(?:uhr|h)?\\s*(?:-|bis|und)\\s*' + T + '\\s*(?:uhr|h)\\b', 'i'))
            || timeLines.match(new RegExp('(?:von\\s+)\\b' + T + '\\s*(?:uhr|h)?\\s*(?:-|bis)\\s*' + T + '\\b', 'i'))
            || timeLines.match(new RegExp('\\b(\\d{1,2})[:.](\\d{2})\\s*(?:uhr)?\\s*-\\s*(\\d{1,2})[:.](\\d{2})\\b', 'i'));
        if (range && +range[1] <= 24 && +range[3] <= 24) {
            out.timeStart = hm(range[1], range[2]);
            out.timeEnd = hm(range[3], range[4]);
        }
        const startLabel = label('uhrzeit|zeit|beginn|start|anfang|von|ab|eintreffen|ankunft|aufbau bis');
        const endLabel = label('ende|bis|ende ca\\.?|abbau|schluss');
        const firstTime = s => { const m = String(s).match(new RegExp('\\b' + T + '\\s*(uhr|h)?', 'i')); return m && (m[2] || m[3] || /uhr|^\s*\d{1,2}\s*$/i.test(s)) ? hm(m[1], m[2]) : ''; };
        if (!out.timeStart && startLabel) {
            const r = startLabel.match(new RegExp(T + '\\s*(?:uhr|h)?\\s*(?:-|bis)\\s*' + T, 'i'));
            if (r) { out.timeStart = hm(r[1], r[2]); out.timeEnd = hm(r[3], r[4]); } else out.timeStart = firstTime(startLabel);
        }
        if (!out.timeEnd && endLabel) out.timeEnd = firstTime(endLabel);
        if (!out.timeStart) {
            const ab = timeLines.match(new RegExp('(?:ab|um|gegen|beginn(?:t)?(?:\\s+um)?|start(?:et)?(?:\\s+um)?|ca\\.)\\s*' + T + '\\s*(?:uhr|h)\\b', 'i'))
                || timeLines.match(new RegExp('\\b' + T + '\\s*uhr\\b', 'i'))
                || timeLines.match(/\b(\d{1,2})[:](\d{2})\b/);
            if (ab) out.timeStart = hm(ab[1], ab[2]);
        }
        if (!out.timeEnd) {
            const endM = timeLines.match(new RegExp('(?:bis|ende(?:\\s+(?:ist|gegen|um))?|schluss)\\s*(?:ca\\.\\s*)?' + T + '\\s*(?:uhr|h)\\b', 'i'));
            if (endM) out.timeEnd = hm(endM[1], endM[2]);
        }
        if (out.timeStart && !out.timeEnd) {
            // Dauer: "für 2 Stunden", "ca. 2,5 Std."
            const dur = timeLines.match(/(\d+(?:[.,]\d+)?|eine|einer|zwei|drei|vier|fünf)\s*(?:stunden|stunde|std\.?|h)\b/i);
            if (dur) {
                const n = NUMBER_WORDS[dur[1].toLowerCase()] || parseFloat(dur[1].replace(',', '.'));
                if (n > 0 && n <= 12) {
                    const [h, m] = out.timeStart.split(':').map(Number);
                    const total = h * 60 + m + Math.round(n * 60);
                    if (total < 24 * 60) out.timeEnd = pad(Math.floor(total / 60)) + ':' + pad(total % 60);
                }
            }
        }
        if (out.timeStart && out.timeEnd && out.timeEnd <= out.timeStart) {
            warnings.push('Uhrzeit prüfen');
        }
        ['timeStart', 'timeEnd'].forEach(k => {
            const h = parseInt(out[k], 10);
            if (out[k] && h >= 1 && h <= 7 && !/morgens|früh|uhr\s*nachts/i.test(timeLines)) {
                // "3 bis 6 Uhr" meint fast immer nachmittags
                out[k] = pad(h + 12) + out[k].slice(2);
            }
        });

        // ---- Gäste
        const GUEST_WORDS = '(?:g[äa]ste[n]?|gast|personen|pers\\.?|leute[n]?|kinder[n]?|teilnehmer(?:innen)?|teilnehmende[n]?|mitarbeiter(?:innen|n)?|mitarbeitende[n]?|besucher(?:innen)?|kollegen|kolleg\\*innen|sch[üu]ler(?:innen)?|erwachsene[n]?|menschen|leutchen)';
        let gm = body.match(new RegExp('(?:ca\\.?|circa|etwa|rund|ungef[äa]hr|bis zu|max\\.?|maximal|knapp|über|ueber)?\\s*\\b(\\d{1,4})\\s*(?:(?:-|bis)\\s*(\\d{1,4})\\s*)?\\+?\\s*' + GUEST_WORDS + '\\b', 'i'));
        const gl = label('g[äa]ste|anzahl g[äa]ste|g[äa]steanzahl|g[äa]stezahl|personen|personenzahl|anzahl personen|anzahl|teilnehmer|teilnehmerzahl|wie viele g[äa]ste|personenanzahl');
        if (gl && /\d/.test(gl)) {
            const n = gl.match(/(\d{1,4})(?:\s*(?:-|bis)\s*(\d{1,4}))?/);
            out.guests = n[2] || n[1];
        } else if (gm) {
            out.guests = gm[2] || gm[1];
        } else {
            gm = body.match(new RegExp('(?:f[üu]r|mit)\\s+(?:ca\\.?\\s*|etwa\\s*)?(\\d{2,4})\\s+(?!' + '(?:euro|€|km|min|stunden|kugeln)' + ')', 'i'));
            if (gm) { out.guests = gm[1]; warnings.push('Gästezahl prüfen'); }
        }

        // ---- Kugeln pro Gast
        const sl = label('kugeln|kugeln pro gast|kugeln pro person|kugeln/gast|kugeln je gast|anzahl kugeln');
        const sm = (sl && sl.match(/(\d)/)) ||
            body.match(/\b(\d|ein|eine|zwei|drei|vier|f[üu]nf)\s*kugeln?\s*(?:eis\s*)?(?:pro|je|f[üu]r jeden|f[üu]r jede|\/)\s*(?:gast|person|kind|teilnehmer|mitarbeiter|nase)/i) ||
            body.match(/(?:je(?:weils)?|pro (?:gast|person|kind))\s*(\d|ein|eine|zwei|drei|vier|f[üu]nf)\s*kugeln?/i) ||
            body.match(/\b(\d|zwei|drei|vier|f[üu]nf)\s*kugeln?\b/i);
        if (sm) {
            const v = sm[1].toLowerCase();
            out.scoopsPerGuest = String(NUMBER_WORDS[v.replace('ü', 'ü')] || NUMBER_WORDS[v] || parseInt(v, 10) || '');
        }

        // ---- Adressen
        const streetRe = new RegExp('((?:' + STREET_PREFIX + '\\s+)?[A-ZÄÖÜ][\\wäöüßÄÖÜ\\-]*(?:[ \\-][A-ZÄÖÜ][\\wäöüßÄÖÜ\\-]*){0,3}?\\s?' + STREET_SUFFIX + '\\s*\\d{1,4}(?:\\s?[a-zA-Z](?![a-zA-ZäöüßÄÖÜ]))?(?:\\s?[-/]\\s?\\d{1,4}[a-z]?)?)(?![\\d])');
        const prefixStreetRe = new RegExp('(' + STREET_PREFIX + '\\s+[A-ZÄÖÜ][\\wäöüß\\-]+(?:\\s[A-ZÄÖÜ][\\wäöüß\\-]+)?\\s+\\d{1,4}(?:\\s?[a-zA-Z](?![a-zA-ZäöüßÄÖÜ]))?)(?![\\d])');
        const plzCityRe = /(?:^|[\s,(D\-])(\d{5})\s+([A-ZÄÖÜ][A-Za-zäöüßÄÖÜ.\-]+(?:[ \-](?:(?:a\.|am|an der|im|bei|ob der|in der)\s)?[A-ZÄÖÜ(][A-Za-zäöüßÄÖÜ.\-()]+){0,3})/;
        const cleanStreet = s => s.replace(/\s+/g, ' ').replace(/stra(?:b|fi|8)e/i, 'straße').replace(/^[,.\s]+|[,.\s]+$/g, '').trim();
        const knownTown = s => Object.keys(TOWNS).find(t => t.toLowerCase() === s.toLowerCase()) || s; // "IfFezheim" -> "Iffezheim"
        const cleanCity = s => knownTown(s.replace(/\s*,.*$/, '').replace(/\s+(Deutschland|Germany|Tel|Telefon|Handy|E-Mail|den|am)\b.*$/i, '').replace(/[.,]+$/, '').trim());

        // findet Straße/PLZ/Ort ab einer Zeile (gleiche oder nächste Zeilen)
        const addressAt = (startIdx, maxLines) => {
            for (let i = startIdx; i < Math.min(lines.length, startIdx + maxLines); i++) {
                const m = lines[i].match(plzCityRe);
                if (!m) continue;
                const res = { plz: m[1], city: cleanCity(m[2]), street: '', line: i };
                const beforePlz = lines[i].slice(0, m.index + 1);
                const candidates = [beforePlz, lines[i - 1] || '', lines[i - 2] || ''];
                for (let k = 0; k < candidates.length; k++) {
                    if (k > 0 && i - k < startIdx - 1) break;
                    const c = candidates[k];
                    const st = c.match(streetRe) || c.match(prefixStreetRe);
                    if (st) { res.street = cleanStreet(st[1]); break; }
                    // Zeile direkt vor PLZ endet mit Hausnummer: "Sonnenhang 4"
                    if (k === 1 && /^[A-ZÄÖÜ][\wäöüß.\- ]{2,40}\s\d{1,4}\s?[a-z]?$/.test(c) && !/\d{4,}/.test(c)) { res.street = cleanStreet(c); break; }
                }
                return res;
            }
            return null;
        };
        const labelLine = re => {
            const rx = new RegExp('^(?:' + re + ')$', 'i');
            const hit = labels.find(x => rx.test(x.key));
            return hit ? hit.line : -1;
        };
        const EVENT_ADDR = 'veranstaltungsort|veranstaltungsadresse|adresse der veranstaltung|ort der veranstaltung|event-?adresse|eventort|lieferadresse|lieferanschrift|einsatzort|standort|location|wo|ort|adresse|anschrift|wohnort';
        const BILL_ADDR = 'rechnungsadresse|rechnungsanschrift|rechnung an|rechnungsempf[äa]nger|rechnung bitte an';
        let eventAddr = null, billAddr = null;
        const evLine = labelLine(EVENT_ADDR);
        if (evLine >= 0) eventAddr = addressAt(evLine, 3);
        const bLine = labelLine(BILL_ADDR);
        if (bLine >= 0) billAddr = addressAt(bLine, 4);
        if (!eventAddr) {
            // Veranstaltungsort im Satz: "findet in der Hauptstraße 5, 76437 Rastatt statt"
            const inSentence = lines.findIndex((l, i) => (!billAddr || i < bLine || i > billAddr.line) && /(statt|veranstaltung|feier|fest|event|adresse|bei uns|kommen|liefern|stehen)/i.test(l) && plzCityRe.test(l));
            if (inSentence >= 0) eventAddr = addressAt(inSentence, 1);
        }
        if (!eventAddr) {
            for (let i = 0; i < lines.length; i++) {
                if (billAddr && i >= bLine && i <= billAddr.line) continue;
                if (plzCityRe.test(lines[i])) { eventAddr = addressAt(i, 1); break; }
            }
        }
        if (eventAddr) {
            out.street = eventAddr.street; out.plz = eventAddr.plz; out.city = eventAddr.city;
        } else {
            // Ohne PLZ: bekannten Ort aus dem Einsatzgebiet suchen ("Gartenstr 9 Kuppenheim", "in Rastatt")
            const town = Object.keys(TOWNS).sort((a, b) => b.length - a.length)
                .find(t => new RegExp('(^|[^\\wäöüß-])' + t.replace(/[.]/g, '\\.') + '($|[^\\wäöüß-])', 'i').test(body));
            if (town) {
                out.city = town;
                out.plz = TOWNS[town];
                if (out.plz) warnings.push('PLZ ergänzt');
            }
        }
        if (!out.street) {
            const st = body.match(streetRe);
            if (st && (!billAddr || cleanStreet(st[1]) !== billAddr.street)) out.street = cleanStreet(st[1]);
        }
        if (billAddr && (billAddr.street !== out.street || billAddr.city !== out.city)) {
            out.billingStreet = billAddr.street; out.billingPlz = billAddr.plz; out.billingCity = billAddr.city;
            const prevLine = lines[billAddr.line - (billAddr.street ? 2 : 1)] || '';
            if (new RegExp(LEGAL + '|verein|schule|kita|kindergarten|gemeinde|stadt ', 'i').test(prevLine)) out.billingCompany = prevLine.replace(new RegExp('^(?:' + BILL_ADDR + ')\\s*:\\s*', 'i'), '');
        }

        // ---- Firma / Verein / Einrichtung
        const ORG = new RegExp('\\b' + LEGAL + '(?=[\\s,.)]|$)|\\b(?:[A-ZÄÖÜ][\\wäöüß\\-]*)?(?:verein|schule|grundschule|gymnasium|realschule|kindergarten|kita|kindertagesstätte|gemeinde|stadtverwaltung|feuerwehr|landratsamt|klinik|krankenhaus|praxis|kanzlei|hotel|restaurant|autohaus|bank|sparkasse|volksbank|kirchengemeinde|pfarrgemeinde|stiftung|club|tsv|fc|sv|tus)\\b', 'i');
        out.company = label('firma|unternehmen|verein|organisation|einrichtung|arbeitgeber|company|institution|schule|kita|kindergarten');
        if (!out.company) {
            const sig = lines.find(l => l.length <= 60 && ORG.test(l) && !/@|\d{5}\s|^(hallo|liebe|sehr|wir|ich|unser|mein)/i.test(l) && !/[.!?]$/.test(l) && l.split(' ').length <= 7);
            if (sig) out.company = sig.replace(/^(firma|verein)\s*:\s*/i, '')
                .replace(new RegExp('^(?:' + OCCASIONS.join('|') + ')\\s+(?:der|des|im|in der|beim|bei der|vom)?\\s*', 'i'), '');
        }
        if (!out.company) {
            const inText = body.match(new RegExp('((?:[A-ZÄÖÜ][\\wäöüß&\\-]*\\s){1,4}' + LEGAL + ')(?=[\\s,.)]|$)'))
                || body.match(/\b((?:(?:Turn|Sport|Musik|Gesang|Fußball|Tennis|Heimat|Förder|Kultur|Karnevals?|Schützen|Wander|Tanz|Reit|Schwimm|Kleingarten|Obst- und Garten|Bürger)verein|(?:Freiwillige\s)?Feuerwehr|Grundschule|Realschule|Gymnasium|Kindergarten|Kita|Kirchengemeinde)(?:\s(?:St\.\s)?[A-ZÄÖÜ][\wäöüß\-]+){0,3}(?:\se\.\s?V\.)?)/);
            if (inText) out.company = inText[1].trim().replace(/^(Bei|Beim|Vom|Von|Für|Der|Die|Das|Den|Im|Am|Unser[e]?|Unserem|Unserer)\s+/i, '');
        }
        out.company = out.company.replace(/[.,;]+$/, '').replace(/(e\.\s?V)$/, '$1.');

        // ---- Name
        const NAME = "([A-ZÄÖÜ][a-zäöüßé'\\-]+(?:\\s(?:von|van|de|zu|vom)\\s)?(?:[\\s\\-][A-ZÄÖÜ][a-zäöüßé'\\-]+){1,2})";
        const nameOk = s => s && s.length <= 40 && !/\d|@|grüße|gruß|team|eisfavorit|anfrage|hallo|liebe|sehr geehrte/i.test(s) && !ORG.test(s);
        let name = label('name|ihr name|dein name|vor- und nachname|vor- und zuname|vorname und nachname|ansprechpar[tf]ner(?:in)?(?: vor ort)?|kontaktperson(?: vor ort)?|kontakt|auftraggeber(?:in)?|kunde|kundin|besteller(?:in)?|absender');
        name = name.replace(/\s*[<(].*$/, '').replace(/^(frau|herr|hr\.|fr\.)\s+/i, '')
            .split(/\s*[,;\/]\s*|\s+(?=[+\d])|\s+tel\b/i)[0].trim();
        if (!nameOk(name)) name = '';
        if (!name) {
            const vn = label('vorname'), nn = label('nachname|familienname|name');
            if (vn && nn && nameOk(vn + ' ' + nn)) name = vn + ' ' + nn;
        }
        if (!name) {
            const from = body.match(/^(?:von|from)\s*:\s*"?([^<"\n@]+?)"?\s*[<\[]/im);
            if (from && nameOk(from[1].trim())) name = from[1].trim();
        }
        if (!name) {
            // Grußformel: "Viele Grüße\nMaria Huber" oder "LG Maria Huber"
            const gi = lines.map((l, i) => ({ l, i })).filter(x => /\b(grüße|grüßen|grüsse|grüssen|gruß|gruss|grü(ß|ss)le|lg|vg|mfg|beste grüße|danke(?:schön)?|bis bald|ciao|tschüss)(?![\wäöüß])/i.test(x.l));
            const stripSign = l => l.replace(/^[^A-Za-zÄÖÜ]*(?:i\.?\s?[AV]\.|[AV]\.|ppa\.|gez\.)\s*/i, '').replace(/^(Frau|Herr)\s+/, '');
            for (const g of gi.reverse()) {
                // "Gruß Tom Berger" - auch wenn danach noch die Nummer steht
                const same = g.l.match(new RegExp('(?:grüße|grüßen|grüsse|gruß|gruss|lg|vg|mfg)[,!.]?\\s+(?:von\\s+|aus\\s+\\S+\\s+)?' + NAME + '\\s*(?:$|[,;(]|\\+|\\d|tel)', 'i'));
                if (same && nameOk(same[1])) { name = same[1]; break; }
                const after = lines.slice(g.i + 1, g.i + 4).map(stripSign).find(l => new RegExp('^' + NAME + '$').test(l) && nameOk(l));
                if (after) { name = after; break; }
                // "Familie Müller (Anna Müller)"
                const paren = lines.slice(g.i + 1, g.i + 4).map(l => l.match(new RegExp('\\(' + NAME + '\\)'))).find(Boolean);
                if (paren && nameOk(paren[1])) { name = paren[1]; break; }
            }
        }
        if (!name) {
            const intro = body.match(new RegExp('(?:mein name ist|ich bin|ich heiße|hier ist|hier schreibt|es schreibt)\\s+(?:die\\s+|der\\s+)?' + NAME, 'i'));
            if (intro && nameOk(intro[1])) name = intro[1];
        }
        if (!name) {
            // Absender oben im Brief: Name direkt über der Straße
            const top = lines.slice(0, 6);
            const si = top.findIndex(l => streetRe.test(l) || prefixStreetRe.test(l));
            if (si > 0) {
                const cand = top[si - 1].replace(/^(Frau|Herr|Familie)\s+/, '');
                if (new RegExp('^' + NAME + '$').test(cand) && nameOk(cand)) name = cand;
            }
        }
        if (!name && out.email) {
            const lp = out.email.split('@')[0].match(/^([a-zäöü]+)[._\-]([a-zäöü]+)$/i);
            if (lp) { name = lp[1][0].toUpperCase() + lp[1].slice(1) + ' ' + lp[2][0].toUpperCase() + lp[2].slice(1); warnings.push('Name aus E-Mail-Adresse geraten'); }
        }
        out.name = capitalizeName(name.trim());

        // ---- Veranstaltungsort (Art)
        let loc = label('veranstaltungsort|location|ort der veranstaltung|wo|räumlichkeit|örtlichkeit|platz');
        if (loc && plzCityRe.test(loc)) loc = '';
        if (!loc) {
            const lw = LOCATION_WORDS.find(w => new RegExp('(?:^|\\s)(?:im|in|auf|am|vor|beim|unser\\w*)\\s+(?:[\\wäöüß]+\\s+){0,2}' + w + '(?![\\wäöüß])', 'i').test(body));
            if (lw) loc = lw;
        }
        out.location = loc.replace(/[.,]+$/, '');

        // ---- Sorten
        const flavorLabel = label('sorten|eissorten|wunschsorten|geschmack|geschmacksrichtungen|sorte');
        const found = flavorNames.filter(n => new RegExp('(^|[^a-zäöüß])' + n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-zäöüß])').test(lower));
        const flav = found.filter(n => !found.some(o => o !== n && o.toLowerCase().includes(n.toLowerCase())));
        out.flavors = flav.length ? flav.slice(0, 3).join(', ') : flavorLabel;
        if (flav.length > 3) warnings.push('mehr als 3 Sorten genannt');

        // ---- Notizen: Anlass + Wünsche
        const notes = [];
        const occ = OCCASIONS.find(o => lower.includes(o.toLowerCase()));
        const occLabel = label('anlass|art der veranstaltung|veranstaltung|event');
        if (occLabel && !/\d{1,2}\.\d{1,2}/.test(occLabel)) notes.push('Anlass: ' + occLabel);
        else if (occ) notes.push('Anlass: ' + occ);
        const wish = label('wünsche|weitere wünsche|wunsch|bemerkung|bemerkungen|anmerkung|anmerkungen|hinweis|hinweise|sonstiges|nachricht|info|infos|besonderheiten');
        if (wish) notes.push(wish);
        if (/strom|steckdose|230\s?v/i.test(body)) {
            const s = body.match(/[^.\n]*(strom|steckdose|230\s?v)[^.\n]*/i);
            if (s && !notes.join(' ').includes(s[0].trim())) notes.push(s[0].trim());
        }
        out.notes = notes.join('\n');

        // ---- Prüfhinweise
        const missing = [['Name', out.name], ['Telefon', out.phone], ['Datum', out.date], ['Uhrzeit', out.timeStart], ['Gäste', out.guests], ['Adresse', out.city]]
            .filter(([, v]) => !v).map(([k]) => k);
        if (missing.length) warnings.unshift('nicht gefunden: ' + missing.join(', '));
        out.unclear = warnings.join(' · ');
        return out;
    }

    root.parseBookingText = parseBookingText;
    if (typeof module !== 'undefined' && module.exports) module.exports = { parseBookingText };
})(typeof window !== 'undefined' ? window : globalThis);
