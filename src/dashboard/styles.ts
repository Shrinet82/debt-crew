/** The body and table text size; chart text uses it too. */
export const BODY_FONT_PX = 14;

/** Rows that stagger in: 16ms apart, at most this many. */
export const STAGGER_ROWS = 12;
export const STAGGER_MS = 16;

const MONO = `ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace`;

const stagger = (): string =>
  Array.from({ length: STAGGER_ROWS }, (_, i) => `.stagger>:nth-child(${i + 1}){animation-delay:${i * STAGGER_MS}ms}`).join("") +
  `.stagger>:nth-child(n+${STAGGER_ROWS + 1}){animation:none}`;

const TOKENS = `
:root{color-scheme:light;--fg:#211912;--muted:#6e625a;--bg:#fff9f4;--surface:#f6eee8;--border:#e6ded8;--primary:#a55d12;
--on-primary:#ffffff;--accent:#1a7f8d;--ok:#2f7a4a;--fail:#b4372f;--mono:${MONO};
--pale:#f1d9c2;--edge:#b07848;
--ok-tint:rgba(47,122,74,.1);--ok-line:rgba(47,122,74,.3);--fail-tint:rgba(180,55,47,.1);--fail-line:rgba(180,55,47,.3);
--primary-tint:rgba(165,93,18,.1);--primary-line:rgba(165,93,18,.3);--muted-tint:rgba(110,98,90,.1);--muted-line:rgba(110,98,90,.3);
--shadow:0 1px 2px rgba(33,25,18,.06)}`;

const BASE = `
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:${BODY_FONT_PX}px/1.45 "Inter",system-ui,-apple-system,"Segoe UI",Ubuntu,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px;border-radius:2px}
code,pre,time,.mono,.chip a{font-family:var(--mono)}code,.mono{font-size:12px}h1.mono{font-size:18px}
.muted{color:var(--muted)}.small{font-size:12px}.ok-text{color:var(--ok)}.fail-text{color:var(--fail)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skip:focus{clip:auto;width:auto;height:auto;top:8px;left:8px;z-index:5;padding:6px 10px;background:var(--bg);border:1px solid var(--border);border-radius:6px}
h1{font-size:20px;font-weight:600;letter-spacing:-.01em;margin:0}
h2{font-size:15px;font-weight:600;letter-spacing:-.01em;margin:0}
h3{font-size:13px;font-weight:600;margin:16px 0 8px}
p{margin:0}`;

const SHELL = `
.shell{display:grid;grid-template-columns:232px minmax(0,1fr);min-height:100dvh}
.side{background:var(--surface);border-right:1px solid var(--border);display:flex;flex-direction:column;gap:12px;position:sticky;top:0;height:100dvh;padding:12px 8px}
.brand{display:flex;align-items:center;gap:8px;height:32px;padding:0 8px;font-weight:600;letter-spacing:-.01em;color:var(--fg)}
.brand:hover{text-decoration:none}
.logo{flex:none}.logo .blk{fill:var(--primary)}.logo .cut{fill:var(--surface)}
.side nav ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.side nav a,.side nav .off{position:relative;display:flex;align-items:center;gap:10px;height:30px;padding:0 10px;border-radius:6px;color:var(--muted);font-size:13px;font-weight:500}
.side nav a:hover{color:var(--fg);text-decoration:none}.side nav .off{opacity:.6}
.side nav a[aria-current="page"]{color:var(--fg);background:var(--bg)}
.side nav a[aria-current="page"]::before{content:"";position:absolute;left:0;top:7px;bottom:7px;width:2px;border-radius:1px;background:var(--primary)}
.icon{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.icon *{vector-effect:non-scaling-stroke}
.side-foot{margin-top:auto;border-top:1px solid var(--border);padding:12px 10px 4px;display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--muted)}
.side-foot .repo{display:flex;align-items:center;gap:8px;color:var(--fg);min-width:0}
.side-foot .repo span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.status{display:flex;align-items:center;gap:8px}.status.on{color:var(--fg)}
.dot{position:relative;width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none}.on>.dot{background:var(--ok)}
.main{min-width:0;display:flex;flex-direction:column}
.top{height:48px;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 24px;border-bottom:1px solid var(--border);background:var(--bg);position:sticky;top:0;z-index:2}
.crumbs{flex:1 1 auto;min-width:0}
.crumbs ol{display:flex;gap:6px;list-style:none;margin:0;padding:0;font-size:13px;line-height:20px;color:var(--muted);min-width:0;white-space:nowrap;overflow:hidden}
.crumbs li{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.crumbs li:first-child{flex-shrink:0}.crumbs li+li::before{content:"/";margin-right:6px}
.crumbs a{color:var(--muted)}.crumbs [aria-current]{color:var(--fg)}
.pill{flex:none;display:inline-flex;align-items:center;gap:8px;height:26px;padding:0 10px;border:1px solid var(--border);border-radius:13px;font-size:12px;color:var(--muted);white-space:nowrap}
.pill.on{color:var(--fg)}
.content{padding:24px;max-width:1200px;width:100%}`;

const PARTS = `
.stack{display:flex;flex-direction:column;gap:24px}
.split{display:flex;flex-wrap:wrap;align-items:flex-start;gap:24px}
.split>.figure{flex:1 1 320px;min-width:0}.split>.figure.dots-fig{flex-basis:496px}
.split-side{flex:1 1 auto;min-width:0}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr));gap:24px}
.page-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 24px}
.page-head .meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-top:6px;color:var(--muted);font-size:13px}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.card{border:1px solid var(--border);border-radius:8px;background:var(--bg);padding:20px;min-width:0}
.card-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 12px;margin-bottom:16px}
.card-head p{font-size:12px;color:var(--muted)}
.summary{font-size:13px;color:var(--muted)}.summary strong{color:var(--fg);font-weight:500}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:1px;background:var(--border);border:1px solid var(--border);border-radius:8px;overflow:hidden}
.kpi{background:var(--bg);padding:16px}
.kpi .v{font-size:20px;font-weight:600;letter-spacing:-.01em;line-height:1.2}.kpi.hero .v{font-size:32px}
.kpi .k{font-size:12px;color:var(--muted);margin-top:4px}
.v.kept,.v.repaired,.kept-text{color:var(--primary)}.v.rejected{color:var(--muted)}
.kpi .sub{font-size:12px;color:var(--muted);margin-top:2px}
.empty{color:var(--muted);font-size:13px}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{height:36px;padding:0 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle;white-space:nowrap}
th{height:32px;background:var(--surface);color:var(--muted);font-size:12px;font-weight:500}
td.wrap{white-space:normal;min-width:200px}
tbody tr:hover>td{background:var(--surface)}tbody tr:hover a{color:var(--fg)}
tr.section>th{background:var(--bg);height:40px;vertical-align:bottom;padding-bottom:6px}
.num{text-align:right}
.badge,.chip{display:inline-flex;align-items:center;gap:6px;height:20px;padding:0 8px;border-radius:6px;font-size:12px;font-weight:500;white-space:nowrap;
color:var(--muted);background:var(--muted-tint);border:1px solid var(--muted-line)}
a.chip:hover{text-decoration:none;border-color:var(--muted)}
.kept.badge,.kept.chip{color:var(--on-primary);background:var(--primary);border-color:var(--primary)}
.kept.chip a{color:var(--on-primary)}
.rejected.badge,.rejected.chip{color:var(--fg);background:var(--pale);border-color:var(--edge)}
.repaired.badge,.repaired.chip{color:var(--fg);background:var(--bg);border-color:var(--primary);padding-left:0;overflow:hidden}
.badge .edge,.chip .edge{flex:none;width:6px;height:18px;display:block}
.chips{display:flex;flex-wrap:wrap;gap:6px}
dl.facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;margin:0;font-size:13px}
dl.facts dt{color:var(--muted)}dl.facts dd{margin:0;min-width:0}dl.facts a{font-family:var(--mono);font-size:12px}
.btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.btn:hover{background:var(--surface);text-decoration:none}
.btn.primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}.btn.primary:hover{opacity:.9}
.btn:disabled{opacity:.6;cursor:default}
.seg{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--border);border-radius:6px;background:var(--surface)}
.seg a,.seg span{display:inline-flex;align-items:center;height:24px;padding:0 10px;border:1px solid transparent;border-radius:4px;font-size:12px;color:var(--muted)}
.seg a:hover{color:var(--fg);text-decoration:none}.seg [aria-current]{background:var(--bg);border-color:var(--border);color:var(--fg)}
.trunc{display:inline-block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
details{margin-top:8px}summary{cursor:pointer;color:var(--muted);font-size:12px;width:fit-content}summary:hover{color:var(--fg)}
pre{margin:8px 0 0;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:8px 12px;overflow:auto;max-height:320px;font-size:12px;line-height:1.5}
.diff{padding:8px 0;max-height:420px}.diff span{display:block;padding:0 12px;white-space:pre}
.diff .add{background:rgba(47,122,74,.08)}.diff .del{background:rgba(180,55,47,.08)}.diff .hunk{color:var(--muted)}
.lessons{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.lessons blockquote{margin:0;padding:2px 0 2px 12px;border-left:2px solid var(--border);font-size:13px}
.lessons cite{display:block;font-style:normal;font-size:12px;color:var(--muted)}
.skel{display:block;height:10px;border-radius:4px;background:var(--surface);margin:10px 0}.w80{width:80%}.w60{width:60%}.w40{width:40%}
.skel.inline{display:inline-block;width:120px;margin:0;vertical-align:middle}
.notfound{max-width:480px;display:flex;flex-direction:column;gap:12px}`;

const DATA = `
svg.bar{display:block;width:100%;height:8px}.cellbar{display:inline-block;width:96px;vertical-align:middle}.cellbar svg.bar{height:6px}
.track{fill:var(--surface)}
.defs{position:absolute;width:0;height:0;overflow:hidden}
svg .kept,svg .solid{fill:var(--primary)}
svg .rejected,svg .pale{fill:var(--pale);stroke:var(--edge);stroke-width:1px;vector-effect:non-scaling-stroke}
svg .repaired,svg .striped{fill:url(#stripes)}svg .muted{fill:var(--muted)}
.hbars{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.hbars li{display:grid;grid-template-columns:minmax(min(20ch,60%),3fr) minmax(0,2fr) 64px;align-items:center;gap:12px;min-height:24px;font-size:13px}
.hbars .l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hbars .n{text-align:right;font-size:12px;color:var(--muted)}
.stacked{display:inline-flex;align-items:center;gap:8px}.stacked .n{font-size:12px;color:var(--muted)}
svg.ival{display:block;width:100%;height:14px}.cellbar svg.ival{height:10px}
.ival .band,.ivfig .band{fill:var(--primary);fill-opacity:.2}.ival .pt,.ivfig .pt{fill:var(--primary)}.ival .zero{fill:var(--muted)}
svg.ivfig{display:block;width:100%;height:60px;overflow:visible}.ivfig text{font-size:12px;fill:var(--muted)}.ivfig text.pv{fill:var(--fg);font-weight:500}
.dotplot{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;overflow-x:auto}
.dotplot li{display:grid;grid-template-columns:160px 200px 112px;align-items:center;gap:12px;min-height:24px;font-size:13px}
.dotplot .l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dotplot .n{font-size:12px;color:var(--muted);white-space:nowrap;text-align:right}
.dots line{stroke:var(--border);stroke-width:2}.dots .with{fill:var(--primary)}.dots .without{fill:var(--muted)}
.legend{display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted)}
.legend span{display:inline-flex;align-items:center;gap:6px}.legend .sw{flex:none}
.headline{font-size:20px;font-weight:600;letter-spacing:-.01em}
.figure{display:flex;flex-direction:column;gap:8px}
.tl{display:block;width:100%;height:auto}.tl .base,.tl .grid{stroke:var(--border)}.tl .axis{fill:var(--muted);font-size:12px}.tl .axis.edge{fill:var(--fg)}
.tl a:hover rect{opacity:.75}.tl a:focus-visible rect{stroke:var(--primary);stroke-width:2}
.chart{margin:0}.chart figcaption{font-weight:600;font-size:15px;margin-bottom:12px}
.chart text{fill:var(--fg);font-size:${BODY_FONT_PX}px}.chart text.value{fill:var(--muted)}.chart text.label{font-family:var(--mono)}
.stepper{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px 0}
.stepper li{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);padding-right:8px}
.stepper li+li::before{content:"";width:14px;height:1px;background:var(--border);margin-right:2px}
.stepper .mark{position:relative;width:8px;height:8px;border-radius:50%;border:1px solid var(--muted);flex:none}
.stepper .done{color:var(--fg)}.stepper .done .mark{background:var(--ok);border-color:var(--ok)}
.stepper .fail{color:var(--fail)}.stepper .fail .mark{background:var(--fail);border-color:var(--fail)}
.stepper .current{color:var(--fg);font-weight:500}.stepper .current .mark{background:var(--primary);border-color:var(--primary)}
.stepper .skip .mark{border-style:dashed}.stepper .t{font-family:var(--mono);color:var(--muted);font-weight:400}
.now{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.now .what{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 12px}
.feed{list-style:none;margin:0;padding:0}
.feed li{display:grid;grid-template-columns:72px 140px minmax(0,1fr);gap:12px;align-items:center;min-height:32px;border-bottom:1px solid var(--border);font-size:13px}
.feed li.empty{display:block;border:0}.feed time{font-size:12px;color:var(--muted)}
.feed .item{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--mono);font-size:12px}
.attempts{list-style:none;margin:0;padding:0}
.attempt{position:relative;padding:0 0 28px 28px}
.attempt::before{content:"";position:absolute;left:5px;top:18px;bottom:0;width:1px;background:var(--border)}.attempt:last-child::before{display:none}
.attempt .marker{position:absolute;left:0;top:4px;width:12px;height:12px}
.attempt-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px}.attempt-head h3{margin:0;font-size:15px}
.attempt-body{display:flex;flex-direction:column;gap:12px}
.inbar{display:inline-flex;align-items:center;justify-content:flex-end;gap:8px}.inbar svg.bar{width:56px;height:6px}
.strip{display:block;width:200px;height:16px}.strip .med{fill:var(--fg)}`;

const ASK = `
.ask{max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.ask-empty{text-align:center;display:flex;flex-direction:column;gap:8px;align-items:center;padding:40px 0 8px}
.ask-empty .chips{justify-content:center;gap:8px;margin-top:12px}
.suggest{height:30px;padding:0 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:13px;cursor:pointer}
.suggest:hover{background:var(--surface)}
.ask-log{display:flex;flex-direction:column;gap:16px}
.msg-you{align-self:flex-end;max-width:80%;background:var(--surface);border-radius:16px;padding:6px 14px;white-space:pre-wrap}
.answer p,.answer ul,.answer ol,.answer pre{margin:0 0 8px}.answer ul,.answer ol{padding-left:22px}.answer pre.code{white-space:pre}.answer .diff{padding:8px 0}
.diff .ln{display:inline-block;min-width:4ch;margin-right:10px;text-align:right;color:var(--muted);user-select:none}
.cites{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.cites:empty{display:none}
.looked{font-size:12px;color:var(--muted);margin-top:12px}.msg-error{color:var(--fail)}
.composer{border:1px solid var(--border);border-radius:8px;background:var(--bg);box-shadow:var(--shadow);padding:8px}
.composer:focus-within{outline:2px solid var(--primary);outline-offset:2px}
.composer textarea{display:block;width:100%;min-height:64px;resize:vertical;border:0;background:transparent;color:var(--fg);font:inherit;padding:4px 6px}
.composer textarea:focus-visible{outline:none}
.composer .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;padding-left:6px}
.foot-note{text-align:center;font-size:12px;color:var(--muted)}`;

const LISTS = `
.search{display:inline-flex;align-items:center;gap:8px;min-width:0}
.search input{height:28px;width:220px;max-width:100%;padding:0 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:13px}
.search input:focus-visible{outline:2px solid var(--primary);outline-offset:0}
.search .count{font-size:12px;color:var(--muted);white-space:nowrap}
.head-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
th .sorter{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer}
th .sorter:hover{color:var(--fg)}th[aria-sort="ascending"] .sorter::after{content:"\\2191"}th[aria-sort="descending"] .sorter::after{content:"\\2193"}
th.num .sorter{flex-direction:row-reverse}
tr[hidden],tbody[hidden]{display:none}
.pscroll{min-width:0}.pscroll:focus-visible{outline-offset:-2px}
.flow{flex:none;display:flex;flex-direction:column;gap:20px}
.flow>.min220{min-height:220px}
.kept-list{display:flex;flex-direction:column;min-height:360px;max-height:520px}
.kept-list>.card-head{flex:none}.kept-list>.pscroll{flex:1 1 auto;min-height:0;overflow:auto}
.kept-list thead th{position:sticky;top:0;z-index:1}
.path{display:inline-flex;max-width:min(100%,44ch);min-width:0;vertical-align:bottom;white-space:nowrap;font-size:12px}
.path .dir{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;direction:rtl;text-align:left;color:var(--muted)}
.path .base{flex:none;color:var(--fg)}
.card.more::after{content:"";position:absolute;left:1px;right:1px;bottom:1px;height:32px;border-radius:0 0 8px 8px;pointer-events:none;box-shadow:inset 0 -28px 20px -20px var(--bg)}
.row2,.row3,.duo{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:20px}
.col{display:flex;flex-direction:column;gap:20px;min-width:0}
.nav-sub{border-top:1px solid var(--border);padding-top:8px}`;

/** At least 720px high and 900px wide, the shell fills the viewport and long content scrolls inside its panel. */
export const FIT_MEDIA = "@media (min-height:720px) and (min-width:900px)";

const FIT = `
${FIT_MEDIA}{
.shell{height:100dvh;overflow:hidden}
.main{height:100dvh;min-height:0}
.content{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column}
.fit{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:20px}
.fit>*{flex:none;min-height:0}.fit>.grow{flex:1 1 0}.fit>.grow2{flex:1.5 1 0}
.closed-out>summary{cursor:pointer;font-weight:600}
.row2 .dotplot li{grid-template-columns:72px minmax(0,1fr) 112px}
.fit .card{position:relative;display:flex;flex-direction:column;min-height:0}
.fit .card>.card-head{flex:none}
	.fit>.min200{min-height:200px}.fit>.min220{min-height:220px}.fit>.min240{min-height:240px}
.card>.pscroll{flex:1 1 auto;min-height:0;overflow:auto}
.pscroll .scroll{overflow:visible}
.pscroll thead th{position:sticky;top:0;z-index:1}
.row2,.row3,.duo{grid-template-rows:minmax(0,1fr)}
.row2{grid-template-columns:repeat(2,minmax(0,1fr))}.row3{grid-template-columns:repeat(3,minmax(0,1fr))}
.duo{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)}
.col{min-height:0}.col>.card{flex:0 1 auto}.col>.card.grow{flex:1 1 0}
.f-bench>.card{flex:1 1 0}
.ask{flex:1 1 0;min-height:0;width:100%}.ask-scroll{flex:1 1 auto;min-height:0;overflow:auto}
}`;

const RANGE = `
.range{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-left:auto;font-size:12px}
.range-custom{display:inline-flex;align-items:center;gap:4px}
.range input[type=date]{height:26px;padding:0 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:12px}
.range .btn{height:26px;padding:0 8px;font-size:12px}
.range-chip a{color:var(--fg);font-family:inherit;margin-left:2px}
.range-select{display:none;height:26px;padding:0 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit;font-size:12px}
.downloads{display:flex;flex-wrap:wrap;gap:8px}
pre.report{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font-size:12px}
@media (max-width:1099px){
.top{height:auto;min-height:48px;flex-wrap:wrap;padding-top:8px;padding-bottom:8px;row-gap:8px}
.range{order:3;flex:1 0 100%;margin-left:0}
.range .seg{display:none}
.range-select{display:inline-block}
.range:not([data-custom]) .range-custom{display:none}
}
.new-dot{margin-left:auto;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--primary);color:var(--on-primary);font-size:11px;line-height:16px;text-align:center}
.chip.new{background:var(--primary-tint);border-color:var(--primary-line);color:var(--primary);margin-left:6px}
.banner{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 16px;border:1px solid var(--primary-line);border-radius:8px;background:var(--primary-tint)}
.banner p{margin:0}
`;

const NARROW = `
@media (max-width:899px){
.shell{grid-template-columns:56px minmax(0,1fr)}
.side{padding:12px 8px;align-items:center}
.brand{padding:0;justify-content:center}.side nav a,.side nav .off{width:36px;padding:0;justify-content:center}
.lbl{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.side-foot{padding:12px 0 4px;align-items:center}
.top,.content{padding-left:16px;padding-right:16px}
}`;

const MOTION = `
@media (prefers-reduced-motion:no-preference){
a,button,summary,.chip,.suggest,.side nav a,tbody td{transition:color 160ms ease-out,background-color 160ms ease-out,border-color 160ms ease-out,opacity 160ms ease-out}
.tl rect{transition:opacity 160ms ease-out}
.stagger>*{animation:rise 160ms ease-out both}
${stagger()}
@keyframes rise{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.on>.dot::after,.stepper .current .mark::after{content:"";position:absolute;inset:-1px;border-radius:50%;background:inherit;animation:pulse 1.6s ease-out infinite}
@keyframes pulse{from{opacity:.6;transform:scale(1)}to{opacity:0;transform:scale(2.6)}}
.skel{animation:shimmer 900ms ease-out infinite alternate}.skel.w60{animation-delay:150ms}.skel.w40{animation-delay:300ms}
@keyframes shimmer{from{opacity:.45}to{opacity:1}}
}`;

/** The one stylesheet of every page: light only, motion only when the reader allows it. */
export const STYLE = [TOKENS, BASE, SHELL, PARTS, DATA, ASK, LISTS, RANGE, FIT, NARROW, MOTION].join("\n");
