export const STYLE = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#191919);--ink:light-dark(#191919,#efefef);--sub:light-dark(#5c5c5c,#a8a8a8);--line:light-dark(#d9d9d9,#3d3d3d);--soft:light-dark(#f4f4f4,#242424);--accent:light-dark(#0b57b7,#7db5f5);--pass:#0aac23;--fail:#dc3c3d;--review:#fbb315;--unknown:light-dark(#8c8c8c,#858585)}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:64px}
body{margin:0;border-top:8px solid var(--ink);background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif}
header,main,footer{max-width:1120px;margin:auto;padding:0 max(16px,4vw)}
header{padding-top:36px}
h1{font-size:clamp(28px,5vw,44px);line-height:1.15;margin:0 0 8px;overflow-wrap:anywhere}
h2{font-size:26px;line-height:1.25;margin:0 0 12px}
h3{font-size:18px;margin:28px 0 8px}
p{margin:0 0 12px;max-width:70ch}
.meta,.note{color:var(--sub);font-size:14px}
nav{position:sticky;top:0;z-index:1;background:var(--bg);border-bottom:1px solid var(--line)}
nav ul{display:flex;gap:4px;overflow-x:auto;max-width:1120px;margin:auto;padding:0 max(8px,calc(4vw - 8px));list-style:none}
nav li{flex:none}
nav a{display:block;padding:12px 8px;min-height:44px;white-space:nowrap;color:var(--ink)}
section{padding:36px 0 20px;border-bottom:1px solid var(--line)}
a{color:var(--accent)}
code{font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:20px;margin:0 0 24px}
.figures div{display:flex;flex-direction:column-reverse;justify-content:flex-end;border-top:2px solid var(--ink);padding-top:8px}
.figures dt{font-size:14px;color:var(--sub)}
.figures dd{margin:0;font-size:32px;font-weight:700;line-height:1.2}
.figures .main dd{font-size:48px}
svg.bar{display:block;width:100%;height:24px}
svg.bar rect{stroke:var(--bg);stroke-width:2}
.f-pass{fill:var(--pass)}.f-fail{fill:var(--fail)}.f-review{fill:var(--review)}.f-unknown{fill:var(--unknown)}.f-ink{fill:var(--accent)}
.legend{display:flex;flex-wrap:wrap;gap:4px 20px;list-style:none;margin:8px 0 20px;padding:0;font-size:14px}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:15px}
th,td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-bottom:1px solid var(--line)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.warnings{margin:0 0 20px;padding:12px 16px 12px 32px;background:var(--soft)}
.badge{display:inline-block;white-space:nowrap;font-size:13px;line-height:1.5;font-weight:600}
.badge::before{display:inline-block;width:18px;height:18px;margin-right:6px;border-radius:3px;text-align:center;line-height:18px;font-weight:700;color:#191919;background:var(--line);content:"・"}
.verdict-pass::before{content:"✓";background:var(--pass)}
.verdict-fail::before{content:"✕";background:var(--fail);color:#fff}
.verdict-review::before{content:"!";background:var(--review)}
.verdict-unknown::before{content:"?";background:var(--unknown)}
.verdict-not-applicable::before{content:"–"}
.change-new::before{content:"＋";background:var(--fail);color:#fff}
.change-existing::before{content:"＝"}
.change-resolved::before{content:"✓";background:var(--pass)}
.change-unverified::before{content:"?";background:var(--unknown)}
.kind-definition::before,.kind-reference::before,.kind-literal::before,.origin-local::before,.origin-external::before,.state::before{display:none}
.filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0}
.filters label{font-size:14px;color:var(--sub)}
.filters .search{grid-column:1/-1}
input,select,button{display:block;width:100%;min-height:44px;margin-top:4px;padding:8px 10px;font:16px system-ui,sans-serif;color:var(--ink);background:var(--bg);border:1px solid var(--sub);border-radius:4px}
button{width:auto;margin:16px 0;padding:8px 20px;font-weight:600;cursor:pointer}
button[hidden]{display:none}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.rows{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.rows>li{border-bottom:1px solid var(--line)}
summary{display:grid;grid-template-columns:96px minmax(0,1.2fr) minmax(0,1fr) 16px;gap:12px;align-items:baseline;min-height:44px;padding:10px 4px;cursor:pointer}
summary::-webkit-details-marker{display:none}
summary::after{content:"＋";color:var(--sub)}details[open]>summary::after{content:"－"}
summary:hover{background:var(--soft)}
.where{font-size:14px;color:var(--sub);overflow-wrap:anywhere}
details[open]{background:var(--soft)}
dl{margin:0}
details dl{display:grid;grid-template-columns:minmax(96px,180px) minmax(0,1fr);gap:4px 16px;padding:4px 12px 16px;font-size:15px}
details dt{color:var(--sub)}details dd{margin:0;overflow-wrap:anywhere}
.places{padding:0 12px 16px;font-size:14px}.places p{margin:0;color:var(--sub)}.places ul{margin:4px 0 0;padding-left:20px;overflow-wrap:anywhere}
footer{padding-block:24px 48px}
@media(max-width:640px){summary{grid-template-columns:96px minmax(0,1fr) 16px;gap:2px 12px}.where{grid-column:1/-1;grid-row:2}details dl{grid-template-columns:1fr;gap:0}details dd{margin-bottom:8px}table{font-size:14px}}
@media print{nav,.filters,button{display:none!important}}
`;
