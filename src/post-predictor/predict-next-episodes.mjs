#!/usr/bin/env node

import { fileURLToPath } from 'url';

const DEFAULT_FEEDS = [
  { name: 'The Daily', url: 'https://feeds.simplecast.com/54nAGcIl' },
  { name: 'Planet Money', url: 'https://feeds.npr.org/510289/podcast.xml' },
  { name: 'Up First', url: 'https://feeds.npr.org/510318/podcast.xml' },
  { name: 'This American Life', url: 'https://feed.thisamericanlife.org/talpodcast' },
  { name: 'Huberman Lab', url: 'https://feeds.megaphone.fm/hubermanlab' },
  { name: 'Lex Fridman Podcast', url: 'https://lexfridman.com/feed/podcast/' },
  { name: 'Serial', url: 'https://www.nytimes.com/svc/collections/v1/publish/https://www.nytimes.com/column/serial/rss.xml' },
  { name: 'The Moth', url: 'https://feeds.feedburner.com/themothpodcast' },
  { name: 'Gimlet’s Science Vs', url: 'https://feeds.megaphone.fm/sciencevs' },
  { name: 'Global News Podcast', url: 'https://podcasts.files.bbci.co.uk/p02nq0gn.rss' },
  { name: 'The Global Story', url: 'https://podcasts.files.bbci.co.uk/w13xtvsd.rss' },
  { name: 'The Dan Bongino Show', url: 'https://feeds.megaphone.fm/wwo3519750118' },
  { name: 'The Rest Is History', url: 'https://feeds.acast.com/public/shows/the-rest-is-history-podcast' },
  { name: 'The Gray Area with Sean Illing', url: 'https://feeds.megaphone.fm/theezrakleinshow' },
  { name: 'Wait Wait... Don\'t Tell Me!', url: 'https://feeds.npr.org/344098539/podcast.xml' },
  { name: 'Consider This from NPR', url: 'https://feeds.npr.org/510355/podcast.xml' },
  { name: 'Invisibilia', url: 'https://feeds.npr.org/510307/podcast.xml' },
  { name: 'Code Switch', url: 'https://feeds.npr.org/510312/podcast.xml' },
  { name: 'How I Built This with Guy Raz', url: 'https://feeds.npr.org/510313/podcast.xml' },
  { name: 'Short Wave', url: 'https://feeds.npr.org/510351/podcast.xml' },
  { name: 'Throughline', url: 'https://feeds.npr.org/510333/podcast.xml' },
  { name: 'TED Radio Hour', url: 'https://feeds.npr.org/510298/podcast.xml' },
  { name: 'The Indicator from Planet Money', url: 'https://feeds.npr.org/510325/podcast.xml' },
  { name: 'The NPR Politics Podcast', url: 'https://feeds.npr.org/510310/podcast.xml' },
  { name: 'It\'s Been a Minute', url: 'https://feeds.npr.org/510317/podcast.xml' },
  { name: 'Radio Ambulante', url: 'https://feeds.npr.org/510315/podcast.xml' },
  { name: 'Pop Culture Happy Hour', url: 'https://feeds.npr.org/510282/podcast.xml' },
];

const MAX_FUTURE_EPISODES = Number(process.argv[2] || 8);

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const WEEK = 7 * DAY;

function decodeXml(input) {
  if (!input) return '';
  return String(input)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, num) => String.fromCodePoint(Number.parseInt(num, 10)))
    .trim();
}

function stripTags(input) {
  return decodeXml(String(input || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseItems(xml) {
  const items = [];
  const feedLower = xml.toLowerCase();
  const isAtom = feedLower.includes('<feed') && feedLower.includes('</feed>') && feedLower.includes('<entry');
  const blockRegex = isAtom
    ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
    : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;

  for (const match of xml.matchAll(blockRegex)) {
    const block = match[1];
    const title = firstTagText(block, 'title');
    const description = firstTagText(block, isAtom ? 'summary' : 'description');
    const published = firstTagText(block, 'pubDate') || firstTagText(block, 'published') || firstTagText(block, 'updated');
    const link = isAtom ? firstAtomLink(block) : firstTagText(block, 'link') || firstTagHref(block, 'link');
    const enclosure = firstTagAttr(block, 'enclosure', 'url');
    const guid = firstTagText(block, 'guid') || firstTagAttr(block, 'guid', 'isPermaLink') || link || enclosure || '';
    const date = parseDate(published);
    if (!date) continue;
    items.push({
      title: stripTags(title),
      description: stripTags(description),
      publishedRaw: decodeXml(published),
      date,
      link: decodeXml(link || ''),
      enclosure: decodeXml(enclosure || ''),
      guid: decodeXml(guid || ''),
    });
  }
  return items;
}

function firstTagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\/${tag}>`, 'i'));
  return m ? m[1] : '';
}

function firstTagAttr(block, tag, attr) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*\\b${attr}=["']([^"']+)["']`, 'i'));
  return m ? m[1] : '';
}

function firstTagHref(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*href=["']([^"']+)["']`, 'i'));
  return m ? m[1] : '';
}

function firstAtomLink(block) {
  const self = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i);
  if (self) return self[1];
  const href = block.match(/<link\b[^>]*href=["']([^"']+)["']/i);
  return href ? href[1] : '';
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mad(values, center = median(values)) {
  return median(values.map((value) => Math.abs(value - center)));
}

function toUtcComponents(date) {
  return {
    weekday: date.getUTCDay(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    day: date.getUTCDate(),
    month: date.getUTCMonth(),
  };
}

function circularDistance(a, b, period) {
  const raw = Math.abs(a - b) % period;
  return Math.min(raw, period - raw);
}

function scorePeriodicWindow(values, period, tolerance, step) {
  if (!values.length) return { score: 0, anchor: 0, spread: 0 };
  let best = { score: 0, anchor: 0, spread: Infinity };
  for (let anchor = 0; anchor < period; anchor += step) {
    const distances = values.map((value) => circularDistance(value, anchor, period));
    const within = distances.filter((distance) => distance <= tolerance).length;
    const spread = mean(distances);
    const score = within / values.length * 0.75 + (1 - clamp(spread / (period / 2), 0, 1)) * 0.25;
    if (score > best.score) best = { score, anchor, spread };
  }
  return best;
}

function weekdayName(index) {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][index];
}

function monthName(index) {
  return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][index];
}

function formatUtc(date) {
  return date.toISOString().replace('.000Z', 'Z');
}

function analyzeFeed(feed) {
  const items = [...feed.items].sort((a, b) => a.date - b.date);
  const gaps = [];
  for (let i = 1; i < items.length; i += 1) gaps.push(items[i].date - items[i - 1].date);

  const weekdayBuckets = Array.from({ length: 7 }, () => []);
  const hourBuckets = Array.from({ length: 24 }, () => []);
  const monthdayBuckets = Array.from({ length: 31 }, () => []);
  const timeOfWeekValues = [];
  const timeOfMonthValues = [];

  for (const item of items) {
    const { weekday, hour, minute, day } = toUtcComponents(item.date);
    weekdayBuckets[weekday].push(item.date);
    hourBuckets[hour].push(item.date);
    monthdayBuckets[day - 1].push(item.date);
    timeOfWeekValues.push(weekday * 24 + hour + minute / 60);
    timeOfMonthValues.push(day + hour / 24 + minute / 1440);
  }

  const weekdayCounts = weekdayBuckets.map((bucket, weekday) => ({ weekday, count: bucket.length }));
  const hourCounts = hourBuckets.map((bucket, hour) => ({ hour, count: bucket.length }));
  const monthdayCounts = monthdayBuckets.map((bucket, day) => ({ day: day + 1, count: bucket.length }));

  const weeklyScore = scorePeriodicWindow(timeOfWeekValues, 7 * 24, 5, 1);
  const dailyScore = scorePeriodicWindow(items.map((item) => {
    const { hour, minute } = toUtcComponents(item.date);
    return hour + minute / 60;
  }), 24, 2, 0.25);
  const monthlyScore = scorePeriodicWindow(timeOfMonthValues, 31, 2.5, 0.25);

  const topWeekday = [...weekdayCounts].sort((a, b) => b.count - a.count)[0];
  const topHour = [...hourCounts].sort((a, b) => b.count - a.count)[0];
  const topMonthday = [...monthdayCounts].sort((a, b) => b.count - a.count)[0];
  const dominantWeekdayShare = topWeekday.count / items.length;
  const dominantHourShare = topHour.count / items.length;
  const dominantMonthdayShare = topMonthday.count / items.length;

  const gapMedianDays = gaps.length ? median(gaps) / DAY : 0;
  const gapMadDays = gaps.length ? mad(gaps, median(gaps)) / DAY : 0;
  const gapMeanDays = gaps.length ? mean(gaps) / DAY : 0;
  const gapStdDays = gaps.length
    ? Math.sqrt(mean(gaps.map((gap) => ((gap / DAY) - gapMeanDays) ** 2)))
    : 0;

  const patternCandidates = [
    {
      kind: 'daily',
      score: dailyScore.score * 0.45 + clamp((1 - gapMadDays / 1.5), 0, 1) * 0.35 + dominantHourShare * 0.2,
      anchor: dailyScore.anchor,
      periodMs: DAY,
    },
    {
      kind: 'weekly',
      score: weeklyScore.score * 0.45 + dominantWeekdayShare * 0.35 + clamp((1 - gapMadDays / 3), 0, 1) * 0.2,
      anchor: weeklyScore.anchor,
      periodMs: WEEK,
    },
    {
      kind: 'monthly',
      score: monthlyScore.score * 0.45 + dominantMonthdayShare * 0.35 + clamp((1 - gapMadDays / 7), 0, 1) * 0.2,
      anchor: monthlyScore.anchor,
      periodMs: 30 * DAY,
    },
    {
      kind: 'random',
      score: clamp(1 - Math.max(weeklyScore.score, dailyScore.score, monthlyScore.score), 0, 1),
      anchor: 0,
      periodMs: 0,
    },
  ].sort((a, b) => b.score - a.score);

  const winner = patternCandidates[0];
  const latest = items[items.length - 1].date;
  const gapsDays = gaps.map((gap) => gap / DAY);
  const randomness = assessRandomness({
    items,
    gapsDays,
    weekdayCounts,
    hourCounts,
    winner,
  });
  const predictions = buildPredictions({
    latest,
    winner,
    items,
    limit: MAX_FUTURE_EPISODES,
    gapMedianDays,
    gapMadDays,
  });

  const explanation = explainPattern({
    feedName: feed.name,
    winner,
    items,
    topWeekday,
    topHour,
    topMonthday,
    gapMedianDays,
    gapMadDays,
    gapStdDays,
    weeklyScore,
    dailyScore,
    monthlyScore,
    randomness,
  });

  const checkSlot = buildCheckSlot({
    items,
    winner,
    topWeekday,
    topHour,
    topMonthday,
  });

  const indexingWindows = buildIndexingWindows({
    latest,
    gapsDays: gaps.map((gap) => gap / DAY),
  });

  return {
    feedName: feed.name,
    feedUrl: feed.url,
    itemCount: items.length,
    pattern: {
      kind: winner.kind,
      confidence: round(clamp(winner.score, 0, 1), 3),
      scoreBreakdown: {
        daily: round(dailyScore.score, 3),
        weekly: round(weeklyScore.score, 3),
        monthly: round(monthlyScore.score, 3),
      },
    },
    randomness,
    checkSlot,
    indexingWindows,
    recentPosts: items.slice(-5).map((item) => ({
      title: item.title,
      pubDate: formatUtc(item.date),
      link: item.link,
    })),
    prediction: predictions[0] || null,
    predictions,
    explanation,
  };
}

function buildPredictions({ latest, winner, items, limit, gapMedianDays, gapMadDays }) {
  if (!limit || !items.length) return [];
  const base = latest;
  const output = [];
  const confidence = clamp(winner.score, 0, 1);
  const recurring = winner.kind !== 'random' && winner.periodMs > 0;

  for (let i = 1; i <= limit; i += 1) {
    const candidate = recurring
      ? new Date(base.getTime() + winner.periodMs * i)
      : new Date(base.getTime() + Math.max(1, gapMedianDays + gapMadDays) * DAY * i);
    output.push({
      episodeNumber: items.length + i,
      datetime: formatUtc(candidate),
      confidence: round(confidence * Math.exp(-(i - 1) / 8), 3),
      basis: recurring ? `${winner.kind} cadence` : 'median interarrival fallback',
    });
  }
  return output;
}

function explainPattern({ feedName, winner, items, topWeekday, topHour, topMonthday, gapMedianDays, gapMadDays, gapStdDays, weeklyScore, dailyScore, monthlyScore, randomness }) {
  const weekdayShare = (items.filter((item) => item.date.getUTCDay() === topWeekday.weekday).length / items.length) * 100;
  const hourShare = (items.filter((item) => item.date.getUTCHours() === topHour.hour).length / items.length) * 100;
  const monthdayShare = (items.filter((item) => item.date.getUTCDate() === topMonthday.day).length / items.length) * 100;

  const lines = [];
  lines.push(`${feedName}: ${items.length} dated entries analyzed.`);
  lines.push(`Best fit: ${winner.kind} pattern with confidence ${round(clamp(winner.score, 0, 1), 3)}.`);
  lines.push(`Randomness verdict: ${randomness.verdict} — ${randomness.summary}`);
  lines.push(`Median gap is ${round(gapMedianDays, 2)} days, with MAD ${round(gapMadDays, 2)} days and stddev ${round(gapStdDays, 2)} days.`);
  lines.push(`Weekly score ${round(weeklyScore.score, 3)}, daily score ${round(dailyScore.score, 3)}, monthly score ${round(monthlyScore.score, 3)}.`);
  lines.push(`Top weekday is ${weekdayName(topWeekday.weekday)} (${round(weekdayShare, 1)}% of posts); top hour is ${String(topHour.hour).padStart(2, '0')}:00 UTC (${round(hourShare, 1)}%); top month day is ${topMonthday.day} (${round(monthdayShare, 1)}%).`);
  lines.push(`Weekday χ² p=${randomness.tests.weekdayChiSquare.pValue} (uniform ${randomness.tests.weekdayChiSquare.rejectsUniform ? 'rejected' : 'not rejected'}); hour χ² p=${randomness.tests.hourChiSquare.pValue}; gap KS p=${randomness.tests.gapKsExponential.pValue}; lag-1 autocorr p=${randomness.tests.gapLag1Autocorrelation.pValue}.`);

  if (winner.kind === 'weekly') {
    lines.push(`Prediction uses the dominant weekly slot, so the next episode is projected onto the same weekday/time window.`);
  } else if (winner.kind === 'daily') {
    lines.push(`Prediction uses the dominant daily slot, so the next episode is projected one day forward at the same UTC time window.`);
  } else if (winner.kind === 'monthly') {
    lines.push(`Prediction uses the dominant month-day slot, so the next episode is projected one period later at the same day-of-month window.`);
  } else {
    lines.push(`No dominant periodic slot; use probably-by / definitely-by gap windows from historical inter-arrival times.`);
  }

  return lines;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  const weight = idx - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function normalCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-(x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function chiSquarePValue(chi2, df) {
  if (df <= 0 || chi2 <= 0) return 1;
  const z = ((chi2 / df) ** (1 / 3) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  return 1 - normalCdf(z);
}

function chiSquareGoodness(observed, expectedPerBin) {
  const total = observed.reduce((sum, count) => sum + count, 0);
  const bins = observed.length;
  const expected = expectedPerBin > 0
    ? Array.from({ length: bins }, () => expectedPerBin)
    : Array.from({ length: bins }, (_, index) => total / bins);
  let chi2 = 0;
  for (let i = 0; i < bins; i += 1) {
    if (expected[i] > 0) chi2 += ((observed[i] - expected[i]) ** 2) / expected[i];
  }
  const df = bins - 1;
  const pValue = chiSquarePValue(chi2, df);
  return {
    chi2: round(chi2, 3),
    df,
    pValue: round(pValue, 4),
    rejectsUniform: pValue < 0.05,
  };
}

function ksTestExponential(samples) {
  const positive = samples.filter((value) => value > 0);
  if (positive.length < 5) {
    return { dStatistic: 0, pValue: 1, rejectsExponential: false, sampleSize: positive.length };
  }
  const sampleMean = mean(positive);
  const sorted = [...positive].sort((a, b) => a - b);
  const n = sorted.length;
  let dMax = 0;
  for (let i = 0; i < n; i += 1) {
    const empirical = (i + 1) / n;
    const theoretical = 1 - Math.exp(-sorted[i] / sampleMean);
    const empiricalLower = i / n;
    dMax = Math.max(dMax, Math.abs(empirical - theoretical), Math.abs(empiricalLower - theoretical));
  }
  const scaled = dMax * (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n));
  const pValue = Math.exp(-2 * scaled * scaled);
  return {
    dStatistic: round(dMax, 4),
    pValue: round(clamp(pValue, 0, 1), 4),
    rejectsExponential: pValue < 0.05,
    sampleSize: n,
    meanGapDays: round(sampleMean, 3),
  };
}

function lag1Autocorrelation(values) {
  if (values.length < 4) return { r: 0, pValue: 1, significant: false, sampleSize: values.length };
  const center = mean(values);
  let numerator = 0;
  let denominator0 = 0;
  let denominator1 = 0;
  for (let i = 0; i < values.length - 1; i += 1) {
    numerator += (values[i] - center) * (values[i + 1] - center);
    denominator0 += (values[i] - center) ** 2;
    denominator1 += (values[i + 1] - center) ** 2;
  }
  const r = denominator0 && denominator1 ? numerator / Math.sqrt(denominator0 * denominator1) : 0;
  const n = values.length - 1;
  const z = 0.5 * Math.log((1 + r) / (1 - r)) * Math.sqrt(n - 3);
  const pValue = 2 * (1 - normalCdf(Math.abs(z)));
  return {
    r: round(r, 4),
    pValue: round(clamp(pValue, 0, 1), 4),
    significant: pValue < 0.05,
    sampleSize: values.length,
  };
}

function assessRandomness({ items, gapsDays, weekdayCounts, hourCounts, winner }) {
  const weekdayObs = weekdayCounts.map((entry) => entry.count);
  const hourObs = hourCounts.map((entry) => entry.count);
  const weekdayChi = chiSquareGoodness(weekdayObs, items.length / 7);
  const hourChi = chiSquareGoodness(hourObs, items.length / 24);
  const gapKs = ksTestExponential(gapsDays);
  const gapAC = lag1Autocorrelation(gapsDays);
  const topWeekdayShare = Math.max(...weekdayObs) / items.length;
  const topHourShare = Math.max(...hourObs) / items.length;
  const gapCv = gapsDays.length
    ? Math.sqrt(mean(gapsDays.map((gap) => (gap - mean(gapsDays)) ** 2))) / mean(gapsDays)
    : 0;

  const hasWeekdayStructure = weekdayChi.rejectsUniform;
  const hasHourStructure = hourChi.rejectsUniform;
  const memorylessGaps = !gapKs.rejectsExponential;
  const hasGapMemory = gapAC.significant;

  let verdict;
  let summary;
  if (winner.kind !== 'random' && winner.score >= 0.55) {
    verdict = 'structured';
    summary = `Fits a ${winner.kind} cadence; calendar and gap tests support a repeatable schedule.`;
  } else if (hasWeekdayStructure && topWeekdayShare >= 0.35) {
    verdict = 'weekday_biased';
    summary = 'Weekday distribution rejects uniformity — humans are picking days, not posting at random.';
  } else if (hasHourStructure && topHourShare >= 0.25) {
    verdict = 'time_of_day_biased';
    summary = 'Hour-of-day distribution rejects uniformity — releases cluster at a preferred time.';
  } else if (hasGapMemory || !memorylessGaps) {
    verdict = 'gap_structured';
    summary = 'Inter-arrival gaps are not memoryless (Poisson-like); spacing carries information about the next drop.';
  } else if (hasWeekdayStructure || hasHourStructure) {
    verdict = 'weakly_structured';
    summary = 'Some calendar clustering exists, but no dominant slot; treat as loose habit not a fixed slot.';
  } else {
    verdict = 'memoryless';
    summary = 'Weekday, hour, and gap tests fail to find structure — closest to a memoryless process in this sample.';
  }

  const humanRarelyRandom = verdict !== 'memoryless';

  return {
    verdict,
    summary,
    humanRarelyRandom,
    tests: {
      weekdayChiSquare: weekdayChi,
      hourChiSquare: hourChi,
      gapKsExponential: gapKs,
      gapLag1Autocorrelation: gapAC,
      gapCoefficientOfVariation: round(gapCv, 3),
      topWeekdayShare: round(topWeekdayShare, 3),
      topHourShare: round(topHourShare, 3),
    },
  };
}

function dominantHourWindow(items, targetWeekday = null) {
  const hours = items
    .filter((item) => targetWeekday === null || item.date.getUTCDay() === targetWeekday)
    .map((item) => item.date.getUTCHours() + item.date.getUTCMinutes() / 60);
  if (!hours.length) return { hour: 0, windowStart: 0, windowEnd: 0 };
  const hourCounts = Array.from({ length: 24 }, () => 0);
  for (const hour of hours) hourCounts[Math.floor(hour)] += 1;
  const peakHour = hourCounts.indexOf(Math.max(...hourCounts));
  const p25 = percentile(hours, 25);
  const p75 = percentile(hours, 75);
  return {
    hour: peakHour,
    windowStart: Math.floor(p25),
    windowEnd: Math.ceil(p75),
  };
}

function buildCheckSlot({ items, winner, topWeekday, topHour, topMonthday }) {
  const hourWindow = winner.kind === 'weekly'
    ? dominantHourWindow(items, topWeekday.weekday)
    : dominantHourWindow(items);

  const slot = {
    pattern: winner.kind,
    confidence: round(clamp(winner.score, 0, 1), 3),
  };

  if (winner.kind === 'weekly') {
    slot.weekday = topWeekday.weekday;
    slot.weekdayName = weekdayName(topWeekday.weekday);
    slot.hourUtc = hourWindow.hour;
    slot.checkWindowUtc = `${String(hourWindow.windowStart).padStart(2, '0')}:00–${String(hourWindow.windowEnd).padStart(2, '0')}:59`;
    slot.weekdayShare = round(topWeekday.count / items.length, 3);
  } else if (winner.kind === 'monthly') {
    slot.dayOfMonth = topMonthday.day;
    slot.hourUtc = topHour.hour;
    slot.checkWindowUtc = `${String(hourWindow.windowStart).padStart(2, '0')}:00–${String(hourWindow.windowEnd).padStart(2, '0')}:59`;
    slot.monthdayShare = round(topMonthday.count / items.length, 3);
  } else if (winner.kind === 'daily') {
    slot.hourUtc = topHour.hour;
    slot.checkWindowUtc = `${String(hourWindow.windowStart).padStart(2, '0')}:00–${String(hourWindow.windowEnd).padStart(2, '0')}:59`;
    slot.hourShare = round(topHour.count / items.length, 3);
  } else {
    slot.advice = 'Poll on probably-by / definitely-by windows rather than a fixed calendar slot.';
  }

  return slot;
}

function buildIndexingWindows({ latest, gapsDays, asOf = new Date() }) {
  const daysSince = (asOf.getTime() - latest.getTime()) / DAY;
  const gapStats = {
    medianDays: round(gapsDays.length ? percentile(gapsDays, 50) : 0, 2),
    p75Days: round(gapsDays.length ? percentile(gapsDays, 75) : 0, 2),
    p90Days: round(gapsDays.length ? percentile(gapsDays, 90) : 0, 2),
    p95Days: round(gapsDays.length ? percentile(gapsDays, 95) : 0, 2),
    maxDays: round(gapsDays.length ? Math.max(...gapsDays) : 0, 2),
    madDays: round(gapsDays.length ? mad(gapsDays, percentile(gapsDays, 50)) : 0, 2),
  };

  const addDays = (days) => new Date(latest.getTime() + days * DAY);
  const windows = {
    expectedBy: formatUtc(addDays(gapStats.medianDays)),
    probablyBy: formatUtc(addDays(gapStats.p75Days)),
    definitelyBy: formatUtc(addDays(gapStats.p95Days)),
    historicalMaxBy: formatUtc(addDays(gapStats.maxDays)),
  };

  const daysToProbablyBy = round(gapStats.p75Days - daysSince, 2);
  const daysToDefinitelyBy = round(gapStats.p95Days - daysSince, 2);
  const daysPastExpected = round(daysSince - gapStats.medianDays, 2);

  let indexingStatus;
  let indexingNote;
  if (daysSince > gapStats.maxDays * 1.05) {
    indexingStatus = 'inactive';
    indexingNote = `No episode for ${round(daysSince, 1)} days — longer than any gap in the feed (${gapStats.maxDays} days). Show may be on hiatus.`;
  } else if (daysSince > gapStats.p95Days) {
    indexingStatus = 'overdue';
    indexingNote = `Past the historical 95th-percentile gap (${gapStats.p95Days} days). Strong signal an episode exists and should be indexed if missing.`;
  } else if (daysSince > gapStats.p90Days) {
    indexingStatus = 'likely_waiting';
    indexingNote = `Beyond 90% of historical gaps — very likely a new episode is out or imminent; worth checking the feed.`;
  } else if (daysSince > gapStats.p75Days) {
    indexingStatus = 'probably_due';
    indexingNote = `Past the "probably by" threshold (75th percentile, ${gapStats.p75Days} days). More likely than not that a new episode should appear soon.`;
  } else if (daysSince >= gapStats.medianDays * 0.85) {
    indexingStatus = 'on_schedule';
    indexingNote = `Within the normal window (median gap ${gapStats.medianDays} days). Routine check, not urgent.`;
  } else {
    indexingStatus = 'early';
    indexingNote = `Still early — only ${round(daysSince, 1)} days since last episode vs median ${gapStats.medianDays} days.`;
  }

  const dueProbability = gapsDays.length
    ? round(clamp(
      gapsDays.filter((gap) => gap <= daysSince).length / gapsDays.length,
      0,
      1,
    ), 3)
    : 0;

  return {
    asOf: formatUtc(asOf),
    lastEpisodeAt: formatUtc(latest),
    daysSinceLastEpisode: round(daysSince, 2),
    gapStats,
    windows,
    daysToProbablyBy,
    daysToDefinitelyBy,
    daysPastExpected,
    dueProbability,
    indexingStatus,
    indexingNote,
  };
}

function buildCheckForUpdatesSchedule(results) {
  const weekly = Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    weekdayName: weekdayName(weekday),
    feeds: [],
  }));
  const monthly = Array.from({ length: 31 }, (_, index) => ({
    dayOfMonth: index + 1,
    feeds: [],
  }));
  const daily = [];
  const irregular = [];

  for (const result of results) {
    const entry = {
      feedName: result.feedName,
      feedUrl: result.feedUrl,
      ...result.checkSlot,
      indexing: {
        probablyBy: result.indexingWindows.windows.probablyBy,
        definitelyBy: result.indexingWindows.windows.definitelyBy,
        status: result.indexingWindows.indexingStatus,
        dueProbability: result.indexingWindows.dueProbability,
      },
    };

    if (result.pattern.kind === 'weekly' && result.checkSlot.weekday !== undefined) {
      weekly[result.checkSlot.weekday].feeds.push(entry);
    } else if (result.pattern.kind === 'monthly' && result.checkSlot.dayOfMonth !== undefined) {
      monthly[result.checkSlot.dayOfMonth - 1].feeds.push(entry);
    } else if (result.pattern.kind === 'daily') {
      daily.push(entry);
    } else {
      irregular.push(entry);
    }
  }

  for (const day of weekly) day.feeds.sort((a, b) => (a.hourUtc ?? 0) - (b.hourUtc ?? 0));
  for (const day of monthly) day.feeds.sort((a, b) => (a.hourUtc ?? 0) - (b.hourUtc ?? 0));
  daily.sort((a, b) => (a.hourUtc ?? 0) - (b.hourUtc ?? 0));
  irregular.sort((a, b) => b.indexing.dueProbability - a.indexing.dueProbability);

  return {
    weekly: weekly.filter((day) => day.feeds.length),
    monthly: monthly.filter((day) => day.feeds.length),
    daily,
    irregular,
  };
}

async function fetchFeed(feed) {
  const response = await fetch(feed.url, {
    headers: {
      'user-agent': 'pod-stripper-post-predictor/1.0',
      accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.1',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }

  const xml = await response.text();
  const items = parseItems(xml);
  return {
    ...feed,
    items,
  };
}

async function main() {
  const feeds = [...DEFAULT_FEEDS];
  const results = [];
  const errors = [];

  for (const feed of feeds) {
    try {
      const fetched = await fetchFeed(feed);
      if (!fetched.items.length) {
        errors.push({ feed: feed.name, url: feed.url, error: 'No dated entries found' });
        continue;
      }
      results.push(analyzeFeed(fetched));
    } catch (error) {
      errors.push({ feed: feed.name, url: feed.url, error: error.message });
    }
  }

  const payload = {
    generatedAt: formatUtc(new Date()),
    feedCount: feeds.length,
    analyzedCount: results.length,
    errorCount: errors.length,
    errors,
    checkForUpdatesSchedule: buildCheckForUpdatesSchedule(results),
    results,
  };

  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

export {
  analyzeFeed,
  buildCheckForUpdatesSchedule,
  buildIndexingWindows,
  formatUtc,
  parseDate,
  DAY,
};
