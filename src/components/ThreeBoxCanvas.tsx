import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { DielineTemplate } from "../types";
import { buildFoldModel, type FoldModel } from "../utils/foldModel";

/* ---------------------------------------------------------------------------
   ThreeBoxCanvas — renderiza o molde em 3D com Three.js, direto no navegador.
   - Dobra o próprio molde (0% plano → 100% montado), ver utils/foldModel.ts
   - Cada face mostra o recorte da arte do painel correspondente
   - Lado de fora com a estampa, lado de dentro em papel liso
   - Rotação por arraste e zoom por scroll
--------------------------------------------------------------------------- */

interface ThreeBoxCanvasProps {
  template: DielineTemplate;
  foldPct: number;
  textureDataUrl?: string | null;
}

const PAPER = "#fcfaf7";
const MAX_TILT = Math.PI / 2;

/** Itens sem dobra (convite, tag, capa) aparecem como uma folha única. */
function flatModel(template: DielineTemplate): FoldModel {
  const { widthMM: w, heightMM: h } = template;
  const points = [{ x: 0, y: 0 }, { x: 0, y: h }, { x: w, y: h }, { x: w, y: 0 }];
  const vertices = points.map((p) => new THREE.Vector3(p.x, -p.y, 0));
  return { faces: [{ id: "sheet", points }], pose: () => [vertices.map((v) => v.clone())] };
}

export default function ThreeBoxCanvas({ template, foldPct, textureDataUrl }: ThreeBoxCanvasProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const foldTargetRef = useRef(foldPct);
  const orbitRef = useRef({ rotX: 0.45, rotY: -0.6, zoom: 1, dragging: false, lastX: 0, lastY: 0 });

  foldTargetRef.current = foldPct;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const width = mount.clientWidth || 480;
    const height = mount.clientHeight || 360;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#efe9df");

    const camera = new THREE.PerspectiveCamera(35, width / height, 1, 20);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    mount.appendChild(renderer.domElement);

    // Luz difusa forte para a arte manter as cores; a direcional dá volume.
    scene.add(new THREE.AmbientLight(0xffffff, 2.4));
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(2, 4, 5);
    scene.add(key);

    const foldable = buildFoldModel(template);
    const model = foldable ?? flatModel(template);

    const outside = new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.9, side: THREE.FrontSide });
    const inside = new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.95, side: THREE.BackSide });
    const edges = new THREE.LineBasicMaterial({ color: "#8a8a6e", transparent: true, opacity: 0.45 });
    // Empurra o papel um pouco para trás para as linhas de dobra não piscarem.
    for (const m of [outside, inside]) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = 0;
      m.polygonOffsetUnits = 4;
    }

    // A arte é pintada sobre papel: áreas transparentes ficam da cor do papel.
    let disposed = false;
    let texture: THREE.Texture | null = null;
    if (textureDataUrl) {
      const image = new Image();
      image.onload = () => {
        if (disposed) return;
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = PAPER;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
        outside.map = texture;
        outside.color.set("#ffffff");
        outside.needsUpdate = true;
      };
      image.src = textureDataUrl;
    }

    const paper = new THREE.Group();
    const orbit = new THREE.Group();
    orbit.add(paper);
    scene.add(orbit);

    const geometries = model.faces.map((face) => {
      const geometry = new THREE.BufferGeometry();
      const count = face.points.length;
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      const uv = face.points.flatMap((p) => [p.x / template.widthMM, 1 - p.y / template.heightMM]);
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      const index: number[] = [];
      for (let i = 1; i < count - 1; i++) index.push(0, i, i + 1);
      geometry.setIndex(index);

      const outline = new THREE.BufferGeometry();
      outline.setAttribute("position", geometry.getAttribute("position"));
      const meshes: THREE.Object3D[] = [new THREE.Mesh(geometry, outside), new THREE.Mesh(geometry, inside)];
      // Abas de cola ficam rente à face que as cobre: sem contorno, para ele não vazar.
      if (!face.id.startsWith("glue")) meshes.push(new THREE.LineLoop(outline, edges));
      // Os vértices mudam a cada dobra; tudo cabe na cena, então não há descarte.
      for (const m of meshes) m.frustumCulled = false;
      paper.add(...meshes);
      return { geometry, outline };
    });

    /** Atualiza os vértices, centraliza e normaliza o tamanho na cena. */
    const applyFold = (t: number) => {
      const pose = model.pose(t);
      const bounds = new THREE.Box3().setFromPoints(pose.flat());
      const center = bounds.getCenter(new THREE.Vector3());
      const radius = bounds.getSize(new THREE.Vector3()).length() / 2;
      pose.forEach((vertices, i) => {
        const { geometry } = geometries[i]!;
        const position = geometry.getAttribute("position") as THREE.BufferAttribute;
        vertices.forEach((v, j) => position.setXYZ(j, v.x - center.x, v.y - center.y, v.z - center.z));
        position.needsUpdate = true;
        geometry.computeVertexNormals();
      });
      paper.scale.setScalar(1 / radius);
    };

    let fold = foldTargetRef.current / 100;
    applyFold(fold);

    // Interação: arraste rotaciona, scroll aproxima.
    const el = renderer.domElement;
    const onDown = (e: PointerEvent) => {
      // Sem a captura, soltar o arraste fora da janela contaria como clique e a fecharia.
      el.setPointerCapture(e.pointerId);
      orbitRef.current.dragging = true;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      const o = orbitRef.current;
      if (!o.dragging) return;
      o.rotY += (e.clientX - o.lastX) * 0.01;
      o.rotX += (e.clientY - o.lastY) * 0.01;
      o.rotX = Math.max(-MAX_TILT, Math.min(MAX_TILT, o.rotX));
      o.lastX = e.clientX;
      o.lastY = e.clientY;
    };
    const onUp = () => {
      orbitRef.current.dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const o = orbitRef.current;
      o.zoom = Math.max(0.5, Math.min(2.5, o.zoom * Math.exp(e.deltaY * 0.001)));
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const target = foldTargetRef.current / 100;
      if (fold !== target) {
        // Interpola suavemente até o alvo de dobra.
        fold += (target - fold) * 0.15;
        if (Math.abs(target - fold) < 0.001) fold = target;
        applyFold(fold);
      }
      const o = orbitRef.current;
      orbit.rotation.set(o.rotX, o.rotY, 0);
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const fit = 1 / Math.sin(halfFov) / Math.min(1, camera.aspect);
      camera.position.set(0, 0, fit * o.zoom);
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      const w = mount.clientWidth || width;
      const h = mount.clientHeight || height;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
      for (const { geometry, outline } of geometries) {
        geometry.dispose();
        outline.dispose();
      }
      renderer.dispose();
      texture?.dispose();
      outside.dispose();
      inside.dispose();
      edges.dispose();
      if (el.parentNode === mount) mount.removeChild(el);
    };
  }, [template, textureDataUrl]);

  return <div ref={mountRef} className="h-full w-full cursor-grab touch-none active:cursor-grabbing" />;
}
