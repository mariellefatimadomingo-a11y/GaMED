/* GaMED AI web demo — core logic.
 * A line-for-line JavaScript port of the Android app's Dart code:
 *   lib/services/instruction_parser.dart   -> parse(), suggestTimes()
 *   lib/services/prescription_splitter.dart -> split(), suggestName()
 * Keep in sync with those files. Same safety rules: read only what is printed,
 * leave missing fields as NOT FOUND, and block scheduling on anything
 * ambiguous, conflicting, "as directed", "as needed", irregular or unusually high.
 */
(function (root) {
  'use strict';

  // ---------- instruction parser ----------
  const NUM = '(\\d+(?:\\.\\d+)?|\\d+\\s*/\\s*\\d+|half|one|two|three|isang|isa|dalawang|dalawa|tatlong|tatlo|kalahating|kalahati)';
  const UNIT = '(tablets?|tabs?|tableta|capsules?|caps?|kapsula|sachets?|ml|teaspoons?|tsp|tablespoons?|tbsp|drops?|patak|puffs?|sprays?)';
  const RE_DOSE = new RegExp('\\b' + NUM + '\\s*' + UNIT + '\\b', 'g');

  const RE_QH = /\bq\s?(\d{1,2})\s?h(?:rs?|ours?)?\b/g;
  const RE_EVERY_HOURS = /(?:every|tuwing|kada|bawat)\s+(\d{1,2})\s*(?:hours?|hrs?|oras)\b/g;
  // "OD" is intentionally NOT supported: it can also mean "right eye".
  const RE_ABBREV = /\b(bid|tid|qid)\b/g;
  const PER_DAY = '\\s*(?:(?:/|a|per|sa|isang|each|every)\\s*){0,2}(?:day|daily|araw)\\b';
  const RE_NUM_TIMES = new RegExp('\\b(\\d)\\s*(?:x|times?|beses)' + PER_DAY, 'g');
  const RE_WORD_TIMES = new RegExp('\\b(once|twice|thrice|one\\s+time|two\\s+times|three\\s+times|four\\s+times|isang\\s+beses|dalawang\\s+beses|tatlong\\s+beses|apat\\s+na\\s+beses)' + PER_DAY, 'g');
  const RE_DAILY = /\b(?:daily|every\s+day|everyday|araw-araw|arawan)\b/;
  const WORD_COUNT = {
    'once': 1, 'twice': 2, 'thrice': 3, 'one time': 1, 'two times': 2, 'three times': 3,
    'four times': 4, 'isang beses': 1, 'dalawang beses': 2, 'tatlong beses': 3, 'apat na beses': 4,
  };

  const RE_AS_DIRECTED = /as\s+directed|as\s+prescribed|as\s+instructed|ayon\s+sa\s+(?:reseta|payo|tagubilin|doktor)|sundin\s+ang\s+(?:reseta|payo)/;
  const RE_PRN = /\bprn\b|as\s+needed|when\s+needed|if\s+needed|kung\s+kinakailangan|kung\s+kailangan|kapag\s+kailangan/;
  const RE_IRREGULAR = /(?:once|twice|\d+\s*x|\d+\s*times?|times?)\s*(?:a|per|each|every)\s*week|\bweekly\b|every\s+other\s+day|alternate\s+days?|every\s+\d+\s+days?|linggo-linggo|lingguhan|isang\s+beses\s+sa\s+isang\s+linggo/;

  const RE_BEDTIME = /\bhs\b|at\s+bedtime|bago\s+matulog|before\s+bed(?:time)?/;
  const TIMING = [ // insertion order matters (same as the Dart map)
    ['afterMeals', /after\s+(?:meals?|eating|food)|\bpc\b|pagkatapos\s+kumain|matapos\s+kumain|pagkatapos\s+ng\s+pagkain|pagkakain/],
    ['beforeMeals', /before\s+(?:meals?|eating|food)|\bac\b|bago\s+kumain|bago\s+ang\s+pagkain/],
    ['withFood', /with\s+(?:meals?|food)|kasabay\s+ng\s+pagkain|kasama\s+ng\s+pagkain/],
    ['emptyStomach', /empty\s+stomach|walang\s+laman\s+(?:ang\s+)?(?:tiyan|sikmura)/],
    ['bedtime', RE_BEDTIME],
  ];

  const RE_DURATION = /(?<![a-z])(?:for|x|sa\s+loob\s+ng|good\s+for|within)\s*(\d{1,3})\s*(days?|araw|weeks?|linggo|months?|buwan)\b/g;
  const RE_DIRECTIVE = /\b(?:take|taking|inumin|uminom|iinom|give|ibigay|sig|directions?|dosage|dose|dosis|tagubilin|apply|use|gamitin|chew|dissolve)\b/;

  function normalize(s) {
    let t = s.toLowerCase().split('½').join('0.5').split('×').join('x');
    for (const a of ['bid', 'tid', 'qid', 'prn']) {
      const dotted = a.split('').join('\\.\\s?');
      t = t.replace(new RegExp('\\b' + dotted + '\\b\\.?', 'g'), a);
    }
    return t.replace(/\s+/g, ' ').trim();
  }

  function toNumber(s) {
    const w = s.replace(/ /g, '');
    const words = { half: 0.5, kalahating: 0.5, kalahati: 0.5, one: 1, isa: 1, isang: 1,
      two: 2, dalawa: 2, dalawang: 2, three: 3, tatlo: 3, tatlong: 3 };
    if (w in words) return words[w];
    if (w.includes('/')) {
      const p = w.split('/');
      const d = parseFloat(p[1]);
      return d === 0 ? 0 : parseFloat(p[0]) / d;
    }
    return parseFloat(w);
  }

  function normUnit(u) {
    if (u.startsWith('tablespoon') || u === 'tbsp') return 'tbsp';
    if (u.startsWith('teaspoon') || u === 'tsp') return 'tsp';
    if (u.startsWith('tab')) return 'tablet';
    if (u.startsWith('cap') || u === 'kapsula') return 'capsule';
    if (u.startsWith('sachet')) return 'sachet';
    if (u === 'ml') return 'ml';
    if (u.startsWith('drop') || u === 'patak') return 'drop';
    if (u.startsWith('puff')) return 'puff';
    return 'spray';
  }

  function unusualDose(amount, unit) {
    if ((unit === 'tablet' || unit === 'capsule') && amount > 4) return true;
    if (unit === 'ml' && amount > 30) return true;
    return false;
  }

  function parse(raw) {
    const t = normalize(raw);
    const issues = [];
    const warnings = [];
    const evidence = {};
    const addIssue = (c) => { if (!issues.includes(c)) issues.push(c); };

    // 1. Text that has no exact, fixed schedule.
    const asDirected = t.match(RE_AS_DIRECTED);
    if (asDirected) { addIssue('asDirected'); evidence.asDirected = asDirected[0]; }
    const prn = t.match(RE_PRN);
    if (prn) { addIssue('asNeeded'); evidence.asNeeded = prn[0]; }
    if (RE_IRREGULAR.test(t)) addIssue('irregularSchedule');

    // 2. Dose (strength such as "500 mg" is NOT a dose).
    const doses = new Map();
    for (const m of t.matchAll(RE_DOSE)) {
      const amount = toNumber(m[1]);
      if (!(amount > 0)) continue;
      const unit = normUnit(m[2]);
      doses.set(amount + '|' + unit, { amount, unit, evidence: m[0] });
    }
    let doseAmount = null, doseUnit = null;
    if (doses.size === 0) {
      addIssue('doseMissing');
    } else if (doses.size > 1) {
      addIssue('doseConflict');
    } else {
      const d = doses.values().next().value;
      if (unusualDose(d.amount, d.unit)) addIssue('unusualDose');
      else { doseAmount = d.amount; doseUnit = d.unit; }
      evidence.dose = d.evidence;
    }

    // 3. Timing relative to meals / bedtime.
    const timings = [];
    for (const [k, re] of TIMING) {
      const m = t.match(re);
      if (m) { timings.push(k); evidence.timing = m[0]; }
    }
    let mealTiming = null;
    if (timings.length > 1) addIssue('timingConflict');
    else if (timings.length === 1) mealTiming = timings[0];

    // 4. Frequency.
    const freqs = new Set();
    const intervals = new Set();
    for (const m of t.matchAll(RE_QH)) { intervals.add(parseInt(m[1], 10)); evidence.frequency = m[0]; }
    for (const m of t.matchAll(RE_EVERY_HOURS)) { intervals.add(parseInt(m[1], 10)); evidence.frequency = m[0]; }
    let intervalHours = null;
    if (intervals.size > 1) {
      addIssue('frequencyConflict');
    } else if (intervals.size === 1) {
      const i = [...intervals][0];
      if (i < 4 || 24 % i !== 0) addIssue('irregularSchedule');
      else { intervalHours = i; freqs.add(Math.floor(24 / i)); }
    }
    for (const m of t.matchAll(RE_ABBREV)) {
      freqs.add({ bid: 2, tid: 3, qid: 4 }[m[1]]);
      evidence.frequency = m[0];
    }
    for (const m of t.matchAll(RE_NUM_TIMES)) { freqs.add(parseInt(m[1], 10)); evidence.frequency = m[0]; }
    for (const m of t.matchAll(RE_WORD_TIMES)) {
      freqs.add(WORD_COUNT[m[1].replace(/\s+/g, ' ')]);
      evidence.frequency = m[0];
    }
    if (freqs.size === 0 && intervals.size === 0) {
      const m = t.match(RE_DAILY);
      if (m) { freqs.add(1); evidence.frequency = m[0]; }
      else if (mealTiming === 'bedtime') { freqs.add(1); evidence.frequency = evidence.timing || 'bedtime'; }
    }
    let timesPerDay = null;
    if (freqs.size > 1) {
      addIssue('frequencyConflict');
    } else if (freqs.size === 1) {
      const n = [...freqs][0];
      if (n < 1 || n > 6) addIssue('irregularSchedule');
      else timesPerDay = n;
    } else if (!issues.includes('irregularSchedule') && !issues.includes('frequencyConflict')) {
      addIssue('frequencyMissing');
    }
    if (timesPerDay === null && !issues.includes('frequencyMissing') &&
        !issues.includes('frequencyConflict') && !issues.includes('irregularSchedule')) {
      addIssue('frequencyMissing');
    }

    // 5. Duration (optional).
    const durations = new Set();
    for (const m of t.matchAll(RE_DURATION)) {
      const n = parseInt(m[1], 10);
      const u = m[2];
      let days = n;
      if (u.startsWith('week') || u === 'linggo') days = n * 7;
      if (u.startsWith('month') || u === 'buwan') days = n * 30;
      durations.add(days);
      evidence.duration = m[0];
    }
    let durationDays = null;
    if (durations.size > 1) addIssue('durationConflict');
    else if (durations.size === 1) durationDays = [...durations][0];

    // 6. Warn if nothing looks like an instruction.
    if (!RE_DIRECTIVE.test(t)) warnings.push('noInstructionWord');

    const hasDose = doseAmount !== null && doseUnit !== null;
    const hasFrequency = timesPerDay !== null;
    return {
      rawText: raw, doseAmount, doseUnit, timesPerDay, intervalHours, mealTiming, durationDays,
      issues, warnings, evidence, hasDose, hasFrequency,
      canSchedule: hasDose && hasFrequency && issues.length === 0,
    };
  }

  /** Suggested reminder times, minutes after midnight. Only a proposal to edit. */
  function suggestTimes(p) {
    const n = p.timesPerDay;
    if (n === null || n === undefined) return [];
    const hours = p.intervalHours;
    if (hours) {
      const out = [];
      for (let i = 0; i < n; i++) out.push((6 * 60 + i * hours * 60) % (24 * 60));
      return out;
    }
    if (n === 1) return [p.mealTiming === 'bedtime' ? 21 * 60 : 8 * 60];
    if (n === 2) return [480, 1200];
    if (n === 3) return [480, 840, 1200];
    if (n === 4) return [360, 720, 1080, 1320];
    const step = Math.floor((16 * 60) / (n - 1));
    const out = [];
    for (let i = 0; i < n; i++) out.push(6 * 60 + i * step);
    return out;
  }

  // ---------- prescription splitter ----------
  const RE_NUMBERED = /^\s*(\d{1,2})\s*[.)](?!\d)/;
  const RE_RX = /^\s*(?:rx|℞)(?![a-z])/i;
  const RE_SIG = /(?<![a-z])sig(?![a-z])/i;

  function byStarts(lines, starts, method) {
    const items = [];
    for (let k = 0; k < starts.length; k++) {
      const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
      items.push(lines.slice(starts[k], end).join('\n'));
    }
    return { header: lines.slice(0, starts[0]).join('\n'), items, method };
  }

  function split(text) {
    const single = { header: '', items: [text], method: 'single' };
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    let result = null;

    const numStarts = [], nums = [];
    lines.forEach((l, i) => {
      const m = l.match(RE_NUMBERED);
      if (m) { numStarts.push(i); nums.push(parseInt(m[1], 10)); }
    });
    let sequential = nums.length >= 2;
    for (let k = 0; k < nums.length && sequential; k++) if (nums[k] !== k + 1) sequential = false;
    if (sequential) result = byStarts(lines, numStarts, 'numbered');

    if (!result) {
      const rxStarts = [];
      lines.forEach((l, i) => { if (RE_RX.test(l)) rxStarts.push(i); });
      if (rxStarts.length >= 2) result = byStarts(lines, rxStarts, 'rx');
    }

    if (!result) {
      const sigLines = [];
      lines.forEach((l, i) => { if (RE_SIG.test(l)) sigLines.push(i); });
      if (sigLines.length >= 2) {
        const items = [];
        let from = 0;
        for (let k = 0; k < sigLines.length; k++) {
          const end = k === sigLines.length - 1 ? lines.length : sigLines[k] + 1;
          items.push(lines.slice(from, end).join('\n'));
          from = sigLines[k] + 1;
        }
        result = { header: '', items, method: 'sig' };
      }
    }

    if (!result) return single;
    // Guard: count as several medicines only if at least two items carry a dose or schedule.
    const withInstr = result.items.filter((it) => {
      const p = parse(it);
      return p.hasDose || p.hasFrequency;
    }).length;
    return withInstr >= 2 ? result : single;
  }

  const RE_MARKER = /^\s*\d{1,2}\s*[.)](?!\d)\s*/;
  const RE_RX_WORD = /^\s*(?:rx|℞)(?![a-z])[\s.:]*/i;
  const RE_QTY = /#\s*\d+/g;
  const RE_START_DIRECTIVE = /^(?:take|inumin|uminom|sig)(?![a-z])/i;

  /** First printed line without "1.", "Rx" or "#30". Never used for dose or schedule. */
  function suggestName(item) {
    for (const line of item.split('\n')) {
      let s = line.replace(RE_MARKER, '').replace(RE_RX_WORD, '').replace(RE_QTY, '');
      s = s.replace(/\s+/g, ' ').trim();
      s = s.replace(/^[\s.,:;\-]+|[\s.,:;\-]+$/g, '');
      if (!s) continue;
      if (RE_START_DIRECTIVE.test(s) || RE_SIG.test(s)) return '';
      return s.length > 40 ? s.substring(0, 40).trim() : s;
    }
    return '';
  }

  const api = { parse, suggestTimes, split, suggestName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GamedCore = api;
})(this);
