/**
 * Scope Line Utilities for text-cleaner.js / didactic-blocks.js (100% offline, deterministic).
 * - publisher fluff: copyright / licensing boilerplate, photo credits, URL promo lines and sentences
 * - sidebar box headers (technology notes, explorations) whose whole box is skipped
 * - enumerated display rows ("$$1.\lim .. \quad 2.\lim ..$$") split into one item per line
 * - prose helpers moved out of text-cleaner.js: de-hyphenating line joiner and code fences
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const FLUFF_LINE_RES = [
    /^(?:copyright\b|©|\(c\)\s*(?:19|20)\d\d)/i,
    /\ball\s+rights\s+reserved\b/i,
    /\bmay\s+not\s+be\s+(?:copied|reproduced|scanned|duplicated)\b/i,
    /\beditorial\s+review\s+has\s+deemed\b/i,
    /\breserves\s+the\s+right\s+to\s+remove\b/i,
    /\bISBN(?:-1[03])?\b\s*:?\s*[\d-]{9,}/i,
    /\blibrary\s+of\s+congress\b/i,
    /^printed\s+in\s+(?:the\s+)?[A-Z]/i,
    /^(?:photo|image|illustration|art|text)\s+credits?\b/i,
    /\/\s*(?:shutterstock|getty\s*images|istock(?:photo)?|alamy|corbis|science\s+source|the\s+image\s+works)\b/i,
    /^(?:https?:\/\/|www\.)\S+$/i,
    /\bfor\s+tutorial\s+help\s+and\s+worked-out\s+solutions\b/i,
    /^(?:about\s+the\s+authors?|acknowledg(?:e)?ments|preface|dedication)$/i,
  ];
  const PROMO_SENTENCE_RE = /(?:^|\s)(?:See|Visit|Go\s+to)\s+(?:www\.)?[A-Za-z][\w-]*\.(?:com|org|net|edu)\b[^.!?]*(?:[.!?]|$)/g;
  const CAPTION_TAIL_RE = /\s*\*\*(?:Figure|Table)\s+(?:[A-Z]\.)?[A-Z]?\d+(?:\.\d+)*\*\*\s*$/;
  const BOX_HEAD_RE = /^(?:TECHNOLOGY\s+PITFALL|EXPLORATION|FOR\s+FURTHER\s+INFORMATION|SECTION\s+PROJECT|PUTNAM\s+EXAM\s+CHALLENGE)\b/i;
  const ENUM_MARK = String.raw`(?:(\d{1,2}|[a-z])\.|\(([a-z])\))`;
  const ENUM_HEAD_RE = new RegExp(String.raw`^${ENUM_MARK}\s*(?=[\\A-Za-z(\[|])`);
  const ENUM_SPLIT_RE = /\\quad\s*(?=(?:(?:\d{1,2}|[a-z])\.|\([a-z]\))\s*[\\A-Za-z(\[|])/;

  const isFluffLine = (plain) => {
    const s = String(plain || '').replace(/\*\*/g, '').trim();
    return s.length > 0 && FLUFF_LINE_RES.some((re) => re.test(s));
  };

  /** Removes "See Site.com for ..." promo sentences and a glued trailing "**Figure 1.23**" label. */
  const stripPromo = (text) => String(text || '').replace(PROMO_SENTENCE_RE, ' ').replace(CAPTION_TAIL_RE, '').replace(/[ \t]{2,}/g, ' ').trim();

  /** Boxed side notes (calculator pitfalls, explorations, further-reading pointers): the whole box is skipped. */
  const isBoxHeader = (plain) => BOX_HEAD_RE.test(String(plain || '').replace(/\*\*/g, '').trim());

  /** "$$1.A\quad 2.B$$" -> ["1. $A$", "2. $B$"]; any other line comes back unchanged as [fmt]. */
  function splitEnumerated(fmt) {
    const s = String(fmt || '').trim();
    const m = s.match(/^\$\$([\s\S]+)\$\$$/);
    if (!m || !ENUM_HEAD_RE.test(m[1].trim())) return [s];
    const parts = m[1].trim().split(ENUM_SPLIT_RE);
    const out = [];
    for (const raw of parts) {
      const part = String(raw || '').trim();
      const head = part.match(ENUM_HEAD_RE);
      if (!head) return [s];
      const label = head[1] ? `${head[1]}.` : `(${head[2]})`;
      const body = part.slice(head[0].length).replace(/\\quad\s*$/, '').trim();
      if (!body) return [s];
      out.push(`${label} $${body}$`);
    }
    return out.length ? out : [s];
  }

  const CURRENCY_RE = /\$\s*\d[\d,]*(?:\.\d+)?(?=$|[\s,;:)!?.”’"'—–\-/+\]%]|[kKmMbB]\b|\.(?![A-Za-z0-9$]))/g;
  const ORDINAL_RE = /^(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|nth)$/;
  const NON_COMPOUND_SUFFIX_RE = /^(?:ly|ary|arily|ed|ing|er|est|ness|ment|tion|sion|ity|ive|ous|al|ic|s|es|ish|less|ie|teen|ty|th|ton|way|forward|born|self|selves|where|thing|body|one|time|ward|wards|wise)$/;
  const SINGLE_PREFIX_RIGHT_RE = /^(?:axis|axes|intercept|intercepts|coordinate|coordinates|value|values|test|tests|tree|trees|cell|cells|shaped|ray|rays|bit|bits|byte|bytes|way|fold|point|points|step|steps|pass|dimensional|sided|order|degree|tuple|tuples|means|nearest|protein|proteins|indexed|node|nodes|substitution|mail|commerce|th)$/;
  const PREFIX_RIGHT = {
    self: /^(?!ish$|less$|ie$|selves$)[a-z]{3,}$/,
    well: /^(?:defined|behaved|known|ordered|posed|formed|conditioned|structured|tested|suited|established|balanced|founded|understood)$/,
    ill: /^(?:conditioned|posed|defined|behaved|formed)$/,
    cross: /^(?:origin|section|sectional|product|validation|reference|platform|check|talk|tab|linked|reactive|resistance|column|page|cutting)$/,
    non: /^(?:negative|zero|empty|linear|trivial|singular|differentiable|increasing|decreasing|constant|standard|uniform|overlapping|continuous|autonomous|abelian|parametric|blocking|deterministic|functional|essential|invasive|specific|steroidal|suppurative|text|code|margin|crossing|math|null|blank|ascii|latin|alphanumeric|space|print|printable)$/,
  };
  const COMPOUND_RIGHT = {
    degree: /^(?:first|second|third|fourth|fifth|sixth|nth|high|higher|low|lower|even|odd|zero|one|two|three|four|single|double|multi|same|fixed|variable|full|half)$/,
    order: /^(?:first|second|third|fourth|fifth|nth|zero|one|two|high|higher|low|lower|same|mixed|partial|total|strict|reading|byte|bit|row|column|in|pre|post)$/,
    sided: /^(?:one|two|three|four|five|six|many|multi|single|double|left|right|both|even|odd|n)$/,
    dimensional: /^(?:one|two|three|four|five|n|k|single|double|multi|high|low|finite|infinite|cross)$/,
    valued: /^(?:real|complex|vector|scalar|single|multi|integer|boolean|set|matrix|function|two|many|high|low)$/,
    variable: /^(?:single|multi|two|one|three|many|real|complex)$/,
    term: /^(?:long|short|near|medium|single|two|multi|general|nth|cross|leading|constant)$/,
    level: /^(?:high|low|top|mid|entry|system|bit|byte|word|page|line|block|cell|row|user|kernel|node|gate|chip|sea|ground|two|three|single)$/,
    based: /^(?!a$|de$|un$|re$|ba$|bi$|cu$|da$|di$|em$|en$|in$|ob$|sub$)[a-z]{3,}$/,
    oriented: /^(?!re$|dis$|un$|mis$)[a-z]{3,}$/,
    driven: /^(?!over$|out$|un$)[a-z]{3,}$/,
    defined: /^(?:well|ill|piecewise|user|self|recursively|inductively|implicitly|explicitly|locally|globally)$/,
    behaved: /^(?:well|ill|badly|nicely)$/,
    known: /^(?:well|best|little|lesser|widely)$/,
    hand: /^(?:left|right|first|second|third|single|double|even|heavy|light|free|open|empty|two|one)$/,
    handed: /^(?:left|right|single|double|even|heavy|light|free|open|empty|two|one)$/,
    point: /^(?:fixed|floating|two|three|four|five|n|single|double|multi|saddle|focal|melting|boiling|freezing|starting|turning|percentage|decimal)$/,
    numbered: /^(?:odd|even|low|high|double|single)$/,
    free: /^(?!care$|set$|un$)[a-z]{3,}$/,
    time: /^(?:real|compile|build|load|link|design|full|part|one|first|second|constant|linear|polynomial|exponential|logarithmic|quadratic|continuous|discrete|long|short|all)$/,
    case: /^(?:worst|best|average|edge|corner|use|test|special|mixed|title|camel|snake)$/,
    angle: /^(?:half|double|triple|right|wide|small|acute|obtuse|phase|solid)$/,
    step: /^(?:single|multi|two|three|one|half|time|first|next|lock)$/,
    way: /^(?:one|two|three|four|multi|n|k|all)$/,
    rate: /^(?:first|second|third|top|high|low|flat|fixed|variable|bit|baud|data|frame|clock|sample|error|interest|growth|decay|flow|birth|death|heart|tax|exchange|discount|inflation)$/,
    only: /^(?:read|write|append|image|text|view|local|static|client|server|host|audio|video|cpu|gpu|memory|cache)$/,
    open: /^(?:half|wide)$/,
    closed: /^(?:half)$/,
    ended: /^(?:open|closed|double|single)$/,
    form: /^(?:closed|free|short|long|normal|reduced|standard)$/,
    loop: /^(?:closed|open|inner|outer|for|while)$/,
    circuit: /^(?:short|open|closed|integrated)$/,
    source: /^(?:open|closed|single|multi|point)$/,
    length: /^(?:fixed|variable|arc|zero|full|half|unit|path|word|line|run)$/,
    width: /^(?:fixed|variable|zero|full|half|double|line|pulse|band)$/,
    size: /^(?:fixed|variable|full|half|mid|page|block|step|sample|window|font)$/,
    pitch: /^(?:fixed|variable|high|low|line)$/,
    precision: /^(?:single|double|half|high|low|mixed|fixed|arbitrary|quad|extended)$/,
    threaded: /^(?:multi|single|fine|coarse)$/,
    column: /^(?:multi|single|two|three|four|cross|left|right)$/,
    page: /^(?:multi|single|two|full|half|cross|front|back)$/,
    pass: /^(?:single|two|multi|one|high|low|band|all)$/,
    stage: /^(?:single|two|multi|first|second|late|early)$/,
    part: /^(?:two|three|multi|four|sub)$/,
    factor: /^(?:multi|two|single|common|scale|load|power|form)$/,
    speed: /^(?:high|low|full|half|top|constant|variable)$/,
    frequency: /^(?:high|low|radio|audio|mid|carrier|clock)$/,
    energy: /^(?:high|low|free|zero|kinetic|potential|activation|binding)$/,
    pressure: /^(?:high|low|blood|air|water|vapor|partial)$/,
    density: /^(?:high|low|energy|power|flux|current|charge|mass|probability)$/,
    resolution: /^(?:high|low|super|full|sub)$/,
    quality: /^(?:high|low|top|poor|good|air|water|image|print)$/,
    power: /^(?:high|low|full|half|zero|horse|solar|nuclear|electric|mental)$/,
    voltage: /^(?:high|low|zero|over|under|line|gate|supply)$/,
    temperature: /^(?:high|low|room|constant|critical|ambient)$/,
    risk: /^(?:high|low|at|no|zero)$/,
    priority: /^(?:high|low|top|fixed|dynamic|static)$/,
    range: /^(?:long|short|mid|wide|full|close|broad|narrow)$/,
    scale: /^(?:full|large|small|fine|coarse|gray|grey|log|time|length|multi)$/,
    grained: /^(?:fine|coarse|medium)$/,
    purpose: /^(?:general|special|single|all|multi|dual)$/,
    shaped: /^(?:rod|spiral|corkscrew|comma|bell|ring|star|wedge|fan|cone|dome|pear|cup|disc|disk|spindle|crescent|heart|diamond|u|s|v|t|y|l|c)$/,
    dependent: /^(?:dose|time|voltage|temperature|state|path|context|data|size|rate|age|frequency|density|concentration|scale|order|position|direction|angle|spin|ph)$/,
    mediated: /^(?:cell|antibody|receptor|enzyme|immune|complement|channel|carrier|transport|host|vector|drug)$/,
    gated: /^(?:voltage|ligand|mechanically|ion|proton|light|stretch|time)$/,
    linked: /^(?:enzyme|cross|singly|doubly|sex|gene|x|y)$/,
    soluble: /^(?:water|fat|lipid|oil|acid|alkali|alcohol)$/,
    stable: /^(?:heat|acid|cold|shelf|time|lyapunov)$/,
    labile: /^(?:heat|acid|alkali|oxygen|photo)$/,
    positive: /^(?:gram|false|true|net|non|double)$/,
    negative: /^(?:gram|false|true|net|non|double)$/,
    spectrum: /^(?:broad|narrow|full|wide|spread)$/,
    acting: /^(?:fast|slow|long|short|rapid|quick|direct|indirect|dual|self)$/,
    stranded: /^(?:double|single|multi|triple)$/,
    continuous: /^(?:right|left|piecewise|uniformly|locally|lipshitz|lipschitz|absolutely)$/,
    connected: /^(?:simply|path|arc|strongly|weakly|multiply|locally|edge|vertex|k)$/,
    smooth: /^(?:piecewise|locally)$/,
    linear: /^(?:piecewise|log|semi|quasi|non|bi|multi|sub|super)$/,
    readable: /^(?:machine|human|screen)$/,
    facing: /^(?:user|client|customer|front|public|forward|backward|inward|outward|upward|downward)$/,
    side: /^(?:client|server|left|right|flip|by|one|two|other|hand|road|curb|bed|hill|lake|sea|river|water)$/,
    triggered: /^(?:edge|level|clock|event|pulse|positive|negative)$/,
    sensitive: /^(?:case|level|edge|context|time|price|heat|light|acid|oxygen|pressure|touch|phase|order|type|font)$/,
    adder: /^(?:half|full|carry|ripple|parallel|serial|binary|bcd)$/,
    flop: /^(?:flip)$/,
    robin: /^(?:round)$/,
    first: /^(?:depth|breadth|best|offline|privacy|mobile|local|safety|human|user|test|api|data|cloud)$/,
    come: /^(?:first)$/,
    served: /^(?:first|last)$/,
    in: /^(?:built|check|log|sign|opt|plug|add|drop|fill|lead|lock|fade|phase|stand|walk|drive|write|read|last|first|all)$/,
    out: /^(?:worked|cut|laid|spread|spaced|fan|fade|drop|opt|log|sign|check|roll|call|print|read|write|first|last|all|carry)$/,
    up: /^(?:follow|set|look|warm|pull|built|scale|start|back|clean|pick|pop|roll|sign|line|step|bottom|top|speed|ramp|mock|mark|lock|wake|stand|run|hold|make)$/,
    down: /^(?:drop|pull|top|break|shut|slow|scale|step|cut|lock|mark|knock|cool|count|drill|hand|lay|let|melt|pass|run|set|sit|take|tear|touch|turn|wind|write)$/,
    off: /^(?:trade|cut|drop|fall|hand|kick|lay|level|log|pay|play|pull|put|round|run|send|set|show|shut|sign|spin|stand|start|take|tie|time|tip|turn|walk|write|one|two)$/,
    over: /^(?:left|carried|cross|roll|hand|turn|take|pass|fail|switch|hold|hang|pull|push|run|spill|start|step|stop|walk|write)$/,
    making: /^(?:decision|policy|rule|law|sense|choice|match|peace|noise|profit|money|trouble)$/,
    solving: /^(?:problem|puzzle|equation|constraint)$/,
    checking: /^(?:error|type|bounds|range|spell|fact|self|double|cross|parity|model|null)$/,
    correcting: /^(?:error|self)$/,
    detecting: /^(?:error|edge|fault|collision|fraud|peak|zero)$/,
    handling: /^(?:error|exception|event|signal|string|file|data|fault)$/,
    balancing: /^(?:load|self|auto|tree)$/,
    limiting: /^(?:rate|band|current|voltage|speed|force|power|self)$/,
    table: /^(?:truth|hash|lookup|look|pivot|state|symbol|routing|page|jump|dispatch|virtual|cross)$/,
    space: /^(?:state|phase|vector|color|colour|name|user|kernel|address|white|free|null|row|column|metric|sample|search|solution|feature|latent|half)$/,
    value: /^(?:mean|intermediate|extreme|initial|boundary|expected|absolute|singular|truth|default|key|present|future|face|market|book|fair|net|par|p|t|z|q|x|y)$/,
    squares: /^(?:least|chi)$/,
    square: /^(?:chi|least|root|mean)$/,
    squared: /^(?:chi|mean|root|r)$/,
    black: /^(?:red|pitch|jet|coal|blue)$/,
    carry: /^(?:ripple|lookahead|end)$/,
    lookahead: /^(?:carry|one|two|k)$/,
    complement: /^(?:one|ones|two|twos|nine|nines|ten|tens)$/,
    high: /^(?:active|sky|mile|knee|waist|chest|ankle)$/,
    low: /^(?:active|all|record)$/,
    base: /^(?:acid|data|knowledge|code|zero|one|home|fan|user|install|power|time|broad|narrow)$/,
    pair: /^(?:base|ion|electron|cooper|twisted|key|name|value|ordered)$/,
    helix: /^(?:double|alpha|triple|left|right)$/,
    sheet: /^(?:beta|balance|fact|cheat|work|spread|data|style|cover|spec|tear|reference)$/,
    lactam: /^(?:beta)$/,
    fast: /^(?:acid|break|stead|hold|fail|run)$/,
    forming: /^(?:spore|film|bond|habit|ion|pair|salt|acid|gas|ring|chain|gel|clot|stone|crystal|ice|cloud|star|planet)$/,
    threatening: /^(?:life)$/,
    line: /^(?:first|second|third|bottom|front|straight|single|multi|two|three|command|number|tangent|secant|power|delay|transmission|broken|dashed|dotted|solid|end)$/,
    written: /^(?:well|poorly|badly|pre|re|co|ghost|type|under|over)$/,
    printed: /^(?:hand|pre|re|laser|screen|over|fine|small|large|bold)$/,
    built: /^(?:hand|pre|re|custom|home|purpose|well|poorly|newly|freshly|self|in)$/,
    cut: /^(?:hand|pre|short|clear|clean|rough|close|cross|deep|half|laser|die)$/,
    checked: /^(?:hand|fact|type|bounds|spell|self|double|cross|well|pre|un)$/,
    party: /^(?:third|first|second|multi|two|one|single|non|bi|all|cross)$/,
    click: /^(?:one|two|double|single|right|left|middle|zero)$/,
    word: /^(?:one|two|three|four|single|multi|key|pass|buzz|catch|code|cross|fore|head|loan|root|stop|sub|watch)$/,
    end: /^(?:front|back|high|low|top|bottom|dead|tail|far|near|open|closed|split|week|year|month|day|rear|west|east|north|south|deep|shallow)$/,
    stack: /^(?:full|half|call|tech|dual|multi|single|short|deep)$/,
    shadow: /^(?:drop|cast|box|text)$/,
    copy: /^(?:hard|soft|carbon|blind|zero|deep|shallow|working|master|clean|backup|local)$/,
  };

  /** Strips escaped `\$` and literal prose currency (`$12.80`) before counting TeX math delimiters. */
  function countMathDollars(str) {
    const cleaned = String(str || '').replace(/\\\$/g, '').replace(CURRENCY_RE, '');
    return (cleaned.match(/\$/g) || []).length;
  }

  /**
   * True when `left-right` broken across a line wrap is a real hyphenated compound ("second-degree",
   * "cause-and-effect", "one-sided", "x-axis") rather than a syllabic wrap ("contin-uous", "straight-forward").
   */
  function shouldKeepHyphen(leftToken, rightWord) {
    const rawLeft = String(leftToken || '').trim();
    const right = String(rightWord || '').toLowerCase().replace(/[^a-z].*$/, '');
    if (!rawLeft || !right) return false;
    // Already hyphenated left half ("cause-and-" + "effect", "2-by-" + "2") always keeps its hyphen
    if (/[A-Za-z0-9][-‐‑][A-Za-z]+$/.test(rawLeft)) return true;
    const left = rawLeft.toLowerCase();
    // Single-letter or numeric prefix ("x-axis", "u-substitution", "32-bit", "2-dimensional")
    if (/^(?:[a-z]|\d+)$/.test(left)) return SINGLE_PREFIX_RIGHT_RE.test(right);
    // Ordinal modifier + standalone word ("second-degree", "first-order", "third-party"), never suffixes ("second-ary", "first-ly")
    if (ORDINAL_RE.test(left) && right.length >= 3 && !NON_COMPOUND_SUFFIX_RE.test(right)) return true;
    if (PREFIX_RIGHT[left] && PREFIX_RIGHT[left].test(right)) return true;
    const allowedLeft = COMPOUND_RIGHT[right];
    if (allowedLeft && allowedLeft.test(left)) return true;
    return false;
  }

  /** Joins a hyphen-ended line with the continuation line, keeping real compound hyphens and mending syllabic wraps. */
  function joinHyphenated(prev, next) {
    const p = String(prev || '');
    const t = String(next || '');
    const bold = p.match(/^((?:[\s\S]*?[\s(\[{“‘"'*])?)([A-Za-z0-9]+(?:[-‐‑][A-Za-z]+)*)[-‐‑]\*\*$/);
    const boldNext = bold && t.match(/^\*\*([a-z]{2,}[^*]*)\*\*([\s\S]*)$/);
    if (boldNext && countMathDollars(p) % 2 === 0) {
      const leftTok = bold[2];
      const keep = shouldKeepHyphen(leftTok, boldNext[1]);
      if (/^(?:[A-Za-z]|\d+)$/.test(leftTok) && !keep) return null;
      return `${bold[1]}${leftTok}${keep ? '-' : ''}${boldNext[1]}**${boldNext[2]}`;
    }
    const m = p.match(/^((?:[\s\S]*?[\s(\[{“‘"']|[\s\S]*?\*\*)?)([A-Za-z0-9]+(?:[-‐‑][A-Za-z]+)*)[-‐‑]$/);
    const nextWord = t.match(/^([a-z]{2,}\b[\s\S]*)$/);
    if (
      m &&
      nextWord &&
      !p.startsWith('```') &&
      !p.endsWith('`') &&
      countMathDollars(p) % 2 === 0 &&
      !t.startsWith('$') &&
      !t.startsWith('`')
    ) {
      const leftTok = m[2];
      const keep = shouldKeepHyphen(leftTok, nextWord[1]);
      // Single-letter/digit left tokens join ONLY when they form a recognized compound ("x-axis", "32-bit")
      if (/^(?:[A-Za-z]|\d+)$/.test(leftTok) && !keep) return null;
      return `${m[1]}${leftTok}${keep ? '-' : ''}${nextWord[1]}`;
    }
    return null;
  }

  /** Joins de-hyphenated prose wraps (`straight-` + `forward` -> `straightforward`, `second-` + `degree` -> `second-degree`) outside math/code. */
  function pushProseLine(out, text) {
    if (!out.length) {
      out.push(text);
      return;
    }
    const joined = joinHyphenated(out[out.length - 1], text);
    if (joined !== null) {
      out[out.length - 1] = joined;
      return;
    }
    out.push(text);
  }

  /** Converts a run of consecutive `line.isCode` rows into a fenced ``` block with x0 indentation. */
  function formatCodeFence(codeRun) {
    const baseX = Math.min(...codeRun.map((c) => (Number.isFinite(c.x0) ? c.x0 : 0)));
    const deltas = codeRun.map((c) => (Number.isFinite(c.x0) ? c.x0 - baseX : 0)).filter((d) => d >= 6);
    const step = deltas.length ? Math.max(8, Math.min(...deltas)) : Math.max(12, ((codeRun[0] && codeRun[0].fontSize) || 12) * 1.35);
    const rows = codeRun.map((c) => {
      const inner = c.raw.replace(/^`([\s\S]*)`$/, '$1').trim();
      const spaces = Number.isFinite(c.x0) ? Math.min(16, Math.max(0, Math.round((c.x0 - baseX) / step) * 2)) : 0;
      return `${' '.repeat(spaces)}${inner}`;
    });
    return ['```', ...rows, '```'].join('\n');
  }

  PDFStudy.scopeLines = {
    isFluffLine, stripPromo, isBoxHeader, splitEnumerated, pushProseLine, formatCodeFence,
    shouldKeepHyphen, joinHyphenated, countMathDollars,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.scopeLines;
  }
})(typeof window !== 'undefined' ? window : globalThis);
