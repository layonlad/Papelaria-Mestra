import * as THREE from "three";
import type { DielinePanel, DielineTemplate, Point } from "../types";

/* ---------------------------------------------------------------------------
   foldModel — dobra o molde planificado até virar a caixa montada.

   Cada face do 3D é um pedaço do próprio molde: os vértices guardam a posição
   original em mm, que também serve de coordenada da textura. Por isso a arte
   de cada face é sempre o recorte do painel correspondente.

   Convenções: o molde é visto pelo lado impresso, no plano z = 0, com y para
   cima (o y do molde é invertido). As abas dobram para trás (-z), então o lado
   impresso termina do lado de fora da caixa.
--------------------------------------------------------------------------- */

export interface FoldFace {
  id: string;
  /** Contorno convexo em mm do molde, em sentido anti-horário no 3D. */
  points: Point[];
}

export interface FoldModel {
  faces: FoldFace[];
  /** Posição 3D (mm) dos vértices de cada face; t = 0 plano, t = 1 montado. */
  pose(t: number): THREE.Vector3[][];
}

interface Segment {
  a: Point;
  b: Point;
}

interface FoldNode extends FoldFace {
  parent: FoldNode | null;
  /** Eixo do vinco, no plano do molde. */
  origin: THREE.Vector3;
  axis: THREE.Vector3;
  angle: number;
  /** Trecho do slider (0–1) em que esta dobra acontece. */
  stage: [number, number];
}

const EPS = 0.05;
const RIGHT_ANGLE = Math.PI / 2;
/** Folga para que abas internas não fiquem no mesmo plano da face que cobrem. */
const TUCK_CLEARANCE = THREE.MathUtils.degToRad(1.5);
/** Metade da espessura deixada entre as duas faixas de fecho da Milk, em mm. */
const FIN_GAP = 0.4;
/** Distância entre a aba de cola do telhado e a sanfona que a cobre, em mm. */
const GLUE_GAP = 0.15;

const WALLS = new Set(["front", "back", "left", "right"]);
const UP = new THREE.Vector3(0, 1, 0);

const to3D = (p: Point): THREE.Vector3 => new THREE.Vector3(p.x, -p.y, 0);
const progress = (t: number, [from, to]: [number, number]): number => THREE.MathUtils.smoothstep(t, from, to);

function rectPoints(x: number, y: number, w: number, h: number): Point[] {
  return [
    { x, y },
    { x, y: y + h },
    { x: x + w, y: y + h },
    { x: x + w, y },
  ];
}

/** Garante sentido anti-horário no 3D (y para cima). */
function counterClockwise(points: Point[]): Point[] {
  let area = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]!;
    area += p.x * q.y - q.x * p.y;
  });
  return area < 0 ? points : [...points].reverse();
}

const panelPoints = (p: DielinePanel): Point[] =>
  counterClockwise(p.polygon ?? rectPoints(p.x, p.y, p.width, p.height));

/** Parte de um contorno convexo acima (ou abaixo) de uma linha horizontal. */
function clipAtY(points: Point[], y: number, keepAbove: boolean): Point[] {
  const inside = (p: Point) => (keepAbove ? p.y <= y + EPS : p.y >= y - EPS);
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length]!;
    const out = inside(p) ? [p] : [];
    if (inside(p) !== inside(q)) out.push({ x: p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y), y });
    return out;
  });
}

/* ------------------------------- Vincos ----------------------------------- */

/** Extrai os segmentos retos dos traçados dobráveis (vinco, cola e picote). */
function creaseSegments(template: DielineTemplate): Segment[] {
  const segments: Segment[] = [];
  for (const path of template.paths) {
    if (path.type === "cut" || path.type === "bleed") continue;
    let start: Point | null = null;
    let current: Point | null = null;
    for (const [, cmd, args] of path.d.matchAll(/([MLZ])([^A-Za-z]*)/g)) {
      if (cmd === "Z") {
        if (current && start) segments.push({ a: current, b: start });
        current = start;
        continue;
      }
      const n = (args ?? "").trim().split(/[\s,]+/).map(Number);
      const point: Point = { x: n[0] ?? 0, y: n[1] ?? 0 };
      if (cmd === "L" && current) segments.push({ a: current, b: point });
      if (cmd === "M") start = point;
      current = point;
    }
  }
  return segments;
}

function onSegment(p: Point, { a, b }: Segment): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < EPS) return false;
  const along = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
  const away = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len;
  return away < EPS && along > -EPS && along < len + EPS;
}

/** Aresta do pai em que o filho está vincado, no sentido anti-horário do pai. */
function sharedCrease(parent: FoldFace, child: FoldFace, creases: Segment[]): Segment | null {
  for (let i = 0; i < parent.points.length; i++) {
    const edge = { a: parent.points[i]!, b: parent.points[(i + 1) % parent.points.length]! };
    for (let j = 0; j < child.points.length; j++) {
      const c = { a: child.points[j]!, b: child.points[(j + 1) % child.points.length]! };
      const mid = { x: (c.a.x + c.b.x) / 2, y: (c.a.y + c.b.y) / 2 };
      const sameLine = (onSegment(c.a, edge) && onSegment(c.b, edge)) || (onSegment(edge.a, c) && onSegment(edge.b, c));
      if (sameLine && creases.some((s) => onSegment(mid, s))) return edge;
    }
  }
  return null;
}

/* --------------------------- Árvore de dobras ----------------------------- */

type FoldRule = (parent: FoldFace, child: FoldFace, edge: Segment) => Pick<FoldNode, "angle" | "stage">;

/** Liga as faces a partir da raiz, sempre passando por um vinco do molde. */
function buildTree(faces: FoldFace[], rootId: string, creases: Segment[], rule: FoldRule): FoldNode[] {
  const root = faces.find((f) => f.id === rootId);
  if (!root) return [];
  const nodes: FoldNode[] = [
    { ...root, parent: null, origin: new THREE.Vector3(), axis: UP, angle: 0, stage: [0, 1] },
  ];
  const pending = new Set(faces.filter((f) => f !== root));
  for (let i = 0; i < nodes.length; i++) {
    const parent = nodes[i]!;
    for (const child of pending) {
      const edge = sharedCrease(parent, child, creases);
      if (!edge) continue;
      const origin = to3D(edge.a);
      const axis = to3D(edge.b).sub(origin).normalize();
      nodes.push({ ...child, parent, origin, axis, ...rule(parent, child, edge) });
      pending.delete(child);
    }
  }
  return nodes;
}

function treeMatrices(nodes: FoldNode[], t: number): Map<string, THREE.Matrix4> {
  const matrices = new Map<string, THREE.Matrix4>();
  for (const node of nodes) {
    const m = new THREE.Matrix4();
    if (node.parent) {
      m.copy(matrices.get(node.parent.id)!)
        .multiply(new THREE.Matrix4().makeTranslation(node.origin))
        .multiply(new THREE.Matrix4().makeRotationAxis(node.axis, node.angle * progress(t, node.stage)))
        .multiply(new THREE.Matrix4().makeTranslation(node.origin.clone().negate()));
    }
    matrices.set(node.id, m);
  }
  return matrices;
}

const applyMatrix = (points: Point[], m: THREE.Matrix4): THREE.Vector3[] =>
  points.map((p) => to3D(p).applyMatrix4(m));

/** Modelo cuja base fica no chão: gira aos poucos até a base ficar embaixo. */
function standOnBase(nodes: FoldNode[], frontId: string): FoldModel {
  const finalFront = treeMatrices(nodes, 1).get(frontId) ?? new THREE.Matrix4();
  const outward = new THREE.Vector3(0, 0, 1).transformDirection(finalFront);
  const standing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), RIGHT_ANGLE);
  outward.applyQuaternion(standing);
  const yaw = new THREE.Quaternion().setFromAxisAngle(UP, -Math.atan2(outward.x, outward.z));
  const target = yaw.multiply(standing);
  return {
    faces: nodes,
    pose: (t) => {
      const matrices = treeMatrices(nodes, t);
      const turn = new THREE.Quaternion().slerp(target, progress(t, [0, 1]));
      return nodes.map((n) => applyMatrix(n.points, matrices.get(n.id)!).map((v) => v.applyQuaternion(turn)));
    },
  };
}

/* ------------------------------- Caixas ----------------------------------- */

/** Abas que o molde desenha mas não lista como painel. */
function impliedFlaps(template: DielineTemplate): DielinePanel[] {
  const { panels, widthMM, heightMM } = template;
  if (panels.some((p) => p.role === "flap" || p.id.startsWith("glue"))) return [];
  const flap = (id: string, x: number, y: number, width: number, height: number, polygon?: Point[]): DielinePanel => ({
    id, name: id, x, y, width, height, role: "flap", ...(polygon ? { polygon } : {}),
  });
  const flaps: DielinePanel[] = [];
  const walls = panels.filter((p) => WALLS.has(p.id));
  const top = panels.find((p) => p.role === "top");
  const bottom = panels.find((p) => p.role === "bottom");

  if (top && top.y > EPS) flaps.push(flap("tuck-top", top.x, 0, top.width, top.y));
  if (bottom) {
    const y = bottom.y + bottom.height;
    if (heightMM - y > EPS) flaps.push(flap("tuck-bottom", bottom.x, y, bottom.width, heightMM - y));
  } else {
    for (const w of walls) {
      const y = w.y + w.height;
      if (heightMM - y > EPS) flaps.push(flap(`floor-${w.id}`, w.x, y, w.width, heightMM - y));
    }
  }

  const last = walls.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a), walls[0]!);
  const x = last.x + last.width;
  const inset = Math.min(8, last.height / 4);
  if (widthMM - x > EPS) {
    flaps.push(
      flap("glue", x, last.y, widthMM - x, last.height, [
        { x, y: last.y },
        { x: widthMM, y: last.y + inset },
        { x: widthMM, y: last.y + last.height - inset },
        { x, y: last.y + last.height },
      ]),
    );
  }
  return flaps;
}

const boxRule: FoldRule = (_parent, child, edge) => {
  const vertical = Math.abs(edge.a.x - edge.b.x) < EPS;
  if (WALLS.has(child.id)) return { angle: RIGHT_ANGLE, stage: [0, 0.5] };
  if (child.id.startsWith("glue") && vertical) return { angle: RIGHT_ANGLE + TUCK_CLEARANCE, stage: [0, 0.4] };
  if (child.id === "bottom") return { angle: RIGHT_ANGLE, stage: [0.55, 0.75] };
  if (child.id === "top") return { angle: RIGHT_ANGLE, stage: [0.7, 1] };
  if (child.id === "tuck-top") return { angle: RIGHT_ANGLE + TUCK_CLEARANCE, stage: [0.55, 0.8] };
  // Abas do fundo: as laterais entram primeiro e ficam por dentro.
  const side = child.id.endsWith("left") || child.id.endsWith("right");
  return { angle: RIGHT_ANGLE + TUCK_CLEARANCE * (side ? 2 : 1), stage: side ? [0.45, 0.6] : [0.5, 0.65] };
};

function boxModel(template: DielineTemplate): FoldModel | null {
  const faces = [...template.panels, ...impliedFlaps(template)].map((p) => ({ id: p.id, points: panelPoints(p) }));
  const nodes = buildTree(faces, "front", creaseSegments(template), boxRule);
  if (nodes.length < 2) return null;
  return {
    faces: nodes,
    pose: (t) => {
      const matrices = treeMatrices(nodes, t);
      return nodes.map((n) => applyMatrix(n.points, matrices.get(n.id)!));
    },
  };
}

/** Base com quatro paredes rebatíveis (caixa explosão): só a base é painel. */
function trayModel(template: DielineTemplate, base: DielinePanel, wall: number): FoldModel {
  const { x, y, width, height } = base;
  const faces: FoldFace[] = [
    { id: "base", points: panelPoints(base) },
    { id: "front", points: rectPoints(x, y - wall, width, wall) },
    { id: "back", points: rectPoints(x, y + height, width, wall) },
    { id: "left", points: rectPoints(x - wall, y, wall, height) },
    { id: "right", points: rectPoints(x + width, y, wall, height) },
  ];
  const nodes = buildTree(faces, "base", creaseSegments(template), () => ({ angle: RIGHT_ANGLE, stage: [0, 1] }));
  return standOnBase(nodes, "front");
}

/* ------------------------- Milk: topo de leitinho -------------------------- */

/**
 * O corpo dobra como uma caixa comum. O topo não é uma árvore de dobras: as
 * laterais (gusset) entram para dentro puxadas pelo telhado. A posição do
 * vértice central sai das distâncias do molde, que não mudam ao dobrar.
 */
function milkModel(template: DielineTemplate): FoldModel | null {
  const panel = (id: string) => template.panels.find((p) => p.id === id);
  const roof = panel("roof-front");
  const leftWall = panel("left");
  if (!roof || !leftWall) return null;
  const slant = roof.height;
  const halfDepth = leftWall.width / 2;
  if (slant <= halfDepth) return null;

  const isTop = (id: string) => /^(roof|gusset|fin)-/.test(id) || id === "glue-roof";
  const bodyFaces = template.panels.filter((p) => !isTop(p.id)).map((p) => ({ id: p.id, points: panelPoints(p) }));
  const body = buildTree(bodyFaces, "front", creaseSegments(template), boxRule);
  const maxTilt = Math.asin((halfDepth - FIN_GAP) / slant);

  interface TopFace extends FoldFace {
    wall: string;
    /** Nó do topo a que cada vértice pertence. */
    keys: string[];
  }
  const topFaces: TopFace[] = [];
  for (const side of ["front", "back", "left", "right"]) {
    const wall = panel(side);
    const fin = panel(`fin-${side}`);
    if (!wall) continue;
    const x0 = wall.x;
    const x1 = wall.x + wall.width;
    const xm = (x0 + x1) / 2;
    const y0 = wall.y;
    const y1 = y0 - slant;
    const y2 = y1 - (fin?.height ?? 0);
    const at: Record<string, Point> = {
      a: { x: x0, y: y0 }, b: { x: x1, y: y0 },
      ta: { x: x0, y: y1 }, tb: { x: x1, y: y1 }, tm: { x: xm, y: y1 },
      fa: { x: x0, y: y2 }, fb: { x: x1, y: y2 }, fm: { x: xm, y: y2 },
    };
    const add = (id: string, ...keys: string[]) =>
      topFaces.push({ id, wall: side, keys, points: keys.map((k) => at[k]!) });
    if (side === "front" || side === "back") {
      add(`roof-${side}`, "a", "b", "tb", "ta");
      if (fin) add(`fin-${side}`, "ta", "tb", "fb", "fa");
    } else {
      add(`gusset-${side}`, "a", "b", "tm");
      add(`gusset-${side}-a`, "a", "tm", "ta");
      add(`gusset-${side}-b`, "b", "tb", "tm");
      if (fin) {
        add(`fin-${side}-a`, "ta", "tm", "fm", "fa");
        add(`fin-${side}-b`, "tm", "tb", "fb", "fm");
      }
    }
  }

  const topVertices = (face: TopFace, wallMatrix: THREE.Matrix4, tilt: number): THREE.Vector3[] => {
    if (tilt === 0) return applyMatrix(face.points, wallMatrix);
    const wall = panel(face.wall)!;
    const fin = panel(`fin-${face.wall}`)?.height ?? 0;
    const a = to3D({ x: wall.x, y: wall.y }).applyMatrix4(wallMatrix);
    const b = to3D({ x: wall.x + wall.width, y: wall.y }).applyMatrix4(wallMatrix);
    const inward = new THREE.Vector3(0, 0, -1).transformDirection(wallMatrix);
    const along = b.clone().sub(a).normalize();
    const rise = slant * Math.cos(tilt);
    const lean = slant * Math.sin(tilt);
    const isRoof = face.wall === "front" || face.wall === "back";
    const midRise = (slant - halfDepth * Math.sin(tilt)) / Math.cos(tilt);
    const midLean = Math.sqrt(Math.max(0, slant * slant - midRise * midRise));

    const top: Record<string, THREE.Vector3> = {
      ta: a.clone().addScaledVector(UP, rise).addScaledVector(isRoof ? inward : along, lean),
      tb: b.clone().addScaledVector(UP, rise).addScaledVector(isRoof ? inward : along, isRoof ? lean : -lean),
      tm: a.clone().add(b).multiplyScalar(0.5).addScaledVector(UP, midRise).addScaledVector(inward, midLean),
    };
    return face.keys.map((key) => {
      if (key === "a") return a;
      if (key === "b") return b;
      const base = top[`t${key[1]}`]!;
      return key[0] === "f" ? base.clone().addScaledVector(UP, fin) : base;
    });
  };

  // A aba de cola do telhado fica colada por dentro da lateral vizinha: depois
  // que o corpo fecha, ela acompanha a parte da sanfona em que está colada.
  const glueRoof = panel("glue-roof");
  // Ela fica no meio do sanduíche, entre a sanfona (host) e o telhado de trás (cover).
  const glueParts: { face: FoldFace; host: TopFace; cover: TopFace }[] = [];
  if (glueRoof && panel("glue")) {
    const outline = panelPoints(glueRoof);
    for (const [id, hostId, coverId, above] of [
      ["glue-roof", "gusset-left-a", "roof-back", false],
      ["glue-fin", "fin-left-a", "fin-back", true],
    ] as const) {
      const host = topFaces.find((f) => f.id === hostId);
      const cover = topFaces.find((f) => f.id === coverId);
      const points = clipAtY(outline, roof.y, above);
      if (host && cover && points.length > 2) glueParts.push({ face: { id, points }, host, cover });
    }
  }

  /** Leva um ponto do molde para o 3D, no plano em que a face está agora. */
  const onFace = (face: TopFace, vertices: THREE.Vector3[], p: Point): THREE.Vector3 => {
    const [a, b, c] = face.points.map(to3D) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    const w = THREE.Triangle.getBarycoord(to3D(p), a, b, c, new THREE.Vector3())!;
    return new THREE.Vector3()
      .addScaledVector(vertices[0]!, w.x)
      .addScaledVector(vertices[1]!, w.y)
      .addScaledVector(vertices[2]!, w.z);
  };

  const gluedVertices = (
    { face, host, cover }: (typeof glueParts)[number],
    matrices: Map<string, THREE.Matrix4>,
    tilt: number,
  ): THREE.Vector3[] => {
    const hostVertices = topVertices(host, matrices.get(host.wall)!, tilt);
    const coverVertices = topVertices(cover, matrices.get(cover.wall)!, tilt);
    const hinge = glueRoof!.x;
    return face.points.map((p) => {
      const under = onFace(host, hostVertices, { x: leftWall.x + (p.x - hinge), y: p.y });
      const over = onFace(cover, coverVertices, { x: 2 * hinge - p.x, y: p.y });
      const gap = under.distanceTo(over);
      return gap < EPS ? under : under.lerp(over, Math.min(0.5, GLUE_GAP / gap));
    });
  };

  return {
    faces: [...body, ...topFaces, ...glueParts.map((g) => g.face)],
    pose: (t) => {
      const matrices = treeMatrices(body, t);
      const tilt = maxTilt * progress(t, [0.6, 1]);
      return [
        ...body.map((n) => applyMatrix(n.points, matrices.get(n.id)!)),
        ...topFaces.map((f) => topVertices(f, matrices.get(f.wall)!, tilt)),
        ...glueParts.map((part) =>
          tilt === 0 ? applyMatrix(part.face.points, matrices.get("glue")!) : gluedVertices(part, matrices, tilt),
        ),
      ];
    },
  };
}

/* -------------------------------- Pirâmide -------------------------------- */

function pyramidModel(template: DielineTemplate): FoldModel | null {
  const base = template.panels.find((p) => p.id === "bottom");
  const side = template.panels.find((p) => p.id === "front");
  if (!base || !side?.polygon) return null;

  // Inclinação das faces: distância do centro à borda ÷ altura do triângulo.
  const apothem = base.width / 2;
  const points = side.polygon;
  const area = Math.abs(
    points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length]!;
      return sum + p.x * q.y - q.x * p.y;
    }, 0) / 2,
  );
  const slant = (2 * area) / base.width;
  if (slant <= apothem) return null;
  const ratio = apothem / slant;
  const baseToFace = Math.acos(-ratio);
  const faceToFace = Math.acos(ratio * ratio);

  const faces = template.panels.map((p) => ({ id: p.id, points: panelPoints(p) }));
  const baseEdges = new Set<string>();
  const key = (s: Segment) =>
    [s.a, s.b].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).sort().join("|");
  for (const f of faces) {
    if (!WALLS.has(f.id) || f.points.length !== 3) continue;
    // A borda da base é a oposta ao vértice que fica mais longe dela.
    f.points.forEach((a, i) => {
      const edge = { a, b: f.points[(i + 1) % 3]! };
      if (Math.abs(Math.hypot(edge.b.x - a.x, edge.b.y - a.y) - base.width) < EPS) baseEdges.add(key(edge));
    });
  }
  const rule: FoldRule = (parent, child, edge) => {
    const touchesBase = parent.id === "bottom" || child.id === "bottom" || baseEdges.has(key(edge));
    const angle = touchesBase ? baseToFace : faceToFace;
    return child.id.startsWith("glue")
      ? { angle: angle + TUCK_CLEARANCE, stage: [0, 0.6] }
      : { angle, stage: [0.1, 1] };
  };
  return standOnBase(buildTree(faces, "bottom", creaseSegments(template), rule), "front");
}

/* --------------------------------- Entrada -------------------------------- */

/** Modelo dobrável do molde, ou null quando ele é plano (convite, tag, capa). */
export function buildFoldModel(template: DielineTemplate): FoldModel | null {
  const has = (id: string) => template.panels.some((p) => p.id === id);
  if (has("roof-front")) return milkModel(template);
  if (!template.box3D) return pyramidModel(template);
  if (template.panels.length === 1) return trayModel(template, template.panels[0]!, template.box3D.height);
  return boxModel(template);
}
