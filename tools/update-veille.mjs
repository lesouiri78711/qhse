import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'veille.json');
const LOCAL = process.env.VEILLE_LOCAL_DIR || '';

const SOURCES = {
  inrs: {
    name: 'INRS',
    label: 'INRS · Actualités',
    page: 'https://www.inrs.fr/actualites',
    local: 'inrs_actualites.html'
  },
  osha: {
    name: 'EU-OSHA',
    label: 'EU-OSHA · Nouvelles SST',
    page: 'https://osha.europa.eu/fr/oshnews',
    local: 'feed_osha_fr.xml'
  },
  travail: {
    name: 'Ministère du Travail',
    label: 'Ministère du Travail · Actualités QHSE',
    page: 'https://travail-emploi.gouv.fr/actualites-presse-et-outils/actualites-et-breves',
    local: 'travail_rss.xml'
  }
};

const ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  ndash: '–', mdash: '—', hellip: '…', middot: '·', euro: '€', deg: '°',
  agrave: 'à', acirc: 'â', auml: 'ä', ccedil: 'ç', egrave: 'è', eacute: 'é',
  ecirc: 'ê', euml: 'ë', icirc: 'î', iuml: 'ï', ocirc: 'ô', ouml: 'ö',
  ugrave: 'ù', ucirc: 'û', uuml: 'ü', oelig: 'œ', aeelig: 'æ',
  Agrave: 'À', Acirc: 'Â', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê',
  Icirc: 'Î', Ocirc: 'Ô', Ugrave: 'Ù', Ucirc: 'Û', OElig: 'Œ'
};

function decodeEntities(input) {
  let s = String(input || '');
  for (let pass = 0; pass < 3; pass++) {
    const before = s;
    s = s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
    s = s.replace(/&#([0-9]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
    s = s.replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, n) => Object.prototype.hasOwnProperty.call(ENT, n) ? ENT[n] : m);
    if (s === before) break;
  }
  return s;
}

function plain(raw) {
  let s = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function pick(block, tag) {
  const m = block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
  return m ? m[1] : '';
}

function isoDate(value) {
  if (!value) return '';
  const s = String(value).trim();
  const fr = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (fr) return fr[3] + '-' + fr[2] + '-' + fr[1];
  const d = new Date(s);
  if (isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

function shorten(s, max = 330) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return cut.slice(0, at > 180 ? at : max).replace(/[.,;:!?]+$/, '') + '…';
}

function parseRss(xml) {
  const blocks = [...String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(m => m[1]);
  return blocks.map(b => ({
    title: plain(pick(b, 'title')),
    url: plain(pick(b, 'link')),
    summary: plain(pick(b, 'description') || pick(b, 'content:encoded')),
    date: isoDate(pick(b, 'pubDate') || pick(b, 'dc:date'))
  })).filter(x => x.title && /^https?:\/\//.test(x.url));
}

function parseInrs(html) {
  const out = [];
  const re = /<a href="([^"]+)"[^>]*class="tuile_lien"[^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of String(html).matchAll(re)) {
    const href = m[1];
    const inner = m[2];
    const title = plain((inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '');
    const dateText = plain((inner.match(/class="[^"]*cartouche_date[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
    const summary = plain((inner.match(/class="description_refonte"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
    if (!title) continue;
    const url = href.startsWith('http') ? href : 'https://www.inrs.fr' + (href.startsWith('/') ? href : '/' + href);
    out.push({ title, url, summary, date: isoDate(dateText) });
  }
  return out;
}

function inrsTheme(it) {
  const title = it.title.toLowerCase();
  const both = (it.title + ' ' + it.summary).toLowerCase();
  if (/juridique|texte officiel|bulletin d.actualit|décret|arrêté|loi |code du travail|convention collective/.test(title)) return 'Réglementation';
  if (/^\[recherche\]|rapport|revue|magazine|numéro|webinaire|brochure|guide|dossier|podcast|vidéo|big data|prospective/.test(title)) return 'Ressources & recherche';
  if (/enseignement supérieur|partenariat/.test(title)) return 'Actualités INRS';
  if (/éco-anxiété|santé mentale|psychosocial|\brps\b|stress|harcèlement|bien-être|endométriose/.test(both)) return 'Santé & RPS';
  if (/méthanisation|compostage|biodéchet|déchet|climat|énergie|carbone|pollution|pfas|biodiversité|\beau\b|\bair\b|\bsol\b|environnement/.test(title)) return 'Environnement';
  if (/risque|prévention|accident|chute|machine|chimique|biologique|bruit|vibration|manutention|\btms\b|incendie|explosion|électri|hauteur|confin|\bepi\b|toxique|exposition|poussière|bureau/.test(both)) return 'Risques & prévention';
  return 'Actualités INRS';
}

function oshaTheme(it) {
  const t = (it.title + ' ' + it.summary).toLowerCase();
  if (/santé mentale|psychosocial|stress|harcèlement|violence|bien-être|mental|discrimination/.test(t)) return 'Santé mentale & RPS';
  if (/consultation|enquête|données|statistique|sondage|osh pulse|survey/.test(t)) return 'Données & enquêtes';
  if (/outil|oira|guide|publication|rapport|summary|prévenir|prévention|risques?|sécurité et santé/.test(t)) return 'Outils & prévention';
  return 'Actualités européennes';
}

function ministryRelevant(it) {
  const t = it.title;
  return /(amiante|risques? professionnels?|risques? industriels?|risques? psychosociaux?|prévention|santé au travail|sécurité au travail|accident du travail|maladie professionnelle|conditions? de travail|harcèlement|violences? au travail|santé mentale|\bRPS\b|pénibilité|\bDUERP\b|exposition|environnement|climat|transition écologique|\bRSE\b|responsabilité sociétale)/i.test(t);
}

async function load(file, url) {
  if (LOCAL) return fs.readFile(file || path.join(LOCAL, 'missing'), 'utf8');
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; VeilleQHSE/1.0; +https://lesouiri78711.github.io/qhse/)',
      'Accept': 'application/rss+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.5'
    },
    signal: AbortSignal.timeout(25000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

let previous = { items: [] };
try { previous = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch (_) {}

const previousItems = Array.isArray(previous.items) ? previous.items : [];
const report = [];
const fresh = [];

async function collect(id, loader) {
  try {
    const raw = await loader();
    const items = raw.map(it => ({
      id: id + '-' + hash(it.url),
      sourceId: id,
      source: SOURCES[id].name,
      title: it.title,
      url: it.url,
      date: it.date || '',
      summary: shorten(it.summary),
      theme: id === 'inrs' ? inrsTheme(it) : id === 'osha' ? oshaTheme(it) : 'Droit du travail'
    })).filter(it => id !== 'travail' || ministryRelevant(it));
    if (!items.length) throw new Error('aucun article retenu');
    fresh.push(...items);
    report.push({ id, name: SOURCES[id].name, status: 'ok', count: items.length });
  } catch (e) {
    const kept = previousItems.filter(it => it.sourceId === id);
    fresh.push(...kept);
    report.push({ id, name: SOURCES[id].name, status: kept.length ? 'cache' : 'erreur', count: kept.length, message: String(e.message || e) });
  }
}

await collect('inrs', async () => parseInrs(await load(path.join(LOCAL, SOURCES.inrs.local), SOURCES.inrs.page)));
await collect('osha', async () => parseRss(await load(path.join(LOCAL, SOURCES.osha.local), 'https://osha.europa.eu/fr/rss.xml')));
await collect('travail', async () => parseRss(await load(path.join(LOCAL, SOURCES.travail.local), 'https://travail-emploi.gouv.fr/rss.xml')));

const seen = new Set();
const items = fresh.filter(it => { if (!it.url || seen.has(it.url)) return false; seen.add(it.url); return true; })
  .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.title.localeCompare(b.title, 'fr'));

const payload = {
  updatedAt: new Date().toISOString(),
  generator: 'Veille QHSE · socle public gratuit',
  report,
  items
};
await fs.writeFile(OUT, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log('Veille QHSE : ' + items.length + ' sujets · ' + report.map(r => r.name + ':' + r.status + '(' + r.count + ')').join(' · '));
