import Parser from 'rss-parser';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import { toPlainText } from './plain-text.js';
import { getSourceName } from './sources.js';

// Many newsrooms bot-filter default node/rss-parser agents. A realistic browser
// UA is not a circumvention — feeds are published for syndication — it just stops
// lazy CDN rules from dropping us. 403/429 responses are tolerated per-feed and
// summarised at the end rather than failing the run.
const parser = new Parser({
  timeout: 8000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*',
  },
});

// Feed definitions. Each feed has a URL and a category mapping.
// Add more feeds here as needed.
const BBC_FEEDS = [
  { url: 'https://feeds.bbci.co.uk/news/rss.xml', category: 'General' },
  { url: 'https://feeds.bbci.co.uk/news/uk/rss.xml', category: 'General' },
  { url: 'https://feeds.bbci.co.uk/news/world/rss.xml', category: 'World' },
  { url: 'https://feeds.bbci.co.uk/news/business/rss.xml', category: 'Business' },
  { url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', category: 'Technology' },
  { url: 'https://feeds.bbci.co.uk/news/health/rss.xml', category: 'Health' },
  { url: 'https://feeds.bbci.co.uk/news/politics/rss.xml', category: 'Politics' },
  { url: 'https://feeds.bbci.co.uk/news/education/rss.xml', category: 'Education' },
  // { url: 'https://feeds.bbci.co.uk/sport/rss.xml', category: 'Sports' }, // disabled — re-enable if needed
];

const GAMING_FEEDS = [
  { url: 'https://www.eurogamer.net/feed/news', category: 'Gaming', maxItems: 20 },
  { url: 'https://kotaku.com/feed', category: 'Gaming' },
  { url: 'https://videogameschronicle.com/feed/', category: 'Gaming' },
  { url: 'https://insider-gaming.com/feed/', category: 'Gaming' },
  { url: 'https://www.trueachievements.com/feed/all', category: 'Gaming' },
];

// urgent.news — cross-source aggregator, no API key needed, CORS-open.
// Already deduplicates across outlets and provides AI summaries.
// UK edition + topic desks give broad coverage without registration.
const URGENT_FEEDS = [
  { url: 'https://urgent.news/geo/gb/rss.xml', category: 'General', maxItems: 30 },
  { url: 'https://urgent.news/t/world/rss.xml', category: 'World', maxItems: 15 },
  { url: 'https://urgent.news/t/business/rss.xml', category: 'Business', maxItems: 10 },
  { url: 'https://urgent.news/t/science/rss.xml', category: 'Science', maxItems: 10 },
  { url: 'https://urgent.news/t/health/rss.xml', category: 'Health', maxItems: 10 },
];

// Techmeme — human-curated tech news aggregator (editors across 5 continents,
// led by Gabe Rivera since 2005). Sources from thousands of outlets and picks
// the stories that actually matter. The RSS feed's <link> is a Techmeme
// permalink, but the original publisher's URL is embedded in the HTML
// description. We extract it so we cite the original source, not Techmeme.
// The title format is "Headline (Author/Publication)" — we strip the
// parenthetical and use it as the byline.
const TECHMEME_FEEDS = [
  { url: 'https://www.techmeme.com/feed.xml', category: 'Technology', maxItems: 30 },
];

// Sky News — official RSS feeds, no key. UK-focused but with useful world,
// politics, business and technology desks. Kept deliberately small because
// the home/uk/world feeds overlap heavily; URL dedup removes repeats.
const SKY_FEEDS = [
  { url: 'https://feeds.skynews.com/feeds/rss/home.xml', category: 'General', maxItems: 15, sourceName: 'Sky News' },
  { url: 'https://feeds.skynews.com/feeds/rss/uk.xml', category: 'General', maxItems: 15, sourceName: 'Sky News' },
  { url: 'https://feeds.skynews.com/feeds/rss/world.xml', category: 'World', maxItems: 10, sourceName: 'Sky News' },
  { url: 'https://feeds.skynews.com/feeds/rss/politics.xml', category: 'Politics', maxItems: 8, sourceName: 'Sky News' },
  { url: 'https://feeds.skynews.com/feeds/rss/business.xml', category: 'Business', maxItems: 8, sourceName: 'Sky News' },
  { url: 'https://feeds.skynews.com/feeds/rss/technology.xml', category: 'Technology', maxItems: 8, sourceName: 'Sky News' },
];

// Direct high-quality technology publishers. These overlap with Techmeme by
// design: when Techmeme is enabled it provides editorial prioritisation, while
// these feeds provide resilience if Techmeme is disabled or misses a story.
const TECHPRESS_FEEDS = [
  { url: 'https://feeds.arstechnica.com/arstechnica/index', category: 'Technology', maxItems: 10, sourceName: 'Ars Technica' },
  { url: 'https://www.theverge.com/rss/index.xml', category: 'Technology', maxItems: 10, sourceName: 'The Verge' },
  { url: 'https://www.wired.com/feed/rss', category: 'Technology', maxItems: 10, sourceName: 'Wired' },
  { url: 'https://www.gsmarena.com/rss-news-reviews.php3', category: 'Technology', sourceName: 'GSMArena' },
  { url: 'https://www.windowslatest.com/feed/', category: 'Technology', sourceName: 'Windows Latest' },
  { url: 'https://hackaday.com/feed/', category: 'Technology', sourceName: 'Hackaday' },
  { url: 'https://thenextweb.com/feed/', category: 'Technology', sourceName: 'The Next Web' },
];

// Small, high-signal science additions. Nature's feed includes journal items
// as well as news, so keep it tightly capped rather than treating it as a
// high-volume wire feed.
const SCIENCE_FEEDS = [
  { url: 'https://www.nature.com/nature.rss', category: 'Science', maxItems: 8, sourceName: 'Nature' },
  { url: 'https://phys.org/rss-feed/', category: 'Science', maxItems: 12, sourceName: 'Phys.org' },
  { url: 'https://www.quantamagazine.org/feed/', category: 'Science', sourceName: 'Quanta Magazine' },
  { url: 'https://scitechdaily.com/feed/', category: 'Science', sourceName: 'SciTechDaily' },
  { url: 'https://www.news-medical.net/syndication.axd?format=rss', category: 'Health', sourceName: 'News-Medical' },
];

// UK local/regional news. The Newsquest titles share one verified feed pattern
// (/news/rss/) across the chain; STV is Scotland's commercial broadcaster.
// Locals are high-volume but largely non-overlapping; URL dedup handles cross-posts.
const UKLOCAL_FEEDS = [
  { url: 'https://news.stv.tv/rss', category: 'General', sourceName: 'STV News' },
  { url: 'https://www.dailyecho.co.uk/news/rss/', category: 'Local', sourceName: 'Daily Echo' },
  { url: 'https://www.yorkpress.co.uk/news/rss/', category: 'Local', sourceName: 'The York Press' },
  { url: 'https://www.thetelegraphandargus.co.uk/news/rss/', category: 'Local', sourceName: 'Telegraph and Argus' },
  { url: 'https://www.dorsetecho.co.uk/news/rss/', category: 'Local', sourceName: 'Dorset Echo' },
  { url: 'https://www.bournemouthecho.co.uk/news/rss/', category: 'Local', sourceName: 'Bournemouth Echo' },
  { url: 'https://www.edp24.co.uk/news/rss/', category: 'Local', sourceName: 'EDP24' },
  { url: 'https://www.theargus.co.uk/news/rss/', category: 'Local', sourceName: 'The Argus' },
  { url: 'https://www.derbyshiretimes.co.uk/news/rss/', category: 'Local', sourceName: 'Derbyshire Times' },
  { url: 'https://www.iomtoday.co.im/news/rss/', category: 'Local', sourceName: 'Isle of Man Today' },
];

// Sports media — the major US brands plus specialist motorsport/betting desks.
const SPORTS_FEEDS = [
  { url: 'https://www.si.com/feed', category: 'Sports', sourceName: 'Sports Illustrated' },
  { url: 'https://feeds.bleacherreport.com/articles', category: 'Sports', sourceName: 'Bleacher Report' },
  // ESPN disabled 2026-11-28 — returns HTTP 202 empty body (bot-hold) to
  // non-browser agents; zero-yield in practice even though browsers see XML.
  // { url: 'https://www.espn.com/espn/rss/news', category: 'Sports', sourceName: 'ESPN' },
  { url: 'https://www.mlbtraderumors.com/feed', category: 'Sports', sourceName: 'MLB Trade Rumors' },
  { url: 'https://www.the-race.com/rss/', category: 'Sports', sourceName: 'The Race' },
  { url: 'https://www.crash.net/rss', category: 'Sports', sourceName: 'Crash.net' },
  { url: 'https://www.actionnetwork.com/feed', category: 'Sports', sourceName: 'Action Network' },
];

// General/news digital additions: CNN's still-live RSS, investigative and
// digital-native outlets, entertainment/celebrity desks, and US local papers.
const DIGITAL_FEEDS = [
  // CNN disabled 2026-11-28 — feeds serve but are frozen zombies (newest items
  // April 2023; CNN killed RSS). Zero new articles can ever arrive.
  // { url: 'http://rss.cnn.com/rss/edition.rss', category: 'General', sourceName: 'CNN' },
  // { url: 'http://rss.cnn.com/rss/edition_world.rss', category: 'World', sourceName: 'CNN' },
  { url: 'https://www.occrp.org/en/feed', category: 'World', sourceName: 'OCCRP' },
  { url: 'https://www.thebulwark.com/feed', category: 'Politics', sourceName: 'The Bulwark' },
  { url: 'https://asiatimes.com/feed/', category: 'World', sourceName: 'Asia Times' },
  // Positive News disabled 2026-11-28 — hard 403 even with realistic UA.
  // { url: 'https://www.positive.news/feed/', category: 'General', sourceName: 'Positive News' },
  { url: 'https://www.digitalspy.com/rss/all.xml', category: 'Entertainment', sourceName: 'Digital Spy' },
  { url: 'https://www.tvline.com/feed/', category: 'Entertainment', sourceName: 'TVLine' },
  { url: 'https://www.tmz.com/rss.xml', category: 'Celebrity', sourceName: 'TMZ' },
  { url: 'https://www.hellomagazine.com/rss.xml', category: 'Celebrity', sourceName: 'Hello! Magazine' },
  { url: 'https://visualcapitalist.com/feed/', category: 'Business', sourceName: 'Visual Capitalist' },
  { url: 'https://constructionenquirer.com/feed/', category: 'Business', sourceName: 'Construction Enquirer' },
  { url: 'https://www.phillyvoice.com/feed/', category: 'Local', sourceName: 'PhillyVoice' },
  { url: 'https://westword.com/feed', category: 'Local', sourceName: 'Westword' },
  { url: 'https://www.kstp.com/rss/', category: 'Local', sourceName: 'KSTP' },
  { url: 'https://www.kxan.com/feed/', category: 'Local', sourceName: 'KXAN' },
  { url: 'https://bangordailynews.com/feed/', category: 'Local', sourceName: 'Bangor Daily News' },
  { url: 'https://carscoops.com/feed/', category: 'Motoring', sourceName: 'CarScoops' },
  { url: 'https://www.autoexpress.co.uk/rss', category: 'Motoring', sourceName: 'Auto Express' },
];

function makeId(url) {
  return 'rss-' + createHash('md5').update(url).digest('hex');
}

function parseDate(dateStr) {
  if (!dateStr) return new Date().toISOString();
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function normalizeRssItem(item, feed, pluginName) {
  const url = item.link || '';
  const image = item.media?.thumbnail?.url || item.enclosure?.url || '';
  return {
    id: makeId(url || item.title),
    title: item.title || '',
    description: toPlainText(item.contentSnippet || item.content || ''),
    content: toPlainText(item.content || item.contentSnippet || ''),
    url,
    image,
    source: item.creator || item.author || '',
    sourceName: getSourceName(url) || feed.sourceName || (feed.pluginName === 'gaming' ? feed.url.includes('eurogamer') ? 'Eurogamer' : feed.url.includes('kotaku') ? 'Kotaku' : 'RSS' : feed.pluginName === 'urgent' ? 'Urgent News' : feed.pluginName === 'bbc' ? 'BBC' : feed.pluginName === 'tech' ? 'Techmeme' : 'RSS'),
    published: parseDate(item.isoDate || item.pubDate),
    category: feed.category,
    keywords: '',
    _plugin: pluginName,
    _pluginPriority: 0,
    _feedUrl: feed.url,
  };
}

// Techmeme-specific parser. The feed <link> is a Techmeme permalink; the
// original publisher's URL is the first non-Techmeme <A HREF> in the HTML
// description. The title has "(Author/Publication)" appended — we strip it
// and use the publication name as sourceName, author as source.
function normalizeTechmemeItem(item, feed) {
  const html = item.content || item.contentSnippet || '';
  // Extract the original article URL from the description HTML.
  // The description has: Techmeme permalink img link, then the real article link.
  // We want the first <A HREF="..."> that doesn't point to techmeme.com.
  const hrefMatches = [...html.matchAll(/<A\s+HREF="([^"]+)"/gi)];
  let originalUrl = item.link || '';
  for (const m of hrefMatches) {
    const href = m[1];
    if (!href.includes('techmeme.com')) {
      originalUrl = href;
      break;
    }
  }

  // Extract image from the description HTML (Techmeme includes an <IMG SRC>)
  const imgMatch = html.match(/<IMG[^>]+SRC="([^"]+)"/i);
  const image = imgMatch?.[1] || '';

  // Title format: "Headline (Author/Publication)" or "Headline (Publication)"
  // Strip the parenthetical and extract author + publication.
  const title = item.title || '';
  const parenMatch = title.match(/\s*\(([^)]+)\)\s*$/);
  let cleanTitle = title;
  let author = '';
  let publication = '';
  if (parenMatch) {
    cleanTitle = title.replace(/\s*\(([^)]+)\)\s*$/, '').trim();
    const inside = parenMatch[1];
    // Format is "Author/Publication" or just "Publication"
    if (inside.includes('/')) {
      const parts = inside.split('/');
      author = parts[0].trim();
      publication = parts.slice(1).join('/').trim();
    } else {
      publication = inside.trim();
    }
  }

  // Extract the text snippet from the HTML (after the links, the — separator)
  const snippetMatch = html.match(/&mdash;\s*([^<]+)/);
  const snippet = snippetMatch?.[1]?.trim() || '';

  return {
    id: makeId(originalUrl || title),
    title: cleanTitle,
    description: toPlainText(snippet || item.contentSnippet || ''),
    content: toPlainText(snippet || item.contentSnippet || ''),
    url: originalUrl,
    image,
    source: author,
    sourceName: publication || getSourceName(originalUrl) || 'Techmeme',
    published: parseDate(item.isoDate || item.pubDate),
    category: feed.category,
    keywords: '',
    _plugin: 'tech',
    _pluginPriority: 0,
    _feedUrl: feed.url,
  };
}

// Full feed inventory regardless of which groups are enabled — for audit tooling.
export function feedInventory() {
  const groups = {
    bbc: BBC_FEEDS, gaming: GAMING_FEEDS, urgent: URGENT_FEEDS, tech: TECHMEME_FEEDS,
    sky: SKY_FEEDS, techpress: TECHPRESS_FEEDS, science: SCIENCE_FEEDS,
    uklocal: UKLOCAL_FEEDS, sports: SPORTS_FEEDS, digital: DIGITAL_FEEDS,
  };
  const out = [];
  for (const [group, feeds] of Object.entries(groups)) {
    for (const f of feeds) out.push({ ...f, group });
  }
  return out;
}

export async function fetchRssFeeds() {
  const enabled = (process.env.RSS_FEEDS || '').trim();
  if (!enabled) return [];

  const enabledNames = enabled.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const feeds = [];

  if (enabledNames.includes('bbc')) {
    feeds.push(...BBC_FEEDS.map(f => ({ ...f, pluginName: 'bbc' })));
  }

  if (enabledNames.includes('gaming')) {
    feeds.push(...GAMING_FEEDS.map(f => ({ ...f, pluginName: 'gaming' })));
  }

  if (enabledNames.includes('urgent')) {
    feeds.push(...URGENT_FEEDS.map(f => ({ ...f, pluginName: 'urgent' })));
  }

  if (enabledNames.includes('tech')) {
    feeds.push(...TECHMEME_FEEDS.map(f => ({ ...f, pluginName: 'tech' })));
  }

  if (enabledNames.includes('sky')) {
    feeds.push(...SKY_FEEDS.map(f => ({ ...f, pluginName: 'sky' })));
  }

  if (enabledNames.includes('techpress')) {
    feeds.push(...TECHPRESS_FEEDS.map(f => ({ ...f, pluginName: 'techpress' })));
  }

  if (enabledNames.includes('science')) {
    feeds.push(...SCIENCE_FEEDS.map(f => ({ ...f, pluginName: 'science' })));
  }

  if (enabledNames.includes('uklocal')) {
    feeds.push(...UKLOCAL_FEEDS.map(f => ({ ...f, pluginName: 'uklocal' })));
  }

  if (enabledNames.includes('sports')) {
    feeds.push(...SPORTS_FEEDS.map(f => ({ ...f, pluginName: 'sports' })));
  }

  if (enabledNames.includes('digital')) {
    feeds.push(...DIGITAL_FEEDS.map(f => ({ ...f, pluginName: 'digital' })));
  }

  if (!feeds.length) return [];

  // FETCH_SCHEDULE=1 — post-predictor gated integration. When enabled, fetch
  // only the feeds the scheduler assigned to the current slot (nearest slot
  // time in cache/fetch-schedule.json). Everything else defers to its slot.
  // Default (unset): all enabled groups, every run — unchanged behaviour.
  let scheduleNote = '';
  if (process.env.FETCH_SCHEDULE === '1') {
    try {
      const plan = JSON.parse(readFileSync(join('cache', 'fetch-schedule.json'), 'utf8'));
      const now = Date.now();
      let bestSlot = null;
      let bestDist = Infinity;
      for (const slot of plan.slots || []) {
        const dist = Math.abs(Date.parse(slot.utc) - now);
        if (dist < bestDist) { bestDist = dist; bestSlot = slot; }
      }
      if (bestSlot && bestDist <= 2 * 3600000) {
        const assigned = new Set(bestSlot.selected.map((s) => s.url));
        const before = feeds.length;
        const kept = feeds.filter((f) => assigned.has(f.url));
        scheduleNote = ` — schedule slot ${bestSlot.slot}: ${kept.length}/${before} feeds assigned this turn`;
        feeds.length = 0;
        feeds.push(...kept);
      } else {
        scheduleNote = ' — no current schedule slot within 2h, fetching all (failsafe)';
      }
    } catch (err) {
      scheduleNote = ` — schedule unreadable (${err.message.slice(0, 40)}), fetching all (failsafe)`;
    }
  }

  if (!feeds.length) {
    console.log(`RSS: no feeds assigned this turn${scheduleNote}`);
    return [];
  }

  console.log(`RSS: Fetching ${feeds.length} feeds (enabled: ${enabledNames.join(', ')})${scheduleNote}`);

  const allItems = [];
  const seenIds = new Set();

  const FEED_HARD_TIMEOUT_MS = 20000;
  const results = await Promise.allSettled(feeds.map(async feed => {
    const parsed = await Promise.race([
      parser.parseURL(feed.url),
      new Promise((_, reject) => setTimeout(() => reject(new Error('hard timeout')), FEED_HARD_TIMEOUT_MS)),
    ]).catch(err => {
      err.message = `${feed.url} — ${err.message}`;
      throw err;
    });
    const items = parsed.items || [];
    const limited = feed.maxItems ? items.slice(0, feed.maxItems) : items;
    console.log(`  RSS ${feed.url}: ${items.length} items${feed.maxItems ? ` (using ${limited.length})` : ''}`);
    // Techmeme needs custom parsing to extract the original publisher URL
    const normalize = feed.pluginName === 'tech'
      ? item => normalizeTechmemeItem(item, feed)
      : item => normalizeRssItem(item, feed, feed.pluginName);
    return limited.map(normalize);
  }));

  const failures = [];
  for (const result of results) {
    if (result.status !== 'fulfilled') {
      const msg = String(result.reason?.message || result.reason);
      const status = msg.match(/Status code (\d+)/)?.[1];
      failures.push(`${status || 'err'} ${msg.slice(0, 80)}`);
      continue;
    }
    for (const item of result.value) {
      if (item.url && !seenIds.has(item.id)) {
        seenIds.add(item.id);
        allItems.push(item);
      }
    }
  }

  if (failures.length) {
    console.log(`RSS: ${failures.length}/${feeds.length} feeds failed or bot-blocked:`);
    for (const f of failures) console.log(`  ${f}`);
  }
  console.log(`RSS: ${allItems.length} unique items from ${feeds.length} feeds`);
  return allItems;
}
