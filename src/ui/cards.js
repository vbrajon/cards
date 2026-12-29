// ============================================================
// TAROT FRANÇAIS — VECTOR CARD DESIGN SYSTEM (4 CURATED THEMES)
// ViewBox: 200 x 354 (exact 1 : 1.77 French Tarot ratio)
// Themes: Classique (Défaut — Grimaud WebP + SVG), Constructiv,
//         Just Type, MoMA Tokyo
// ============================================================
(function () {
  "use strict";

  const DEFAULT_THEME = "classic";

  const THEMES = [
    { id: "classic",     label: "Classic",     sub: "French Tarot" },
    { id: "constructiv", label: "Constructiv", sub: "Avant-Garde" },
    { id: "justtype",    label: "Just Type",   sub: "Giant Type" },
    { id: "moma",        label: "MoMA Tokyo",  sub: "Igarashi / Mod" },
  ];

  function normalizeThemeId(themeId) {
    if (themeId === "classique") return "classic";
    return THEMES.some((t) => t.id === themeId) ? themeId : DEFAULT_THEME;
  }

  const TAROT_ASSET_VER = "2";

  const SUIT_FILE = {
    spades: "Spades",
    hearts: "Hearts",
    diamonds: "Diamonds",
    clubs: "Clubs",
  };

  const SANS = "'Helvetica Neue', Helvetica, Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif";
  const FUTURA = "Futura, 'Century Gothic', 'Avenir Next', 'Helvetica Neue', sans-serif";
  // Strict lining-figure serif (Times New Roman / Baskerville) so 0-9 share the EXACT same baseline (unlike Georgia oldstyle figures!)
  const LINING_SERIF = "'Times New Roman', Times, 'Liberation Serif', Baskerville, serif";

  // Symmetrical crisp vector suit paths centered on (0, 0), ~24x24 bounding box
  const SUIT_PATH = {
    spades:
      "M 0,-12 C 3.2,-7.6 10.6,-2.4 10.6,3.4 C 10.6,7.4 7.4,9.8 4.2,9.8 C 2.1,9.8 0.8,8.7 0.2,7.3 C 0.6,9.5 1.8,11.2 4.3,12 L -4.3,12 C -1.8,11.2 -0.6,9.5 -0.2,7.3 C -0.8,8.7 -2.1,9.8 -4.2,9.8 C -7.4,9.8 -10.6,7.4 -10.6,3.4 C -10.6,-2.4 -3.2,-7.6 0,-12 Z",
    hearts:
      "M 0,11.8 C -1.2,10.2 -11,3.2 -11,-3.4 C -11,-7.8 -7.7,-11 -3.8,-11 C -1.6,-11 -0.3,-9.7 0,-8.1 C 0.3,-9.7 1.6,-11 3.8,-11 C 7.7,-11 11,-7.8 11,-3.4 C 11,3.2 1.2,10.2 0,11.8 Z",
    diamonds:
      "M 0,-12.2 C 3,-6.4 6.8,-2.6 10.4,0 C 6.8,2.6 3,6.4 0,12.2 C -3,6.4 -6.8,2.6 -10.4,0 C -6.8,-2.6 -3,-6.4 0,-12.2 Z",
    clubs:
      "M 0,-11.8 C 3.2,-11.8 5.6,-9.4 5.6,-6.2 C 5.6,-4.4 4.7,-2.9 3.4,-2 C 4.5,-2.5 5.7,-2.8 7,-2.8 C 10.1,-2.8 12.2,-0.5 12.2,2.5 C 12.2,5.6 9.8,7.8 6.8,7.8 C 4.4,7.8 2.4,6.4 1.4,4.6 C 1.8,7.9 3,10.5 5,12 L -5,12 C -3,10.5 -1.8,7.9 -1.4,4.6 C -2.4,6.4 -4.4,7.8 -6.8,7.8 C -9.8,7.8 -12.2,5.6 -12.2,2.5 C -12.2,-0.5 -10.1,-2.8 -7,-2.8 C -5.7,-2.8 -4.5,-2.5 -3.4,-2 C -4.7,-2.9 -5.6,-4.4 -5.6,-6.2 C -5.6,-9.4 -3.2,-11.8 0,-11.8 Z",
  };

  const STAR_PATH =
    "M 0,-12 L 2.7,-3.8 L 11.2,-3.6 L 4.5,1.6 L 6.9,9.8 L 0,4.9 L -6.9,9.8 L -4.5,1.6 L -11.2,-3.6 L -2.7,-3.8 Z";

  // Authentic French Tarot pip coordinates in [x, y, flip]
  const PIP_LAYOUTS = {
    1:  [[100, 177, 0]],
    2:  [[100, 74, 0], [100, 280, 1]],
    3:  [[100, 72, 0], [100, 177, 0], [100, 282, 1]],
    4:  [[72, 74, 0], [128, 74, 0], [72, 280, 1], [128, 280, 1]],
    5:  [[72, 74, 0], [128, 74, 0], [100, 177, 0], [72, 280, 1], [128, 280, 1]],
    6:  [[72, 72, 0], [128, 72, 0], [72, 177, 0], [128, 177, 0], [72, 282, 1], [128, 282, 1]],
    7:  [[72, 72, 0], [128, 72, 0], [100, 124, 0], [72, 177, 0], [128, 177, 0], [72, 282, 1], [128, 282, 1]],
    8:  [[72, 70, 0], [128, 70, 0], [100, 122, 0], [72, 177, 0], [128, 177, 0], [100, 232, 1], [72, 284, 1], [128, 284, 1]],
    9:  [[72, 66, 0], [128, 66, 0], [72, 136, 0], [128, 136, 0], [100, 177, 0], [72, 218, 1], [128, 218, 1], [72, 288, 1], [128, 288, 1]],
    10: [[72, 64, 0], [128, 64, 0], [100, 102, 0], [72, 140, 0], [128, 140, 0], [72, 214, 1], [128, 214, 1], [100, 252, 1], [72, 290, 1], [128, 290, 1]],
  };

  let currentLang = "fr";

  function rankLabel(rank, lang = currentLang) {
    if (lang === "en") {
      if (rank === 14) return "K";
      if (rank === 13) return "Q";
      if (rank === 12) return "N";
      if (rank === 11) return "J";
      return String(rank);
    }
    if (rank === 14) return "R";
    if (rank === 13) return "D";
    if (rank === 12) return "C";
    if (rank === 11) return "V";
    return String(rank);
  }

  function parseCard(card) {
    const id = typeof card === "string" ? card : card.id;
    if (id === "t-excuse") {
      return { kind: "excuse", id, isOudler: true, src: `./tarot/00_Excuse.webp?v=${TAROT_ASSET_VER}` };
    }
    if (id.startsWith("t-atout-")) {
      const number = Number(id.slice(8));
      const numStr = String(number).padStart(2, "0");
      return {
        kind: "trump",
        id,
        number,
        isOudler: number === 1 || number === 21,
        src: `./tarot/${numStr}_Atout.webp?v=${TAROT_ASSET_VER}`,
      };
    }
    const parts = id.split("-");
    const rank = Number(parts[1]);
    const suit = parts[2];
    const rankStr = String(rank).padStart(2, "0");
    return {
      kind: "suit",
      id,
      rank,
      suit,
      isCourt: rank >= 11,
      isOudler: false,
      src: rank >= 11 ? `./tarot/${SUIT_FILE[suit]}${rankStr}.webp?v=${TAROT_ASSET_VER}` : null,
    };
  }

  function pipSvg(suit, x, y, scale, color, flip) {
    const rot = flip ? " rotate(180)" : "";
    return `<path d="${SUIT_PATH[suit]}" fill="${color}" transform="translate(${x} ${y}) scale(${scale})${rot}"/>`;
  }

  // Large, crisp corner indices shared across MoMA, Constructiv, Just Type & Classique courts
  function cornerIndexSvg(label, suit, color, fontFamily, fontWeight) {
    const isTen = label === "10";
    const fontSize = isTen ? 38 : 45;
    const letterSpacing = isTen ? "-2.8" : "0";
    const x = 28;
    const topLeft = `
      <g>
        <text x="${x}" y="47" text-anchor="middle" fill="${color}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="${fontWeight}" letter-spacing="${letterSpacing}">${label}</text>
        ${pipSvg(suit, x, 76, 1.24, color, false)}
      </g>`;
    return topLeft + `<g transform="rotate(180 100 177)">${topLeft}</g>`;
  }

  // Delicate Ducale / Eryod-style silver-grey symmetrical scrollwork centerpiece for Classique Atout headers
  function classicAtoutOrnamentSvg(isOudler) {
    const stroke = "#7e838c";
    const accent = isOudler ? "#b5862e" : "#9c4a4a";
    return `
      <g fill="none" stroke="${stroke}" stroke-linecap="round" stroke-linejoin="round">
        <path d="M 67,10 Q 76,40 67,70 L 133,70 Q 124,40 133,10 Z" fill="#e6e8ec" stroke="${stroke}" stroke-width="0.95"/>
        <path d="M 74,21 C 80,14 88,16 90,24 C 91,29 86,33 82,30 C 78,27 81,22 85,23" stroke-width="1.15" opacity="0.82"/>
        <path d="M 74,59 C 80,66 88,64 90,56 C 91,51 86,47 82,50 C 78,53 81,58 85,57" stroke-width="1.15" opacity="0.82"/>
        <path d="M 126,21 C 120,14 112,16 110,24 C 109,29 114,33 118,30 C 122,27 119,22 115,23" stroke-width="1.15" opacity="0.82"/>
        <path d="M 126,59 C 120,66 112,64 110,56 C 109,51 114,47 118,50 C 122,53 119,58 115,57" stroke-width="1.15" opacity="0.82"/>
        <ellipse cx="100" cy="40" rx="11.5" ry="15" fill="#f7f8fa" stroke="${stroke}" stroke-width="1.1"/>
        <ellipse cx="100" cy="40" rx="7.5" ry="10.5" fill="none" stroke="${accent}" stroke-width="1" opacity="0.82"/>
        ${isOudler
          ? `<path d="${STAR_PATH}" fill="${accent}" stroke="none" transform="translate(100 40) scale(0.58)"/>`
          : `<circle cx="100" cy="40" r="3" fill="${accent}" stroke="none" opacity="0.78"/>`}
      </g>`;
  }

  // Enlarged MoMA-scale bold corner indices for Classique (2 diagonal corners on courts, 4 corners on pip cards)
  // Raised slightly so rank + suit symbol both stay 100% legible on row 1 of a 2-row 3-player hand
  function classicCornerSvg(label, suit, color, isCourt) {
    const isTen = label === "10";
    const x = 26;
    const yText = 43;
    const yPip = 63;
    const fontSize = isTen ? 36 : 42;
    const scaleX = isTen ? 0.84 : 0.96;
    const pipScale = 1.06;
    const topLeft = `
      <g>
        <text x="0" y="0" text-anchor="middle" fill="${color}" font-family="${FUTURA}" font-size="${fontSize}" font-weight="800" letter-spacing="${isTen ? "-2.6" : "0"}" transform="translate(${x} ${yText}) scale(${scaleX} 1)">${label}</text>
        ${pipSvg(suit, x, yPip, pipScale, color, false)}
      </g>`;
    if (isCourt) {
      return topLeft + `<g transform="rotate(180 100 177)">${topLeft}</g>`;
    }
    const topRight = `
      <g>
        <text x="0" y="0" text-anchor="middle" fill="${color}" font-family="${FUTURA}" font-size="${fontSize}" font-weight="800" letter-spacing="${isTen ? "-2.6" : "0"}" transform="translate(${200 - x} ${yText}) scale(${scaleX} 1)">${label}</text>
        ${pipSvg(suit, 200 - x, yPip, pipScale, color, false)}
      </g>`;
    const topPair = topLeft + topRight;
    return topPair + `<g transform="rotate(180 100 177)">${topPair}</g>`;
  }

  // ============================================================
  // 1. CLASSIQUE (Défaut — Grimaud 1898 HD restauré & détouré)
  // Chiffres d'Atouts en Times New Roman lining-nums (0..9 alignés
  // exactement sur la même ligne de base), gros indices façon MoMA,
  // illustrations Grimaud haute résolution redressées et détourées
  // sur papier blanc pur #FFFFFF (sans tampons, mentions ni cadres).
  // ============================================================
  function renderClassic(c) {
    const bg = "#ffffff";
    const border = "#cfd3da";

    if (c.kind === "trump") {
      const isOud = c.isOudler;
      const numStr = String(c.number);
      const isTwo = numStr.length > 1;
      const numScaleX = isTwo ? 0.72 : 0.92;
      const numColor = "#1a1c20";
      const numStyle = "font-variant-numeric:lining-nums tabular-nums";

      const headerBand = `
        <g>
          <rect x="8" y="8" width="184" height="64" rx="4" fill="#ffffff" stroke="#8e939c" stroke-width="1.2"/>
          ${classicAtoutOrnamentSvg(isOud)}
          <text x="0" y="0" text-anchor="middle" fill="${numColor}" font-family="${LINING_SERIF}" font-size="60" font-weight="700" style="${numStyle}" letter-spacing="${isTwo ? "-2.6" : "0"}" transform="translate(38 59) scale(${numScaleX} 1)">${numStr}</text>
          <text x="0" y="0" text-anchor="middle" fill="${numColor}" font-family="${LINING_SERIF}" font-size="60" font-weight="700" style="${numStyle}" letter-spacing="${isTwo ? "-2.6" : "0"}" transform="translate(162 59) scale(${numScaleX} 1)">${numStr}</text>
        </g>`;

      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="${border}" stroke-width="1.8"/>
        ${headerBand}
        <g transform="rotate(180 100 177)">${headerBand}</g>
        <svg x="9" y="76" width="182" height="202" viewBox="0 0 182 202">
          <image href="${c.src}" x="0" y="0" width="182" height="202" preserveAspectRatio="none"/>
        </svg>
        <rect x="9" y="76" width="182" height="202" rx="1.5" fill="none" stroke="#62666f" stroke-width="1.25"/>
        <line x1="9" y1="177" x2="191" y2="177" stroke="rgba(25,28,34,0.42)" stroke-width="1"/>`;
    }

    if (c.kind === "excuse") {
      const starColor = "#1a1c20";
      const cornerStar = (x, y) =>
        `<path d="${STAR_PATH}" fill="${starColor}" stroke="${bg}" stroke-width="2.6" stroke-linejoin="round" paint-order="stroke" transform="translate(${x} ${y}) scale(1.06)"/>`;

      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="${border}" stroke-width="1.8"/>
        <svg x="9" y="9" width="182" height="336" viewBox="0 0 182 336">
          <image href="${c.src}" x="0" y="0" width="182" height="336" preserveAspectRatio="none"/>
        </svg>
        ${cornerStar(25, 27)}
        ${cornerStar(175, 27)}
        ${cornerStar(25, 327)}
        ${cornerStar(175, 327)}
        <rect x="9" y="9" width="182" height="336" rx="4" fill="none" stroke="#aeb3bc" stroke-width="1.15"/>`;
    }

    const isRed = c.suit === "hearts" || c.suit === "diamonds";
    const color = isRed ? "#d61f1f" : "#16181d";
    const label = rankLabel(c.rank);

    if (c.isCourt) {
      const cornerShield = `
        <path d="M 8,8 L 52,8 L 52,70 C 52,79 44,84 36,84 L 8,84 Z" fill="${bg}"/>
        <path d="M 52,8 L 52,70 C 52,79 44,84 36,84 L 8,84" fill="none" stroke="rgba(30,34,42,0.14)" stroke-width="1"/>`;
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="${border}" stroke-width="1.8"/>
        <svg x="9" y="9" width="182" height="336" viewBox="0 0 182 336">
          <image href="${c.src}" x="0" y="0" width="182" height="336" preserveAspectRatio="none"/>
        </svg>
        ${cornerShield}
        <g transform="rotate(180 100 177)">${cornerShield}</g>
        ${classicCornerSvg(label, c.suit, color, true)}
        <rect x="9" y="9" width="182" height="336" rx="4" fill="none" stroke="#b6bac2" stroke-width="1.1"/>`;
    }

    // Pure white crisp vector pip card (1..10) with large bold 4-corner indices
    const pips = PIP_LAYOUTS[c.rank] || [];
    const pipScale = c.rank === 1 ? 2.95 : c.rank <= 4 ? 1.88 : c.rank <= 7 ? 1.66 : 1.50;
    const pipMarkup = pips.map(([px, py, flip]) => pipSvg(c.suit, px, py, pipScale, color, flip)).join("");

    return `
      <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="${border}" stroke-width="1.8"/>
      ${classicCornerSvg(label, c.suit, color, false)}
      ${pipMarkup}`;
  }

  // ============================================================
  // 2. CONSTRUCTIV (1920s Avant-Garde — Rodtchenko / Lissitzky)
  // ============================================================
  function renderConstructiv(c) {
    const clipId = `cp-con-${c.id}`;
    const cream = "#F2E9D8";
    const red = "#C8231A";
    const black = "#151515";

    if (c.kind === "excuse") {
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${cream}" stroke="${black}" stroke-width="2"/>
        <defs><clipPath id="${clipId}"><rect x="2" y="2" width="196" height="350" rx="12"/></clipPath></defs>
        <g clip-path="url(#${clipId})">
          <polygon points="0,354 200,110 200,354" fill="${black}"/>
          <polygon points="0,120 160,210 0,240" fill="${red}"/>
          <circle cx="110" cy="177" r="46" fill="${cream}"/>
          <path d="${STAR_PATH}" fill="${red}" transform="translate(110 177) scale(2.4)"/>
        </g>
        <path d="${STAR_PATH}" fill="${red}" transform="translate(28 33) scale(1.28)"/>
        <text x="16" y="334" fill="${cream}" font-family="${FUTURA}" font-size="19" font-weight="900" letter-spacing="3">EXCUSE</text>`;
    }

    if (c.kind === "trump") {
      const numStr = String(c.number);
      const isTwo = numStr.length > 1;
      const isOud = c.isOudler;
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${cream}" stroke="${black}" stroke-width="2"/>
        <defs><clipPath id="${clipId}"><rect x="2" y="2" width="196" height="350" rx="12"/></clipPath></defs>
        <g clip-path="url(#${clipId})">
          <polygon points="0,0 200,0 0,210" fill="${isOud ? red : black}"/>
          <polygon points="200,354 0,354 200,164" fill="${isOud ? black : red}"/>
          <circle cx="100" cy="177" r="56" fill="${cream}" stroke="${black}" stroke-width="4"/>
          <text x="100" y="199" text-anchor="middle" fill="${black}" font-family="${FUTURA}" font-size="${isTwo ? 58 : 70}" font-weight="900" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        </g>
        <text x="${isTwo ? 40 : 30}" y="52" text-anchor="middle" fill="${cream}" font-family="${FUTURA}" font-size="${isTwo ? 44 : 50}" font-weight="900" letter-spacing="-2" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        <g transform="rotate(180 100 177)">
          <text x="${isTwo ? 40 : 30}" y="52" text-anchor="middle" fill="${cream}" font-family="${FUTURA}" font-size="${isTwo ? 44 : 50}" font-weight="900" letter-spacing="-2" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        </g>`;
    }

    const isRed = c.suit === "hearts" || c.suit === "diamonds";
    const ink = isRed ? red : black;
    const alt = isRed ? black : red;
    const label = rankLabel(c.rank);

    const art = c.isCourt
      ? `<polygon points="36,246 164,108 164,246" fill="${ink}" opacity="0.16"/>
         <line x1="32" y1="252" x2="168" y2="102" stroke="${alt}" stroke-width="6"/>
         <circle cx="100" cy="177" r="46" fill="${ink}"/>
         <text x="100" y="198" text-anchor="middle" fill="${cream}" font-family="${FUTURA}" font-size="60" font-weight="900">${label}</text>`
      : `<polygon points="100,82 156,177 100,272 44,177" fill="none" stroke="${alt}" stroke-opacity="0.22" stroke-width="2"/>
         ${(PIP_LAYOUTS[c.rank] || []).map(([px, py, flip]) => pipSvg(c.suit, px, py, c.rank === 1 ? 2.9 : 1.52, ink, flip)).join("")}`;

    return `
      <rect x="1" y="1" width="198" height="352" rx="13" fill="${cream}" stroke="#C9BFA9" stroke-width="2"/>
      ${art}
      ${cornerIndexSvg(label, c.suit, ink, FUTURA, 900)}`;
  }

  // ============================================================
  // 3. JUST TYPE (Pentagram / Paula Scher — Oversized Cropped Type)
  // ============================================================
  function renderJustType(c) {
    const clipId = `cp-jt-${c.id}`;
    if (c.kind === "excuse") {
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="#F5F1E8" stroke="#1C1917" stroke-width="2"/>
        <defs><clipPath id="${clipId}"><rect x="4" y="4" width="192" height="346" rx="11"/></clipPath></defs>
        <g clip-path="url(#${clipId})">
          <text x="-10" y="210" fill="#E11D48" font-family="${SANS}" font-size="250" font-weight="900">★</text>
          <text x="18" y="325" fill="#1C1917" font-family="${SANS}" font-size="76" font-weight="900" letter-spacing="-4">EXC</text>
        </g>
        <path d="${STAR_PATH}" fill="#1C1917" transform="translate(28 33) scale(1.28)"/>`;
    }

    if (c.kind === "trump") {
      const numStr = String(c.number);
      const isTwo = numStr.length > 1;
      const isOud = c.isOudler;
      const bg = isOud ? "#D97706" : "#1E3A8A";
      const fg = isOud ? "#111827" : "#F8FAFC";
      const ghost = isOud ? "rgba(255,255,255,0.28)" : "rgba(96,165,250,0.34)";
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#111827" stroke-width="2"/>
        <defs><clipPath id="${clipId}"><rect x="4" y="4" width="192" height="346" rx="11"/></clipPath></defs>
        <g clip-path="url(#${clipId})">
          <text x="100" y="290" text-anchor="middle" fill="${ghost}" font-family="${SANS}" font-size="${isTwo ? 240 : 320}" font-weight="900" letter-spacing="-16">${numStr}</text>
          <text x="100" y="242" text-anchor="middle" fill="${fg}" font-family="${SANS}" font-size="${isTwo ? 132 : 172}" font-weight="900" letter-spacing="-6">${numStr}</text>
        </g>
        <rect x="10" y="10" width="${isTwo ? 64 : 50}" height="54" rx="7" fill="${fg}"/>
        <text x="${isTwo ? 42 : 35}" y="51" text-anchor="middle" fill="${bg}" font-family="${SANS}" font-size="${isTwo ? 38 : 44}" font-weight="900" letter-spacing="-2">${numStr}</text>
        ${isOud ? `<path d="${STAR_PATH}" fill="${fg}" transform="translate(172 36) scale(1.25)"/>` : ""}`;
    }

    const isRed = c.suit === "hearts" || c.suit === "diamonds";
    const ink = isRed ? "#DC2626" : "#111111";
    const bg = "#FAF8F5";
    const label = rankLabel(c.rank);
    const isTen = label === "10";

    return `
      <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#D6D3CD" stroke-width="2"/>
      <defs><clipPath id="${clipId}"><rect x="4" y="4" width="192" height="346" rx="11"/></clipPath></defs>
      <g clip-path="url(#${clipId})">
        <text x="108" y="294" text-anchor="middle" fill="${ink}" opacity="0.12" font-family="${SANS}" font-size="${isTen ? 240 : 320}" font-weight="900" letter-spacing="-18">${label}</text>
        <text x="100" y="232" text-anchor="middle" fill="${ink}" font-family="${SANS}" font-size="${isTen ? 128 : 170}" font-weight="900" letter-spacing="-8">${label}</text>
        ${pipSvg(c.suit, 100, 177, 1.9, bg, false)}
        ${pipSvg(c.suit, 100, 177, 1.4, ink, false)}
      </g>
      ${cornerIndexSvg(label, c.suit, ink, SANS, 900)}`;
  }

  // ============================================================
  // 4. MoMA TOKYO (Takenobu Igarashi & Masayoshi Nakajo)
  // ============================================================
  function renderMoma(c) {
    const bg = "#FFFFFF";
    const vermilion = "#D62828";
    const indigo = "#1D3557";
    const black = "#111111";

    if (c.kind === "excuse") {
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#D4D4D4" stroke-width="2"/>
        <circle cx="100" cy="177" r="64" fill="${vermilion}"/>
        <circle cx="100" cy="177" r="44" fill="none" stroke="#FFFFFF" stroke-width="6"/>
        <circle cx="100" cy="177" r="22" fill="none" stroke="#FFFFFF" stroke-width="6"/>
        <path d="${STAR_PATH}" fill="${vermilion}" transform="translate(28 33) scale(1.28)"/>
        <path d="${STAR_PATH}" fill="${vermilion}" transform="translate(172 321) scale(1.28)"/>`;
    }

    if (c.kind === "trump") {
      const numStr = String(c.number);
      const isTwo = numStr.length > 1;
      const isOud = c.isOudler;
      const stripes = Array.from({ length: 7 }, (_, i) =>
        `<line x1="22" y1="${92 + i * 27}" x2="178" y2="${92 + i * 27}" stroke="${isOud ? vermilion : indigo}" stroke-width="5"/>`
      ).join("");
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#D4D4D4" stroke-width="2"/>
        <rect x="10" y="10" width="180" height="58" fill="${isOud ? vermilion : indigo}"/>
        <text x="${isTwo ? 42 : 32}" y="54" text-anchor="middle" fill="#FFFFFF" font-family="${FUTURA}" font-size="${isTwo ? 42 : 48}" font-weight="800" letter-spacing="-1.5" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        ${stripes}
        <circle cx="100" cy="177" r="48" fill="#FFFFFF" stroke="${black}" stroke-width="4"/>
        <text x="100" y="198" text-anchor="middle" fill="${black}" font-family="${FUTURA}" font-size="${isTwo ? 54 : 62}" font-weight="800" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        <g transform="rotate(180 100 177)">
          <rect x="10" y="10" width="180" height="58" fill="${isOud ? vermilion : indigo}"/>
          <text x="${isTwo ? 42 : 32}" y="54" text-anchor="middle" fill="#FFFFFF" font-family="${FUTURA}" font-size="${isTwo ? 42 : 48}" font-weight="800" letter-spacing="-1.5" style="font-variant-numeric:lining-nums tabular-nums">${numStr}</text>
        </g>`;
    }

    const isRed = c.suit === "hearts" || c.suit === "diamonds";
    const ink = isRed ? vermilion : black;
    const label = rankLabel(c.rank);

    if (c.isCourt) {
      return `
        <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#D4D4D4" stroke-width="2"/>
        <rect x="48" y="68" width="104" height="218" fill="none" stroke="${ink}" stroke-width="3"/>
        <text x="100" y="218" text-anchor="middle" fill="none" stroke="${ink}" stroke-width="10" font-family="${FUTURA}" font-size="116" font-weight="900">${label}</text>
        <text x="100" y="218" text-anchor="middle" fill="#FFFFFF" font-family="${FUTURA}" font-size="116" font-weight="900">${label}</text>
        <text x="100" y="218" text-anchor="middle" fill="none" stroke="${indigo}" stroke-width="2.5" font-family="${FUTURA}" font-size="116" font-weight="900">${label}</text>
        ${cornerIndexSvg(label, c.suit, ink, FUTURA, 800)}`;
    }

    const pips = PIP_LAYOUTS[c.rank] || [];
    const sc = c.rank === 1 ? 2.95 : c.rank <= 4 ? 1.74 : c.rank <= 7 ? 1.56 : 1.44;
    return `
      <rect x="1" y="1" width="198" height="352" rx="13" fill="${bg}" stroke="#D4D4D4" stroke-width="2"/>
      ${c.rank === 1 ? `<circle cx="100" cy="177" r="56" fill="none" stroke="${ink}" stroke-width="3"/><circle cx="100" cy="177" r="44" fill="none" stroke="${ink}" stroke-width="1.5"/>` : ""}
      ${pips.map(([px, py, flip]) => pipSvg(c.suit, px, py, sc, ink, flip)).join("")}
      ${cornerIndexSvg(label, c.suit, ink, FUTURA, 800)}`;
  }

  const RENDERERS = {
    classic:     renderClassic,
    constructiv: renderConstructiv,
    justtype:    renderJustType,
    moma:        renderMoma,
  };

  const svgCache = new Map();

  function renderCardSvg(card, themeId, lang = "fr") {
    const theme = normalizeThemeId(themeId);
    const normLang = lang === "en" ? "en" : "fr";
    const parsed = parseCard(card);
    const key = `${theme}:${normLang}:${parsed.id}`;
    const cached = svgCache.get(key);
    if (cached) return cached;

    currentLang = normLang;
    const inner = RENDERERS[theme](parsed);
    const svg = `<svg class="tarot-svg" viewBox="0 0 200 354" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;
    svgCache.set(key, svg);
    return svg;
  }

  function renderThemePreviewHtml(themeId, lang = "fr") {
    const theme = normalizeThemeId(themeId);
    const c1 = renderCardSvg("t-atout-21", theme, lang);
    const c2 = renderCardSvg("t-14-hearts", theme, lang);
    return `<div class="deck-thumb"><span class="deck-thumb-c1">${c1}</span><span class="deck-thumb-c2">${c2}</span></div>`;
  }

  // List of all 38 illustrated Grimaud WebP assets used by Classique
  const CLASSIC_IMAGE_URLS = (() => {
    const urls = [`./tarot/00_Excuse.webp?v=${TAROT_ASSET_VER}`];
    for (let n = 1; n <= 21; n++) {
      urls.push(`./tarot/${String(n).padStart(2, "0")}_Atout.webp?v=${TAROT_ASSET_VER}`);
    }
    for (const suit of ["Spades", "Hearts", "Diamonds", "Clubs"]) {
      for (const r of ["11", "12", "13", "14"]) {
        urls.push(`./tarot/${suit}${r}.webp?v=${TAROT_ASSET_VER}`);
      }
    }
    return urls;
  })();

  const preloadedImages = [];
  let preloadPromise = null;

  function preloadClassiqueImages() {
    if (preloadPromise) return preloadPromise;
    if (typeof Image === "undefined") {
      preloadPromise = Promise.resolve();
      return preloadPromise;
    }
    preloadPromise = Promise.all(
      CLASSIC_IMAGE_URLS.map(
        (url) =>
          new Promise((resolve) => {
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
              if (typeof img.decode === "function") {
                img.decode().catch(() => {}).finally(resolve);
              } else {
                resolve();
              }
            };
            img.onerror = resolve;
            img.src = url;
            preloadedImages.push(img);
          }),
      ),
    );
    return preloadPromise;
  }

  // Kick off eager preload immediately on script load
  preloadClassiqueImages();

  window.TarotCards = {
    DEFAULT_THEME,
    THEMES,
    normalizeThemeId,
    CLASSIC_IMAGE_URLS,
    preloadClassiqueImages,
    parseCard,
    renderCardSvg,
    renderThemePreviewHtml,
  };
})();
