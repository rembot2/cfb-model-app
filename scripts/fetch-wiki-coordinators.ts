import fs from 'node:fs';
import path from 'node:path';

const WIKI_API = 'https://en.wikipedia.org/w/api.php';
const USER_AGENT = 'CFBModelApp/1.0 (https://github.com/rembot2/cfb-model-app; local-research-script) node-fetch';
const OUT_DIR = path.join(process.cwd(), '.cache', 'wiki');
const CFBD_CACHE_DIR = path.join(process.cwd(), '.cache', 'cfbd');
const SEASONS = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const DELAY_MS = 450;

type CoordinatorRecord = {
  season: number;
  team: string;
  wikiTitle: string;
  hcNames: string[];
  hcIds: string[];
  ocNames: string[];
  ocIds: string[];
  dcNames: string[];
  dcIds: string[];
  offScheme: string | null;
  defScheme: string | null;
  ocSource: 'infobox' | 'staff_section' | 'missing';
  dcSource: 'infobox' | 'staff_section' | 'missing';
  hasInterimOc: boolean;
  hasInterimDc: boolean;
  cfbdHcNames: string[];
  hcMatchesCfbd: boolean | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const TEAM_ALIASES: Record<string, string> = {
  'ole miss rebels': 'Ole Miss',
  'mississippi rebels': 'Ole Miss',
  'ole miss': 'Ole Miss',
  'pitt panthers': 'Pittsburgh',
  'pittsburgh panthers': 'Pittsburgh',
  'pitt': 'Pittsburgh',
  'utsa roadrunners': 'UTSA',
  'texas-san antonio roadrunners': 'UTSA',
  'texas–san antonio roadrunners': 'UTSA',
  'miami hurricanes': 'Miami',
  'miami (fl) hurricanes': 'Miami',
  'miami (fl)': 'Miami',
  'miami redhawks': 'Miami (OH)',
  'miami (oh) redhawks': 'Miami (OH)',
  'miami (oh)': 'Miami (OH)',
  'louisiana–monroe warhawks': 'UL Monroe',
  'louisiana-monroe warhawks': 'UL Monroe',
  'louisiana-monroe': 'UL Monroe',
  'louisiana–monroe': 'UL Monroe',
  'ul monroe warhawks': 'UL Monroe',
  'louisiana ragin cajuns': 'Louisiana',
  "louisiana ragin' cajuns": 'Louisiana',
  'louisiana–lafayette ragin cajuns': 'Louisiana',
  'louisiana-lafayette ragin cajuns': 'Louisiana',
  'louisiana-lafayette': 'Louisiana',
  'uconn huskies': 'UConn',
  'connecticut huskies': 'UConn',
  'connecticut': 'UConn',
  'umass minutemen': 'Massachusetts',
  'massachusetts minutemen': 'Massachusetts',
  'appalachian state mountaineers': 'App State',
  'appalachian state': 'App State',
  'app state mountaineers': 'App State',
  'hawaii rainbow warriors': "Hawai'i",
  "hawai'i rainbow warriors": "Hawai'i",
  'hawaiʻi rainbow warriors': "Hawai'i",
  'hawaii': "Hawai'i",
  'hawaiʻi': "Hawai'i",
  'southern miss golden eagles': 'Southern Miss',
  'southern mississippi golden eagles': 'Southern Miss',
  'southern mississippi': 'Southern Miss',
  'nc state wolfpack': 'NC State',
  'north carolina state wolfpack': 'NC State',
  'north carolina state': 'NC State',
  'fiu panthers': 'Florida International',
  'florida international panthers': 'Florida International',
  'fau owls': 'Florida Atlantic',
  'florida atlantic owls': 'Florida Atlantic',
  'niu huskies': 'Northern Illinois',
  'northern illinois huskies': 'Northern Illinois',
  'wku hilltoppers': 'Western Kentucky',
  'western kentucky hilltoppers': 'Western Kentucky',
  'mtsu blue raiders': 'Middle Tennessee',
  'middle tennessee blue raiders': 'Middle Tennessee',
  'middle tennessee state blue raiders': 'Middle Tennessee',
  'sam houston state bearkats': 'Sam Houston',
  'sam houston bearkats': 'Sam Houston',
  'sam houston state': 'Sam Houston',
  'jax state gamecocks': 'Jacksonville State',
  'jacksonville state gamecocks': 'Jacksonville State',
  'san jose state spartans': 'San José State',
  'san josé state spartans': 'San José State',
  'san jose state': 'San José State',
  'cal golden bears': 'California',
  'california golden bears': 'California',
  'usc trojans': 'USC',
  'southern california trojans': 'USC',
  'ucf knights': 'UCF',
  'central florida knights': 'UCF',
  'usf bulls': 'South Florida',
  'south florida bulls': 'South Florida',
  'lsu tigers': 'LSU',
  'tcu horned frogs': 'TCU',
  'smu mustangs': 'SMU',
  'byu cougars': 'BYU',
  'unlv rebels': 'UNLV',
  'uab blazers': 'UAB',
  'utep miners': 'UTEP',
  'army black knights': 'Army',
  'navy midshipmen': 'Navy',
  'air force falcons': 'Air Force',
  'texas a&m aggies': 'Texas A&M',
  'bowling green falcons': 'Bowling Green',
  'bowling green state falcons': 'Bowling Green',
  'central michigan chippewas': 'Central Michigan',
  'eastern michigan eagles': 'Eastern Michigan',
  'western michigan broncos': 'Western Michigan',
  'louisiana tech bulldogs': 'Louisiana Tech',
  'new mexico state aggies': 'New Mexico State',
  'missouri state bears': 'Missouri State',
  'delaware fightin blue hens': 'Delaware',
  "delaware fightin' blue hens": 'Delaware',
  'coastal carolina chanticleers': 'Coastal Carolina',
  'georgia southern eagles': 'Georgia Southern',
  'georgia state panthers': 'Georgia State',
  'texas state bobcats': 'Texas State',
  'ball state cardinals': 'Ball State',
  'kent state golden flashes': 'Kent State',
  'boise state broncos': 'Boise State',
  'fresno state bulldogs': 'Fresno State',
  'colorado state rams': 'Colorado State',
  'utah state aggies': 'Utah State',
  'nevada wolf pack': 'Nevada',
  'oregon state beavers': 'Oregon State',
  'washington state cougars': 'Washington State',
  'oklahoma state cowboys': 'Oklahoma State',
  'kansas state wildcats': 'Kansas State',
  'iowa state cyclones': 'Iowa State',
  'florida state seminoles': 'Florida State',
  'michigan state spartans': 'Michigan State',
  'penn state nittany lions': 'Penn State',
  'ohio state buckeyes': 'Ohio State',
  'arizona state sun devils': 'Arizona State',
  'mississippi state bulldogs': 'Mississippi State',
  'arkansas state red wolves': 'Arkansas State',
  'james madison dukes': 'James Madison',
  'old dominion monarchs': 'Old Dominion',
  'kennesaw state owls': 'Kennesaw State',
  'liberty flames': 'Liberty',
  'east carolina pirates': 'East Carolina',
  'south carolina gamecocks': 'South Carolina',
  'north carolina tar heels': 'North Carolina',
  'wake forest demon deacons': 'Wake Forest',
  'boston college eagles': 'Boston College',
  'georgia tech yellow jackets': 'Georgia Tech',
  'virginia tech hokies': 'Virginia Tech',
  'west virginia mountaineers': 'West Virginia',
  'south alabama jaguars': 'South Alabama',
  'north texas mean green': 'North Texas',
  'notre dame fighting irish': 'Notre Dame',
  'texas tech red raiders': 'Texas Tech',
  'charlotte 49ers': 'Charlotte',
  'umass': 'Massachusetts',
  'uconn': 'UConn',
  'utsa': 'UTSA',
  'ul monroe': 'UL Monroe',
  'louisiana': 'Louisiana',
  'fiu': 'Florida International'
};

const FIRST_NAME_MAP: Record<string, string> = {
  mike: 'michael',
  bill: 'william',
  billy: 'william',
  will: 'william',
  bob: 'robert',
  bobby: 'robert',
  rob: 'robert',
  robbie: 'robert',
  jim: 'james',
  jimmy: 'james',
  tom: 'thomas',
  tommy: 'thomas',
  dave: 'david',
  chris: 'christopher',
  matt: 'matthew',
  jeff: 'jeffrey',
  joe: 'joseph',
  joey: 'joseph',
  pat: 'patrick',
  greg: 'gregory',
  tony: 'anthony',
  tim: 'timothy',
  andy: 'andrew',
  drew: 'andrew',
  steve: 'steven',
  stephen: 'steven',
  jon: 'jonathan',
  nick: 'nicholas',
  alex: 'alexander',
  dan: 'daniel',
  danny: 'daniel',
  josh: 'joshua',
  ben: 'benjamin',
  sam: 'samuel',
  charlie: 'charles',
  chuck: 'charles',
  ed: 'edward',
  eddie: 'edward',
  ken: 'kenneth',
  kenny: 'kenneth',
  rick: 'richard',
  ricky: 'richard',
  rich: 'richard',
  ron: 'ronald',
  larry: 'lawrence',
  jerry: 'gerald',
  terry: 'terrence',
  mattie: 'matthew',
  zach: 'zachary',
  zack: 'zachary',
  jake: 'jacob',
  nate: 'nathan',
  phil: 'phillip',
  phillip: 'phillip',
  sonny: 'sonny',
  kirby: 'kirby',
  pj: 'pj'
};

const DIRECT_PAGE_FALLBACKS: Record<string, string> = {
  '2021|Colorado': '2021 Colorado Buffaloes football team'
};

export function toCoachId(name: string, linkTarget?: string | null): string {
  // If link target has a disambiguating parenthetical (e.g. "Tim Beck (American football, born 1964)"),
  // preserve it inside the slug so coaches sharing a name stay separate.
  if (linkTarget && /\([^)]+\)/.test(linkTarget)) {
    const disambig = linkTarget
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/american football,?\s*/g, '')
      .replace(/coach,?\s*/g, '')
      .replace(/[^a-z0-9\s-]/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    if (disambig) return disambig;
  }

  const cleaned = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s.-]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\.?$/g, '')
    .replace(/[.-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length >= 2 && FIRST_NAME_MAP[parts[0]]) {
    parts[0] = FIRST_NAME_MAP[parts[0]];
  }
  return parts.join('-');
}

function normTeamKey(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ʻ/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/’/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function loadCfbdTeamsAndCoaches(season: number) {
  const coachesRaw: any[] = JSON.parse(fs.readFileSync(path.join(CFBD_CACHE_DIR, `coaches-${season}.json`), 'utf8'));
  const byTeam = new Map<string, string[]>();
  for (const coach of coachesRaw) {
    const fullName = `${String(coach.firstName || '').trim()} ${String(coach.lastName || '').trim()}`.trim();
    if (!fullName) continue;
    for (const s of (coach.seasons || [])) {
      const yr = Number(s.year ?? s.season);
      const school = String(s.school || '').trim();
      if (yr !== season || !school) continue;
      if (!byTeam.has(school)) byTeam.set(school, []);
      if (!byTeam.get(school)!.includes(fullName)) byTeam.get(school)!.push(fullName);
    }
  }
  return byTeam;
}

function mapWikiTitleToCfbdTeam(wikiTitle: string, season: number, cfbdTeams: string[]): string | null {
  const stripped = wikiTitle
    .replace(new RegExp(`^${season}\\s+`), '')
    .replace(/\s+football team$/i, '')
    .trim();
  const key = normTeamKey(stripped);

  if (TEAM_ALIASES[key]) {
    const target = TEAM_ALIASES[key];
    if (cfbdTeams.includes(target)) return target;
    return target;
  }

  // Exact match on CFBD team name
  for (const t of cfbdTeams) {
    if (normTeamKey(t) === key) return t;
  }

  // Prefix match (longest CFBD team name wins, e.g. "Ohio State Buckeyes" -> "Ohio State")
  const sortedTeams = [...cfbdTeams].sort((a, b) => b.length - a.length);
  for (const t of sortedTeams) {
    const tk = normTeamKey(t);
    if (key.startsWith(`${tk} `) || key === tk) return t;
  }

  // Fallback for Miami (FL) vs Miami (OH)
  if (key.includes('redhawks') && cfbdTeams.includes('Miami (OH)')) return 'Miami (OH)';
  if (key.includes('hurricanes') && cfbdTeams.includes('Miami')) return 'Miami';

  return null;
}

async function wikiFetch(params: Record<string, string>, attempt = 0): Promise<any> {
  const qs = new URLSearchParams({ ...params, format: 'json', formatversion: '2' });
  const res = await fetch(`${WIKI_API}?${qs.toString()}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
  });
  if ((res.status === 429 || res.status === 503) && attempt < 5) {
    const retryAfter = Number(res.headers.get('retry-after')) || 0;
    const waitMs = Math.max(retryAfter * 1000, 2000 * Math.pow(2, attempt));
    console.warn(`Wiki ${res.status}, backing off ${Math.round(waitMs / 1000)}s (attempt ${attempt + 1}/5)...`);
    await sleep(waitMs);
    return wikiFetch(params, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`Wiki API ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function getCategoryMembers(cmtitle: string, cmtype: 'subcat' | 'page'): Promise<string[]> {
  const titles: string[] = [];
  let cmcontinue: string | undefined;
  do {
    const params: Record<string, string> = {
      action: 'query',
      list: 'categorymembers',
      cmtitle,
      cmtype,
      cmlimit: '500'
    };
    if (cmcontinue) params.cmcontinue = cmcontinue;
    const json = await wikiFetch(params);
    await sleep(DELAY_MS);
    const members = json?.query?.categorymembers || [];
    for (const m of members) {
      if (m.title) titles.push(String(m.title));
    }
    cmcontinue = json?.continue?.cmcontinue;
  } while (cmcontinue);
  return titles;
}

function isConferenceSubcat(title: string, season: number): boolean {
  const t = title.toLowerCase();
  if (!t.includes(String(season))) return false;
  if (!t.includes('football') && !t.includes('independents')) return false;
  const exclude = [
    'bowl', 'playoff', 'ranking', 'poll', 'draft', 'recruit', 'award', 'template',
    'stadium', 'uniform', 'all-', 'rivalr', 'spring', 'media', 'schedule', 'roster',
    'transfer', 'heisman', 'classic', 'kickoff', 'postseason', 'international',
    'national championship', 'seasons', 'overview', 'by conference', 'statistics'
  ];
  if (exclude.some((bad) => t.includes(bad))) return false;
  return true;
}

async function fetchTeamPagesForSeason(season: number): Promise<string[]> {
  const rootCat = `Category:${season}_NCAA_Division_I_FBS_football_season`;
  const subcats = await getCategoryMembers(rootCat, 'subcat');
  const rootPages = await getCategoryMembers(rootCat, 'page');
  const confSubcats = subcats.filter((s) => isConferenceSubcat(s, season));
  const pageRegex = new RegExp(`^${season} .+ football team$`);
  const pages = new Set<string>(rootPages.filter((p) => pageRegex.test(p)));

  for (const sub of confSubcats) {
    const members = await getCategoryMembers(sub, 'page');
    for (const m of members) {
      if (pageRegex.test(m)) pages.add(m);
    }
  }
  return [...pages].sort();
}

async function fetchWikitextBatch(titles: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const batchSize = 50;
  for (let i = 0; i < titles.length; i += batchSize) {
    const chunk = titles.slice(i, i + batchSize);
    const json = await wikiFetch({
      action: 'query',
      prop: 'revisions',
      rvprop: 'content',
      rvslots: 'main',
      redirects: '1',
      titles: chunk.join('|')
    });
    await sleep(DELAY_MS);

    const redirects = new Map<string, string>();
    for (const r of (json?.query?.redirects || [])) {
      redirects.set(r.from, r.to);
    }
    const contentByTitle = new Map<string, string>();
    for (const p of (json?.query?.pages || [])) {
      const content = p?.revisions?.[0]?.slots?.main?.content;
      if (typeof content === 'string' && p.title) {
        contentByTitle.set(String(p.title), content);
      }
    }
    for (const orig of chunk) {
      const resolved = redirects.get(orig) || orig;
      const content = contentByTitle.get(resolved) || contentByTitle.get(orig);
      if (content) out.set(orig, content);
    }
  }
  return out;
}

/** Extracts top-level key=value parameters from {{Infobox college sports team season ...}} using brace depth. */
function parseInfoboxParams(wikitext: string): Record<string, string> {
  const startMatch = wikitext.match(/\{\{\s*Infobox\s+college\s+sports\s+team\s+season\b/i);
  if (!startMatch || startMatch.index === undefined) return {};

  let i = startMatch.index;
  let depth = 0;
  let end = -1;
  while (i < wikitext.length) {
    const two = wikitext.slice(i, i + 2);
    if (two === '{{') {
      depth++;
      i += 2;
      continue;
    }
    if (two === '}}') {
      depth--;
      i += 2;
      if (depth === 0) {
        end = i - 2;
        break;
      }
      continue;
    }
    i++;
  }
  if (end < 0) return {};

  const body = wikitext.slice(startMatch.index + startMatch[0].length, end);
  // Split on top-level '|' outside {{...}} and [[...]]
  const parts: string[] = [];
  let buf = '';
  let bDepth = 0;
  let lDepth = 0;
  for (let k = 0; k < body.length; k++) {
    const two = body.slice(k, k + 2);
    if (two === '{{') { bDepth++; buf += two; k++; continue; }
    if (two === '}}') { bDepth = Math.max(0, bDepth - 1); buf += two; k++; continue; }
    if (two === '[[') { lDepth++; buf += two; k++; continue; }
    if (two === ']]') { lDepth = Math.max(0, lDepth - 1); buf += two; k++; continue; }
    if (body[k] === '|' && bDepth === 0 && lDepth === 0) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += body[k];
  }
  if (buf) parts.push(buf);

  const params: Record<string, string> = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase().replace(/\s+/g, '_');
    const val = part.slice(eq + 1).trim();
    if (key) params[key] = val;
  }
  return params;
}

function cleanPlainText(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref\b[^>]*\/>/gi, '')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/''+/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type ParsedCoachEntry = {
  name: string;
  id: string;
  linkTarget: string | null;
};

function parseCoachList(raw: string | undefined): { names: string[]; ids: string[]; entries: ParsedCoachEntry[]; hasInterim: boolean } {
  if (!raw) return { names: [], ids: [], entries: [], hasInterim: false };
  let s = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref\b[^>]*\/>/gi, '');

  const hasInterim = /\b(interim|acting)\b/i.test(s);

  // Unwrap list templates (ubl, unbulleted list, plainlist, hlist, flatlist, br separated entries)
  for (let pass = 0; pass < 4; pass++) {
    s = s.replace(/\{\{\s*(?:ubl|unbulleted\s*list|hlist|flatlist|br\s*separated\s*entries|ublist)\s*\|([^{}]*)\}\}/gi, (_m, inner) => {
      return inner.split('|').filter((p: string) => !/^(?:class|style|list_style|item_style)\s*=/i.test(p.trim())).join('\n');
    });
    s = s.replace(/\{\{\s*plainlist\s*\|([^{}]*)\}\}/gi, (_m, inner) => inner.replace(/^\s*\*/gm, '\n'));
    s = s.replace(/\{\{\s*(?:nowrap|small|abbr|tooltip|efn|note)\s*\|([^{}]*)\}\}/gi, (_m, inner) => {
      const t = inner.split('|')[0];
      return /efn|note/i.test(_m.slice(0, 12)) ? '' : t;
    });
  }
  // Remove remaining templates like {{efn|...}} or {{nbsp}}
  s = s.replace(/\{\{[^{}]*\}\}/g, ' ');
  // Normalize line breaks
  s = s.replace(/<br\s*\/?>/gi, '\n');

  // Preserve Wikipedia link targets via safe tokens BEFORE stripping parentheticals,
  // so "(American football, born 1964)" inside [[Target|Display]] is kept while
  // "(1st season; first 6 games)" outside links is stripped cleanly before splitting on ';'!
  const linkTargets = new Map<string, { target: string; display: string }>();
  let tokIdx = 0;
  s = s.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_m, target, display) => {
    const tok = `WIKILINK_${tokIdx++}_TOK`;
    linkTargets.set(tok, { target: String(target).trim(), display: String(display).trim() });
    return tok;
  });
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, target) => {
    const t = String(target).trim();
    const display = t.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const tok = `WIKILINK_${tokIdx++}_TOK`;
    linkTargets.set(tok, { target: t, display });
    return tok;
  });

  // Strip parenthetical annotations (including those containing ';') BEFORE splitting on ';'
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/\[[^\]]*\]/g, ' ');

  // Split multiple coaches separated by newlines, ';', ' / ', or ' and ' between links
  s = s.replace(/(WIKILINK_\d+_TOK)\s*(?:,|\/|;|\band\b)\s*(WIKILINK_\d+_TOK)/gi, '$1\n$2');

  const rawItems = s
    .split(/\n|;|\s+\/\s+/)
    .flatMap((line) => line.split(/^\s*\*+\s*/))
    .map((line) => line.trim())
    .filter(Boolean);

  const entries: ParsedCoachEntry[] = [];
  const junk = /^(tbd|tba|vacant|none|n\/a|unknown|\?|—|-|co-?oc|co-?dc|oc|dc|interim|head coach|offensive coordinator|defensive coordinator|vacated|to be determined|to be announced)$/i;

  for (let item of rawItems) {
    let linkTarget: string | null = null;
    const tokMatch = item.match(/WIKILINK_\d+_TOK/);
    if (tokMatch) {
      const info = linkTargets.get(tokMatch[0]);
      if (info) {
        linkTarget = info.target;
        item = item.replace(tokMatch[0], info.display);
      }
    }
    item = item.replace(/WIKILINK_\d+_TOK/g, (m) => linkTargets.get(m)?.display || '');

    item = item
      .replace(/''+/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/<[^>]+>/g, ' ')
      .replace(/^[–—•*-]+\s*/, '')
      .replace(/\s*[-–—:]\s*(?:interim|acting|co-?oc|co-?dc|offensive|defensive|passing|rushing|qb|wr|rb|ol|dl|lb|db|cb|s|special teams|assistant|associate|games?\s+\d+).*$/i, '')
      .replace(/\s+/g, ' ')
      .replace(/[,.;:]+$/, '')
      .trim();

    if (!item || item.length < 4 || item.length > 48) continue;
    if (junk.test(item)) continue;
    if (/^\d+$/.test(item)) continue;
    if (/^(co-?|interim|acting)\b/i.test(item) && item.split(' ').length <= 2) continue;
    item = item.replace(/^(?:interim|acting|co-?oc|co-?dc)\s+/i, '').trim();
    if (item.split(' ').length < 2) continue;

    const id = toCoachId(item, linkTarget);
    if (!id) continue;
    if (!entries.some((e) => e.id === id)) {
      entries.push({ name: item, id, linkTarget });
    }
  }

  return {
    names: entries.map((e) => e.name),
    ids: entries.map((e) => e.id),
    entries,
    hasInterim
  };
}

function parseStaffSectionFallback(wikitext: string): {
  ocEntries: ParsedCoachEntry[];
  dcEntries: ParsedCoachEntry[];
  hasInterimOc: boolean;
  hasInterimDc: boolean;
} {
  const secMatch = wikitext.match(/==+\s*Coaching\s+staff\s*==+([\s\S]*?)(?:\n==[^=]|$)/i);
  if (!secMatch) return { ocEntries: [], dcEntries: [], hasInterimOc: false, hasInterimDc: false };
  const section = secMatch[1];

  const ocEntries: ParsedCoachEntry[] = [];
  const dcEntries: ParsedCoachEntry[] = [];
  let hasInterimOc = false;
  let hasInterimDc = false;

  for (const line of section.split('\n')) {
    if (!/^\s*\*/.test(line)) continue;
    const isOc = /\boffensive\s+coordinator\b/i.test(line);
    const isDc = /\bdefensive\s+coordinator\b/i.test(line);
    if (!isOc && !isDc) continue;
    const linkMatch = line.match(/\[\[[^\]]+\]\]/);
    const candidate = linkMatch ? linkMatch[0] : line.replace(/^\s*\*+/, '').split(/[-–—:]/)[0];
    const parsed = parseCoachList(candidate);
    if (isOc) {
      if (/\binterim|acting\b/i.test(line)) hasInterimOc = true;
      for (const e of parsed.entries) if (!ocEntries.some((x) => x.id === e.id)) ocEntries.push(e);
    }
    if (isDc) {
      if (/\binterim|acting\b/i.test(line)) hasInterimDc = true;
      for (const e of parsed.entries) if (!dcEntries.some((x) => x.id === e.id)) dcEntries.push(e);
    }
  }

  const rows = section.split(/\|-/);
  for (const row of rows) {
    const cells = row
      .split(/\n\|(?![-}])|\|\|/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length < 2) continue;
    const rowText = cells.join(' | ');
    const isOc = /\boffensive\s+coordinator\b/i.test(rowText);
    const isDc = /\bdefensive\s+coordinator\b/i.test(rowText);
    if (!isOc && !isDc) continue;
    const nameCell = cells[0].replace(/^!?\s*/, '');
    const parsed = parseCoachList(nameCell);
    if (isOc && !/coordinator/i.test(nameCell)) {
      if (/\binterim|acting\b/i.test(rowText)) hasInterimOc = true;
      for (const e of parsed.entries) if (!ocEntries.some((x) => x.id === e.id)) ocEntries.push(e);
    }
    if (isDc && !/coordinator/i.test(nameCell)) {
      if (/\binterim|acting\b/i.test(rowText)) hasInterimDc = true;
      for (const e of parsed.entries) if (!dcEntries.some((x) => x.id === e.id)) dcEntries.push(e);
    }
  }

  return { ocEntries, dcEntries, hasInterimOc, hasInterimDc };
}

function hcMatches(parsedIds: string[], cfbdNames: string[]): boolean | null {
  if (!cfbdNames.length || !parsedIds.length) return null;
  const cfbdIds = cfbdNames.map((name) => toCoachId(name));
  for (const pid of parsedIds) {
    if (cfbdIds.includes(pid)) return true;
    const pLast = pid.split('-').slice(-1)[0];
    if (pLast && cfbdIds.some((cid) => cid.split('-').slice(-1)[0] === pLast)) return true;
  }
  return false;
}

function mergeCoachParams(params: Record<string, string>, keys: string[]) {
  const entries: ParsedCoachEntry[] = [];
  let hasInterim = false;
  for (const k of keys) {
    if (!params[k]) continue;
    const p = parseCoachList(params[k]);
    if (p.hasInterim) hasInterim = true;
    for (const e of p.entries) {
      if (!entries.some((x) => x.id === e.id)) entries.push(e);
    }
  }
  return { entries, names: entries.map((e) => e.name), ids: entries.map((e) => e.id), hasInterim };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const records: CoordinatorRecord[] = [];
  const coverageBySeason: Record<string, any> = {};

  for (const season of SEASONS) {
    console.log(`\n=== Season ${season} ===`);
    const cfbdCoachMap = loadCfbdTeamsAndCoaches(season);
    const expectedTeams = [...cfbdCoachMap.keys()].sort();
    const pages = await fetchTeamPagesForSeason(season);

    // Direct title fallback for known missing pages (e.g. 2021 Colorado Buffaloes)
    for (const team of expectedTeams) {
      const fb = DIRECT_PAGE_FALLBACKS[`${season}|${team}`];
      if (fb && !pages.includes(fb)) {
        console.log(`Adding direct-title fallback for ${season} ${team}: ${fb}`);
        pages.push(fb);
      }
    }
    console.log(`Discovered ${pages.length} Wikipedia pages (CFBD teams: ${expectedTeams.length})`);

    const wikitexts = await fetchWikitextBatch(pages);
    const matchedTeams = new Set<string>();
    const unmappedPages: string[] = [];
    let ocFilled = 0;
    let dcFilled = 0;
    let hcChecked = 0;
    let hcMatched = 0;

    for (const wikiTitle of pages) {
      const cfbdTeam = mapWikiTitleToCfbdTeam(wikiTitle, season, expectedTeams);
      if (!cfbdTeam) {
        unmappedPages.push(wikiTitle);
        continue;
      }
      if (matchedTeams.has(cfbdTeam)) continue;

      const text = wikitexts.get(wikiTitle);
      if (!text) continue;
      matchedTeams.add(cfbdTeam);

      const params = parseInfoboxParams(text);
      const hc = mergeCoachParams(params, ['head_coach', 'head_coach2', 'head_coach3']);
      const ocInfobox = mergeCoachParams(params, ['off_coach', 'off_coach2', 'off_coach3', 'cooff_coach', 'co_off_coach']);
      const dcInfobox = mergeCoachParams(params, ['def_coach', 'def_coach2', 'def_coach3', 'codef_coach', 'co_def_coach']);

      let ocEntries = ocInfobox.entries;
      let dcEntries = dcInfobox.entries;
      let ocSource: CoordinatorRecord['ocSource'] = ocEntries.length ? 'infobox' : 'missing';
      let dcSource: CoordinatorRecord['dcSource'] = dcEntries.length ? 'infobox' : 'missing';
      let hasInterimOc = ocInfobox.hasInterim;
      let hasInterimDc = dcInfobox.hasInterim;

      if (!ocEntries.length || !dcEntries.length) {
        const fallback = parseStaffSectionFallback(text);
        if (!ocEntries.length && fallback.ocEntries.length) {
          ocEntries = fallback.ocEntries;
          ocSource = 'staff_section';
          hasInterimOc = fallback.hasInterimOc;
        }
        if (!dcEntries.length && fallback.dcEntries.length) {
          dcEntries = fallback.dcEntries;
          dcSource = 'staff_section';
          hasInterimDc = fallback.hasInterimDc;
        }
      }

      const ocNames = ocEntries.map((e) => e.name);
      const ocIds = ocEntries.map((e) => e.id);
      const dcNames = dcEntries.map((e) => e.name);
      const dcIds = dcEntries.map((e) => e.id);

      if (ocNames.length) ocFilled++;
      if (dcNames.length) dcFilled++;

      const cfbdHcNames = cfbdCoachMap.get(cfbdTeam) || [];
      const hcIds = hc.ids;
      const matched = hcMatches(hcIds, cfbdHcNames);
      if (matched !== null) {
        hcChecked++;
        if (matched) hcMatched++;
      }

      records.push({
        season,
        team: cfbdTeam,
        wikiTitle,
        hcNames: hc.names,
        hcIds,
        ocNames,
        ocIds,
        dcNames,
        dcIds,
        offScheme: params.off_scheme ? cleanPlainText(params.off_scheme) || null : null,
        defScheme: params.def_scheme ? cleanPlainText(params.def_scheme) || null : null,
        ocSource,
        dcSource,
        hasInterimOc,
        hasInterimDc,
        cfbdHcNames,
        hcMatchesCfbd: matched
      });
    }

    const missingTeams = expectedTeams.filter((t) => !matchedTeams.has(t));
    coverageBySeason[season] = {
      expectedFbs: expectedTeams.length,
      matchedFbs: matchedTeams.size,
      matchPct: expectedTeams.length ? Math.round((matchedTeams.size / expectedTeams.length) * 1000) / 10 : 0,
      ocFilled,
      ocPct: matchedTeams.size ? Math.round((ocFilled / matchedTeams.size) * 1000) / 10 : 0,
      dcFilled,
      dcPct: matchedTeams.size ? Math.round((dcFilled / matchedTeams.size) * 1000) / 10 : 0,
      hcChecked,
      hcMatched,
      hcMatchPct: hcChecked ? Math.round((hcMatched / hcChecked) * 1000) / 10 : 0,
      missingTeams,
      unmappedPages
    };
    console.log(JSON.stringify({
      season,
      matched: `${matchedTeams.size}/${expectedTeams.length}`,
      oc: `${ocFilled}/${matchedTeams.size} (${coverageBySeason[season].ocPct}%)`,
      dc: `${dcFilled}/${matchedTeams.size} (${coverageBySeason[season].dcPct}%)`,
      hcMatch: `${hcMatched}/${hcChecked} (${coverageBySeason[season].hcMatchPct}%)`,
      missing: missingTeams.length
    }));
  }

  fs.writeFileSync(path.join(OUT_DIR, 'coordinators_2019_2026.json'), JSON.stringify(records, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'coverage_report.json'), JSON.stringify({
    fetchedAt: new Date().toISOString(),
    totalRecords: records.length,
    bySeason: coverageBySeason
  }, null, 2));
  console.log(`\nSaved ${records.length} coordinator records to .cache/wiki/coordinators_2019_2026.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
