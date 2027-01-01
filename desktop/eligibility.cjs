// Pure interpretation. A work permit and a need for employer sponsorship
// are different facts. No nationality, home address or resume inference.
const text = s =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\bu\.s\.(?:a\.)?/g, 'us')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const binary = value => (['yes', 'no'].includes(value) ? value : '');
const invert = value => (value === 'yes' ? 'no' : value === 'no' ? 'yes' : '');
const deny = { key: 'eligibilityReview', meaning: 'uncertain' };
const asksNow = q => /\b(?:now|current(?:ly)?|today|present(?:ly)?|at this time)\b|目前|现在|当前/.test(q);

function question(raw) {
  const q = text(raw);
  const sponsor = /sponsor|担保|工签支持/.test(q);
  const permit =
    /\bauthori[sz](?:ed|ation)\b.{0,35}\b(?:work|employ)|work authori[sz]ation|eligible to work|right to work|legally (?:able|permitted|allowed) to work|工作许可|合法工作|合法就业/.test(
      q
    );
  if (!sponsor && !permit) return null;
  if (
    /acknowledge|understand|certif|agree|declare|accept|confirm that|company (?:does|can)|not (?:offer|provide)|unless|except|only if|\bif\b|citizen|permanent resident|是否理解|知悉|声明|同意|承诺/.test(
      q
    )
  )
    return deny;
  // An employer saying "us" is not a country reference.
  if (/\b(?:from|by|with|join|for|ask|require|need|employ|work with) us\b|\bus to (?:apply|sponsor|file|provide)\b/.test(q))
    return deny;
  const regions = [
    ['US', /\bunited states\b|\busa?\b|美国/],
    ['CA', /\bcanad(?:a|ian)\b|加拿大/],
    ['GB', /\b(?:uk|united kingdom|britain)\b|英国/],
    ['AU', /\baustralia\b|澳大利亚|澳洲/],
    ['IN', /\bindia\b|印度/],
    ['DE', /\bgermany\b|德国/],
    ['CN', /\bchina\b|中国/],
    ['FR', /\bfrance\b|法国/],
    ['SG', /\bsingapore\b|新加坡/],
  ].filter(([, rx]) => rx.test(q));
  if (
    regions.length > 1 ||
    /\b(?:japan|ireland|netherlands|spain|switzerland|mexico|brazil|europe|eu|uae|korea|italy|new zealand)\b|日本|欧洲|爱尔兰|德国和/.test(
      q
    )
  )
    return deny;
  if (
    /\b(?:starting|upon|during|until|before|after|if|unless|except|expires?|provided|will graduate)\b|\b\d+\s*(?:months?|years?)\b|\b(?:19|20)\d\d\b/.test(
      q
    )
  )
    return deny;
  if (/\b(?:need|want|require|ask|expect) us (?:to|for)\b/.test(q)) return deny;
  if (/\bsponsorship in (?!the future|the country|the united states|canada|the us|the uk)/.test(q) && !regions.length)
    return deny;
  const country = regions[0]?.[0] || '';
  if (
    !country &&
    /\b(?:work|employed|employment|visa sponsorship|authorization) (?:in|for) (?!the future\b|the country\b|this (?:country|role|position)|a visa|employment visa|our company|any employer)|(?:在|为).{1,6}(?:国|境内)/.test(
      q
    )
  )
    return deny;
  if (
    /\b(?:before|after|until|conditional|depending|provided|expire[sd]?|expiration|renewal|but|except)\b|到期|除非|如果|是否不|不需要.*不/.test(
      q
    )
  )
    return deny;
  const now = asksNow(q);
  const future = /\b(?:future|later|ever|subsequently|eventually)\b|未来|将来|以后/.test(q);
  const either = now && future && /\bor\b|或/.test(q);
  const unlimited = /indefinit|permanently|unrestricted|without restriction|永久|无限期/.test(q);
  const without =
    /\bwithout (?:the need (?:for|of) |requiring |needing |having to obtain )?(?:an? )?(?:(?:employment|work|visa|employer|company|any|immigration) ){0,4}sponsor|无需.{0,12}担保|不需要.{0,12}担保/.test(
      q
    );
  // The negation applies only to sponsorship in this conjunction.
  if (permit && !future && !unlimited && !/\b(?:not|never|without)\b/.test(q.split(' and ')[0]) &&
      /\band (?:do not|don't) (?:need|require) (?:visa |employer )?sponsorship[?*. ]*$/.test(q))
    return { key: 'authorizedWithoutSponsorship', meaning: 'without', country };
  if (/\b(?:not|never|cannot|unable|unable to|ineligible|unauthori[sz]ed)\b|n't\b|不(?:是|能|具备|确定)|并非|无需不/.test(q))
    return deny;
  if (now && future && !either) return deny;
  if (without) {
    if (
      !permit &&
      !/\b(?:can|could|able to|may) (?:you |i )?(?:legally )?work\b|可以工作|能否.{0,14}工作|能.{0,12}工作/.test(q)
    )
      return deny;
    if (future && !unlimited) {
      // An "or" elsewhere in the question cannot join the two periods.
      const period = now ? /\b(?:now|currently) or in (?:the )?future\b/ : /\bsponsorship\b.*\bin the future\b/;
      if (!period.test(q) || !/\bwithout\b.*\bsponsorship\b/.test(q) || (!now && /\bor\b/.test(q))) return deny;
      return { key: 'authorizedWithoutSponsorship', meaning: 'withoutFuture', country };
    }
    return { key: 'authorizedWithoutSponsorship', meaning: unlimited ? 'indefinite' : 'without', country };
  }
  if (/\bwithout\b|无需|不需要/.test(q) || unlimited) return deny;
  if (sponsor) {
    if (permit || !/\b(?:require|need|requires|needs|requiring|needing|request|seeking)\b|需要|要求/.test(q)) return deny;
    return { key: 'needsSponsorship', meaning: either ? 'either' : future ? 'future' : 'now', country };
  }
  if (future) return deny;
  return { key: 'workAuthorized', meaning: 'authorized', country };
}

function resolve(q, facts, jobCountry, reviewMode) {
  if (
    !q ||
    !facts ||
    !facts.country ||
    q === deny ||
    facts.blocked ||
    (q.country && q.country !== facts.country) ||
    (jobCountry && jobCountry !== facts.country)
  )
    return '';
  const authorized = binary(facts.authorized),
    now = binary(facts.now),
    future = binary(facts.future);
  switch (q.meaning) {
    case 'authorized':
      return authorized;
    case 'now':
      return now;
    case 'future':
      return future;
    case 'either':
      return now === 'yes' || future === 'yes' ? 'yes' : now === 'no' && future === 'no' ? 'no' : '';
    case 'without':
      return authorized && now ? (authorized === 'yes' && now === 'no' ? 'yes' : 'no') : '';
    case 'withoutFuture':
      if (!future && reviewMode === 'smart') return '';
      if (authorized === 'no' || now === 'yes' || future === 'yes') return 'no';
      return authorized && now && future ? 'yes' : '';
    case 'indefinite':
      return authorized && now && future && binary(facts.indefinite)
        ? authorized === 'yes' && now === 'no' && future === 'no'
          ? facts.indefinite
          : 'no'
        : '';
    default:
      return '';
  }
}

function flatAnswer(q, profile) {
  if (q.country && profile.jobCountry && q.country !== profile.jobCountry) return '';
  const country = q.country || profile.jobCountry || 'unspecified';
  const sponsorship = binary(profile.needsSponsorship);
  return resolve(q, { country, authorized: profile.workAuthorized, now: sponsorship, future: sponsorship }, country);
}

// A plain sponsorship question also has meaning 'now'. Only explicit
// present-day wording excludes a permit for the confirmed start date.
function scopeFor(raw, profile, region, subject = question(raw)) {
  const scopes = profile.scopes || [profile.eligibility].filter(Boolean);
  const candidates = region ? scopes.filter(scope => scope.country === region) : scopes;
  const current = candidates.filter(scope => !scope.upcoming);
  if (current.length > 1) return;
  if (current.length && (profile.reviewMode !== 'basic' || resolve(subject, current[0], profile.jobCountry))) return current[0];
  if (asksNow(text(raw))) return;
  const later = candidates.filter(scope => scope.appliesToStartDate);
  return later.length === 1 ? later[0] : undefined;
}

function answer(field, profile, key) {
  const raw = field.label || field.name || field.placeholder;
  const q = question(raw);
  const hasUpcoming = profile.scopes?.some(scope => scope.upcoming);
  // Use the same flat facts for unreviewed autofill and scheduled actions.
  // Never project those values into the scoped review policy.
  if (profile.reviewEnabled === false && !profile.reviewMode && !hasUpcoming) {
    if (q?.meaning === 'withoutFuture') return flatAnswer(q, profile);
    key ??= q?.key;
    if (key !== 'authorizedWithoutSponsorship') return String(profile[key] || '').trim();
    if (profile.needsSponsorship === 'yes') return 'no';
    return profile.workAuthorized === 'yes' && profile.needsSponsorship === 'no' ? 'yes' : '';
  }
  // Old flat records can be displayed, but never infer a time range for
  // sponsorship. Desktop snapshots always include an explicit scope.
  if (!hasUpcoming && q?.meaning === 'authorized' && !Object.hasOwn(profile, 'eligibility')) return binary(profile.workAuthorized);
  if (profile.blocked) return '';
  const scopes = profile.scopes || [profile.eligibility].filter(Boolean);
  const region = q?.country || profile.jobCountry;
  const scope = scopeFor(raw, profile, region, q);
  if (profile.reviewMode === 'basic' && q && q !== deny && (!scope || scope.upcoming)) {
    const current = scopes.filter(x => !x.upcoming);
    if (!current.length || (current.length === 1 && (!region || current[0].country === region))) {
      const typed = flatAnswer(q, profile);
      if (typed) return typed;
    }
  }
  return resolve(q, scope, profile.jobCountry, profile.reviewMode);
}

function answerCountry(field, profile) {
  const raw = field.label || field.name || field.placeholder;
  const subject = question(raw);
  return subject?.country || profile.jobCountry || scopeFor(raw, profile, '', subject)?.country;
}

function optionValue(option, key, country) {
  const value = text(option)
    .replace(/[.!。*]+$/g, '')
    .trim();
  if (/^(yes|是|有|是的)$/.test(value)) return 'yes';
  if (/^(no|否|没有)$/.test(value)) return 'no';
  // A prefix alone does not establish the meaning of a longer row. Match
  // the entire statement so a condition or a second claim cannot slip in.
  const lead = /^(yes|no)[,:，–— ]+(.+)$/.exec(value);
  const statement = lead ? lead[2] : value;
  const agrees = polarity => !lead || lead[1] === polarity ? polarity : '';
  const sponsor = /^i (?:(do|will|do not|don't|will not|won't) )?(?:need|require) (?:(?:visa|employer|employment|company) ){0,2}sponsorship(?: now| in the future| now or (?:at any time )?in (?:the )?future)?$/.exec(statement);
  if (sponsor && key === 'needsSponsorship')
    return agrees(/not|n't/.test(sponsor[1]) ? 'no' : 'yes');
  if (!lead || !['workAuthorized', 'authorizedWithoutSponsorship'].includes(key)) return '';

  const without = / (?:without (?:requiring |needing |the need for )?|and (?:i )?(?:do not|don't) (?:need|require) )(?:(?:employer|employment|visa|company) ){0,2}sponsorship$/;
  const combined = key === 'authorizedWithoutSponsorship';
  if (without.test(statement) !== combined) return '';
  const claim = statement.replace(without, '');
  const place = / in (?:the )?(?:us|usa|united states(?: of america)?|canada|uk|united kingdom|australia|india|germany|china|france|singapore)$/.exec(claim);
  if (place && country && question('authorized to work' + place[0])?.country !== country) return '';
  const work = place ? claim.slice(0, place.index) : claim;
  const permit = /^(?:i am|i'm) (not )?(?:legally )?authori[sz]ed(?: to work)?$/.exec(work);
  if (permit) return agrees(permit[1] ? 'no' : 'yes');
  const able = /^i (can|cannot|can't|can not) (?:legally )?work$/.exec(work);
  if (able) return agrees(able[1] === 'can' ? 'yes' : 'no');
  return '';
}
function optionIndex(key, wanted, options, country) {
  if (!binary(wanted)) return -1;
  const values = options.map(option => optionValue(option, key, country));
  const index = values.indexOf(wanted);
  return index >= 0 && index === values.lastIndexOf(wanted) && values.includes(invert(wanted)) ? index : -1;
}
const keys = ['workAuthorized', 'needsSponsorship', 'authorizedWithoutSponsorship', 'eligibilityReview'];
// Forms often store a binary answer under a machine name instead of the question text.
function eligibilityLabel(raw) {
  const label = String(raw || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  if (/consent|privacy|signature|salary|compensation|terms|token|password|secret|同意|隐私|薪资/i.test(label)) return '';
  if (/^(?:visa |employer )?sponsorship$/i.test(label)) return 'Need sponsorship';
  if (/^work authori[sz]ed$/i.test(label)) return 'Authorized to work';
  const q = question(label);
  return q && q !== deny ? label : '';
}

function represented(label, fields) {
  const hidden = question(eligibilityLabel(label));
  if (!hidden) return false;
  return fields.some(field => {
    const visible = question(eligibilityLabel(field.label));
    return visible && visible.meaning === hidden.meaning &&
      (!hidden.country || !visible.country || visible.country === hidden.country);
  });
}

// Use the same classifier in the isolated reader before accessing a hidden value.
const LABEL_SOURCE = `(() => {
  const text = ${text}, deny = {}, asksNow = ${asksNow};
  ${question}
  ${eligibilityLabel}
  ${represented}
  return { eligibilityLabel, represented };
})()`;
module.exports = { question, resolve, answer, scopeFor, answerCountry, optionIndex, optionValue, keys, eligibilityLabel, represented, LABEL_SOURCE };
