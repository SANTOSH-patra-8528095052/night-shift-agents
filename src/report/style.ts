/**
 * The page's only stylesheet. No fonts or images are fetched, so the report works offline.
 * light-dark() follows the system until the Light or Dark button sets color-scheme.
 */
export const style = `
body{color-scheme:light dark;font:16px/1.4 system-ui,sans-serif;max-width:80rem;margin:0 auto;padding:1.25rem 1.5rem;position:relative;
  background:light-dark(#f8fafc,#0f172a);color:light-dark(#1e293b,#e2e8f0)}
body:has(#theme-light:checked){color-scheme:light}body:has(#theme-dark:checked){color-scheme:dark}
a{color:light-dark(#1d4ed8,#7dd3fc)}h1{margin:0;font-size:2.2rem;padding-right:24rem}h2{font-size:1.05rem}
.facts{font-family:ui-monospace,monospace;font-size:.875rem;color:light-dark(#526077,#9fb0c8);margin:.2rem 0 .8rem}
pre{overflow:auto;font-size:.875rem;white-space:pre-wrap;word-break:break-all;max-height:16rem}
#sitcom:checked~#plainView,#plain:checked~#sitcomView{display:none}
.controls{position:absolute;top:1.25rem;right:1.5rem;display:flex;gap:.75rem}
.toggle{display:flex;gap:.2rem;padding:.25rem;border:1px solid light-dark(#cbd5e1,#334155);border-radius:2rem}
.toggle label{cursor:pointer;font-weight:bold;font-size:.9rem;padding:.2rem .7rem;border-radius:2rem}
#plain:checked~.controls [for=plain],#theme-auto:checked~.controls [for=theme-auto],#theme-light:checked~.controls [for=theme-light],
#theme-dark:checked~.controls [for=theme-dark]{background:#2563eb;color:#fff}
#sitcom:checked~.controls [for=sitcom]{background:#3f6;color:#06210d}
.step{font-family:ui-monospace,monospace;font-size:.875rem;padding:.05rem .4rem;border-radius:4px;border:1px solid;white-space:nowrap;align-self:flex-start}

.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:1rem;margin:.75rem 0}
.stat{background:light-dark(#fff,#1e293b);border:1px solid light-dark(#cbd5e1,#334155);border-radius:10px;padding:.5rem 1.1rem}
.stat p{margin:0}.stat b{font-size:2rem}
.list{background:light-dark(#fff,#1e293b);border:1px solid light-dark(#cbd5e1,#334155);border-radius:10px}
.list .entry{display:flex;gap:1.25rem;padding:.6rem 1.25rem;border-top:1px solid light-dark(#cbd5e1,#334155)}
.list .entry:first-child{border:0}.list .entry>div{min-width:0;flex:1}.list h3{margin:0;font-size:1rem}.list p{margin:.15rem 0}

#sitcomView h1,#sitcomView h2{font-family:'Arial Black',Impact,system-ui,sans-serif;text-transform:uppercase}
#sitcomView h1{font-size:2.6rem;color:light-dark(#15803d,#4ade80);text-shadow:0 0 18px light-dark(#bbf7d0,#16a34a)}
.top{display:grid;grid-template-columns:1.2fr 1fr;gap:1.25rem}
.box{background:light-dark(#fff,#111827);border:2px solid light-dark(#cbd5e1,#334155);border-radius:12px;padding:.6rem 1.1rem}
.box h2{margin:0 0 .4rem}
.strip{display:flex;flex-wrap:wrap;gap:.6rem;font-weight:bold;text-transform:uppercase;font-size:.9rem;margin:.3rem 0}
.strip span{border:1px solid;border-radius:6px;padding:.1rem .55rem;color:light-dark(#15803d,#4ade80)}
.strip span:nth-child(2){color:light-dark(#a16207,#fbbf24)}.strip span:nth-child(3){color:light-dark(#be185d,#f472b6)}
.strip span:nth-child(4){color:light-dark(#0e7490,#22d3ee)}
.fund{margin:.3rem 0 0;font-size:.9rem}.fund meter{display:block;width:100%;height:.9rem}
.downshift{font:.875rem ui-monospace,monospace;color:light-dark(#15803d,#86efac);margin:.3rem 0 0}
.player{display:flex;align-items:center;gap:1rem}.player>div{flex:1}.tape{width:7rem;flex:none}.player audio{width:100%;height:2.2rem}
.play{display:block;width:100%;border:0;cursor:pointer;font-weight:bold;font-size:1rem;margin:0 0 .5rem;background:#3f6;color:#06210d;border-radius:8px;padding:.55rem}
#sitcomView h2.rule{display:flex;align-items:center;gap:1rem;margin:.9rem 0 .6rem}.rule::after{content:"";flex:1;border-bottom:3px solid #3f6}
.comic{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}
.panel{margin:0;background:light-dark(#fff,#111827);border:2px solid light-dark(#94a3b8,#475569);border-radius:10px;overflow:hidden}
.panel svg{display:block;width:100%;height:10.5rem}.panel .tag{margin:0;padding:.2rem .6rem;font:bold .875rem ui-monospace,monospace}
.panel figcaption{padding:.3rem .6rem;font-size:.9rem}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem;margin:.9rem 0}
.card{border:2px solid #64748b;border-radius:12px;padding:.6rem .9rem;min-width:0}.card h2{margin:0 0 .3rem}
.card.fixed{border-color:#22c55e;background:light-dark(#f0fdf4,#0f2417)}.card.fixed h2{color:light-dark(#15803d,#4ade80)}
.card.untouched{border-color:#f59e0b;background:light-dark(#fffbeb,#2a2110)}.card.untouched h2{color:light-dark(#a16207,#fbbf24)}
.card.yours{border-color:#ef4444;background:light-dark(#fef2f2,#2a1215)}.card.yours h2{color:light-dark(#b91c1c,#f87171)}
#sitcomView .card .entry{display:flex;gap:.6rem;margin:.55rem 0;overflow-wrap:anywhere}.card .entry>div{flex:1;min-width:0}
.card .entry p{margin:.1rem 0}.title{font-weight:600;font-size:1rem}
.stamp{font-size:.875rem;color:light-dark(#526077,#9fb0c8)}.links{font-size:.9rem}
.card summary{cursor:pointer;font-size:.875rem}.card details p{font-size:.9rem}
.crime{border:1px solid #64748b;border-radius:8px;padding:.35rem .6rem}
.quip{font-style:italic}.actions{display:flex;justify-content:flex-end;gap:.4rem}
.btn{border:1px solid #64748b;border-radius:6px;padding:.1rem .6rem;font:bold .875rem system-ui,sans-serif;cursor:pointer;text-decoration:none}
#sitcomView .entry:has(.snooze input:checked){opacity:.35}
.boss{margin:.9rem 0;padding:.4rem;border-radius:10px;background:repeating-linear-gradient(45deg,#facc15 0 12px,#111 12px 24px)}
.boss>div{background:#facc15;color:#111;border-radius:6px;padding:.4rem 1rem;text-align:center}#sitcomView .boss a{color:#111}
.boss ul{display:inline;margin:0 0 0 .75rem;padding:0}.boss li{display:inline;margin-right:.75rem}
.interlude{background:#800000;color:#fff;padding:.4rem;margin:.5rem 0}
@media(max-width:52rem){h1{padding-right:0}.controls{position:static;flex-wrap:wrap}.top,.comic,.cards,.stats{grid-template-columns:1fr}}
`;
