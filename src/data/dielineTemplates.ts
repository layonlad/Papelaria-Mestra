import type {
  DielinePanel,
  DielinePath,
  DielineTemplate,
  Point,
} from "../types";

/* ---------------------------------------------------------------------------
   Papelaria Mestra — Catálogo de moldes estruturais (dielines).
   Todas as coordenadas são em milímetros, origem no canto superior esquerdo.
   Geradores paramétricos produzem os traçados de corte (cut), vinco (crease),
   picote (perforation) e abas de cola (glue).
--------------------------------------------------------------------------- */

interface DielineGeometry {
  widthMM: number;
  heightMM: number;
  paths: DielinePath[];
  panels: DielinePanel[];
  box3D?: { width: number; height: number; depth: number };
  sheetOrientation?: DielineTemplate["sheetOrientation"];
}

/* ------------------------------- Helpers ---------------------------------- */

const f = (n: number): string => Number(n.toFixed(2)).toString();

function rect(x: number, y: number, w: number, h: number): string {
  return `M ${f(x)} ${f(y)} L ${f(x + w)} ${f(y)} L ${f(x + w)} ${f(y + h)} L ${f(x)} ${f(y + h)} Z`;
}

function line(x1: number, y1: number, x2: number, y2: number): string {
  return `M ${f(x1)} ${f(y1)} L ${f(x2)} ${f(y2)}`;
}

/** Contorno fechado a partir de uma lista de vértices. */
function closedPath(points: Point[]): string {
  return `${points.map((p, i) => `${i === 0 ? "M" : "L"} ${f(p.x)} ${f(p.y)}`).join(" ")} Z`;
}

/** Painel não retangular: guarda o contorno real e deriva o retângulo que o envolve. */
function shapedPanel(
  info: Pick<DielinePanel, "id" | "name" | "role" | "isFront" | "artRotation">,
  polygon: Point[],
): DielinePanel {
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { ...info, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, polygon };
}

/**
 * Caixa com fechamento tipo "tuck end" (tampa e fundo com abas).
 * Cinta de 4 painéis (esquerda, frente, direita, trás) + tampa/fundo sob a frente.
 */
function tuckBox(W: number, D: number, H: number, glue = 12, tuck = 14): DielineGeometry {
  const beltW = 2 * W + 2 * D;
  const y1 = tuck;
  const y2 = tuck + D;
  const y3 = tuck + D + H;
  const y4 = y3 + D;
  const y5 = y4 + tuck;

  const xLeft = 0;
  const xFront = D;
  const xRight = D + W;
  const xBack = 2 * D + W;

  const cut: string[] = [];
  // Silhueta externa (sentido horário a partir do topo da coluna da tampa).
  cut.push(
    [
      `M ${f(xFront)} ${f(0)}`,
      `L ${f(xRight)} ${f(0)}`,
      `L ${f(xRight)} ${f(y2)}`,
      `L ${f(beltW)} ${f(y2)}`,
      // Aba de cola à direita da traseira: faz parte do contorno, senão o corte
      // passaria por cima da dobra e soltaria a aba.
      `L ${f(beltW)} ${f(y2 + 3)}`,
      `L ${f(beltW + glue)} ${f(y2 + 6)}`,
      `L ${f(beltW + glue)} ${f(y3 - 6)}`,
      `L ${f(beltW)} ${f(y3 - 3)}`,
      `L ${f(beltW)} ${f(y3)}`,
      `L ${f(xRight)} ${f(y3)}`,
      `L ${f(xRight)} ${f(y5)}`,
      `L ${f(xFront)} ${f(y5)}`,
      `L ${f(xFront)} ${f(y3)}`,
      `L ${f(xLeft)} ${f(y3)}`,
      `L ${f(xLeft)} ${f(y2)}`,
      `L ${f(xFront)} ${f(y2)}`,
      "Z",
    ].join(" "),
  );

  const cuts: DielinePath[] = cut.map((d) => ({ type: "cut", d }));

  const creases: DielinePath[] = [
    { type: "crease", d: line(xFront, y1, xRight, y1) }, // tampa | aba superior
    { type: "crease", d: line(xFront, y2, xRight, y2) }, // tampa | frente
    { type: "crease", d: line(xFront, y3, xRight, y3) }, // frente | fundo
    { type: "crease", d: line(xFront, y4, xRight, y4) }, // fundo | aba inferior
    { type: "crease", d: line(xFront, y2, xFront, y3) }, // esquerda | frente
    { type: "crease", d: line(xRight, y2, xRight, y3) }, // frente | direita
    { type: "crease", d: line(xBack, y2, xBack, y3) }, // direita | trás
    { type: "crease", d: line(beltW, y2 + 3, beltW, y3 - 3) }, // trás | aba de cola
  ];

  const panels: DielinePanel[] = [
    { id: "front", name: "Frente", x: xFront, y: y2, width: W, height: H, isFront: true, role: "front" },
    { id: "back", name: "Trás", x: xBack, y: y2, width: W, height: H, role: "back" },
    { id: "left", name: "Esquerda", x: xLeft, y: y2, width: D, height: H, role: "left" },
    { id: "right", name: "Direita", x: xRight, y: y2, width: D, height: H, role: "right" },
    { id: "top", name: "Tampa", x: xFront, y: y1, width: W, height: D, role: "top" },
    { id: "bottom", name: "Fundo", x: xFront, y: y3, width: W, height: D, role: "bottom" },
  ];

  return {
    widthMM: beltW + glue,
    heightMM: y5,
    paths: [...cuts, ...creases],
    panels,
    box3D: { width: W, height: H, depth: D },
  };
}

/**
 * Caixinha Milk — caixa de leitinho com topo em telhado.
 * Colunas (vistas por fora): esquerda, frente, direita, trás + aba de cola.
 * De cima para baixo: aleta de fechamento, telhado, corpo e abas do fundo.
 *
 * Nas laterais o telhado é sanfonado: o triângulo central dobra para dentro e
 * os dois triângulos vizinhos encostam por baixo do telhado da frente e de trás.
 * As pontas dos dois triângulos centrais avançam D/2 cada, por isso W >= D.
 */
function milkBox(
  W: number,
  D: number,
  H: number,
  roof: number, // comprimento inclinado do telhado (precisa ser maior que D/2)
  fin = 12,
  bottom = 36, // abas do fundo da frente/trás; sobrepõem 2 * bottom - D
  glue = 12,
): DielineGeometry {
  const xFront = D;
  const xRight = D + W;
  const xBack = 2 * D + W;
  const beltW = 2 * W + 2 * D;

  const yRoof = fin;
  const yBody = fin + roof;
  const yBottom = yBody + H;
  const total = yBottom + bottom;
  const dust = Math.min(bottom, W / 2 - 2); // abas laterais não se encontram no meio

  const taper = 2; // folga lateral das abas do fundo
  const chamfer = 4;
  const bottomFlap = (x: number, w: number, depth: number): Point[] => [
    { x: x + w, y: yBottom },
    { x: x + w - taper, y: yBottom + depth },
    { x: x + taper, y: yBottom + depth },
    { x, y: yBottom },
  ];

  // Aba de cola. No telhado ela cola no triângulo externo da lateral esquerda,
  // então precisa ficar acima do vinco diagonal (com 2 mm de folga).
  const diagonalRise = (glue * roof) / (D / 2) + 2;
  const glueRoof: Point[] = [
    { x: beltW, y: 0 },
    { x: beltW + glue, y: chamfer },
    { x: beltW + glue, y: yBody - diagonalRise },
    { x: beltW, y: yBody },
  ];
  const glueBody: Point[] = [
    { x: beltW, y: yBody },
    { x: beltW + glue, y: yBody + chamfer },
    { x: beltW + glue, y: yBottom - chamfer },
    { x: beltW, y: yBottom },
  ];

  const flapBack = bottomFlap(xBack, W, bottom);
  const flapRight = bottomFlap(xRight, D, dust);
  const flapFront = bottomFlap(xFront, W, bottom);
  const flapLeft = bottomFlap(0, D, dust);

  // Um único contorno externo: o corte nunca passa por cima de um vinco.
  const outline: Point[] = [
    { x: 0, y: 0 },
    ...glueRoof,
    ...glueBody.slice(1),
    ...flapBack.slice(1),
    ...flapRight.slice(1),
    ...flapFront.slice(1),
    ...flapLeft.slice(1),
  ];

  const gussetCreases = (x: number): DielinePath[] => [
    { type: "crease", d: line(x, yBody, x + D / 2, yRoof) },
    { type: "crease", d: line(x + D / 2, yRoof, x + D, yBody) },
    { type: "crease", d: line(x + D / 2, 0, x + D / 2, yRoof) },
  ];

  const paths: DielinePath[] = [
    { type: "cut", d: closedPath(outline) },
    { type: "crease", d: line(0, yRoof, beltW + glue, yRoof) }, // aletas | telhado
    { type: "crease", d: line(0, yBody, beltW, yBody) }, // telhado | corpo
    { type: "crease", d: line(0, yBottom, beltW, yBottom) }, // corpo | fundo
    { type: "crease", d: line(xFront, 0, xFront, yBottom) }, // esquerda | frente
    { type: "crease", d: line(xRight, 0, xRight, yBottom) }, // frente | direita
    { type: "crease", d: line(xBack, 0, xBack, yBottom) }, // direita | trás
    { type: "crease", d: line(beltW, 0, beltW, yBottom) }, // trás | aba de cola
    ...gussetCreases(0),
    ...gussetCreases(xRight),
  ];

  const panels: DielinePanel[] = [
    { id: "front", name: "Frente", x: xFront, y: yBody, width: W, height: H, isFront: true, role: "front" },
    { id: "back", name: "Trás", x: xBack, y: yBody, width: W, height: H, role: "back" },
    { id: "left", name: "Esquerda", x: 0, y: yBody, width: D, height: H, role: "left" },
    { id: "right", name: "Direita", x: xRight, y: yBody, width: D, height: H, role: "right" },
    { id: "roof-front", name: "Telhado frente", x: xFront, y: yRoof, width: W, height: roof, role: "top" },
    { id: "roof-back", name: "Telhado trás", x: xBack, y: yRoof, width: W, height: roof, role: "top" },
    { id: "gusset-left", name: "Sanfona esquerda", x: 0, y: yRoof, width: D, height: roof, role: "flap" },
    { id: "gusset-right", name: "Sanfona direita", x: xRight, y: yRoof, width: D, height: roof, role: "flap" },
    { id: "fin-front", name: "Aleta frente", x: xFront, y: 0, width: W, height: fin, role: "flap" },
    { id: "fin-back", name: "Aleta trás", x: xBack, y: 0, width: W, height: fin, role: "flap" },
    { id: "fin-left", name: "Aleta esquerda", x: 0, y: 0, width: D, height: fin, role: "flap" },
    { id: "fin-right", name: "Aleta direita", x: xRight, y: 0, width: D, height: fin, role: "flap" },
    shapedPanel({ id: "bottom", name: "Fundo", role: "bottom" }, flapFront),
    shapedPanel({ id: "bottom-flap-back", name: "Fundo (aba interna)", role: "flap" }, flapBack),
    shapedPanel({ id: "bottom-flap-left", name: "Fundo (lateral esquerda)", role: "flap" }, flapLeft),
    shapedPanel({ id: "bottom-flap-right", name: "Fundo (lateral direita)", role: "flap" }, flapRight),
    shapedPanel({ id: "glue-roof", name: "Aba de cola do telhado", role: "flap" }, glueRoof),
    shapedPanel({ id: "glue", name: "Aba de cola do corpo", role: "flap" }, glueBody),
  ];

  return {
    widthMM: beltW + glue,
    heightMM: total,
    paths,
    panels,
    box3D: { width: W, height: H, depth: D },
    sheetOrientation: "landscape",
  };
}

/**
 * Contorno único de uma cinta com aba de cola à direita (recuada `inset` nas
 * pontas) e, opcionalmente, uma faixa de fundo embaixo.
 */
function beltOutline(beltW: number, H: number, glue: number, inset: number, bottom = 0): string {
  return closedPath([
    { x: 0, y: 0 },
    { x: beltW, y: 0 },
    { x: beltW, y: inset },
    { x: beltW + glue, y: inset },
    { x: beltW + glue, y: H - inset },
    { x: beltW, y: H - inset },
    { x: beltW, y: H + bottom },
    { x: 0, y: H + bottom },
  ]);
}

/** Luva / cinta que envolve uma caixa (4 painéis + aba de cola, sem tampa). */
function sleeve(W: number, D: number, H: number, glue = 15): DielineGeometry {
  const beltW = 2 * W + 2 * D;
  const paths: DielinePath[] = [
    { type: "cut", d: beltOutline(beltW, H, glue, 6) },
    { type: "crease", d: line(D, 0, D, H) },
    { type: "crease", d: line(D + W, 0, D + W, H) },
    { type: "crease", d: line(2 * D + W, 0, 2 * D + W, H) },
    { type: "crease", d: line(beltW, 6, beltW, H - 6) }, // trás | aba de cola
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Frente", x: D, y: 0, width: W, height: H, isFront: true, role: "front" },
    { id: "left", name: "Esquerda", x: 0, y: 0, width: D, height: H, role: "left" },
    { id: "right", name: "Direita", x: D + W, y: 0, width: D, height: H, role: "right" },
    { id: "back", name: "Trás", x: 2 * D + W, y: 0, width: W, height: H, role: "back" },
  ];
  return { widthMM: beltW + glue, heightMM: H, paths, panels, box3D: { width: W, height: H, depth: D } };
}

/** Caixa travesseiro (pillow box) — corpo com 3 vincos e abas curvas nas pontas. */
function pillowBox(W: number, H: number, curve = 22): DielineGeometry {
  const totalH = H + 2 * curve;
  const q = W / 4;
  const paths: DielinePath[] = [
    // Contorno com pontas curvas (arcos quadráticos).
    {
      type: "cut",
      d: [
        `M ${f(0)} ${f(curve)}`,
        `Q ${f(0)} ${f(0)} ${f(q)} ${f(0)}`,
        `L ${f(W - q)} ${f(0)}`,
        `Q ${f(W)} ${f(0)} ${f(W)} ${f(curve)}`,
        `L ${f(W)} ${f(curve + H)}`,
        `Q ${f(W)} ${f(totalH)} ${f(W - q)} ${f(totalH)}`,
        `L ${f(q)} ${f(totalH)}`,
        `Q ${f(0)} ${f(totalH)} ${f(0)} ${f(curve + H)}`,
        "Z",
      ].join(" "),
    },
    { type: "crease", d: line(W / 4, curve, W / 4, curve + H) },
    { type: "crease", d: line(W / 2, curve, W / 2, curve + H) },
    { type: "crease", d: line((3 * W) / 4, curve, (3 * W) / 4, curve + H) },
    // Vincos curvos das pontas (picote de dobra).
    { type: "perforation", d: `M ${f(0)} ${f(curve)} Q ${f(W / 2)} ${f(curve * 1.6)} ${f(W)} ${f(curve)}` },
    { type: "perforation", d: `M ${f(0)} ${f(curve + H)} Q ${f(W / 2)} ${f(curve + H - curve * 0.6)} ${f(W)} ${f(curve + H)}` },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Frente", x: 0, y: curve, width: W / 2, height: H, isFront: true, role: "front" },
    { id: "back", name: "Trás", x: W / 2, y: curve, width: W / 2, height: H, role: "back" },
  ];
  return { widthMM: W, heightMM: totalH, paths, panels };
}

/** Envelope / convite quadrado com 4 abas triangulares. */
function envelope(side: number, flap = 30): DielineGeometry {
  const total = side + 2 * flap;
  const cx = flap;
  const cy = flap;
  const paths: DielinePath[] = [
    {
      type: "cut",
      d: [
        `M ${f(cx)} ${f(0)}`, // topo da aba superior (ponta)
        `L ${f(cx + side / 2)} ${f(cy - flap * 0.0)}`,
        `M ${f(cx + side / 2)} ${f(0)}`,
        "",
      ].join(" "),
    },
  ];
  // Recompõe como octógono de abas: definimos o quadrado central e 4 triângulos.
  const x0 = flap;
  const y0 = flap;
  const x1 = flap + side;
  const y1 = flap + side;
  const outline = [
    `M ${f(x0)} ${f(y0)}`,
    `L ${f((x0 + x1) / 2)} ${f(0)}`, // ponta superior
    `L ${f(x1)} ${f(y0)}`,
    `L ${f(total)} ${f((y0 + y1) / 2)}`, // ponta direita
    `L ${f(x1)} ${f(y1)}`,
    `L ${f((x0 + x1) / 2)} ${f(total)}`, // ponta inferior
    `L ${f(x0)} ${f(y1)}`,
    `L ${f(0)} ${f((y0 + y1) / 2)}`, // ponta esquerda
    "Z",
  ].join(" ");
  paths.length = 0;
  paths.push({ type: "cut", d: outline });
  paths.push({ type: "crease", d: rect(x0, y0, side, side) });
  const panels: DielinePanel[] = [
    { id: "front", name: "Face", x: x0, y: y0, width: side, height: side, isFront: true, role: "front" },
  ];
  return { widthMM: total, heightMM: total, paths, panels };
}

/** Convite em painéis dobráveis (trifold, sanfona, etc.). */
function foldCard(panelW: number, H: number, panels: number): DielineGeometry {
  const total = panelW * panels;
  const paths: DielinePath[] = [{ type: "cut", d: rect(0, 0, total, H) }];
  const dielinePanels: DielinePanel[] = [];
  for (let i = 1; i < panels; i++) {
    paths.push({ type: "crease", d: line(panelW * i, 0, panelW * i, H) });
  }
  for (let i = 0; i < panels; i++) {
    dielinePanels.push({
      id: `panel-${i}`,
      name: `Painel ${i + 1}`,
      x: panelW * i,
      y: 0,
      width: panelW,
      height: H,
      isFront: i === 0,
      role: i === 0 ? "front" : "flap",
    });
  }
  return { widthMM: total, heightMM: H, paths, panels: dielinePanels };
}

/** Capa de caderno com lombada (spine) central. */
function notebookCover(coverW: number, coverH: number, spine: number): DielineGeometry {
  const total = coverW * 2 + spine;
  const paths: DielinePath[] = [
    { type: "cut", d: rect(0, 0, total, coverH) },
    { type: "crease", d: line(coverW, 0, coverW, coverH) },
    { type: "crease", d: line(coverW + spine, 0, coverW + spine, coverH) },
    // Guia de furação para espiral (picote).
    { type: "perforation", d: line(coverW + spine / 2, 6, coverW + spine / 2, coverH - 6) },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Capa", x: coverW + spine, y: 0, width: coverW, height: coverH, isFront: true, role: "front" },
    { id: "back", name: "Contracapa", x: 0, y: 0, width: coverW, height: coverH, role: "back" },
    { id: "spine", name: "Lombada", x: coverW, y: 0, width: spine, height: coverH, role: "left" },
  ];
  return { widthMM: total, heightMM: coverH, paths, panels };
}

/**
 * Caixa pirâmide — base quadrada com 4 faces triangulares iguais.
 * Cada face leva uma aba de cola em uma das arestas, que cola por dentro da
 * face seguinte; as 4 abas fecham as 4 arestas da pirâmide.
 * `slant` é a altura da face no papel; a altura montada é √(slant² − (base/2)²).
 */
function pyramidBox(base: number, slant: number, glue = 8): DielineGeometry {
  const total = base + 2 * slant;
  const c = total / 2;

  // Tudo é desenhado para a face de cima e girado em torno do centro da base.
  const turn = (p: Point, quarter: number): Point => {
    let x = p.x - c;
    let y = p.y - c;
    for (let i = 0; i < quarter; i++) [x, y] = [-y, x];
    return { x: x + c, y: y + c };
  };

  const cornerL: Point = { x: c - base / 2, y: slant };
  const cornerR: Point = { x: c + base / 2, y: slant };
  const apex: Point = { x: c, y: 0 };

  // Aba na aresta apex → cornerR. As pontas recuam para a aba caber dentro da
  // face vizinha sem aparecer no bico nem encostar na base.
  const edge = Math.hypot(base / 2, slant);
  const along: Point = { x: base / 2 / edge, y: slant / edge };
  const outward: Point = { x: along.y, y: -along.x };
  const onFlap = (distance: number): Point => ({
    x: apex.x + along.x * distance + outward.x * glue,
    y: apex.y + along.y * distance + outward.y * glue,
  });
  const flap: Point[] = [apex, onFlap(glue * 1.25), onFlap(edge - glue * 0.75), cornerR];

  const faces: Pick<DielinePanel, "id" | "name" | "role" | "isFront" | "artRotation">[] = [
    { id: "front", name: "Frente", role: "front", isFront: true, artRotation: 0 },
    { id: "right", name: "Direita", role: "right", artRotation: 90 },
    { id: "back", name: "Trás", role: "back", artRotation: 180 },
    { id: "left", name: "Esquerda", role: "left", artRotation: 270 },
  ];

  const outline: Point[] = [];
  const creases: DielinePath[] = [];
  const facePanels: DielinePanel[] = [];
  const gluePanels: DielinePanel[] = [];
  faces.forEach((face, q) => {
    const [l, r, a] = [turn(cornerL, q), turn(cornerR, q), turn(apex, q)];
    const flapTurned = flap.map((p) => turn(p, q));
    outline.push(l, ...flapTurned.slice(0, -1)); // cornerR é o cornerL da próxima face
    creases.push({ type: "crease", d: line(l.x, l.y, r.x, r.y) }); // base | face
    creases.push({ type: "crease", d: line(a.x, a.y, r.x, r.y) }); // face | aba de cola
    facePanels.push(shapedPanel(face, [l, a, r]));
    gluePanels.push(
      shapedPanel({ id: `glue-${q + 1}`, name: `Aba de cola (${face.name})`, role: "flap" }, flapTurned),
    );
  });

  return {
    widthMM: total,
    heightMM: total,
    paths: [{ type: "cut", d: closedPath(outline) }, ...creases],
    panels: [
      ...facePanels,
      { id: "bottom", name: "Base", x: slant, y: slant, width: base, height: base, role: "bottom" },
      ...gluePanels,
    ],
  };
}

/** Cone para guloseimas — setor circular (aproximado por arco). */
function cone(radius: number, spread = 150): DielineGeometry {
  const cx = radius;
  const cy = radius;
  const a0 = (-90 - spread / 2) * (Math.PI / 180);
  const a1 = (-90 + spread / 2) * (Math.PI / 180);
  const p0 = { x: cx + radius * Math.cos(a0), y: cy + radius * Math.sin(a0) };
  const p1 = { x: cx + radius * Math.cos(a1), y: cy + radius * Math.sin(a1) };
  const largeArc = spread > 180 ? 1 : 0;
  const paths: DielinePath[] = [
    {
      type: "cut",
      d: [
        `M ${f(cx)} ${f(cy)}`,
        `L ${f(p0.x)} ${f(p0.y)}`,
        `A ${f(radius)} ${f(radius)} 0 ${largeArc} 1 ${f(p1.x)} ${f(p1.y)}`,
        "Z",
      ].join(" "),
    },
    { type: "glue", d: line(cx, cy, p0.x, p0.y) },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Corpo", x: 0, y: 0, width: radius * 2, height: radius, isFront: true, role: "front" },
  ];
  return { widthMM: radius * 2, heightMM: radius + 4, paths, panels };
}

/** Sacola de presente — cinta de 4 painéis com fundo e abas de fundo. */
function giftBag(W: number, D: number, H: number, glue = 15, bottom = 25): DielineGeometry {
  const beltW = 2 * W + 2 * D;
  const totalH = H + bottom;
  const paths: DielinePath[] = [
    // Contorno único: corpo, aba de cola e abas de fundo.
    { type: "cut", d: beltOutline(beltW, H, glue, 8, bottom) },
    { type: "crease", d: line(0, H, beltW, H) },
    { type: "crease", d: line(D, 0, D, totalH) },
    { type: "crease", d: line(D + W, 0, D + W, totalH) },
    { type: "crease", d: line(2 * D + W, 0, 2 * D + W, totalH) },
    { type: "crease", d: line(beltW, 8, beltW, H - 8) }, // trás | aba de cola
    // Alças (picote/furos indicativos).
    { type: "perforation", d: line(D + W * 0.3, 8, D + W * 0.7, 8) },
    { type: "perforation", d: line(2 * D + W + W * 0.3, 8, 2 * D + W + W * 0.7, 8) },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Frente", x: D, y: 0, width: W, height: H, isFront: true, role: "front" },
    { id: "left", name: "Esquerda", x: 0, y: 0, width: D, height: H, role: "left" },
    { id: "right", name: "Direita", x: D + W, y: 0, width: D, height: H, role: "right" },
    { id: "back", name: "Trás", x: 2 * D + W, y: 0, width: W, height: H, role: "back" },
  ];
  return { widthMM: beltW + glue, heightMM: totalH, paths, panels, box3D: { width: W, height: H, depth: D } };
}

/** Tag / etiqueta com furo. */
function tag(W: number, H: number, hole = 5): DielineGeometry {
  const r = Math.min(W, H) * 0.12;
  const notch = W * 0.18;
  const paths: DielinePath[] = [
    {
      type: "cut",
      d: [
        `M ${f(notch)} ${f(0)}`,
        `L ${f(W - notch)} ${f(0)}`,
        `L ${f(W)} ${f(notch)}`,
        `L ${f(W)} ${f(H - r)}`,
        `Q ${f(W)} ${f(H)} ${f(W - r)} ${f(H)}`,
        `L ${f(r)} ${f(H)}`,
        `Q ${f(0)} ${f(H)} ${f(0)} ${f(H - r)}`,
        `L ${f(0)} ${f(notch)}`,
        "Z",
      ].join(" "),
    },
    // Furo circular.
    {
      type: "cut",
      d: `M ${f(W / 2 - hole)} ${f(notch * 0.9)} a ${f(hole)} ${f(hole)} 0 1 0 ${f(hole * 2)} 0 a ${f(hole)} ${f(hole)} 0 1 0 ${f(-hole * 2)} 0`,
    },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Face", x: 0, y: 0, width: W, height: H, isFront: true, role: "front" },
  ];
  return { widthMM: W, heightMM: H, paths, panels };
}

/** Base de caixa explosão — quadrado central com 4 paredes rebatíveis. */
function explosionBase(base: number, wall: number): DielineGeometry {
  const total = base + 2 * wall;
  const x0 = wall;
  const y0 = wall;
  const paths: DielinePath[] = [
    {
      type: "cut",
      d: [
        `M ${f(x0)} ${f(0)}`,
        `L ${f(x0 + base)} ${f(0)}`,
        `L ${f(x0 + base)} ${f(y0)}`,
        `L ${f(total)} ${f(y0)}`,
        `L ${f(total)} ${f(y0 + base)}`,
        `L ${f(x0 + base)} ${f(y0 + base)}`,
        `L ${f(x0 + base)} ${f(total)}`,
        `L ${f(x0)} ${f(total)}`,
        `L ${f(x0)} ${f(y0 + base)}`,
        `L ${f(0)} ${f(y0 + base)}`,
        `L ${f(0)} ${f(y0)}`,
        `L ${f(x0)} ${f(y0)}`,
        "Z",
      ].join(" "),
    },
    { type: "crease", d: rect(x0, y0, base, base) },
  ];
  const panels: DielinePanel[] = [
    { id: "front", name: "Base", x: x0, y: y0, width: base, height: base, isFront: true, role: "front" },
  ];
  return { widthMM: total, heightMM: total, paths, panels, box3D: { width: base, height: wall, depth: base } };
}

/* ------------------------- Catálogo de templates -------------------------- */

interface TemplateSeed {
  id: string;
  name: string;
  category: DielineTemplate["category"];
  description: string;
  geometry: DielineGeometry;
}

const SEEDS: TemplateSeed[] = [
  {
    id: "caixa-cubo-60",
    name: "Caixa Cubo 60mm",
    category: "caixa",
    description: "Cubo clássico para lembrancinhas e bem-casados.",
    geometry: tuckBox(60, 60, 60),
  },
  {
    id: "caixa-bombom",
    name: "Caixa Bombom Baixa",
    category: "caixa",
    description: "Retangular baixa, ideal para doces e brigadeiros gourmet.",
    geometry: tuckBox(90, 60, 35),
  },
  {
    id: "caixa-caneca",
    name: "Caixa para Caneca",
    category: "caixa",
    description: "Alta e reforçada para canecas personalizadas de 325ml.",
    geometry: tuckBox(95, 95, 120),
  },
  {
    id: "caixa-milk",
    name: "Caixinha Milk",
    category: "caixa",
    description: "Caixa de leitinho com telhado e aleta: 62 × 60 mm, corpo de 90 mm.",
    geometry: milkBox(62, 60, 90, 42),
  },
  {
    id: "caixa-berco",
    name: "Caixa Berço Grande",
    category: "caixa",
    description: "Ampla para kits e presentes montados.",
    geometry: tuckBox(150, 100, 60),
  },
  {
    id: "caixa-batom",
    name: "Caixa Batom Slim",
    category: "caixa",
    description: "Estreita e vertical para cosméticos e mimos alongados.",
    geometry: tuckBox(28, 28, 90),
  },
  {
    id: "travesseiro-p",
    name: "Caixa Travesseiro P",
    category: "embalagem",
    description: "Pillow box pequena para bijuterias e doces finos.",
    geometry: pillowBox(120, 70),
  },
  {
    id: "travesseiro-g",
    name: "Caixa Travesseiro G",
    category: "embalagem",
    description: "Pillow box grande para lenços, meias e presentes leves.",
    geometry: pillowBox(180, 110, 30),
  },
  {
    id: "luva-caixa",
    name: "Luva / Cinta de Caixa",
    category: "embalagem",
    description: "Cinta envolvente para vestir caixas neutras com sua arte.",
    geometry: sleeve(100, 100, 40),
  },
  {
    id: "envelope-quadrado",
    name: "Envelope Convite Quadrado",
    category: "convite",
    description: "Envelope com abas triangulares para convites 150x150mm.",
    geometry: envelope(150, 45),
  },
  {
    id: "convite-trifold",
    name: "Convite Trifold",
    category: "convite",
    description: "Três painéis dobráveis para convites detalhados.",
    geometry: foldCard(99, 210, 3),
  },
  {
    id: "convite-sanfona",
    name: "Cardápio Sanfona",
    category: "convite",
    description: "Quatro painéis em acordeão para cardápios e programações.",
    geometry: foldCard(105, 148, 4),
  },
  {
    id: "convite-simples",
    name: "Convite Dobra Única",
    category: "convite",
    description: "Cartão A6 com dobra central, o mais versátil.",
    geometry: foldCard(105, 148, 2),
  },
  {
    id: "caderno-a5",
    name: "Capa de Caderno A5",
    category: "caderno",
    description: "Capa com lombada e guia de espiral para miolo A5.",
    geometry: notebookCover(148, 210, 12),
  },
  {
    id: "caderno-a6",
    name: "Capa de Caderno A6",
    category: "caderno",
    description: "Bloco de notas A6 com lombada estreita.",
    geometry: notebookCover(105, 148, 8),
  },
  {
    id: "piramide",
    name: "Caixa Pirâmide",
    category: "lembrancinha",
    description: "Pirâmide de base 60 × 60 mm e 52 mm de altura, com 4 abas de cola.",
    geometry: pyramidBox(60, 60),
  },
  {
    id: "cone-guloseimas",
    name: "Cone de Guloseimas",
    category: "lembrancinha",
    description: "Cone enrolável para pipoca, algodão-doce e confeitos.",
    geometry: cone(90),
  },
  {
    id: "sacola-p",
    name: "Sacola Presente P",
    category: "embalagem",
    description: "Sacola pequena com alças e fundo reforçado.",
    geometry: giftBag(80, 50, 130),
  },
  {
    id: "sacola-m",
    name: "Sacola Presente M",
    category: "embalagem",
    description: "Sacola média para presentes de médio porte.",
    geometry: giftBag(120, 70, 180),
  },
  {
    id: "tag-furada",
    name: "Tag / Etiqueta",
    category: "lembrancinha",
    description: "Etiqueta com furo para cordão, agradecimentos e preços.",
    geometry: tag(50, 90),
  },
  {
    id: "caixa-explosao",
    name: "Base Caixa Explosão",
    category: "caixa",
    description: "Base rebatível para a clássica caixa explosão de fotos.",
    geometry: explosionBase(150, 60),
  },
];

export const DIELINE_TEMPLATES: DielineTemplate[] = SEEDS.map((seed) => ({
  id: seed.id,
  name: seed.name,
  category: seed.category,
  description: seed.description,
  widthMM: seed.geometry.widthMM,
  heightMM: seed.geometry.heightMM,
  paths: seed.geometry.paths,
  panels: seed.geometry.panels,
  ...(seed.geometry.box3D ? { box3D: seed.geometry.box3D } : {}),
  ...(seed.geometry.sheetOrientation ? { sheetOrientation: seed.geometry.sheetOrientation } : {}),
}));

export const CATEGORY_LABELS: Record<DielineTemplate["category"], string> = {
  caixa: "Caixas",
  caderno: "Cadernos",
  embalagem: "Embalagens",
  convite: "Convites",
  lembrancinha: "Lembrancinhas",
};

export function getTemplateById(id: string): DielineTemplate | undefined {
  return DIELINE_TEMPLATES.find((t) => t.id === id);
}
