'use strict';

// Document catalog, purpose templates and recommendation UI.

const commonDocs = { "Identity & personal": ["Passport", "National ID", "Birth certificate", "Driver's license", "ID photo", "Proof of address", "Marriage certificate", "Residence permit"], "Education & qualifications": ["Diploma", "Academic transcript", "Enrollment certificate", "Admission letter", "Exam results", "Language certificate", "Professional certificate", "Reference letter"], "Employment & finance": ["Resume / CV", "Employment contract", "Employment verification", "Payslip", "Bank statement", "Proof of income", "Tax return", "Invoice", "Receipt"], "Travel & immigration": ["Visa", "Application form", "Travel itinerary", "Proof of accommodation", "Travel insurance", "Invitation letter", "Proof of funds"], "Health & insurance": ["Health insurance certificate", "Medical report", "Vaccination record", "Prescription", "Insurance policy"], "Legal & administrative": ["Criminal record certificate", "Power of attorney", "Certified copy", "Certified translation", "Apostille or legalization", "Signed declaration", "Authorization document"], "Housing & business": ["Rental agreement", "Property ownership document", "Utility bill", "Company registration certificate", "Commercial contract", "Business license"] };

const templates = [{ name: 'Employment', keywords: ['job', 'employment', 'career', 'work', 'hiring', 'resume', 'internship'], docs: ['Resume / CV', 'National ID', 'Diploma', 'Reference letter', 'Professional certificate'] }, { name: 'University & study', keywords: ['university', 'college', 'study', 'student', 'school', 'education', 'admission', 'scholarship', 'master', 'masters', 'bachelor', 'bachelors', 'degree', 'phd', 'doctoral', 'postgraduate', 'undergraduate', 'graduate', 'studying', 'studies', 'enrollment', 'enrolment'], docs: ['Passport', 'Diploma', 'Academic transcript', 'Language certificate', 'Application form'] }, { name: 'Visa & immigration', keywords: ['visa', 'immigration', 'travel', 'migration', 'residence', 'relocation', 'tourist'], docs: ['Passport', 'Application form', 'Bank statement', 'Proof of accommodation', 'Travel insurance', 'ID photo', 'Travel itinerary'] }, { name: 'Renting a home', keywords: ['rent', 'renting', 'rental', 'apartment', 'housing', 'lease', 'landlord', 'home'], docs: ['National ID', 'Proof of income', 'Payslip', 'Employment contract', 'Proof of address'] }, { name: 'Banking & finance', keywords: ['bank', 'finance', 'account', 'loan', 'mortgage', 'credit'], docs: ['National ID', 'Proof of address', 'Proof of income', 'Bank statement'] }, { name: 'Business & contracts', keywords: ['business', 'company', 'contract', 'supplier', 'invoice', 'startup', 'enterprise'], docs: ['Company registration certificate', 'Commercial contract', 'Invoice', 'Receipt'] }, { name: 'Healthcare & insurance', keywords: ['health', 'medical', 'insurance', 'hospital', 'doctor', 'claim'], docs: ['National ID', 'Insurance policy', 'Medical report', 'Health insurance certificate'] }, { name: 'Personal & legal', keywords: ['legal', 'marriage', 'birth', 'court', 'notary', 'identity'], docs: ['National ID', 'Birth certificate', 'Proof of address', 'Certified copy'] }];

const countryNames = (() => { try {
    const dn = new Intl.DisplayNames(['en'], { type: 'region' });
    const codes = 'AF AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BA BW BR BN BG BF BI KH CM CA CV KY CF TD CL CN CO KM CG CD CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE ET FI FJ FR GA GM GE DE GH GR GD GT GN GW GY HT HN HK HU IS IN ID IR IQ IE IL IT JM JP JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT PR QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA SS ES LK SD SR SZ SE CH SY TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VE VN YE ZM ZW'.split(' ');
    return codes.map(c => [c, dn.of(c)]).sort((a, b) => a[1].localeCompare(b[1]));
}
catch {
    return [['US', 'United States'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['TR', 'Türkiye']];
} })();

function countryOptions(value = '') { return '<option value="">Any country / not specified</option>' + countryNames.map(([c, n]) => `<option value="${c}" ${c === value ? 'selected' : ''}>${esc(n)}</option>`).join(''); }

function inferPurpose(text) { const words = text.toLowerCase().replace(/['’]/g, '').match(/[a-z]+/g) || []; const scores = templates.map(t => ({ t, score: t.keywords.reduce((n, k) => n + words.filter(w => w === k || w === k + 's').length, 0) })).sort((a, b) => b.score - a.score); return scores[0].score && scores[0].score > (scores[1]?.score || 0) ? scores[0].t : null; }

function addCommon(p, names) { let added = 0; for (const name of names) {
    if (p.docs.some(d => d.name.toLowerCase() === name.toLowerCase()))
        continue;
    p.docs.push({ id: uid(), name, expiry: '', note: '', optional: false, file: null });
    added++;
} if (added)
    log(p, added + ' document requirements added.'); return added; }

function popularDialog(mode = 'recommended') {
    const p = project();
    if (!p)
        return;
    let current = mode;
    let chosen = new Set();
    let search = '';
    let type = p.purposeType || '';
    let matched = null;
    const existing = n => p.docs.some(d => normalizeName(d.name) === normalizeName(n));
    showModal('Add requirements', `<div class="librarytabs"><button type="button" id="recTab">Starter lists</button><button type="button" id="catTab">Document catalog</button></div><div id="libraryBody"></div><div class="row" style="margin-top:12px"><button type="button" id="customReq">Custom requirement</button><button type="button" id="fromLibrary">Use saved files</button></div>`, () => { const n = addCommon(p, [...chosen]); p.purposeType = type;  lastCheck = false; update(); toast(n ? n + ' missing requirements added.' : 'No new documents selected.'); }, 'Add selected');
    $('#customReq').onclick=newRequirement; $('#fromLibrary').onclick=()=>savedPicker();
    function suggest(t) { matched = t; chosen = new Set(t ? t.docs.filter(n => !existing(n)) : []); paint(); }
    function paint() { const b = $('#libraryBody'); $('#recTab').classList.toggle('primary', current === 'recommended'); $('#catTab').classList.toggle('primary', current === 'catalog'); if (current === 'recommended') {
        b.innerHTML = `<p class="sub">Example lists, not official country requirements.</p><div class="field"><label for="purposeType">Application type</label><select id="purposeType"><option value="">Choose a purpose</option>${templates.map(t => `<option ${type === t.name ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div><div class="cataloggroup">${matched ? esc(matched.name) + ' — starter list' : 'No list selected'}</div>${matched ? matched.docs.map(n => item(n)).join('') : '<p class="sub">Choose an application type or browse the catalog.</p>'}`;
        $('#purposeType').onchange = e => { type = e.target.value; suggest(templates.find(t => t.name === type) || null); };
    }
    else {
        b.innerHTML = `<p class="sub">Browse universal document types. Selecting a type adds a missing requirement, not a file.</p><input aria-label="Search document types" id="catalogSearch" style="width:100%" placeholder="Search document types" value="${esc(search)}"><div id="catalogRows"></div>`;
        $('#catalogSearch').oninput = e => { search = e.target.value; paintCatalog(); };
        paintCatalog();
    } bindItems(); count(); }
    function item(n) { return `<label class="libitem"><input type="checkbox" data-library="${esc(n)}" ${existing(n) ? 'disabled checked' : chosen.has(n) ? 'checked' : ''}><span>${esc(n)}</span>${existing(n) ? '<small class="sub">Already added</small>' : ''}</label>`; }
    function paintCatalog() { $('#catalogRows').innerHTML = Object.entries(commonDocs).map(([g, ns]) => { const matches = ns.filter(n => (g + ' ' + n).toLowerCase().includes(search.toLowerCase())); return matches.length ? `<div class="cataloggroup">${esc(g)}</div><div class="catalog">${matches.map(item).join('')}</div>` : ''; }).join('') || '<p class="sub">No matching documents. Use Custom requirement for a custom type.</p>'; bindItems(); }
    function bindItems() { document.querySelectorAll('[data-library]').forEach(el => el.onchange = () => { el.checked ? chosen.add(el.dataset.library) : chosen.delete(el.dataset.library); count(); }); }
    function count() { $('#confirmModal').textContent = 'Add ' + chosen.size + ' requirements'; }
    $('#recTab').onclick = () => { current = 'recommended'; paint(); };
    $('#catTab').onclick = () => { current = 'catalog'; paint(); };
    if (type) {
        matched = templates.find(t => t.name === type) || null;
        if (mode === 'recommended' && matched)
            chosen = new Set(matched.docs.filter(n => !existing(n)));
    }
    paint();
}
