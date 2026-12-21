/** Fixed, original artwork for the report. Only captions change from night to night. */
export type Mood = "happy" | "wary" | "panic" | "tired";

const ink = 'stroke="#2b2b2b" stroke-width="2.5"';

const faces: Readonly<Record<Mood, string>> = {
  happy: `<circle cx="132" cy="70" r="5"/><circle cx="168" cy="70" r="5"/><path d="M132 88q18 16 36 0" fill="none" ${ink}/>`,
  wary: `<circle cx="132" cy="72" r="5"/><circle cx="168" cy="72" r="5"/><path d="M122 58l20 6M178 58l-20 6M136 94h28" fill="none" ${ink}/>`,
  panic: `<circle cx="132" cy="68" r="10" fill="#fff" ${ink}/><circle cx="168" cy="68" r="10" fill="#fff" ${ink}/><circle cx="132" cy="68" r="3"/><circle cx="168" cy="68" r="3"/><ellipse cx="150" cy="94" rx="13" ry="9"/>`,
  tired: `<path d="M122 70h20M158 70h20M138 94q12-7 24 0" fill="none" ${ink}/><path d="M124 78q8 6 16 0M160 78q8 6 16 0" fill="none" stroke="#6b5b73" stroke-width="2"/>`
};

const extras: Readonly<Record<Mood, string>> = {
  happy: `<path d="M232 62V30l22-6v30" fill="none" ${ink}/><circle cx="226" cy="62" r="6"/><circle cx="248" cy="54" r="6"/>`,
  wary: `<path d="M248 36l24 44h-48z" fill="#f4c430" ${ink}/><path d="M248 50v16M248 72v2" ${ink}/>`,
  panic: `<path d="M50 34l24 44H26zM250 34l24 44h-48z" fill="#f4c430" ${ink}/><path d="M50 48v16M50 70v2M250 48v16M250 70v2M96 40l-8-14M204 40l8-14" ${ink}/>`,
  tired: `<rect x="34" y="70" width="44" height="58" rx="3" fill="#f7f1e1" ${ink}/><path d="M44 86h24M44 98h24M44 110h16" ${ink}/>`
};

const backgrounds: Readonly<Record<Mood, string>> = { happy: "#6da3c7", wary: "#c9a24a", panic: "#c9504a", tired: "#63aaa5" };

/** A desk computer with a face, a keyboard and a mug. */
export function computer(mood: Mood, label: string): string {
  return `<svg viewBox="0 20 300 156" role="img" aria-label="${label}"><rect x="-150" width="600" height="200" fill="${backgrounds[mood]}"/>` +
    `<rect x="102" y="32" width="96" height="88" rx="8" fill="#e8dfc4" ${ink}/><rect x="112" y="42" width="76" height="66" rx="6" fill="#bfe6ee" ${ink}/>` +
    `${faces[mood]}<rect x="90" y="120" width="120" height="22" rx="3" fill="#e8dfc4" ${ink}/><path d="M150 131h40" ${ink}/>` +
    `<path d="M92 148h116l10 18H82z" fill="#d8cda8" ${ink}/><path d="M98 155h104M94 161h112" stroke="#2b2b2b" stroke-dasharray="7 3"/>` +
    `<path d="M236 138h26v24h-26zM262 144q12 2 0 12" fill="#fff" ${ink}/>${extras[mood]}</svg>`;
}

export const cassette = `<svg class="tape" viewBox="0 0 120 80" role="img" aria-label="Cassette tape">` +
  `<rect x="2" y="2" width="116" height="76" rx="6" fill="#d9cfae" ${ink}/><rect x="12" y="12" width="96" height="42" fill="#f3e9d2"/>` +
  `<path d="M12 36h96" stroke="#c9504a" stroke-width="6"/><path d="M12 44h96" stroke="#008080" stroke-width="6"/>` +
  `<rect x="30" y="26" width="60" height="20" rx="10" fill="#4a3f35"/><circle cx="42" cy="36" r="6" fill="#fff"/><circle cx="78" cy="36" r="6" fill="#fff"/>` +
  `<path d="M28 78l8-16h48l8 16" fill="#c4b896" ${ink}/></svg>`;
